import { Module } from '@nestjs/common';
import { LlmModule } from '../../llm/llm.module';
import { RerankClientFactory } from '../../llm/rerank/rerank-client.factory';
import { ModelConfigModule } from '../../model-config/model-config.module';
import { RagSearchService } from './rag-search.service';
import { RerankService } from './rerank.service';

/**
 * 지식 저장소 검색과 리랭킹. 근거: NERV `CLE-KB-SEARCH` 「구현 위치」.
 *
 * `KnowledgeBaseModule` 과 SOP 도구 실행기 모듈(`SopToolModule`)이 함께 쓴다. `KnowledgeBaseModule` 은
 * `WebsocketModule` 을 거쳐 실행 엔진과 SOP 노드 모듈로 이어진다. 그래서 `SopToolModule` 이 그 모듈을 import 하면
 * 모듈이 순환한다. 검색이 읽는 테이블은 raw SQL 로 읽어서 저장소(`forFeature`)를 등록하지 않는다.
 */
@Module({
  imports: [LlmModule, ModelConfigModule],
  providers: [RerankClientFactory, RerankService, RagSearchService],
  exports: [RagSearchService],
})
export class RagSearchModule {}
