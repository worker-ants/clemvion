import type { ExecutionData } from "../api/executions";

/**
 * 마지막 턴 재시도가 도는 실행인지(CLE-EXEC-STATE-RETRY). 서버는 재시도 턴이 끝날 때까지 상태를
 * `failed` 로 두고 종료 시각만 비운다. 재시도 중이 아니면 `failed` 로 바꿀 때 종료 시각을 늘 함께 적는다.
 * 백엔드의 같은 판정(`modules/executions/utils/last-turn-retry.ts`)과 맞춘다.
 *
 * 화면이 응답을 받아 판정할 때 쓴다. store 에 담긴 실행은 `selectAwaitingLastTurnRetry` 로 본다.
 */
export function isRetryingLastTurn(
  execution: Pick<ExecutionData, "status" | "finishedAt">,
): boolean {
  return execution.status === "failed" && !execution.finishedAt;
}
