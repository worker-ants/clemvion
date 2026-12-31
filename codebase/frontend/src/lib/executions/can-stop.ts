import type { ExecutionData } from "../api/executions";
import { isRetryingLastTurn } from "./last-turn-retry";

const STOPPABLE_STATUSES: ReadonlySet<ExecutionData["status"]> = new Set([
  "pending",
  "running",
  "waiting_for_input",
]);

/**
 * 서버가 중지(`POST /executions/:id/stop`)를 받는 실행인지. 진행 중이거나 입력을 기다리는 실행과
 * 마지막 턴 재시도가 도는 실행이다. 사용자의 역할은 보지 않는다(`StopExecutionButton` 이 본다).
 */
export function canStopExecution(
  execution: Pick<ExecutionData, "status" | "finishedAt">,
): boolean {
  return STOPPABLE_STATUSES.has(execution.status) || isRetryingLastTurn(execution);
}
