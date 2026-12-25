import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  Equals,
  IsArray,
  IsInt,
  IsNotEmptyObject,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { IsOptionalNonNull } from '../../../../common/utils/optional-non-null';
import { SOP_SCENARIO_RUN_LIMITS } from '../sop-scenario.types';

const MAX_INTEGER = 2_147_483_647;

/** 저장된 초안을 돌린다. */
export class StartSopScenarioDraftTargetDto {
  @ApiProperty({ enum: ['draft'] })
  @Equals('draft')
  kind: 'draft';

  @ApiProperty({
    description:
      '화면이 읽은 초안 revision. 지금 값과 다르면 409 `PROCEDURE_BOOK_REVISION_CONFLICT`',
    minimum: 1,
    example: 7,
  })
  @IsInt()
  @Min(1)
  @Max(MAX_INTEGER)
  expectedRevision: number;
}

/** 승인 버전을 돌린다. */
export class StartSopScenarioVersionTargetDto {
  @ApiProperty({ enum: ['version'] })
  @Equals('version')
  kind: 'version';

  @ApiProperty({ description: '승인 버전 번호', minimum: 1, example: 4 })
  @IsInt()
  @Min(1)
  @Max(MAX_INTEGER)
  version: number;
}

const sameId = (id: unknown) =>
  typeof id === 'string' ? id.toLowerCase() : id;

// 근거: NERV `CLE-SOP-SCENARIO` 「API」 · 「상한」.
/** 시나리오를 돌리는 요청 */
@ApiExtraModels(
  StartSopScenarioDraftTargetDto,
  StartSopScenarioVersionTargetDto,
)
export class StartSopScenarioRunDto {
  @ApiProperty({
    description: '돌릴 대상. 저장된 초안이나 승인 버전 하나다',
    oneOf: [
      { $ref: getSchemaPath(StartSopScenarioDraftTargetDto) },
      { $ref: getSchemaPath(StartSopScenarioVersionTargetDto) },
    ],
    discriminator: {
      propertyName: 'kind',
      mapping: {
        draft: getSchemaPath(StartSopScenarioDraftTargetDto),
        version: getSchemaPath(StartSopScenarioVersionTargetDto),
      },
    },
  })
  // 모르는 `kind` 는 하위 클래스로 바뀌지 않는다. 그 값과 배열 · null 은 `ValidateNested` 가 거절한다.
  @IsNotEmptyObject({ nullable: true })
  @ValidateNested()
  @Type(() => Object, {
    discriminator: {
      property: 'kind',
      subTypes: [
        { name: 'draft', value: StartSopScenarioDraftTargetDto },
        { name: 'version', value: StartSopScenarioVersionTargetDto },
      ],
    },
    keepDiscriminatorProperty: true,
  })
  target: StartSopScenarioDraftTargetDto | StartSopScenarioVersionTargetDto;

  @ApiProperty({
    description:
      '돌릴 시나리오. 적은 순서대로 돌린다. 모두 합친 턴 수에도 상한이 있다',
    type: 'array',
    items: { type: 'string', format: 'uuid' },
    minItems: 1,
    maxItems: SOP_SCENARIO_RUN_LIMITS.scenarios,
    uniqueItems: true,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(SOP_SCENARIO_RUN_LIMITS.scenarios)
  @ArrayUnique(sameId)
  @IsUUID(undefined, { each: true })
  scenarioIds: string[];

  @ApiPropertyOptional({
    description: '쓸 채팅 모델 설정. 빼면 워크스페이스 기본 설정을 쓴다',
    format: 'uuid',
  })
  @IsOptionalNonNull()
  @IsUUID()
  modelConfigId?: string;
}
