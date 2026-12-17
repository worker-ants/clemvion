/**
 * 추적 이벤트를 턴마다 나눈다. 위반 로그와 제품 지표 계산이 이 함수 하나로 턴을 나눈다.
 *
 * 위반 판정(`findSopStage1Violations`)은 확인과 호출을 같은 턴 안에서 짝짓는다. 두 곳이 턴을 다르게 나누면
 * 같은 이벤트에서 로그에 남은 위반 수와 리포트의 위반 수가 달라진다.
 */
export function groupSopEventsByTurn<T extends { turnIndex: number }>(
  events: readonly T[],
): T[][] {
  // 턴은 처음 나온 순서로, 한 턴의 이벤트는 넣은 순서로 둔다.
  const turns = new Map<number, T[]>();
  for (const event of events) {
    const turn = turns.get(event.turnIndex);
    if (turn) turn.push(event);
    else turns.set(event.turnIndex, [event]);
  }
  return [...turns.values()];
}
