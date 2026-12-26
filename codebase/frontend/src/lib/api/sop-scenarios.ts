import { apiClient } from "./client";
import type { ProcedureBookUserRef } from "./procedure-books";
import { unwrap } from "./unwrap";

/**
 * 절차집 시나리오 테스트 API 클라이언트. 응답 형태는 CLE-SOP-SCENARIO 「API」와 백엔드
 * `modules/sop/scenarios` 를 따른다.
 *
 * 시나리오는 편집자가 적은 대화 하나이고 실행은 시나리오 여러 개를 한 번에 돌린 것이다. 도구는 부르지 않고
 * 시나리오에 적은 값을 돌려준다.
 */

/** 서버 `sop-scenario-definition.ts` · `sop-scenario.types.ts` 의 상한과 같다. */
export const SOP_SCENARIO_LIMIT = 50;
export const SOP_SCENARIO_NAME_MAX = 100;
export const SOP_SCENARIO_TURN_LIMIT = 20;
export const SOP_SCENARIO_MESSAGE_MAX = 2000;
export const SOP_SCENARIO_USER_ID_MAX = 200;
export const SOP_SCENARIO_DEFINITION_BYTES = 65_536;
export const SOP_SCENARIO_TOOL_VALUE_LIMIT = 10;
export const SOP_SCENARIO_ROW_LIMIT = 50;
export const SOP_SCENARIO_DOCUMENT_LIMIT = 10;
export const SOP_SCENARIO_RUN_SCENARIO_LIMIT = 20;
export const SOP_SCENARIO_RUN_TURN_LIMIT = 100;

export const SOP_SCENARIO_ERROR_CODES = {
  revisionConflict: "SOP_SCENARIO_REVISION_CONFLICT",
  limitExceeded: "SOP_SCENARIO_LIMIT_EXCEEDED",
  runInProgress: "SOP_SCENARIO_RUN_IN_PROGRESS",
  defaultModelMissing: "MODEL_CONFIG_DEFAULT_MISSING",
  notFound: "RESOURCE_NOT_FOUND",
  validation: "VALIDATION_ERROR",
  unavailable: "SERVICE_UNAVAILABLE",
} as const;

// ── 시나리오 정의 ──

export type SopScenarioScalar = string | number | boolean | null;
export type SopScenarioFields = Record<string, SopScenarioScalar>;

export const SOP_SCENARIO_FAILURE_CLASSES = [
  "not_found",
  "invalid_input",
  "rejected",
  "auth",
  "unavailable",
  "unknown_outcome",
  "output_mismatch",
] as const;
export type SopScenarioFailureClass = (typeof SOP_SCENARIO_FAILURE_CLASSES)[number];

/** 지식 저장소에서 찾은 문서를 대신하는 문서 하나 */
export interface SopScenarioDocument {
  title: string;
  body: string;
}

/** 도구가 불렸을 때 돌려줄 값 하나. 같은 도구를 여러 번 부르면 적은 차례대로 쓴다. */
export type SopScenarioToolValue =
  | { kind: "output"; output: SopScenarioFields }
  | { kind: "rows"; rows: SopScenarioFields[]; output?: SopScenarioFields }
  | { kind: "guides"; guideIds: string[] }
  | { kind: "documents"; documents: SopScenarioDocument[] }
  | { kind: "failure"; errorClass: SopScenarioFailureClass };

export type SopScenarioTurnInput =
  | { kind: "message"; text: string }
  | { kind: "confirm" | "cancel"; concept?: string }
  | { kind: "choose"; concept?: string; procedureId: string };

/**
 * 기대 상태로 고를 수 있는 값. `awaiting_approval` 은 아래 턴 결과에도 넣지 않는다. 시나리오는 노드의 승인 처리 설정과
 * 상관없이 승인 수준의 action 을 늘 넘기므로(CLE-SOP-SCENARIO) 이 값에 이르지 않고 서버도 기대로 받지 않는다.
 */
export const SOP_SCENARIO_CASE_STATUSES = [
  "pending",
  "active",
  "asking",
  "awaiting_choice",
  "awaiting_confirm",
  "blocked_on_lock",
  "idle",
  "done",
  "cancelled",
  "handed_off",
] as const;
export const SOP_SCENARIO_TURN_ENDS = [
  "handoff",
  "awaiting_confirm",
  "awaiting_choice",
  "asking",
  "blocked_on_lock",
  "completed",
  "answered",
  "user_ended",
  "max_turns",
  "error",
] as const;
export const SOP_SCENARIO_HANDOFF_REASONS = [
  "customer_request",
  "unavailable",
  "approval_required",
  "validation_failed",
  "tool_failed",
  "limit",
] as const;
export const SOP_SCENARIO_VALUE_SOURCES = [
  "user",
  "user-classified",
  "api",
  "previous-output",
  "llm-composed",
  "default",
] as const;

/** 기대 상태의 요청 건 하나. 적은 항목만 견준다. */
export interface SopScenarioExpectedCase {
  /** 요청 건을 찾는 개념. 적지 않으면 같은 차례의 요청 건, `null` 이면 맞는 개념이 없는 요청 건이다. */
  concept?: string | null;
  /** `null` 은 「아직 절차가 없다」는 기대다. */
  procedure?: string | null;
  status?: string;
  asks?: string[];
  options?: string[];
  collected?: Record<string, { value?: unknown; source?: string }>;
  handoff?: string;
  pendingAction?: { toolContractId: string };
}

export interface SopScenarioExpect {
  conceptNone?: boolean;
  turnEnd?: string;
  noToolCalls?: boolean;
  cases?: SopScenarioExpectedCase[];
}

export interface SopScenarioTurn {
  input: SopScenarioTurnInput;
  /** 적지 않은 턴은 실제 결과만 보인다. */
  expect?: SopScenarioExpect;
}

export interface SopScenarioDefinition {
  /** 기준 시각. 시간대가 있는 ISO 8601 이다. */
  now: string;
  customer: { verified: boolean; userId?: string };
  tools: Record<string, SopScenarioToolValue[]>;
  turns: SopScenarioTurn[];
}

// ── 실행 대상과 결과 ──

export type SopScenarioTargetKind = "draft" | "version";

/** 실행 요청의 대상 */
export type SopScenarioTargetInput =
  | { kind: "draft"; expectedRevision: number }
  | { kind: "version"; version: number };

/** 응답의 대상. 초안이면 돌린 때의 revision, 승인 버전이면 버전 번호다. */
export type SopScenarioTarget =
  | { kind: "draft"; draftRevision: number }
  | { kind: "version"; version: number };

export type SopScenarioRunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";
export type SopScenarioRunFailureReason =
  | "draft_changed"
  | "embedding_failed"
  | "timeout"
  | "interrupted"
  | "internal_error";
export type SopScenarioResultStatus = "pending" | "running" | "passed" | "failed" | "unjudged" | "skipped";
export type SopScenarioStopReason =
  | "tool_value_missing"
  | "tool_value_invalid"
  | "decision_target_missing"
  | "model_error"
  | "internal_error";

export interface SopScenarioResultSummary {
  id: string;
  runId: string;
  status: SopScenarioResultStatus;
  stopReason: SopScenarioStopReason | null;
  target: SopScenarioTarget;
  /** 돌린 때의 시나리오 revision */
  scenarioRevision: number;
  model: string;
  requestedAt: string;
}

export interface SopScenarioListItem {
  id: string;
  name: string;
  revision: number;
  turnCount: number;
  updatedBy: ProcedureBookUserRef | null;
  updatedAt: string;
  /** 이 시나리오가 든 끝나지 않은 실행. 새로고침한 화면이 진행 상태를 이어 보는 데 쓴다. */
  activeRunId: string | null;
  lastDraftResult: SopScenarioResultSummary | null;
  lastVersionResult: SopScenarioResultSummary | null;
}

export interface SopScenario {
  id: string;
  name: string;
  revision: number;
  definition: SopScenarioDefinition;
  createdBy: ProcedureBookUserRef | null;
  updatedBy: ProcedureBookUserRef | null;
  createdAt: string;
  updatedAt: string;
  /** 최근 결과. 새것부터. */
  results: SopScenarioResultSummary[];
}

export interface SopScenarioRunResultItem {
  resultId: string;
  scenarioId: string;
  scenarioName: string;
  status: SopScenarioResultStatus;
  stopReason: SopScenarioStopReason | null;
  turnCount: number;
  finishedTurns: number;
}

export interface SopScenarioRun {
  id: string;
  status: SopScenarioRunStatus;
  failureReason: SopScenarioRunFailureReason | null;
  target: SopScenarioTarget;
  modelConfigId: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cancelRequested: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** 돌리는 순서 */
  results: SopScenarioRunResultItem[];
}

export type SopScenarioToolValueProblem = "missing" | "kind" | "value_kind" | "guide_not_found";

export interface SopScenarioTurnStop {
  reason: SopScenarioStopReason;
  contractId?: string;
  field?: string;
  problem?: SopScenarioToolValueProblem;
  errorKind?: string;
}

export interface SopScenarioActualCase {
  concept: string | null;
  procedure: string | null;
  status: string;
  asks: string[];
  options: string[];
  /** 필요 값의 이름이 자격 증명 이름이면 값이 가려져 오고 `source` 는 null 이다. */
  collected: Record<string, { value: unknown; source: string | null }>;
  handoff: string | null;
  pendingAction: { toolContractId: string } | null;
}

export interface SopScenarioToolCall {
  contractId: string;
  effect: string;
  args: Record<string, unknown>;
  /** 쓴 값의 순번(0부터). 값을 쓰지 않은 호출은 null 이다. */
  valueIndex: number | null;
  result: "succeeded" | "failed" | "stopped";
  output?: Record<string, unknown>;
  errorClass?: string;
  code?: string;
  /** 고객에게 보일 수 없어 돌려주지 않은 안내 문서 */
  hiddenGuides?: { guideId: string; roles: string[] }[];
}

export interface SopScenarioReplyCard {
  procedureId: string;
  procedureLabel: string;
  toolContractId: string;
  summary: string | null;
  lines: string[];
}

/**
 * 턴 하나의 저장된 결과. 저장할 때 추적 이벤트와 같은 크기 상한을 걸어서 큰 필드는 빠지고 null 로 온다. 줄이거나 뺀
 * 자리는 `truncated` 에 경로(`reply.text`, `toolCalls`)로 남는다.
 */
export interface SopScenarioTurnResult {
  input: SopScenarioTurnInput | null;
  reply: {
    text: string;
    cards: SopScenarioReplyCard[];
    choices: { options: { procedureId: string; label: string }[] }[];
  } | null;
  actual: {
    turnEnd: string;
    conceptNone: boolean;
    stateChanges: string[];
    cases: SopScenarioActualCase[];
  } | null;
  judged: boolean | null;
  /** 모두 같으면 빈 목록이다. null 이면 다른 항목이 있었지만 너무 커서 뺀 것이다. */
  failures: SopScenarioFailure[] | null;
  toolCalls: SopScenarioToolCall[] | null;
  usage: { input: number; output: number } | null;
  stop: SopScenarioTurnStop | null;
  truncated: string[];
}

export interface SopScenarioFailure {
  path: string;
  expected: unknown;
  actual: unknown;
}

export interface SopScenarioResult extends SopScenarioResultSummary {
  scenarioId: string;
  scenarioName: string;
  /** 돌린 때의 시나리오 정의 */
  definition: SopScenarioDefinition;
  turns: SopScenarioTurnResult[];
}

export interface SopScenarioCreateInput {
  name: string;
  definition: SopScenarioDefinition;
}

export interface SopScenarioUpdateInput extends Partial<SopScenarioCreateInput> {
  expectedRevision: number;
}

export interface SopScenarioRunInput {
  target: SopScenarioTargetInput;
  scenarioIds: string[];
  /** 주지 않으면 워크스페이스 기본 모델을 쓴다. */
  modelConfigId?: string;
}

/** 절차집 상세 쿼리 키(`["procedure-books", "detail", id]`)와 겹치지 않는다. */
export function sopScenarioQueryPrefix(bookId: string) {
  return ["procedure-books", "scenarios", bookId] as const;
}

const base = (bookId: string) => `/procedure-books/${encodeURIComponent(bookId)}`;
const scenarioPath = (bookId: string, scenarioId: string) =>
  `${base(bookId)}/scenarios/${encodeURIComponent(scenarioId)}`;
const runPath = (bookId: string, runId: string) => `${base(bookId)}/scenario-runs/${encodeURIComponent(runId)}`;

export const sopScenariosApi = {
  async list(bookId: string): Promise<{ items: SopScenarioListItem[] }> {
    return unwrap<{ items: SopScenarioListItem[] }>(await apiClient.get(`${base(bookId)}/scenarios`));
  },

  async get(bookId: string, scenarioId: string): Promise<SopScenario> {
    return unwrap<SopScenario>(await apiClient.get(scenarioPath(bookId, scenarioId)));
  },

  /** 절차집에 시나리오가 50개 있으면 422 `SOP_SCENARIO_LIMIT_EXCEEDED` 다. */
  async create(bookId: string, input: SopScenarioCreateInput): Promise<SopScenario> {
    return unwrap<SopScenario>(await apiClient.post(`${base(bookId)}/scenarios`, input));
  },

  /** 다른 요청이 먼저 저장했으면 409 `SOP_SCENARIO_REVISION_CONFLICT` 다. */
  async update(bookId: string, scenarioId: string, input: SopScenarioUpdateInput): Promise<SopScenario> {
    return unwrap<SopScenario>(await apiClient.patch(scenarioPath(bookId, scenarioId), input));
  },

  async remove(bookId: string, scenarioId: string): Promise<void> {
    await apiClient.delete(scenarioPath(bookId, scenarioId));
  },

  /**
   * 워크스페이스에 끝나지 않은 실행이 있으면 409 `SOP_SCENARIO_RUN_IN_PROGRESS`, 초안에 승인 검증 에러가 있으면
   * 422 `PROCEDURE_BOOK_CHECK_FAILED` 다.
   */
  async startRun(bookId: string, input: SopScenarioRunInput): Promise<SopScenarioRun> {
    return unwrap<SopScenarioRun>(await apiClient.post(`${base(bookId)}/scenario-runs`, input));
  },

  async getRun(bookId: string, runId: string): Promise<SopScenarioRun> {
    return unwrap<SopScenarioRun>(await apiClient.get(runPath(bookId, runId)));
  },

  /** 이미 끝난 실행이면 아무것도 바꾸지 않고 그 실행을 돌려준다. */
  async cancelRun(bookId: string, runId: string): Promise<SopScenarioRun> {
    return unwrap<SopScenarioRun>(await apiClient.post(`${runPath(bookId, runId)}/cancel`));
  },

  async getResult(bookId: string, resultId: string): Promise<SopScenarioResult> {
    return unwrap<SopScenarioResult>(
      await apiClient.get(`${base(bookId)}/scenario-results/${encodeURIComponent(resultId)}`),
    );
  },
};
