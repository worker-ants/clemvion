import { ApiProperty } from '@nestjs/swagger';
import { ALERT_RULE_TYPES } from '../../entities/alert-rule.entity';

/** 알림 규칙 응답 DTO */
export class AlertRuleDto {
  /** 알림 규칙 UUID */
  @ApiProperty({ format: 'uuid' })
  id: string;

  /** 소속 워크스페이스 UUID */
  @ApiProperty({ format: 'uuid' })
  workspaceId: string;

  /** 규칙 타입 */
  @ApiProperty({
    enum: ALERT_RULE_TYPES,
    example: 'failure_rate',
  })
  type: string;

  // **경위**(2026-09-04 정정, PR #1284): OpenAPI 는 이 필드를 `number` 로 문서화했지만 wire 는
  // 처음부터 문자열이었다. 컬럼이 `numeric(12,4)` 이고 TypeORM 은 정밀도를 지키려고 numeric 을
  // 문자열로 넘기는데, 당시 이 엔드포인트는 엔티티를 그대로 돌려줬다. 유일한 소비자인
  // `codebase/frontend/src/lib/api/alerts.ts` 는 이미 읽기 타입을 `string`, 쓰기 DTO 를 `number` 로
  // 나눠 두었다. 그래서 wire 는 그대로 두고 문서를 사실에 맞췄다. numeric 을 숫자로 내보내면
  // 정밀도를 지키려는 컬럼 타입의 뜻이 없어진다.
  //
  // 아래 JSDoc 은
  // `nest-cli.json` 의 `@nestjs/swagger` 플러그인이 **공개 OpenAPI `description` 으로 내보내므로**
  // 소비자에게 필요한 것만 적는다 — 내부 서사를 넣으면 API 문서에 그대로 실린다
  // (`--impl-done 20_05_42` W1).
  /**
   * 임계값. **문자열로 내려간다** — 컬럼이 `numeric(12,4)` 라 정밀도 보존을 위해 문자열로
   * 직렬화된다(예: `"10.0000"`). 쓰기(`POST`/`PATCH`)는 `number` 를 받는다.
   */
  @ApiProperty({ type: String, example: '10.0000' })
  threshold: string;

  /** 평가 윈도우 (ISO 8601 duration) */
  @ApiProperty({ example: 'PT1H' })
  window: string;

  /** 알림 채널 */
  @ApiProperty({ enum: ['in_app', 'email'], example: 'in_app' })
  channel: string;

  /** 감시 대상 워크플로우 UUID (null 이면 워크스페이스 전체) */
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  workflowId: string | null;

  /** SOP 유형의 감시 대상 절차집 UUID (null 이면 워크스페이스의 모든 절차집. 다른 유형은 항상 null) */
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  procedureBookId: string | null;

  /** 활성화 여부 */
  @ApiProperty()
  enabled: boolean;

  /** 생성 시각 */
  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  /** 수정 시각 */
  @ApiProperty({ format: 'date-time' })
  updatedAt: string;

  // ── 아래 필드는 **이미 응답에 실려 나가고 있었다** — 컨트롤러가 엔티티를 그대로
  // 반환하기 때문이다. §5.5 응답-계약 스윕이 "선언되지 않은 키" 로 검출했고,
  // 프런트엔드가 실제로 소비하므로 빼면 계약 회귀다. 선언을 실제에 맞춘다.
  //
  // 전부 **엔티티 컬럼이라 응답에 상시 존재**한다 → §5.5 의 기본형
  // (`@ApiProperty` + 컬럼이 nullable 이면 `nullable: true`). `@ApiPropertyOptional`
  // 은 `required: false` 의 별칭이라 상시 존재 필드에 쓰면 "상시 존재" 와 모순된다.

  /** 생성한 사용자 ID (없으면 `null`) */
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  createdBy: string | null;

  /** 마지막 발사 시각 (없으면 `null`) */
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  lastTriggeredAt: string | null;
}
