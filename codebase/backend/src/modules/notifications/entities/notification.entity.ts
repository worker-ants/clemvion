import {
  Entity,
  PrimaryGeneratedColumn,
  Column,
  CreateDateColumn,
  ManyToOne,
  JoinColumn,
} from 'typeorm';
import { Workspace } from '../../workspaces/entities/workspace.entity';
import { User } from '../../users/entities/user.entity';

@Entity('notification')
export class Notification {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'workspace_id' })
  workspaceId: string;

  @ManyToOne(() => Workspace, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'workspace_id' })
  workspace: Workspace;

  @Column({ name: 'user_id' })
  userId: string;

  @ManyToOne(() => User)
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Column({ length: 50 })
  type: string;

  @Column({ length: 255 })
  title: string;

  @Column({ type: 'text' })
  message: string;

  @Column({
    name: 'resource_type',
    type: 'varchar',
    length: 50,
    nullable: true,
  })
  resourceType: string | null;

  @Column({ name: 'resource_id', type: 'uuid', nullable: true })
  resourceId: string | null;

  // Background 본문 실패(background_failed) 알림의 per-run attribution 키.
  // 딥링크(resource_type/resource_id=workflow)와 분리된 내부 전용 컬럼.
  // `select: false` — 목록/카운트 등 엔티티 기본 SELECT 에서 배제해 REST 응답에
  // 노출되지 않도록 강제한다 (ClassSerializer 계층 부재 대비 방어). attribution
  // 조회(findByBackgroundRun)는 WHERE 절만 쓰므로 미노출과 무관하게 동작한다
  // (spec/data-flow/8-notifications.md §2.1, migration V107).
  @Column({
    name: 'background_run_id',
    type: 'uuid',
    nullable: true,
    select: false,
  })
  backgroundRunId: string | null;

  // 고객 요청 승인 알림의 승인 요청 ID. 화면이 절차집 ID(resource_id)와 함께 링크를 만들므로 REST 응답에 싣는다.
  // FK 가 없어 승인 요청이 실행과 함께 지워져도 알림은 남는다(CLE-SOP-APPROVAL-DATA 「알림」).
  @Column({ name: 'approval_request_id', type: 'uuid', nullable: true })
  approvalRequestId: string | null;

  // 화면이 현재 언어로 고를 문구의 코드와 끼울 값. 초대 알림에만 넣는다(CLE-OBS-NOTIFY-INBOX 「화면 문구」). V180.
  @Column({
    name: 'message_code',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  messageCode: string | null;

  @Column({ name: 'message_params', type: 'jsonb', nullable: true })
  messageParams: Record<string, string | number> | null;

  @Column({ name: 'is_read', default: false })
  isRead: boolean;

  @Column({ length: 20, default: 'in_app' })
  channel: string;

  @Column({ name: 'email_sent_at', type: 'timestamptz', nullable: true })
  emailSentAt: Date | null;

  // soft delete — NULL=visible, 채워짐=사용자가 닫은 시각.
  // 목록·미읽음 카운트는 dismissed_at IS NULL 만 본다 (spec/data-flow/8-notifications.md §4).
  @Column({ name: 'dismissed_at', type: 'timestamptz', nullable: true })
  dismissedAt: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
