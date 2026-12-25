import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsObject, IsString } from 'class-validator';
import { PostgresVarchar } from '../../../../common/utils/postgres-text';

// 근거: NERV `CLE-SOP-SCENARIO` 「API」.
/** 시나리오를 만드는 요청 */
export class CreateSopScenarioDto {
  @ApiProperty({ example: '배송 전 취소', minLength: 1 })
  @IsString()
  @IsNotEmpty()
  @PostgresVarchar(100)
  name: string;

  // 형식과 상한: NERV `CLE-SOP-SCENARIO` 「시나리오 정의」. 서비스가 `sopScenarioDefinitionSchema` 로 검사한다.
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description:
      '시나리오 정의. 기준 시각(now) · 고객(customer) · 도구 값(tools) · 턴(turns)을 적는다. 턴은 20개, JSON 으로 65,536바이트까지다',
  })
  @IsObject()
  definition: Record<string, unknown>;
}
