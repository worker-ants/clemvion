import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { NotificationsModule } from '../../notifications/notifications.module';
import { SopApprovalNotifier } from './sop-approval-notifier';
import { SOP_APPROVAL_NOTIFIER } from './sop-approval-notifier.port';
import { SopApprovalPortFactory } from './sop-approval-port';
import { SopApprovalRequest } from './sop-approval-request.entity';

/**
 * SOP 노드와 실행 엔진이 함께 쓰는 고객 요청 승인의 저장과 알림. 근거: NERV `CLE-SOP-APPROVAL-DATA`.
 *
 * 실행 엔진 모듈을 가져오지 않는다. 엔진이 이 모듈을 가져오므로 순환이 된다. API 와 정리 작업은 엔진이 필요해
 * `SopApprovalModule` 에 둔다.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([SopApprovalRequest]),
    NotificationsModule,
  ],
  providers: [
    SopApprovalNotifier,
    { provide: SOP_APPROVAL_NOTIFIER, useExisting: SopApprovalNotifier },
    SopApprovalPortFactory,
  ],
  exports: [SopApprovalNotifier, SOP_APPROVAL_NOTIFIER, SopApprovalPortFactory],
})
export class SopApprovalCoreModule {}
