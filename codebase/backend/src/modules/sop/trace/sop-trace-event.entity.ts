import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Execution } from '../../executions/entities/execution.entity';

/**
 * SOP 추적 이벤트 한 건. 정본은 NERV `CLE-SOP-EVAL-TRACE` 「저장 테이블」이다.
 *
 * append-only 다. 행을 지우는 경로는 실행 삭제의 연쇄(`execution_id` FK CASCADE)뿐이다. 한 턴의 이벤트는 버퍼 순서대로
 * 넣어 같은 턴 안에서는 `id` 순서가 생긴 순서와 같다. `workspace_id` · `workflow_id` · `node_execution_id` · `node_id` ·
 * `book_id` 에는 FK 가 없다(근거는 스펙 같은 절과 `CLE-PLAT-DATA-FK`).
 *
 * 엔티티 이름은 runner 포트 타입 `SopTraceEvent` 와 겹치지 않게 `SopTraceEventEntry` 로 둔다.
 */
@Entity('sop_trace_event')
@Index('idx_sop_trace_event_execution_id', ['executionId', 'id'])
@Index('idx_sop_trace_event_session_id', ['sessionId', 'id'])
@Index('idx_sop_trace_event_workspace_type_at', ['workspaceId', 'type', 'at'])
export class SopTraceEventEntry {
  /** BIGSERIAL. 드라이버가 문자열로 돌려준다. */
  @PrimaryGeneratedColumn({ type: 'bigint' })
  id: string;

  @Column({ name: 'workspace_id', type: 'uuid' })
  workspaceId: string;

  @Column({ name: 'workflow_id', type: 'uuid' })
  workflowId: string;

  @Column({ name: 'execution_id', type: 'uuid' })
  executionId: string;

  @ManyToOne(() => Execution, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'execution_id' })
  execution?: Execution;

  @Column({ name: 'node_execution_id', type: 'uuid' })
  nodeExecutionId: string;

  @Column({ name: 'node_id', type: 'uuid' })
  nodeId: string;

  @Column({ name: 'session_id', type: 'uuid' })
  sessionId: string;

  @Column({ name: 'turn_index', type: 'integer' })
  turnIndex: number;

  @Column({ name: 'case_id', type: 'varchar', length: 64, nullable: true })
  caseId: string | null;

  @Column({ name: 'book_id', type: 'uuid' })
  bookId: string;

  @Column({ name: 'book_version', type: 'integer' })
  bookVersion: number;

  @Column({ type: 'varchar', length: 32 })
  type: string;

  @Column({ type: 'jsonb' })
  data: Record<string, unknown>;

  @Column({ type: 'timestamptz' })
  at: Date;
}
