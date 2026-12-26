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
 * - `sharedTemplate*` 은 어느 공유 템플릿으로 만들었는지다. 기본 템플릿으로 만들었으면 `templateKey` 만 있다.
 */
@Entity('procedure_book')
@Index('idx_procedure_book_workspace_updated', ['workspaceId', 'updatedAt'])
@Index('idx_procedure_book_shared_template_id', ['sharedTemplateId'], {
  where: `shared_template_id IS NOT NULL`,
})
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

  /** 만들 때 고른 공유 템플릿. 다른 워크스페이스가 게시한 것일 수 있다. 게시를 거두면 빈다. */
  @Column({ name: 'shared_template_id', type: 'uuid', nullable: true })
  sharedTemplateId: string | null;

  /** 만들 때의 템플릿 이름. 게시를 거둬도 남는다. */
  @Column({
    name: 'shared_template_name',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  sharedTemplateName: string | null;

  /** 만들 때의 게시 버전. 게시를 거둬도 남는다. */
  @Column({
    name: 'shared_template_publish_version',
    type: 'integer',
    nullable: true,
  })
  sharedTemplatePublishVersion: number | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy: string;

  @Column({ name: 'updated_by', type: 'uuid' })
  updatedBy: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamptz' })
  updatedAt: Date;
}
