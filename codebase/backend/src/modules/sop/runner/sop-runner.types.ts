/**
 * SOP 턴 처리(runner)의 상태 · 입력 · 결과 · 맥락 타입. NestJS 와 DB 에 기대지 않는다.
 * 근거: NERV `CLE-SOP-TURN` 과 하위 문서(`CLE-SOP-TURN-CASE` · `-VALID` · `-HITL` · `-LLM` · `-RESIL`).
 */
import type {
  SopConnections,
  SopKnowledgeBaseChoice,
  SopPrincipal,
} from '../sop-connections';

export type { SopConnections, SopPrincipal };

/** 값 출처 태그. 정본은 `CLE-SOP-TURN-VALID` 「값 출처 태그」다. */
export type SopValueSource =
  | 'user'
  | 'user-classified'
  | 'api'
  | 'previous-output'
  | 'llm-composed'
  | 'default';

/** 엄격한 참조값이 받는 출처 */
export const STRICT_VALUE_SOURCES: readonly SopValueSource[] = [
  'user',
  'api',
  'previous-output',
];

/**
 * 내부용 값(도구 계약의 `internal` 필드에서 읽은 값과 그런 필드를 읽는 필요 값의 기본값)의 표시. 값 자체는 실행할 때와
 * 상태에 그대로 있고 타입에만 드러내지 않는다. 그래서 `internal` 을 보지 않고 `value` 를 읽는 코드와, 값을 거르지 않고
 * 화면 · LLM 입력 타입에 넣는 코드는 컴파일되지 않는다(LLM 재료 검사의 범위는 {@link SopLlmSafe}). 실행 인자처럼 내부용
 * 값까지 써야 하는 자리는 `rawValue`(`sop-values.ts`)로 읽는다. 값을 만들 때 표시를 빠뜨린 것은 타입으로 찾지 못한다.
 * 근거: NERV `CLE-SOP-TURN-VALID-ACCESS` 「LLM 에 넘기는 데이터」.
 */
interface SopInternalMark {
  internal: true;
  /**
   * 목록에서 내부용 필드를 `pick` 해 고른 값이면, 고객이 고른 행에서 내부용 필드를 뺀 행. 확인 카드와 LLM 입력에 값
   * 대신 싣는다. 상태에만 두고 노드 출력에는 싣지 않는다. 정본은 `CLE-SOP-TURN-HITL-CARD` 「고른 행 표시」다.
   */
  pickedRow?: Record<string, unknown>;
}

/** 고객 화면과 LLM 입력에 실어도 되는 값의 표시 */
interface SopVisibleMark {
  value: unknown;
  internal?: false;
}

/**
 * 읽기 계약의 응답에서 읽은 값의 표시. 출처 `api` 만으로는 가려지지 않는다. 고객이 적은 값도 조회 입력으로 쓰여 그 조회가
 * 성공하면 출처가 `api` 로 올라간다. 표시가 없으면 응답에서 읽지 않은 값으로 다룬다. 이메일 바인딩의 받는 주소가 쓴다.
 * 상태와 실행기 인자에만 두고 노드 출력 · 추적 · LLM 입력에는 싣지 않는다.
 * 근거: NERV `CLE-SOP-TURN-VALID-ACCESS` 「참조값 확인」.
 */
export interface SopResponseMark {
  readFromResponse?: true;
}

/** 실행기에 넘기는 인자 하나 */
export interface SopCallArg extends SopResponseMark {
  value: unknown;
  source: SopValueSource;
}

interface SopCaseValueBase extends SopResponseMark {
  source: SopValueSource;
  /**
   * 추출 값의 근거 구간(코드 포인트가 아닌 UTF-16 위치, 끝 제외). 추출이 아니면 없다. `from` 이 `origin` 이면 지난 턴에
   * 요청 건을 연 메시지 안의 위치이고, 없으면 값을 얻은 턴의 메시지 안의 위치다.
   */
  evidence?: { start: number; end: number; from?: 'origin' } | null;
  /** 의미 검증에서 두 번 떨어진 작성 글. 확인 카드에 「확인 필요」로 표시한다. */
  needsReview?: boolean;
}

/** 내부용이 아닌 요청 건 값. 추출 · 분류 · 작성으로 만든 값은 늘 여기 든다. */
export type SopShownCaseValue = SopCaseValueBase & SopVisibleMark;

/** 요청 건에 들어간 값 하나 */
export type SopCaseValue =
  SopShownCaseValue | (SopCaseValueBase & SopInternalMark);

/**
 * LLM 에 넘기는 재료의 타입 검사. 내부용일 수 있는 값({@link SopCaseValue} · {@link SopPendingActionParam})이 거르지
 * 않은 채 어느 깊이에든 들어 있으면 그 재료는 컴파일되지 않는다. `unknown` 으로 옮겨 담은 값은 타입이 없어 가려내지 못한다.
 */
export type SopLlmSafe<T> = T extends SopInternalMark
  ? never
  : T extends object
    ? { [K in keyof T]: SopLlmSafe<T[K]> }
    : T;

/** 요청 건 상태. 정본은 `CLE-SOP-TURN-CASE` 「상태」다. */
export type SopCaseStatus =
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

/** 끝난 상태 */
export const SOP_TERMINAL_CASE_STATUSES: readonly SopCaseStatus[] = [
  'done',
  'cancelled',
  'handed_off',
];

/** 활성 한도에 세는 상태. 담당자의 결정을 기다리는 `awaiting_approval` 은 진행 중이지만 새 요청을 막지 않게 세지 않는다. */
export const SOP_ACTIVE_CASE_STATUSES: readonly SopCaseStatus[] = [
  'active',
  'asking',
  'awaiting_choice',
  'awaiting_confirm',
  'blocked_on_lock',
];

/** 이동 종류. 정본은 `CLE-SOP-TURN-CASE` 「이동과 재진입」이다. */
export type SopTransitionKind = 'entry' | 'forward' | 'retry' | 'reentry';

export interface SopCasePathStep {
  procedureId: string;
  kind: SopTransitionKind;
  turn: number;
}

/**
 * 승인 요청의 상태 · 닫은 까닭 · 처리 결과 · 결정할 수 있는 역할. 정본은 `CLE-SOP-APPROVAL-DATA` 「상태」다.
 * 절차집 승인(초안을 승인 버전으로 만드는 일)과 다른 승인이다.
 */
export const SOP_APPROVAL_STATUSES = [
  'pending',
  'approved',
  'rejected',
  'expired',
  'closed',
] as const;
export type SopApprovalStatus = (typeof SOP_APPROVAL_STATUSES)[number];

export const SOP_APPROVAL_CLOSE_REASONS = [
  'customer_cancelled',
  'version_changed',
  'session_ended',
  'execution_ended',
] as const;
export type SopApprovalCloseReason =
  (typeof SOP_APPROVAL_CLOSE_REASONS)[number];

export const SOP_APPROVAL_RESULTS = [
  'executed',
  'failed',
  'unknown',
  'not_run',
  'not_applied',
] as const;
export type SopApprovalResult = (typeof SOP_APPROVAL_RESULTS)[number];

export const SOP_APPROVER_ROLES = ['editor', 'admin'] as const;
export type SopApproverRole = (typeof SOP_APPROVER_ROLES)[number];

/** 담당자의 결정이나 시한 만료. 고객이 카드에서 고르는 {@link SopCardDecision} 과 다르다. */
export type SopApprovalDecision = 'approved' | 'rejected' | 'expired';

/** 고객이 확인 카드에서 고르는 것 */
export type SopCardDecision = 'confirm' | 'modify' | 'cancel';

/**
 * 요청 건이 만든 승인 요청의 사본. 정본은 승인 요청 행이고 노드 출력의 `cases[].approval` 과 진행 안내에 쓴다.
 * 근거: `CLE-SOP-APPROVAL` 「넘김과 노드 출력」.
 */
export interface SopCaseApproval {
  approvalRequestId: string;
  status: SopApprovalStatus;
  /** 고객이 확정한 시각(ISO). 먼저 확정한 순서를 정하고 진행 상황 안내에 쓴다. */
  requestedAt: string;
  /** 담당자가 결정한 시각(ISO). 결정하지 않았으면 null */
  decidedAt: string | null;
  /** 처리 결과. 아직 없으면 뺀다. */
  result?: SopApprovalResult;
}

/** 처리 넘김 사유. 정본은 `CLE-SOP-TURN-HITL` 「사유」다. */
export type SopHandoffReason =
  | 'customer_request'
  | 'unavailable'
  | 'approval_required'
  | 'validation_failed'
  | 'tool_failed'
  | 'limit';

export type SopAutomationLevel = 'auto' | 'confirm' | 'approve';

interface SopActionParamBase {
  source: SopValueSource;
  /** 표시 이름. 계약 입력 필드 이름이다. */
  label: string;
  /** AI 가 만든 값(`llm-composed` · `user-classified`)인가 */
  aiGenerated: boolean;
  /** 의미 검증에서 떨어진 글 */
  needsReview: boolean;
}

/** 고객 화면(확인 카드)과 LLM 입력(카드 요약 · 의도 판정)에 싣는 action 값 하나 */
export type SopShownActionParam = SopActionParamBase & SopVisibleMark;

/** 보류 action 의 값 하나. 내부용 값은 보류 action 에만 두고 실행은 그 값으로 한다. */
export type SopPendingActionParam = (
  SopShownActionParam | (SopActionParamBase & SopInternalMark)
) &
  SopResponseMark;

/** 의미 검증 · 의도 부합 검증 결과 */
export interface SopActionCheck {
  kind: 'semantic' | 'intent';
  target: string;
  verdict: 'true' | 'false' | 'undecidable';
  reason: string;
}

/** 확인 카드로 보여 준 보류 action. 정본은 `CLE-SOP-TURN-HITL-CARD` 「보류 action」이다. */
export interface SopPendingAction {
  id: string;
  procedureId: string;
  toolContractId: string;
  effect: 'read' | 'create' | 'update' | 'delete';
  params: Record<string, SopPendingActionParam>;
  level: Exclude<SopAutomationLevel, 'auto'>;
  /** 수준을 올린 이유. 올리지 않았으면 null */
  raisedBy: string | null;
  version: number;
  checks: SopActionCheck[];
  /** 카드 요약. 요약 호출이 실패하면 null 이고 `summaryMissing` 이 참이다. */
  summary: string | null;
  summaryMissing: boolean;
  /** 대상 키. 쓰기 action 의 `idempotencyKey` 값들 */
  targetKey: string[];
  /**
   * 계약이 부르는 외부 API 이름(`서비스 연산`). 처리 넘김 출력의 `pendingAction.api` 로 나간다. 이 필드를 더하기 전에
   * 저장한 상태에는 없다.
   */
  api?: string | null;
}

/** 실행한 action 기록 */
export interface SopActionRecord {
  procedureId: string;
  toolContractId: string;
  effect: 'read' | 'create' | 'update' | 'delete';
  ok: boolean;
  replayed: boolean;
  errorClass?: string;
  code?: string;
  /** 출력 매핑으로 요청 건에 넣은 값 이름 */
  outputNames: string[];
  pendingActionId: string | null;
  turn: number;
  /** 결과 확인 조회로 성공을 확인했는가 */
  confirmedByOutcomeCheck?: boolean;
  /**
   * 이 기록을 만든 실행기 호출의 턴 안 순번. `turn` 과 함께 같은 턴 `tool_call` 추적 이벤트의 `callId` 를 가리킨다
   * (`sopToolCallId`). 아래 셋은 노드 출력의 `actions[]` 로 나가고(CLE-NODE-SOP-OUTPUT 「출력 케이스」), 이 필드들을
   * 더하기 전에 저장한 상태에는 없다.
   */
  callSeq?: number;
  /** 계약이 부르는 외부 API 이름(`서비스 연산`) */
  api?: string | null;
  /** 실행기가 모의 응답을 돌려줬는가(dry-run) */
  mocked?: boolean;
}

/** 넘김 결과에 실을 사실 */
export interface SopCaseHandoff {
  reason: SopHandoffReason;
  detail: Record<string, unknown>;
}

/** 요청 건. 정본은 `CLE-SOP-TURN-CASE` 「요청 건」이다. */
export interface SopCase {
  id: string;
  concept: string;
  dependsOn: string | null;
  /**
   * 요청 건을 연 메시지. `discarded` 는 실행기가 거절했거나 의미 검증에서 떨어져 버린 필요 값과 고객이 확인 카드에서
   * 비우거나 고친 필요 값의 이름이다. 메시지는 바뀌지 않아 다시 읽으면 그 값이 또 나오므로 다음 턴부터 이 이름의 값은
   * `origin` 에서 추출하거나 분류하지 않는다. 목록에서 고르기는 막지 않는다.
   */
  origin: { turn: number; text: string; discarded?: string[] };
  procedureId: string | null;
  completedProcedureId: string | null;
  /** 고객이 선택지에서 직접 고른 절차 */
  requested: string | null;
  /** 고객이 말로 고른 처리 방법(절차) */
  stated: string | null;
  values: Record<string, SopCaseValue>;
  path: SopCasePathStep[];
  status: SopCaseStatus;
  counters: {
    reentries: number;
    /** 지금 절차에서 필요 값마다 물은 수. 처음 묻기도 센다. 절차를 옮기면 지운다. */
    reasks: Record<string, number>;
    retries: number;
    /** 보류 action ID 를 만들 때 쓰는 순번 */
    actionSeq: number;
  };
  /** 되묻는 값 목록. 비어 있으면 무엇을 원하는지 되묻는 중이다. */
  asking: { needs: SopAskingNeed[] } | null;
  pendingChoice: {
    options: string[];
    excluded: string[];
    version: number;
  } | null;
  pendingAction: SopPendingAction | null;
  /** 마지막으로 만든 승인 요청. 만든 적이 없으면 없다. */
  approval?: SopCaseApproval | null;
  actions: SopActionRecord[];
  handoff: SopCaseHandoff | null;
  /** 대기열에 넣은 턴과 이유. 올리면 지운다. */
  queued?: { turn: number; reason: 'active_limit' | 'depends_on' } | null;
  /** 기다리는 잠금 */
  waitingLock?: SopLockKey | null;
}

export interface SopLockKey {
  classId: string;
  value: string;
}

export interface SopLock extends SopLockKey {
  caseId: string;
}

export interface SopHistoryEntry {
  role: 'customer' | 'agent';
  text: string;
  /** 확인 카드 · 선택지 응답을 한 줄로 적은 항목이면 그 입력 종류. 고객 메시지면 없다. */
  input?: 'confirmation' | 'choice';
}

/** 다음 체크포인트에 들어갈 runner 상태. 정본은 `CLE-SOP-TURN-RESIL` 「저장하는 것」이다. */
export interface SopRunnerState {
  lastVersion: number | null;
  cases: SopCase[];
  locks: SopLock[];
  counters: {
    turns: number;
    sessionLlmCalls: number;
    /** 요청 건 ID 순번. 재처리해도 같은 ID 를 얻게 상태에 둔다. */
    caseSeq: number;
    /** `turns` 가운데 담당자의 결정을 반영한 턴 수. 최대 턴에서 뺀다. 이 필드를 더하기 전에 저장한 상태에는 없다. */
    approvalTurns?: number;
  };
  history: SopHistoryEntry[];
  pendingInput: 'message' | 'confirmation' | 'choice' | null;
  /**
   * 한 번 되물은 범위 밖 문의의 원문. 다음 턴도 범위 밖 문의면 이 글과 이어 넘긴다. 노드가 `out_of_scope` 포트를 쓸
   * 때만 있다. 근거: `CLE-SOP-TURN-CASE` 「범위 밖 문의」.
   */
  outOfScopeMessage?: string;
}

/** 고객 입력. 정본은 `CLE-SOP-TURN-RESIL` 「턴 함수」다. */
export type SopTurnInput =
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
      /** 고객 메시지 없이 담당자의 결정이나 시한 만료를 반영한다. 근거: `CLE-SOP-APPROVAL` 「결정 턴」. */
      kind: 'approval';
      approvalRequestId: string;
      decision: SopApprovalDecision;
      /** 거절할 때 담당자가 고객에게 전할 글. 고치지 않고 응답에 싣는다. */
      customerMessage?: string;
    };

/** 턴 결과. 정본은 `CLE-SOP-TURN` 「턴 결과」다. */
export type SopTurnOutcome =
  | 'handoff'
  | 'awaiting_confirm'
  | 'awaiting_choice'
  | 'asking'
  | 'awaiting_approval'
  | 'blocked_on_lock'
  | 'completed'
  | 'answered'
  | 'user_ended'
  | 'max_turns'
  | 'out_of_scope'
  | 'error';

/** 우선순위 순의 턴 결과(높은 것부터) */
export const SOP_OUTCOME_PRIORITY: readonly SopTurnOutcome[] = [
  'handoff',
  'awaiting_confirm',
  'awaiting_choice',
  'asking',
  'awaiting_approval',
  'blocked_on_lock',
  'completed',
  'answered',
];

/** 한도. 정본은 `CLE-SOP-TURN-RESIL` 「한도」다. */
export interface SopRunnerLimits {
  maxTransitionsPerTurn: number;
  maxLlmCallsPerTurn: number;
  maxReentries: number;
  maxReasks: number;
  maxActiveCases: number;
  /** 0 은 제한 없음 */
  maxTurns: number;
  /** null 은 제한 없음 */
  maxLlmCallsPerSession: number | null;
  toolTimeoutSec: number;
  candidateClassifyLimit: number;
  relationMaxHops: number;
  historyMessages: number;
}

/** 턴 맥락. 정본은 `CLE-SOP-TURN-RESIL` 「턴 맥락」이다. 체크포인트에서 꺼내지 않고 턴마다 다시 넣는다. */
export interface SopTurnContext {
  nodeId: string;
  nodeExecutionId: string;
  workflowId: string;
  executionId: string;
  /** 부른 실행의 재귀 깊이. 워크플로우 바인딩이 만드는 자식 실행은 이 값에 1 을 더한다. */
  recursionDepth: number;
  workspaceId: string;
  dryRun: boolean;
  /** 엔진이 넘긴 노드 취소 신호. 지금은 넘기는 쪽이 없다. */
  signal?: AbortSignal;
  principal: SopPrincipal | null;
  connections: SopConnections;
  /** 노드가 이름표마다 고른 워크플로우의 ID. 연결 맵처럼 턴마다 다시 읽고 체크포인트에 넣지 않는다. */
  workflows: Readonly<Record<string, string>>;
  /** 노드가 고른 지식 저장소와 점수 하한. 고르지 않았으면 null 이다. 턴마다 다시 읽고 체크포인트에 넣지 않는다. */
  knowledgeBase: SopKnowledgeBaseChoice | null;
  limits?: Partial<SopRunnerLimits>;
  /**
   * 엔진이 트리거 identity 의 검증 결과 필드만 복사해 넘긴 값. `turn_start` 추적에만 싣고 권한 판단에는 쓰지 않는다
   * (CLE-NODE-SOP-EXEC 「턴 맥락」).
   */
  identity?: Record<string, unknown> | null;
  /**
   * 노드가 `out_of_scope` 포트를 쓰는가. 설정을 켰고 그 포트가 다음 노드에 이어진 때만 참이다. 참이 아니면 범위 밖
   * 문의가 이어져도 전처럼 되묻는다(`CLE-SOP-TURN-CASE` 「범위 밖 문의」).
   */
  outOfScopeAllowed?: boolean;
  /**
   * 노드가 승인 대기를 켰으면 그 설정. 없으면 승인 수준의 action 을 `approval_required` 로 넘긴다. 시나리오와 골든셋은
   * 넣지 않는다(`CLE-SOP-APPROVAL` 「노드 설정」).
   */
  approvalWait?: SopApprovalWaitConfig;
}

/** 승인 대기 설정. 승인 요청에 저장하고 뒤에 노드 설정이 바뀌어도 고치지 않는다. */
export interface SopApprovalWaitConfig {
  timeoutHours: number;
  approverRole: SopApproverRole;
}

/** 담당자에게 보일 action 사본의 입력 하나. 내부용 값도 담는다. */
export interface SopApprovalActionParam {
  name: string;
  /** 표시 이름 */
  label: string;
  value: unknown;
  source: SopValueSource;
  internal: boolean;
}

/** 승인 요청의 `action` 컬럼에 저장하는 사본. 정본은 `CLE-SOP-APPROVAL-DATA` 「`sop_approval_request`」다. */
export interface SopApprovalActionCopy {
  procedureId: string;
  procedureLabel: string;
  toolContractId: string;
  toolLabel: string;
  effect: 'read' | 'create' | 'update' | 'delete';
  /** 계약이 부르는 외부 API 이름(`서비스 연산`) */
  api: string | null;
  params: SopApprovalActionParam[];
  checks: SopActionCheck[];
}

/** 이 턴에 만든 승인 요청. 노드가 재개 체크포인트와 같은 트랜잭션에서 저장한다. */
export interface SopApprovalRequested {
  approvalRequestId: string;
  caseId: string;
  actionId: string;
  bookId: string;
  bookVersion: number;
  action: SopApprovalActionCopy;
  approverRole: SopApproverRole;
  timeoutHours: number;
}

/** 이 턴이 대화에 반영한 결정이나 만료. 거절과 만료는 `result` 가 null 이다. */
export interface SopApprovalSettled {
  approvalRequestId: string;
  result: Extract<
    SopApprovalResult,
    'executed' | 'failed' | 'unknown' | 'not_run'
  > | null;
}

/** 턴이 승인 요청에 남길 것. `error` 로 끝난 턴에서는 `settled` 만 저장한다. */
export interface SopTurnApprovals {
  requested: SopApprovalRequested[];
  settled: SopApprovalSettled[];
}

/** 확인 카드. 노드가 확인 카드 대기로 내보낸다. */
export interface SopConfirmCard {
  caseId: string;
  actionId: string;
  version: number;
  procedureId: string;
  procedureLabel: string;
  toolContractId: string;
  effect: 'read' | 'create' | 'update' | 'delete';
  level: 'confirm' | 'approve';
  raisedBy: string | null;
  params: Record<string, SopShownActionParam>;
  summary: string | null;
  summaryMissing: boolean;
  /** 코드가 만든 항목 줄 */
  lines: string[];
  /** 받는 응답. 없으면 셋 다 받는다. 담당자의 결정을 기다리는 카드는 취소만 받는다. */
  allowedDecisions?: SopCardDecision[];
}

export interface SopChoicePrompt {
  caseId: string;
  options: { procedureId: string; label: string }[];
}

/** 되묻는 값 하나와 그 값에 함께 보여 준 목록. 정본은 `CLE-SOP-TURN-VALID` 「함께 묻기」다. */
export interface SopAskingNeed {
  need: string;
  offered?: unknown[];
}

export interface SopAskingPrompt {
  caseId: string;
  /** null 이면 무엇을 원하는지 묻는다. */
  need: string | null;
  description: string | null;
  offered?: unknown[];
}

/** 고객에게 보낼 응답 */
export interface SopReply {
  text: string;
  cards: SopConfirmCard[];
  choices: SopChoicePrompt[];
  asking: SopAskingPrompt[];
}

/** 처리 넘김 결과. 정본은 `CLE-SOP-TURN-HITL` 「넘김 결과」다. */
export interface SopHandoffResult {
  reason: SopHandoffReason;
  caseId: string;
  cases: SopCase[];
  values: Record<string, SopCaseValue>;
  pendingAction: SopPendingAction | null;
  detail: Record<string, unknown>;
}

export type SopLlmErrorKind =
  | 'quota'
  | 'rate_limit'
  | 'auth'
  | 'unavailable'
  | 'timeout'
  | 'invalid_request'
  | 'empty_reply';
