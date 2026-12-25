import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { User } from '../../users/entities/user.entity';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { SopScenario } from './sop-scenario.entity';
import { SopScenariosController } from './sop-scenarios.controller';
import { SopScenariosService } from './sop-scenarios.service';

/** 절차집 시나리오 테스트. 근거: NERV `CLE-SOP-SCENARIO`. */
@Module({
  imports: [TypeOrmModule.forFeature([ProcedureBook, SopScenario, User])],
  controllers: [SopScenariosController],
  providers: [SopScenariosService],
})
export class SopScenariosModule {}
