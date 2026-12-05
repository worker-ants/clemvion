import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { ProcedureBookDefinition } from '../../book';

/**
 * 절차집. 워크스페이스에 속하고 초안 정의를 한 벌 담는다. 근거: NERV `CLE-SOP-BOOK` 「저장 구조」.
 *
 * - `draft` 는 정규형 정의다(`normalizeProcedureBookDefinition` 의 결과). 노드는 초안을 읽지 않는다.
 * - `draftRevision` 은 초안을 바꿀 때마다 1 오른다. 저장 · 가져오기 · 불러오기 · 승인 요청의 `expectedRevision` 과 견준다.
 * - 승인 버전은 {@link ProcedureBookVersion} 이고 최신 승인 버전은 `version` 이 가장 큰 행이다.
 */
@Entity('procedure_book')
@Index('idx_procedure_book_workspace_updated', ['workspaceId', 'updatedAt'])
export class ProcedureBook {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'workspace_id', type: 'uuid' })
  workspaceId: string;

  @Column({ type: 'varchar', length: 100 })
  name: string;

  @Column({ type: 'text', nullable: true })
  description: string | null;

  @Column({ type: 'jsonb' })
  draft: ProcedureBookDefinition;

  @Column({ name: 'draft_revision', type: 'integer', default: 1 })
  draftRevision: number;

  @Column({ name: 'template_key', type: 'varchar', length: 64, nullable: true })
  templateKey: string | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  @Column({ name: 'updated_by', type: 'uuid' })
  updatedBy: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
