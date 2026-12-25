import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Workflow } from '../workflows/entities/workflow.entity';
import { Execution } from '../executions/entities/execution.entity';
import { NodeExecution } from '../node-executions/entities/node-execution.entity';
import { LlmUsageLog } from '../llm/entities/llm-usage-log.entity';
import { SopStatisticsService } from './sop-statistics.service';
import { StatisticsDateRangeResolver } from './statistics-date-range';
import { StatisticsController } from './statistics.controller';
import { StatisticsService } from './statistics.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Workflow, Execution, NodeExecution, LlmUsageLog]),
  ],
  controllers: [StatisticsController],
  // SOP 지표는 엔티티 없이 DataSource 로 읽는다. `StatisticsDateRangeResolver` 가 쓰는 `WorkspacesService` 는
  // 전역 모듈이 내보낸다.
  providers: [
    StatisticsService,
    SopStatisticsService,
    StatisticsDateRangeResolver,
  ],
  // 다른 모듈의 조회 API 도 같은 규칙으로 기간을 읽는다.
  exports: [StatisticsDateRangeResolver],
})
export class StatisticsModule {}
