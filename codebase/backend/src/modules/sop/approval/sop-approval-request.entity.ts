import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
  Unique,
  UpdateDateColumn,
} from 'typeorm';
import { Execution } from '../../executions/entities/execution.entity';
import { NodeExecution } from '../../node-executions/entities/node-execution.entity';
import type {
  SopApprovalActionCopy,
  SopApprovalCloseReason,
  SopApprovalResult,
  SopApprovalStatus,
  SopApproverRole,
} from '../runner/sop-runner.types';

/**
 * 고객이 확정한 action 하나에 대한 고객 요청 승인. 근거: NERV `CLE-SOP-APPROVAL-DATA` 「`sop_approval_request`」.
 *
 * 요청 건 상태의 정본은 재개 체크포인트다. 이 테이블에는 담당자의 목록과 결정에 필요한 사본만 있다. 절차집의 승인 버전과
 * 다른 승인이다. 상태를 바꾸는 쓰기는 모두 지금 상태를 조건으로 건 원시 SQL 이다(`sop-approval-request.store.ts`).
 */
@Entity('sop_approval_request')
@Unique('uq_sop_approval_request_action_key', [
  'executionId',
  'nodeId',
  'caseId',
  'actionId',
])
@Check(
  'sop_approval_request_status_check',
  `status IN ('pending', 'approved', 'rejected', 'expired', 'closed')`,
)
@Check(
  'sop_approval_request_result_check',
  `result IN ('executed', 'failed', 'unknown', 'not_run', 'not_applied')`,
)
@Check(
  'sop_approval_request_close_reason_check',
  `close_reason IN ('customer_cancelled', 'version_changed', 'session_ended', 'execution_ended')`,
)
@Check(
  'sop_approval_request_approver_role_check',
  `approver_role IN ('editor', 'admin')`,
)
@Check(
  'sop_approval_request_decided_check',
  `status NOT IN ('approved', 'rejected') OR (decided_by IS NOT NULL AND decided_at IS NOT NULL)`,
)
@Check(
  'sop_approval_request_closed_check',
  `close_reason IS NULL OR status = 'closed'`,
)
@Check(
  'sop_approval_request_customer_message_check',
  `customer_message IS NULL OR status = 'rejected'`,
)
@Check(
  'sop_approval_request_unexecuted_result_check',
  `status NOT IN ('rejected', 'expired') OR result IS NULL OR result = 'not_applied'`,
)
@Check(
  'sop_approval_request_action_started_check',
  `action_started_at IS NULL OR status = 'approved'`,
)
@Index('idx_sop_approval_request_procedure_book_id', [
  'procedureBookId',
  'workspaceId',
  'createdAt',
])
@Index('idx_sop_approval_request_pending_expires_at', ['expiresAt'], {
  where: `status = 'pending'`,
})
@Index('idx_sop_approval_request_unapplied', ['updatedAt'], {
  where: `applied_at IS NULL AND result IS NULL AND status IN ('approved', 'rejected', 'expired')`,
})
@Index('idx_sop_approval_request_node_execution_id', ['nodeExecutionId'])
export class SopApprovalRequest {
  /** `approvalRequestId`. 실행 · 노드 · 요청 건 · 보류 action 으로 정해지는 값이라 DB 가 만들지 않는다. */
  @PrimaryColumn({ type: 'uuid' })
  id: string;

  @Column({ name: 'execution_id', type: 'uuid' })
  executionId: string;

  @ManyToOne(() => Execution, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'execution_id' })
  execution?: Execution;

  /** 결정을 기다리는 노드 실행. 재구동이나 재시도로 노드 실행이 바뀌면 함께 바뀐다. */
  @Column({ name: 'node_execution_id', type: 'uuid' })
  nodeExecutionId: string;

  @ManyToOne(() => NodeExecution, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'node_execution_id' })
  nodeExecution?: NodeExecution;

  /** 복합 FK `(procedure_book_id, workspace_id)` 다. 다른 워크스페이스의 절차집은 DB 가 막는다. */
  @Column({ name: 'procedure_book_id', type: 'uuid' })
  procedureBookId: string;

  @Column({ name: 'workspace_id', type: 'uuid' })
  workspaceId: string;

  @Column({ name: 'book_version', type: 'integer' })
  bookVersion: number;

  @Column({ name: 'node_id', type: 'varchar', length: 64 })
  nodeId: string;

  @Column({ name: 'case_id', type: 'varchar', length: 64 })
  caseId: string;

  @Column({ name: 'action_id', type: 'varchar', length: 64 })
  actionId: string;

  /** 담당자에게 보일 사본. 내부용 값도 들어 있다. */
  @Column({ type: 'jsonb' })
  action: SopApprovalActionCopy;

  @Column({ name: 'approver_role', type: 'varchar', length: 16 })
  approverRole: SopApproverRole;

  @Column({ name: 'dry_run', type: 'boolean' })
  dryRun: boolean;

  @Column({ type: 'varchar', length: 16 })
  status: SopApprovalStatus;

  /** 승인한 action 을 실행하기 시작한 시각. 닫는 쪽은 비어 있을 때만 `not_applied` 를 적는다. */
  @Column({ name: 'action_started_at', type: 'timestamptz', nullable: true })
  actionStartedAt: Date | null;

  @Column({ type: 'varchar', length: 16, nullable: true })
  result: SopApprovalResult | null;

  @Column({ name: 'close_reason', type: 'varchar', length: 32, nullable: true })
  closeReason: SopApprovalCloseReason | null;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt: Date;

  @Column({ name: 'notified_at', type: 'timestamptz', nullable: true })
  notifiedAt: Date | null;

  /** 승인하거나 거절한 사람. 관계는 선언하지 않는다. 목록은 이름만 따로 읽는다. */
  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt: Date | null;

  /** 담당자끼리 보는 메모 */
  @Column({ type: 'varchar', length: 500, nullable: true })
  memo: string | null;

  /** 거절할 때 고객에게 그대로 전할 글 */
  @Column({
    name: 'customer_message',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  customerMessage: string | null;

  /** 결정이나 만료를 대화에 반영한 시각 */
  @Column({ name: 'applied_at', type: 'timestamptz', nullable: true })
  appliedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
