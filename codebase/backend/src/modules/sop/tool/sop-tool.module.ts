import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { IntegrationOpsModule } from '../../../nodes/integration/_ops/integration-ops.module';
import { IntegrationsModule } from '../../integrations/integrations.module';
import { LlmModule } from '../../llm/llm.module';
import { RagSearchModule } from '../../knowledge-base/search/rag-search.module';
import { ModelConfigModule } from '../../model-config/model-config.module';
import { CallableWorkflowModule } from '../../workflows/callable-workflow.module';
import { ProcedureBookVersion } from '../procedure-books/entities/procedure-book-version.entity';
import { SopGuideEmbeddings } from './sop-guide-embeddings';
import { SopGuideSearch } from './sop-guide-search';
import { SopKnowledgeSearch } from './sop-knowledge-search';
import { SopQueryEmbedder } from './sop-query-embedder';
import { SopToolLedgerEntry } from './sop-tool-call.entity';
import { SopToolContracts } from './sop-tool-contracts';
import { SopToolExecutor } from './sop-tool-executor';
import { SopToolLedger } from './sop-tool-ledger';
import { SopToolWorkflows } from './sop-tool-workflows';
import {
  SOP_TOOL_TARGET_LOCK_MS,
  sopToolTargetLockMs,
} from './sop-tool.config';

/**
 * SOP 도구 실행기. 근거: NERV `CLE-SOP-TOOL`. SOP 노드 runner 가 `SopToolExecutor` 를 받아 쓴다.
 *
 * 실행 층(`IntegrationOps`)은 `IntegrationOpsModule` 이 만든 것을 실행 엔진과 함께 쓴다.
 * 안내 문서 검색(`SopGuideSearch`)은 실행 층 대신 모델 설정과 LLM 서비스로 검색어를 임베딩한다.
 * 지식 저장소 검색(`SopKnowledgeSearch`)은 AI 에이전트 노드와 같은 검색 엔진을 쓴다. `KnowledgeBaseModule` 은 실행 엔진을
 * 거쳐 이 모듈로 돌아오므로 검색만 담은 `RagSearchModule` 을 들인다.
 * 부를 워크플로우는 읽기 포트만 담은 `CallableWorkflowModule` 로 읽는다. 자식 실행을 만드는 함수는 주입하지 않고 턴마다
 * 받는다(`sop-workflow-runner.port.ts`).
 * 대상 잠금 시간(`SOP_TOOL_TARGET_LOCK_MS`)은 모듈을 만들 때 읽는다. 값이 잘못되면 서버 시작이 설정 에러로 멈춘다.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([SopToolLedgerEntry, ProcedureBookVersion]),
    IntegrationsModule,
    ModelConfigModule,
    LlmModule,
    IntegrationOpsModule,
    RagSearchModule,
    CallableWorkflowModule,
  ],
  providers: [
    {
      provide: SOP_TOOL_TARGET_LOCK_MS,
      useFactory: () => sopToolTargetLockMs(),
    },
    SopToolContracts,
    SopToolLedger,
    SopGuideEmbeddings,
    SopQueryEmbedder,
    SopGuideSearch,
    SopKnowledgeSearch,
    SopToolWorkflows,
    SopToolExecutor,
  ],
  exports: [SopToolExecutor],
})
export class SopToolModule {}
