import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ExecutionEngineModule } from '../../execution-engine/execution-engine.module';
import { LlmModule } from '../../llm/llm.module';
import { ModelConfigModule } from '../../model-config/model-config.module';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { SopAuthoringRunExecutor } from './sop-authoring-run.executor';
import { SopAuthoringRunProcessor } from './sop-authoring-run.processor';
import { SOP_AUTHORING_RUN_QUEUE } from './sop-authoring-run.queue';
import { SopAuthoringRunService } from './sop-authoring-run.service';
import { SopAuthoringController } from './sop-authoring.controller';
import { SopAuthoringPdfReader } from './source/sop-authoring-pdf-reader';
import { SopAuthoringSourceReader } from './source/sop-authoring-source-reader';
import { SopAuthoringSourceStore } from './source/sop-authoring-source-store';

/**
 * 문서에서 절차집 초안의 제안을 만드는 작성 어시스턴트. 근거: NERV `CLE-SOP-AUTHOR`.
 *
 * 도구 실행기 모듈(`SopToolModule`)은 넣지 않는다. 제안을 만드는 동안 연동을 부르지 않는다. 실행 엔진 모듈에서는 서버가
 * 종료 중인지(`ShutdownStateService`)만 쓴다.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ProcedureBook]),
    BullModule.registerQueue({ name: SOP_AUTHORING_RUN_QUEUE }),
    ExecutionEngineModule,
    LlmModule,
    ModelConfigModule,
  ],
  controllers: [SopAuthoringController],
  providers: [
    SopAuthoringPdfReader,
    SopAuthoringRunExecutor,
    SopAuthoringRunProcessor,
    SopAuthoringRunService,
    SopAuthoringSourceReader,
    SopAuthoringSourceStore,
  ],
})
export class SopAuthoringModule {}
