import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import { Execution } from '../../executions/entities/execution.entity';

export type SopToolCallState =
  'started' | 'succeeded' | 'not_executed' | 'unknown';

/**
 * SOP 도구 실행기의 쓰기 호출 기록. 정본은 NERV `CLE-SOP-TOOL-CALL` 「호출 기록 (sop_tool_call)」이다.
 *
 * 쓰기 계약의 주 호출을 보내기 전에 실행 키로 `started` 행을 넣어 커밋하고 끝나면 결과로 끝맺는다. 같은 실행 키로
 * 다시 부르면 이 행을 보고 다시 보내지 않는다. `workspaceId` · `integrationId` · `calledWorkflowId` 에는 FK 가 없다.
 * 통합이나 워크플로우를 지워도 기록이 남아야 같은 실행 키의 쓰기를 다시 보내지 않는다.
 *
 * 엔티티 이름은 실행기 입력 타입 `SopToolCall` 과 겹치지 않게 `SopToolLedgerEntry` 로 둔다.
 */
@Entity('sop_tool_call')
@Check(
  'chk_sop_tool_call_state',
  "state IN ('started', 'succeeded', 'not_executed', 'unknown')",
)
@Check(
  'chk_sop_tool_call_target_kind',
  'num_nonnulls(integration_id, called_workflow_id) = 1',
)
@Unique('uq_sop_tool_call_workspace_action_key', ['workspaceId', 'actionKey'])
@Index('idx_sop_tool_call_execution', ['executionId'])
@Index(
  'idx_sop_tool_call_target_lock',
  ['workspaceId', 'targetKey', 'startedAt'],
  {
    where: "target_key IS NOT NULL AND state IN ('started', 'unknown')",
  },
)
export class SopToolLedgerEntry {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'workspace_id', type: 'uuid' })
  workspaceId: string;

  @Column({ name: 'execution_id', type: 'uuid' })
  executionId: string;

  @ManyToOne(() => Execution, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'execution_id' })
  execution?: Execution;

  /** 실행 키 문자열(`actionKeyString`). */
  @Column({ name: 'action_key', type: 'text' })
  actionKey: string;

  /** 잠금 키(`targetKeyString`). 대상 키가 없으면 null. 대상 잠금(`SopToolLedger`)이 이 값으로 같은 대상의 기록을 찾는다. */
  @Column({ name: 'target_key', type: 'text', nullable: true })
  targetKey: string | null;

  @Column({ name: 'contract_id', type: 'varchar', length: 200 })
  contractId: string;

  @Column({ type: 'varchar', length: 20 })
  service: string;

  @Column({ type: 'varchar', length: 500 })
  operation: string;

  /** 쓴 연결. 워크플로우 바인딩이면 null. `calledWorkflowId` 와 둘 중 하나만 값이 있다(CHECK). */
  @Column({ name: 'integration_id', type: 'uuid', nullable: true })
  integrationId: string | null;

  /** 워크플로우 바인딩이 부른 워크플로우. 그 밖의 바인딩이면 null. */
  @Column({ name: 'called_workflow_id', type: 'uuid', nullable: true })
  calledWorkflowId: string | null;

  @Column({ type: 'varchar', length: 20 })
  state: SopToolCallState;

  /** 성공한 계약 출력. 성공이 아니면 null. */
  @Column({ type: 'jsonb', nullable: true })
  output: Record<string, unknown> | null;

  @Column({ name: 'error_code', type: 'varchar', length: 64, nullable: true })
  errorCode: string | null;

  @CreateDateColumn({ name: 'started_at', type: 'timestamptz' })
  startedAt: Date;

  @Column({ name: 'finished_at', type: 'timestamptz', nullable: true })
  finishedAt: Date | null;
}
