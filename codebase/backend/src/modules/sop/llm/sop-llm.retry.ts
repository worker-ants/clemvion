/**
 * 제공자 에러 분류별 재시도 정책. 근거: NERV `CLE-SOP-TURN-LLM` 「제공자 에러」 표.
 * 어댑터(`SopLlmAdapter`)와 작성 실행이 함께 쓴다. `LlmService.chat` 에는 `disableInnerRetry` 를 주고 재시도는
 * `retrySopLlmCall` 에서만 한다.
 */
import type { SopLlmErrorKind } from '../runner/sop-runner.types';

/** `rate_limit` 은 제공자가 알린 대기 시간이 이 값을 넘으면 다시 하지 않는다. 이하면 알린 만큼 기다려 두 번까지 다시 한다. */
export const SOP_LLM_RATE_LIMIT_MAX_WAIT_MS = 10_000;

/**
 * 재시도 전 지수 대기. `unavailable` 과, 대기 시간을 알리지 않은 `rate_limit` 이 이 값만큼 기다린다.
 * 길이는 재시도 횟수이고 대기 시간을 알린 `rate_limit` 에도 적용된다.
 */
export const SOP_LLM_BACKOFF_MS: readonly number[] = [1_000, 2_000];

/**
 * 질문 하나(형식 재질문은 따로 센다)에서 하는 시도의 최대 횟수. 분류마다 횟수를 따로 세도
 * 분류가 섞여 시도가 길어지지 않게 가장 큰 정책(`unavailable` · `rate_limit` 두 번 + 처음 한 번)으로 막는다.
 * 횟수에 넣지 않는 되부르기(`SopLlmCallAgain`)는 세지 않는다.
 */
export const SOP_LLM_MAX_ATTEMPTS = 1 + SOP_LLM_BACKOFF_MS.length;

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
      // 횟수는 알린 대기 시간이 있든 없든 같다. 알리지 않았으면 전에 모델 SDK 가 하던 대로 짧은 지수 대기로 다시 한다.
      const backoff = SOP_LLM_BACKOFF_MS[retriesSoFar];
      if (backoff === undefined) return null;
      const wait = failure.retryAfterMs ?? backoff;
      return wait <= SOP_LLM_RATE_LIMIT_MAX_WAIT_MS ? wait : null;
    }
    case 'unavailable':
      return SOP_LLM_BACKOFF_MS[retriesSoFar] ?? null;
    case 'timeout':
      return retriesSoFar < 1 ? 0 : null;
    case 'empty_reply':
      return failure.finishReason !== 'length' && retriesSoFar < 1 ? 0 : null;
  }
}

/** 시도 하나의 결과. `result` 면 끝내고 `failure` 면 다시 할지 정한다. */
export type SopLlmAttempt<T, F extends SopLlmFailure = SopLlmFailure> =
  { result: T } | { failure: F };

/**
 * 실패로 세지 않고 곧바로 다시 부른다. 보낸 옵션 하나를 빼고 되부를 때처럼 같은 까닭으로 되풀이되지 않는 경우에만
 * 돌려준다. 그 보장은 `attempt` 가 한다.
 */
export interface SopLlmCallAgain {
  again: true;
}

export interface SopLlmRetryOptions<T, F extends SopLlmFailure> {
  /** 모델을 부른다. 취소로 끊겼거나 다시 해도 소용없으면 던져도 된다. 던진 에러는 그대로 나간다. */
  attempt: () => Promise<SopLlmAttempt<T, F> | SopLlmCallAgain>;
  /** 취소 신호가 끊겼으면 던진다. 던질 에러는 부르는 쪽이 정한다. */
  throwIfAborted: () => void;
  /** 다시 하기 전 대기. 취소 신호가 끊기면 reject 한다. */
  sleep: (ms: number) => Promise<void>;
  /** 더 부를 수 없으면 돌려줄 결과, 부를 수 있으면 null. 부르는 쪽에 호출 상한이 있을 때 준다. */
  stop?: () => T | null;
}

/**
 * 결과를 받거나 다시 하지 않을 실패가 나올 때까지 시도한다. 시도마다 `stop`, 취소 신호, 호출 순서로 본다.
 * 다시 하지 않을 실패는 던지지 않고 돌려준다. 에러로 바꿀지는 부르는 쪽이 정한다.
 */
export async function retrySopLlmCall<
  T,
  F extends SopLlmFailure = SopLlmFailure,
>({
  attempt,
  throwIfAborted,
  sleep,
  stop,
}: SopLlmRetryOptions<T, F>): Promise<SopLlmAttempt<T, F>> {
  const retries = new Map<SopLlmErrorKind, number>();
  let attempts = 0;
  for (;;) {
    const stopped = stop?.() ?? null;
    if (stopped !== null) return { result: stopped };
    throwIfAborted();
    const outcome = await attempt();
    if ('again' in outcome) continue;
    if ('result' in outcome) return outcome;
    attempts += 1;
    const { failure } = outcome;
    const used = retries.get(failure.kind) ?? 0;
    const wait =
      attempts < SOP_LLM_MAX_ATTEMPTS
        ? sopLlmRetryDelayMs(failure, used)
        : null;
    if (wait === null) return outcome;
    retries.set(failure.kind, used + 1);
    if (wait > 0) {
      try {
        await sleep(wait);
      } catch (err) {
        throwIfAborted();
        throw err;
      }
    }
  }
}
