import {
  ToolCall,
  ToolDef,
} from '../../../../modules/llm/interfaces/llm-client.interface';
import type { McpDiagnosticError, McpServerSummary } from './mcp-diagnostics';
import type { PresentationPayload } from '../../../../shared/conversation-thread/conversation-thread.types';
import type { ExecutionLookupScope } from '../../../../modules/integrations/execution-lookup-scope';

/**
 * AgentToolProvider — AI Agent 노드가 LLM 에 노출하는 "핸들러 내부 실행형" tool 의
 * 추상화. 외부 워크플로 노드를 호출하는 `tool_<nodeId>` 메커니즘과 달리, 핸들러가
 * tool_use 응답을 intercept 해서 직접 결과를 만들어 다음 LLM turn 에 주입한다.
 *
 * 현재 구현체:
 *  - {@link KbToolProvider} — `kb_<sanitizedKbId>` tool 로 KB 검색을 노출
 *  - {@link McpToolProvider} — `mcp_<sid>__<name>` tool 로 MCP 서버 도구 노출
 *
 * 추가 후보 (follow-up): workspace 변수 조회, 외부 vector store 등.
 */
export interface AgentToolProvider {
  /** Provider 식별자 — 로깅/디버깅용. tool name prefix 와 별개. */
  readonly key: string;

  /**
   * LLM 응답의 tool_call name 이 이 provider 가 처리할 대상인지 판단.
   * 일반적으로 `name.startsWith('<prefix>_')` 형태.
   */
  matches(toolName: string): boolean;

  /**
   * 노드 config 와 실행 컨텍스트로부터 LLM 에 노출할 ToolDef 배열을 생성.
   * 빈 배열 반환 시 이 provider 의 tool 은 LLM 에 노출되지 않는다.
   */
  buildTools(ctx: ProviderBuildCtx): Promise<ToolDef[]>;

  /**
   * LLM 이 호출한 tool_use 를 실행해 다음 turn 에 넘길 tool_result 메시지를 만든다.
   * `matches(call.name) === false` 일 때는 호출되지 않는다.
   */
  execute(call: ToolCall, ctx: ProviderExecCtx): Promise<AgentToolResult>;

  /**
   * 노드 실행이 끝났을 때 (또는 multi-turn `waiting_for_input` 으로 일시중단될 때)
   * provider 가 보유한 외부 자원(MCP 세션, 임시 파일 등) 을 정리하는 hook.
   *
   * 핸들러는 single-turn `execute` 의 finally, multi-turn 의 매 turn 종료 지점
   * (waiting_for_input · ended · error) 마다 모든 provider 의 cleanup 을 호출한다.
   * 호출은 `executionId` 단위이며, 같은 execution 내에서 여러 번 호출되어도
   * 안전(idempotent)해야 한다. 자원이 없는 provider 는 구현 생략 가능 (optional).
   */
  cleanup?(ctx: ProviderCleanupCtx): Promise<void>;
}

export interface ProviderBuildCtx {
  /** AI Agent 노드 config 또는 multi-turn resume state. */
  config: Record<string, unknown>;
  workspaceId: string;
  /**
   * 지금 실행 중인 AI 에이전트 노드 ID. 통합을 쓰는 프로바이더가 실행 시점 조회 인자(`use.nodeId`)로 넘긴다. 첫 턴은
   * `context.nodeId`, 재개 · 재시도 턴은 재구성한 상태의 `nodeId` 다. 없으면 워크플로우 작성자를 알 수 없어 개인 통합은
   * 거절된다(CLE-NODE-INT-COMMON 「IntegrationsService API (실행 엔진용)」). 서버의 표현식 여부는
   * {@link ProviderBuildCtx.mcpServerFromExpression} 에 있다.
   */
  nodeId?: string | null;
  /**
   * `config.mcpServers` 와 같은 위치의 표현식 여부. i 번째 값이 i 번째 서버의 통합 참조가 평가 전 원본에서 표현식이었는지다.
   * 핸들러가 `markMcpServerRefOrigins` 로 정하고 재개 · 재시도 턴은 상태에서 이어 받는다(CLE-EXEC-STATE 「보존 예외
   * `_resumeCheckpoint`」). 프로바이더는 `mcpServerUseAt` 로 이 배열만 읽고 서버 항목의 키는 읽지 않는다. 없거나 길이가
   * 서버 수와 다르면 모든 서버를 표현식으로 본다.
   */
  mcpServerFromExpression?: readonly boolean[];
  /**
   * 외부 자원 캐싱 단위. `executionId` 가 같은 buildTools/execute 호출은 같은
   * 노드 실행에 속한다 — provider 는 이 키로 세션 등을 캐시해 한 노드 실행 내에서
   * 외부 connect 가 1회만 일어나도록 보장한다 (spec/5-system/11-mcp-client.md §4.3).
   */
  executionId?: string;
  /**
   * MCP build 결과 누적 슬롯 — provider 가 serverSummary entry 1건을 push 하면
   * 핸들러가 `meta.mcpDiagnostics.serverSummaries` 로 emit 한다. 핸들러가 array 를
   * 소유·관리하므로 provider 는 push 만. spec/5-system/11-mcp-client.md §6.2.
   * 미주입 (undefined) 시 provider 는 silently no-op — 진단 비활성 환경 호환.
   */
  mcpDiagnostics?: McpServerSummary[];
  /**
   * MCP build 단계의 격리된 실패 누적 슬롯 — provider 가 connect/list/timeout
   * 실패를 granular 코드(`MCP_TIMEOUT`/`MCP_CONNECT_FAILED`/`MCP_LIST_FAILED`)와
   * phase 로 push 하면 핸들러가 `meta.mcpDiagnostics.errors[]` 로 emit 한다.
   * `mcpDiagnostics` (serverSummaries) 와 대칭 — 핸들러가 소유, 미주입 시 no-op.
   * spec/5-system/11-mcp-client.md §6.2 / §8.1-8.2.
   */
  mcpDiagnosticErrors?: McpDiagnosticError[];
  /**
   * 이번 도구 목록 만들기(한 턴)의 통합 조회 범위. 실행기가 `buildTools` 호출마다 하나 만들어 모든 프로바이더에 같은 것을
   * 넘긴다. 같은 서버 항목을 프로바이더마다 조회해도 통합 행 · 판정 사실은 한 번만 읽고 거절 로그도 한 번만 남는다
   * (NERV Task `CLE-T-92RQWB`). 다음 턴으로 넘기지 않으므로 통합 · 멤버십 변경은 다음 턴에 반영된다. 없으면 조회마다
   * 새로 읽는다.
   */
  integrationLookupScope?: ExecutionLookupScope;
}

export interface ProviderExecCtx {
  config: Record<string, unknown>;
  workspaceId: string;
  /** {@link ProviderBuildCtx.executionId} 와 동일 단위. */
  executionId?: string;
  /**
   * 호출이 발생한 NodeExecution 의 id — provider 가
   * `IntegrationsService.logUsage` 등으로 사용 활동을 기록할 때 사용한다.
   * Multi-turn waiting/resume 사이의 호출들은 다른 nodeExecutionId 를 갖는다.
   */
  nodeExecutionId?: string;
  /** logUsage 외래키. nodeExecutionId 와 한 묶음으로 흐름을 따라간다. */
  workflowId?: string;
  /**
   * dry-run 재실행(`variables.__dryRun === true`) 여부. 근거: [재실행](CLE-EXEC-RERUN)
   * 의 dry-run 절.
   *
   * MCP 계열 provider 는 이 값이 `true` 면 부수효과가 있는 호출을 외부로 보내지 않고
   * `buildDryRunMockedToolResult`(dry-run-tool-result.ts) 모의 응답을 돌려준다.
   * 외부 MCP 서버의 `tools/call` 은 판정할 수 없어 늘 모의 처리한다. Cafe24 ·
   * MakeShop 브리지는 통합 operation 실행 층의 `shouldMock` 으로 통합 노드와 같은
   * 판정을 쓴다(규칙은 `isDryRunMockedOperation` doc).
   * 읽기 전용인 kb_* · render_* 는 보지 않는다.
   */
  dryRun?: boolean;
  /**
   * 노드 취소 신호. 단일 턴은 `context.abortSignal`, 멀티턴 재개 턴은
   * `ResumableMessageOptions.signal` 이다(재개 턴에는 지금 신호를 만드는 곳이 없다).
   *
   * Cafe24 · MakeShop 브리지가 통합 operation 실행 층에 넘기고 API 클라이언트가 진행 중인
   * 요청과 요청 한도 대기를 끊는다. 취소로 끊긴 호출은 `AbortError` 를 다시 던지고 핸들러가
   * 엔진까지 넘긴다([노드 취소](CLE-EXEC-CANCEL#노드-핸들러-의무) 규칙 3). 다른 provider 는 보지 않는다.
   */
  signal?: AbortSignal;
}

export interface ProviderCleanupCtx {
  /** 정리할 자원의 scope key. `undefined` 이면 provider 의 모든 자원 정리. */
  executionId?: string;
}

/**
 * Provider.execute 결과. `content` 는 LLM 에 그대로 전달되는 tool_result 메시지의
 * content (대부분 JSON 문자열). `*Delta` 필드는 핸들러가 노드 meta 에 누적할
 * 부수 정보 — provider 가 직접 핸들러 상태를 변경하지 않도록 분리한다.
 */
export interface AgentToolResult {
  toolCallId: string;
  content: string;
  /**
   * 디버깅 UI 의 success / error 배지 출처. 미지정 시 `'success'` 로 간주.
   * provider 는 LLM 에 넘길 content 에 에러 컨텍스트를 담으면서도 별도 status
   * 로 실패임을 표시할 수 있다. 핸들러가 provider.execute 의 throw 를 캐치한
   * 경우에도 이 필드가 `'error'` 로 채워진다.
   */
  status?: 'success' | 'error';
  /** 사용자에게 보여줄 사람-읽는 에러 메시지. WS 이벤트 / turnDebug.toolCalls
   *  에 그대로 전달돼 인스펙터에서 빨간 배지로 노출. */
  error?: string;
  /** `meta.ragSources` 에 push 할 항목들. */
  ragSourcesDelta?: unknown[];
  /** `meta.ragDiagnostics` 누적용 — kbId 단위 검색 1회 기록. */
  ragDiagnosticsDelta?: KbSearchDiagnostic;
  /**
   * `meta.mcpDiagnostics.errors[]` 누적용 — call-phase(`tools/call`/`resources/read`/
   * `prompts/get` 등) 서버측 실패 1건. provider 가 서버 RPC 실패 시 set 하면 핸들러가
   * choke point 에서 accumulator.errors 로 push 한다. build-phase errors[](ctx 경유
   * push)와 대칭. INVALID_TOOL_ARGUMENTS·MCP_UNKNOWN_TOOL 등 client-side 실패는
   * set 하지 않는다(서버 실패 아님). spec/5-system/11-mcp-client.md §6.2 / §8.1.
   */
  mcpErrorDelta?: McpDiagnosticError;
  /**
   * `render_*` display-only 도구가 성공한 경우에만 set. handler 가 이 페이로드를
   * 현재 `ai_assistant` turn 의 top-level `presentations[]` 에 push 한다.
   * SoT: spec/4-nodes/3-ai/1-ai-agent.md §7.10.
   */
  presentationPayload?: PresentationPayload;
  /**
   * `render_form` (interactive) 도구가 호출된 경우에만 set. handler 가 이 신호를
   * 받아 multi-turn `waiting_for_input` (interactionType: 'ai_form_render') 으로
   * 전환하고, 사용자 제출 시 `tool_result` content 에 제출 데이터를 채워 LLM 을
   * 재호출한다. SoT: spec/4-nodes/3-ai/1-ai-agent.md §6.1.d.ii / §6.2 step 2.
   */
  blockingFormRender?: BlockingFormRenderSignal;
  /**
   * Schema 위반·1MB cap 초과 등으로 silent drop 된 시도 trace —
   * `meta.presentationSchemaViolations[]` 에 누적된다.
   * SoT: spec/4-nodes/3-ai/1-ai-agent.md §4.1 "Schema 위반 처리".
   */
  presentationSchemaViolation?: PresentationSchemaViolation;
  /**
   * `render_*` 호출의 메타 trace — `meta.presentationCalls[]` 에 push.
   * `presentationPayload` 또는 `presentationSchemaViolation` 가 set 일 때 함께 set.
   */
  presentationCall?: PresentationCallTrace;
}

/**
 * `render_form` blocking signal — handler 가 multi-turn waiting_for_input
 * (interactionType: 'ai_form_render') 으로 진입할 때 _resumeState 에 저장.
 * SoT: spec/4-nodes/3-ai/1-ai-agent.md §7.4 (`_resumeState.pendingFormToolCall`).
 */
export interface BlockingFormRenderSignal {
  toolCallId: string;
  /** Defaults overlay 적용 완료한 form 노드 config (`fields`/`title`/...). */
  formConfig: Record<string, unknown>;
}

/**
 * `meta.presentationSchemaViolations[]` 원소 — silent drop 된 render_* 시도의
 * 진단 정보. `presentationCalls[]` 의 `status: 'schema_violation'` 항목과
 * `toolCallId` 로 join 가능. SoT: spec/4-nodes/3-ai/1-ai-agent.md §7.10.
 */
export interface PresentationSchemaViolation {
  toolName: string;
  toolCallId: string;
  issues: string[];
  attempts: number;
}

/**
 * `meta.presentationCalls[]` 원소 — render_* 호출의 metric trace.
 * `presentationPayload` (display-only) 또는 `blockingFormRender` (form_pending)
 * 또는 `presentationSchemaViolation` (schema_violation) 가 set 일 때 함께 set.
 */
export interface PresentationCallTrace {
  toolName: string;
  toolCallId: string;
  status: 'rendered' | 'schema_violation' | 'dropped' | 'form_pending';
  bytes?: number;
}

export interface KbSearchDiagnostic {
  kbId: string;
  query: string;
  resultCount: number;
  /**
   * KB 가 검색 불가 상태(embedding_dimension NULL — 모델 변경 후 미재임베딩 /
   * 재임베딩 진행 중)라 사전 차단된 호출이면 true. 노드 진단의 `skipReason`
   * (`kb_unsearchable`) 산정에 쓰인다 (spec/5-system/9-rag-search.md §4.2).
   */
  unsearchable?: boolean;
  /** 임베딩이나 조회가 실패한 호출이면 true. 노드 진단의 `skipReason`(`search_failed`) 산정에 쓰인다. */
  failed?: boolean;
  /** 리랭킹 후처리 진단 — `rerank_mode ≠ off` 호출 시에만 포함. */
  rerank?: import('../../../../modules/knowledge-base/search/rerank.service').RerankDiagnostics;
}
