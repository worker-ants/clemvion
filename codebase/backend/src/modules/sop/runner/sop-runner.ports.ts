/**
 * runner 포트. runner 는 이 포트 밖의 것을 부르지 않는다. DB · 큐 · NestJS 서비스에 직접 닿지 않는다.
 * 근거: NERV `CLE-SOP-TURN-RESIL` 「모듈 경계」, `CLE-SOP-TURN-LLM` 「연산」, `CLE-SOP-TOOL-IFACE` 「호출 인터페이스」.
 */
import type { CompiledProcedureBook } from '../book';
import type { SopKnowledgeBaseChoice } from '../sop-connections';
import type {
  SopApprovalCloseReason,
  SopApprovalResult,
  SopApprovalStatus,
  SopCallArg,
  SopConnections,
  SopHistoryEntry,
  SopLlmErrorKind,
  SopPrincipal,
} from './sop-runner.types';
import type { SopNamedValueType } from './sop-value-names';

/* ─────────── LLM ─────────── */

/**
 * LLM 호출을 실행 · 노드 실행에 귀속하는 값. 어댑터가 사용량 기록에 쓴다. 턴 밖의 호출(`classifySopMessage`)은 실행에
 * 귀속하지 않으므로 워크스페이스만 있고 나머지는 null 이다.
 */
export interface SopLlmScope {
  workspaceId: string;
  workflowId: string | null;
  executionId: string | null;
  nodeId: string | null;
  nodeExecutionId: string | null;
  turnIndex: number;
  signal?: AbortSignal;
}

/** 이 호출이 속한 요청 건. 섞인 발화에서 자기 부분만 보게 한다. */
export interface SopLlmFocus {
  conceptLabel: string;
  procedureLabel?: string;
}

export interface SopClassifyCandidate {
  id: string;
  label: string;
  description?: string;
  /** 주 요청으로만 고를 수 있는 보조 선택지(`HUMAN` · `END`) */
  primaryOnly?: boolean;
}

export type SopClassifyPurpose =
  'concept' | 'procedure' | 'choice_answer' | 'need' | 'list_pick';

export interface SopClassifyRequest {
  purpose: SopClassifyPurpose;
  utterance: string;
  history: SopHistoryEntry[];
  /** 정의 순서. 보조 선택지는 끝에 온다. 「해당 없음」은 어댑터가 늘 끝에 적는다. */
  candidates: SopClassifyCandidate[];
  /** 다른 요청(`others`)도 받는가. 개념 분류만 참이다. */
  multi: boolean;
  focus?: SopLlmFocus;
  /** 선택을 기다리던 요청 건이 보여 준 것과 고른 것 */
  choiceContext?: { offered: string[]; excluded: string[] };
}

export interface SopClassifyResult {
  /** 후보 ID. null 은 해당 없음(`NONE`)이다. */
  primary: string | null;
  others: { id: string; dependsOn: string | null }[];
}

export interface SopExtractField {
  name: string;
  /** `labels` 는 절차집이 값에 붙인 이름이다. 선택지를 이름과 함께 보이고 이름으로 온 답을 값으로 바꾼다. */
  type: SopNamedValueType;
  description?: string;
}

export interface SopExtractRequest {
  utterance: string;
  history: SopHistoryEntry[];
  fields: SopExtractField[];
  focus: SopLlmFocus;
}

export interface SopExtractResult {
  values: Record<
    string,
    { value: unknown; evidence: [number, number] | null } | undefined
  >;
}

export type SopJudgePurpose = 'semantic_value' | 'semantic_text' | 'intent';

export interface SopJudgeRequest {
  purpose: SopJudgePurpose;
  question: string;
  value: unknown;
  utterance: string;
  history: SopHistoryEntry[];
  focus: SopLlmFocus;
}

export interface SopJudgeResult {
  verdict: 'true' | 'false' | 'undecidable';
  /** 한국어 이유 */
  reason: string;
}

export type SopComposePurpose = 'reply' | 'card_summary' | 'need_text';

export interface SopComposeRequest {
  purpose: SopComposePurpose;
  /** 코드가 만든 재료. 응답 작성 모델은 여기 없는 사실을 쓰지 않는다. */
  materials: Record<string, unknown>;
  history: SopHistoryEntry[];
  /** 고객의 마지막 메시지. 답할 언어를 고르는 데 쓴다. 없으면 한국어로 쓴다. */
  lastCustomerMessage: string | null;
  maxLength?: number;
  /** 작성 글 다시 쓰기의 판정 이유 */
  rewriteReason?: string;
}

export interface SopComposeResult {
  text: string;
}

/** 호출 기록. 추적의 `llm` 이벤트는 이 필드만 골라 싣는다(어댑터가 더한 다른 키는 버린다). */
export interface SopLlmCallMeta {
  promptVersion: string;
  promptHash: string;
  provider?: string;
  model?: string;
  params?: Record<string, unknown>;
  usage?: { input?: number; output?: number; thinking?: number };
  durationMs: number;
  finish?: 'stop' | 'length' | 'other';
  /** 한 번 다시 물어도 스키마를 벗어났다. 결과는 해당 없음 · 판정 불가로 떨어졌다. */
  schemaViolation?: boolean;
  reasoningChars?: number;
  /** 같은 턴 `turnDebug` 항목의 `llmCalls` 안 위치 */
  callIndex?: number;
  replayed?: boolean;
}

export interface SopLlmResponse<T> {
  result: T;
  meta: SopLlmCallMeta;
}

/**
 * LLM 연산 포트. 프롬프트 조립 · 구조화 출력 · 스키마 재질문 · 제공자 재시도 · 사용량 기록은 어댑터가 한다.
 * 재시도 뒤에도 남은 제공자 에러는 `SopLlmProviderError` 로 던진다.
 * 분류 · 추출 · 판정은 노드의 판단용 모델 설정, 작성은 응답 작성용 모델 설정으로 부른다.
 */
export interface SopLlmPort {
  classify(
    request: SopClassifyRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopClassifyResult>>;
  extract(
    request: SopExtractRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopExtractResult>>;
  judge(
    request: SopJudgeRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopJudgeResult>>;
  compose(
    request: SopComposeRequest,
    scope: SopLlmScope,
  ): Promise<SopLlmResponse<SopComposeResult>>;
}

/** 재시도 뒤에도 남은 LLM 제공자 에러. 분류는 `CLE-SOP-TURN-LLM` 「제공자 에러」다. */
export class SopLlmProviderError extends Error {
  readonly kind: SopLlmErrorKind;
  readonly meta: SopLlmCallMeta | null;
  /** `rate_limit` 일 때 제공자가 알린 대기 시간(밀리초). 알리지 않았거나 다른 분류면 null */
  readonly retryAfterMs: number | null;

  constructor(
    kind: SopLlmErrorKind,
    message: string,
    meta: SopLlmCallMeta | null = null,
    retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'SopLlmProviderError';
    this.kind = kind;
    this.meta = meta;
    this.retryAfterMs = retryAfterMs;
  }
}

/* ─────────── 도구 실행기 ─────────── */

export type SopToolEffect = 'read' | 'create' | 'update' | 'delete';

export type SopToolErrorClass =
  | 'not_found'
  | 'invalid_input'
  | 'rejected'
  | 'auth'
  | 'unavailable'
  | 'unknown_outcome'
  | 'output_mismatch';

/** 실행기 입력. 모양의 정본은 `CLE-SOP-TOOL-IFACE` 「호출 인터페이스」다. */
export interface SopToolCall {
  workspaceId: string;
  bookVersionId: string;
  contractId: string;
  args: Record<string, SopCallArg>;
  principal: {
    userId: string;
    source: { service: 'cafe24'; mallId: string } | null;
  } | null;
  connections: SopConnections;
  /** 노드가 이름표마다 고른 워크플로우의 ID. 고르지 않은 이름표는 없다. */
  workflows: Readonly<Record<string, string>>;
  /** 노드가 고른 지식 저장소와 점수 하한. 고르지 않았으면 null 이다. */
  knowledgeBase: SopKnowledgeBaseChoice | null;
  dryRun: boolean;
  signal: AbortSignal;
  actionKey?: {
    executionId: string;
    nodeId: string;
    caseId: string;
    pendingActionId: string;
  };
  targetKey?: string[];
  nodeExecutionId: string;
  /** 부른 실행과 그 재귀 깊이. 워크플로우 바인딩이 만드는 자식 실행의 부모와 깊이가 된다. */
  executionId: string;
  recursionDepth: number;
  workflowId: string;
  nodeId: string;
}

export interface SopToolCallRecord {
  purpose: 'owner_check' | 'state_check' | 'main';
  contractId: string;
  service: string;
  operation: string;
  outcome: 'response' | 'mocked' | 'failed';
  status?: number | null;
  code?: string | null;
  /** MCP 응답에서 읽지 않은 content 의 종류마다 개수 */
  droppedContent?: Record<string, number>;
  /** 워크플로우 바인딩이 만든 자식 실행의 ID */
  childExecutionId?: string;
  durationMs: number;
}

export interface SopToolSuccess {
  ok: true;
  output: Record<string, unknown>;
  replayed: boolean;
  droppedRows: number;
}

export interface SopToolFailure {
  ok: false;
  errorClass: SopToolErrorClass;
  code: string;
  message: string;
  sourceCode?: string;
  retryAfterMs?: number;
}

/** 실행기 결과. `owner` · `calls` 는 추적에만 쓰고 LLM 입력과 응답 재료에 넣지 않는다. */
export type SopToolResult = (SopToolSuccess | SopToolFailure) & {
  effect: SopToolEffect;
  owner: {
    required: boolean;
    method: 'path' | 'check' | null;
    result: 'matched' | 'mismatched' | 'no_principal' | null;
  };
  dryRun: boolean;
  durationMs: number;
  calls: SopToolCallRecord[];
};

/** SOP 도구 실행기 포트. 실행기는 다시 부르지 않는다. 재시도는 runner 가 정한다. */
export interface SopToolPort {
  call(call: SopToolCall): Promise<SopToolResult>;
  /**
   * principal 에 붙는 역할. runner 는 절차에 들어갈 때 이 역할로 도구 계약의 `requiredRoles` 를 본다.
   * 역할 표는 실행기에만 있다(NERV `CLE-SOP-TOOL-OWNER` 「역할」). principal 이 없으면 빈 배열이다.
   */
  principalRoles(principal: SopPrincipal | null): readonly string[];
}

/* ─────────── 승인 버전 ─────────── */

/** 승인 버전에 저장한 개념 · 진입 절차 벡터와 그 임베딩 설정 */
export interface SopBookEmbeddings {
  configId: string;
  model: string;
  concepts: Record<string, number[]>;
  entryProcedures: Record<string, number[]>;
}

export interface SopBookVersion {
  bookId: string;
  /** `procedure_book_version.id`. 실행기 입력 `bookVersionId` 로 넘긴다. */
  versionId: string;
  /** 승인 버전 번호. 체크포인트의 `lastVersion` 과 카드의 `version` 이 이 값이다. */
  version: number;
  book: CompiledProcedureBook;
  embeddings: SopBookEmbeddings | null;
}

/** 승인 버전 캐시. 턴마다 DB 를 읽지 않는다. */
export interface SopBookPort {
  /** 최신 승인 버전. 쓸 수 있는 승인 버전이 없으면 null */
  latest(): Promise<SopBookVersion | null>;
  /** 번호로 승인 버전을 읽는다. 버전 이행에서 옛 버전과 견줄 때 쓴다. 없으면 null */
  byVersion(version: number): Promise<SopBookVersion | null>;
}

/* ─────────── 임베딩 ─────────── */

export interface SopEmbedRequest {
  text: string;
  workspaceId: string;
  /** 승인 버전에 기록한 임베딩 설정 ID 와 모델 */
  configId: string;
  model: string;
  signal?: AbortSignal;
}

/**
 * 고객 메시지 임베딩. 승인 버전에 기록한 설정으로만 만든다. 설정이 지워졌거나 모델이 다르면 `mismatch`,
 * 호출이 실패했거나 시한을 넘겼으면 `failed` 다. 지금 워크스페이스 기본 임베딩 설정과 견주지 않는다.
 */
export interface SopEmbeddingPort {
  embed(
    request: SopEmbedRequest,
  ): Promise<
    | { ok: true; vector: number[] }
    | { ok: false; reason: 'mismatch' | 'failed' }
  >;
}

/* ─────────── 추적 · 시계 ─────────── */

export type SopTraceEventType =
  | 'turn_start'
  | 'version'
  | 'concept'
  | 'candidates'
  | 'declined'
  | 'choice'
  | 'transition'
  | 'knowledge'
  | 'acquire'
  | 'validation'
  | 'automation'
  | 'confirm'
  | 'approval'
  | 'lock'
  | 'tool_call'
  | 'llm'
  | 'case'
  | 'handoff'
  | 'limit'
  | 'error'
  | 'reply'
  | 'unmatched'
  | 'turn_end';

/**
 * 추적 이벤트. 필드의 정본은 `CLE-SOP-EVAL-TRACE` 「공통 필드」다. 저장 순번 `id` 와 대화 ID `sessionId` 는
 * 노드가 저장할 때 단다.
 */
export interface SopTraceEvent {
  type: SopTraceEventType;
  executionId: string;
  nodeId: string;
  nodeExecutionId: string;
  turnIndex: number;
  caseId: string | null;
  bookId: string | null;
  bookVersion: number | null;
  at: string;
  data: Record<string, unknown>;
}

/** 턴 동안 추적을 쌓는다. 저장은 노드가 한다. */
export interface SopTracePort {
  emit(event: SopTraceEvent): void;
}

/** 서버 시각. 재생에서는 기록한 시각을 쓴다. */
export interface SopClock {
  now(): Date;
  /** 단조 시계(ms). 턴 소요 시간을 잰다. */
  monotonicMs(): number;
}

/* ─────────── 승인 요청 ─────────── */

/** 승인 요청 행에서 runner 가 보는 것 */
export interface SopApprovalRecord {
  approvalRequestId: string;
  status: SopApprovalStatus;
  closeReason: SopApprovalCloseReason | null;
  result: SopApprovalResult | null;
  decidedAt: string | null;
  /** 승인한 action 을 실행하기 시작했다고 저장했는가 */
  actionStarted: boolean;
}

/**
 * 승인 요청 포트. 새 요청과 반영 결과는 턴 결과의 `approvals` 로 돌려주고 노드가 체크포인트와 함께 저장한다. 여기에는
 * 턴이 끝나기를 기다리지 않고 저장해야 하는 것만 둔다. 근거: `CLE-SOP-APPROVAL` 「시작」 「고객의 취소와 버전 변경」.
 */
export interface SopApprovalPort {
  /** 행을 읽는다. 없으면 null 이다. */
  read(approvalRequestId: string): Promise<SopApprovalRecord | null>;
  /**
   * `pending` 인 행만 `closed` 로 바꾸고 바꾼 뒤의 행을 돌려준다. 담당자가 먼저 결정했거나 이미 닫힌 행이면 저장된 행을
   * 그대로 돌려준다. 행이 없으면 null 이다.
   */
  close(
    approvalRequestId: string,
    reason: Extract<
      SopApprovalCloseReason,
      'customer_cancelled' | 'version_changed'
    >,
  ): Promise<SopApprovalRecord | null>;
  /**
   * 승인한 action 을 실행하기 시작한다고 저장한다. `approved` 이고 `result` 가 비었거나 반영까지 마친 `failed` 인 행에만
   * 저장하고 이미 시작한 행이면 시각을 그대로 둔 채 참을 돌려준다. 거짓이면 요청이 이미 닫힌 것이므로 도구를 부르지 않는다.
   *
   * 앞선 결과가 `failed` 면 `unknown` 으로 바꾼다. 다시 부르는 사이에 멈추면 이번 결과를 모르기 때문이다.
   */
  markActionStarted(approvalRequestId: string): Promise<boolean>;
}

export interface SopRunnerPorts {
  llm: SopLlmPort;
  tools: SopToolPort;
  book: SopBookPort;
  embedding: SopEmbeddingPort;
  /** 승인 대기를 켠 노드와 결정 턴에서만 쓴다. 시나리오와 골든셋에는 없다. */
  approvals?: SopApprovalPort;
  trace?: SopTracePort;
  clock: SopClock;
}
