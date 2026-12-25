import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ExecutionEngineModule } from '../../execution-engine/execution-engine.module';
import { LlmModule } from '../../llm/llm.module';
import { ModelConfigModule } from '../../model-config/model-config.module';
import { User } from '../../users/entities/user.entity';
import { SopLlmModule } from '../llm/sop-llm.module';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { ProcedureBooksModule } from '../procedure-books/procedure-books.module';
import { SopQueryEmbedder } from '../tool/sop-query-embedder';
import { SopScenarioRunExecutor } from './sop-scenario-run.executor';
import { SopScenarioRunProcessor } from './sop-scenario-run.processor';
import { SOP_SCENARIO_RUN_QUEUE } from './sop-scenario-run.queue';
import { SopScenarioRunService } from './sop-scenario-run.service';
import { SopScenarioTargets } from './sop-scenario-targets';
import { SopScenario } from './sop-scenario.entity';
import { SopScenariosController } from './sop-scenarios.controller';
import { SopScenariosService } from './sop-scenarios.service';

/**
 * 절차집 시나리오 테스트. 근거: NERV `CLE-SOP-SCENARIO`.
 *
 * 도구 실행기 모듈(`SopToolModule`)은 넣지 않는다. 도구는 시나리오에 적은 값으로만 답한다. 실행 엔진 모듈에서는 서버가 종료
 * 중인지(`ShutdownStateService`)만 쓴다.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ProcedureBook, SopScenario, User]),
    BullModule.registerQueue({ name: SOP_SCENARIO_RUN_QUEUE }),
    ExecutionEngineModule,
    LlmModule,
    ModelConfigModule,
    ProcedureBooksModule,
    SopLlmModule,
  ],
  controllers: [SopScenariosController],
  providers: [
    SopQueryEmbedder,
    SopScenarioRunExecutor,
    SopScenarioRunProcessor,
    SopScenarioRunService,
    SopScenarioTargets,
    SopScenariosService,
  ],
})
export class SopScenariosModule {}
