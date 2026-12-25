import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Workflow } from '../workflows/entities/workflow.entity';
import { Execution } from '../executions/entities/execution.entity';
import { NodeExecution } from '../node-executions/entities/node-execution.entity';
import { LlmUsageLog } from '../llm/entities/llm-usage-log.entity';
import { SopStatisticsService } from './sop-statistics.service';
import { StatisticsController } from './statistics.controller';
import { StatisticsService } from './statistics.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([Workflow, Execution, NodeExecution, LlmUsageLog]),
  ],
  controllers: [StatisticsController],
  // SOP 지표는 엔티티 없이 DataSource 로 읽는다.
  providers: [StatisticsService, SopStatisticsService],
})
export class StatisticsModule {}
