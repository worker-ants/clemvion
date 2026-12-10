/**
 * 제공자 에러 분류별 재시도 정책. 근거: NERV `CLE-SOP-TURN-LLM` 「제공자 에러」 표.
 * 재시도는 어댑터에서만 한다. `LlmService.chat` 에는 `disableInnerRetry` 를 준다.
 */
import type { SopLlmErrorKind } from '../runner/sop-runner.types';

/** `rate_limit` 은 제공자가 알린 대기 시간이 이 값 이하일 때만 기다려 다시 한다. */
export const SOP_LLM_RATE_LIMIT_MAX_WAIT_MS = 10_000;

/** `unavailable` 재시도 전 지수 대기. 길이가 재시도 횟수다. */
export const SOP_LLM_UNAVAILABLE_BACKOFF_MS: readonly number[] = [1_000, 2_000];

/**
 * 질문 하나(형식 재질문은 따로 센다)에서 chat 을 부르는 최대 횟수. 분류마다 횟수를 따로 세도
 * 분류가 섞여 시도가 길어지지 않게 가장 큰 정책(`unavailable` 두 번 + 처음 한 번)으로 막는다.
 */
export const SOP_LLM_MAX_ATTEMPTS = 1 + SOP_LLM_UNAVAILABLE_BACKOFF_MS.length;

export interface SopLlmFailure {
  kind: SopLlmErrorKind;
  retryAfterMs: number | null;
  /** 빈 응답일 때 제공자가 준 끝난 이유 */
  finishReason?: string;
}

/**
 * 다시 하기 전 기다릴 시간(ms). 다시 하지 않으면 null 이다.
 * `retriesSoFar` 는 같은 분류로 이미 다시 한 횟수다.
 */
export function sopLlmRetryDelayMs(
  failure: SopLlmFailure,
  retriesSoFar: number,
): number | null {
  switch (failure.kind) {
    case 'quota':
    case 'auth':
    case 'invalid_request':
      return null;
    case 'rate_limit': {
      // 알린 대기 시간이 없으면 얼마나 기다려야 할지 모르므로 다시 하지 않는다.
      const wait = failure.retryAfterMs;
      return retriesSoFar < 1 &&
        wait !== null &&
        wait <= SOP_LLM_RATE_LIMIT_MAX_WAIT_MS
        ? wait
        : null;
    }
    case 'unavailable':
      return SOP_LLM_UNAVAILABLE_BACKOFF_MS[retriesSoFar] ?? null;
    case 'timeout':
      return retriesSoFar < 1 ? 0 : null;
    case 'empty_reply':
      return failure.finishReason !== 'length' && retriesSoFar < 1 ? 0 : null;
  }
}
