import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryColumn,
} from 'typeorm';

/**
 * 공유 템플릿을 쓸 수 있게 고른 다른 워크스페이스. 근거: NERV `CLE-SOP-TEMPLATE`
 * 「`procedure_book_shared_template_target`」.
 *
 * 게시한 워크스페이스는 늘 쓸 수 있어서 행을 만들지 않는다. 템플릿이나 워크스페이스를 지우면 함께 지워진다.
 */
@Entity('procedure_book_shared_template_target')
@Index('idx_procedure_book_shared_template_target_workspace_id', [
  'workspaceId',
])
export class ProcedureBookSharedTemplateTarget {
  @PrimaryColumn({ name: 'template_id', type: 'uuid' })
  templateId: string;

  @PrimaryColumn({ name: 'workspace_id', type: 'uuid' })
  workspaceId: string;

  @Column({ name: 'shared_by', type: 'uuid' })
  sharedBy: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
