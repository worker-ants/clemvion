import type {
  ProcedureBookAcquireStep,
  ProcedureBookNeed,
} from './procedure-book-definition.schema';

/**
 * `ask` 앞의 획득 단계. `ask` 가 없으면 모든 단계다. runner 는 `ask` 에서 고객에게 묻고 멈추므로 그 뒤의 단계는 실행하지
 * 않는다. 승인 검증과 runner 가 이 함수를 함께 쓴다.
 * 근거: NERV `CLE-SOP-BOOK-CHECK-DEFINITION` 「목록에서 고르는 값」, `CLE-SOP-TURN-VALID` 「답할 수 없는 값」.
 */
export function stepsBeforeAsk(
  need: Pick<ProcedureBookNeed, 'acquire'>,
): ProcedureBookAcquireStep[] {
  const askAt = need.acquire.indexOf('ask');
  return askAt < 0 ? need.acquire : need.acquire.slice(0, askAt);
}
