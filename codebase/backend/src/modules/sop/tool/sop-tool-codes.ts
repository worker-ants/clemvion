import type { SopErrorClass, SopToolFailure } from './sop-tool.types';

/**
 * 실행기 코드와 분류 · 고정 메시지. 정본은 NERV `CLE-SOP-TOOL-OWNER` 「실행기 코드」 표다.
 *
 * 이 코드는 노드 `output.error.code` 로 나가지 않는다. 처리 넘김 출력의 `detail` 과 추적 이벤트 `tool_call` 에 실린다
 * (`CLE-NODE-SOP-EXEC` 「도구 실행기 코드」). 그래서 노드 에러 코드 목록(`nodes/core/error-codes.ts`)에 두지 않고
 * 실행기 모듈에 둔다. 에러 코드 카탈로그는 `CLE-API-ERRCODES-SOP` §6.27 표에 같은 코드와 분류를 등재한다.
 * `sop-tool-codes.spec.ts` 가 두 스펙 미러와 이 표를 견준다.
 *
 * 메시지는 코드마다 정한 고정 문장이다. 외부 응답 본문 · 상대 메시지 · 인자 값을 넣지 않는다.
 */
export const SOP_TOOL_CODES = {
  SOP_TOOL_NOT_FOUND: {
    errorClass: 'not_found',
    message: 'The requested item was not found.',
  },
  SOP_TOOL_INVALID_INPUT: {
    errorClass: 'invalid_input',
    message: 'The tool input does not match the contract.',
  },
  SOP_TOOL_REJECTED: {
    errorClass: 'rejected',
    message: 'The service rejected the request.',
  },
  SOP_TOOL_ALREADY_APPLIED: {
    errorClass: 'rejected',
    message: 'The request has already been applied.',
  },
  SOP_TOOL_AUTH_FAILED: {
    errorClass: 'auth',
    message: 'The tool connection or its configuration is not usable.',
  },
  SOP_TOOL_SCOPE_MISSING: {
    errorClass: 'auth',
    message: 'The connection lacks the permission scope this tool needs.',
  },
  SOP_TOOL_ROLE_DENIED: {
    errorClass: 'auth',
    message: 'The caller does not have a role this tool requires.',
  },
  SOP_TOOL_PRINCIPAL_SOURCE_MISMATCH: {
    errorClass: 'auth',
    message: 'The customer identity does not belong to the connected shop.',
  },
  SOP_TOOL_CONTRACT_NOT_FOUND: {
    errorClass: 'auth',
    message: 'The tool contract was not found in the approved version.',
  },
  SOP_TOOL_NO_CONNECTION: {
    errorClass: 'auth',
    message: 'No connection is configured for the tool binding service.',
  },
  SOP_TOOL_NO_WORKFLOW: {
    errorClass: 'auth',
    message: 'No workflow is chosen for the tool binding.',
  },
  SOP_TOOL_WORKFLOW_NOT_CALLABLE: {
    errorClass: 'auth',
    message: 'The chosen workflow cannot be called by a tool.',
  },
  SOP_TOOL_BINDING_INVALID: {
    errorClass: 'auth',
    message: 'The tool binding is invalid.',
  },
  SOP_TOOL_CALL_INVALID: {
    errorClass: 'auth',
    message: 'A write tool was called without an action key.',
  },
  SOP_TOOL_SEARCH_NOT_CONFIGURED: {
    errorClass: 'auth',
    message: 'Guide search is not configured.',
  },
  SOP_TOOL_UNAVAILABLE: {
    errorClass: 'unavailable',
    message: 'The service is temporarily unavailable.',
  },
  SOP_TOOL_TIMEOUT: {
    errorClass: 'unavailable',
    message: 'The tool call timed out.',
  },
  SOP_TOOL_TARGET_BUSY: {
    errorClass: 'unavailable',
    message: 'Another request is changing the same target.',
  },
  SOP_TOOL_LEDGER_UNAVAILABLE: {
    errorClass: 'unavailable',
    message: 'The tool call could not be recorded.',
  },
  SOP_TOOL_SEARCH_UNAVAILABLE: {
    errorClass: 'unavailable',
    message: 'Guide search is temporarily unavailable.',
  },
  SOP_TOOL_UNKNOWN_OUTCOME: {
    errorClass: 'unknown_outcome',
    message: 'It is unknown whether the request was applied.',
  },
  SOP_TOOL_ALREADY_STARTED: {
    errorClass: 'unknown_outcome',
    message: 'The same action has already been started.',
  },
  SOP_TOOL_OUTPUT_MISMATCH: {
    errorClass: 'output_mismatch',
    message: 'The service response does not match the contract output.',
  },
} as const satisfies Record<
  string,
  { errorClass: SopErrorClass; message: string }
>;

export type SopToolCode = keyof typeof SOP_TOOL_CODES;

/** 코드 하나로 실패 결과의 앞부분을 만든다. 분류와 메시지는 표에서 읽는다. */
export function sopToolFailure(
  code: SopToolCode,
  extra: { sourceCode?: string; retryAfterMs?: number } = {},
): SopToolFailure {
  const { errorClass, message } = SOP_TOOL_CODES[code];
  return {
    ok: false,
    errorClass,
    code,
    message,
    ...(extra.sourceCode !== undefined ? { sourceCode: extra.sourceCode } : {}),
    ...(extra.retryAfterMs !== undefined
      ? { retryAfterMs: extra.retryAfterMs }
      : {}),
  };
}
