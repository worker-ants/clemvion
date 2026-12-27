import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { workspaceRoleRejection } from '../../../common/constants/workspace-roles';
import { PaginatedResponseDto } from '../../../common/dto/paginated-response.dto';
import { updateReturningRows } from '../../../common/utils/update-returning-rows';
import { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import { assertProcedureBookExists } from '../procedure-books/procedure-book-lookup';
import type {
  SopApprovalStatus,
  SopApproverRole,
} from '../runner/sop-runner.types';
import type { DecideSopApprovalRequestDto } from './dto/decide-sop-approval-request.dto';
import type { QuerySopApprovalRequestDto } from './dto/query-sop-approval-request.dto';
import type { SopApprovalRequestDto } from './dto/responses/sop-approval-request-response.dto';
import { redactSopApprovalAction } from './sop-approval-redact';
import { sopApprovalEndedExecutionSql } from './sop-approval-request.conditions';
import {
  customerMessageWithApprove,
  sopApprovalForbidden,
  sopApprovalNotPending,
  sopApprovalRequestNotFound,
} from './sop-approval-request.exceptions';
import {
  SOP_APPROVAL_SIGNAL,
  type SopApprovalSignal,
  type SopApprovalSignalPort,
} from './sop-approval-signal.port';

interface BookTarget {
  workspaceId: string;
  bookId: string;
}

interface RequestTarget extends BookTarget {
  approvalRequestId: string;
}

type ItemRow = Omit<SopApprovalRequestDto, 'decidedBy'> & {
  decidedById: string | null;
  decidedByName: string | null;
};

const ITEM_SQL = `
SELECT ar.id, ar.status, ar.close_reason AS "closeReason", ar.approver_role AS "approverRole",
       ar.created_at AS "createdAt", ar.expires_at AS "expiresAt",
       ar.decided_by AS "decidedById", u.name AS "decidedByName", ar.decided_at AS "decidedAt",
       ar.memo, ar.customer_message AS "customerMessage", ar.result,
       ar.applied_at AS "appliedAt", ar.dry_run AS "dryRun", ar.action,
       e.workflow_id AS "workflowId", ar.execution_id AS "executionId"
  FROM sop_approval_request ar
  JOIN execution e ON e.id = ar.execution_id
  LEFT JOIN "user" u ON u.id = ar.decided_by`;

const TARGET_SQL = `
SELECT approver_role AS "approverRole", status
  FROM sop_approval_request
 WHERE id = $1 AND procedure_book_id = $2 AND workspace_id = $3`;

/**
 * 결정의 조건을 UPDATE 하나로 판정한다. 두 사람이 함께 결정하거나 정리 작업이 만료로 바꾸는 순간과 겹쳐도 먼저 저장된
 * 쪽만 남는다. `approver_role` 은 역할을 확인한 값과 같아야 한다. 그 사이 닫힌 행이 새 요청으로 바뀌었을 수 있다.
 */
const DECIDE_SQL = `
UPDATE sop_approval_request ar
   SET status = $5, decided_by = $6, decided_at = now(), memo = $7, customer_message = $8,
       updated_at = now()
 WHERE ar.id = $1 AND ar.procedure_book_id = $2 AND ar.workspace_id = $3
   AND ar.approver_role = $4 AND ar.status = 'pending' AND ar.expires_at > now()
   AND NOT EXISTS (
     SELECT 1 FROM execution e
      WHERE e.id = ar.execution_id AND ${sopApprovalEndedExecutionSql('e')})
RETURNING ar.execution_id AS "executionId", ar.node_execution_id AS "nodeExecutionId"`;

const toItem = ({
  decidedById,
  decidedByName,
  ...row
}: ItemRow): SopApprovalRequestDto => ({
  ...row,
  action: redactSopApprovalAction(row.action),
  decidedBy:
    decidedById === null
      ? null
      : { id: decidedById, name: decidedByName ?? '' },
});

/** 공백뿐인 글은 없는 글이다. 나머지는 적은 그대로 둔다. */
const textOrNull = (text: string | null | undefined): string | null =>
  text?.trim() ? text : null;

/** 고객 요청 승인의 목록과 결정. 근거: NERV `CLE-SOP-APPROVAL-DATA` 「API」. */
@Injectable()
export class SopApprovalRequestService {
  private readonly logger = new Logger(SopApprovalRequestService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(ProcedureBook)
    private readonly books: Repository<ProcedureBook>,
    @Inject(SOP_APPROVAL_SIGNAL) private readonly signal: SopApprovalSignalPort,
  ) {}

  async list(
    target: BookTarget,
    query: QuerySopApprovalRequestDto,
  ): Promise<PaginatedResponseDto<SopApprovalRequestDto>> {
    await assertProcedureBookExists(
      this.books,
      target.bookId,
      target.workspaceId,
    );
    const {
      approvalRequestId,
      status = 'pending',
      page = 1,
      limit = 20,
    } = query;
    const params: unknown[] = [target.bookId, target.workspaceId];
    let where = 'WHERE ar.procedure_book_id = $1 AND ar.workspace_id = $2';
    if (approvalRequestId) {
      params.push(approvalRequestId);
      where += ' AND ar.id = $3';
    } else if (status !== 'all') {
      params.push(status);
      where += ' AND ar.status = $3';
    }
    const order =
      status === 'pending'
        ? 'ar.expires_at, ar.id'
        : 'ar.created_at DESC, ar.id DESC';
    const db = this.dataSource.manager;
    const counted: { count: number }[] = await db.query(
      `SELECT count(*)::int AS count FROM sop_approval_request ar ${where}`,
      params,
    );
    const rows: ItemRow[] = await db.query(
      `${ITEM_SQL}
 ${where}
 ORDER BY ${order}
 LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit],
    );
    return PaginatedResponseDto.create(
      rows.map(toItem),
      counted[0].count,
      page,
      limit,
    );
  }

  /**
   * 결정을 저장하고 저장한 항목을 돌려준다. action 이 실행되기를 기다리지 않는다. 재개 큐가 답하지 않아도 응답이 늦지 않게
   * 신호도 기다리지 않는다. 신호를 잃으면 정리 작업이 다시 넣는다.
   */
  async decide(
    target: RequestTarget,
    decider: { userId: string; role: string | null },
    dto: DecideSopApprovalRequestDto,
  ): Promise<SopApprovalRequestDto> {
    if (dto.decision === 'approve' && dto.customerMessage != null) {
      throw customerMessageWithApprove();
    }
    const { approverRole } = await this.load(target);
    const rejection = workspaceRoleRejection(decider.role, [approverRole]);
    if (rejection) throw sopApprovalForbidden(rejection);

    const [saved] = updateReturningRows<
      Omit<SopApprovalSignal, 'approvalRequestId'>
    >(
      await this.dataSource.manager.query(DECIDE_SQL, [
        target.approvalRequestId,
        target.bookId,
        target.workspaceId,
        approverRole,
        dto.decision === 'approve' ? 'approved' : 'rejected',
        decider.userId,
        textOrNull(dto.memo),
        textOrNull(dto.customerMessage),
      ]),
      `SopApprovalRequestService.decide ${target.approvalRequestId}`,
    );
    if (!saved) throw sopApprovalNotPending((await this.load(target)).status);

    void this.sendSignal({
      approvalRequestId: target.approvalRequestId,
      ...saved,
    });
    const rows: ItemRow[] = await this.dataSource.manager.query(
      `${ITEM_SQL} WHERE ar.id = $1`,
      [target.approvalRequestId],
    );
    if (rows.length === 0) throw sopApprovalRequestNotFound();
    return toItem(rows[0]);
  }

  private async load(
    target: RequestTarget,
  ): Promise<{ approverRole: SopApproverRole; status: SopApprovalStatus }> {
    const rows: { approverRole: SopApproverRole; status: SopApprovalStatus }[] =
      await this.dataSource.manager.query(TARGET_SQL, [
        target.approvalRequestId,
        target.bookId,
        target.workspaceId,
      ]);
    if (rows.length === 0) throw sopApprovalRequestNotFound();
    return rows[0];
  }

  private async sendSignal(signal: SopApprovalSignal): Promise<void> {
    try {
      await this.signal.send(signal);
    } catch (err) {
      this.logger.warn(
        `sop approval signal failed (approvalRequestId=${signal.approvalRequestId}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}
