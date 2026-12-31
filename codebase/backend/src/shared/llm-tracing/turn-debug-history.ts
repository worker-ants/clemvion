import type { LlmCallRecord, TurnDebugEntry } from './llm-call-record';

/** 멀티턴 노드의 `meta.turnDebug` 에 남기는 최근 턴 수 */
export const TURN_DEBUG_HISTORY_LIMIT = 50;

/** 방금 끝난 턴을 뺀 나머지 기록의 최대 크기. `JSON.stringify` 결과의 길이로 잰다. */
export const PAST_TURN_DEBUG_MAX_CHARS = 256_000;

const jsonLength = (value: unknown): number =>
  JSON.stringify(value)?.length ?? 0;

function withoutRequestPayload(call: LlmCallRecord): LlmCallRecord {
  const rest = { ...call };
  delete rest.requestPayload;
  return rest;
}

/**
 * 앞 턴까지의 기록에 방금 끝난 턴을 더하고 보관 범위에 맞춰 줄인다. 받은 배열과 항목은 바꾸지 않는다.
 *
 * 최근 {@link TURN_DEBUG_HISTORY_LIMIT} 턴만 남긴다. 앞 턴의 기록이 {@link PAST_TURN_DEBUG_MAX_CHARS} 를 넘으면
 * 오래된 호출부터 `requestPayload` 를 빼고 그래도 넘으면 오래된 턴부터 지운다. 방금 끝난 턴은 그대로 둔다.
 *
 * 규칙과 근거의 정본은 CLE-NODE-AGENT-OUTPUT-DEBUG 「멀티턴 기록의 보관 범위」다. SOP 에이전트는 쓰지 않는다.
 */
export function appendTurnDebug(
  history: readonly TurnDebugEntry[],
  current: TurnDebugEntry,
): TurnDebugEntry[] {
  const past = history.slice(-(TURN_DEBUG_HISTORY_LIMIT - 1));
  let size = jsonLength(past);

  for (let i = 0; i < past.length && size > PAST_TURN_DEBUG_MAX_CHARS; i++) {
    const { llmCalls } = past[i];
    if (!llmCalls) continue;
    const trimmed = llmCalls.map((call) => {
      if (size <= PAST_TURN_DEBUG_MAX_CHARS) return call;
      if (call.requestPayload === undefined) return call;
      const rest = withoutRequestPayload(call);
      size -= jsonLength(call) - jsonLength(rest);
      return rest;
    });
    past[i] = { ...past[i], llmCalls: trimmed };
  }

  while (past.length > 0 && size > PAST_TURN_DEBUG_MAX_CHARS) {
    past.shift();
    size = jsonLength(past);
  }
  return [...past, current];
}

/**
 * 저장된 노드 출력의 `meta.turnDebug` 에서 `turnCount` 턴까지의 기록을 읽는다. 모양이 다른 항목은 버린다.
 *
 * `turnCount` 는 끝난 턴의 수다. 그 뒤 번호의 기록이 있으면 이제 돌 턴과 번호가 겹치므로 뺀다.
 */
export function readTurnDebugHistory(
  outputData: unknown,
  turnCount: number,
): TurnDebugEntry[] {
  const meta = (outputData as { meta?: unknown } | null | undefined)?.meta;
  const stored = (meta as { turnDebug?: unknown } | null | undefined)
    ?.turnDebug;
  if (!Array.isArray(stored)) return [];
  return stored.filter((entry): entry is TurnDebugEntry => {
    const { turnIndex, llmCalls } = (entry ?? {}) as Partial<TurnDebugEntry>;
    return (
      typeof turnIndex === 'number' &&
      turnIndex <= turnCount &&
      (llmCalls === undefined || Array.isArray(llmCalls))
    );
  });
}
