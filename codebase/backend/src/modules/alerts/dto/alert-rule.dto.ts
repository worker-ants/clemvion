import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Min,
} from 'class-validator';
import { IsOptionalNonNull } from '../../../common/utils/optional-non-null';
import {
  ALERT_RULE_TYPES,
  type AlertRuleType,
} from '../entities/alert-rule.entity';

const CHANNELS = ['in_app', 'email'] as const;

export class CreateAlertRuleDto {
  /** 알림 규칙 타입 (failure_rate: 실패율, duration: 평균 전체 경과, llm_cost: LLM 비용, sop_violation: SOP 1단계 위반 건수, sop_tool_failure_rate: SOP 도구 호출 실패율) */
  @ApiProperty({
    description:
      '알림 규칙 타입. failure_rate: 실패율(%) / duration: 평균 전체 경과(ms, 완료 실행의 duration_ms 평균이라 입력 대기 시간이 들어간다) / llm_cost: 누적 LLM 비용(USD) / sop_violation: SOP 1단계 위반 건수 / sop_tool_failure_rate: SOP 도구 호출 실패율(%, 평가 기간의 호출이 5건 미만이면 평가하지 않는다).',
    enum: ALERT_RULE_TYPES,
    example: 'failure_rate',
  })
  @IsEnum(ALERT_RULE_TYPES)
  type: AlertRuleType;

  /** 트리거 임계값 — type 에 따라 단위가 달라집니다 */
  @ApiProperty({
    description:
      '실패율 % / 평균 전체 경과 ms / LLM 비용 USD / SOP 위반 건수 / SOP 도구 호출 실패율 %. 관측값이 이 값보다 클 때 알립니다.',
    example: 10,
    minimum: 0,
  })
  @IsNumber()
  @Min(0)
  threshold: number;

  /** 임계값을 평가할 시간 윈도우 (ISO 8601 duration) */
  @ApiPropertyOptional({
    description:
      '임계값을 평가할 시간 윈도우 (ISO 8601 duration). 지정하지 않으면 모듈 기본값을 사용합니다. 길이가 0 인 값(PT0S, P0D)은 400 입니다. SOP 유형은 최대 7일(P7D)이고 더 길면 400 입니다.',
    example: 'PT1H',
  })
  @IsOptional()
  @IsString()
  window?: string;

  /** 알림 전송 채널 (기본 in_app) */
  @ApiPropertyOptional({
    description: '알림 전송 채널. 기본값 in_app.',
    enum: CHANNELS,
    default: 'in_app',
    example: 'in_app',
  })
  @IsOptional()
  @IsEnum(CHANNELS)
  channel?: (typeof CHANNELS)[number];

  /** 감시 대상 워크플로우 ID — 지정하지 않으면 워크스페이스 전체 */
  @ApiPropertyOptional({
    description:
      '특정 워크플로우만 모니터링하려면 ID 지정. 미지정 시 워크스페이스 전체를 대상으로 합니다. SOP 유형에는 쓸 수 없습니다(400).',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  workflowId?: string;

  /** 감시 대상 절차집 ID — SOP 유형만. 지정하지 않으면 워크스페이스의 모든 절차집 */
  @ApiPropertyOptional({
    description:
      'SOP 유형(sop_violation · sop_tool_failure_rate)을 절차집 하나로 좁히려면 ID 지정. 미지정 시 워크스페이스의 모든 절차집을 대상으로 합니다. 다른 유형에 주거나 같은 워크스페이스의 절차집이 아니면 400 입니다.',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID()
  procedureBookId?: string;

  /** 활성화 여부 (기본 true) */
  @ApiPropertyOptional({
    description: '활성화 여부. true 일 때 감시·알림이 수행됩니다.',
    default: true,
    example: true,
  })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateAlertRuleDto {
  /** 트리거 임계값 */
  @ApiPropertyOptional({
    description: '트리거 임계값 — 해당 규칙 type 에 따라 단위가 달라집니다.',
    example: 15,
    minimum: 0,
  })
  @IsOptionalNonNull()
  @IsNumber()
  @Min(0)
  threshold?: number;

  /** 임계값을 평가할 시간 윈도우 (ISO 8601 duration) */
  @ApiPropertyOptional({
    description:
      '임계값을 평가할 시간 윈도우 (ISO 8601 duration). 길이가 0 인 값(PT0S, P0D)은 400 입니다. SOP 유형의 규칙은 최대 7일(P7D)이고 더 길면 400 입니다.',
    example: 'PT30M',
  })
  @IsOptionalNonNull()
  @IsString()
  window?: string;

  /** 알림 전송 채널 */
  @ApiPropertyOptional({
    description: '알림 전송 채널.',
    enum: CHANNELS,
    example: 'email',
  })
  @IsOptionalNonNull()
  @IsEnum(CHANNELS)
  channel?: (typeof CHANNELS)[number];

  /** 활성화 여부 */
  @ApiPropertyOptional({
    description: '활성화 여부.',
    example: false,
  })
  @IsOptionalNonNull()
  @IsBoolean()
  enabled?: boolean;
}
