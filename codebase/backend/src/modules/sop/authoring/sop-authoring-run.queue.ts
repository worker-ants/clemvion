/**
 * 작성 실행 큐. 근거: NERV `CLE-SOP-AUTHOR` 「작성 실행」, `CLE-PLAT-QUEUE`.
 *
 * 작업에는 작성 실행 ID 만 싣는다. 원문을 실으면 큐에 남은 작업과 실패 기록에 원문이 남는다. 재시도는 없다. 다시 배달된
 * 작업은 `queued` 가 아닌 행을 만나 아무것도 하지 않는다.
 */
export const SOP_AUTHORING_RUN_QUEUE = 'sop-authoring-run';

/** 서버마다 함께 도는 작성 실행의 수 */
export const SOP_AUTHORING_RUN_CONCURRENCY = 2;

export interface SopAuthoringRunJob {
  runId: string;
}
