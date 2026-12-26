import type { SopAgentEndReason } from "@workflow/ai-end-reason";
import type { TFunction, TranslationKey } from "@/lib/i18n";

/**
 * 「절차 추적」 탭의 값 → 화면 문구. 사전에 없는 값(서버가 새 값을 더한 경우)은 원래 값을 그대로 보인다.
 * 처리 넘김 사유의 표기는 NERV `CLE-NODE-SOP` 「처리 넘김 출력」, 요청 건 상태는 `CLE-SOP-TURN-CASE`,
 * 값 출처 태그는 `CLE-SOP-TURN-VALID` 「값 출처 태그」, 도구 실행기의 에러 분류와 코드는
 * `CLE-SOP-TOOL-OWNER` 「실행기 코드」를 따른다. 고객 요청 승인의 상태와 처리 결과는
 * `CLE-SOP-APPROVAL-DATA` 「상태」를 따른다.
 */

/** 키를 `SopAgentEndReason` 으로 묶어 종료 사유가 늘었는데 라벨을 빠뜨리면 타입 검사에서 걸리게 한다. */
const END_REASON: Readonly<Record<SopAgentEndReason, TranslationKey>> = {
  completed: "editor.sopTrace.endReason.completed",
  handoff: "editor.sopTrace.endReason.handoff",
  user_ended: "editor.sopTrace.endReason.user_ended",
  max_turns: "editor.sopTrace.endReason.max_turns",
  out_of_scope: "editor.sopTrace.endReason.out_of_scope",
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
  awaiting_approval: "editor.sopTrace.caseStatus.awaiting_approval",
  blocked_on_lock: "editor.sopTrace.caseStatus.blocked_on_lock",
  idle: "editor.sopTrace.caseStatus.idle",
  done: "editor.sopTrace.caseStatus.done",
  cancelled: "editor.sopTrace.caseStatus.cancelled",
  handed_off: "editor.sopTrace.caseStatus.handed_off",
};

const APPROVAL_STATUS: Readonly<Record<string, TranslationKey>> = {
  pending: "editor.sopTrace.approvalStatus.pending",
  approved: "editor.sopTrace.approvalStatus.approved",
  rejected: "editor.sopTrace.approvalStatus.rejected",
  expired: "editor.sopTrace.approvalStatus.expired",
  closed: "editor.sopTrace.approvalStatus.closed",
};

const APPROVAL_RESULT: Readonly<Record<string, TranslationKey>> = {
  executed: "editor.sopTrace.approvalResult.executed",
  failed: "editor.sopTrace.approvalResult.failed",
  unknown: "editor.sopTrace.approvalResult.unknown",
  not_run: "editor.sopTrace.approvalResult.not_run",
  not_applied: "editor.sopTrace.approvalResult.not_applied",
};

const VALUE_SOURCE: Readonly<Record<string, TranslationKey>> = {
  user: "editor.sopTrace.source.user",
  "user-classified": "editor.sopTrace.source.userClassified",
  api: "editor.sopTrace.source.api",
  "previous-output": "editor.sopTrace.source.previousOutput",
  "llm-composed": "editor.sopTrace.source.llmComposed",
  default: "editor.sopTrace.source.default",
};

/**
 * 도구 실행기 에러 분류 7개(백엔드 `SopErrorClass`).
 * @internal — exported for parity guard (`__tests__/sop-trace-labels.test.ts`).
 */
export const ERROR_CLASS: Readonly<Record<string, TranslationKey>> = {
  not_found: "editor.sopTrace.errorClass.not_found",
  invalid_input: "editor.sopTrace.errorClass.invalid_input",
  rejected: "editor.sopTrace.errorClass.rejected",
  auth: "editor.sopTrace.errorClass.auth",
  unavailable: "editor.sopTrace.errorClass.unavailable",
  unknown_outcome: "editor.sopTrace.errorClass.unknown_outcome",
  output_mismatch: "editor.sopTrace.errorClass.output_mismatch",
};

/**
 * 도구 실행기 코드 23개(백엔드 `SOP_TOOL_CODES`)의 짧은 표기. 설명 문장은 `ERROR_KO` 에 있다.
 * @internal — exported for parity guard (`__tests__/sop-trace-labels.test.ts`).
 */
export const TOOL_CODE: Readonly<Record<string, TranslationKey>> = {
  SOP_TOOL_NOT_FOUND: "editor.sopTrace.toolCode.notFound",
  SOP_TOOL_INVALID_INPUT: "editor.sopTrace.toolCode.invalidInput",
  SOP_TOOL_REJECTED: "editor.sopTrace.toolCode.rejected",
  SOP_TOOL_ALREADY_APPLIED: "editor.sopTrace.toolCode.alreadyApplied",
  SOP_TOOL_AUTH_FAILED: "editor.sopTrace.toolCode.authFailed",
  SOP_TOOL_SCOPE_MISSING: "editor.sopTrace.toolCode.scopeMissing",
  SOP_TOOL_ROLE_DENIED: "editor.sopTrace.toolCode.roleDenied",
  SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH:
    "editor.sopTrace.toolCode.principalSourceMismatch",
  SOP_TOOL_CONTRACT_NOT_FOUND: "editor.sopTrace.toolCode.contractNotFound",
  SOP_TOOL_NO_CONNECTION: "editor.sopTrace.toolCode.noConnection",
  SOP_TOOL_NO_WORKFLOW: "editor.sopTrace.toolCode.noWorkflow",
  SOP_TOOL_WORKFLOW_NOT_CALLABLE: "editor.sopTrace.toolCode.workflowNotCallable",
  SOP_TOOL_BINDING_INVALID: "editor.sopTrace.toolCode.bindingInvalid",
  SOP_TOOL_CALL_INVALID: "editor.sopTrace.toolCode.callInvalid",
  SOP_TOOL_SEARCH_NOT_CONFIGURED: "editor.sopTrace.toolCode.searchNotConfigured",
  SOP_TOOL_UNAVAILABLE: "editor.sopTrace.toolCode.unavailable",
  SOP_TOOL_TIMEOUT: "editor.sopTrace.toolCode.timeout",
  SOP_TOOL_TARGET_BUSY: "editor.sopTrace.toolCode.targetBusy",
  SOP_TOOL_LEDGER_UNAVAILABLE: "editor.sopTrace.toolCode.ledgerUnavailable",
  SOP_TOOL_SEARCH_UNAVAILABLE: "editor.sopTrace.toolCode.searchUnavailable",
  SOP_TOOL_UNKNOWN_OUTCOME: "editor.sopTrace.toolCode.unknownOutcome",
  SOP_TOOL_ALREADY_STARTED: "editor.sopTrace.toolCode.alreadyStarted",
  SOP_TOOL_OUTPUT_MISMATCH: "editor.sopTrace.toolCode.outputMismatch",
};

function lookup(
  table: Readonly<Record<string, TranslationKey>>,
  value: string,
): TranslationKey | undefined {
  return Object.prototype.hasOwnProperty.call(table, value)
    ? table[value]
    : undefined;
}

function label(
  t: TFunction,
  table: Readonly<Record<string, TranslationKey>>,
  value: string,
): string {
  const key = lookup(table, value);
  return key ? t(key) : value;
}

export const endReasonLabel = (t: TFunction, v: string) =>
  label(t, END_REASON, v);
export const handoffReasonLabel = (t: TFunction, v: string) =>
  label(t, HANDOFF_REASON, v);
export const caseStatusLabel = (t: TFunction, v: string) =>
  label(t, CASE_STATUS, v);
/** 결정 턴 입력의 `decision`(`approved` · `rejected` · `expired`)도 상태와 같은 값이라 이 표기를 쓴다. */
export const approvalStatusLabel = (t: TFunction, v: string) =>
  label(t, APPROVAL_STATUS, v);
export const approvalResultLabel = (t: TFunction, v: string) =>
  label(t, APPROVAL_RESULT, v);
export const valueSourceLabel = (t: TFunction, v: string) =>
  label(t, VALUE_SOURCE, v);
export const errorClassLabel = (t: TFunction, v: string) =>
  label(t, ERROR_CLASS, v);

/** 실행기 코드의 짧은 표기. 사전에 없는 코드는 null 이다(코드는 화면에 따로 보이므로 원래 값을 되풀이하지 않는다). */
export function toolCodeLabel(t: TFunction, code: string): string | null {
  const key = lookup(TOOL_CODE, code);
  return key ? t(key) : null;
}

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
