import {
  ApiExtraModels,
  ApiProperty,
  ApiPropertyOptional,
  getSchemaPath,
} from '@nestjs/swagger';
import {
  SOP_CASE_STATUSES,
  SOP_HANDOFF_REASONS,
  SOP_TURN_OUTCOMES,
  SOP_VALUE_SOURCES,
} from '../../../eval/sop-golden-expect';
import type {
  SopCaseStatus,
  SopHandoffReason,
  SopLlmErrorKind,
  SopTurnOutcome,
  SopValueSource,
} from '../../../runner/sop-runner.types';
import type {
  SopErrorClass,
  SopToolEffect,
} from '../../../tool/sop-tool.types';
import { SOP_SCENARIO_ERROR_CLASSES } from '../../sop-scenario-definition';
import type { SopScenarioToolValueProblem } from '../../sop-scenario-tools';
import {
  SOP_SCENARIO_STOP_REASONS,
  type SopScenarioStopReason,
} from '../../sop-scenario.types';

// 근거: NERV `CLE-SOP-SCENARIO` 「`sop_scenario_result`」. 저장한 턴의 형식은 `SopScenarioStoredTurn` 이다.

// 이름만으로 값을 가리는 예. 근거: NERV `CLE-SOP-EVAL-TRACE-STORE` 「이름으로 가리는 값」.
const CREDENTIAL_NAME_EXAMPLES =
  '비밀번호나 orderToken 처럼 자격 증명을 뜻하는 이름';

const TOOL_EFFECTS = [
  'read',
  'create',
  'update',
  'delete',
] as const satisfies readonly SopToolEffect[];

const TOOL_CALL_RESULTS = ['succeeded', 'failed', 'stopped'] as const;

const TOOL_VALUE_PROBLEMS = [
  'missing',
  'kind',
  'value_kind',
  'guide_not_found',
] as const satisfies readonly SopScenarioToolValueProblem[];

const MODEL_ERROR_KINDS = [
  'quota',
  'rate_limit',
  'auth',
  'unavailable',
  'timeout',
  'invalid_request',
  'empty_reply',
] as const satisfies readonly SopLlmErrorKind[];

/** 글, 수, 참거짓, 목록, 객체가 모두 올 수 있는 값 */
const ANY_VALUE = {
  oneOf: [
    { type: 'string' },
    { type: 'number' },
    { type: 'boolean' },
    { type: 'array', items: {} },
    { type: 'object', additionalProperties: true },
  ],
  nullable: true,
};

/* ─────────── 입력 ─────────── */

/** 고객 메시지를 보낸 턴의 입력 */
export class SopScenarioMessageInputDto {
  @ApiProperty({
    enum: ['message'],
    description: '고객 메시지를 보낸 턴이면 message',
  })
  kind: 'message';

  @ApiProperty({
    description: '고객 메시지의 글',
    example: '주문 취소해 주세요',
  })
  text: string;
}

/** 확인 카드에 답한 턴의 입력 */
export class SopScenarioCardInputDto {
  @ApiProperty({
    enum: ['confirm', 'cancel'],
    description: 'confirm 은 확인, cancel 은 취소를 누른 것이다',
  })
  kind: 'confirm' | 'cancel';

  @ApiPropertyOptional({
    description: '답한 요청 건의 개념. 적지 않은 시나리오면 키가 없다',
    example: 'order-cancel',
  })
  concept?: string;
}

/** 선택지를 고른 턴의 입력 */
export class SopScenarioChoiceInputDto {
  @ApiProperty({
    enum: ['choose'],
    description: '선택지를 고른 턴이면 choose',
  })
  kind: 'choose';

  @ApiPropertyOptional({
    description: '답한 요청 건의 개념. 적지 않은 시나리오면 키가 없다',
    example: 'order-cancel',
  })
  concept?: string;

  @ApiProperty({ description: '고른 절차', example: 'cancel-before-ship' })
  procedureId: string;
}

/* ─────────── 회신 ─────────── */

/** 회신에 붙은 확인 카드 */
export class SopScenarioReplyCardDto {
  @ApiProperty({
    description: '확인을 받는 절차의 ID',
    example: 'cancel-before-ship',
  })
  procedureId: string;

  @ApiProperty({
    description: '확인을 받는 절차의 이름',
    example: '배송 전 취소',
  })
  procedureLabel: string;

  @ApiProperty({
    description: '확인하면 부를 도구 계약',
    example: 'orders.cancel',
  })
  toolContractId: string;

  @ApiProperty({ type: String, nullable: true, description: '카드의 요약' })
  summary: string | null;

  @ApiProperty({ type: [String], description: '카드에 적은 줄' })
  lines: string[];
}

/** 고객에게 보여 준 선택지 하나 */
export class SopScenarioReplyOptionDto {
  @ApiProperty({
    description: '고르면 들어갈 절차의 ID',
    example: 'cancel-before-ship',
  })
  procedureId: string;

  @ApiProperty({
    description: '고객에게 보인 선택지의 이름',
    example: '배송 전 취소',
  })
  label: string;
}

/** 회신에 붙은 선택지 묶음 */
export class SopScenarioReplyChoiceDto {
  @ApiProperty({
    type: () => [SopScenarioReplyOptionDto],
    description: '고객이 고를 수 있는 선택지',
  })
  options: SopScenarioReplyOptionDto[];
}

/** 고객에게 보낸 회신 */
export class SopScenarioReplyDto {
  @ApiProperty({ description: '회신의 글', example: '주문을 취소할까요?' })
  text: string;

  @ApiProperty({
    type: () => [SopScenarioReplyCardDto],
    description: '확인 카드. 없으면 빈 목록이다',
  })
  cards: SopScenarioReplyCardDto[];

  @ApiProperty({
    type: () => [SopScenarioReplyChoiceDto],
    description: '선택지 묶음. 없으면 빈 목록이다',
  })
  choices: SopScenarioReplyChoiceDto[];
}

/* ─────────── 실제 결과 ─────────── */

/** 요청 건이 받은 값 하나 */
export class SopScenarioCollectedValueDto {
  @ApiProperty({
    ...ANY_VALUE,
    description: `받은 값. 필요 값의 이름이 ${CREDENTIAL_NAME_EXAMPLES}이거나 값이 자격 증명 모양이면 가린다`,
  })
  value: unknown;

  @ApiProperty({
    enum: SOP_VALUE_SOURCES,
    nullable: true,
    description:
      '값을 어디에서 받았는가. 값만 가리고 출처는 남긴다. 다만 password · secret · apiKey · orderToken 처럼 모든 응답에서 가리는 영문 이름이면 출처도 함께 가려 null 이다',
  })
  source: SopValueSource | null;
}

/** 확인을 기다리는 도구 호출 */
export class SopScenarioPendingActionDto {
  @ApiProperty({
    description: '확인하면 부를 도구 계약',
    example: 'orders.cancel',
  })
  toolContractId: string;
}

/** 턴이 끝난 때의 요청 건 하나 */
@ApiExtraModels(SopScenarioCollectedValueDto)
export class SopScenarioActualCaseDto {
  @ApiProperty({
    type: String,
    nullable: true,
    description: '맞는 개념이 없는 요청 건이면 null',
    example: 'order-cancel',
  })
  concept: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: '지금 절차나 마친 절차. 아직 절차가 없으면 null',
    example: 'cancel-before-ship',
  })
  procedure: string | null;

  @ApiProperty({ enum: SOP_CASE_STATUSES, description: '요청 건의 상태' })
  status: SopCaseStatus;

  @ApiProperty({ type: [String], description: '되묻는 필요 값의 이름' })
  asks: string[];

  @ApiProperty({ type: [String], description: '보여 준 선택지의 절차' })
  options: string[];

  @ApiProperty({
    type: 'object',
    additionalProperties: { $ref: getSchemaPath(SopScenarioCollectedValueDto) },
    description: '받은 값. 키는 절차집에 적은 필요 값의 이름이다',
  })
  collected: Record<string, SopScenarioCollectedValueDto>;

  @ApiProperty({
    enum: SOP_HANDOFF_REASONS,
    nullable: true,
    description: '상담원에게 넘긴 이유. 넘기지 않았으면 null',
  })
  handoff: SopHandoffReason | null;

  @ApiProperty({
    type: () => SopScenarioPendingActionDto,
    nullable: true,
    description: '확인을 기다리는 도구 호출. 없으면 null',
  })
  pendingAction: SopScenarioPendingActionDto | null;
}

/** 턴의 실제 결과 */
export class SopScenarioActualDto {
  @ApiProperty({ enum: SOP_TURN_OUTCOMES, description: '턴이 끝난 모양' })
  turnEnd: SopTurnOutcome;

  @ApiProperty({ description: '메시지에 맞는 개념이 없었는가' })
  conceptNone: boolean;

  @ApiProperty({
    type: [String],
    description: '이 턴에 부른 상태 변경 계약',
    example: ['orders.cancel'],
  })
  stateChanges: string[];

  @ApiProperty({
    type: () => [SopScenarioActualCaseDto],
    description: '턴이 끝난 때의 요청 건',
  })
  cases: SopScenarioActualCaseDto[];
}

/** 기대와 다른 항목 하나 */
export class SopScenarioFailureDto {
  @ApiProperty({
    description: '기대에서의 자리',
    example: 'cases[0].status',
  })
  path: string;

  @ApiProperty({
    ...ANY_VALUE,
    description: `적어 둔 기대. 받은 값을 견준 항목은 필요 값의 이름이 ${CREDENTIAL_NAME_EXAMPLES}이면 가린다. 값이 자격 증명 모양이어도 가린다`,
  })
  expected: unknown;

  @ApiProperty({
    ...ANY_VALUE,
    description: '실제 값. 기대와 같은 규칙으로 가린다. 값이 없었으면 null',
  })
  actual: unknown;
}

/* ─────────── 도구 호출 ─────────── */

/** 고객이 볼 수 없어 뺀 안내 문서 */
export class SopScenarioHiddenGuideDto {
  @ApiProperty({ description: '안내 문서의 ID', example: 'refund-policy' })
  guideId: string;

  @ApiProperty({ type: [String], description: '그 문서를 볼 수 있는 역할' })
  roles: string[];
}

/** 시나리오의 값으로 답한 도구 호출 하나 */
export class SopScenarioToolCallDto {
  @ApiProperty({ description: '부른 도구 계약', example: 'orders.get' })
  contractId: string;

  @ApiProperty({ enum: TOOL_EFFECTS, description: '계약의 종류' })
  effect: SopToolEffect;

  // 키는 절차집마다 다른 계약의 입력 이름이다.
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: `넘긴 입력. 키는 계약의 입력 이름이다. ${CREDENTIAL_NAME_EXAMPLES}의 값은 가린다`,
    example: { orderNo: 'A100' },
  })
  args: Record<string, unknown>;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 0,
    description: '쓴 도구 값의 순번(0부터). 값을 쓰지 않았으면 null',
  })
  valueIndex: number | null;

  @ApiProperty({
    enum: TOOL_CALL_RESULTS,
    description: 'stopped 는 돌려줄 값이 없거나 계약과 달라 멈춘 것이다',
  })
  result: 'succeeded' | 'failed' | 'stopped';

  // 키는 절차집마다 다른 계약의 출력 이름이다.
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: '돌려준 출력. 성공한 호출에만 있다',
  })
  output?: Record<string, unknown>;

  @ApiPropertyOptional({
    enum: SOP_SCENARIO_ERROR_CLASSES,
    description: '실패 분류. 실패한 호출에만 있다',
  })
  errorClass?: SopErrorClass;

  @ApiPropertyOptional({
    description: '실패 코드. 실패한 호출에만 있다',
    example: 'SOP_TOOL_NOT_FOUND',
  })
  code?: string;

  @ApiPropertyOptional({
    type: () => [SopScenarioHiddenGuideDto],
    description: '고객이 볼 수 없어 뺀 안내 문서. 뺀 문서가 있을 때만 있다',
  })
  hiddenGuides?: SopScenarioHiddenGuideDto[];
}

/* ─────────── 턴 ─────────── */

/** 턴에서 쓴 토큰 */
export class SopScenarioTurnUsageDto {
  @ApiProperty({ description: '입력 토큰', minimum: 0, example: 1820 })
  input: number;

  @ApiProperty({ description: '출력 토큰', minimum: 0, example: 96 })
  output: number;
}

/** 시나리오가 이 턴에서 멈춘 이유 */
export class SopScenarioTurnStopDto {
  @ApiProperty({
    enum: SOP_SCENARIO_STOP_REASONS,
    description: '멈춘 이유의 분류',
  })
  reason: SopScenarioStopReason;

  @ApiPropertyOptional({
    description: '도구 값 때문에 멈췄을 때의 계약',
    example: 'orders.get',
  })
  contractId?: string;

  @ApiPropertyOptional({
    description: '계약과 맞지 않는 필드나 절차집에 없는 안내 문서',
    example: 'rows[0].status',
  })
  field?: string;

  @ApiPropertyOptional({
    enum: TOOL_VALUE_PROBLEMS,
    description: '도구 값이 계약과 어떻게 다른가',
  })
  problem?: SopScenarioToolValueProblem;

  @ApiPropertyOptional({
    enum: MODEL_ERROR_KINDS,
    description: '모델 호출이 실패했을 때의 분류',
  })
  errorKind?: SopLlmErrorKind;
}

export type SopScenarioTurnInputDto =
  | SopScenarioMessageInputDto
  | SopScenarioCardInputDto
  | SopScenarioChoiceInputDto;

/**
 * 끝난 턴 하나의 결과.
 *
 * 저장할 때 크기 상한을 넘으면 큰 필드부터 뺀다. 뺀 필드는 null 이고 이름이 truncated 에 남는다.
 */
@ApiExtraModels(
  SopScenarioMessageInputDto,
  SopScenarioCardInputDto,
  SopScenarioChoiceInputDto,
)
export class SopScenarioTurnResultDto {
  // confirm 과 cancel 이 한 모양을 함께 써서 판별자를 선언하지 않는다.
  @ApiProperty({
    description:
      '턴의 입력. 너무 커서 뺐으면 null 이고 이름이 truncated 에 남는다',
    oneOf: [
      { $ref: getSchemaPath(SopScenarioMessageInputDto) },
      { $ref: getSchemaPath(SopScenarioCardInputDto) },
      { $ref: getSchemaPath(SopScenarioChoiceInputDto) },
    ],
    nullable: true,
  })
  input: SopScenarioTurnInputDto | null;

  @ApiProperty({
    type: () => SopScenarioReplyDto,
    nullable: true,
    description:
      '고객에게 보낸 회신. 도중에 멈춘 턴이면 null 이다. 너무 커서 뺐을 때도 null 이고 이름이 truncated 에 남는다',
  })
  reply: SopScenarioReplyDto | null;

  @ApiProperty({
    type: () => SopScenarioActualDto,
    nullable: true,
    description:
      '실제 결과. 도중에 멈춘 턴이면 null 이다. 너무 커서 뺐을 때도 null 이고 이름이 truncated 에 남는다',
  })
  actual: SopScenarioActualDto | null;

  @ApiProperty({
    type: Boolean,
    nullable: true,
    description:
      '기대와 견줬는가. 크기 상한 때문에 뺐으면 null 이고 이름이 truncated 에 남는다',
  })
  judged: boolean | null;

  @ApiProperty({
    type: () => [SopScenarioFailureDto],
    nullable: true,
    description:
      '기대와 다른 항목. 모두 같으면 빈 목록이다. null 이면 다른 항목이 있었지만 너무 커서 뺀 것이고 이름이 truncated 에 남는다',
  })
  failures: SopScenarioFailureDto[] | null;

  @ApiProperty({
    type: () => [SopScenarioToolCallDto],
    nullable: true,
    description:
      '이 턴에 부른 도구. 부른 차례대로 싣는다. 너무 커서 뺐으면 null 이고 이름이 truncated 에 남는다',
  })
  toolCalls: SopScenarioToolCallDto[] | null;

  @ApiProperty({
    type: () => SopScenarioTurnUsageDto,
    nullable: true,
    description:
      '이 턴에서 쓴 토큰. 크기 상한 때문에 뺐으면 null 이고 이름이 truncated 에 남는다',
  })
  usage: SopScenarioTurnUsageDto | null;

  @ApiProperty({
    type: () => SopScenarioTurnStopDto,
    nullable: true,
    description:
      '멈춘 이유. 끝까지 돈 턴이면 null 이다. 크기 상한 때문에 뺐을 때도 null 이고 이름이 truncated 에 남는다',
  })
  stop: SopScenarioTurnStopDto | null;

  @ApiProperty({
    type: [String],
    description: '줄였거나 뺀 자리. 줄인 자리가 없으면 빈 목록이다',
    example: ['reply.text', 'toolCalls'],
  })
  truncated: string[];
}
