import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Node } from '../nodes/entities/node.entity';
import { CallableWorkflowQuery } from './callable-workflow.query';
import { Workflow } from './entities/workflow.entity';

/**
 * 부를 워크플로우를 읽는 포트만 내보내는 작은 모듈. `WorkflowsModule` 과 SOP 모듈이 import 한다.
 *
 * SOP 모듈이 `WorkflowsModule` 을 import 하면 `WorkflowsModule` → `ExecutionEngineModule` → `SopNodeModule` 로 순환이
 * 닫힌다. 그래서 다른 모듈에 기대지 않는 읽기 포트만 따로 둔다.
 */
@Module({
  imports: [TypeOrmModule.forFeature([Workflow, Node])],
  providers: [CallableWorkflowQuery],
  exports: [CallableWorkflowQuery],
})
export class CallableWorkflowModule {}
