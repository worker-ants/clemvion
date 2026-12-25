import { ApiExtraModels, ApiProperty } from '@nestjs/swagger';
import {
  SOP_SCENARIO_RESULT_STATUSES,
  SOP_SCENARIO_RUN_FAILURE_REASONS,
  SOP_SCENARIO_RUN_STATUSES,
  SOP_SCENARIO_STOP_REASONS,
  type SopScenarioResultStatus,
  type SopScenarioRunFailureReason,
  type SopScenarioRunStatus,
  type SopScenarioStopReason,
} from '../../sop-scenario.types';
import {
  SOP_SCENARIO_TARGET_SCHEMA,
  SopScenarioDraftTargetDto,
  SopScenarioResultSummaryDto,
  type SopScenarioTargetDto,
  SopScenarioVersionTargetDto,
} from './sop-scenario-response.dto';

// 근거: NERV `CLE-SOP-SCENARIO` 「API」. 값이 없는 필드는 빼지 않고 null 로 싣는다.

/** 시나리오 실행 안의 시나리오 하나의 진행 */
export class SopScenarioRunItemDto {
  @ApiProperty({ format: 'uuid' })
  resultId: string;

  @ApiProperty({ format: 'uuid' })
  scenarioId: string;

  @ApiProperty({ description: '지금 이름', example: '배송 전 취소' })
  scenarioName: string;

  @ApiProperty({ enum: SOP_SCENARIO_RESULT_STATUSES })
  status: SopScenarioResultStatus;

  @ApiProperty({
    enum: SOP_SCENARIO_STOP_REASONS,
    nullable: true,
    description: '도중에 멈춘 이유',
  })
  stopReason: SopScenarioStopReason | null;

  @ApiProperty({ description: '전체 턴 수', minimum: 1, example: 4 })
  turnCount: number;

  @ApiProperty({
    description: '끝난 턴 수. 도중에 멈춘 턴도 센다',
    minimum: 0,
    example: 2,
  })
  finishedTurns: number;
}

/** 시나리오 실행 */
@ApiExtraModels(SopScenarioDraftTargetDto, SopScenarioVersionTargetDto)
export class SopScenarioRunDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({
    enum: SOP_SCENARIO_RUN_STATUSES,
    description:
      'completed 는 시나리오를 모두 돌렸다는 뜻이다. 통과했는지는 시나리오마다 본다',
  })
  status: SopScenarioRunStatus;

  @ApiProperty({
    enum: SOP_SCENARIO_RUN_FAILURE_REASONS,
    nullable: true,
    description: 'failed 로 끝난 이유',
  })
  failureReason: SopScenarioRunFailureReason | null;

  @ApiProperty(SOP_SCENARIO_TARGET_SCHEMA)
  target: SopScenarioTargetDto;

  @ApiProperty({ format: 'uuid', description: '쓴 채팅 모델 설정' })
  modelConfigId: string;

  @ApiProperty({ example: 'gpt-5-mini' })
  model: string;

  @ApiProperty({
    description: '지금까지 쓴 입력 토큰. 임베딩 호출은 세지 않는다',
    minimum: 0,
    example: 18240,
  })
  inputTokens: number;

  @ApiProperty({
    description: '지금까지 쓴 출력 토큰',
    minimum: 0,
    example: 960,
  })
  outputTokens: number;

  @ApiProperty({
    description: '취소를 요청했는가. 워커가 읽으면 cancelled 로 끝난다',
  })
  cancelRequested: boolean;

  @ApiProperty({ format: 'date-time', description: '실행을 요청한 시각' })
  createdAt: string;

  @ApiProperty({ format: 'date-time', type: String, nullable: true })
  startedAt: string | null;

  @ApiProperty({ format: 'date-time', type: String, nullable: true })
  finishedAt: string | null;

  @ApiProperty({
    type: () => [SopScenarioRunItemDto],
    description: '돌리는 순서대로 싣는다',
  })
  results: SopScenarioRunItemDto[];
}

/** 시나리오 하나를 돌린 결과 한 건 */
export class SopScenarioResultDto extends SopScenarioResultSummaryDto {
  @ApiProperty({ format: 'uuid' })
  scenarioId: string;

  @ApiProperty({ description: '지금 이름', example: '배송 전 취소' })
  scenarioName: string;

  // 형식: NERV `CLE-SOP-SCENARIO` 「시나리오 정의」.
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: '실행을 요청할 때의 시나리오 정의',
  })
  definition: Record<string, unknown>;

  // 형식: NERV `CLE-SOP-SCENARIO` 「`sop_scenario_result`」.
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
    description:
      '끝난 턴의 입력, 회신, 실제 결과, 기대와 다른 항목, 도구 호출, 멈춘 이유. 자격 증명은 가리고 긴 글은 줄인다',
  })
  turns: Record<string, unknown>[];
}
