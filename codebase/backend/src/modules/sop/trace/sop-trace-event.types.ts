/**
 * SOP 추적 이벤트의 종류별 `data` 와 저장 형식.
 * 정본은 NERV `CLE-SOP-EVAL-TRACE` 「공통 필드」 「이벤트 종류와 필드」 「저장 테이블」이다.
 *
 * runner 는 23종을 추적 포트(`SopTracePort`)로 내고, 노드가 끝날 때의 `node_end` 는 노드가 수집기에 더한다.
 * runner 의 `SopTraceRecorder.emit` 은 종류별 `data` 를 아래 타입(`SopTraceDataMap`)으로 컴파일 때 맞춘다. 포트로 나가는
 * `data` 는 `Record<string, unknown>` 이라 저장 · 조회 쪽도 이 모양으로 읽는다.
 * 값이 없는 필드는 싣지 않으므로 대부분 선택 필드다.
 */
import type {
  SopToolCallRecord,
  SopTraceEventType,
} from '../runner/sop-runner.ports';
import type {
  SopApprovalCloseReason,
  SopApprovalResult,
  SopApprovalStatus,
} from '../runner/sop-runner.types';

/** 노드가 끝날 때 남기는 이벤트. runner 는 내지 않는다. */
export type SopNodeEndEventType = 'node_end';

export type SopTraceKind = SopTraceEventType | SopNodeEndEventType;

/** 이벤트 종류 24개. `type` 컬럼(VARCHAR(32))에 들어가는 값이다. */
export const SOP_TRACE_KINDS = [
  'turn_start',
  'version',
  'concept',
  'candidates',
  'declined',
  'choice',
  'transition',
  'knowledge',
  'acquire',
  'validation',
  'automation',
  'confirm',
  'approval',
  'lock',
  'tool_call',
  'llm',
  'case',
  'handoff',
  'limit',
  'error',
  'reply',
  'unmatched',
  'turn_end',
  'node_end',
] as const satisfies readonly SopTraceKind[];

// 목록이 union 을 빠짐없이 덮는지 컴파일 때 확인한다.
type MissingKind = Exclude<SopTraceKind, (typeof SOP_TRACE_KINDS)[number]>;
const _allKindsListed: MissingKind extends never ? true : never = true;
void _allKindsListed;

/*
 * 저장 행 `data` 의 크기 상한. 정본은 NERV `CLE-SOP-EVAL-TRACE-STORE` 「행 크기 상한」이고 수치는 승인본 그대로다.
 * 줄인 자리는 `data.truncated[]` 에 경로로 적는다(같은 문서 「줄인 자리 표시」).
 */

/** 문자열 값을 자르는 길이(코드 포인트). 넘으면 앞 2,000자만 남긴다. */
export const SOP_TRACE_STRING_LIMIT = 2000;

/** 배열 항목 수 상한. 넘으면 앞 50개만 남긴다. */
export const SOP_TRACE_ARRAY_LIMIT = 50;

/** `data` 전체를 UTF-8 JSON 으로 직렬화한 크기 상한(16 KiB). 넘으면 최상위 필드를 큰 것부터 지운다. */
export const SOP_TRACE_DATA_BYTE_LIMIT = 16 * 1024;

/* ─────────── 종류별 data ─────────── */

/** `turn_start.input`. runner 입력을 그대로 옮긴다. */
export type SopTraceTurnInput =
  | { kind: 'message'; text: string }
  | {
      kind: 'confirmation';
      caseId: string;
      actionId: string;
      version: number;
      decision: 'confirm' | 'cancel' | 'modify';
      /**
       * 고객이 카드에서 고친 값. 키는 카드 값의 `name`(action 입력 이름)이다.
       * 선택형 값은 값이나 값 이름을 받는다. 비웠거나 필요 값 규격에 맞지 않는 값은 지우고 다시 얻는다.
       * 근거: `CLE-SOP-TURN-HITL-CARD` 「카드 응답」.
       */
      changes?: Record<string, unknown>;
    }
  | { kind: 'choice'; caseId: string; procedureId: string }
  | {
      /** 담당자가 적은 고객 안내는 싣지 않는다. */
      kind: 'approval';
      approvalRequestId: string;
      decision: 'approved' | 'rejected' | 'expired';
    };

export interface SopTraceTurnStartData {
  input: SopTraceTurnInput;
  /** 트리거가 넘긴 고객 식별 값을 바꾸지 않고 싣는다. 넘기지 않았으면 null */
  identity: Record<string, unknown> | null;
  /** runner 가 쓴 회원 ID */
  principal: string | null;
}

export type SopTraceVersionRule =
  'revalidate' | 'reselect' | 'recompute_card' | 'rebuild_choice';

export interface SopTraceVersionData {
  from: number | null;
  to: number;
  cases: { caseId: string; rules?: SopTraceVersionRule[] }[];
}

/** 임베딩으로 추리지 못한 이유. `concept.narrowFailed` · `candidates.narrowFailed` 가 같이 쓴다. */
export type SopTraceNarrowFailure = 'embedding_mismatch' | 'embedding_failed';

export interface SopTraceConceptData {
  shortlist?: string[];
  narrowed?: { from: number; to: number };
  narrowFailed?: SopTraceNarrowFailure;
  primary: string | null;
  others?: { conceptId: string; dependsOn?: string | null }[];
  routed: 'new_case' | 'existing_case' | 'pending' | 'none';
  suppressed?: string[];
  /** 선택을 기다리던 요청 건이 있어 이 메시지를 선택지의 답으로도 판정했는가. 답이 됐는지는 같은 턴 `choice` 에 있다. */
  claimed: boolean;
}

export interface SopTraceCandidatesData {
  items: {
    procedureId: string;
    origin: 'concept' | 'next';
    path: string[];
    filtered?: string;
  }[];
  conditionFalse: { procedureId: string; reason: string }[];
  selected: string | null;
  method: 'single' | 'classify' | 'resolved' | 'ask_user' | 'declined' | 'none';
  /** 진입 절차를 임베딩으로 추리지 못한 이유. 이때 `method` 는 `none` 이다. */
  narrowFailed?: SopTraceNarrowFailure;
}

export interface SopTraceDeclinedData {
  procedureId: string;
  reason: string;
  alternatives: string[];
}

export interface SopTraceChoiceData {
  state: 'offered' | 'chosen' | 'unmatched';
  options?: string[];
  excluded?: string[];
  procedureId?: string;
  via?: 'choice' | 'message';
}

export interface SopTraceTransitionData {
  kind: 'entry' | 'forward' | 'retry' | 'reentry';
  from: string | null;
  to: string;
  counted: boolean;
}

export interface SopTraceKnowledgeData {
  mode: 'inject' | 'search';
  docIds?: string[];
  toolId?: string;
  topK?: number;
  query?: string;
  caseIds?: string[];
  ok?: boolean;
  /** `chunkId` · `title` 은 지식 저장소에서 찾은 결과에만 있다. */
  results?: {
    docId: string;
    score: number;
    chunkId?: string;
    title?: string;
  }[];
  /** 지식 저장소에서 찾았을 때만 있다. 검색이 실패하면 `name` 이 없다. */
  knowledgeBase?: { id: string; name?: string };
  errorClass?: string;
  code?: string;
}

export interface SopTraceAcquireData {
  field: string;
  resolver: string;
  ok: boolean;
  source?: string;
  value?: unknown;
  reason?: string;
  offered?: unknown[];
}

export interface SopTraceValidationData {
  layer: 'schema' | 'rule' | 'semantic';
  target: string;
  ok: boolean;
  reason?: string;
}

export interface SopTraceAutomationData {
  procedureId: string;
  level: 'auto' | 'confirm' | 'approve';
  raised: boolean;
}

export interface SopTraceConfirmData {
  procedureId?: string;
  actionId: string;
  version: number;
  state: 'requested' | 'confirmed' | 'cancelled' | 'modified' | 'stale';
}

/**
 * `approval`. 승인 요청을 만들거나 닫거나 결정을 반영한 턴의 끝에 요청마다 하나 남는다. 메모 · 고객 안내 · action 의 값은
 * 싣지 않는다.
 */
export interface SopTraceApprovalData {
  approvalRequestId: string;
  status: SopApprovalStatus;
  closeReason?: SopApprovalCloseReason;
  result?: SopApprovalResult;
}

export interface SopTraceLockData {
  op: 'acquire' | 'wait' | 'release';
  key: { classId: string; value: string };
  holder?: string;
}

/** `tool_call`. 실행기 결과의 이름을 바꾸지 않고 옮긴다. 출력 값은 싣지 않는다. */
export interface SopTraceToolCallData {
  callId: string;
  contractId: string;
  /** 실행 기록 · 도구 바인딩의 서비스 이름(`cafe24` · `makeshop` · `http` · `email` · `webhook` · `mcp` · `workflow`) */
  service?: string;
  operation?: string;
  effect: 'read' | 'create' | 'update' | 'delete';
  args: Record<string, { value: unknown; source: string }>;
  ok: boolean;
  errorClass?: string;
  code?: string;
  /** 실패 분류의 근거가 된 실행 층 코드(`HTTP_4XX` 등). 실행기가 주지 않은 실패에는 없다 */
  sourceCode?: string;
  attempt: number;
  durationMs: number;
  dryRun: boolean;
  replayed: boolean;
  owner?: {
    required: boolean;
    method: 'path' | 'check' | null;
    result: 'matched' | 'mismatched' | 'no_principal' | null;
  };
  calls?: SopToolCallRecord[];
  droppedRows?: number;
  outputFields?: string[];
}

export interface SopTraceLlmData {
  op: string;
  role: 'judgment' | 'compose';
  promptVersion: string;
  promptHash: string;
  provider?: string;
  model?: string;
  params?: Record<string, unknown>;
  usage?: { input?: number; output?: number; thinking?: number };
  durationMs: number;
  finish?: 'stop' | 'length' | 'other';
  schemaViolation?: boolean;
  reasoningChars?: number;
  callIndex: number;
  replayed?: boolean;
}

export type SopTraceCaseStatus =
  | 'pending'
  | 'active'
  | 'asking'
  | 'awaiting_choice'
  | 'awaiting_confirm'
  | 'awaiting_approval'
  | 'blocked_on_lock'
  | 'idle'
  | 'done'
  | 'cancelled'
  | 'handed_off';

export interface SopTraceCaseData {
  status?: SopTraceCaseStatus;
  prev?: SopTraceCaseStatus | null;
  concept?: string | null;
  waited?: { turns: number; reason: 'active_limit' | 'depends_on' };
  dropped?: 'stated';
}

/** 넘김 시점에 모든 요청 건이 보류한 action 하나 */
export interface SopTraceHeldAction {
  caseId: string;
  contractId: string;
  args: Record<string, { value: unknown; source: string }>;
}

export interface SopTraceHandoffData {
  reason: string;
  heldActions: SopTraceHeldAction[];
}

export interface SopTraceLimitData {
  counter: string;
  value: number;
  limit: number;
}

/**
 * `error`. runner 는 LLM 제공자 에러(`llm`)만 남긴다. runner 예외와 재개 턴 에러(`runner`)는 노드가 남긴다.
 * 도구 실패는 실행기가 결과로 돌려주므로(REQ-SOPTOOL-003) `tool_call` 에만 남는다.
 */
export interface SopTraceErrorData {
  scope: 'llm' | 'runner';
  kind: string;
  message: string;
  retryable: boolean;
}

export interface SopTraceReplyData {
  text: string;
  placeholder?: boolean;
}

export interface SopTraceUnmatchedData {
  kind: 'concept' | 'procedure';
}

export interface SopTraceTurnEndData {
  /** 턴 결과 */
  reason: string;
  timings: {
    totalMs: number;
    stages: Record<string, number>;
    llmMs: number;
    llmCalls: number;
    toolMs: number;
    toolCalls: number;
  };
}

export interface SopTraceNodeEndData {
  /** 나간 출력 포트. 엔진이 재개 턴 에러로 노드 실행을 마감하면 `error` */
  port: string;
  handoffReason?: string;
  cases: { caseId: string; status: SopTraceCaseStatus }[];
  turns: number;
}

export interface SopTraceDataMap {
  turn_start: SopTraceTurnStartData;
  version: SopTraceVersionData;
  concept: SopTraceConceptData;
  candidates: SopTraceCandidatesData;
  declined: SopTraceDeclinedData;
  choice: SopTraceChoiceData;
  transition: SopTraceTransitionData;
  knowledge: SopTraceKnowledgeData;
  acquire: SopTraceAcquireData;
  validation: SopTraceValidationData;
  automation: SopTraceAutomationData;
  confirm: SopTraceConfirmData;
  approval: SopTraceApprovalData;
  lock: SopTraceLockData;
  tool_call: SopTraceToolCallData;
  llm: SopTraceLlmData;
  case: SopTraceCaseData;
  handoff: SopTraceHandoffData;
  limit: SopTraceLimitData;
  error: SopTraceErrorData;
  reply: SopTraceReplyData;
  unmatched: SopTraceUnmatchedData;
  turn_end: SopTraceTurnEndData;
  node_end: SopTraceNodeEndData;
}

// data 타입이 24종을 빠짐없이 덮는지 컴파일 때 확인한다.
const _dataMapCoversKinds: Exclude<
  SopTraceKind,
  keyof SopTraceDataMap
> extends never
  ? true
  : never = true;
void _dataMapCoversKinds;

/* ─────────── 저장 형식 ─────────── */

/** 수집기 버퍼의 이벤트. runner 이벤트에 노드의 `node_end` 를 더한 모양이다. 저장 순번과 대화 ID 는 아직 없다. */
export interface SopTraceBufferedEvent {
  type: SopTraceKind;
  executionId: string;
  nodeId: string;
  nodeExecutionId: string;
  turnIndex: number;
  caseId: string | null;
  bookId: string | null;
  bookVersion: number | null;
  /** ISO 8601(밀리초) */
  at: string;
  data: Record<string, unknown>;
}

/** `sop_trace_event` 에 넣는 행 하나. 자르기와 자격 증명 가림을 거친 `data` 를 싣는다. */
export interface SopTraceEventInsert {
  workspaceId: string;
  workflowId: string;
  executionId: string;
  nodeExecutionId: string;
  nodeId: string;
  sessionId: string;
  turnIndex: number;
  caseId: string | null;
  bookId: string;
  bookVersion: number;
  type: SopTraceKind;
  data: Record<string, unknown>;
  at: Date;
}
