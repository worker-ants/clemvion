/**
 * 시나리오 실행 큐. 근거: NERV `CLE-SOP-SCENARIO` 「시나리오 실행」, `CLE-PLAT-QUEUE`.
 *
 * 작업에는 시나리오 실행 ID 만 싣는다. 재시도는 없다. 다시 배달된 작업은 `queued` 가 아닌 행을 만나 아무것도 하지 않는다.
 */
export const SOP_SCENARIO_RUN_QUEUE = 'sop-scenario-run';

export const SOP_SCENARIO_RUN_CONCURRENCY = 2;

export interface SopScenarioRunJob {
  runId: string;
}
