import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { LlmModule } from '../../llm/llm.module';
import { ModelConfigModule } from '../../model-config/model-config.module';
import { StatisticsModule } from '../../statistics/statistics.module';
import { SopLlmModule } from '../llm/sop-llm.module';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { ProcedureBooksModule } from '../procedure-books/procedure-books.module';
import { SopQueryEmbedder } from '../tool/sop-query-embedder';
import { SopToolModule } from '../tool/sop-tool.module';
import { SopInboxBooks } from './sop-inbox-books';
import { SopInboxEmbedService } from './sop-inbox-embed.service';
import { SopInboxItem } from './sop-inbox-item.entity';
import { SopInboxReclassifyService } from './sop-inbox-reclassify.service';
import { SopInboxController } from './sop-inbox.controller';
import { SopInboxService } from './sop-inbox.service';

/**
 * 보강함. 근거: NERV `CLE-SOP-INBOX`.
 *
 * 다시 분류는 SOP 노드와 같은 판정 코드와 모델 어댑터를 쓴다. 도구 실행기에서는 고객 역할 계산(`principalRoles`)만 쓴다.
 * 임베딩 포트는 시한이 되면 모델 호출을 기다리지 않는 `SopQueryEmbedder` 를 이 모듈에서 따로 만든다.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([ProcedureBook, SopInboxItem]),
    ProcedureBooksModule,
    SopToolModule,
    SopLlmModule,
    ModelConfigModule,
    LlmModule,
    // 기간을 통계 화면과 같은 규칙으로 읽는다.
    StatisticsModule,
  ],
  controllers: [SopInboxController],
  providers: [
    SopInboxBooks,
    SopInboxService,
    SopInboxEmbedService,
    SopInboxReclassifyService,
    SopQueryEmbedder,
  ],
})
export class SopInboxModule {}
