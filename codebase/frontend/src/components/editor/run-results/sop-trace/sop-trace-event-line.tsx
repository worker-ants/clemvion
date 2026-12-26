"use client";

import { useState } from "react";
import type { ConversationItem } from "@/lib/stores/execution-store";
import type { SopTraceEvent } from "@/lib/sop-trace/sop-trace-events";
import { useLocale, type TFunction } from "@/lib/i18n";
import { translateBackendError } from "@/lib/i18n/backend-labels";
import { cn } from "@/lib/utils/cn";
import { JsonContent } from "../renderers/presentation-renderers";
import { findSopLlmCallRecord, isAiMadeSource } from "./sop-trace-view-model";
import {
  approvalResultLabel,
  approvalStatusLabel,
  caseStatusLabel,
  endReasonLabel,
  errorClassLabel,
  formatTraceValue,
  handoffReasonLabel,
  toolCodeLabel,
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
        // 지식 저장소에서 찾은 이벤트에만 저장소가 실린다. 이름을 모르면 ID 를 보인다.
        const base = d.knowledgeBase ? rec(d.knowledgeBase) : null;
        // 한 문서의 청크가 여럿이면 문서 이름을 한 번만 적는다.
        const titles = [...new Set(results.map((item) => s(rec(item).title)).filter(Boolean))];
        return (
          <Line label={t(base ? "editor.sopTrace.event.knowledgeBaseSearch" : "editor.sopTrace.event.knowledgeSearch")}>
            {s(d.toolId)}
            {base && ` · ${s(base.name ?? base.id)}`}
            {d.ok === false ? (
              <>
                {` · ${t("editor.sopTrace.failed")}`}
                <ToolFailure t={t} errorClass={d.errorClass} code={d.code} />
              </>
            ) : (
              ` · ${t("editor.sopTrace.count", { count: results.length })}`
            )}
            {titles.length > 0 && <span className={muted}> ({titles.join(", ")})</span>}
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
    case "approval":
      return (
        <Line label={`${t("editor.sopTrace.event.approval")}:`}>
          {approvalStatusLabel(t, s(d.status))}
          {d.result ? ` · ${approvalResultLabel(t, s(d.result))}` : null}
          {d.closeReason ? <span className={muted}> ({s(d.closeReason)})</span> : null}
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

/**
 * 도구 호출 · 안내 문서 검색 실패의 분류와 실행기 코드(CLE-SOP-TOOL-OWNER 「실행기 코드」).
 * 분류 칩, 코드의 짧은 표기(분류 표기와 같으면 뺀다), 코드 원문을 보이고 한국어 화면이면 코드의 설명 문장
 * (`ERROR_KO`)을 한 줄 더 보인다. 영어 화면에는 설명 문장이 없다. 추적 이벤트에는 백엔드 영문 메시지가
 * 실리지 않아(CLE-SOP-EVAL-TRACE 「도구 호출」) 보일 원문이 없다.
 * 도구 호출에는 분류의 근거가 된 실행 층 코드(`sourceCode`, 예: `HTTP_4XX`)가 있으면 코드 원문 뒤에 보인다.
 */
function ToolFailure({
  t,
  errorClass,
  code,
  sourceCode,
}: {
  t: TFunction;
  errorClass: unknown;
  code: unknown;
  sourceCode?: unknown;
}) {
  const locale = useLocale();
  const cls = s(errorClass);
  const raw = s(code);
  const source = s(sourceCode);
  if (!cls && !raw && !source) return null;
  const classText = cls ? errorClassLabel(t, cls) : "";
  const codeText = raw ? toolCodeLabel(t, raw) : null;
  const message = raw ? translateBackendError(raw, undefined, locale, "") : "";
  return (
    <>
      {classText ? (
        <>
          {" "}
          <span className={chip} data-testid="sop-trace-error-class">
            {classText}
          </span>
        </>
      ) : null}
      {codeText && codeText !== classText ? ` ${codeText}` : null}
      {raw ? (
        <>
          {" "}
          <span className={cn(muted, "font-mono text-[11px]")}>{raw}</span>
        </>
      ) : null}
      {source ? (
        <>
          {" · "}
          <span className={muted} data-testid="sop-trace-source-code">
            {t("editor.sopTrace.sourceCode")}{" "}
            <span className="font-mono text-[11px]">{source}</span>
          </span>
        </>
      ) : null}
      {message ? (
        <span className={cn(muted, "block")} data-testid="sop-trace-error-message">
          {message}
        </span>
      ) : null}
    </>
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
      {!ok ? (
        <ToolFailure
          t={t}
          errorClass={data.errorClass}
          code={data.code}
          sourceCode={data.sourceCode}
        />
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
