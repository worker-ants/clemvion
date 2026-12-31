import { z } from 'zod';
import type { ChatMessage } from '../../llm/interfaces/llm-client.interface';
import { CARRIED_OVER_FIELD } from '../../../nodes/core/first-turn-input';
import type { PresentationPayload } from '../../../shared/conversation-thread/conversation-thread.types';
import type { TurnDebugEntry } from '../../../shared/llm-tracing/llm-call-record';

/**
 * Multi-turn AI 노드(`ai_agent` / `information_extractor`)의 재개 상태 3종에 대한
 * 단일 형태 SoT.
 *
 * 엔진 전반에 흩어진 `x as Record<string, unknown>` / `as Record & { ... }`
 * 구조 단언을 아래 `z.infer` 타입으로 대체해 "재개 상태" 라는 도메인 의미를
 * 코드에 명시한다. **behavior-preserving** — 본 스키마는 런타임 경계에서
 * `parse`/`safeParse` 하지 **않는다**: §7.5 rehydration 은 부재/부분/미래-버전
 * checkpoint 에 대해 spec 이 규정한 graceful-reset(`RESUME_INCOMPATIBLE_STATE`)
 * 또는 기본값 보강으로 대응하는데, 여기에 zod 검증을 끼우면 "부분 checkpoint 를
 * 받아 기본값으로 복원" 하던 malformed 허용 semantics 가 "거부/coerce" 로 바뀌어
 * 행위가 달라진다. 따라서 스키마는 (a) allow-list 를 executable 하게 문서화하고
 * (b) `z.infer` 타입을 제공하며 (c) **단위 테스트에서만** `buildResumeCheckpoint`
 * 산출물의 allow-list drift(특히 credential 필드 유입)를 검증하는 oracle 로 쓰인다.
 *
 * 라이프사이클 구분 (spec/5-system/4-execution-engine.md §1.3, impl-prep I-8):
 * - `ResumeState`      — in-memory only. multi-turn 핸들러가 턴 간 보관하는 전체
 *                        상태(credential/context-binding 필드 포함). `toDownstreamValue`
 *                        가 DB 영속 전 제거.
 * - `ResumeCheckpoint` — DB 영속. `ResumeState` 의 **credential-strip 부분집합** +
 *                        `schemaVersion`. `expiresAt`(TTL)·`lastUserMessage` 없음.
 *                        park·매 turn 시 `NodeExecution.outputData._resumeCheckpoint`.
 * - `RetryState`       — DB 영속(+TTL). 동일 부분집합 + `expiresAt` + replay 메타
 *                        (`lastUserMessage`/`lastUserMessageSource`). retryable error
 *                        종결 시 `NodeExecution.outputData._retryState`.
 */

/**
 * credential-strip 부분집합 (impl-prep I-5 allow-list — spec §1.3 합집합).
 * `_resumeCheckpoint` 와 `_retryState` 가 공유하는 필드군: credential 을 담지 않는
 * runtime 값만. credential / context-binding 필드(`llmConfigId` / `workspaceId` /
 * `conditions` / `presentationTools` / `maxTurns` / `rawConfig` / `conversationThreadRef`
 * 등)는 **의도적으로 제외** — 재개 시 `node.config` 재평가로 재유도한다.
 *
 * `information_extractor` 고유 runtime state(`partialResult` / `collectionRetryCount`)를
 * 포함하는 합집합 — ai_agent 재구성에는 inert(기본값). 각 값은 `z.unknown()` 계열로
 * 넓게 둔다(런타임 검증 목적이 아니라 형태 문서화·타입 파생 목적).
 */
const credentialStripSubsetShape = {
  // M-7 enrich — `z.custom<T>()` 는 **런타임 validator 를 추가하지 않는다**(모든
  // 값 통과). 오직 `z.infer` 타입만 concrete domain 타입으로 sharpen 해 소비처의
  // `as ChatMessage[]` 류 domain 캐스트를 제거한다. §7.5 graceful-reset 의 "런타임
  // 미검증" 계약(#783)은 그대로 유지 — `z.array(z.custom<ChatMessage>())` 는 배열
  // 여부만 검사(기존 `z.array(z.unknown())` 와 동일 강도)하고 원소는 미검증.
  messages: z.array(z.custom<ChatMessage>()),
  turnCount: z.number(),
  totalInputTokens: z.number(),
  totalOutputTokens: z.number(),
  totalThinkingTokens: z.number(),
  toolCalls: z.number(),
  model: z.unknown(),
  temperature: z.unknown(),
  maxTokens: z.unknown(),
  knowledgeBases: z.array(z.unknown()),
  ragTopK: z.unknown(),
  ragThreshold: z.unknown(),
  ragSources: z.array(z.unknown()),
  mcpServers: z.array(z.unknown()),
  // `mcpServers` 와 같은 위치의 표현식 여부(i 번째 값이 i 번째 서버). 서버 항목 안에 싣지 않고 따로 둔다
  // (CLE-EXEC-STATE 「보존 예외 `_resumeCheckpoint`」, `mcp-server-ref-use.ts`). 이 규칙 전에 저장한 행에는 없다.
  mcpServerFromExpression: z.array(z.boolean()),
  // information_extractor 고유 runtime state (credential-free, spec §1.3 합집합).
  partialResult: z.record(z.string(), z.unknown()),
  collectionRetryCount: z.number(),
  // 앞 턴까지 모은 표시물(CLE-NODE-AGENT-OUTPUT-DEBUG 「멀티턴 표시물 모으기」). AI 에이전트만 싣는다.
  allPresentations: z.array(z.custom<PresentationPayload>()).optional(),
  // form 제출 대기 중이면 존재 (그 외 부재).
  pendingFormToolCall: z.record(z.string(), z.unknown()).optional(),
  // 이어받은 첫 턴을 돌리는 동안에만 있다(CLE-NODE-SOP-CARRY 「첫 턴」). SOP 에이전트와 AI 에이전트가 함께 쓴다.
  [CARRIED_OVER_FIELD]: z.boolean().optional(),
  // 노드가 마지막으로 이어받은 고객 메시지. 대화가 끝날 때까지 남는다.
  carriedMessage: z.object({ seq: z.number(), text: z.string() }).optional(),
  // 메모리 상태(CLE-AI-MEMORY). 셋 다 노드 설정에서 다시 만들 수 없는 값이고 있을 때만 싣는다(`multi-turn-settings.ts`).
  // `memoryScopeKey` 는 첫 턴에 정한 메모리 범위 키이고 `null` 이면 실행 하나로 범위를 좁힌다.
  memoryScopeKey: z.string().nullable().optional(),
  memoryState: z.object({ lastExtractionTurnSeq: z.number() }).optional(),
  contextInjection: z.unknown().optional(),
};

/**
 * SOP 에이전트 노드 고유 체크포인트 필드(CLE-NODE-SOP-EXEC 「재개 체크포인트」). `buildResumeCheckpoint` 는
 * `_resumeState` 에 `sopStateVersion` 이 있을 때만 싣는다. ai_agent · IE 체크포인트에는 없다.
 */
const sopCheckpointShape = {
  sopStateVersion: z.number().optional(),
  state: z.unknown().optional(),
  sessionId: z.string().optional(),
  tokens: z
    .object({
      input: z.number(),
      output: z.number(),
      total: z.number(),
      thinking: z.number(),
    })
    .optional(),
  turnDebugHistory: z.array(z.unknown()).optional(),
};

/**
 * `_resumeCheckpoint` — DB 영속 credential-strip 부분집합 + `schemaVersion`.
 * `buildResumeCheckpoint` 산출물의 **정확한 키 집합**을 기술한다(closed object) —
 * 단위 테스트가 `.strict()` 로 credential 필드 유입(allow-list drift)을 차단한다.
 * 소비처는 §7.5 rehydration 의 `schemaVersion` 가드 1곳뿐이라 closed 로 충분.
 */
export const resumeCheckpointSchema = z.object({
  schemaVersion: z.number(),
  ...credentialStripSubsetShape,
  ...sopCheckpointShape,
});
export type ResumeCheckpoint = z.infer<typeof resumeCheckpointSchema>;

/** `_retryState` 에 실패한 노드 실행 행의 ID 를 싣는 키 */
export const RETRIED_NODE_EXECUTION_KEY = 'retriedNodeExecutionId';

/** `_retryState` 에 노드가 돈 호출 깊이(`ExecutionContext.recursionDepth`)를 싣는 키 */
export const RETRY_CALL_DEPTH_KEY = 'callDepth';

/**
 * `_retryState` — DB 영속(+TTL). 부분집합 + `expiresAt` + replay 메타.
 * DB 에서 읽어들이는 값이라 방어적으로 모든 필드를 optional 로 두고(코드가 개별
 * 검증) `catchall` 로 열어 둔다(index signature — `Record<string, unknown>` 로
 * 취급하는 재구성기에 그대로 전달 가능).
 */
export const retryStateSchema = z
  .object({
    ...credentialStripSubsetShape,
    // ISO 8601 TTL. 소비처(`retryLastTurn`)가 `Date.parse` 로 방어적으로 검증한다.
    expiresAt: z.string(),
    retryAfterSec: z.number(),
    // 재개 시 replay 할 마지막 사용자 메시지.
    lastUserMessage: z.string(),
    lastUserMessageSource: z.enum(['ai_message', 'form_submitted']),
    // SOP 에이전트 노드가 담당자의 결정을 반영하던 턴이면 위 두 값 대신 있다. 결정의 정본은 저장된 요청이다.
    approval: z.object({ approvalRequestId: z.string() }),
    // `retryLastTurn` 이 새 행에 옮길 때 붙이는 실패한 행의 ID. 그 행이 끝나면서 닫은 승인 요청을 다시 여는 데 쓴다.
    [RETRIED_NODE_EXECUTION_KEY]: z.string(),
    // 턴이 에러로 끝날 때 엔진이 붙이는 호출 깊이. 호출 노드가 지워져 호출 경로가 짧아졌는지 가려내는 데 쓴다.
    [RETRY_CALL_DEPTH_KEY]: z.number(),
    // checkpoint 와 공유하는 메타(엄격 검사 대상 아님).
    schemaVersion: z.number(),
  })
  .partial()
  .catchall(z.unknown());
export type RetryState = z.infer<typeof retryStateSchema>;

/**
 * 노드 실행 행에 재시도 상태를 두는 키. 재시도할 행에서는 `outputData`, 재시도로 만든 행에서는 `inputData` 에 있다.
 * `RetryTurnService` 의 SQL 과 프로퍼티 접근, 재개할 때 입력을 되살리는 코드가 함께 쓴다.
 */
export const RETRY_STATE_KEY = '_retryState';

/**
 * `_resumeState` — in-memory 전체 상태(superset). 부분집합 + credential /
 * context-binding 필드 + IE config 재유도분 + 진단 필드. 자유롭게 읽기·변형되는
 * 사이트가 많아 모든 필드 optional + `catchall` 로 최대한 permissive 하게 둔다
 * (`(x as ResumeState) ?? {}` 의 `{}` 도 대입 가능).
 */
export const resumeStateSchema = z
  .object({
    ...credentialStripSubsetShape,
    // credential / context-binding (DB 미영속 — 재개 시 node.config 재유도).
    llmConfigId: z.unknown(),
    workspaceId: z.string(),
    executionId: z.string(),
    nodeId: z.string(),
    workflowId: z.string(),
    // 노드 단위 context-binding — 재개 시 대기/재시도 NodeExecution row id 로
    // 재유도(persist 금지). resume 턴 통합 usage-log attribution 에 필요(#501).
    nodeExecutionId: z.string(),
    // dry-run 재실행 여부 — context.variables.__dryRun 에서 재유도(persist 금지).
    // resume 턴 provider-tool 실행의 ProviderExecCtx.dryRun 이 된다.
    dryRun: z.boolean(),
    maxTurns: z.number(),
    maxToolCalls: z.number(),
    conditions: z.array(z.unknown()),
    presentationTools: z.array(z.unknown()),
    // information_extractor config (node.config 재유도분).
    outputSchema: z.array(z.unknown()),
    examples: z.array(z.unknown()),
    instructions: z.string(),
    maxCollectionRetries: z.number(),
    // 턴 간 운반되는 컨텍스트 참조·진단. (M-7 enrich — `z.custom<T>()` 는 런타임
    // 미검증, 타입만 sharpen. rawConfig·conversationThreadRef·memoryState 는
    // 진짜 dynamic/서비스 상태라 unknown 유지.)
    conversationThreadRef: z.unknown(),
    rawConfig: z.unknown(),
    turnDebugHistory: z.custom<TurnDebugEntry[]>(),
    memoryState: z.unknown(),
    // 정보 추출기가 대화 끝의 추출에 쓰는 설정. 모델 설정 ID 가 있어 저장하지 않고 다시 만든다.
    memoryConfig: z.unknown(),
  })
  .partial()
  .catchall(z.unknown());
export type ResumeState = z.infer<typeof resumeStateSchema>;

/**
 * credential / context-binding 필드 목록 (impl-prep I-5 "제외" 항목).
 * `_resumeCheckpoint` 에 이 중 하나라도 유입되면 credential 누출이므로 단위
 * 테스트가 부재를 단언한다. `buildResumeCheckpoint`/`buildRetryReentryState`
 * allow-list 와 동기 유지.
 */
export const CREDENTIAL_CONTEXT_FIELDS = [
  'llmConfigId',
  'workspaceId',
  'executionId',
  'nodeId',
  'workflowId',
  'nodeExecutionId',
  'dryRun',
  'maxTurns',
  'maxToolCalls',
  'conditions',
  'presentationTools',
  'conversationThreadRef',
  'rawConfig',
  'memoryConfig',
  'embeddingModelConfigId',
  'summaryModelConfigId',
  'extractionModelConfigId',
  // SOP 에이전트 노드 — 검증된 고객과 평가한 노드 설정은 재개 때마다 실행 입력 · 노드 설정에서 다시 만든다.
  'principal',
  'sopNodeConfig',
] as const;
