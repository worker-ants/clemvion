"use client";

import { useState } from "react";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SlideDrawer } from "@/components/ui/slide-drawer";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import type { SopAuthoringRun, SopAuthoringRunSummary } from "@/lib/api/sop-authoring";
import { useT } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { formatDate } from "@/lib/utils/date";
import { AuthoringInput } from "./authoring-input";
import { sourceLabel } from "./authoring-labels";
import { AuthoringProposal } from "./authoring-proposal";
import { Notice } from "./notice";
import type { DefinitionUpdate } from "./use-definition-editor";
import { isAuthoringActive, useAuthoringRun, useAuthoringRuns, useCancelAuthoring } from "./use-sop-authoring";

interface AuthoringPanelProps {
  open: boolean;
  onClose: () => void;
  bookId: string;
  /** 편집 중인 정의 */
  definition: ProcedureBookDefinition;
  draftUnsaved: boolean;
  onUpdate: DefinitionUpdate;
}

/**
 * 규정 문서로 초안을 제안받아 편집 중인 초안에 더하는 패널(CLE-SOP-AUTHOR 「화면」).
 *
 * 닫아도 넣던 글과 고른 항목이 남도록 그려 두고 감춘다. 닫힌 동안에는 서버를 읽지 않는다. 다시 열면 만들고 있던 작성
 * 실행을 이어 본다.
 */
export function AuthoringPanel({ open, onClose, bookId, ...rest }: AuthoringPanelProps) {
  const t = useT();
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  if (!opened) return null;
  return (
    <SlideDrawer open={open} onClose={onClose} title={t("procedureBooks.authoring.title")}>
      <PanelBody key={bookId} open={open} onClose={onClose} bookId={bookId} {...rest} />
    </SlideDrawer>
  );
}

function PanelBody({ open, onClose, bookId, definition, draftUnsaved, onUpdate }: AuthoringPanelProps) {
  const t = useT();
  const runs = useAuthoringRuns(bookId, open);
  /** 보고 있는 작성 실행. 문서를 넣는 화면이면 null 이고 목록을 읽기 전이면 `undefined` 다. */
  const [runId, setRunId] = useState<string | null | undefined>();
  const items = runs.data?.items;
  // 처음 읽은 목록에서 한 번만 정한다. 목록을 따라가면 이어 보던 작성 실행이 끝날 때 문서를 넣는 화면으로 바뀐다.
  if (runId === undefined && items) setRunId(items.find(isAuthoringActive)?.id ?? null);

  if (runId === undefined && runs.isPending) {
    return (
      <div role="status" className="flex justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
        <span className="sr-only">{t("procedureBooks.authoring.loading")}</span>
      </div>
    );
  }
  return (
    <>
      {/* 제안을 보는 동안에도 넣던 글이 남도록 감추기만 한다. */}
      <div hidden={!!runId} className="space-y-6">
        <AuthoringInput bookId={bookId} draftUnsaved={draftUnsaved} onRunning={setRunId} />
        {runs.isError && (
          <Notice tone="error">
            <p>{t("procedureBooks.authoring.loadFailed")}</p>
          </Notice>
        )}
        {items && <PastRuns items={items} onOpen={setRunId} />}
      </div>
      {runId && (
        <div className="space-y-4">
          <Button type="button" variant="ghost" size="sm" className="-ml-2" onClick={() => setRunId(null)}>
            <ArrowLeft className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {t("procedureBooks.authoring.back")}
          </Button>
          <RunView
            key={runId}
            open={open}
            bookId={bookId}
            runId={runId}
            definition={definition}
            onUpdate={onUpdate}
            onAdded={onClose}
            onRestart={() => setRunId(null)}
          />
        </div>
      )}
    </>
  );
}

/** 다시 볼 수 있는 작성 실행. 마지막 것이 실패했거나 취소됐으면 그 이유를 적는다. */
function PastRuns({ items, onOpen }: { items: SopAuthoringRunSummary[]; onOpen: (runId: string) => void }) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const viewable = items.filter((run) => run.status === "completed" || isAuthoringActive(run));
  const [last] = items;
  const ended = last && (last.status === "failed" || last.status === "cancelled") ? last : null;
  if (items.length === 0) return null;
  return (
    <section className="space-y-2">
      <h3 className="text-sm font-semibold">{t("procedureBooks.authoring.past.title")}</h3>
      {ended && (
        <Notice tone="warning">
          <p className="font-medium">
            {ended.status === "failed"
              ? t("procedureBooks.authoring.past.lastFailed")
              : t("procedureBooks.authoring.past.lastCancelled")}
          </p>
          <p>
            {sourceLabel(t, ended)} · {formatDate(ended.createdAt, "datetime", locale)}
          </p>
          {ended.failureReason && <p>{t(`procedureBooks.authoring.failure.${ended.failureReason}`)}</p>}
        </Notice>
      )}
      <ul className="divide-y divide-[hsl(var(--border))] text-sm">
        {viewable.map((run) => (
          <li key={run.id}>
            <button
              type="button"
              className="flex w-full flex-wrap items-center gap-2 py-2 text-left hover:underline"
              aria-label={t("procedureBooks.authoring.past.open", {
                name: `${sourceLabel(t, run)} ${formatDate(run.createdAt, "datetime", locale)}`,
              })}
              onClick={() => onOpen(run.id)}
            >
              <span className="min-w-0 truncate">{sourceLabel(t, run)}</span>
              <span className="text-xs text-[hsl(var(--muted-foreground))]">
                {formatDate(run.createdAt, "datetime", locale)}
              </span>
              {run.itemCount !== null && (
                <span className="text-xs text-[hsl(var(--muted-foreground))]">
                  {t("procedureBooks.authoring.itemCount", { count: run.itemCount })}
                </span>
              )}
              {isAuthoringActive(run) && (
                <Badge variant="outline">{t(`procedureBooks.authoring.status.${run.status}`)}</Badge>
              )}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RunView({
  open,
  bookId,
  runId,
  onRestart,
  ...rest
}: {
  open: boolean;
  bookId: string;
  runId: string;
  definition: ProcedureBookDefinition;
  onUpdate: DefinitionUpdate;
  onAdded: () => void;
  onRestart: () => void;
}) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const { run, missing, isError } = useAuthoringRun(bookId, runId, open);
  if (missing || isError) {
    return (
      <Notice tone="error">
        <p>{t(missing ? "procedureBooks.authoring.missing" : "procedureBooks.authoring.loadFailed")}</p>
      </Notice>
    );
  }
  if (!run) {
    return (
      <div role="status" className="flex justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" aria-hidden="true" />
        <span className="sr-only">{t("procedureBooks.authoring.loading")}</span>
      </div>
    );
  }
  return (
    <>
      <div className="space-y-0.5 text-xs text-[hsl(var(--muted-foreground))]">
        <p>
          {sourceLabel(t, run)} · {formatDate(run.createdAt, "datetime", locale)} · {run.model}
        </p>
        {!isAuthoringActive(run) && (
          <p>
            {t("procedureBooks.authoring.proposal.tokens", {
              input: run.inputTokens.toLocaleString(),
              output: run.outputTokens.toLocaleString(),
            })}
          </p>
        )}
      </div>
      {isAuthoringActive(run) ? (
        <Progress bookId={bookId} run={run} />
      ) : run.proposal ? (
        <AuthoringProposal bookId={bookId} proposal={run.proposal} {...rest} />
      ) : (
        <EndedWithoutProposal run={run} onRestart={onRestart} />
      )}
    </>
  );
}

/** 제안 없이 끝난 작성 실행의 이유와 다시 시작하는 버튼 */
function EndedWithoutProposal({ run, onRestart }: { run: SopAuthoringRun; onRestart: () => void }) {
  const t = useT();
  const failed = run.status === "failed";
  return (
    <div className="space-y-3">
      <Notice tone={failed ? "error" : "warning"}>
        <p className="font-medium">
          {failed
            ? t("procedureBooks.authoring.progress.failedTitle")
            : t("procedureBooks.authoring.progress.cancelledTitle")}
        </p>
        {run.failureReason && <p>{t(`procedureBooks.authoring.failure.${run.failureReason}`)}</p>}
        <p>{t("procedureBooks.authoring.progress.again")}</p>
      </Notice>
      <Button type="button" variant="outline" size="sm" onClick={onRestart}>
        {t("procedureBooks.authoring.progress.restart")}
      </Button>
    </div>
  );
}

/** 도는 중인 작성 실행의 단계와 진행한 수, 취소 버튼 */
function Progress({ bookId, run }: { bookId: string; run: SopAuthoringRun }) {
  const t = useT();
  const cancel = useCancelAuthoring(bookId);
  const cancelling = cancel.isPending || run.cancelRequested;
  const step = run.status === "queued" ? "queued" : (run.phase ?? "queued");
  return (
    <div className="space-y-3 rounded-lg border border-[hsl(var(--border))] p-4 text-sm">
      <p role="status" className="flex items-center gap-2">
        <Loader2 className="h-4 w-4 shrink-0 animate-spin" aria-hidden="true" />
        {t(`procedureBooks.authoring.progress.${step}`, { done: run.phaseDone, total: run.phaseTotal })}
      </p>
      <p className="text-xs text-[hsl(var(--muted-foreground))]">
        {t("procedureBooks.authoring.progress.closeHint")}
      </p>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={cancelling}
        onClick={() => cancel.mutate(run.id)}
      >
        {cancelling
          ? t("procedureBooks.authoring.progress.cancelling")
          : t("procedureBooks.authoring.progress.cancel")}
      </Button>
    </div>
  );
}
