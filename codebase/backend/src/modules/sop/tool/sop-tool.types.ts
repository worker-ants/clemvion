/**
 * SOP 도구 실행기의 입력과 결과. 정본은 NERV `CLE-SOP-TOOL-IFACE` 「호출 인터페이스」다.
 *
 * runner(SOP 턴 처리)가 이 타입으로 실행기를 부른다. 연결 서비스 유형 · 연결 · principal · 지식 저장소 선택의 정본은
 * `../sop-connections` 다.
 */
import type { ProcedureBookBinding } from '../book';
import type {
  SopConnections,
  SopKnowledgeBaseChoice,
  SopPrincipal,
} from '../sop-connections';

export type { SopPrincipal };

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
  /**
   * 읽기 계약의 응답에서 읽은 값인가. 고객이 적은 값이 조회로 확인돼 출처가 `api` 가 된 것에는 없다. 이메일 바인딩의 받는
   * 주소는 이 표시가 있는 `api` 값만 쓴다.
   */
  readFromResponse?: true;
}

export interface SopToolCall {
  workspaceId: string;
  bookVersionId: string;
  contractId: string;
  args: Record<string, SopToolArg>;
  principal: SopPrincipal | null;
  connections: SopConnections;
  /** 노드가 이름표마다 고른 워크플로우의 ID. 고르지 않은 이름표는 없다. */
  workflows: Readonly<Record<string, string>>;
  /** 저장소를 고르지 않은 노드는 null 이다. */
  knowledgeBase: SopKnowledgeBaseChoice | null;
  dryRun: boolean;
  /** 도구 호출 시한으로 만든 신호. 중단 이유가 `TimeoutError` 면 시한이다. */
  signal: AbortSignal;
  /** 쓰기 계약이면 꼭 있어야 한다. 읽기 계약에서는 쓰지 않는다. */
  actionKey?: SopActionKey;
  /** action 의 `idempotencyKey` 가 가리키는 필요 값. 호출 기록의 잠금 키가 되어 대상 잠금이 쓴다. */
  targetKey?: string[];
  nodeExecutionId: string;
  /** 부른 실행. 워크플로우 바인딩이 만드는 자식 실행의 부모다. */
  executionId: string;
  /** 부른 실행의 재귀 깊이. */
  recursionDepth: number;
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
  service: ProcedureBookBinding['service'];
  /** operation ID. HTTP 는 메서드와 경로 템플릿(`GET /orders/{orderNo}`), 워크플로우는 이름표다. */
  operation: string;
  outcome: 'response' | 'mocked' | 'failed';
  status?: number;
  code?: string;
  /** MCP 응답에서 읽지 않은 content 의 종류마다 개수. 내용은 남기지 않는다. */
  droppedContent?: Record<string, number>;
  /** 워크플로우 바인딩이 만든 자식 실행의 ID. 자식을 만들지 않았으면 없다. */
  childExecutionId?: string;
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
