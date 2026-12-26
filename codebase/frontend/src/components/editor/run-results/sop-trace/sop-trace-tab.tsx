"use client";

import { useMemo, useState } from "react";
import type { ConversationItem, NodeResult } from "@/lib/stores/execution-store";
import { useT, type TFunction } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";
import { formatDate } from "@/lib/utils/date";
import { useSopTrace } from "./use-sop-trace";
import { EventLine, LlmLine, chip, highlightText, muted } from "./sop-trace-event-line";
import {
  extractSopAgentResult,
  groupSopTraceTurns,
  listSopTraceCases,
  summarizeSopTrace,
  type SopAgentCaseApproval,
  type SopTraceBundle,
  type SopTraceTurn,
} from "./sop-trace-view-model";
import {
  approvalResultLabel,
  approvalStatusLabel,
  caseStatusLabel,
  endReasonLabel,
  handoffReasonLabel,
} from "./sop-trace-labels";

/**
 * SOP 에이전트 노드 실행 결과의 「절차 추적」 탭.
 *
 * 머리(승인 버전 · 턴 수 · 종료 사유 · 처리 넘김 사유 · 검증된 고객), 요청 건 필터, 턴 목록을 보인다.
 * 턴을 펼치면 요청 건 · 거친 절차 · 값과 출처 · 검증 결과 · 도구 호출 다섯 묶음이 보인다.
 * 받은 값은 서버가 이미 가린 값이라 다시 가리지 않는다.
 *
 * 근거: NERV `CLE-NODE-SOP-OUTPUT` 「절차 추적 탭」, `CLE-EXEC-RUN-DRAWER` 「결과 상세 탭」.
 */
export interface SopTraceTabProps {
  executionId: string | null;
  result: NodeResult;
  conversationMessages?: ConversationItem[];
}

export function SopTraceTab({
  executionId,
  result,
  conversationMessages,
}: SopTraceTabProps) {
  const t = useT();
  const agentResult = useMemo(
    () => extractSopAgentResult(result.outputData),
    [result.outputData],
  );
  const { events, status, retry } = useSopTrace({
    executionId,
    sessionId: agentResult?.sessionId ?? null,
    nodeExecutionId: result.nodeExecutionId ?? null,
  });
  const [caseFilter, setCaseFilter] = useState<string | null>(null);

  const summary = useMemo(
    () => summarizeSopTrace(events, agentResult),
    [events, agentResult],
  );
  const cases = useMemo(
    () => listSopTraceCases(events, agentResult?.cases ?? []),
    [events, agentResult],
  );
  const activeFilter =
    caseFilter !== null && cases.some((c) => c.caseId === caseFilter)
      ? caseFilter
      : null;
  const turns = useMemo(
    () => groupSopTraceTurns(events, { caseId: activeFilter }),
    [events, activeFilter],
  );

  if (status === "loading" && events.length === 0) {
    return <div className={cn("text-xs", muted)}>{t("editor.sopTrace.loading")}</div>;
  }
  if (status === "error" && events.length === 0) {
    return (
      <div className="flex items-center gap-2 text-xs">
        <span className="text-[hsl(var(--destructive))]">
          {t("editor.sopTrace.loadFailed")}
        </span>
        <button
          type="button"
          className="underline"
          onClick={retry}
        >
          {t("editor.sopTrace.retry")}
        </button>
      </div>
    );
  }
  if (events.length === 0) {
    return (
      <div className={cn("text-xs", muted)} data-testid="sop-trace-empty">
        {t("editor.sopTrace.empty")}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3 text-xs" data-testid="sop-trace-tab">
      <SummaryHeader t={t} summary={summary} />

      {cases.length > 0 && (
        <div
          role="group"
          aria-label={t("editor.sopTrace.caseFilterLabel")}
          className="flex flex-wrap gap-1.5"
        >
          <FilterChip
            pressed={activeFilter === null}
            onClick={() => setCaseFilter(null)}
          >
            {t("editor.sopTrace.caseFilterAll")}
          </FilterChip>
          {cases.map((c) => (
            <FilterChip
              key={c.caseId}
              pressed={activeFilter === c.caseId}
              onClick={() =>
                setCaseFilter(activeFilter === c.caseId ? null : c.caseId)
              }
            >
              <span className="font-medium">{c.concept ?? c.caseId}</span>
              {c.status && (
                <span className={muted}>
                  {" · "}
                  {caseStatusLabel(t, c.status)}
                </span>
              )}
              {c.approval && c.approval.status !== "pending" && (
                <span className={muted}>
                  {" · "}
                  {caseApprovalText(t, c.approval)}
                </span>
              )}
            </FilterChip>
          ))}
        </div>
      )}

      <ol className="flex flex-col gap-2">
        {turns.map((turn, i) => (
          <TurnItem
            key={turn.turnIndex}
            t={t}
            turn={turn}
            defaultExpanded={i === turns.length - 1}
            outputData={result.outputData}
            conversationMessages={conversationMessages}
          />
        ))}
      </ol>
    </div>
  );
}

function SummaryHeader({
  t,
  summary,
}: {
  t: TFunction;
  summary: ReturnType<typeof summarizeSopTrace>;
}) {
  const customer =
    summary.verified === true
      ? t("editor.sopTrace.customerVerified")
      : summary.verified === false
        ? t("editor.sopTrace.customerUnverified")
        : t("editor.sopTrace.customerUnknown");
  const rows: Array<[string, string]> = [
    [
      t("editor.sopTrace.headerVersion"),
      summary.bookVersion !== null
        ? t("editor.sopTrace.versionValue", { version: summary.bookVersion })
        : "—",
    ],
    [t("editor.sopTrace.headerTurns"), String(summary.turnCount)],
    [
      t("editor.sopTrace.headerEndReason"),
      summary.endReason
        ? endReasonLabel(t, summary.endReason)
        : t("editor.sopTrace.inProgress"),
    ],
    [
      t("editor.sopTrace.headerHandoff"),
      summary.handoffReason
        ? handoffReasonLabel(t, summary.handoffReason)
        : t("editor.sopTrace.none"),
    ],
    [t("editor.sopTrace.headerCustomer"), customer],
  ];
  return (
    <dl
      className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded border border-[hsl(var(--border))] p-2"
      data-testid="sop-trace-header"
    >
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className={muted}>{k}</dt>
          <dd className="font-medium">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function FilterChip({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        chip,
        pressed &&
          "border-[hsl(var(--primary))] bg-[hsl(var(--primary))]/10 text-[hsl(var(--foreground))]",
      )}
    >
      {children}
    </button>
  );
}

function TurnItem({
  t,
  turn,
  defaultExpanded,
  outputData,
  conversationMessages,
}: {
  t: TFunction;
  turn: SopTraceTurn;
  defaultExpanded: boolean;
  outputData: unknown;
  conversationMessages?: ConversationItem[];
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const turnLabel = t("editor.sopTrace.turnLabel", { index: turn.turnIndex });
  return (
    <li
      className="rounded border border-[hsl(var(--border))] p-2"
      data-testid={`sop-trace-turn-${turn.turnIndex}`}
    >
      <div className="flex items-center gap-2">
        <span className="font-medium">{turnLabel}</span>
        {turn.at && <span className={muted}>{formatDate(turn.at, "time")}</span>}
        {turn.endReason && (
          <span className={muted}>
            {t("editor.sopTrace.turnResult", { reason: turn.endReason })}
          </span>
        )}
        <button
          type="button"
          className="ml-auto underline"
          aria-expanded={expanded}
          aria-label={`${turnLabel} ${expanded ? t("editor.sopTrace.collapse") : t("editor.sopTrace.expand")}`}
          onClick={() => setExpanded((v) => !v)}
        >
          {expanded ? t("editor.sopTrace.collapse") : t("editor.sopTrace.expand")}
        </button>
      </div>

      {turn.input && (
        <p className="mt-1">
          {turn.input.kind !== "approval" && (
            <span className={muted}>{t("editor.sopTrace.customerInput")}: </span>
          )}
          {turnInputText(t, turn.input)}
        </p>
      )}
      {turn.reply !== null && (
        <p className="mt-0.5">
          <span className={muted}>{t("editor.sopTrace.reply")}: </span>
          {turn.reply}
        </p>
      )}

      {expanded && (
        <div className="mt-2 flex flex-col gap-2">
          {turn.bundles.length === 0 && turn.replyLlm.length === 0 && (
            <p className={muted}>{t("editor.sopTrace.noSteps")}</p>
          )}
          {turn.bundles.map((bundle) => (
            <BundleSection
              key={bundle.key}
              t={t}
              bundle={bundle}
              outputData={outputData}
              conversationMessages={conversationMessages}
            />
          ))}
          {turn.replyLlm.length > 0 && (
            <section>
              <h4 className="font-medium">{t("editor.sopTrace.replyLlm")}</h4>
              <ul className="mt-1 flex flex-col gap-1">
                {turn.replyLlm.map((e) => (
                  <LlmLine
                    key={e.id}
                    t={t}
                    event={e}
                    outputData={outputData}
                    conversationMessages={conversationMessages}
                  />
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {turn.highlights.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1" data-testid="sop-trace-highlights">
          {turn.highlights.map((e) => (
            <li
              key={e.id}
              className="rounded bg-amber-50 px-2 py-1 text-amber-900 dark:bg-amber-950 dark:text-amber-100"
            >
              {highlightText(t, e)}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function turnInputText(
  t: TFunction,
  input: NonNullable<SopTraceTurn["input"]>,
): string {
  switch (input.kind) {
    case "message":
      return input.text;
    case "confirmation":
      return t("editor.sopTrace.inputConfirmation", { decision: input.decision });
    case "choice":
      return t("editor.sopTrace.inputChoice", { procedureId: input.procedureId });
    case "approval":
      return t("editor.sopTrace.inputApproval", {
        decision: approvalStatusLabel(t, input.decision),
      });
    default:
      return t("editor.sopTrace.inputOther");
  }
}

/**
 * 요청 건 칩에 덧붙이는 승인 결과. 담당자가 거절한 요청 건과 고객이 취소한 요청 건은 상태가 모두 「취소」라
 * 이 문구로 가른다. 기다리는 동안에는 요청 건 상태가 이미 「승인 대기」라 부르지 않는다.
 */
function caseApprovalText(t: TFunction, approval: SopAgentCaseApproval): string {
  const status = approvalStatusLabel(t, approval.status);
  return t("editor.sopTrace.caseApproval", {
    status: approval.result
      ? `${status} · ${approvalResultLabel(t, approval.result)}`
      : status,
  });
}

const BUNDLE_TITLE = {
  cases: "editor.sopTrace.bundle.cases",
  procedures: "editor.sopTrace.bundle.procedures",
  values: "editor.sopTrace.bundle.values",
  validation: "editor.sopTrace.bundle.validation",
  tools: "editor.sopTrace.bundle.tools",
} as const;

function BundleSection({
  t,
  bundle,
  outputData,
  conversationMessages,
}: {
  t: TFunction;
  bundle: SopTraceBundle;
  outputData: unknown;
  conversationMessages?: ConversationItem[];
}) {
  return (
    <section data-testid={`sop-trace-bundle-${bundle.key}`}>
      <h4 className="font-medium">{t(BUNDLE_TITLE[bundle.key])}</h4>
      <ul className="mt-1 flex flex-col gap-1">
        {bundle.events.map((e) => (
          <li key={e.id} className="break-words">
            <EventLine t={t} event={e} />
          </li>
        ))}
        {bundle.llm.map((e) => (
          <LlmLine
            key={e.id}
            t={t}
            event={e}
            outputData={outputData}
            conversationMessages={conversationMessages}
          />
        ))}
      </ul>
    </section>
  );
}
