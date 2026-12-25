"use client";

import { useEffect, useState } from "react";
import axios from "axios";
import { ArrowLeft, Loader2, Play, Save, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmModal } from "@/components/ui/confirm-modal";
import { extractApiDetails, type ApiErrorBody } from "@/lib/api/errors";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import {
  SOP_SCENARIO_ERROR_CODES,
  SOP_SCENARIO_LIMIT,
  type SopScenario,
  type SopScenarioDefinition,
} from "@/lib/api/sop-scenarios";
import { useT } from "@/lib/i18n";
import { isRecord } from "./definition-model";
import { Notice } from "./notice";
import { readProcedureBookError } from "./procedure-book-errors";
import { ScenarioForm } from "./scenario-form";
import { cleanDefinition, fillExpectation, newScenarioDefinition, scenarioProblems } from "./scenario-model";
import { ScenarioResults, type FillExpectationHandler } from "./scenario-result-view";
import type { ScenarioRunRequest } from "./scenario-run-dialog";
import { useLeaveGuard } from "./use-leave-guard";
import { useDeleteScenario, useSaveScenario, useSopScenario } from "./use-sop-scenarios";

interface ScenarioDetailProps {
  bookId: string;
  /** 저장된 초안. 시나리오는 저장된 초안으로 돈다. */
  book: ProcedureBookDefinition;
  draftRevision: number;
  canEdit: boolean;
  onBack: () => void;
  onSaved: (scenarioId: string) => void;
  onDeleted: () => void;
  onRun: (request: ScenarioRunRequest) => void;
  /** 저장하지 않은 변경이 있는지. 다른 시나리오로 옮기기 전에 묻는 데 쓴다. */
  onDirtyChange: (dirty: boolean) => void;
}

/** 저장된 시나리오 하나. 불러온 뒤 편집 화면을 보인다. */
export function ScenarioDetail({ scenarioId, ...props }: ScenarioDetailProps & { scenarioId: string }) {
  const t = useT();
  const query = useSopScenario(props.bookId, scenarioId);
  if (query.data) {
    return (
      <ScenarioEditor
        {...props}
        scenario={query.data}
        onReload={async () => (await query.refetch({ throwOnError: true })).data!}
      />
    );
  }
  return (
    <div className="space-y-4">
      <BackButton onClick={props.onBack} />
      {query.isError ? (
        <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
          {readProcedureBookError(query.error).status === 404
            ? t("procedureBooks.scenarios.notFound")
            : t("procedureBooks.scenarios.loadFailed")}
        </p>
      ) : (
        <div role="status" className="flex justify-center py-10">
          <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
          <span className="sr-only">{t("procedureBooks.scenarios.loading")}</span>
        </div>
      )}
    </div>
  );
}

/** 새 시나리오. 저장하기 전에는 돌리거나 지울 수 없다. */
export function NewScenario(props: ScenarioDetailProps) {
  return <ScenarioEditor {...props} scenario={null} />;
}

interface ScenarioEdit {
  name: string;
  definition: SopScenarioDefinition;
  /** 이 내용의 바탕이 된 저장된 revision. 새 시나리오는 0 이다. */
  revision: number;
  /** 바탕 내용. 견줘서 저장하지 않은 변경이 있는지 본다. */
  base: string;
}

const editKey = (name: string, definition: SopScenarioDefinition) =>
  JSON.stringify([name.trim(), cleanDefinition(definition)]);

function startEdit(scenario: SopScenario | null): ScenarioEdit {
  const name = scenario?.name ?? "";
  const definition = scenario?.definition ?? newScenarioDefinition(new Date());
  return { name, definition, revision: scenario?.revision ?? 0, base: editKey(name, definition) };
}

type SaveProblem = { kind: "conflict" | "limit" | "notFound" | "failed" } | { kind: "invalid"; fields: string };

function readSaveProblem(error: unknown): SaveProblem {
  const { code } = readProcedureBookError(error);
  if (code === SOP_SCENARIO_ERROR_CODES.revisionConflict) return { kind: "conflict" };
  if (code === SOP_SCENARIO_ERROR_CODES.limitExceeded) return { kind: "limit" };
  if (code === SOP_SCENARIO_ERROR_CODES.notFound) return { kind: "notFound" };
  if (code !== SOP_SCENARIO_ERROR_CODES.validation) return { kind: "failed" };
  const details = axios.isAxiosError<ApiErrorBody>(error) ? extractApiDetails(error) : undefined;
  const fields = Array.isArray(details)
    ? details.flatMap((item) => (isRecord(item) && typeof item.field === "string" ? [item.field] : []))
    : [];
  return { kind: "invalid", fields: [...new Set(fields)].join(", ") };
}

function ScenarioEditor({
  bookId,
  book,
  draftRevision,
  canEdit,
  scenario,
  onBack,
  onSaved,
  onDeleted,
  onRun,
  onDirtyChange,
  onReload,
}: ScenarioDetailProps & { scenario: SopScenario | null; onReload?: () => Promise<SopScenario> }) {
  const t = useT();
  const [edit, setEdit] = useState(() => startEdit(scenario));
  const [showProblems, setShowProblems] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dirty = canEdit && editKey(edit.name, edit.definition) !== edit.base;
  // 다른 사람이 고친 내용은 적던 것이 없을 때만 바로 보인다. 적던 것이 있으면 저장할 때 충돌로 알린다.
  if (scenario && scenario.revision > edit.revision && !dirty) setEdit(startEdit(scenario));

  useLeaveGuard(dirty, t("procedureBooks.scenarios.leavePage"));
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const save = useSaveScenario(bookId, (saved) => {
    setEdit(startEdit(saved));
    setShowProblems(false);
    onSaved(saved.id);
  });
  const remove = useDeleteScenario(bookId, onDeleted);
  const problems = scenarioProblems(edit.name, edit.definition);
  const saveProblem = save.error ? readSaveProblem(save.error) : null;

  const submit = () => {
    setShowProblems(true);
    if (problems.length > 0) return;
    save.mutate({
      scenarioId: scenario?.id ?? null,
      revision: edit.revision,
      name: edit.name.trim(),
      definition: cleanDefinition(edit.definition),
    });
  };
  const reload = async () => {
    try {
      const latest = await onReload?.();
      if (latest) setEdit(startEdit(latest));
      save.reset();
    } catch {
      toast.error(t("procedureBooks.scenarios.loadFailed"));
    }
  };
  /** 「이 결과를 기대로」. 편집 중인 기대만 채우고 저장은 편집자가 한다(REQ-SOPSCENARIO-007). */
  const fill: FillExpectationHandler = (index, result) => {
    const filled = fillExpectation(result, edit.definition.turns[index]?.expect);
    if (!filled) return;
    setEdit({
      ...edit,
      definition: {
        ...edit.definition,
        turns: edit.definition.turns.map((turn, i) => (i === index ? { ...turn, expect: filled.expect } : turn)),
      },
    });
    toast.success(
      [
        t("procedureBooks.scenarios.result.filled", { n: index + 1 }),
        filled.skipped.length > 0 &&
          t("procedureBooks.scenarios.result.fillSkipped", { count: filled.skipped.length }),
      ]
        .filter(Boolean)
        .join(" "),
    );
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <BackButton onClick={onBack} />
          <h2 className="truncate text-lg font-semibold">
            {scenario ? scenario.name : t("procedureBooks.scenarios.newTitle")}
          </h2>
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" onClick={submit} disabled={!dirty || save.isPending}>
              {save.isPending ? (
                <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />
              ) : (
                <Save className="mr-1.5 h-4 w-4" aria-hidden="true" />
              )}
              {t("common.save")}
            </Button>
            {scenario && (
              <>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() =>
                    onRun({
                      scenarios: [{ id: scenario.id, turnCount: scenario.definition.turns.length }],
                      scenarioUnsaved: dirty,
                    })
                  }
                >
                  <Play className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  {t("procedureBooks.scenarios.runThis")}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="text-[hsl(var(--destructive))]"
                  onClick={() => setConfirmDelete(true)}
                >
                  <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  {t("procedureBooks.scenarios.delete")}
                </Button>
              </>
            )}
          </div>
        )}
      </div>

      {canEdit && (
        <Notice tone="info">
          <p>{t("procedureBooks.scenarios.privacy")}</p>
        </Notice>
      )}
      {showProblems && problems.length > 0 && (
        <Notice tone="error">
          <p>{t("procedureBooks.scenarios.fixProblems")}</p>
          {problems.some(({ path }) => path === "") && (
            <p>{t("procedureBooks.scenarios.problem.definitionTooLarge")}</p>
          )}
        </Notice>
      )}
      {saveProblem && <SaveProblemNotice problem={saveProblem} onReload={() => void reload()} />}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {/* 저장하는 동안 적은 글자는 저장 결과로 덮이므로 칸을 잠근다. */}
        <fieldset disabled={save.isPending} className="min-w-0">
          <ScenarioForm
            name={edit.name}
            definition={edit.definition}
            onNameChange={(name) => setEdit((current) => ({ ...current, name }))}
            onChange={(definition) => setEdit((current) => ({ ...current, definition }))}
            book={book}
            problems={showProblems ? problems : []}
            readOnly={!canEdit}
          />
        </fieldset>
        {scenario && (
          <ScenarioResults
            bookId={bookId}
            results={scenario.results}
            draftRevision={draftRevision}
            scenarioRevision={scenario.revision}
            turns={edit.definition.turns}
            onFill={canEdit ? fill : undefined}
          />
        )}
      </div>

      {scenario && (
        <ConfirmModal
          open={confirmDelete}
          title={t("procedureBooks.scenarios.delete")}
          message={t("procedureBooks.scenarios.deleteMessage", { name: scenario.name })}
          confirmLabel={t("common.delete")}
          cancelLabel={t("common.cancel")}
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => remove.mutate(scenario.id, { onError: () => setConfirmDelete(false) })}
          pending={remove.isPending}
          destructive
        />
      )}
    </div>
  );
}

function SaveProblemNotice({ problem, onReload }: { problem: SaveProblem; onReload: () => void }) {
  const t = useT();
  return (
    <Notice tone="error">
      {problem.kind === "conflict" && (
        <>
          <p>{t("procedureBooks.scenarios.conflict")}</p>
          <button type="button" className="font-medium underline" onClick={onReload}>
            {t("procedureBooks.scenarios.reload")}
          </button>
        </>
      )}
      {problem.kind === "limit" && (
        <p>{t("procedureBooks.scenarios.limitReached", { max: SOP_SCENARIO_LIMIT })}</p>
      )}
      {problem.kind === "notFound" && <p>{t("procedureBooks.scenarios.notFound")}</p>}
      {problem.kind === "failed" && <p>{t("procedureBooks.scenarios.saveFailed")}</p>}
      {problem.kind === "invalid" && (
        <p className="break-words">{t("procedureBooks.scenarios.saveInvalid", { fields: problem.fields })}</p>
      )}
    </Notice>
  );
}

function BackButton({ onClick }: { onClick: () => void }) {
  const t = useT();
  return (
    <Button type="button" variant="ghost" size="sm" onClick={onClick}>
      <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
      {t("procedureBooks.scenarios.back")}
    </Button>
  );
}
