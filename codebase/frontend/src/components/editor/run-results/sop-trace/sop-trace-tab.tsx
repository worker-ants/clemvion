"use client";

import { useMemo, useState } from "react";
import type { ConversationItem, NodeResult } from "@/lib/stores/execution-store";
import type { SopTraceEvent } from "@/lib/sop-trace/sop-trace-events";
import { useT, type TFunction } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";
import { formatDate } from "@/lib/utils/date";
import { JsonContent } from "../renderers/presentation-renderers";
import { useSopTrace } from "./use-sop-trace";
import {
  extractSopAgentResult,
  findSopLlmCallRecord,
  groupSopTraceTurns,
  isAiMadeSource,
  listSopTraceCases,
  summarizeSopTrace,
  type SopTraceBundle,
  type SopTraceTurn,
} from "./sop-trace-view-model";
import {
  caseStatusLabel,
  endReasonLabel,
  formatTraceValue,
  handoffReasonLabel,
  valueSourceLabel,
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

const muted = "text-[hsl(var(--muted-foreground))]";
const chip =
  "inline-flex items-center rounded-full border border-[hsl(var(--border))] px-2 py-0.5 text-[11px]";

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
          <span className={muted}>{t("editor.sopTrace.customerInput")}: </span>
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
    default:
      return t("editor.sopTrace.inputOther");
  }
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

function rec(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function s(value: unknown): string {
  return value === null || value === undefined ? "" : String(value);
}

function Line({ label, children }: { label: string; children?: React.ReactNode }) {
  return (
    <>
      <span className={muted}>{label}</span>
      {children !== undefined && children !== null && children !== "" && (
        <>
          {" "}
          {children}
        </>
      )}
    </>
  );
}

function EventLine({ t, event }: { t: TFunction; event: SopTraceEvent }) {
  const d = event.data;
  switch (event.type) {
    case "version":
      return (
        <Line label={t("editor.sopTrace.event.version")}>
          {`v${s(d.from)} → v${s(d.to)}`}
        </Line>
      );
    case "concept":
      return (
        <Line label={t("editor.sopTrace.event.concept")}>
          {d.primary ? s(d.primary) : t("editor.sopTrace.event.conceptNone")}
          {d.routed ? <span className={muted}> ({s(d.routed)})</span> : null}
        </Line>
      );
    case "case":
      if (d.dropped !== undefined) {
        return <Line label={t("editor.sopTrace.event.caseDropped")}>{s(event.caseId)}</Line>;
      }
      return (
        <Line label={t("editor.sopTrace.event.case")}>
          {`${s(event.caseId)} `}
          {d.prev ? `${caseStatusLabel(t, s(d.prev))} → ` : ""}
          {d.status ? caseStatusLabel(t, s(d.status)) : ""}
          {d.concept ? <span className={muted}> ({s(d.concept)})</span> : null}
        </Line>
      );
    case "candidates": {
      const items = Array.isArray(d.items) ? d.items : [];
      return (
        <Line label={t("editor.sopTrace.event.candidates")}>
          {t("editor.sopTrace.count", { count: items.length })}
          {d.selected ? ` · ${t("editor.sopTrace.selected", { id: s(d.selected) })}` : ""}
          {d.method ? <span className={muted}> ({s(d.method)})</span> : null}
        </Line>
      );
    }
    case "choice":
      return (
        <Line label={t("editor.sopTrace.event.choice")}>
          {s(d.state)}
          {Array.isArray(d.options) && d.options.length > 0
            ? `: ${d.options.map(s).join(", ")}`
            : ""}
          {d.procedureId ? ` → ${s(d.procedureId)}` : ""}
        </Line>
      );
    case "declined":
      return (
        <Line label={t("editor.sopTrace.event.declined")}>
          {`${s(d.procedureId)}: ${s(d.reason)}`}
        </Line>
      );
    case "transition":
      return (
        <Line label={t("editor.sopTrace.event.transition")}>
          {`${d.from ? s(d.from) : "—"} → ${s(d.to)}`}
          <span className={muted}> ({s(d.kind)})</span>
        </Line>
      );
    case "lock": {
      const key = rec(d.key);
      return (
        <Line label={t("editor.sopTrace.event.lock")}>
          {`${s(d.op)} ${s(key.classId)}=${s(key.value)}`}
          {d.holder ? <span className={muted}> ({s(d.holder)})</span> : null}
        </Line>
      );
    }
    case "acquire":
      return <AcquireLine t={t} data={d} />;
    case "knowledge":
      if (d.mode === "search") {
        const results = Array.isArray(d.results) ? d.results : [];
        return (
          <Line label={t("editor.sopTrace.event.knowledgeSearch")}>
            {s(d.toolId)}
            {d.ok === false
              ? ` · ${t("editor.sopTrace.failed")} ${s(d.errorClass)} ${s(d.code)}`
              : ` · ${t("editor.sopTrace.count", { count: results.length })}`}
          </Line>
        );
      }
      return (
        <Line label={t("editor.sopTrace.event.knowledgeInject")}>
          {Array.isArray(d.docIds) ? d.docIds.map(s).join(", ") : ""}
        </Line>
      );
    case "validation":
      return (
        <Line label={`${t("editor.sopTrace.event.validation")} (${s(d.layer)})`}>
          {`${s(d.target)} · `}
          <OkText t={t} ok={d.ok === true} />
          {d.reason ? <span className={muted}> {s(d.reason)}</span> : null}
        </Line>
      );
    case "automation":
      return (
        <Line label={t("editor.sopTrace.event.automation")}>
          {`${s(d.procedureId)} · ${s(d.level)}`}
          {d.raised === true ? (
            <span className={cn(chip, "ml-1")}>{t("editor.sopTrace.raised")}</span>
          ) : null}
        </Line>
      );
    case "confirm":
      return (
        <Line label={t("editor.sopTrace.event.confirm")}>
          {`${s(d.actionId)} · ${s(d.state)}`}
          {d.version !== undefined ? <span className={muted}> (v{s(d.version)})</span> : null}
        </Line>
      );
    case "tool_call":
      return <ToolCallLine t={t} data={d} />;
    default:
      return <Line label={event.type} />;
  }
}

function OkText({ t, ok }: { t: TFunction; ok: boolean }) {
  return ok ? (
    <span className="text-emerald-700 dark:text-emerald-300">{t("editor.sopTrace.ok")}</span>
  ) : (
    <span className="text-[hsl(var(--destructive))]">{t("editor.sopTrace.failed")}</span>
  );
}

function AcquireLine({ t, data }: { t: TFunction; data: Record<string, unknown> }) {
  if (data.ok !== true) {
    return (
      <Line label={t("editor.sopTrace.event.acquireFailed")}>
        {s(data.field)}
        {data.reason ? <span className={muted}> ({s(data.reason)})</span> : null}
      </Line>
    );
  }
  const source = typeof data.source === "string" ? data.source : null;
  return (
    <Line label={t("editor.sopTrace.event.acquire")}>
      {`${s(data.field)} = ${formatTraceValue(data.value)}`}
      {source && (
        <span className={cn(chip, "ml-1")} data-testid="sop-trace-source-chip">
          {valueSourceLabel(t, source)}
        </span>
      )}
      {isAiMadeSource(source) && (
        <span
          className={cn(chip, "ml-1 border-amber-400 text-amber-800 dark:text-amber-200")}
          data-testid="sop-trace-ai-made"
        >
          {t("editor.sopTrace.aiMade")}
        </span>
      )}
    </Line>
  );
}

function ToolCallLine({ t, data }: { t: TFunction; data: Record<string, unknown> }) {
  const owner = rec(data.owner);
  const ok = data.ok === true;
  return (
    <Line label={t("editor.sopTrace.event.toolCall")}>
      <span className="font-medium">{s(data.contractId)}</span>
      {data.operation ? <span className={muted}> · {s(data.operation)}</span> : null}
      {" · "}
      <OkText t={t} ok={ok} />
      {!ok && (data.errorClass || data.code) ? (
        <span className={muted}> ({[data.errorClass, data.code].filter(Boolean).map(s).join(" · ")})</span>
      ) : null}
      {typeof data.durationMs === "number" && (
        <span className={muted}> · {t("editor.sopTrace.durationMs", { ms: data.durationMs })}</span>
      )}
      {typeof data.attempt === "number" && data.attempt > 1 && (
        <span className={muted}> · {t("editor.sopTrace.attempt", { n: data.attempt })}</span>
      )}
      {owner.result ? (
        <span className={muted}> · {t("editor.sopTrace.owner", { result: s(owner.result) })}</span>
      ) : null}
      {data.dryRun === true && (
        <span className={cn(chip, "ml-1")} data-testid="sop-trace-mocked">
          {t("editor.sopTrace.mocked")}
        </span>
      )}
      {data.replayed === true && (
        <span className={cn(chip, "ml-1")}>{t("editor.sopTrace.replayed")}</span>
      )}
    </Line>
  );
}

function LlmLine({
  t,
  event,
  outputData,
  conversationMessages,
}: {
  t: TFunction;
  event: SopTraceEvent;
  outputData: unknown;
  conversationMessages?: ConversationItem[];
}) {
  const [open, setOpen] = useState(false);
  const d = event.data;
  const usage = rec(d.usage);
  const callIndex = typeof d.callIndex === "number" ? d.callIndex : null;
  const record =
    open && callIndex !== null
      ? findSopLlmCallRecord(outputData, conversationMessages, event.turnIndex, callIndex)
      : null;
  return (
    <li className="break-words" data-testid="sop-trace-llm">
      <span className={cn(chip, "mr-1")}>LLM</span>
      <span className="font-medium">{s(d.op)}</span>
      {d.model ? <span className={muted}> · {s(d.model)}</span> : null}
      {(usage.input !== undefined || usage.output !== undefined) && (
        <span className={muted}>
          {" · "}
          {t("editor.sopTrace.llmTokens", {
            input: s(usage.input ?? 0),
            output: s(usage.output ?? 0),
          })}
        </span>
      )}
      {typeof d.durationMs === "number" && (
        <span className={muted}> · {t("editor.sopTrace.durationMs", { ms: d.durationMs })}</span>
      )}
      {callIndex !== null && (
        <button
          type="button"
          className="ml-2 underline"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
        >
          {open ? t("editor.sopTrace.hideLlmRecord") : t("editor.sopTrace.showLlmRecord")}
        </button>
      )}
      {open &&
        (record ? (
          <div className="mt-1 flex flex-col gap-1">
            <span className={muted}>{t("editor.sopTrace.llmRequest")}</span>
            <JsonContent data={record.requestPayload} />
            <span className={muted}>{t("editor.sopTrace.llmResponse")}</span>
            <JsonContent data={record.responsePayload} />
          </div>
        ) : (
          <p className={cn("mt-1", muted)}>{t("editor.sopTrace.llmRecordMissing")}</p>
        ))}
    </li>
  );
}

function highlightText(t: TFunction, event: SopTraceEvent): string {
  const d = event.data;
  switch (event.type) {
    case "handoff":
      return `${t("editor.sopTrace.event.handoff")}: ${handoffReasonLabel(t, s(d.reason))}`;
    case "limit":
      return `${t("editor.sopTrace.event.limit")}: ${s(d.counter)} ${s(d.value)}/${s(d.limit)}`;
    case "error":
      return `${t("editor.sopTrace.event.error")} (${s(d.scope)} · ${s(d.kind)}): ${s(d.message)}`;
    case "unmatched":
      return `${t("editor.sopTrace.event.unmatched")} (${s(d.kind)})`;
    case "node_end": {
      const port = endReasonLabel(t, s(d.port));
      return d.handoffReason
        ? `${t("editor.sopTrace.event.nodeEnd")}: ${port} · ${handoffReasonLabel(t, s(d.handoffReason))}`
        : `${t("editor.sopTrace.event.nodeEnd")}: ${port}`;
    }
    default:
      return event.type;
  }
}
