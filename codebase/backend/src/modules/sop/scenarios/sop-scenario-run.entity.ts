import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
} from 'typeorm';
import type {
  SopScenarioRunFailureReason,
  SopScenarioRunStatus,
} from './sop-scenario.types';

/**
 * 시나리오를 하나 이상 골라 한 번에 돌린 기록. 근거: NERV `CLE-SOP-SCENARIO` 「`sop_scenario_run`」.
 *
 * 워크플로우 실행(`execution`)과 다른 기록이고 서로 가리키지 않는다. 워크스페이스마다 끝나지 않은 행은 하나다.
 */
@Entity('sop_scenario_run')
@Check(
  'sop_scenario_run_target_check',
  `(draft_revision IS NULL) <> (version IS NULL)`,
)
@Check(
  'sop_scenario_run_status_check',
  `status IN ('queued', 'running', 'completed', 'failed', 'cancelled')`,
)
@Check(
  'sop_scenario_run_failure_reason_check',
  `failure_reason IN ('draft_changed', 'embedding_failed', 'timeout', 'interrupted', 'internal_error')`,
)
@Check(
  'sop_scenario_run_failed_reason_check',
  `(status = 'failed') = (failure_reason IS NOT NULL)`,
)
@Check(
  'sop_scenario_run_running_check',
  `status <> 'running' OR (started_at IS NOT NULL AND heartbeat_at IS NOT NULL)`,
)
@Check(
  'sop_scenario_run_finished_check',
  `(status IN ('queued', 'running')) = (finished_at IS NULL)`,
)
@Index('idx_sop_scenario_run_procedure_book_id', [
  'procedureBookId',
  'workspaceId',
])
@Index('uq_sop_scenario_run_workspace_active', ['workspaceId'], {
  unique: true,
  where: `status IN ('queued', 'running')`,
})
export class SopScenarioRun {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'workspace_id', type: 'uuid' })
  workspaceId: string;

  @Column({ name: 'procedure_book_id', type: 'uuid' })
  procedureBookId: string;

  /** 돌린 초안의 revision. 승인 버전을 돌렸으면 null */
  @Column({ name: 'draft_revision', type: 'integer', nullable: true })
  draftRevision: number | null;

  /** 돌린 승인 버전. 초안을 돌렸으면 null */
  @Column({ type: 'integer', nullable: true })
  version: number | null;

  @Column({ type: 'varchar', length: 16, default: 'queued' })
  status: SopScenarioRunStatus;

  @Column({
    name: 'failure_reason',
    type: 'varchar',
    length: 32,
    nullable: true,
  })
  failureReason: SopScenarioRunFailureReason | null;

  /** FK 는 없다. 설정을 지워도 어떤 모델로 돌렸는지 남아야 한다. */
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
