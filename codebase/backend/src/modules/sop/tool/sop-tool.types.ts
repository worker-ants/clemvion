/**
 * SOP 도구 실행기의 입력과 결과. 정본은 NERV `CLE-SOP-TOOL-IFACE` 「호출 인터페이스」다.
 *
 * runner(SOP 턴 처리)가 이 타입으로 실행기를 부른다. runner 쪽에 아직 같은 타입이 없어서 실행기 모듈에 둔다.
 */

/**
 * 인자 값의 출처 태그. 뜻은 NERV `CLE-SOP-TURN-VALID` 「값 출처 태그」가 정한다.
 * 참조 필드는 `user` · `api` · `previous-output` 만 받는다(`CLE-SOP-TOOL-STEPS` 「참조 필드의 출처」).
 */
export type SopValueSource =
  | 'user'
  | 'user-classified'
  | 'api'
  | 'previous-output'
  | 'llm-composed'
  | 'default';

/** 바인딩이 고를 수 있는 연결의 서비스 유형. */
export type SopConnectionService = 'cafe24' | 'makeshop' | 'http';

export interface SopToolConnection {
  integrationId: string;
  /** 노드 설정 값이 표현식이었는가. 개인 통합 사용 판정에 넘긴다. */
  fromExpression: boolean;
  /** Cafe24 연결에만 있는 쇼핑몰 ID. 회원 ID 출처 확인(`principalSourceMismatch`)이 쓴다. */
  mallId?: string;
}

export interface SopPrincipal {
  userId: string;
  /** 회원 ID 가 속한 쇼핑몰. 트리거 출력 `identity.source` 그대로다. 회원 ID 출처 확인(`principalSourceMismatch`)이 쓴다. */
  source: { service: 'cafe24'; mallId: string } | null;
}

/** runner 가 보류 action 마다 만드는 실행 키. 구성은 NERV `CLE-SOP-TURN-RESIL` 「실행 키」가 정한다. */
export interface SopActionKey {
  executionId: string;
  nodeId: string;
  caseId: string;
  pendingActionId: string;
}

export interface SopToolArg {
  value: unknown;
  source: SopValueSource;
}

export interface SopToolCall {
  workspaceId: string;
  bookVersionId: string;
  contractId: string;
  args: Record<string, SopToolArg>;
  principal: SopPrincipal | null;
  connections: Partial<Record<SopConnectionService, SopToolConnection>>;
  dryRun: boolean;
  /** 도구 호출 시한으로 만든 신호. 중단 이유가 `TimeoutError` 면 시한이다. */
  signal: AbortSignal;
  /** 쓰기 계약이면 꼭 있어야 한다. 읽기 계약에서는 쓰지 않는다. */
  actionKey?: SopActionKey;
  /** action 의 `idempotencyKey` 가 가리키는 필요 값. 호출 기록의 잠금 키가 되어 대상 잠금이 쓴다. */
  targetKey?: string[];
  nodeExecutionId: string;
  workflowId: string;
  nodeId: string;
}

export type SopErrorClass =
  | 'not_found'
  | 'invalid_input'
  | 'rejected'
  | 'auth'
  | 'unavailable'
  | 'unknown_outcome'
  | 'output_mismatch';

export type SopToolEffect = 'read' | 'create' | 'update' | 'delete';

export type SopCallPurpose = 'owner_check' | 'state_check' | 'main';

/** 결과의 외부 호출 기록 한 줄(`CLE-SOP-TOOL-IFACE` 「외부 호출 기록」). */
export interface SopToolCallRecord {
  purpose: SopCallPurpose;
  contractId: string;
  service: SopConnectionService;
  /** operation ID. HTTP 는 메서드와 경로 템플릿(`GET /orders/{orderNo}`)이다. */
  operation: string;
  outcome: 'response' | 'mocked' | 'failed';
  status?: number;
  code?: string;
  durationMs: number;
}

export interface SopToolOwner {
  required: boolean;
  method: 'path' | 'check' | null;
  result: 'matched' | 'mismatched' | 'no_principal' | null;
}

export interface SopToolSuccess {
  ok: true;
  output: Record<string, unknown>;
  replayed: boolean;
  droppedRows: number;
}

export interface SopToolFailure {
  ok: false;
  errorClass: SopErrorClass;
  code: string;
  message: string;
  sourceCode?: string;
  retryAfterMs?: number;
}

export interface SopToolResultCommon {
  effect: SopToolEffect;
  owner: SopToolOwner;
  /** 주 호출을 모의 응답으로 대신했는가. dry-run 실행이어도 실제로 보낸 읽기 호출은 false 다(`CLE-SOP-TOOL-IFACE` 「결과」). */
  dryRun: boolean;
  durationMs: number;
  calls: SopToolCallRecord[];
}

export type SopToolResult = (SopToolSuccess | SopToolFailure) &
  SopToolResultCommon;
