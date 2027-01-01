import { ApiProperty } from '@nestjs/swagger';

/** 알림 응답 DTO */
export class NotificationDto {
  /** 알림 UUID */
  @ApiProperty({ format: 'uuid' })
  id: string;

  /** 워크스페이스 UUID */
  @ApiProperty({ format: 'uuid' })
  workspaceId: string;

  /** 수신자 UUID */
  @ApiProperty({ format: 'uuid' })
  userId: string;

  // 근거: [알림 「Notification」](CLE-OBS-NOTIFY-INBOX#notification)
  /** 알림 타입 (snake_case enum) */
  @ApiProperty({ example: 'execution_failed' })
  type: string;

  /** 제목 */
  @ApiProperty({ example: '워크플로우 실행 실패' })
  title: string;

  /** 본문 메시지 */
  @ApiProperty()
  message: string;

  // 근거: [알림 「딥링크」](CLE-OBS-NOTIFY-INBOX#딥링크)
  /**
   * 관련 리소스 타입 — 팝오버 딥링크 계약의 라우팅 키.
   * 알림 유형에 따라 `workflow` (실행/스케줄/Background 실패 — `/workflows/<resourceId>`),
   * `integration` (통합 관련 — `/integrations/<resourceId>`),
   * `workspace_invitation` (팀 초대), `procedure_book` (고객 요청 승인) 등이 들어간다. 클라이언트는 unknown 값을 dead link 로 처리한다.
   * (Background 본문 실패의 per-run attribution 은 REST 에 노출되지 않는 내부 컬럼 `background_run_id` 가 담당.)
   */
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'workflow',
    description:
      '연관 리소스 종류 (딥링크 라우팅 키) — 현재 발행되는 값: `workflow`, `integration`, `workspace_invitation`, `procedure_book`',
  })
  resourceType: string | null;

  /** 관련 리소스 UUID (딥링크 대상 — 실패 알림은 workflow id) */
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  resourceId: string | null;

  /** 고객 요청 승인 알림(`sop_approval_requested`)의 승인 요청 UUID. 다른 유형이면 `null` 이다. */
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  approvalRequestId: string | null;

  // 근거: [알림 「화면 문구」](CLE-OBS-NOTIFY-INBOX#화면-문구)
  /** 화면이 현재 언어로 고를 문구의 코드. 초대 알림에만 있다. `null` 이면 `title` · `message` 를 그대로 보인다. */
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'team-invite:with-inviter',
  })
  messageCode: string | null;

  /** 문구에 끼울 값. 키마다 문자열이나 숫자 하나다. */
  @ApiProperty({
    type: 'object',
    additionalProperties: {
      oneOf: [{ type: 'string' }, { type: 'number' }],
    },
    nullable: true,
    example: { inviterName: 'Bob', workspaceName: 'Acme' },
  })
  messageParams: Record<string, string | number> | null;

  /** 읽음 여부 */
  @ApiProperty()
  isRead: boolean;

  /** 전달 채널 */
  @ApiProperty({ example: 'in_app', enum: ['in_app', 'email'] })
  channel: string;

  /** 이메일 발송 시각 (채널이 email 인 경우) */
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  emailSentAt: string | null;

  // 근거: [알림 「읽음과 닫기」](CLE-OBS-NOTIFY-INBOX#읽음과-닫기)
  /**
   * dismiss 시각 (soft delete) — `null` 이면 visible, 채워지면 사용자가 닫은 상태.
   * 목록·미읽음 카운트는 `dismissed_at IS NULL` 만 반환하므로 본 응답에 나타나는
   * row 의 값은 일반적으로 `null` 이다.
   */
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  dismissedAt: string | null;

  /** 생성 시각 */
  @ApiProperty({ format: 'date-time' })
  createdAt: string;
}

/** 읽지 않은 알림 개수 */
export class UnreadCountDto {
  /** 읽지 않은 알림 개수 */
  @ApiProperty({ example: 3 })
  count: number;
}

/** 전체 읽음 처리 결과 */
export class MarkAllReadResultDto {
  /** 읽음 처리된 건수 */
  @ApiProperty({ example: 12 })
  affected: number;
}
