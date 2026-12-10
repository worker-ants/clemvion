/**
 * SOP LLM 어댑터의 서버 설정. 근거: NERV `CLE-SOP-TURN-RESIL` 「한도」, `CLE-SOP-TURN-LLM` 「제공자 에러」.
 */

/** LLM 호출 시한(ms)의 기본값. 시도마다 건다. */
export const SOP_LLM_CALL_TIMEOUT_MS_DEFAULT = 60_000;

/**
 * `SOP_LLM_CALL_TIMEOUT_MS` 를 읽는다. 양의 정수만 받고 나머지는 기본 60초다.
 * AI 에이전트의 시한과 달리 `0`(시한 없음)을 받지 않는다. 진행 중인 턴은 이 시한 안에서 끝나야 한다(`CLE-SOP-TURN-RESIL`).
 * 호출마다 읽어서 테스트가 값을 바꿀 수 있다.
 */
export function sopLlmCallTimeoutMs(
  env: Record<string, string | undefined> = process.env,
): number {
  const raw = env.SOP_LLM_CALL_TIMEOUT_MS?.trim();
  if (!raw) return SOP_LLM_CALL_TIMEOUT_MS_DEFAULT;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0
    ? value
    : SOP_LLM_CALL_TIMEOUT_MS_DEFAULT;
}
