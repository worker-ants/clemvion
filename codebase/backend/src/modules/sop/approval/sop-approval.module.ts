import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ExecutionEngineModule } from '../../execution-engine/execution-engine.module';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { SopApprovalCoreModule } from './sop-approval-core.module';
import { SOP_APPROVAL_RECONCILE_QUEUE } from './sop-approval-reconcile.queue';
import { SopApprovalReconcileService } from './sop-approval-reconcile.service';
import { SopApprovalRequestController } from './sop-approval-request.controller';
import { SopApprovalRequestService } from './sop-approval-request.service';
import { SopApprovalSignalAdapter } from './sop-approval-signal.adapter';
import { SOP_APPROVAL_SIGNAL } from './sop-approval-signal.port';

/** 고객 요청 승인의 목록 · 결정 API 와 정리 작업. 근거: NERV `CLE-SOP-APPROVAL-DATA`. */
@Module({
  imports: [
    TypeOrmModule.forFeature([ProcedureBook]),
    BullModule.registerQueue({ name: SOP_APPROVAL_RECONCILE_QUEUE }),
    ExecutionEngineModule,
    SopApprovalCoreModule,
  ],
  controllers: [SopApprovalRequestController],
  providers: [
    SopApprovalReconcileService,
    SopApprovalRequestService,
    { provide: SOP_APPROVAL_SIGNAL, useClass: SopApprovalSignalAdapter },
  ],
})
export class SopApprovalModule {}
