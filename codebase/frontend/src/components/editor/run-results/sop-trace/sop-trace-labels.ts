import type { TFunction, TranslationKey } from "@/lib/i18n";

/**
 * 「절차 추적」 탭의 값 → 화면 문구. 사전에 없는 값(서버가 새 값을 더한 경우)은 원래 값을 그대로 보인다.
 * 처리 넘김 사유의 표기는 NERV `CLE-NODE-SOP` 「처리 넘김 출력」, 요청 건 상태는 `CLE-SOP-TURN-CASE`,
 * 값 출처 태그는 `CLE-SOP-TURN-VALID` 「값 출처 태그」를 따른다.
 */

const END_REASON: Readonly<Record<string, TranslationKey>> = {
  completed: "editor.sopTrace.endReason.completed",
  handoff: "editor.sopTrace.endReason.handoff",
  user_ended: "editor.sopTrace.endReason.user_ended",
  max_turns: "editor.sopTrace.endReason.max_turns",
  error: "editor.sopTrace.endReason.error",
};

const HANDOFF_REASON: Readonly<Record<string, TranslationKey>> = {
  customer_request: "editor.sopTrace.handoffReason.customer_request",
  unavailable: "editor.sopTrace.handoffReason.unavailable",
  approval_required: "editor.sopTrace.handoffReason.approval_required",
  validation_failed: "editor.sopTrace.handoffReason.validation_failed",
  tool_failed: "editor.sopTrace.handoffReason.tool_failed",
  limit: "editor.sopTrace.handoffReason.limit",
};

const CASE_STATUS: Readonly<Record<string, TranslationKey>> = {
  pending: "editor.sopTrace.caseStatus.pending",
  active: "editor.sopTrace.caseStatus.active",
  asking: "editor.sopTrace.caseStatus.asking",
  awaiting_choice: "editor.sopTrace.caseStatus.awaiting_choice",
  awaiting_confirm: "editor.sopTrace.caseStatus.awaiting_confirm",
  blocked_on_lock: "editor.sopTrace.caseStatus.blocked_on_lock",
  idle: "editor.sopTrace.caseStatus.idle",
  done: "editor.sopTrace.caseStatus.done",
  cancelled: "editor.sopTrace.caseStatus.cancelled",
  handed_off: "editor.sopTrace.caseStatus.handed_off",
};

const VALUE_SOURCE: Readonly<Record<string, TranslationKey>> = {
  user: "editor.sopTrace.source.user",
  "user-classified": "editor.sopTrace.source.userClassified",
  api: "editor.sopTrace.source.api",
  "previous-output": "editor.sopTrace.source.previousOutput",
  "llm-composed": "editor.sopTrace.source.llmComposed",
  default: "editor.sopTrace.source.default",
};

function label(
  t: TFunction,
  table: Readonly<Record<string, TranslationKey>>,
  value: string,
): string {
  const key = Object.prototype.hasOwnProperty.call(table, value)
    ? table[value]
    : undefined;
  return key ? t(key) : value;
}

export const endReasonLabel = (t: TFunction, v: string) =>
  label(t, END_REASON, v);
export const handoffReasonLabel = (t: TFunction, v: string) =>
  label(t, HANDOFF_REASON, v);
export const caseStatusLabel = (t: TFunction, v: string) =>
  label(t, CASE_STATUS, v);
export const valueSourceLabel = (t: TFunction, v: string) =>
  label(t, VALUE_SOURCE, v);

/** 값 한 개를 한 줄로 줄여 보인다. 객체는 JSON 으로 쓰고 길면 자른다. */
export function formatTraceValue(value: unknown, max = 120): string {
  let text: string;
  if (value === undefined) return "";
  if (typeof value === "string") text = value;
  else {
    try {
      text = JSON.stringify(value) ?? String(value);
    } catch {
      text = String(value);
    }
  }
  return text.length > max ? `${text.slice(0, max)}…` : text;
}
