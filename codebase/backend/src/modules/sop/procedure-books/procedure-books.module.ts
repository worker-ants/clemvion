import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ModelConfigModule } from '../../model-config/model-config.module';
import { Node } from '../../nodes/entities/node.entity';
import { User } from '../../users/entities/user.entity';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import { ProcedureBookUsageQuery } from './procedure-book-usage.query';
import { ProcedureBookVersionsService } from './procedure-book-versions.service';
import { ProcedureBooksController } from './procedure-books.controller';
import { ProcedureBooksService } from './procedure-books.service';

/** 절차집 저장 API. 근거: NERV `CLE-SOP-BOOK`. */
@Module({
  imports: [
    TypeOrmModule.forFeature([ProcedureBook, ProcedureBookVersion, User, Node]),
    ModelConfigModule,
  ],
  controllers: [ProcedureBooksController],
  providers: [
    ProcedureBooksService,
    ProcedureBookVersionsService,
    ProcedureBookUsageQuery,
  ],
  exports: [ProcedureBooksService],
})
export class ProcedureBooksModule {}
