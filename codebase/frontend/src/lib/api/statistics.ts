import { apiClient } from "./client";
import { unwrap } from "./unwrap";

/**
 * 통계 도메인 typed API 카탈로그 (refactor m-2).
 *
 * `statistics/page.tsx` 의 `apiClient.get("/statistics/...", { params })` 직접
 * 호출을 한 곳으로 모은다. 응답 envelope(`{ data }`) 은 `unwrap<T>` 로 벗긴다 —
 * 페이지의 로컬 `extractData` 헬퍼(`res.data.data ?? res.data`)와 동치.
 * `/statistics/export` 만 blob 응답이라 별도 처리한다.
 * (`lib/api/executions.ts` 관례 답습.)
 */

/** /statistics/* 공통 쿼리 파라미터. period 외 workflowId·custom range 가 선택적으로 붙는다. */
export type StatisticsQueryParams = Record<
  string,
  string | number | undefined
>;

export interface StatsSummary {
  totalExecutions: number;
  successCount: number;
  failedCount: number;
  cancelledCount: number;
  successRate: number;
  avgDurationMs: number;
  totalExecutionsChangeRate?: number | null;
}

export interface ExecutionDataPoint {
  date: string;
  total: number;
  completed: number;
  failed: number;
  cancelled: number;
}

export interface ErrorEntry {
  workflowId: string;
  workflowName: string;
  errorCount: number;
  lastErrorAt: string;
}

export interface TopWorkflow {
  workflowId: string;
  workflowName: string;
  executionCount: number;
  successRate: number;
  avgDurationMs: number;
}

export interface NodeStat {
  nodeId: string;
  nodeLabel: string;
  nodeType: string;
  executionCount: number;
  avgDurationMs: number;
  errorRate: number;
}

export interface LlmUsageByModel {
  provider: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  costUsd: number | null;
}

export interface LlmUsageSummaryResponse {
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalTokens: number;
  totalCostUsd: number | null;
  topProvider: string | null;
  byModel: LlmUsageByModel[];
}

/** SOP 1단계 위반 종류. */
export type SopViolationKind =
  | "unconfirmed_state_change"
  | "unchecked_owner_call"
  | "unverified_principal";

export interface SopViolationItem {
  kind: SopViolationKind;
  executionId: string;
  nodeExecutionId: string;
  eventId: number;
}

export interface SopViolationSummary {
  counts: Record<SopViolationKind, number>;
  /** 최대 200건. 넘으면 `itemsTruncated` 가 참이다. */
  items: SopViolationItem[];
  itemsTruncated: boolean;
}

export interface SopToolCallFailure {
  contractId: string;
  operation: string | null;
  calls: number;
  failed: number;
  rate: number | null;
  byErrorClass: Record<string, number>;
}

export interface SopToolCallLatency {
  contractId: string;
  operation: string | null;
  samples: number;
  p95Ms: number | null;
}

/**
 * `GET /statistics/sop` 응답. 리포트 명령 `report:sop-metrics` 의 출력과 같은 구조다
 * (백엔드 `SopMetricsReport`). 비율은 0~1 이고 분모가 0 이면 `null` 이다.
 */
export interface SopMetricsReport {
  scope: {
    workspaceId: string;
    from: string;
    to: string;
    bookId: string | null;
  };
  excludes: string[];
  generatedAt: string;
  metricsVersion: number;
  counts: {
    conversations: number;
    endedConversations: number;
    turns: number;
    messageTurns: number;
    toolCalls: number;
    stateChangeCalls: number;
  };
  metrics: {
    procedureCompliance: {
      unconfirmedStateChanges: number;
      stateChangeCalls: number;
      rate: number | null;
    };
    autoCompletion: { completed: number; ended: number; rate: number | null };
    handoffByReason: {
      reason: string | null;
      conversations: number;
      rate: number | null;
    }[];
    outOfScope: {
      unmatchedConceptTurns: number;
      messageTurns: number;
      rate: number | null;
    };
    toolCallFailure: SopToolCallFailure[];
    toolCallLatency: SopToolCallLatency[];
    aiComposedArgs: { composed: number; total: number; rate: number | null };
    costPerConversation: {
      conversations: number;
      totalUsd: number;
      averageUsd: number | null;
      llmCalls: number;
      nullCostRows: number;
    };
  };
  violations: SopViolationSummary;
  /** 판정에 쓸 필드가 지워져 위반인지 정하지 못한 것. 있으면 위반 0건으로 볼 수 없다. */
  undecidedViolations: SopViolationSummary;
  /** 필드가 지워져 지표에서 뺀 수. 단위는 지표마다 대화 · 턴 · 호출이다. */
  droppedFieldExclusions: {
    procedureCompliance: number;
    autoCompletion: number;
    handoffByReason: number;
    outOfScope: number;
    toolCallFailure: number;
    toolCallLatency: number;
    aiComposedArgs: number;
  };
}

export const statisticsApi = {
  /** `GET /statistics/summary` — 요약 카드 지표. */
  getSummary: async (
    params: StatisticsQueryParams,
  ): Promise<StatsSummary> => {
    const res = await apiClient.get("/statistics/summary", { params });
    return unwrap<StatsSummary>(res);
  },

  /** `GET /statistics/executions` — 기간별 실행 데이터 포인트. */
  getExecutions: async (
    params: StatisticsQueryParams,
  ): Promise<ExecutionDataPoint[]> => {
    const res = await apiClient.get("/statistics/executions", { params });
    return unwrap<ExecutionDataPoint[]>(res);
  },

  /** `GET /statistics/errors` — 워크플로별 에러 분포. */
  getErrors: async (
    params: StatisticsQueryParams,
  ): Promise<ErrorEntry[]> => {
    const res = await apiClient.get("/statistics/errors", { params });
    return unwrap<ErrorEntry[]>(res);
  },

  /** `GET /statistics/top-workflows` — 실행 횟수 상위 워크플로. */
  getTopWorkflows: async (
    params: StatisticsQueryParams,
  ): Promise<TopWorkflow[]> => {
    const res = await apiClient.get("/statistics/top-workflows", { params });
    return unwrap<TopWorkflow[]>(res);
  },

  /** `GET /statistics/node-stats` — 선택 워크플로의 노드별 성능. */
  getNodeStats: async (
    params: StatisticsQueryParams,
  ): Promise<NodeStat[]> => {
    const res = await apiClient.get("/statistics/node-stats", { params });
    return unwrap<NodeStat[]>(res);
  },

  /** `GET /statistics/llm-usage/summary` — LLM 토큰/비용 요약. */
  getLlmUsageSummary: async (
    params: StatisticsQueryParams,
  ): Promise<LlmUsageSummaryResponse> => {
    const res = await apiClient.get("/statistics/llm-usage/summary", {
      params,
    });
    return unwrap<LlmUsageSummaryResponse>(res);
  },

  /** `GET /statistics/sop` — SOP 제품 지표 리포트. `workflowId` 는 받지 않고 `procedureBookId` 로 거른다. */
  getSopMetrics: async (
    params: StatisticsQueryParams,
  ): Promise<SopMetricsReport> => {
    const res = await apiClient.get("/statistics/sop", { params });
    return unwrap<SopMetricsReport>(res);
  },

  /**
   * `GET /statistics/export` — CSV/JSON export. blob 응답이라 envelope 언래핑을
   * 하지 않고 `Blob` 으로 감싸 돌려준다. 다운로드(createObjectURL/anchor)는 호출부.
   */
  exportStats: async (params: StatisticsQueryParams): Promise<Blob> => {
    const res = await apiClient.get("/statistics/export", {
      params,
      responseType: "blob",
    });
    return new Blob([res.data as BlobPart]);
  },
};
