import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { AuditLogsModule } from '../../audit-logs/audit-logs.module';
import { ProcedureBookSharedTemplate } from './entities/procedure-book-shared-template.entity';
import { ProcedureBookSharedTemplateTarget } from './entities/procedure-book-shared-template-target.entity';
import { SharedProcedureBookTemplatesController } from './shared-procedure-book-templates.controller';
import { SharedProcedureBookTemplatesService } from './shared-procedure-book-templates.service';

/** 공유 템플릿 API. 근거: NERV `CLE-SOP-TEMPLATE`. 게시와 절차집 만들기는 `ProcedureBooksModule` 에 있다. */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ProcedureBookSharedTemplate,
      ProcedureBookSharedTemplateTarget,
    ]),
    AuditLogsModule,
  ],
  controllers: [SharedProcedureBookTemplatesController],
  providers: [SharedProcedureBookTemplatesService],
})
export class SharedProcedureBookTemplatesModule {}
