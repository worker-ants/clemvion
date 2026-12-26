import {
  Check,
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import type { ProcedureBookDefinition } from '../../book';
import {
  SHARED_TEMPLATE_DESCRIPTION_MAX_LENGTH,
  SHARED_TEMPLATE_NAME_MAX_LENGTH,
} from '../shared-procedure-book-template-limits';

/**
 * 워크스페이스가 게시한 공유 템플릿. 근거: NERV `CLE-SOP-TEMPLATE` 「`procedure_book_shared_template`」.
 *
 * - 서버와 함께 배포하는 기본 템플릿(`ProcedureBookTemplate`)과 다르다. 게시한 워크스페이스와 공유 대상만 쓴다.
 * - `definition` 은 게시할 때 승인 버전에서 복사한 사본이다. 원본 절차집을 고치거나 지워도 바뀌지 않는다.
 * - `(procedure_book_id, workspace_id)` 는 절차집을 가리키는 복합 FK 다. 원본을 지우면 `procedure_book_id` 만 빈다.
 * - 쓰는 쪽마다 행을 잠그는 세기가 다르다. 이유는 `shared-procedure-book-template.store.ts` 머리에 있다.
 */
@Entity('procedure_book_shared_template')
@Check(
  'procedure_book_shared_template_publish_version_check',
  `publish_version >= 1`,
)
@Index(
  'uq_procedure_book_shared_template_procedure_book_id',
  ['procedureBookId'],
  { unique: true, where: `procedure_book_id IS NOT NULL` },
)
@Index('idx_procedure_book_shared_template_workspace_id_published_at', [
  'workspaceId',
  'publishedAt',
])
export class ProcedureBookSharedTemplate {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  /** 게시한 워크스페이스 */
  @Column({ name: 'workspace_id', type: 'uuid' })
  workspaceId: string;

  /** 원본 절차집. 지웠으면 `null` 이고 다시 게시할 수 없다. */
  @Column({ name: 'procedure_book_id', type: 'uuid', nullable: true })
  procedureBookId: string | null;

  @Column({ type: 'varchar', length: SHARED_TEMPLATE_NAME_MAX_LENGTH })
  name: string;

  @Column({
    type: 'varchar',
    length: SHARED_TEMPLATE_DESCRIPTION_MAX_LENGTH,
    nullable: true,
  })
  description: string | null;

  /** 게시할 때마다 1 오른다. 절차집의 승인 버전 번호와 다르다. */
  @Column({ name: 'publish_version', type: 'integer' })
  publishVersion: number;

  @Column({ name: 'approved_version', type: 'integer' })
  approvedVersion: number;

  @Column({ type: 'jsonb' })
  definition: ProcedureBookDefinition;

  /** 바인딩에 쓰인 서비스 유형. 목록이 `definition` 을 읽지 않도록 게시할 때 계산해 둔다. */
  @Column({ type: 'text', array: true })
  services: string[];

  @Column({ name: 'workflow_labels', type: 'text', array: true })
  workflowLabels: string[];

  @Column({ name: 'uses_knowledge_base', type: 'boolean' })
  usesKnowledgeBase: boolean;

  @Column({ name: 'published_by', type: 'uuid' })
  publishedBy: string;

  @Column({ name: 'published_at', type: 'timestamptz' })
  publishedAt: Date;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
