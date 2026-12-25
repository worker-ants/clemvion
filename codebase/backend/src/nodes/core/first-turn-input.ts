/**
 * 재개할 수 있는 노드가 첫 진입에서 고객 입력을 이미 갖고 있을 때 엔진에 넘기는 값. 정본은 NERV `CLE-NODE-SOP-CARRY`
 * 「첫 턴」이다.
 *
 * 핸들러는 입력 대기 출력의 `_resumeState` 에 {@link FIRST_TURN_INPUT_FIELD} 로 싣는다. 엔진은 대기에 들어가기 직전에
 * 꺼내면서 지우고, 있으면 대기에 들어가지 않은 채 그 입력으로 재개 턴을 한 번 돌린다. 노드 유형은 가리지 않는다.
 *
 * `_resumeState` 는 핸들러만 만든다. 노드 설정이나 표현식으로는 이 값을 넣을 수 없다. 저장하는 체크포인트에도 없으므로
 * 되살린 대기에서는 첫 턴이 돌지 않는다.
 */
export const FIRST_TURN_INPUT_FIELD = 'firstTurnInput';

export interface FirstTurnInput {
  /** 첫 턴의 고객 메시지 */
  message: string;
  /** 첫 턴을 실제로 돌릴 때만 재개 상태에 더하는 필드. 대기에 들어가면 버린다 */
  resumeFields?: Record<string, unknown>;
}

/**
 * 지금 도는 턴의 고객 메시지를 앞 노드가 이미 받아 기록했다는 표지. 핸들러가 {@link FirstTurnInput.resumeFields} 에 `true`
 * 로 싣고, 그 턴이 대기나 포트로 끝나면 지운다. 체크포인트와 재시도 상태에는 남긴다.
 */
export const CARRIED_OVER_FIELD = 'carriedOver';

/**
 * {@link CARRIED_OVER_FIELD} 표지가 있는 턴인가. 그런 턴은 고객 메시지를 대화 스레드에 다시 쌓지 않고 새 메시지로
 * 알리지도 않는다. 서버가 죽어 다시 돌리는 턴과 재시도한 턴도 같다.
 */
export function isCarriedOverTurn(
  resumeState: Record<string, unknown>,
): boolean {
  return resumeState[CARRIED_OVER_FIELD] === true;
}

/** 재개 상태에서 첫 턴의 입력을 꺼내고 지운다. 없으면 null 이다. */
export function takeFirstTurnInput(
  resumeState: Record<string, unknown>,
): FirstTurnInput | null {
  const input = resumeState[FIRST_TURN_INPUT_FIELD] as
    FirstTurnInput | undefined;
  delete resumeState[FIRST_TURN_INPUT_FIELD];
  return input ?? null;
}
