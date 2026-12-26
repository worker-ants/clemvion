import { Inject, Injectable, Logger, forwardRef } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { channelForRecipient } from '../../notifications/notification-channel';
import { NotificationsService } from '../../notifications/notifications.service';
import { WorkspacesService } from '../../workspaces/workspaces.service';
import type { SopApproverRole } from '../runner/sop-runner.types';

/** 고객 요청 승인 알림 유형 */
export const SOP_APPROVAL_REQUESTED = 'sop_approval_requested';

interface NotifyRow {
  id: string;
  workspaceId: string;
  procedureBookId: string;
  approverRole: SopApproverRole;
  procedureLabel: string;
  workflowName: string;
}

/** 이미 보냈거나 결정됐거나 시험 실행인 요청은 고르지 않는다. */
const LOAD_SQL = `
SELECT ar.id, ar.workspace_id AS "workspaceId", ar.procedure_book_id AS "procedureBookId",
       ar.approver_role AS "approverRole", ar.action->>'procedureLabel' AS "procedureLabel",
       w.name AS "workflowName"
  FROM sop_approval_request ar
  JOIN execution e ON e.id = ar.execution_id
  JOIN workflow w ON w.id = e.workflow_id
 WHERE ar.id = ANY($1::uuid[]) AND ar.status = 'pending' AND NOT ar.dry_run
   AND ar.notified_at IS NULL
 ORDER BY ar.created_at, ar.id`;

const MARK_NOTIFIED_SQL = `
UPDATE sop_approval_request
   SET notified_at = now(), updated_at = now()
 WHERE id = $1 AND notified_at IS NULL`;

/**
 * 새 고객 요청 승인을 결정할 수 있는 멤버에게 알린다. 근거: NERV `CLE-SOP-APPROVAL-DATA` 「알림」.
 *
 * 승인 요청을 저장한 트랜잭션이 커밋된 뒤에 부른다. 던지지 않는다. 보낸 뒤 `notified_at` 을 적으므로 그 사이 서버가 멈추면
 * 정리 작업이 한 번 더 보낸다. 빠지는 것보다 두 번 가는 편이 낫다.
 */
@Injectable()
export class SopApprovalNotifier {
  private readonly logger = new Logger(SopApprovalNotifier.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    // 알림 서비스 파일이 웹소켓 게이트웨이와 실행 엔진을 거쳐 이 파일을 다시 부른다. 클래스를 늦게 읽어야 부팅할 때 undefined 가 되지 않는다.
    @Inject(forwardRef(() => NotificationsService))
    private readonly notifications: NotificationsService,
    private readonly workspaces: WorkspacesService,
  ) {}

  async notifyCreated(approvalRequestIds: string[]): Promise<void> {
    if (approvalRequestIds.length === 0) return;
    let rows: NotifyRow[];
    try {
      rows = await this.dataSource.manager.query(LOAD_SQL, [
        approvalRequestIds,
      ]);
    } catch (err) {
      this.logFailure(approvalRequestIds.join(','), err);
      return;
    }
    for (const row of rows) {
      try {
        await this.send(row);
        await this.dataSource.manager.query(MARK_NOTIFIED_SQL, [row.id]);
      } catch (err) {
        this.logFailure(row.id, err);
      }
    }
  }

  private async send(row: NotifyRow): Promise<void> {
    const userIds = await this.workspaces.findUserIdsWithRoleAtLeast(
      row.workspaceId,
      row.approverRole,
    );
    if (userIds.length === 0) return;
    const channels = await this.notifications.resolveNotificationChannels(
      userIds,
      SOP_APPROVAL_REQUESTED,
    );
    // 고객이 확정한 값은 싣지 않는다. 알림은 이메일로도 나간다.
    const message = `워크플로우 "${row.workflowName}"에서 "${row.procedureLabel}" 요청이 승인을 기다리고 있어요.`;
    await this.notifications.createMany(
      userIds.map((userId) => ({
        workspaceId: row.workspaceId,
        userId,
        type: SOP_APPROVAL_REQUESTED,
        title: '고객 요청 승인 대기',
        message,
        resourceType: 'procedure_book',
        resourceId: row.procedureBookId,
        approvalRequestId: row.id,
        channel:
          channelForRecipient(channels, userId, SOP_APPROVAL_REQUESTED) ??
          'in_app',
      })),
    );
  }

  private logFailure(approvalRequestId: string, error: unknown): void {
    this.logger.warn(
      `sop approval notification failed (approvalRequestId=${approvalRequestId}): ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
