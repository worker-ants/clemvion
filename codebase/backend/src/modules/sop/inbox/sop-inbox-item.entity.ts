import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import type {
  SopInboxFailureReason,
  SopInboxResultColumn,
  SopInboxStatus,
} from './sop-inbox.types';

/**
 * 보강함의 처리 기록. 근거: NERV `CLE-SOP-INBOX` 「`sop_inbox_item`」.
 *
 * 항목은 `sop_trace_event` 의 `unmatched` 행이다. 이 테이블에는 사람이 상태를 바꿨거나 임베딩을 계산했거나 다시 분류한
 * 항목의 행만 있다. 고객이 보낸 글은 옮겨 적지 않는다.
 *
 * `embedding`(차원 없는 pgvector 컬럼)은 TypeORM 이 모르는 타입이라 선언하지 않는다. 보강함의 읽기와 쓰기는 모두 원시
 * SQL 이다(`sop-inbox-item.query.ts` · `sop-inbox-record.store.ts` · `sop-inbox-similarity.query.ts`).
 */
@Entity('sop_inbox_item')
@Check(
  'sop_inbox_item_status_check',
  `status IN ('new', 'reviewing', 'resolved', 'dismissed')`,
)
@Check(
  'sop_inbox_item_dismiss_reason_check',
  `(status = 'dismissed') = (dismiss_reason IS NOT NULL)`,
)
@Check(
  'sop_inbox_item_resolved_result_check',
  `status <> 'resolved' OR COALESCE(result IN ('procedure_found', 'undecided'), false)`,
)
@Index('idx_sop_inbox_item_execution_id', ['executionId'])
@Index('idx_sop_inbox_item_procedure_book_id', [
  'procedureBookId',
  'workspaceId',
])
export class SopInboxItem {
  /** 가리키는 `unmatched` 이벤트의 id. FK 는 없다. 드라이버가 문자열로 돌려준다. */
  @PrimaryColumn({ name: 'trace_event_id', type: 'bigint' })
  traceEventId: string;

  @Column({ name: 'execution_id', type: 'uuid' })
  executionId: string;

  @Column({ name: 'procedure_book_id', type: 'uuid' })
  procedureBookId: string;

  @Column({ name: 'workspace_id', type: 'uuid' })
  workspaceId: string;

  @Column({ type: 'varchar', length: 16, default: 'new' })
  status: SopInboxStatus;

  @Column({
    name: 'dismiss_reason',
    type: 'varchar',
    length: 500,
    nullable: true,
  })
  dismissReason: string | null;

  @Column({ name: 'status_changed_by', type: 'uuid', nullable: true })
  statusChangedBy: string | null;

  @Column({ name: 'status_changed_at', type: 'timestamptz', nullable: true })
  statusChangedAt: Date | null;

  /** 임베딩을 만든 설정. FK 는 없다. 설정을 지워도 무엇으로 만들었는지 남아야 한다. */
  @Column({ name: 'embedding_config_id', type: 'uuid', nullable: true })
  embeddingConfigId: string | null;

  @Column({
    name: 'embedding_model',
    type: 'varchar',
    length: 200,
    nullable: true,
  })
  embeddingModel: string | null;

  /** 마지막으로 판정한 다시 분류의 결과. 실패는 적지 않는다. */
  @Column({ type: 'varchar', length: 32, nullable: true })
  result: SopInboxResultColumn | null;

  /** 마지막 다시 분류가 실패한 이유. 다음에 판정하면 비운다. */
  @Column({
    name: 'result_reason',
    type: 'varchar',
    length: 32,
    nullable: true,
  })
  resultReason: SopInboxFailureReason | null;

  @Column({ name: 'result_version', type: 'integer', nullable: true })
  resultVersion: number | null;

  @Column({
    name: 'result_concept_id',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  resultConceptId: string | null;

  @Column({
    name: 'result_procedure_id',
    type: 'varchar',
    length: 255,
    nullable: true,
  })
  resultProcedureId: string | null;

  @Column({ name: 'result_at', type: 'timestamptz', nullable: true })
  resultAt: Date | null;

  /** 다시 분류가 진행 중이라는 표시. `leaseUntil` 이 지나면 다른 요청이 가져갈 수 있다. */
  @Column({ name: 'lease_token', type: 'uuid', nullable: true })
  leaseToken: string | null;

  @Column({ name: 'lease_until', type: 'timestamptz', nullable: true })
  leaseUntil: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
