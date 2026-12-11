"use client";

import { useState } from "react";
import type { ConversationItem } from "@/lib/stores/execution-store";
import type { SopTraceEvent } from "@/lib/sop-trace/sop-trace-events";
import type { TFunction } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";
import { JsonContent } from "../renderers/presentation-renderers";
import { findSopLlmCallRecord, isAiMadeSource } from "./sop-trace-view-model";
import {
  caseStatusLabel,
  endReasonLabel,
  formatTraceValue,
  handoffReasonLabel,
  valueSourceLabel,
} from "./sop-trace-labels";

/**
 * 「절차 추적」 탭의 이벤트 줄 렌더러. 탭 컨테이너(`sop-trace-tab.tsx`)에서 나눴다.
 * 이벤트 type 마다 한 줄 문구를 만든다. 받은 값은 서버가 이미 가린 값이라 다시 가리지 않는다.
 */

export const muted = "text-[hsl(var(--muted-foreground))]";
export const chip =
  "inline-flex items-center rounded-full border border-[hsl(var(--border))] px-2 py-0.5 text-[11px]";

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

export function EventLine({ t, event }: { t: TFunction; event: SopTraceEvent }) {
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

export function LlmLine({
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

export function highlightText(t: TFunction, event: SopTraceEvent): string {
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
