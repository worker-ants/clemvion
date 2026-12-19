import type { SopLlmErrorKind } from '../../../modules/sop/runner';
import { ErrorCode } from '../../core/error-codes';
import { resolveRetryStateTtlMinutes } from '../shared/retry-state-ttl';

/**
 * SOP 에이전트 노드가 재개 턴에서 던지는 에러. 엔진의 턴 에러 처리(`extractAiTurnErrorPayload`)가 `code` 와
 * `details` 를 읽어 `endMultiTurnConversation` 의 에러 페이로드로 넘긴다. 코드표는
 * [실행과 확인 카드 「에러 코드」](CLE-NODE-SOP-EXEC#에러-코드)다.
 */
export class SopNodeError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(
    code: string,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'SopNodeError';
    this.code = code;
    this.details = details;
  }
}

/**
 * LLM 에러 분류마다의 코드와 재시도 가능 여부. 같은 코드는 AI 에이전트 노드와 같은 값이다. 빈 응답은 어댑터가 이미
 * 다시 물었으므로 노드 재시도 대상이 아니다([SOP 턴 처리 — LLM 연산 「Rationale」](CLE-SOP-TURN-LLM#rationale)).
 */
const LLM_ERROR_TABLE: Record<
  SopLlmErrorKind,
  { code: string; retryable: boolean }
> = {
  rate_limit: { code: ErrorCode.LLM_RATE_LIMIT, retryable: true },
  unavailable: { code: ErrorCode.LLM_CALL_FAILED, retryable: true },
  timeout: { code: ErrorCode.LLM_CALL_FAILED, retryable: true },
  empty_reply: { code: ErrorCode.LLM_RESPONSE_INVALID, retryable: false },
  quota: { code: ErrorCode.LLM_CALL_FAILED, retryable: false },
  auth: { code: ErrorCode.LLM_CALL_FAILED, retryable: false },
  invalid_request: { code: ErrorCode.LLM_CALL_FAILED, retryable: false },
};

function isLlmErrorKind(value: unknown): value is SopLlmErrorKind {
  return typeof value === 'string' && value in LLM_ERROR_TABLE;
}

/**
 * 제공자가 알린 대기 시간을 `details.retryAfterSec`(초, 올림)으로 바꾼다. 0 이하거나 `_retryState` 만료 시한 이상이면
 * 싣지 않는다. 서버는 이 시간이 지나기 전의 재시도를 거절하므로 만료 시한보다 긴 값을 실으면 재시도할 수 있는 때가
 * 없다([SOP 에이전트 노드 출력 「에러」](CLE-NODE-SOP-OUTPUT#case-에러)).
 */
function retryAfterSecOf(retryAfterMs: number | undefined): number | undefined {
  if (retryAfterMs === undefined || !(retryAfterMs > 0)) return undefined;
  const seconds = Math.ceil(retryAfterMs / 1000);
  return seconds < resolveRetryStateTtlMinutes() * 60 ? seconds : undefined;
}

/**
 * 턴 결과가 `error` 일 때 던질 에러. 분류 원문은 `details.llmErrorClass` 에 싣는다. `retryAfterMs` 는 제공자가 알린
 * 대기 시간이다.
 */
export function sopLlmTurnError(
  kind: SopLlmErrorKind,
  retryAfterMs?: number,
): SopNodeError {
  const retryAfterSec = retryAfterSecOf(retryAfterMs);
  return new SopNodeError(
    LLM_ERROR_TABLE[kind].code,
    `SOP turn failed: LLM call failed (${kind}).`,
    {
      llmErrorClass: kind,
      ...(retryAfterSec !== undefined ? { retryAfterSec } : {}),
    },
  );
}

/**
 * 에러 출력의 `details.retryable`. SOP 노드 코드는 모두 false 이고 LLM 에러는 분류로 정한다. 엔진의 일반 분류는
 * 명시 코드를 재시도할 수 없다고 보므로(`classifyLlmError`) 여기서 다시 정한다.
 */
export function sopErrorRetryable(
  code: string,
  details: Record<string, unknown>,
): boolean {
  const kind = details.llmErrorClass;
  if (isLlmErrorKind(kind) && LLM_ERROR_TABLE[kind].code === code) {
    return LLM_ERROR_TABLE[kind].retryable;
  }
  return false;
}

/** 노드 출력의 `output.error`. `details.retryable` 은 늘 싣는다. */
export interface SopErrorBlock {
  code: string;
  message: string;
  details: Record<string, unknown> & { retryable: boolean };
}

/**
 * 에러 코드 · 메시지 · 세부로 `output.error` 를 만든다. `retryable` 은 {@link sopErrorRetryable} 로 다시 정한다.
 * 재시도할 수 없으면 `retryAfterSec` 을 뺀다.
 */
export function sopErrorBlock(
  code: string,
  message: string,
  details: unknown,
): SopErrorBlock {
  const base =
    details && typeof details === 'object'
      ? { ...(details as Record<string, unknown>) }
      : {};
  const retryable = sopErrorRetryable(code, base);
  if (!retryable) delete base.retryAfterSec;
  return { code, message, details: { ...base, retryable } };
}
