import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
  Unique,
} from 'typeorm';
import type {
  CompiledProcedureBook,
  ProcedureBookCheckIssue,
  ProcedureBookDefinition,
} from '../../book';

/** 개념 · 절차 · 안내 문서 ID 에서 임베딩 벡터로 가는 표 */
export type ProcedureBookEmbeddingMap = Record<string, number[]>;

/**
 * 절차집의 승인 버전. 승인할 때 한 행씩 쌓이고 고치지 않는다. 근거: NERV `CLE-SOP-BOOK` 「저장 구조」 · 「승인」.
 *
 * 이 행은 승인(`ProcedureBookApprovalService`)만 INSERT 한다. 나머지 절차집 API 와 절차집 포트는 읽기만 한다.
 * `embeddingConfigId` 에는 FK 가 없다. 모델 설정을 지워도 버전에 적힌 값이 남아야 한다.
 */
@Entity('procedure_book_version')
@Unique('uq_procedure_book_version_book_version', [
  'procedureBookId',
  'version',
])
export class ProcedureBookVersion {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'procedure_book_id', type: 'uuid' })
  procedureBookId: string;

  @Column({ type: 'integer' })
  version: number;

  @Column({ type: 'jsonb' })
  definition: ProcedureBookDefinition;

  @Column({ type: 'jsonb' })
  compiled: CompiledProcedureBook;

  @Column({ type: 'text', array: true, default: () => "'{}'" })
  services: string[];

  /** 승인 때 남은 경고. 승인 검증 결과의 한도까지만 담는다. */
  @Column({ type: 'jsonb', default: () => "'[]'" })
  warnings: ProcedureBookCheckIssue[];

  /**
   * 승인 때 남은 경고의 전체 수. `warnings` 에 담지 않은 경고도 센다. 이 컬럼을 더하기 전에 승인한 버전은 `null` 이고
   * 그때는 `warnings` 의 길이가 전체 수다.
   */
  @Column({ name: 'warning_count', type: 'integer', nullable: true })
  warningCount: number | null;

  @Column({ name: 'embedding_config_id', type: 'uuid' })
  embeddingConfigId: string;

  @Column({ name: 'embedding_model', type: 'varchar', length: 200 })
  embeddingModel: string;

  @Column({ name: 'concept_embeddings', type: 'jsonb' })
  conceptEmbeddings: ProcedureBookEmbeddingMap;

  @Column({ name: 'procedure_embeddings', type: 'jsonb' })
  procedureEmbeddings: ProcedureBookEmbeddingMap;

  @Column({ name: 'guide_embeddings', type: 'jsonb' })
  guideEmbeddings: ProcedureBookEmbeddingMap;

  @Column({ name: 'source_revision', type: 'integer' })
  sourceRevision: number;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  @Column({ name: 'approved_by', type: 'uuid' })
  approvedBy: string;

  @CreateDateColumn({ name: 'approved_at', type: 'timestamptz' })
  approvedAt: Date;
}
