import { resolveRetryStateTtlMinutes } from './retry-state-ttl';

/**
 * 제공자가 알린 대기 시간(ms)을 AI 노드 에러의 `details.retryAfterSec`(초, 올림)으로 바꾸는 규칙. 경로마다 어느 함수를
 * 쓰는지는 [AI 에이전트 노드 에러 처리 「대기 시간 상한은 다시 시도할 수 있는 경로에만 둔다」](CLE-NODE-AGENT-ERROR) 의
 * 표가 정본이다. 제공자 에러에서 대기 시간을 읽는 일은 `extractRetryAfterMs` 가 한다.
 */

/**
 * 상한 없이 바꾼다. 알린 값이 없거나 0 이하거나 유한한 수가 아니면 `undefined` 다. `_retryState` 를 만들지 않는 경로
 * (AI 에이전트 단일 턴 · 정보 추출기 · 텍스트 분류기)가 쓴다.
 */
export function retryAfterSecOf(
  retryAfterMs: number | null | undefined,
): number | undefined {
  if (typeof retryAfterMs !== 'number' || !Number.isFinite(retryAfterMs)) {
    return undefined;
  }
  return retryAfterMs > 0 ? Math.ceil(retryAfterMs / 1000) : undefined;
}

/**
 * `_retryState` 를 만드는 경로(SOP 에이전트 · AI 에이전트 멀티턴)가 쓴다. {@link retryAfterSecOf} 에 더해 `_retryState`
 * 만료 시한 이상도 `undefined` 다. 서버는 이 시간이 지나기 전의 재시도를 거절하므로 만료 시한보다 긴 값을 실으면
 * 재시도할 수 있는 때가 없다.
 */
export function retryAfterSecWithinRetryState(
  retryAfterMs: number | null | undefined,
): number | undefined {
  const seconds = retryAfterSecOf(retryAfterMs);
  if (seconds === undefined) return undefined;
  return seconds < resolveRetryStateTtlMinutes() * 60 ? seconds : undefined;
}
