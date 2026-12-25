import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsInt,
  IsNotEmpty,
  IsObject,
  IsString,
  Max,
  Min,
} from 'class-validator';
import { IsOptionalNonNull } from '../../../../common/utils/optional-non-null';
import { PostgresVarchar } from '../../../../common/utils/postgres-text';

// 근거: NERV `CLE-SOP-SCENARIO` 「API」.
/** 시나리오를 고치는 요청. 준 필드만 바꾼다. */
export class UpdateSopScenarioDto {
  @ApiPropertyOptional({ example: '배송 전 취소', minLength: 1 })
  @IsOptionalNonNull()
  @IsString()
  @IsNotEmpty()
  @PostgresVarchar(100)
  name?: string;

  // 형식과 상한: NERV `CLE-SOP-SCENARIO` 「시나리오 정의」.
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: '시나리오 정의 전체. 만들 때와 같은 형식이다',
  })
  @IsOptionalNonNull()
  @IsObject()
  definition?: Record<string, unknown>;

  @ApiProperty({
    description:
      '화면이 읽은 시나리오 revision. 지금 값과 다르면 409 `SOP_SCENARIO_REVISION_CONFLICT`',
    minimum: 1,
    example: 3,
  })
  @IsInt()
  @Min(1)
  @Max(2_147_483_647)
  expectedRevision: number;
}
