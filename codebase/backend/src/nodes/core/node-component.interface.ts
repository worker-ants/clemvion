import { ZodSchema } from 'zod';
import type { SummaryTemplateSpec, WarningRule } from '@workflow/node-summary';
import type { GraphWarningRule } from './graph-warning-rule';
import { NodeCategory } from '../../modules/nodes/entities/node.entity';
import {
  ExecutionContext,
  NodeHandler,
  NodeHandlerOutput,
  ValidationResult,
} from './node-handler.interface';
import { NodeTypeMetadata } from './node-type-metadata';
import { LlmService } from '../../modules/llm/llm.service';
import { RagSearchService } from '../../modules/knowledge-base/search/rag-search.service';
import { KnowledgeBaseService } from '../../modules/knowledge-base/knowledge-base.service';
import { IntegrationsService } from '../../modules/integrations/integrations.service';
import { McpClientService } from '../../modules/mcp/mcp-client.service';
import type { ConversationThreadService } from '../../modules/execution-engine/conversation-thread/conversation-thread.service';
import { WorkflowExecutor } from './workflow-executor.interface';

export type {
  ExecutionContext,
  NodeHandler,
  NodeHandlerOutput,
  ValidationResult,
};
export type { NodeTypeMetadata };
// Re-export so node component authors can import everything from one path.
export type { WarningRule, WarningSeverity } from '@workflow/node-summary';
export type {
  GraphWarningRule,
  GraphWarningRuleResult,
} from './graph-warning-rule';

/**
 * `system` 은 노드가 정한 종료 포트(예: SOP 에이전트의 `completed` · `handoff`)다. 캔버스가 파란색으로 그린다
 * (CLE-NODE-OUTPUT-FLOW). 동적 포트의 `system` 과 같은 값이다.
 */
export type NodePortKind = 'data' | 'error' | 'control' | 'system';

export interface NodePort {
  id: string;
  label: string;
  type: NodePortKind;
}

export interface NodePorts {
  inputs: NodePort[];
  outputs: NodePort[];
}

/**
 * Declarative rule for generating a node's output ports from its `config` on
 * the canvas. The frontend resolver switches on `kind` to pick a generator
 * and uses the remaining fields as parameters.
 *
 * Keep the set closed (tagged union) — adding new dynamic-port behavior means
 * adding a new kind here AND a matching branch in `resolveDynamicPorts`.
 */
export type DynamicPortsSpec =
  | { kind: 'switch-cases' }
  | { kind: 'classifier-categories'; fallbackId: string; errorId: string }
  | {
      kind: 'ai-agent-conditional';
      modeField: string;
      conditionsField: string;
      multiTurnValue: string;
    }
  | {
      kind: 'info-extractor-mode';
      modeField: string;
      multiTurnValue: string;
    }
  | {
      kind: 'presentation-buttons';
      supportsItems?: boolean;
      supportsItemButtons?: boolean;
      continueId: string;
    }
  | { kind: 'parallel-branches' }
  /** 고정 포트 가운데 `gates` 에 적은 포트는 그 설정 필드가 `true` 일 때만 보인다. 순서는 고정 포트의 순서다. */
  | {
      kind: 'config-gated';
      gates: Array<{ portId: string; field: string }>;
    };

export interface NodeComponentMetadata {
  type: string;
  category: NodeCategory | `${NodeCategory}`;
  label: string;
  description: string;
  icon: string;
  color: string;
  /**
   * Re-run dry-run (spec/5-system/13-replay-rerun.md §7) 지원 여부.
   *
   * `true` = 이 노드의 핸들러가 `context.variables.__dryRun === true` 일 때
   * 외부 호출을 수행하지 않고 mock 출력(`{ _dryRun: true, skippedReason,
   * wouldHaveCalled }`)을 반환할 수 있다. 외부 부수효과 노드(HTTP Request /
   * Send Email / Database write / cafe24 write) 는 모두 `true` 를 선언한다 (§7.1).
   *
   * 미선언(undefined) = dry-run 비대상(부수효과 없음, dry-run 에서도 그대로 실행)
   * 또는 외부 부수효과가 있으나 mock 미구현. 후자(외부 부수효과 category 인데
   * `supportsDryRun !== true`)인 노드가 워크플로에 있으면 엔진/서비스가 dry-run
   * Re-run 을 진입 전에 `RERUN_DRY_RUN_NOT_APPLICABLE` 로 거부한다 (§7.2).
   */
  supportsDryRun?: boolean;
  /**
   * 입력을 기다리며 여러 턴을 주고받는 대화 노드인지. 생략하면 `false` 와 같다. 엔진은 이 값이 `true` 인 노드에만
   * 재개 체크포인트(`_resumeCheckpoint`)를 저장하고 재개를 허용한다. 프런트엔드는 대화 표시에 쓴다.
   */
  supportsConversation?: boolean;
  /**
   * 마지막 턴 재시도(CLE-EXEC-STATE-RETRY)를 받는지. 생략하면 `false` 와 같다. 실패한 턴의 재시도
   * 상태(`_retryState`)를 남기는 노드에만 `true` 를 둔다. 프런트엔드가 에러 줄에 [다시 시도] 를 보일 때 본다.
   * 서버는 이 값을 보지 않고 저장된 `_retryState` 로 판단한다.
   */
  supportsLastTurnRetry?: boolean;
  /**
   * Engine dispatch metadata. **모든 NodeComponent 가 명시 필수** —
   * `kind: 'standard'` 도 생략 불가 (CRIT #3 시나리오 D).
   *
   * 본 필드를 통해 엔진은 hard-coded 문자열 분기 (`node.type === 'foreach'` 등)
   * 없이 `kind` flag 만으로 dispatch 한다. 새 노드 모듈은 NodeHandler 외에
   * 본 필드만 선언하면 자동 등록되며, registry 의 부팅 검증이 일관성을
   * 보장한다 (NodeHandlerRegistry.assertConsistency).
   *
   * 참조: `node-type-metadata.ts`, spec/5-system/4-execution-engine.md §3, §4.4.
   */
  executionMetadata: NodeTypeMetadata;
  isContainer?: boolean;
  /** True when output ports are generated dynamically at runtime (e.g. switch cases, carousel buttons). */
  isDynamicPorts?: boolean;
  /**
   * Declarative rule describing how the canvas should compute dynamic output
   * ports from `config`. When set, `isDynamicPorts` is implied. See
   * `DynamicPortsSpec` for supported kinds.
   */
  dynamicPorts?: DynamicPortsSpec;
  /**
   * Canvas summary template referenced by spec §1.4. Supports either a bare
   * template string or a structured spec with conditional formats
   * (`variants`) and a warning predicate.
   *
   * Template syntax:
   *  - `{{path}}`                — interpolates `config.path`
   *  - `{{path.nested}}`         — dot-path into nested objects/arrays
   *  - `{{path.length}}`         — array length
   *  - `{{path|upper}}`          — filters: `upper`, `lower`
   *  - `{{path|default:GET}}`    — default value when path is missing/empty
   *
   * `variants` is a list of `{ when, template }`. The first entry whose `when`
   * (same grammar as `WarningRule.when`) holds replaces `template`.
   *
   * `warnWhen` syntax (any truthy match marks the summary as a warning):
   *  - `!path` / `!path.length`  — negation / empty-check
   *  - `path==value` / `path!=value` — equality comparisons
   *
   * For new code, prefer {@link warningRules} below — `summaryTemplate.warnWhen`
   * only supports a single warning per node, while `warningRules` accepts a
   * list with stable ids. Both keep working in parallel; `warningRules` fires
   * the canvas badge AND the assistant's `NODE_CONFIG_WARNINGS` review at the
   * same time, while `summaryTemplate.warnWhen` only affects display.
   */
  summaryTemplate?: string | SummaryTemplateSpec;
  /**
   * **SSOT for node config warnings** (Phase 6+).
   *
   * Each rule is evaluated by `@workflow/node-summary` `evaluateWarnings()`
   * against the node's `config`. Both the frontend canvas badge (⚠️) and the
   * backend `handler.validate()` / assistant `NODE_CONFIG_WARNINGS` review
   * consume the same list, so the two surfaces cannot drift.
   *
   * Default `severity` is `blocking` — the assistant refuses `finish` while
   * any blocking rule fires. Use `severity: 'advisory'` for soft hints that
   * should appear on the canvas but not block the assistant.
   *
   * Rules that need cross-field business logic the mini-DSL can't express
   * (regex, recursion) belong in {@link validateConfig} instead.
   */
  warningRules?: readonly WarningRule[];
  /**
   * Cross-node 평가 rule 목록 (parallel-p2 결정 D + E + I, 2026-05-30).
   *
   * {@link warningRules} 의 mini-DSL 은 단일 노드의 config 만 평가하므로 부모-자식
   * cross 평가 (외부 Parallel × 내부 Parallel 의 maxConcurrency 곱 / Parallel
   * 의 분기 서브그래프 안에 또 Parallel 이 있는지) 를 표현 불가. 본 필드는
   * graph 전체를 함수 인자로 받아 평가하는 형태로 그 한계를 해소한다.
   *
   * 평가 타이밍:
   *  - workflow save endpoint (POST/PUT) 의 validate — severity 'error'
   *    triggered 시 reject (후속 PR)
   *  - frontend canvas — graph 변경 시점마다 평가, severity 별 배지 (후속 PR)
   *  - 본 PR 은 type + Parallel 두 rule 등재 + 평가 유틸 만 (backend SSOT 인프라)
   *
   * 작성자 가이드 + SSOT 메커니즘:
   * {@link ./graph-warning-rule.ts} JSDoc + spec/conventions/cross-node-warning-rules.md.
   */
  graphWarningRules?: readonly GraphWarningRule[];
  /**
   * Imperative escape hatch for warnings the {@link warningRules} mini-DSL
   * cannot express. Returns warning messages — same shape as
   * `handler.validate(config).errors`. Per the SSOT contract, this lives on
   * the same node component as the schema (no logic outside the node folder).
   *
   * Backend handlers automatically merge these into their `validate()` result
   * via `evaluateMetadataValidation` (handler-helpers.ts). Frontend skips this
   * field — it's backend-only because the imperative function may import
   * server-side modules.
   */
  validateConfig?: (config: unknown) => string[];
  /**
   * Optional explicit default config. When omitted, the registry derives the
   * default by running `configSchema.parse({})` — fields with `.default(...)`
   * in the zod schema populate automatically.
   */
  defaultConfig?: Record<string, unknown>;
}

/**
 * UI metadata attached to a zod field via `.meta({ ui: UiHint })`. Survives
 * `z.toJSONSchema()` and is consumed by the frontend auto-form renderer to
 * pick a widget and rendering options per field.
 *
 * Supported widget values:
 *  - text / textarea / number / select / multiselect / checkbox  (basic primitives)
 *  - expression          — renders ExpressionInput (template syntax + autocomplete)
 *  - kv / kv-expression  — key-value list editor (expression-aware variant)
 *  - code                — monospaced multiline editor
 *  - integration-selector / llm-config-selector / kb-selector / workflow-selector / mcp-server-selector
 *  - chat-config-selector / embedding-config-selector — pick a registered chat /
 *    embedding ModelConfig (stores config.id; decoupled from the node's main
 *    llmConfigId — runtime resolves the picked config's provider/defaultModel).
 *    Replaced the removed `chat-model-selector` / `embedding-model-selector`
 *    (which stored a bare model-name string within the node's provider); any
 *    node config persisting those old widget keys now falls through to the
 *    UnsupportedWidget path and should be re-saved with a config-selector.
 *  - condition-builder   — array-of-ConditionGroup editor (operators per spec §1.1)
 *  - field-array         — generic ordered array-of-object editor
 */
export interface UiHint {
  label?: string;
  placeholder?: string;
  hint?: string;
  widget?:
    | 'text'
    | 'textarea'
    | 'number'
    | 'select'
    | 'multiselect'
    | 'checkbox'
    | 'expression'
    | 'kv'
    | 'kv-expression'
    | 'code'
    | 'integration-selector'
    | 'llm-config-selector'
    | 'kb-selector'
    | 'workflow-selector'
    | 'mcp-server-selector'
    | 'chat-config-selector'
    | 'embedding-config-selector'
    | 'condition-builder'
    | 'field-array'
    | 'button-list'
    | 'table-grid';
  /** Sort index within the form. Lower appears first. */
  order?: number;
  /** Hide from auto-form rendering (still validated). */
  hidden?: boolean;
  /**
   * Visibility DSL. Field is only shown when sibling matches the rule.
   *  - `{ field, equals }`    — shown when `config[field] === equals`
   *  - `{ field, notEquals }` — shown when `config[field] !== notEquals`
   *  - `{ field, oneOf }`     — shown when `oneOf.includes(config[field])`
   */
  visibleWhen?:
    | { field: string; equals: unknown }
    | { field: string; notEquals: unknown }
    | { field: string; oneOf: unknown[] };
  /**
   * Marks the field as always required for UI purposes. Use when zod `.default(...)`
   * makes a field optional in the JSON Schema's `required` array but the handler
   * still treats it as mandatory (e.g. each carousel item's title).
   */
  required?: boolean;
  /**
   * Required DSL for UI cues (asterisk) when zod's static `required` can't
   * express a mode-dependent constraint — e.g. Carousel's `titleField` is
   * only required in dynamic mode. Runtime enforcement still belongs to
   * `NodeHandler.validate()`.
   *
   * Single shape — `{ field, equals }` where `equals` is either:
   *  - a single value: required when `config[field] === equals`
   *  - a readonly array (whitelist): required when `equals.includes(config[field])`
   *
   * 2026-05-19 정준화 (consistency I-4 후속) — `notEquals` / `oneOf` 형태는
   * 제거됨. `notEquals` 는 향후 mode/enum 확장 시 의도와 다르게 신규 값에도
   * 자동 적용되는 블랙리스트 위험이 있어 화이트리스트 `equals: [...]` 로
   * 통일. `oneOf` 는 `equals: [...]` 와 의미 중복.
   */
  requiredWhen?: { field: string; equals: unknown };
  /** Options for `widget: 'select'` when not derivable from z.enum. */
  options?: { value: string; label: string }[];
  /** For 'code' widget — language hint (javascript, sql, json, handlebars). */
  language?: string;
  /**
   * For 'expression' / 'textarea' widgets — render as a multi-line editor
   * instead of a single-line input. Pair with `rows` to control height.
   */
  multiline?: boolean;
  /** Row count for multi-line inputs (`multiline: true` or textarea widgets). */
  rows?: number;
  /** For array/object widgets — child item label. */
  itemLabel?: string;
  /** Default value for new items in array widgets. */
  itemDefault?: Record<string, unknown>;
  /** Group name for section grouping in the auto-form. */
  group?: string;
  /** When true, the section group renders as collapsible (with expand/collapse toggle). */
  collapsible?: boolean;
  /** Field keys to clear from config when this field's value changes (e.g. mode switch). */
  clearFields?: string[];
}

/**
 * Runtime dependencies passed to node component handler factories.
 * Only the services a handler actually needs should be consumed.
 */
export interface HandlerDependencies {
  llmService: LlmService;
  ragSearchService: RagSearchService;
  knowledgeBaseService: KnowledgeBaseService;
  integrationsService: IntegrationsService;
  mcpClientService: McpClientService;
  workflowExecutor: WorkflowExecutor;
  /** Optional — handlers that emit live debug events (e.g. AI Agent's
   *  tool_call_started/completed) consume the engine's ExecutionEventEmitter
   *  facade (single emit sink, spec EIA §R10). Other handlers ignore. */
  eventEmitter?: import('../../modules/execution-engine/events/execution-event-emitter.service').ExecutionEventEmitter;
  /** Optional — only the cafe24 node consumes it. Wired by
   *  NodeHandlerDependenciesProvider.build via NodeBootstrapService
   *  (see spec/4-nodes/4-integration/4-cafe24.md). */
  cafe24ApiClient?: import('../integration/cafe24/cafe24-api.client').Cafe24ApiClient;
  /** Optional — only the makeshop node consumes it. Wired by
   *  NodeHandlerDependenciesProvider.build via NodeBootstrapService
   *  (see spec/4-nodes/4-integration/5-makeshop.md). */
  makeshopApiClient?: import('../integration/makeshop/makeshop-api.client').MakeshopApiClient;
  /** AI handlers push user / assistant turns into the workflow-scoped
   *  ConversationThread (spec/conventions/conversation-thread.md §2.2).
   *  Other handlers ignore. Optional so legacy test fixtures that build
   *  handler instances without the engine wiring still work. */
  conversationThreadService?: ConversationThreadService;
  /** AI Agent `memoryStrategy: 'persistent'` 전략의 세션 간 추출 메모리 회수
   *  (spec/5-system/17-agent-memory.md §4). 다른 핸들러는 무시. Optional —
   *  미주입 시 persistent 회수는 빈 결과로 graceful degrade. */
  agentMemoryService?: import('../../modules/agent-memory/agent-memory.service').AgentMemoryService;
  /** Integration 자격증명 회전의 멀티 인스턴스 캐시 무효화 bus
   *  (CLE-NODE-DBQUERY 「풀 캐시 무효화」).
   *  자격증명 캐시(예: database-query 연결 풀)를 가진 핸들러가 부팅 시
   *  `register((id) => this.invalidatePool(id))` 로 등록한다. 다른 핸들러는 무시.
   *  Optional — 미주입(레거시 테스트 fixture) 시 로컬 credsHash evict 로 degrade. */
  integrationCacheBus?: import('../../common/redis/integration-cache-bus.service').IntegrationCacheBus;
  /** 통합 operation 실행 층(CLE-NODE-INT-COMMON-OPS). AI 에이전트의 Cafe24 · MakeShop 브리지가 쓴다.
   *  다른 핸들러는 무시. Optional — 미주입(레거시 테스트 fixture)이면 두 브리지를 등록하지 않는다. */
  integrationOps?: import('../integration/_ops/integration-ops').IntegrationOps;
  /** SOP 에이전트 노드 런타임(CLE-NODE-SOP-EXEC). 절차집 · 연결 확인과 runner 포트 조립을 맡는다. 다른 핸들러는 무시.
   *  Optional — 미주입(레거시 테스트 fixture)이면 SOP 노드 실행이 분명한 에러로 끝난다. */
  sopNodeRuntime?: import('../../modules/sop/node/sop-node-runtime').SopNodeRuntimePort;
}

/**
 * A self-contained node definition: metadata, port spec, config schema,
 * and a handler factory. One component per node type.
 */
export interface NodeComponent<TConfig = Record<string, unknown>> {
  metadata: NodeComponentMetadata;
  ports: NodePorts;
  configSchema: ZodSchema<TConfig>;
  inputSchema?: ZodSchema<unknown>;
  outputSchema?: ZodSchema<unknown>;
  createHandler: (deps: HandlerDependencies) => NodeHandler;
  /**
   * Optional extra payload shipped to the frontend through
   * `GET /nodes/definitions`. Use sparingly — most nodes are fully
   * described by `configSchema` + `metadata`. Designed for cases where
   * the dynamic form needs a lookup table the schema alone can't carry
   * (e.g. the cafe24 node ships its operations-by-resource catalog
   * derived from `codebase/backend/src/nodes/integration/cafe24/metadata/*`).
   *
   * Must return JSON-serializable data. Called once per
   * `GET /nodes/definitions` request from `NodeComponentRegistry`.
   */
  extras?: () => unknown;
}

/**
 * DI token for the builtin node component catalog.
 *
 * `NodeComponentsModule` 이 빌트인 노드 컴포넌트 카탈로그(`ALL_NODE_COMPONENTS` —
 * `nodes/<category>/index.ts` 의 카테고리 배열을 `NODE_CATEGORIES` 순서로 spread)를
 * 본 토큰으로 바인딩(`useValue`)하고, `NodeBootstrapService` 가
 * `@Inject(NODE_COMPONENT) components: NodeComponent[]` 로 주입받아 부팅 시
 * `NodeComponentRegistry.bootstrap` 에 전달한다. `node-bootstrap.service.ts` 의 정적
 * `ALL_NODE_COMPONENTS` import 를 대체해 카탈로그 출처를 DI 로 주입한다 — 노드 추가가
 * 중앙 파일을 건드리지 않게 하고(카테고리 배열 단일 출처, merge-conflict hotspot 해소),
 * 마켓플레이스 레이어3 의 워크스페이스별 동적 등록(`registerDynamic`)이 얹힐
 * `NodeComponentRegistry` seam 을 연다.
 *
 * string-valued — 기존 `WORKFLOW_EXECUTOR` 토큰 컨벤션(UPPER_SNAKE, interface
 * co-locate)을 답습한다.
 */
export const NODE_COMPONENT = 'NODE_COMPONENT';
