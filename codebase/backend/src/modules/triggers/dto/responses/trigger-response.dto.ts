import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { TriggerIssuedSecretsDto } from './trigger-secret-issue-response.dto';
import type {
  TriggerChatChannelHealth,
  TriggerNotificationHealth,
} from '../../entities/trigger.entity';

// 왜 좁혔나 — `findAll` 의 `leftJoinAndSelect('t.workflow','w')` 와 `findById` 의
// `relations: { workflow: true }` 가 **Workflow 엔티티 전체**를 실어 왔고 `TriggerDto` 는 그것을
// 선언조차 하지 않았다. §5.5 응답-계약 대조를 목록·수정 경로로 넓히자 드러났다
// (`review/code/2026/09/05/21_40_37` W1). `ScheduleDto.trigger` 와 같은 처방이다.
// 소비처는 `triggers/page.tsx`(`id` · `name`)와 웹채팅 콘솔 `use-web-chat.ts`(`isActive`)다.
//
// 자매 참조 타입(`ScheduleTriggerWorkflowRefDto`)과 담는 필드가 다른 것은 의도다(아래 JSDoc)
// — `review/consistency/2026/09/06/00_48_52` W2.
//
// 내부 서사를 `//` 에 두는 이유: `swagger.md §3` · `review-citations.md §3`.
/**
 * 트리거에 연결된 워크플로우의 **참조**. `id` · `name` · `isActive` 를 담는다.
 *
 * 스케줄 응답의 자매 타입 `ScheduleTriggerWorkflowRefDto` 는 `name` **하나만** 싣는다 —
 * **의도적으로 다르다.** 각 참조는 그 응답의 소비처가 실제로 읽는 필드만 담는다:
 * `triggers/page.tsx` 는 `t.workflow?.id` 로 링크를 걸고 웹채팅 콘솔은 `t.workflow?.isActive` 로 비활성
 * 안내를 보이지만 스케줄 화면은 이름만 표시한다.
 * 이름이 접두어 하나만 다르므로 **한쪽을 다른 쪽으로 갈아 끼우지 말 것**.
 */
export class TriggerWorkflowRefDto {
  /** 워크플로우 UUID */
  @ApiProperty({ format: 'uuid' })
  id: string;

  /** 워크플로우 이름 */
  @ApiProperty()
  name: string;

  /**
   * 워크플로우 활성 여부. `false` 면 트리거가 활성이어도 새 실행이 시작되지 않는다.
   *
   * 서버는 `workflow` 를 싣는 응답에 늘 함께 싣는다. 나중에 더한 필드라 이 값이 없는 응답을 받은 클라이언트는
   * 활성 여부를 모르는 것으로 다룬다.
   */
  @ApiPropertyOptional()
  isActive?: boolean;
}

/** 트리거 응답 DTO */
export class TriggerDto {
  /** 트리거 UUID */
  @ApiProperty({ format: 'uuid' })
  id: string;

  /** 소속 워크스페이스 UUID */
  @ApiProperty({ format: 'uuid' })
  workspaceId: string;

  /** 연결된 워크플로우 UUID */
  @ApiProperty({ format: 'uuid' })
  workflowId: string;

  /** 트리거 타입 (webhook, manual, schedule) */
  @ApiProperty({ enum: ['webhook', 'manual', 'schedule'], example: 'webhook' })
  type: string;

  /** 트리거 이름 */
  @ApiProperty({ example: '리드 유입 웹훅' })
  name: string;

  /** 활성화 여부 */
  @ApiProperty()
  isActive: boolean;

  /** 트리거 설정 */
  @ApiProperty({ type: 'object', additionalProperties: true })
  config: Record<string, unknown>;

  /** 엔드포인트 경로 (webhook 타입) */
  @ApiProperty({ type: String, nullable: true, example: 'abcd1234' })
  endpointPath: string | null;

  /** 인증 설정 UUID */
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  authConfigId: string | null;

  /** 마지막 실행 시각 */
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  lastTriggeredAt: string | null;

  /** Cron 식 (schedule 타입 트리거의 목록·단건 조회 모두 채워짐) */
  @ApiPropertyOptional({ example: '0 9 * * 1-5' })
  cronExpression?: string;

  /** 타임존 (schedule 타입 트리거의 목록·단건 조회 모두 채워짐) */
  @ApiPropertyOptional({ example: 'Asia/Seoul' })
  timezone?: string;

  /**
   * 다음 실행 예정 시각 — **키 생략형**이다 (§5.5 기준 (b)).
   *
   * `cronExpression` · `timezone` 과 같이 schedule 타입 트리거의 목록 · 단건 조회에만 덧붙는다.
   * 스케줄의 다음 실행 시각이 비어 있으면(cron 해석 실패 등) `null` 대신 키를 뺀다.
   */
  @ApiPropertyOptional({ format: 'date-time' })
  nextRunAt?: string;

  /** 생성 시각 */
  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  /** 수정 시각 */
  @ApiProperty({ format: 'date-time' })
  updatedAt: string;

  /**
   * 연결된 워크플로우 — **키 생략형**이다 (§5.5 기준 (b)).
   *
   * 목록·단건 조회와 **수정**(`update()` 가 `findById` 로 시작한다) 에서 로드된다.
   * **생성 응답에만 없다** — 그래서 소비처도 `t.workflow?.name ?? ""` 로 읽는다.
   */
  @ApiPropertyOptional({ type: () => TriggerWorkflowRefDto })
  workflow?: TriggerWorkflowRefDto;

  // ── 아래 필드는 **이미 응답에 실려 나가고 있었다** — 컨트롤러가 엔티티를 그대로
  // 반환하기 때문이다. §5.5 응답-계약 스윕이 "선언되지 않은 키" 로 검출했고,
  // 프런트엔드가 실제로 소비하므로 빼면 계약 회귀다. 선언을 실제에 맞춘다.
  //
  // 전부 **엔티티 컬럼이라 응답에 상시 존재**한다 → §5.5 의 기본형
  // (`@ApiProperty` + 컬럼이 nullable 이면 `nullable: true`). `@ApiPropertyOptional`
  // 은 `required: false` 의 별칭이라 상시 존재 필드에 쓰면 "상시 존재" 와 모순된다.

  /** chat-channel 연동 상태 */
  @ApiProperty({ enum: ['unknown', 'healthy', 'degraded'], example: 'healthy' })
  chatChannelHealth: TriggerChatChannelHealth;

  // 근거: [응답 자격 증명 마스킹 「트리거 응답의 마지막 오류」](CLE-API-EGRESS#310-트리거-응답의-마지막-오류), NERV Task `CLE-T-H0GF4K`
  /**
   * chat-channel 마지막 오류 메시지 (없으면 `null`). 자격 증명 모양은 `***` 로 가려서 내보낸다.
   * 저장된 원문과 다를 수 있다.
   */
  @ApiProperty({ nullable: true, type: String })
  chatChannelLastError: string | null;

  /** chat-channel 최초 설정 시각 (없으면 `null`) */
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  chatChannelSetupAt: string | null;

  /** chat-channel bot token 최종 회전 시각 (없으면 `null`) */
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  chatChannelRotatedAt: string | null;

  /** outbound notification 발송 상태 */
  @ApiProperty({ enum: ['unknown', 'healthy', 'degraded'], example: 'healthy' })
  notificationHealth: TriggerNotificationHealth;

  // 근거: [응답 자격 증명 마스킹 「트리거 응답의 마지막 오류」](CLE-API-EGRESS#310-트리거-응답의-마지막-오류), NERV Task `CLE-T-H0GF4K`
  /**
   * outbound notification 마지막 오류 메시지 (없으면 `null`). 자격 증명 모양은 `***` 로
   * 가려서 내보낸다. 저장된 원문과 다를 수 있다.
   */
  @ApiProperty({ nullable: true, type: String })
  notificationLastError: string | null;

  /** outbound notification secret 최종 회전 시각 (없으면 `null`) */
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  notificationRotatedAt: string | null;

  // 근거: [트리거 관리 「API」](CLE-TRIG-MANAGE#api), [시크릿 저장소 「규칙」](CLE-INT-SECRET#규칙) 규칙 4 · 5, NERV Task `CLE-T-M6PERB`
  // 키 생략형이다([HTTP API 규약 §5.5](CLE-API-CONV#55-부재-표현-null-과-키-생략) 기준 (b)) — 생성 · 수정 가운데 서버가
  // 첫 알림 서명 시크릿이나 트리거 단위 토큰을 발급한 응답에만 있다(NERV Task `CLE-T-EQDYC1`). 규칙 4 의 예외 응답도
  // 응답-계약 검증(규칙 5)을 받으므로 선언한다.
  /**
   * 이 응답에서만 보이는 일회성 평문. 서버가 첫 알림 서명 시크릿이나 트리거 단위 인터랙션 토큰을 발급한
   * 생성 · 수정 응답에만 있다. 조회 응답에는 없다. 트리거 저장과 비밀 발급은 함께 성공하거나 함께 실패한다.
   */
  @ApiPropertyOptional({ type: () => TriggerIssuedSecretsDto, readOnly: true })
  secrets?: TriggerIssuedSecretsDto;
}

/** 트리거 실행 이력 아이템 */
export class TriggerHistoryItemDto {
  /** 실행 UUID */
  @ApiProperty({ format: 'uuid' })
  id: string;

  /** 실행 상태 */
  @ApiProperty({
    example: 'completed',
    enum: [
      'pending',
      'running',
      'completed',
      'failed',
      'cancelled',
      'waiting_for_input',
    ],
  })
  status: string;

  /** 시작 시각 */
  @ApiProperty({ format: 'date-time' })
  startedAt: string;

  /** 소요 시간(ms) */
  @ApiProperty({ type: Number, nullable: true })
  durationMs: number | null;
}
