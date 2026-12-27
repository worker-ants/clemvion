import { Module, forwardRef } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bullmq';
import { KnowledgeBase } from './entities/knowledge-base.entity';
import { Document } from './entities/document.entity';
import { DocumentChunk } from './entities/document-chunk.entity';
import { GraphEntity } from './entities/entity.entity';
import { GraphRelation } from './entities/relation.entity';
import { GraphChunkEntity } from './entities/chunk-entity.entity';
import { KnowledgeBaseController } from './knowledge-base.controller';
import { GraphController } from './graph.controller';
import { KnowledgeBaseService } from './knowledge-base.service';
import { EmbeddingService } from './embedding/embedding.service';
import { RagSearchModule } from './search/rag-search.module';
import { ModelConfigModule } from '../model-config/model-config.module';
import { GraphExtractionService } from './graph/graph-extraction.service';
import { GraphQueryService } from './graph/graph-query.service';
import { KbStatsHelper } from './graph/kb-stats.helper';
import { S3Service } from '../../common/services/s3.service';
import { KbPdfReader } from './parsers/kb-pdf-reader';
import { LlmModule } from '../llm/llm.module';
import { WebsocketModule } from '../websocket/websocket.module';
import { KbChannelAuthorizer } from './kb-channel-authorizer';
import { DOCUMENT_EMBEDDING_QUEUE } from './queues/document-embedding.queue';
import { DocumentEmbeddingProcessor } from './queues/document-embedding.processor';
import { GRAPH_EXTRACTION_QUEUE } from './queues/graph-extraction.queue';
import { GraphExtractionProcessor } from './queues/graph-extraction.processor';
import { StuckDocumentRecoveryService } from './queues/stuck-document-recovery.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      KnowledgeBase,
      Document,
      DocumentChunk,
      GraphEntity,
      GraphRelation,
      GraphChunkEntity,
    ]),
    LlmModule,
    ModelConfigModule,
    // 검색 · 리랭킹. SOP 도구 모듈과 함께 써서 따로 떼었다.
    RagSearchModule,
    forwardRef(() => WebsocketModule),
    // attempts=1 명시 — service 내부 retryWithBackoff 가 일시 오류를 책임지므로
    // BullMQ 의 외부 retry 는 사용하지 않는다. 손상 payload 도 UnrecoverableError 와
    // 함께 즉시 failed 큐로 이동.
    BullModule.registerQueue({
      name: DOCUMENT_EMBEDDING_QUEUE,
      defaultJobOptions: { attempts: 1 },
    }),
    BullModule.registerQueue({
      name: GRAPH_EXTRACTION_QUEUE,
      defaultJobOptions: { attempts: 1 },
    }),
  ],
  controllers: [KnowledgeBaseController, GraphController],
  providers: [
    KnowledgeBaseService,
    EmbeddingService,
    GraphExtractionService,
    GraphQueryService,
    KbStatsHelper,
    S3Service,
    KbPdfReader,
    DocumentEmbeddingProcessor,
    GraphExtractionProcessor,
    StuckDocumentRecoveryService,
    // CLE-API-WS-MSG 「구독 인가」 — `kb:` 채널 authorizer 를 본 모듈이 소유. 클래스를 export →
    // WS 모듈의 CHANNEL_AUTHORIZER 집계 factory 가 주입(gateway→KnowledgeBaseService 역참조 제거).
    KbChannelAuthorizer,
  ],
  exports: [
    KnowledgeBaseService,
    RagSearchModule,
    EmbeddingService,
    KbChannelAuthorizer,
  ],
})
export class KnowledgeBaseModule {}
