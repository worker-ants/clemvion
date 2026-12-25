import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { SopScenarioRunExecutor } from './sop-scenario-run.executor';
import {
  SOP_SCENARIO_RUN_CONCURRENCY,
  SOP_SCENARIO_RUN_QUEUE,
  type SopScenarioRunJob,
} from './sop-scenario-run.queue';

/** 큐 `sop-scenario-run` 의 워커. 근거: NERV `CLE-SOP-SCENARIO` 「시나리오 실행」, `CLE-PLAT-QUEUE`. */
@Processor(SOP_SCENARIO_RUN_QUEUE, {
  concurrency: SOP_SCENARIO_RUN_CONCURRENCY,
})
export class SopScenarioRunProcessor extends WorkerHost {
  constructor(private readonly executor: SopScenarioRunExecutor) {
    super();
  }

  async process(job: Job<SopScenarioRunJob>): Promise<void> {
    await this.executor.execute(job.data.runId);
  }
}
