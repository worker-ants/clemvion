import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type {
  SopAuthoringFailureReason,
  SopAuthoringPhase,
  SopAuthoringProposal,
  SopAuthoringRunStatus,
  SopAuthoringSourceKind,
} from './sop-authoring.types';

/**
 * 문서 하나로 절차집 초안의 제안을 만드는 작성 실행. 근거: NERV `CLE-SOP-AUTHOR` 「`sop_authoring_run`」.
 *
 * 워크플로우 실행(`execution`)과 다른 기록이고 서로 가리키지 않는다. 절차집마다 끝나지 않은 행은 하나다. 원문은 저장하지
 * 않는다.
 */
@Entity('sop_authoring_run')
@Check(
  'sop_authoring_run_status_check',
  `status IN ('queued', 'running', 'completed', 'failed', 'cancelled')`,
)
@Check(
  'sop_authoring_run_failure_reason_check',
  `failure_reason IN ('source_expired', 'model_error', 'timeout', 'interrupted', 'internal_error')`,
)
@Check(
  'sop_authoring_run_failed_reason_check',
  `(status = 'failed') = (failure_reason IS NOT NULL)`,
)
@Check(
  'sop_authoring_run_source_kind_check',
  `source_kind IN ('text', 'md', 'txt', 'pdf')`,
)
@Check(
  'sop_authoring_run_phase_check',
  `phase IN ('outlining', 'filling', 'assembling')`,
)
@Check(
  'sop_authoring_run_proposal_check',
  `(status = 'completed') = (proposal IS NOT NULL)`,
)
@Check(
  'sop_authoring_run_running_check',
  `status <> 'running' OR (started_at IS NOT NULL AND heartbeat_at IS NOT NULL)`,
)
@Check(
  'sop_authoring_run_finished_check',
  `(status IN ('queued', 'running')) = (finished_at IS NULL)`,
)
@Index('idx_sop_authoring_run_procedure_book_id', [
  'procedureBookId',
  'workspaceId',
  'createdAt',
])
@Index('uq_sop_authoring_run_procedure_book_active', ['procedureBookId'], {
  unique: true,
  where: `status IN ('queued', 'running')`,
})
export class SopAuthoringRun {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'workspace_id', type: 'uuid' })
  workspaceId: string;

  @Column({ name: 'procedure_book_id', type: 'uuid' })
  procedureBookId: string;

  @Column({ type: 'varchar', length: 16, default: 'queued' })
  status: SopAuthoringRunStatus;

  @Column({
    name: 'failure_reason',
    type: 'varchar',
    length: 32,
    nullable: true,
  })
  failureReason: SopAuthoringFailureReason | null;

  @Column({ name: 'source_kind', type: 'varchar', length: 8 })
  sourceKind: SopAuthoringSourceKind;

  /** 올린 파일의 이름. 붙여 넣은 글이면 null */
  @Column({
    name: 'source_name',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  sourceName: string | null;

  @Column({ name: 'source_chars', type: 'integer' })
  sourceChars: number;

  /** 제안을 만들 때 읽은 초안의 revision. 워커가 초안을 읽기 전이면 null */
  @Column({ name: 'draft_revision', type: 'integer', nullable: true })
  draftRevision: number | null;

  @Column({ type: 'varchar', length: 16, nullable: true })
  phase: SopAuthoringPhase | null;

  @Column({ name: 'phase_done', type: 'integer', default: 0 })
  phaseDone: number;

  @Column({ name: 'phase_total', type: 'integer', default: 0 })
  phaseTotal: number;

  /** `completed` 일 때만 값이 있다. */
  @Column({ type: 'jsonb', nullable: true })
  proposal: SopAuthoringProposal | null;

  /** FK 는 없다. 설정을 지워도 어떤 모델로 만들었는지 남아야 한다. */
  @Column({ name: 'model_config_id', type: 'uuid' })
  modelConfigId: string;

  @Column({ type: 'varchar', length: 200 })
  model: string;

  @Column({ name: 'input_tokens', type: 'integer', default: 0 })
  inputTokens: number;

  @Column({ name: 'output_tokens', type: 'integer', default: 0 })
  outputTokens: number;

  @Column({ name: 'requested_by', type: 'uuid' })
  requestedBy: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @Column({ name: 'started_at', type: 'timestamptz', nullable: true })
  startedAt: Date | null;

  /** 워커의 진행 신호 */
  @Column({ name: 'heartbeat_at', type: 'timestamptz', nullable: true })
  heartbeatAt: Date | null;

  @Column({ name: 'cancel_requested_at', type: 'timestamptz', nullable: true })
  cancelRequestedAt: Date | null;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;
}
