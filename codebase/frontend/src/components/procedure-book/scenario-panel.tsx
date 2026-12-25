"use client";

import { useState } from "react";
import { ListChecks, Loader2, Play, Plus } from "lucide-react";
import { useHasRole } from "@/components/auth/role-gate";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmModal } from "@/components/ui/confirm-modal";
import { EmptyState } from "@/components/ui/empty-state";
import type { ProcedureBookCheckResult, ProcedureBookDetail } from "@/lib/api/procedure-books";
import { SOP_SCENARIO_LIMIT, type SopScenarioListItem } from "@/lib/api/sop-scenarios";
import { useT } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { formatDate } from "@/lib/utils/date";
import { Notice } from "./notice";
import { NewScenario, ScenarioDetail } from "./scenario-detail";
import { RESULT_STATUS_VARIANT, targetLabel } from "./scenario-labels";
import { latestResult } from "./scenario-model";
import { ScenarioRunDialog, type ScenarioRunRequest } from "./scenario-run-dialog";
import { ScenarioRunProgress } from "./scenario-run-progress";
import { useCancelScenarioRun, useScenarioRun, useSopScenarios } from "./use-sop-scenarios";

/** 열어 둔 화면. 목록이면 null 이고 새 시나리오는 ID 가 없다. */
type OpenScenario = { id: string | null } | null;

interface SopScenarioPanelProps {
  book: ProcedureBookDetail;
  /** 저장하지 않은 절차집 변경이 있다. 시나리오는 저장된 초안으로 돌므로 알린다. */
  draftUnsaved: boolean;
  onCheckFailed: (check: ProcedureBookCheckResult | undefined) => void;
  /** 다른 사람이 초안을 고쳤을 때 절차집을 다시 읽는다. */
  onReload: () => void;
}

/**
 * 「시나리오」 탭(CLE-SOP-SCENARIO 「화면」). 고객 대화를 적어 두고 초안이나 승인 버전으로 돌려 기대와 견준다.
 * 뷰어는 시나리오와 결과를 읽기만 한다.
 */
export function SopScenarioPanel({ book, draftUnsaved, onCheckFailed, onReload }: SopScenarioPanelProps) {
  const t = useT();
  const canEdit = useHasRole("editor");
  const list = useSopScenarios(book.id);
  const items = list.data?.items;
  const [open, setOpen] = useState<OpenScenario>(null);
  const [dirty, setDirty] = useState(false);
  /** 저장하지 않은 변경을 버릴지 묻는 동안 옮겨 갈 화면 */
  const [leaving, setLeaving] = useState<{ to: OpenScenario } | null>(null);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [request, setRequest] = useState<ScenarioRunRequest | null>(null);

  // 새로고침했거나 다른 사람이 돌리는 중이면 그 실행을 이어 보인다. 같은 실행을 닫은 뒤에는 다시 열지 않는다.
  const [runId, setRunId] = useState<string | null>(null);
  const [seenActiveRun, setSeenActiveRun] = useState<string | null>(null);
  const activeRunId = items?.find((item) => item.activeRunId !== null)?.activeRunId ?? null;
  if (activeRunId !== seenActiveRun) {
    setSeenActiveRun(activeRunId);
    if (activeRunId !== null) setRunId(activeRunId);
  }
  const { run, missing } = useScenarioRun(book.id, runId);
  const cancel = useCancelScenarioRun(book.id);

  const go = (to: OpenScenario) => {
    if (dirty) setLeaving({ to });
    else setOpen(to);
  };
  const editorProps = {
    bookId: book.id,
    book: book.draft.definition,
    draftRevision: book.draft.revision,
    canEdit,
    onBack: () => go(null),
    onSaved: (id: string) => setOpen({ id }),
    onDeleted: () => setOpen(null),
    onRun: setRequest,
    onDirtyChange: setDirty,
  };

  return (
    <div className="space-y-4">
      {run && (
        <ScenarioRunProgress
          run={run}
          canEdit={canEdit}
          onCancel={() => cancel.mutate(run.id)}
          cancelling={cancel.isPending}
          onDismiss={() => setRunId(null)}
          onOpenScenario={(id) => {
            if (open?.id !== id) go({ id });
          }}
        />
      )}
      {missing && (
        <Notice tone="warning">
          <p>{t("procedureBooks.scenarios.run.missing")}</p>
          <button type="button" className="font-medium underline" onClick={() => setRunId(null)}>
            {t("procedureBooks.scenarios.run.dismiss")}
          </button>
        </Notice>
      )}

      {open === null ? (
        <>
          <p className="text-sm text-[hsl(var(--muted-foreground))]">{t("procedureBooks.scenarios.description")}</p>
          {items ? (
            <ScenarioList
              items={items}
              canEdit={canEdit}
              selected={selected}
              onSelect={setSelected}
              onOpen={(id) => go({ id })}
              onRun={(picked) =>
                setRequest({
                  scenarios: picked.map(({ id, turnCount }) => ({ id, turnCount })),
                  scenarioUnsaved: false,
                })
              }
            />
          ) : list.isError ? (
            <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
              {t("procedureBooks.scenarios.loadFailed")}
            </p>
          ) : (
            <div role="status" className="flex justify-center py-10">
              <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
              <span className="sr-only">{t("procedureBooks.scenarios.loading")}</span>
            </div>
          )}
        </>
      ) : open.id === null ? (
        <NewScenario {...editorProps} />
      ) : (
        <ScenarioDetail key={open.id} {...editorProps} scenarioId={open.id} />
      )}

      <ScenarioRunDialog
        request={request}
        onClose={() => setRequest(null)}
        bookId={book.id}
        draftRevision={book.draft.revision}
        hasVersions={book.latestVersion !== null}
        draftUnsaved={draftUnsaved}
        onRunning={setRunId}
        onCheckFailed={onCheckFailed}
        onReload={onReload}
      />
      <ConfirmModal
        open={leaving !== null}
        title={t("procedureBooks.scenarios.leaveTitle")}
        message={t("procedureBooks.scenarios.leaveMessage")}
        confirmLabel={t("procedureBooks.scenarios.leaveConfirm")}
        cancelLabel={t("common.cancel")}
        onCancel={() => setLeaving(null)}
        onConfirm={() => {
          setOpen(leaving!.to);
          setLeaving(null);
        }}
        destructive
      />
    </div>
  );
}

function ScenarioList({
  items,
  canEdit,
  selected,
  onSelect,
  onOpen,
  onRun,
}: {
  items: readonly SopScenarioListItem[];
  canEdit: boolean;
  selected: ReadonlySet<string>;
  onSelect: (selected: ReadonlySet<string>) => void;
  /** null 이면 새 시나리오 */
  onOpen: (id: string | null) => void;
  onRun: (items: SopScenarioListItem[]) => void;
}) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const full = items.length >= SOP_SCENARIO_LIMIT;
  // 다른 사람이 지운 시나리오는 고른 것에서 빠진다.
  const picked = items.filter(({ id }) => selected.has(id));
  const add = canEdit && (
    <Button size="sm" variant="outline" disabled={full} onClick={() => onOpen(null)}>
      <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
      {t("procedureBooks.scenarios.add")}
    </Button>
  );
  if (items.length === 0) {
    return (
      <EmptyState
        icon={ListChecks}
        title={t("procedureBooks.scenarios.empty")}
        description={t("procedureBooks.scenarios.emptyDescription")}
        action={add || undefined}
      />
    );
  }
  const toggle = (id: string, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(id);
    else next.delete(id);
    onSelect(next);
  };
  return (
    <div className="space-y-3">
      {canEdit && (
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={picked.length === items.length}
              onChange={(event) => onSelect(new Set(event.target.checked ? items.map(({ id }) => id) : []))}
            />
            {t("procedureBooks.scenarios.selectAll")}
          </label>
          <Button size="sm" disabled={picked.length === 0} onClick={() => onRun(picked)}>
            <Play className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {t("procedureBooks.scenarios.runSelected", { count: picked.length })}
          </Button>
          {add}
          {full && (
            <span className="text-xs text-[hsl(var(--muted-foreground))]">
              {t("procedureBooks.scenarios.limitReached", { max: SOP_SCENARIO_LIMIT })}
            </span>
          )}
        </div>
      )}
      <ul className="divide-y divide-[hsl(var(--border))] rounded-lg border border-[hsl(var(--border))]">
        {items.map((item) => {
          const last = latestResult(item);
          return (
            <li key={item.id} className="flex items-center gap-3 px-4 py-3">
              {canEdit && (
                <input
                  type="checkbox"
                  aria-label={t("procedureBooks.scenarios.select", { name: item.name })}
                  checked={selected.has(item.id)}
                  onChange={(event) => toggle(item.id, event.target.checked)}
                />
              )}
              <div className="min-w-0 flex-1">
                <button
                  type="button"
                  className="max-w-full truncate text-left text-sm font-medium hover:underline"
                  onClick={() => onOpen(item.id)}
                >
                  {item.name}
                </button>
                <p className="text-xs text-[hsl(var(--muted-foreground))]">
                  {t("procedureBooks.scenarios.turnCount", { count: item.turnCount })}
                  {" · "}
                  {t("procedureBooks.scenarios.updated", {
                    date: formatDate(item.updatedAt, "datetime", locale),
                    name: item.updatedBy?.name ?? "-",
                  })}
                </p>
              </div>
              <div className="shrink-0 text-right text-xs">
                {item.activeRunId !== null ? (
                  <Badge variant="outline">{t("procedureBooks.scenarios.running")}</Badge>
                ) : last ? (
                  <>
                    <Badge variant={RESULT_STATUS_VARIANT[last.status]}>
                      {t(`procedureBooks.scenarios.status.${last.status}`)}
                    </Badge>
                    <p className="mt-0.5 text-[hsl(var(--muted-foreground))]">{targetLabel(t, last.target)}</p>
                  </>
                ) : (
                  <span className="text-[hsl(var(--muted-foreground))]">
                    {t("procedureBooks.scenarios.neverRun")}
                  </span>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
