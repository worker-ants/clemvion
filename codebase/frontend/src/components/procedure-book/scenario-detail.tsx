"use client";

import { useState } from "react";
import { ArrowLeft, Loader2, Play, Save, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmModal } from "@/components/ui/confirm-modal";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { SOP_SCENARIO_LIMIT, type SopScenario } from "@/lib/api/sop-scenarios";
import { useT } from "@/lib/i18n";
import { Notice } from "./notice";
import { readProcedureBookError } from "./procedure-book-errors";
import { ScenarioForm } from "./scenario-form";
import { ScenarioResults } from "./scenario-result-view";
import type { ScenarioRunRequest } from "./scenario-run-dialog";
import { useScenarioEdit, type ScenarioEdit, type ScenarioSaveProblem } from "./use-scenario-edit";
import { useDeleteScenario, useSopScenario } from "./use-sop-scenarios";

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
  const edit = useScenarioEdit({ bookId, scenario, canEdit, onSaved, onDirtyChange, onReload });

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
          <EditorActions bookId={bookId} scenario={scenario} edit={edit} onDeleted={onDeleted} onRun={onRun} />
        )}
      </div>

      {canEdit && (
        <Notice tone="info">
          <p>{t("procedureBooks.scenarios.privacy")}</p>
        </Notice>
      )}
      {edit.problems.length > 0 && (
        <Notice tone="error">
          <p>{t("procedureBooks.scenarios.fixProblems")}</p>
          {edit.problems.some(({ path }) => path === "") && (
            <p>{t("procedureBooks.scenarios.problem.definitionTooLarge")}</p>
          )}
        </Notice>
      )}
      {edit.saveProblem && <SaveProblemNotice problem={edit.saveProblem} onReload={() => void edit.reload()} />}

      <div className="grid gap-6 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
        {/* 저장하는 동안 적은 글자는 저장 결과로 덮이므로 칸을 잠근다. */}
        <fieldset disabled={edit.isSaving} className="min-w-0">
          <ScenarioForm
            key={edit.generation}
            name={edit.name}
            definition={edit.definition}
            onNameChange={edit.setName}
            onChange={edit.setDefinition}
            book={book}
            problems={edit.problems}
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
            onFill={canEdit ? edit.fill : undefined}
          />
        )}
      </div>
    </div>
  );
}

/** 머리의 저장 · 돌리기 · 삭제 버튼. 새 시나리오에는 저장만 보인다. */
function EditorActions({
  bookId,
  scenario,
  edit,
  onDeleted,
  onRun,
}: Pick<ScenarioDetailProps, "bookId" | "onDeleted" | "onRun"> & {
  scenario: SopScenario | null;
  edit: Pick<ScenarioEdit, "dirty" | "isSaving" | "save">;
}) {
  const t = useT();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const remove = useDeleteScenario(bookId, onDeleted);
  return (
    <div className="flex flex-wrap gap-2">
      <Button size="sm" onClick={edit.save} disabled={!edit.dirty || edit.isSaving}>
        {edit.isSaving ? (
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
                scenarioUnsaved: edit.dirty,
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
        </>
      )}
    </div>
  );
}

function SaveProblemNotice({ problem, onReload }: { problem: ScenarioSaveProblem; onReload: () => void }) {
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
