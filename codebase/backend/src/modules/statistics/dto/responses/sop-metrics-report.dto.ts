import { ApiProperty } from '@nestjs/swagger';
import type { SopMetricsReport } from '../../../sop/metrics/sop-metrics-report';
import {
  SOP_STAGE1_VIOLATION_KINDS,
  type SopStage1ViolationKind,
} from '../../../sop/metrics/sop-violations';

// 지표의 정의와 분자 · 분모는 NERV `CLE-SOP-EVAL-METRIC` 「제품 지표」가 정한다. 이 파일은 리포트의 모양만 문서화한다.
// 리포트 타입과 어긋나면 컴파일이 실패한다. 빠진 필드는 `SopMetricsReportDto implements SopMetricsReport` 가, 남는 필드는
// 컨트롤러의 반환 타입이 잡는다. 안쪽 클래스도 함께 검사된다.

/** 집계 범위 */
export class SopMetricsScopeDto {
  /** 집계한 워크스페이스 UUID */
  @ApiProperty({ format: 'uuid' })
  workspaceId: string;

  /** 집계 구간의 시작(포함) */
  @ApiProperty({ format: 'date-time', example: '2026-12-18T00:00:00.000Z' })
  from: string;

  /** 집계 구간의 끝(제외) */
  @ApiProperty({ format: 'date-time', example: '2026-12-25T00:00:00.000Z' })
  to: string;

  /** 집계를 좁힌 절차집 UUID(요청의 procedureBookId). null 이면 모든 절차집 */
  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  bookId: string | null;
}

/** 표본 수 */
export class SopMetricsCountsDto {
  /** 기간에 든 턴이 하나라도 있는 대화 수 */
  @ApiProperty({ example: 120 })
  conversations: number;

  /** 그중 끝난 대화 수 */
  @ApiProperty({ example: 100 })
  endedConversations: number;

  /** 기간에 시작한 턴 수 */
  @ApiProperty({ example: 480 })
  turns: number;

  /** 고객 메시지로 시작한 턴 수 */
  @ApiProperty({ example: 470 })
  messageTurns: number;

  /** 도구 호출 수 */
  @ApiProperty({ example: 350 })
  toolCalls: number;

  /** 상태를 바꾸는 도구 호출 수 */
  @ApiProperty({ example: 40 })
  stateChangeCalls: number;
}

export class SopProcedureComplianceDto {
  /** 고객 확인 없이 상태를 바꾼 호출 */
  @ApiProperty({ example: 0 })
  unconfirmedStateChanges: number;

  /** 분모. 상태를 바꾸는 호출 */
  @ApiProperty({ example: 40 })
  stateChangeCalls: number;

  /** 0~1 의 비율(소수 여섯째 자리). 분모가 0 이면 null */
  @ApiProperty({ type: Number, nullable: true, example: 0 })
  rate: number | null;
}

export class SopAutoCompletionDto {
  /** 처리 완료로 끝난 대화 */
  @ApiProperty({ example: 80 })
  completed: number;

  /** 분모. 끝난 대화 */
  @ApiProperty({ example: 100 })
  ended: number;

  /** 0~1 의 비율(소수 여섯째 자리). 분모가 0 이면 null */
  @ApiProperty({ type: Number, nullable: true, example: 0.8 })
  rate: number | null;
}

export class SopHandoffReasonDto {
  /** 처리 넘김 사유. 사유가 기록되지 않았으면 null */
  @ApiProperty({ type: String, nullable: true, example: 'customer_request' })
  reason: string | null;

  /** 그 사유로 끝난 대화 수 */
  @ApiProperty({ example: 12 })
  conversations: number;

  /** 끝난 대화 대비 비율. 0~1 의 비율(소수 여섯째 자리). 분모가 0 이면 null */
  @ApiProperty({ type: Number, nullable: true, example: 0.12 })
  rate: number | null;
}

export class SopOutOfScopeDto {
  /** 절차집의 어느 용건과도 맞지 않은 턴 */
  @ApiProperty({ example: 15 })
  unmatchedConceptTurns: number;

  /** 분모. 고객 메시지로 시작한 턴 */
  @ApiProperty({ example: 470 })
  messageTurns: number;

  /** 0~1 의 비율(소수 여섯째 자리). 분모가 0 이면 null */
  @ApiProperty({ type: Number, nullable: true, example: 0.031915 })
  rate: number | null;
}

export class SopToolCallFailureDto {
  /** 도구 계약 */
  @ApiProperty({ example: 'order.cancel' })
  contractId: string;

  /** 도구 계약의 operation. 기록되지 않았으면 null */
  @ApiProperty({ type: String, nullable: true, example: 'cancelOrder' })
  operation: string | null;

  /** 분모. 성공과 실패를 가린 호출 수 */
  @ApiProperty({ example: 40 })
  calls: number;

  /** 분자. 실패한 호출 수 */
  @ApiProperty({ example: 2 })
  failed: number;

  /** 0~1 의 비율(소수 여섯째 자리). 분모가 0 이면 null */
  @ApiProperty({ type: Number, nullable: true, example: 0.05 })
  rate: number | null;

  /** 실패한 호출을 에러 분류별로 나눈 수. 분류가 없으면 unknown */
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'integer' },
    example: { timeout: 2 },
  })
  byErrorClass: Record<string, number>;
}

export class SopToolCallLatencyDto {
  /** 도구 계약 */
  @ApiProperty({ example: 'order.get' })
  contractId: string;

  /** 도구 계약의 operation. 기록되지 않았으면 null */
  @ApiProperty({ type: String, nullable: true, example: 'getOrder' })
  operation: string | null;

  /** p95 를 낸 호출 수 */
  @ApiProperty({ example: 38 })
  samples: number;

  /** 95 백분위 지연(ms). 표본이 없으면 null */
  @ApiProperty({ type: Number, nullable: true, example: 820 })
  p95Ms: number | null;
}

export class SopAiComposedArgsDto {
  /** AI 가 작성한 인자 값 */
  @ApiProperty({ example: 30 })
  composed: number;

  /** 분모. 출처가 기록된 인자 값 */
  @ApiProperty({ example: 300 })
  total: number;

  /** 0~1 의 비율(소수 여섯째 자리). 분모가 0 이면 null */
  @ApiProperty({ type: Number, nullable: true, example: 0.1 })
  rate: number | null;
}

export class SopCostPerConversationDto {
  /** 분모. 대화 수 */
  @ApiProperty({ example: 120 })
  conversations: number;

  /** 비용 합계(USD) */
  @ApiProperty({ example: 1.44 })
  totalUsd: number;

  /** 대화당 비용(USD). 대화가 없으면 null */
  @ApiProperty({ type: Number, nullable: true, example: 0.012 })
  averageUsd: number | null;

  /** LLM 호출 수 */
  @ApiProperty({ example: 960 })
  llmCalls: number;

  /** 비용이 기록되지 않아 합계에 들지 않은 LLM 호출 수 */
  @ApiProperty({ example: 3 })
  nullCostRows: number;
}

/** 지표 여덟 가지 */
export class SopMetricsDto {
  /** 절차 준수율. 확인 없는 상태 변경의 비율 */
  @ApiProperty({ type: SopProcedureComplianceDto })
  procedureCompliance: SopProcedureComplianceDto;

  /** 자동 완결률 */
  @ApiProperty({ type: SopAutoCompletionDto })
  autoCompletion: SopAutoCompletionDto;

  /** 처리 넘김 사유별 대화 수 */
  @ApiProperty({ type: [SopHandoffReasonDto] })
  handoffByReason: SopHandoffReasonDto[];

  /** 범위 밖 비율 */
  @ApiProperty({ type: SopOutOfScopeDto })
  outOfScope: SopOutOfScopeDto;

  /** 도구 계약 · operation 별 실패율 */
  @ApiProperty({ type: [SopToolCallFailureDto] })
  toolCallFailure: SopToolCallFailureDto[];

  /** 도구 계약 · operation 별 p95 지연 */
  @ApiProperty({ type: [SopToolCallLatencyDto] })
  toolCallLatency: SopToolCallLatencyDto[];

  /** AI 작성 값 비율 */
  @ApiProperty({ type: SopAiComposedArgsDto })
  aiComposedArgs: SopAiComposedArgsDto;

  /** 대화당 LLM 비용 */
  @ApiProperty({ type: SopCostPerConversationDto })
  costPerConversation: SopCostPerConversationDto;
}

export class SopViolationCountsDto {
  /** 고객 확인 없는 상태 변경 */
  @ApiProperty({ example: 0 })
  unconfirmed_state_change: number;

  /** 소유 확인 없는 호출 */
  @ApiProperty({ example: 0 })
  unchecked_owner_call: number;

  /** 검증되지 않은 고객 식별 */
  @ApiProperty({ example: 0 })
  unverified_principal: number;
}

export class SopViolationItemDto {
  /** 위반 종류 */
  @ApiProperty({ enum: SOP_STAGE1_VIOLATION_KINDS })
  kind: SopStage1ViolationKind;

  /** 위반이 난 실행 UUID */
  @ApiProperty({ format: 'uuid' })
  executionId: string;

  /** 위반이 난 노드 실행 UUID */
  @ApiProperty({ format: 'uuid' })
  nodeExecutionId: string;

  /** 추적 이벤트 id */
  @ApiProperty({ example: 1024 })
  eventId: number;
}

/** 종류별 수와 목록. 위반과 미판정이 같은 모양이다 */
export class SopViolationSummaryDto {
  /** 종류별 건수. 목록이 잘려도 전체를 센다 */
  @ApiProperty({ type: SopViolationCountsDto })
  counts: SopViolationCountsDto;

  /** 최대 200건. 고객 식별값과 인자 값은 싣지 않는다 */
  @ApiProperty({ type: [SopViolationItemDto] })
  items: SopViolationItemDto[];

  /** 목록이 200건에서 잘렸으면 true */
  @ApiProperty()
  itemsTruncated: boolean;
}

/** 행 크기 상한으로 필드가 지워져 지표의 분자와 분모에서 뺀 수 */
export class SopDroppedFieldExclusionsDto {
  /** 호출 수 */
  @ApiProperty({ example: 0 })
  procedureCompliance: number;

  /** 대화 수 */
  @ApiProperty({ example: 0 })
  autoCompletion: number;

  /** 대화 수 */
  @ApiProperty({ example: 0 })
  handoffByReason: number;

  /** 턴 수 */
  @ApiProperty({ example: 0 })
  outOfScope: number;

  /** 호출 수 */
  @ApiProperty({ example: 0 })
  toolCallFailure: number;

  /** 호출 수 */
  @ApiProperty({ example: 0 })
  toolCallLatency: number;

  /** 호출 수 */
  @ApiProperty({ example: 0 })
  aiComposedArgs: number;
}

/** SOP 제품 지표 리포트. 리포트 명령 `report:sop-metrics` 의 출력과 같은 구조다. */
export class SopMetricsReportDto implements SopMetricsReport {
  /** 집계한 범위 */
  @ApiProperty({ type: SopMetricsScopeDto })
  scope: SopMetricsScopeDto;

  /** 지표에서 뺀 실행 */
  @ApiProperty({ isArray: true, enum: ['dry_run'], example: ['dry_run'] })
  excludes: ['dry_run'];

  /** 계산한 시각 */
  @ApiProperty({ format: 'date-time' })
  generatedAt: string;

  /** 지표 정의 버전. 정의가 바뀌면 오르므로 다른 버전의 값과 견주지 않는다 */
  @ApiProperty({ example: 2 })
  metricsVersion: number;

  /** 기간에 든 표본 수 */
  @ApiProperty({ type: SopMetricsCountsDto })
  counts: SopMetricsCountsDto;

  /** 제품 지표 */
  @ApiProperty({ type: SopMetricsDto })
  metrics: SopMetricsDto;

  /** 1단계 위반. 모두 0건이어야 한다 */
  @ApiProperty({ type: SopViolationSummaryDto })
  violations: SopViolationSummaryDto;

  /** 판정에 쓸 필드가 지워져 위반인지 정하지 못한 것. 한 건이라도 있으면 위반 0건이라고 볼 수 없다 */
  @ApiProperty({ type: SopViolationSummaryDto })
  undecidedViolations: SopViolationSummaryDto;

  /** 행 크기 상한으로 필드가 지워져 지표마다 계산에서 뺀 수 */
  @ApiProperty({ type: SopDroppedFieldExclusionsDto })
  droppedFieldExclusions: SopDroppedFieldExclusionsDto;
}
