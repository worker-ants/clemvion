import {
  IsString,
  IsOptional,
  IsBoolean,
  IsObject,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { IsOptionalNonNull } from '../../../common/utils/optional-non-null';
import { Transform, Type } from 'class-transformer';
import { ApiPropertyOptional } from '@nestjs/swagger';
import {
  RAW_CONFIG_MERGE_SUMMARY,
  RAW_CONFIG_REJECTION_SUMMARY,
} from '../trigger-config-internal-fields';
import { NotificationConfigDto } from './notification-config.dto';
import { InteractionConfigDto } from './interaction-config.dto';
import { ChatChannelUpdateConfigDto } from './chat-channel-config.dto';

export class UpdateTriggerDto {
  /** 트리거 이름 */
  @ApiPropertyOptional({
    description: '트리거 이름',
    maxLength: 255,
    example: 'Webhook 수신 훅',
  })
  @IsOptionalNonNull()
  @IsString()
  @MaxLength(255)
  name?: string;

  /** 활성화 여부 */
  @ApiPropertyOptional({
    description: '활성화 여부. false일 경우 이벤트를 받아도 실행되지 않음',
    example: true,
  })
  @IsOptionalNonNull()
  @IsBoolean()
  isActive?: boolean;

  // 근거: [시크릿 저장소 「규칙」](CLE-INT-SECRET#규칙)
  // 근거: [트리거 관리 「PATCH 본문 계약」](CLE-TRIG-MANAGE-API#patch-본문-계약)
  /** 타입별 설정값 */
  @ApiPropertyOptional({
    description: `타입별 부가 설정값. ${RAW_CONFIG_MERGE_SUMMARY} ${RAW_CONFIG_REJECTION_SUMMARY}`,
    type: 'object',
    additionalProperties: true,
    example: { method: 'POST' },
  })
  @IsOptional()
  @IsObject()
  config?: Record<string, unknown>;

  // 근거:
  //   - [웹훅 「비밀성」](CLE-TRIG-WEBHOOK#비밀성) v4 UUID 형식 강제
  //   - [웹훅 「경로 변경」](CLE-TRIG-WEBHOOK-API#경로-변경)
  //   - [트리거 데이터와 흐름 「트리거와 스케줄 동기화」](CLE-TRIG-DATA-MODEL#트리거와-스케줄-동기화) schedule 타입 변경 거부
  /**
   * Webhook 엔드포인트 경로 (v4 UUID).
   *
   * webhook 트리거에서는 **변경 가능**하다 — 변경 시 기존 URL 로 들어오던 호출은 즉시 404 가
   * 되므로 프론트(`webhook-config-card`)는 confirm 경고 후 PATCH 한다. v4 UUID 형식 강제는
   * 예측 가능 경로 직접 지정(squatting) 차단용이다.
   * 변경을 거부하는 것은 **schedule 타입 트리거에 한해서**다 (스케줄 메타 동기화 보호,
   * `triggers.service.ts` update()).
   *
   * `null` 은 400 `VALIDATION_ERROR` 로 거부한다(`IsOptionalNonNull`) — 경로를 유지하려면 키를
   * 생략한다. 종전 `@IsOptional()` 은 null 을 통과시켜 웹훅 수신 경로가 200 과 함께 조용히 지워졌다.
   */
  @ApiPropertyOptional({
    description:
      'Webhook 트리거 전용. 수신 엔드포인트 경로 — v4 UUID 형식만 허용. ' +
      'webhook 트리거는 변경 가능하나 변경 시 기존 URL 은 ' +
      '404 가 된다. schedule 타입 트리거에 한해 service 가 변경을 거부한다(VALIDATION_ERROR). ' +
      'null 은 400 VALIDATION_ERROR — 경로를 유지하려면 키를 생략한다.',
    format: 'uuid',
    example: '550e8400-e29b-41d4-a716-446655440000',
  })
  @IsOptionalNonNull()
  @IsUUID('4')
  endpointPath?: string;

  /** 인증 설정 UUID */
  @ApiPropertyOptional({
    description: '연결할 인증 설정(auth-config) UUID',
    format: 'uuid',
    nullable: true,
    example: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  })
  @IsOptional()
  @IsUUID()
  @Transform(({ value }: { value: unknown }) => (value === '' ? null : value))
  authConfigId?: string | null;

  /**
   * Outbound notification webhook 설정. [Spec EIA §4]. 부분 갱신 — 전체 객체를 다시 보내야 한다.
   *
   * `null` 은 해제다. 보내지 않은 필드는 그대로 두므로 `null` 말고는 이 블록을 지울 방법이 없다. 그래서
   * `@IsOptionalNonNull` 로 거부하지 않고 `@IsOptional()` 과 `nullable: true` 로 받는다. 서비스(`mergeExternalConfig`)는
   * `null` 을 저장하지 않고 `config` 에서 키를 지운다.
   *
   * 통째로 교체해도 `signing.secretRef` 는 요청으로 받지 않고 서버가 정한다. 처음 붙이면 서버가 서명 시크릿을 발급한다.
   */
  // 근거: [트리거 관리 「PATCH 본문 계약」](CLE-TRIG-MANAGE-API#patch-본문-계약)
  @ApiPropertyOptional({
    type: () => NotificationConfigDto,
    nullable: true,
    description:
      'EIA 알림 웹훅 설정. 보내면 객체를 통째로 교체한다. null 을 보내면 알림 설정을 해제하고 저장된 `config.notification` 키를 지운다. 생략하면 그대로 둔다.',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => NotificationConfigDto)
  notification?: NotificationConfigDto | null;

  /**
   * Inbound interaction 채널 설정. [Spec EIA §4].
   *
   * `null` 은 `notification` 과 같은 해제 계약이다. 키를 지우면 저장된 트리거 단위 토큰도 함께 사라지므로 서비스가 커밋 뒤
   * 그 토큰으로 연 스트림을 닫는다.
   *
   * `triggerToken` 은 요청으로 받지 않고 서버가 정한다. `tokenStrategy` 가 `per_trigger` 가 아니게 되면 저장된 토큰을 지우고
   * 그 토큰으로 연 SSE 스트림을 닫는다. `enabled=false` 면 토큰은 남기고 스트림만 닫는다.
   *
   * `identity` 만 통째 교체의 예외다. 저장된 값 위에 합치고 서버 상태 키는 행의 값을 쓴다. `null` 해제면 고객 식별 시크릿도
   * 커밋 뒤 지운다.
   */
  @ApiPropertyOptional({
    type: () => InteractionConfigDto,
    nullable: true,
    description:
      'EIA 인터랙션 설정. 보내면 객체를 통째로 교체한다. 단 `identity` 는 저장된 값 위에 합친다(생략하면 유지). null 을 보내면 인터랙션 설정을 해제하고 저장된 `config.interaction` 키(트리거 단위 토큰 · 고객 식별 설정과 시크릿 포함)를 지운다. 생략하면 그대로 둔다.',
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => InteractionConfigDto)
  interaction?: InteractionConfigDto | null;

  /** Chat Channel 어댑터 설정. [Spec Chat Channel §4.1]. 부분 갱신 — 전체 객체 다시 send. */
  /**
   * **생성용과 다른 DTO 다** — PATCH 는 `botToken`·`inboundSigningPlaintext` 를 받지 않는다
   * (R-CC-21 / D-1). 두 필드가 실리면 400 `VALIDATION_ERROR`.
   */
  @ApiPropertyOptional({ type: () => ChatChannelUpdateConfigDto })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => ChatChannelUpdateConfigDto)
  chatChannel?: ChatChannelUpdateConfigDto;
}
