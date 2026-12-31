/**
 * 재개 턴 에러에 핸들러가 미리 만든 노드 출력을 싣는 계약. 정본은 NERV `CLE-EXEC-STATE-TURNFAIL` 「마감 순서」와
 * 「보내는 이벤트」다.
 *
 * 핸들러가 에러 출력 · 턴 끝 기록 · 고객 응답을 다 만든 경우에 던지는 에러에 붙인다. SOP 에이전트와, 앞 LLM 호출이 끝난
 * 뒤에 실패한 AI 에이전트의 턴이 쓴다. 엔진의 턴 에러 처리는 붙은 값이 있으면 `endMultiTurnConversation` 을 부르지 않고 이 출력으로 노드
 * 실행을 마감한다. 붙은 값이 없는 에러는 `endMultiTurnConversation` 이 앞 턴까지의 값으로 출력을 만든다.
 */
const TURN_ERROR_OUTPUT = Symbol('turnErrorOutput');

export interface TurnErrorOutput {
  /**
   * 노드 실행에 저장할 에러 출력. 핸들러 반환과 같은 모양이다(`port: 'error'`, `status: 'ended'`). 턴 끝 기록(SOP 추적
   * 저장 행)과 `_retryState` 같은 최상위 내부 필드도 여기에 싣는다.
   */
  output: Record<string, unknown>;
  /**
   * 턴 처리가 고객에게 보일 응답을 만들었는가. 참이면 엔진이 실패 마감을 커밋한 뒤 출력의 `output.result.message` 를
   * `execution.ai_message` 로 보낸다.
   */
  hasReply: boolean;
}

/** 에러에 턴 에러 출력을 붙여 그대로 돌려준다. */
export function attachTurnErrorOutput<E extends Error>(
  err: E,
  value: TurnErrorOutput,
): E {
  Object.defineProperty(err, TURN_ERROR_OUTPUT, {
    value,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return err;
}

/** 에러에 붙은 턴 에러 출력. 없으면 null 이다. */
export function turnErrorOutputOf(err: unknown): TurnErrorOutput | null {
  if (!(err instanceof Error)) return null;
  const value = (err as unknown as Record<symbol, unknown>)[TURN_ERROR_OUTPUT];
  if (!value || typeof value !== 'object') return null;
  const candidate = value as Partial<TurnErrorOutput>;
  if (
    !candidate.output ||
    typeof candidate.output !== 'object' ||
    typeof candidate.hasReply !== 'boolean'
  ) {
    return null;
  }
  return candidate as TurnErrorOutput;
}
