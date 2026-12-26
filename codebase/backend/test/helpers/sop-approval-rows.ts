import { randomUUID } from 'crypto';

import type {
  SopApprovalActionCopy,
  SopApprovalStatus,
} from '../../src/modules/sop/runner/sop-runner.types';

/** SQL 을 보내는 쪽. `pg` 의 `Client` 와 TypeORM 의 `DataSource` 를 모두 받는다. */
export interface SqlRunner {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/** 승인 요청이 가리키는 행. `nodeId` 는 `node` 행의 ID 다. */
export interface SopApprovalScope {
  workspaceId: string;
  bookId: string;
  executionId: string;
  nodeExecutionId: string;
  nodeId: string;
}

export const SOP_APPROVAL_ACTION: SopApprovalActionCopy = {
  procedureId: 'cancel_order',
  procedureLabel: '주문 취소',
  toolContractId: 'order.cancel',
  toolLabel: '주문 취소 접수',
  effect: 'update',
  api: 'http /orders/cancel',
  params: [
    {
      name: 'reason',
      label: '취소 사유',
      value: '단순 변심',
      source: 'user',
      internal: false,
    },
  ],
  checks: [],
};

export const hoursFromNow = (hours: number): Date =>
  new Date(Date.now() + hours * 60 * 60 * 1000);

/**
 * 승인 요청을 SQL 로 넣고 ID 를 돌려준다. 기본값은 하루 뒤에 만료하는 `pending` 이다. `columns` 로 컬럼 이름과 값을 주면
 * 덮어쓴다.
 */
export async function insertSopApprovalRequest(
  db: SqlRunner,
  scope: SopApprovalScope,
  request: {
    /** `approved` · `rejected` 행에 적을 결정한 사람. 비우면 DB 의 CHECK 가 막는다. */
    decidedBy: string;
    status?: SopApprovalStatus;
    columns?: Record<string, unknown>;
  },
): Promise<string> {
  const status = request.status ?? 'pending';
  const decided = status === 'approved' || status === 'rejected';
  const row: Record<string, unknown> = {
    id: randomUUID(),
    execution_id: scope.executionId,
    node_execution_id: scope.nodeExecutionId,
    procedure_book_id: scope.bookId,
    workspace_id: scope.workspaceId,
    book_version: 1,
    node_id: scope.nodeId,
    case_id: 'case-1',
    action_id: randomUUID(),
    action: JSON.stringify(SOP_APPROVAL_ACTION),
    approver_role: 'editor',
    dry_run: false,
    status,
    expires_at: hoursFromNow(24),
    decided_by: decided ? request.decidedBy : null,
    decided_at: decided ? new Date() : null,
    ...request.columns,
  };
  const names = Object.keys(row);
  const slots = names.map((_, index) => `$${index + 1}`);
  await db.query(
    `INSERT INTO sop_approval_request (${names.join(', ')}) VALUES (${slots.join(', ')})`,
    Object.values(row),
  );
  return row.id as string;
}
