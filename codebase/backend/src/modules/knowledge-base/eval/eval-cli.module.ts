import { Module } from '@nestjs/common';
import { LlmEvalCliModule } from '../../llm/eval/llm-eval-cli.module';
import { RerankClientFactory } from '../../llm/rerank/rerank-client.factory';
import { RagSearchService } from '../search/rag-search.service';
import { RerankService } from '../search/rerank.service';

/**
 * RAG 품질 평가 명령(`eval:retrieval` · `eval:golden:generate`) 전용 경량 DI 모듈.
 * 근거: NERV `CLE-KB-EVAL` 「부트스트랩 격리」.
 *
 * `KnowledgeBaseModule` 은 `RagSearchService` 와 함께 BullMQ 큐 · 프로세서(document-embedding / graph-extraction /
 * stuck-recovery)를 등록한다. 그 모듈이나 `AppModule` 로 부팅하면 워커가 실제 작업을 소비한다. 그래서 검색 경로의
 * 서비스만 직접 등록한다. 설정 · DB 연결 · `LlmService` · `ModelConfigService` 는
 * [`LlmEvalCliModule`](../../llm/eval/llm-eval-cli.module.ts) 이 준다.
 *
 * 검색과 생성이 `document_chunk` · `knowledge_base` 를 읽는 쿼리는 raw SQL 이라 저장소(`forFeature`) 등록이 따로
 * 필요 없다.
 */
@Module({
  imports: [LlmEvalCliModule],
  providers: [RerankClientFactory, RerankService, RagSearchService],
  exports: [LlmEvalCliModule, RagSearchService],
})
export class EvalCliModule {}
