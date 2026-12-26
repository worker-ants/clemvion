import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Integration } from '../../integrations/entities/integration.entity';
import { LlmModule } from '../../llm/llm.module';
import { ModelConfigModule } from '../../model-config/model-config.module';
import { CallableWorkflowModule } from '../../workflows/callable-workflow.module';
import { SopApprovalCoreModule } from '../approval/sop-approval-core.module';
import { SopLlmModule } from '../llm/sop-llm.module';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { ProcedureBookVersion } from '../procedure-books/entities/procedure-book-version.entity';
import { ProcedureBooksModule } from '../procedure-books/procedure-books.module';
import { SopToolModule } from '../tool/sop-tool.module';
import { SopEmbeddingAdapter } from './sop-embedding.adapter';
import { SopNodeRuntime } from './sop-node-runtime';

/**
 * SOP 에이전트 노드 런타임 모듈. 실행 엔진이 가져와 노드 핸들러 의존성(`HandlerDependencies.sopNodeRuntime`)으로 넘긴다.
 * runner 포트를 만드는 모듈(승인 버전 · 도구 실행기 · LLM 어댑터 · 고객 요청 승인)과 임베딩 어댑터, 부를 워크플로우를 찾는
 * 읽기 포트를 묶는다.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProcedureBook,
      ProcedureBookVersion,
      Integration,
    ]),
    ProcedureBooksModule,
    SopToolModule,
    SopLlmModule,
    ModelConfigModule,
    LlmModule,
    CallableWorkflowModule,
    SopApprovalCoreModule,
  ],
  providers: [SopEmbeddingAdapter, SopNodeRuntime],
  exports: [SopNodeRuntime],
})
export class SopNodeModule {}
