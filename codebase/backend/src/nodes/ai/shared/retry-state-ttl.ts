/**
 * 멀티턴 AI 노드의 `_retryState.expiresAt` 만료 시한. 정본은 NERV `CLE-EXEC-STATE-RETRY` 「`_retryState`」
 * (TTL 기본 60분, 환경 변수 `AI_RETRY_STATE_TTL_MINUTES` 로 바꾼다)다. AI 에이전트와 SOP 에이전트 노드가 같은 값을 쓴다.
 */
const DEFAULT_RETRY_STATE_TTL_MINUTES = 60;

/**
 * `process.env.AI_RETRY_STATE_TTL_MINUTES` 를 분 단위 양수로 읽는다. 없거나 숫자가 아니거나 0 이하면 기본값(60)이다.
 */
export function resolveRetryStateTtlMinutes(): number {
  const raw = process.env.AI_RETRY_STATE_TTL_MINUTES;
  if (raw === undefined || raw === '') return DEFAULT_RETRY_STATE_TTL_MINUTES;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_RETRY_STATE_TTL_MINUTES;
  }
  return parsed;
}

/** 지금부터 TTL 뒤의 시각(ISO 8601). `_retryState.expiresAt` 값이다. */
export function retryStateExpiresAt(nowMs: number = Date.now()): string {
  return new Date(nowMs + resolveRetryStateTtlMinutes() * 60_000).toISOString();
}
