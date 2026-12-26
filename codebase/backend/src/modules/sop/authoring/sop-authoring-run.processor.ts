import { Processor, WorkerHost } from '@nestjs/bullmq';
import type { Job } from 'bullmq';
import { SopAuthoringRunExecutor } from './sop-authoring-run.executor';
import {
  SOP_AUTHORING_RUN_CONCURRENCY,
  SOP_AUTHORING_RUN_QUEUE,
  type SopAuthoringRunJob,
} from './sop-authoring-run.queue';

/** 큐 `sop-authoring-run` 의 워커. 근거: NERV `CLE-SOP-AUTHOR` 「작성 실행」, `CLE-PLAT-QUEUE`. */
@Processor(SOP_AUTHORING_RUN_QUEUE, {
  concurrency: SOP_AUTHORING_RUN_CONCURRENCY,
})
export class SopAuthoringRunProcessor extends WorkerHost {
  constructor(private readonly executor: SopAuthoringRunExecutor) {
    super();
  }

  async process(job: Job<SopAuthoringRunJob>): Promise<void> {
    await this.executor.execute(job.data.runId);
  }
}
