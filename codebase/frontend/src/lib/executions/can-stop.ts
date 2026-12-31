import type { ExecutionData } from "../api/executions";
import { isRetryingLastTurn } from "./last-turn-retry";

const STOPPABLE_STATUSES: ReadonlySet<string> = new Set<
  ExecutionData["status"]
>([
  "pending",
  "running",
  "waiting_for_input",
]);

/**
 * 상태만 보고 중지할 수 있는지. 진행 중이거나 입력을 기다리는 상태다. 실행 스토어의 상태처럼 `idle` 이
 * 섞인 값도 받는다. 마지막 턴 재시도는 상태가 `failed` 라 여기서 가리지 못한다.
 */
export function isStoppableStatus(status: string): boolean {
  return STOPPABLE_STATUSES.has(status);
}

/**
 * 서버가 중지(`POST /executions/:id/stop`)를 받는 실행인지. 진행 중이거나 입력을 기다리는 실행과
 * 마지막 턴 재시도가 도는 실행이다. 사용자의 역할은 보지 않는다(`StopExecutionButton` 이 본다).
 */
export function canStopExecution(
  execution: Pick<ExecutionData, "status" | "finishedAt">,
): boolean {
  return isStoppableStatus(execution.status) || isRetryingLastTurn(execution);
}
