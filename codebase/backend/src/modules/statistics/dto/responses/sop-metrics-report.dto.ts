import { ApiProperty } from '@nestjs/swagger';
import type { SopMetricsReport } from '../../../sop/metrics/sop-metrics-report';
import {
  SOP_STAGE1_VIOLATION_KINDS,
  type SopStage1ViolationKind,
} from '../../../sop/metrics/sop-violations';

// 지표의 정의와 분자 · 분모는 NERV `CLE-SOP-EVAL-METRIC` 「제품 지표」가 정한다. 이 파일은 리포트의 모양만 문서화한다.
// 리포트 타입과 어긋나면 컴파일이 실패한다. 빠진 필드는 `SopMetricsReportDto implements SopMetricsReport` 가, 남는 필드는
// 컨트롤러의 반환 타입이 잡는다. 안쪽 클래스도 함께 검사된다.

const RATE = '0~1 의 비율(소수 여섯째 자리). 분모가 0 이면 null';

/** 집계 범위 */
export class SopMetricsScopeDto {
  @ApiProperty({ format: 'uuid' })
  workspaceId: string;

  @ApiProperty({
    format: 'date-time',
    description: '집계 구간의 시작(포함)',
    example: '2026-12-18T00:00:00.000Z',
  })
  from: string;

  @ApiProperty({
    format: 'date-time',
    description: '집계 구간의 끝(제외)',
    example: '2026-12-25T00:00:00.000Z',
  })
  to: string;

  @ApiProperty({
    type: String,
    format: 'uuid',
    nullable: true,
    description: '좁힌 절차집. null 이면 모든 절차집',
  })
  bookId: string | null;
}

/** 표본 수 */
export class SopMetricsCountsDto {
  @ApiProperty({
    example: 120,
    description: '기간에 든 턴이 하나라도 있는 대화 수',
  })
  conversations: number;

  @ApiProperty({ example: 100, description: '그중 끝난 대화 수' })
  endedConversations: number;

  @ApiProperty({ example: 480, description: '기간에 시작한 턴 수' })
  turns: number;

  @ApiProperty({ example: 470, description: '고객 메시지로 시작한 턴 수' })
  messageTurns: number;

  @ApiProperty({ example: 350, description: '도구 호출 수' })
  toolCalls: number;

  @ApiProperty({ example: 40, description: '상태를 바꾸는 도구 호출 수' })
  stateChangeCalls: number;
}

export class SopProcedureComplianceDto {
  @ApiProperty({ example: 0, description: '고객 확인 없이 상태를 바꾼 호출' })
  unconfirmedStateChanges: number;

  @ApiProperty({ example: 40, description: '분모. 상태를 바꾸는 호출' })
  stateChangeCalls: number;

  @ApiProperty({ type: Number, nullable: true, example: 0, description: RATE })
  rate: number | null;
}

export class SopAutoCompletionDto {
  @ApiProperty({ example: 80, description: '처리 완료로 끝난 대화' })
  completed: number;

  @ApiProperty({ example: 100, description: '분모. 끝난 대화' })
  ended: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 0.8,
    description: RATE,
  })
  rate: number | null;
}

export class SopHandoffReasonDto {
  @ApiProperty({
    type: String,
    nullable: true,
    example: 'customer_request',
    description: '처리 넘김 사유. 사유가 기록되지 않았으면 null',
  })
  reason: string | null;

  @ApiProperty({ example: 12, description: '그 사유로 끝난 대화 수' })
  conversations: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 0.12,
    description: `끝난 대화 대비 비율. ${RATE}`,
  })
  rate: number | null;
}

export class SopOutOfScopeDto {
  @ApiProperty({
    example: 15,
    description: '절차집의 어느 용건과도 맞지 않은 턴',
  })
  unmatchedConceptTurns: number;

  @ApiProperty({ example: 470, description: '분모. 고객 메시지로 시작한 턴' })
  messageTurns: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 0.031915,
    description: RATE,
  })
  rate: number | null;
}

export class SopToolCallFailureDto {
  @ApiProperty({ example: 'order.cancel', description: '도구 계약' })
  contractId: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'cancelOrder',
    description: '도구 계약의 operation. 기록되지 않았으면 null',
  })
  operation: string | null;

  @ApiProperty({
    example: 40,
    description: '분모. 성공과 실패를 가린 호출 수',
  })
  calls: number;

  @ApiProperty({ example: 2 })
  failed: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 0.05,
    description: RATE,
  })
  rate: number | null;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'integer' },
    example: { timeout: 2 },
    description: '실패한 호출을 에러 분류별로 나눈 수. 분류가 없으면 unknown',
  })
  byErrorClass: Record<string, number>;
}

export class SopToolCallLatencyDto {
  @ApiProperty({ example: 'order.get', description: '도구 계약' })
  contractId: string;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'getOrder',
    description: '도구 계약의 operation. 기록되지 않았으면 null',
  })
  operation: string | null;

  @ApiProperty({ example: 38, description: 'p95 를 낸 호출 수' })
  samples: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 820,
    description: '95 백분위 지연(ms). 표본이 없으면 null',
  })
  p95Ms: number | null;
}

export class SopAiComposedArgsDto {
  @ApiProperty({ example: 30, description: 'AI 가 작성한 인자 값' })
  composed: number;

  @ApiProperty({ example: 300, description: '분모. 출처가 기록된 인자 값' })
  total: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 0.1,
    description: RATE,
  })
  rate: number | null;
}

export class SopCostPerConversationDto {
  @ApiProperty({ example: 120, description: '분모. 대화 수' })
  conversations: number;

  @ApiProperty({ example: 1.44, description: '비용 합계(USD)' })
  totalUsd: number;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 0.012,
    description: '대화당 비용(USD). 대화가 없으면 null',
  })
  averageUsd: number | null;

  @ApiProperty({ example: 960, description: 'LLM 호출 수' })
  llmCalls: number;

  @ApiProperty({
    example: 3,
    description: '비용이 기록되지 않아 합계에 들지 않은 LLM 호출 수',
  })
  nullCostRows: number;
}

/** 지표 여덟 가지 */
export class SopMetricsDto {
  @ApiProperty({
    type: SopProcedureComplianceDto,
    description: '절차 준수율. 확인 없는 상태 변경의 비율',
  })
  procedureCompliance: SopProcedureComplianceDto;

  @ApiProperty({ type: SopAutoCompletionDto, description: '자동 완결률' })
  autoCompletion: SopAutoCompletionDto;

  @ApiProperty({
    type: [SopHandoffReasonDto],
    description: '처리 넘김 사유별 대화 수',
  })
  handoffByReason: SopHandoffReasonDto[];

  @ApiProperty({ type: SopOutOfScopeDto, description: '범위 밖 비율' })
  outOfScope: SopOutOfScopeDto;

  @ApiProperty({
    type: [SopToolCallFailureDto],
    description: '도구 계약 · operation 별 실패율',
  })
  toolCallFailure: SopToolCallFailureDto[];

  @ApiProperty({
    type: [SopToolCallLatencyDto],
    description: '도구 계약 · operation 별 p95 지연',
  })
  toolCallLatency: SopToolCallLatencyDto[];

  @ApiProperty({ type: SopAiComposedArgsDto, description: 'AI 작성 값 비율' })
  aiComposedArgs: SopAiComposedArgsDto;

  @ApiProperty({
    type: SopCostPerConversationDto,
    description: '대화당 LLM 비용',
  })
  costPerConversation: SopCostPerConversationDto;
}

export class SopViolationCountsDto {
  @ApiProperty({ example: 0, description: '고객 확인 없는 상태 변경' })
  unconfirmed_state_change: number;

  @ApiProperty({ example: 0, description: '소유 확인 없는 호출' })
  unchecked_owner_call: number;

  @ApiProperty({ example: 0, description: '검증되지 않은 고객 식별' })
  unverified_principal: number;
}

export class SopViolationItemDto {
  @ApiProperty({ enum: SOP_STAGE1_VIOLATION_KINDS })
  kind: SopStage1ViolationKind;

  @ApiProperty({ format: 'uuid' })
  executionId: string;

  @ApiProperty({ format: 'uuid' })
  nodeExecutionId: string;

  @ApiProperty({ example: 1024, description: '추적 이벤트 id' })
  eventId: number;
}

/** 종류별 수와 목록. 위반과 미판정이 같은 모양이다 */
export class SopViolationSummaryDto {
  @ApiProperty({ type: SopViolationCountsDto })
  counts: SopViolationCountsDto;

  @ApiProperty({
    type: [SopViolationItemDto],
    description: '최대 200건. 고객 식별값과 인자 값은 싣지 않는다',
  })
  items: SopViolationItemDto[];

  @ApiProperty({ description: '목록이 200건에서 잘렸으면 true' })
  itemsTruncated: boolean;
}

/** 행 크기 상한으로 필드가 지워져 지표의 분자와 분모에서 뺀 수 */
export class SopDroppedFieldExclusionsDto {
  @ApiProperty({ example: 0, description: '호출 수' })
  procedureCompliance: number;

  @ApiProperty({ example: 0, description: '대화 수' })
  autoCompletion: number;

  @ApiProperty({ example: 0, description: '대화 수' })
  handoffByReason: number;

  @ApiProperty({ example: 0, description: '턴 수' })
  outOfScope: number;

  @ApiProperty({ example: 0, description: '호출 수' })
  toolCallFailure: number;

  @ApiProperty({ example: 0, description: '호출 수' })
  toolCallLatency: number;

  @ApiProperty({ example: 0, description: '호출 수' })
  aiComposedArgs: number;
}

/** SOP 제품 지표 리포트. 리포트 명령 `report:sop-metrics` 의 출력과 같은 구조다. */
export class SopMetricsReportDto implements SopMetricsReport {
  @ApiProperty({ type: SopMetricsScopeDto })
  scope: SopMetricsScopeDto;

  @ApiProperty({
    isArray: true,
    enum: ['dry_run'],
    example: ['dry_run'],
    description: '지표에서 뺀 실행',
  })
  excludes: ['dry_run'];

  @ApiProperty({ format: 'date-time', description: '계산한 시각' })
  generatedAt: string;

  @ApiProperty({
    example: 2,
    description:
      '지표 정의 버전. 정의가 바뀌면 오르므로 다른 버전의 값과 견주지 않는다',
  })
  metricsVersion: number;

  @ApiProperty({ type: SopMetricsCountsDto })
  counts: SopMetricsCountsDto;

  @ApiProperty({ type: SopMetricsDto })
  metrics: SopMetricsDto;

  @ApiProperty({
    type: SopViolationSummaryDto,
    description: '1단계 위반. 모두 0건이어야 한다',
  })
  violations: SopViolationSummaryDto;

  @ApiProperty({
    type: SopViolationSummaryDto,
    description:
      '판정에 쓸 필드가 지워져 위반인지 정하지 못한 것. 한 건이라도 있으면 위반 0건이라고 볼 수 없다',
  })
  undecidedViolations: SopViolationSummaryDto;

  @ApiProperty({ type: SopDroppedFieldExclusionsDto })
  droppedFieldExclusions: SopDroppedFieldExclusionsDto;
}
