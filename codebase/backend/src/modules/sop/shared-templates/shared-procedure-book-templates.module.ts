import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../../audit-logs/audit-logs.module';
import { SharedProcedureBookTemplatesController } from './shared-procedure-book-templates.controller';
import { SharedProcedureBookTemplatesService } from './shared-procedure-book-templates.service';

/**
 * 공유 템플릿 API. 근거: NERV `CLE-SOP-TEMPLATE`. 게시와 절차집 만들기는 `ProcedureBooksModule` 에 있다. 행은 SQL 로만 읽고
 * 쓰므로 저장소(`forFeature`)를 등록하지 않는다.
 */
@Module({
  imports: [AuditLogsModule],
  controllers: [SharedProcedureBookTemplatesController],
  providers: [SharedProcedureBookTemplatesService],
})
export class SharedProcedureBookTemplatesModule {}
