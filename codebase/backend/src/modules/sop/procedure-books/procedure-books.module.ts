import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLogsModule } from '../../audit-logs/audit-logs.module';
import { LlmModule } from '../../llm/llm.module';
import { ModelConfigModule } from '../../model-config/model-config.module';
import { Node } from '../../nodes/entities/node.entity';
import { User } from '../../users/entities/user.entity';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import { ModelConfigUsagesController } from './model-config-usages.controller';
import { ModelConfigUsagesService } from './model-config-usages.service';
import { ProcedureBookApprovalService } from './procedure-book-approval.service';
import { ProcedureBookApprovedFactsQuery } from './procedure-book-approved-facts.query';
import { ProcedureBookChecker } from './procedure-book-checker';
import { ProcedureBookPortFactory } from './procedure-book-port';
import { ProcedureBookPublishService } from './procedure-book-publish.service';
import { ProcedureBookTemplatesController } from './procedure-book-templates.controller';
import { ProcedureBookUsageQuery } from './procedure-book-usage.query';
import { ProcedureBookVersionsService } from './procedure-book-versions.service';
import { ProcedureBookYamlImporter } from './procedure-book-yaml-importer';
import { ProcedureBooksController } from './procedure-books.controller';
import { ProcedureBooksService } from './procedure-books.service';

/** 절차집 저장 · 승인 API 와 SOP 에이전트 노드가 쓰는 절차집 포트. 근거: NERV `CLE-SOP-BOOK`. */
@Module({
  imports: [
    TypeOrmModule.forFeature([ProcedureBook, ProcedureBookVersion, User, Node]),
    ModelConfigModule,
    LlmModule,
    AuditLogsModule,
  ],
  controllers: [
    ProcedureBooksController,
    ProcedureBookTemplatesController,
    ModelConfigUsagesController,
  ],
  providers: [
    ProcedureBooksService,
    ProcedureBookVersionsService,
    ProcedureBookUsageQuery,
    ModelConfigUsagesService,
    ProcedureBookChecker,
    ProcedureBookApprovalService,
    ProcedureBookPublishService,
    ProcedureBookPortFactory,
    ProcedureBookYamlImporter,
    ProcedureBookApprovedFactsQuery,
  ],
  exports: [
    ProcedureBooksService,
    ProcedureBookChecker,
    ProcedureBookPortFactory,
    ProcedureBookApprovedFactsQuery,
  ],
})
export class ProcedureBooksModule {}
