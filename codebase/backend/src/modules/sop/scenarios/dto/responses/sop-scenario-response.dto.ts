import { ApiExtraModels, ApiProperty, getSchemaPath } from '@nestjs/swagger';
import { ProcedureBookUserRefDto } from '../../../procedure-books/dto/responses/procedure-book-response.dto';
import {
  SOP_SCENARIO_RESULT_STATUSES,
  SOP_SCENARIO_STOP_REASONS,
  type SopScenarioResultStatus,
  type SopScenarioStopReason,
} from '../../sop-scenario.types';

// 근거: NERV `CLE-SOP-SCENARIO` 「API」. 값이 없는 필드는 빼지 않고 null 로 싣는다.

/** 초안을 돌린 시나리오 실행의 대상 */
export class SopScenarioDraftTargetDto {
  @ApiProperty({ enum: ['draft'] })
  kind: 'draft';

  @ApiProperty({ description: '돌린 초안의 revision', minimum: 1, example: 7 })
  draftRevision: number;
}

/** 승인 버전을 돌린 시나리오 실행의 대상 */
export class SopScenarioVersionTargetDto {
  @ApiProperty({ enum: ['version'] })
  kind: 'version';

  @ApiProperty({ description: '돌린 승인 버전', minimum: 1, example: 4 })
  version: number;
}

export type SopScenarioTargetDto =
  SopScenarioDraftTargetDto | SopScenarioVersionTargetDto;

/** 응답 필드 `target` 의 스키마. 쓰는 DTO 에 `@ApiExtraModels` 로 두 모양을 함께 등록한다. */
export const SOP_SCENARIO_TARGET_SCHEMA = {
  description: '돌린 대상. 초안이거나 승인 버전이다',
  oneOf: [
    { $ref: getSchemaPath(SopScenarioDraftTargetDto) },
    { $ref: getSchemaPath(SopScenarioVersionTargetDto) },
  ],
};

/** 시나리오를 돌린 결과 한 건의 요약 */
@ApiExtraModels(SopScenarioDraftTargetDto, SopScenarioVersionTargetDto)
export class SopScenarioResultSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  runId: string;

  @ApiProperty({
    enum: SOP_SCENARIO_RESULT_STATUSES,
    description:
      'passed · failed 는 기대와 견준 결과다. unjudged 는 기대가 없는 것이고 skipped 는 시나리오 실행이 먼저 끝나 마치지 못한 것이다',
  })
  status: SopScenarioResultStatus;

  @ApiProperty({
    enum: SOP_SCENARIO_STOP_REASONS,
    nullable: true,
    description: '도중에 멈춘 이유',
  })
  stopReason: SopScenarioStopReason | null;

  @ApiProperty(SOP_SCENARIO_TARGET_SCHEMA)
  target: SopScenarioTargetDto;

  @ApiProperty({
    description:
      '돌린 시나리오의 revision. 지금 값과 다르면 그 뒤에 고친 것이다',
    minimum: 1,
    example: 3,
  })
  scenarioRevision: number;

  @ApiProperty({ description: '쓴 채팅 모델', example: 'gpt-5-mini' })
  model: string;

  @ApiProperty({ format: 'date-time', description: '실행을 요청한 시각' })
  requestedAt: string;
}

/** 목록의 시나리오 하나. 정의는 싣지 않는다. */
export class SopScenarioListItemDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: '배송 전 취소' })
  name: string;

  @ApiProperty({ minimum: 1, example: 3 })
  revision: number;

  @ApiProperty({ minimum: 1, example: 4 })
  turnCount: number;

  @ApiProperty({ type: () => ProcedureBookUserRefDto })
  updatedBy: ProcedureBookUserRefDto;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;

  @ApiProperty({
    format: 'uuid',
    type: String,
    nullable: true,
    description: '이 시나리오가 든 끝나지 않은 시나리오 실행',
  })
  activeRunId: string | null;

  @ApiProperty({
    type: () => SopScenarioResultSummaryDto,
    nullable: true,
    description: '초안으로 돌린 마지막 결과. skipped 는 넣지 않는다',
  })
  lastDraftResult: SopScenarioResultSummaryDto | null;

  @ApiProperty({
    type: () => SopScenarioResultSummaryDto,
    nullable: true,
    description: '승인 버전으로 돌린 마지막 결과. skipped 는 넣지 않는다',
  })
  lastVersionResult: SopScenarioResultSummaryDto | null;
}

/** 절차집의 시나리오 전체. 고정 목록이라 `items` 하나에 싣는다. */
export class SopScenarioListDto {
  @ApiProperty({ type: () => [SopScenarioListItemDto] })
  items: SopScenarioListItemDto[];
}

/** 시나리오 하나와 최근 결과 */
export class SopScenarioDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: '배송 전 취소' })
  name: string;

  @ApiProperty({ minimum: 1, example: 3 })
  revision: number;

  // 형식: NERV `CLE-SOP-SCENARIO` 「시나리오 정의」.
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: '시나리오 정의. 적은 그대로 돌려준다',
  })
  definition: Record<string, unknown>;

  @ApiProperty({ type: () => ProcedureBookUserRefDto })
  createdBy: ProcedureBookUserRefDto;

  @ApiProperty({ type: () => ProcedureBookUserRefDto })
  updatedBy: ProcedureBookUserRefDto;

  @ApiProperty({ format: 'date-time' })
  createdAt: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt: string;

  @ApiProperty({
    type: () => [SopScenarioResultSummaryDto],
    description: '최근 결과. 새것부터 싣고 아직 끝나지 않은 것은 뺀다',
  })
  results: SopScenarioResultSummaryDto[];
}
