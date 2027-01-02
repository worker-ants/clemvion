import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleInit,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { sanitizeErrorMessage } from './sanitize-error-message';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import {
  DataSource,
  DeepPartial,
  EntityManager,
  In,
  Repository,
} from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import {
  Execution,
  ExecutionStatus,
} from '../executions/entities/execution.entity';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import { Edge } from '../edges/entities/edge.entity';
import { Workflow } from '../workflows/entities/workflow.entity';
import { NotificationsService } from '../notifications/notifications.service';
import { channelForRecipient } from '../notifications/notification-channel';
import { ExecutionNodeLog } from './entities/execution-node-log.entity';
import {
  BackgroundBodyInputWaitSignal,
  CalledExecutionInputWaitSignal,
  InputWaitEndSignal,
  ExecutionCancelledError,
  NodeCancelMarkingError,
  WorkflowNotFoundError,
  SubWorkflowRecursionLimitError,
  WorkflowForbiddenWorkspaceError,
  InvalidExecutionStateError,
  ExecutionInterruptedError,
  ExecutionTimeLimitError,
  ServerShutdownInterruptedError,
  MessageTooLongError,
  FormValidationError,
  endsRunBeforeErrorPolicy,
  isSubWorkflowPassThroughError,
  ErrorPortFallbackError,
  toExecutionErrorRecord,
} from './workflow-errors';
import { ServerAbortReason, serverInterruptionOf } from './server-abort';
import {
  type SubWorkflowTimeoutGuard,
  armCallFrameTimeout,
  armSubWorkflowTimeout,
  runningCallFrame,
  storedCallFrame,
} from './sub-workflow-timeout';
import { rethrowCallerAbort } from './run-ending';
import {
  AwaitedChildRun,
  awaitedChildAbortOf,
  type CallerStop,
  watchCaller,
} from './awaited-child';
import {
  extractFormFields,
  validateAllFields,
} from '../chat-channel/shared/form-mode';
import {
  resolveMaxActiveRunningMs,
  resolveConcurrencyCap,
  resolveQueueWaitTimeoutMs,
  DEFAULT_WORKSPACE_MAX_CONCURRENT_EXECUTIONS,
  DEFAULT_WORKFLOW_MAX_CONCURRENT_EXECUTIONS,
  EXECUTION_ADMISSION_RETRY_DELAY_MS,
} from './execution-limits';
import { ContinuationBusService } from './continuation/continuation-bus.service';
import {
  closeRestartedSopApprovals,
  outOfScopePortFields,
  prepareSopResumeState,
  sopApprovalReadyToApply,
  sopCardResponseViolationOf,
  sopCheckpointFieldsOf,
  sopEntryContextFields,
} from './utils/sop-agent-engine';
import {
  sopApprovalHoldsExecution,
  sopApprovalTookWait,
} from '../sop/approval';
import {
  type AbandonedChild,
  StuckExecutionRecoveryService,
  type StuckRecoveryEnginePort,
} from './recovery/stuck-execution-recovery.service';
import type { ContinuationPayload } from './queues/continuation-execution.queue';
import {
  coalesceInteractionType,
  isAiConversationInteraction,
  isCommandAllowedOnSurface,
  readPersistedInteractionType,
  resolveWaitingSurface,
  type WaitingSurfaceCommand,
} from './waiting-surface-guard';

/**
 * `resolveWaitingNodeExecutionId` 의 단일 JOIN 쿼리가 반환하는 raw 행.
 * `metaInteractionType` / `flatInteractionType` 은 `output_data` blob 전체 대신
 * 두 JSONB path 만 투영한 raw 값이다 (`null` 가능). precedence·string-guard 는
 * `coalesceInteractionType` 이 단독 소유한다 (SQL 은 순수 추출만).
 */
interface WaitingNodeRow {
  id: string;
  nodeId: string;
  nodeType: string;
  metaInteractionType: string | null;
  flatInteractionType: string | null;
}
import { ShutdownStateService } from './shutdown/shutdown-state.service';
import { BusinessMetricsService } from '../metrics/business-metrics.service';
import {
  createEmptyConversationThread,
  rehydrateConversationThread,
} from '../../shared/conversation-thread/conversation-thread.types';
import { cloneThread } from '../../shared/conversation-thread/thread-renderer';
import { EngineErrorCode } from '../../nodes/core/error-codes';
import { buildGraph, GraphEdge } from './graph/graph-builder';
import { topologicalSort } from './graph/topological-sort';
import { assertContainerBodyInputWaitAllowed } from './graph/container-input-wait';
import {
  pickContainerBodyTargets,
  pickContainerInternalEdges,
  pickIterationEntryIds,
} from './graph/container-internal-edges';
import {
  blockingInContainerMessage,
  blockingInParallelMessage,
} from './graph/invalid-child-message';
import {
  PARALLEL_BRANCH_COUNT_MAX,
  ParallelPrecheck,
  parallelDepthOf,
  type ParallelBranchPlan,
} from './graph/parallel-precheck';
import type { NodeKindOf } from './graph/precheck-graph';
import { identifyBackEdges } from './graph/back-edge-identifier';
import { ForEachExecutor } from './containers/foreach-executor';
import { LoopExecutor } from './containers/loop-executor';
import {
  ParallelExecutor,
  ParallelErrorPolicy,
} from './containers/parallel-executor';
import {
  assertTransition,
  nonTerminalStatuses,
  type TransitionOptions,
} from './state/state-machine';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import { carryStateFields } from '../../nodes/ai/shared/customer-message-carry';
import {
  maxCollectionRetriesOf,
  memoryCheckpointFields,
  restoreMemorySettings,
  restoreTurnLimits,
} from '../../nodes/ai/shared/multi-turn-settings';
import { ExecutionContextService } from './context/execution-context.service';
// C-1 step2 — sanitizeLastErrorMessage / extractRetryAfterMs 는 AI turn 오류
// 분류(extractAiTurnErrorPayload)에서만 쓰였고 그 cluster 는 지금
// nodes/ai/shared/llm-error-payload.ts 에 있다. 엔진에서는 더 이상 참조하지 않으므로 import 제거.
import {
  ErrorPolicyHandler,
  ErrorPolicyConfig,
} from './error/error-policy.handler';
import { ExpressionResolverService } from './expression/expression-resolver.service';
import { extractTriggerData } from './expression/trigger-data.util';
import { subWorkflowChildInput } from './utils/sub-workflow-identity';
import { evaluate } from '@workflow/expression-engine';
import {
  coerceContainerNumber,
  coerceContainerNumberOptional,
  coerceErrorPolicy,
} from './utils/coerce-container-param';
import { extractBackgroundRunId } from './utils/extract-background-run-id';
import { closeRowIfRunning } from './utils/close-running-row';
import {
  isSkippedByPolicy,
  latestRowInCall,
  withoutBackgroundBodyRows,
} from './utils/node-execution-rows';
import {
  RETRIED_NODE_EXECUTION_KEY,
  RETRY_CALL_DEPTH_KEY,
  type ResumeCheckpoint,
} from './utils/resume-state.schema';
import {
  ExecutionContext,
  type InputWaitForbiddenBy,
  NodeHandler,
  NodeHandlerOutput,
  ParallelBranchContext,
  ResumableMessageSource,
} from '../../nodes/core/node-handler.interface';
import {
  NODE_TYPES,
  SUB_WORKFLOW_MAX_RECURSION_DEPTH,
} from '../../nodes/core/node-types.constants';
import { isDryRun } from '../../nodes/core/dry-run.util';
import { RESERVED_ERROR_PORT_ID } from '../../nodes/core/button-slug.util';
import {
  buildSubWorkflowErrorOutput,
  buildWorkflowConfigEcho,
} from '../../nodes/flow/workflow/sub-workflow-error-output';
import {
  type ChatChannelRoutingInfo,
  ExecutionEventType,
  NodeEventType,
} from '../websocket/websocket-events.types';
import { ExecutionEventEmitter } from './events/execution-event-emitter.service';
import { cancellationReasonFromError } from './events/cancellation-reason';
import { PRESENTATION_NODE_TYPES } from '../../common/constants/presentation';
import {
  GraphTraversalService,
  type ReplayedReachability,
} from './graph/graph-traversal.service';
import type { RestoredStep } from '../../shared/execution-resume/restored-call.types';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import type { Queue } from 'bullmq';
import { LlmService } from '../llm/llm.service';
import {
  AI_LLM_PROVIDER_NODE_TYPES,
  AI_NO_LLM_PROVIDER_MESSAGE,
} from '../../nodes/ai/llm-provider-rule';
import { restoreMcpServerOrigins } from '../../nodes/ai/ai-agent/mcp-server-ref-use';
import {
  BACKGROUND_EXECUTION_QUEUE_DEFAULT_OPTS,
  BACKGROUND_EXECUTION_QUEUE,
  BackgroundExecutionJob,
  compactBackgroundFlatOutputCache,
} from './queues/background-execution.queue';
import {
  EXECUTION_RUN_QUEUE,
  EXECUTION_RUN_QUEUE_DEFAULT_OPTS,
  buildExecutionRunJobId,
  resolveExecutionRunPriority,
  type ExecutionRunJob,
  type ExecutionRunTriggerType,
} from './queues/execution-run.queue';
import {
  adaptHandlerReturn,
  defaultOutputCaches,
  resolveExecutionOutputValue,
  resolveNodeResultValue,
  storedOutputAsStructured,
  toRoutedFlatOutput,
} from './handler-output.adapter';
import { loadFinishedNodes, type FinishedNodes } from './utils/finished-nodes';
import {
  callInputOf,
  readCompletedOutput,
  restoredCallOf,
  routingOf,
} from './utils/restored-step';
import {
  type AwaitedChildOptions,
  type AwaitedChildResult,
  WorkflowExecutor,
  SubWorkflowOptions,
  InlineExecutionOptions,
} from '../../nodes/core/workflow-executor.interface';
import type {
  EngineDriver,
  LinkedTransactionWrite,
} from './engine-driver.interface';
// C-1 후속 — graph/dispatch 헬퍼 타입을 leaf 모듈로 이동 (engine-driver.interface.ts ↔ 본 파일 타입 레벨 순환 해소).
import type {
  CalledFramesDriveParams,
  ExecutionGraphState,
  NodeDispatchLoopParams,
} from './types/graph-dispatch.types';
// C-1 step2 — AI 멀티턴 생명주기는 AiTurnOrchestrator 로 추출됨. 엔진은 dispatch
// loop·registry·retry 재진입에서 본 orchestrator 로 위임한다. orchestrator 가
// ENGINE_DRIVER(=엔진) 를 주입받으므로 순환 DI → forwardRef 로 해소한다.
// C-1 step3 (W3) — orchestrator 와 공유하던 AI 대화 helper/RehydrationError 는
// `./ai-conversation-helpers` (leaf) 로 분리해, 엔진→orchestrator 값 import
// (forwardRef) 가 단방향이 되도록 ES module 순환을 끊었다. 엔진은 본 helper 를
// 내부적으로 사용하면서, 기존 외부 import 호환을 위해 아래에서 re-export 한다.
import { AiTurnOrchestrator } from './ai-turn-orchestrator.service';
// C-1 step3 — Form/Button blocking-interaction 생명주기는 FormInteractionService /
// ButtonInteractionService 로 추출됨. 엔진은 dispatch loop park 진입·resume registry
// 에서 본 서비스로 위임한다. 두 서비스가 ENGINE_DRIVER(=엔진) 를 주입받으므로
// 순환 DI → forwardRef 로 해소한다 (AiTurnOrchestrator 선례와 동일).
import { FormInteractionService } from './form-interaction.service';
import { ButtonInteractionService } from './button-interaction.service';
// AI 대화 helper·RehydrationError·builder 의 canonical 정의는 leaf 모듈
// `./ai-conversation-helpers` 단일이며, 모든 소비자(엔진·orchestrator·spec)가 거기서
// 직접 import 한다 — re-export 체인 제거(impl-done Critical 해소: `RehydrationError`
// 단일 클래스 식별성으로 `instanceof` 일관 보장). 엔진은 내부 사용분만 값 import.
import {
  type CrashedAiTurn,
  crashedTurnPayloadOf,
  isAiResumedWaitingEnvelope,
  readCrashedAiTurn,
  RehydrationError,
  withStoredTurnDebug,
} from './ai-conversation-helpers';
import { findBrokenCallStackFrame } from './call-stack-frame';
import { ParkReleaseSignal } from '../../shared/execution-resume/park-release-signal';
import {
  PARK_RELEASED,
  type ProcessTurnResult,
} from '../../shared/execution-resume/process-turn-result';
import type {
  ResumeTurnContext,
  ResumeTurnDispatch,
  ResumeTurnSelector,
} from './resume-turn-dispatch';
import type {
  ParkEntryContext,
  ParkEntryDispatch,
} from './park-entry-dispatch';
import { buildParkEntryRegistry } from './park-entry-dispatch';
import { withCallDepth } from './retry-call-path';
import {
  CALL_STACK_SCHEMA_VERSION,
  ResumeCallStack,
} from '../../shared/execution-resume/resume-call-stack.types';
import {
  ADD_STOPPED_SEGMENT_SQL,
  addRunningSegmentMs,
} from '../executions/utils';
import { assertRowArray } from '../../common/utils/assert-row-array';
import { updateReturningRows } from '../../common/utils/update-returning-rows';
import { toTerminalErrorPayload } from '../../shared/utils/terminal-error-payload';
import {
  applyResolvedDuration,
  extractReturnedDurationMs,
  resolveTerminalDurationMs,
  TERMINAL_DURATION_MS_SQL,
  TERMINAL_FINISHED_AT_PARAM,
} from '../../shared/utils/terminal-duration';
import { buildExecutionStatusUpdateSql } from './execution-status-update-sql';

/** RUNNING 을 벗어나며 닫은 구간. 두 값 모두 이 인스턴스의 `Date.now()`(ms) 다. */
interface ClosedRunningSegment {
  startMs: number;
  endMs: number;
}

interface ContainerBodyPlan {
  childIds: Set<string>;
  bodyEntryNodeIds: Set<string>;
  emitSourceNodeId: string;
  internalEdges: GraphEdge[];
  sortedNodeIds: string[];
  outgoingEdgeMap: Map<string, GraphEdge[]>;
  // INFO #6 — `executeContainerBody` 가 매 iteration 마다 `new Map(allNodes)`
  // 를 재생성하던 비용을 plan 단위로 1회 캐시한다 (ForEach 1,000 아이템 시
  // 1,000회 → 1회).
  nodeMap: Map<string, Node>;
  /**
   * 본문 안 Parallel 을 {@link ExecutionEngineService.runParallel} 로 넘길 때 쓰는 전체
   * 노드 · 연결선. 병렬 분기 안 컨테이너 · Background 본문을 여기서 찾는다.
   */
  allNodes: Node[];
  allEdges: Edge[];
}

/**
 * Bounds for Parallel node config fields. `branchCount` is min 2 (single-
 * branch Parallel makes no sense) and max 16 (sane upper bound on
 * concurrent branch fan-out). `maxConcurrency` allows 0 as "unbounded
 * within branchCount" (the executor maps 0 → branchCount internally).
 * 상한 {@link PARALLEL_BRANCH_COUNT_MAX} 는 안쪽 Parallel 사전 검사도 읽어서
 * `graph/parallel-precheck.ts` 에 둔다.
 */
const PARALLEL_BRANCH_COUNT_MIN = 2;
const PARALLEL_MAX_CONCURRENCY_MIN = 0;
const PARALLEL_MAX_CONCURRENCY_MAX = 16;

// C-1 step2 — 추출된 AiTurnOrchestrator 의 emit 메서드가 동일 union 을 타입
// 주석으로 참조하므로 export (interaction-type-registry.md §1.1 의 정의 자체는
// 본 파일에 그대로 잔류 — 이동하지 않는다).
export type WaitingInteractionType =
  | 'form'
  | 'buttons'
  | 'ai_conversation'
  // spec/4-nodes/3-ai/1-ai-agent.md §6.1.d.ii — AI Agent multi-turn 이
  // `render_form` 도구를 호출해 form 제출 대기 중일 때.
  | 'ai_form_render'
  // SOP 에이전트 노드가 확인 카드를 보이고 기다릴 때(CLE-NODE-SOP-CARD 「확인 카드」).
  // `ai_form_render` 처럼 `ai_conversation` 의 하위 상태이고 외부 표면에서는 `ai_conversation` 으로 합친다.
  | 'sop_confirmation';

/**
 * `HooksService.handleChatChannelWebhook` 가 execute() 호출 시 input 의
 * top-level 에 주입하는 `chatChannel: {provider, conversationKey, channelUserKey?}`
 * 를 안전하게 추출.
 *
 * **검증 범위**: 필수 두 필드 (`provider`, `conversationKey`) 가 비어있지 않은
 * string 인 경우에만 통과. `channelUserKey` 및 provider-specific 추가 필드는
 * 형식 검증 없이 그대로 통과시킨다 — dispatcher 가 provider 별로 필요한 키를
 * 읽어가므로 본 함수가 shape 을 좁히지 않는다. credential 형 키의 정제는 하위
 * 레이어 (`WebsocketService.attachRoutingContext` → `sanitizePayloadForWs`) 책임.
 */
function extractChatChannelFromInput(
  input: unknown,
): ChatChannelRoutingInfo | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const raw = (input as { chatChannel?: unknown }).chatChannel;
  if (!raw || typeof raw !== 'object') return undefined;
  const provider = (raw as { provider?: unknown }).provider;
  const conversationKey = (raw as { conversationKey?: unknown })
    .conversationKey;
  if (typeof provider !== 'string' || provider.length === 0) return undefined;
  if (typeof conversationKey !== 'string' || conversationKey.length === 0) {
    return undefined;
  }
  return raw as ChatChannelRoutingInfo;
}

/**
 * 엔진 덮어쓰기를 받는 노드(Loop · ForEach · Map · Parallel)의 노드 실행 행을 본문이 끝날
 * 때까지 열어 둔 것. `executeNode` 가 핸들러를 실행한 뒤 행을 RUNNING 으로 두고 돌려주면
 * `dispatchByNodeKind` 가 받은 실행 경로가 완료 출력 · 끝 시각 · 노드 전체 실행 시간으로
 * 행을 마감하고 `execution.node.completed` 를 한 번 보낸다(CLE-T-JXD0W5).
 */
interface DeferredNodeCompletion {
  nodeExecution: NodeExecution;
  /**
   * 핸들러가 돌려준 시작 시점 값. 실행 경로가 엔진 덮어쓰기를 하지 않고 끝나면 이 값으로
   * 마감한다(예전 동작과 같다).
   */
  handlerOutput: Record<string, unknown>;
}

/**
 * {@link ExecutionEngineService.runParallel} 인자. 호출하는 루프마다 연결선 범위가
 * 달라서 위치 인자 대신 이름으로 넘긴다.
 */
interface RunParallelOptions {
  parallelNode: Node;
  /** 노드 조회용 전체 노드. 병렬 분기 안 컨테이너 본문 노드도 여기서 찾는다. */
  allNodes: Node[];
  /** 병렬 분기 안 컨테이너 · Background 본문을 찾는 전체 연결선. */
  allEdges: Edge[];
  /**
   * 병렬 분기 본문을 계획할 때 따라가는 순방향 연결선. 맨 바깥 Parallel 이면 그래프의
   * 순방향 연결선이고, 바깥 병렬 분기 안의 Parallel 이면 그 병렬 분기 본문 안의
   * 연결선이다(안쪽 탐색이 바깥 합류 노드로 새지 않는다).
   */
  forwardEdges: GraphEdge[];
  /** 병렬 분기 본문에 있으면 막는 되돌아가는 연결선. 바깥 병렬 분기 안이면 빈 배열이다. */
  backEdges: GraphEdge[];
  /** `done` 포트와 출구 노드의 다음 노드를 찾을 때 쓰는 연결선 맵. */
  outgoingEdgeMap: Map<string, GraphEdge[]>;
  context: ExecutionContext;
  executionId: string;
  executedNodes: Set<string>;
  executionMeta: { startedAt?: string; mode?: string };
  /** 호출한 루프의 도달 가능 집합. `done` 다음 노드와 합류 노드를 여기에 넣는다. */
  reachable: Set<string>;
  /** Parallel 노드 입력. 병렬 분기 입구 노드가 받는다. */
  input: unknown;
  /** `executeNode` 가 열어 둔 Parallel 의 노드 실행 행. 완료 출력으로 마감한다. */
  pendingCompletion?: DeferredNodeCompletion;
}

/**
 * {@link ExecutionEngineService.dispatchByNodeKind} 인자. 노드를 실행하는 루프마다 연결선
 * 범위와 Parallel 처리 여부가 달라서 이름으로 넘긴다.
 */
interface NodeKindDispatchOptions {
  /** 방금 실행한 노드. */
  node: Node;
  /** 컨테이너 · Background · 병렬 분기 본문 노드를 찾는 노드. */
  allNodes: Node[];
  /** 컨테이너 · Background · 병렬 분기 본문을 찾는 연결선. */
  allEdges: Edge[];
  context: ExecutionContext;
  executionId: string;
  executedNodes: Set<string>;
  executionMeta: { startedAt?: string; mode?: string };
  /**
   * 그 노드가 받은 입력. Background 면 본문 진입 노드가 받고(CLE-NODE-BACKGROUND 의 진입
   * 입력 표), Parallel 이면 병렬 분기 입구 노드가 받는다.
   */
  nodeInput: unknown;
  /**
   * Parallel 을 엔진의 Parallel 실행 경로로 넘길 때 쓰는 연결선 범위와 도달 가능 집합.
   * 주지 않으면 Parallel 은 넘기지 않는다(`PARALLEL_ENGINE=off`).
   */
  parallel?: Pick<
    RunParallelOptions,
    'forwardEdges' | 'backEdges' | 'outgoingEdgeMap' | 'reachable'
  >;
  /**
   * `executeNode` 가 돌려준 열린 노드 실행 행. 주면 이 메서드가 어느 실행 경로로 넘기든
   * 행을 반드시 마감한다. {@link ExecutionEngineService.executeAndDispatchNode} 만 넘긴다.
   */
  pendingCompletion?: DeferredNodeCompletion;
}

/**
 * {@link ExecutionEngineService.executeAndDispatchNode} 인자. `dispatchByNodeKind` 인자에
 * `executeNode` 만 쓰는 두 값을 더했다. 열린 행은 그 메서드 안에서만 오가므로 받지 않는다.
 */
interface NodeRunOptions extends Omit<
  NodeKindDispatchOptions,
  'pendingCompletion'
> {
  /** `$node` 표현식을 해석할 노드 맵. */
  nodeMap: Map<string, Node> | undefined;
  /** 그 노드가 놓인 그래프의 출력 연결선 맵. error 포트 연결 여부를 판정한다. */
  outgoingEdgeMap: Map<string, GraphEdge[]>;
  /**
   * 핸들러 단계가 끝난 직후, 실행 경로로 넘기기 전에 부른다. 병렬 분기 루프가 그 노드가
   * 핸들러 단계에서 출력을 남겼는지 본다(`skip_node` 는 남기지 않는다).
   */
  afterExecute?: () => void;
  /** 이 노드가 입력을 기다릴 수 없는 자리면 막는 바깥 노드({@link ExecutionContext._inputWaitForbiddenBy}). */
  inputWaitForbiddenBy?: InputWaitForbiddenBy;
  /**
   * 이 노드가 입력을 기다려야 하면 기다리는 대신 Background 본문을 끝낸다({@link BackgroundBodyInputWaitSignal}).
   * `executeInline` 루프만 켠다. 컨테이너 본문과 병렬 분기에 바로 놓인 노드는 각 실행 경로가 막고, 거기서 부른 서브
   * 워크플로우의 노드는 `inputWaitForbiddenBy` 가 먼저 막는다.
   */
  endsBodyOnInputWait?: boolean;
}

/** {@link ExecutionEngineService.executeParallelBranchBody} 인자. */
interface ParallelBranchBodyOptions {
  parallelNode: Node;
  plan: ParallelBranchPlan;
  allNodes: Node[];
  allEdges: Edge[];
  /** {@link ParallelExecutor} 가 이 병렬 분기에 만든 컨텍스트 사본. */
  branchContext: ParallelBranchContext;
  executionId: string;
  executedNodes: Set<string>;
  executionMeta: { startedAt?: string; mode?: string };
  branchInput: unknown;
}

/** 이어서 실행할 그래프 하나의 상태(`restoreFrame`). */
interface RestoredFrame extends ReplayedReachability {
  graphState: ExecutionGraphState;
  /** 들어오는 연결선이 없는 노드가 받는 입력. 서브 워크플로우면 그 호출의 입력이다. */
  input: Record<string, unknown>;
}

/**
 * 재개한 서브 워크플로우 frame 하나의 결과(`driveCalledFrames`). frame 이 실패하면 그 에러를 담아 바깥 frame 의
 * 호출 노드(Workflow 노드)로 넘긴다. 대기 없이 끝난 호출에서 `executeInline` 이 던진 에러를 `WorkflowHandler` 가
 * 받아 에러 포트로 보내는 자리와 같다(REQ-SUBWF-018). 바깥 호출의 시간 한도로 끊긴 frame 은 `cancelled` 에 그 취소를
 * 담는다. 이때는 에러 포트로 보내지 않고 호출 노드 행을 `cancelled` 로 닫는다.
 */
type ResumedFrameOutcome =
  | { parked: true }
  | { parked: false; output: unknown }
  | { parked: false; failure: unknown }
  | { parked: false; cancelled: Error };

/**
 * 컨테이너 본문이나 병렬 분기에서 부른 서브 워크플로우 안의 노드가 입력을 기다리려 할 때의 에러. 본문 · 분기에 바로 놓인
 * 노드를 막는 에러(`executeContainerBody` · `executeParallelBranchBody`)와 접두사와 문장 모양을 맞춘다.
 */
function forbiddenInputWaitError(
  node: Pick<Node, 'label' | 'type'>,
  { messagePrefix, place }: InputWaitForbiddenBy,
): Error {
  return new Error(
    `${messagePrefix}: Blocking node "${node.label ?? node.type}" in a sub-workflow called inside ${place} is not supported.`,
  );
}

/** 재개 진입 원자 claim(CLE-EXEC-RECOVERY-REHYDRATE) 내부 sentinel — Execution 짝 전이를 먼저 한 뒤
 *  NodeExecution claim 이 affected=0(다른 worker 가 이미 claim 했거나 terminal)일 때,
 *  트랜잭션을 롤백해 앞선 Execution 전이를 취소하기 위해 throw 한다. 롤백하지 않으면
 *  늦게 온 재개 메시지가 다른 worker 의 claim 을 잃은 채 Execution 상태만 바꾼다.
 *  승인 신호가 가리키는 요청에 반영할 것이 없을 때도 같은 방식으로 되돌린다.
 *  `claimWaitingEntry` 의 catch 가 `instanceof` 로 판별해 정상 discard(false)로
 *  흡수하며 외부로 전파하지 않는다 (그 외 DB 오류는 전파). */
class ResumeClaimNodeLostError extends Error {
  constructor() {
    super('resume claim aborted — NodeExecution already claimed or terminal');
    this.name = 'ResumeClaimNodeLostError';
  }
}

/** 유휴 취소를 되돌리는 내부 sentinel. 고객 요청 승인이 이 실행을 기다린다. {@link ExecutionEngineService.markWebChatIdleTimeout} 이 흡수한다. */
class IdleTimeoutHeldError extends Error {
  constructor() {
    super('idle timeout aborted: an approval request holds this execution');
    this.name = 'IdleTimeoutHeldError';
  }
}

/** error 포트 노드의 `output.error.message` 가 DB(JSONB)·WS payload 를 비대화
 *  시키지 않도록 상한을 둔다. 초과분은 `…` 로 잘라낸다. */
const NODE_ERROR_MESSAGE_MAX_LEN = 2000;

// `PARK_RELEASED` / `ParkSignal` / `ProcessTurnResult` 는
// `shared/execution-resume/process-turn-result.ts` 로 이관됨 (top-level + 중첩 재개
// dispatch 가 공유하는 park return-signal 어휘). 상단 import 참조.

/**
 * `_resumeCheckpoint`(§7.5 rehydration) 의 스키마 버전. checkpoint 구조가
 * 진화할 때 1씩 올린다. `buildResumeCheckpoint` 가 stamp 하고, 재개 시 검사한다:
 * - 부재(기능 배포 이전 row) / 현재 버전 이하 → 누락 필드 기본값 보강해 재구성.
 * - 현재 버전 초과(롤링 배포 중 구 인스턴스가 신 포맷 pickup) → 안전 재구성 불가
 *   → graceful `RESUME_INCOMPATIBLE_STATE`.
 * (spec: 4-execution-engine §1.3 보존 예외 / §7.5 실패 케이스 표)
 */
const CHECKPOINT_SCHEMA_VERSION = 1;

/**
 * 크래시한 AI 턴의 행 모양이 영속 호출 스택과 맞는지 본다(순수 함수). 나머지 RUNNING 행이
 * 프레임마다 하나씩인 호출 노드 행이고, AI 행의 부모가 가장 안쪽 호출 노드 행이면 참이다.
 */
function matchesCallStackRowShape(
  aiRow: Pick<NodeExecution, 'parentNodeExecutionId'>,
  others: ReadonlyArray<Pick<NodeExecution, 'id' | 'nodeId'>>,
  frames: ReadonlyArray<{ invokerNodeId: string }>,
): boolean {
  const invokerIds = frames.map((f) => f.invokerNodeId).sort();
  const rowNodeIds = others.map((r) => r.nodeId).sort();
  const innermostRow = others.find((r) => r.id === aiRow.parentNodeExecutionId);
  return (
    invokerIds.length === rowNodeIds.length &&
    invokerIds.every((id, i) => id === rowNodeIds[i]) &&
    innermostRow?.nodeId === frames[frames.length - 1].invokerNodeId
  );
}

/**
 * 대기 봉투의 `_resumeCheckpoint` 를 읽는다. 객체가 아니면 `'missing'`, 스키마 버전이
 * 지원 범위를 넘으면 `'future'` 다(case A 의 버전 검사와 같은 기준).
 */
function readValidCheckpoint(
  envelope: Record<string, unknown>,
): Record<string, unknown> | 'missing' | 'future' {
  const checkpoint = envelope._resumeCheckpoint;
  if (
    checkpoint === null ||
    typeof checkpoint !== 'object' ||
    Array.isArray(checkpoint)
  ) {
    return 'missing';
  }
  const version = (checkpoint as { schemaVersion?: unknown }).schemaVersion;
  if (typeof version === 'number' && version > CHECKPOINT_SCHEMA_VERSION) {
    return 'future';
  }
  return checkpoint as Record<string, unknown>;
}

function clampNodeErrorMessage(raw: string): string {
  return raw.length > NODE_ERROR_MESSAGE_MAX_LEN
    ? raw.slice(0, NODE_ERROR_MESSAGE_MAX_LEN) + '…'
    : raw;
}

/**
 * error 포트로 라우팅된 flat 출력의 `error.{code, message}` 를 노드 실행 행에 남길 값으로 읽는다. 외부 서버가
 * 돌려준 메시지가 DB(JSONB) · WS payload 를 키우지 않도록 길이를 제한한다(ai-review security WARNING).
 */
function readRoutedError(finalOutput: unknown): {
  code?: string;
  message: string;
} {
  const errorEnvelope = (finalOutput as Record<string, unknown>).error as
    { code?: unknown; message?: unknown } | undefined;
  return {
    ...(typeof errorEnvelope?.code === 'string'
      ? { code: errorEnvelope.code }
      : {}),
    message: clampNodeErrorMessage(
      typeof errorEnvelope?.message === 'string'
        ? errorEnvelope.message
        : 'Node routed to error port',
    ),
  };
}

/**
 * ForEach · Map 의 완료 `meta`(Principle 2 실행 지표). `iterations` 는 바디를 띄운
 * 횟수, `skippedCount` 는 skip · continue 로 넘긴 수이고 0 이면 싣지 않는다.
 * 엔진이 재는 지표는 이 둘뿐이다. `fellBackToEmpty` 는 핸들러가 시작 시점에 돌려준
 * 값이 그대로 남는다([Logic 노드 공통 「엔진 덮어쓰기 계약」](CLE-NODE-LOGIC-COMMON#엔진-덮어쓰기-계약) 규칙 6).
 */
function buildIterationMeta(
  iterations: number,
  skippedCount: number,
): Record<string, unknown> {
  return {
    iterations,
    ...(skippedCount > 0 ? { skippedCount } : {}),
  };
}

/**
 * Phase 2.5 — continuation publish 결과. WS gateway / REST controller 가 ack
 * 에 즉시 동봉 (`queued: boolean` + 디버깅용 `jobId`).
 *
 * - `queued: true` + `jobId: string` — 정상 enqueue. BullMQ 가 비동기로 처리.
 *   spec §7.4 라우팅 원칙상 모든 정상 publish 는 이 분기.
 * - `queued: false` + `jobId: null` — enqueue 자체 실패 (Redis 장애 등). caller
 *   는 throw 또는 `success: false` ack 로 변환.
 *
 * **불변 조건**: `queued: false` ↔ `jobId: null` — 두 필드는 항상 쌍으로 반전.
 * `queued` 만 확인해도 실패 여부를 판단할 수 있다. `jobId` 는 디버깅 전용.
 */
export interface ContinuationPublishResult {
  queued: boolean;
  jobId: string | null;
}

// InvalidExecutionStateError (변경 2.3) 는 ./workflow-errors 로 이동했다 (review W-7).
// 소비자(controller / gateway / interaction)는 ./workflow-errors 에서 직접 import.

/**
 * `ExecutionEngineService.execute()` 호출 시점의 트리거 메타데이터.
 *
 * 판별 유니온으로 `executedBy` (수동 실행) 와 `triggerId` (schedule/webhook
 * 발화) 가 동시에 truthy 로 전달되는 것을 컴파일 타임에 차단한다. 두 컬럼이
 * 동시에 채워지면 deriveExecutionTrigger 분기가 manual 로 흐르며 트리거 출처
 * 정보가 손실되기 때문.
 *
 * 모든 변형이 `workspaceId` 를 필수로 갖는다. 실행을 시작하는 쪽의 워크스페이스이고 엔진은 그
 * 워크스페이스의 워크플로우만 실행한다(NERV Task `CLE-T-XYR067`). 수동 실행 · 재실행 · 스케줄 지금
 * 실행은 요청의 워크스페이스, 웹훅 · 채팅 채널은 트리거의 워크스페이스, 스케줄 cron 발화는 스케줄의
 * 워크스페이스를 넘긴다. 필수라서 새 호출부도 컴파일러가 강제한다.
 */
export type ExecuteOptions = ExecuteWorkspaceScope &
  (
    | {
        executedBy: string;
        triggerId?: never;
        triggerType?: never; // manual 은 executedBy 로 판정(§4.3) — 명시 불요
        // Replay/Re-run (decision F2) — 수동 re-run 으로 생성되는 실행에만 세팅.
        reRunOf?: string;
        chainId?: string;
        // dry-run re-run (RR-PL-01) — 외부 부수효과 노드가 mock 출력을 반환한다.
        dryRun?: boolean;
        // 단일 노드 실행 (§1.3) — 수동 실행(executedBy)으로만 진입. singleNodeId 가
        // 세팅되면 runExecution 이 그 노드 1개만 실행하고 downstream 으로 진행하지
        // 않는다. previousExecutionId 의 상류 출력을 입력으로 pre-seed(미지정 시
        // 수동 입력 input 으로 대체). 두 값은 execution 컬럼으로 영속돼 큐 재조회
        // 후 runExecution 이 읽는다(dry_run/source_ip 선례).
        singleNodeId?: string;
        previousExecutionId?: string;
      }
    | {
        executedBy?: never;
        triggerId: string;
        // priority 3-tier(§4.3) — intake 큐 우선순위 계산 입력. `'webhook'`/`'schedule'`
        // (manual 은 executedBy variant 로 판정). 호출부(webhook/chat-channel/schedule)가
        // `Trigger.type` 을 전달; 미지정 시 execute() 가 `'webhook'` fallback.
        // ⚠️ 실행 이력 표시용 파생 필드 `Execution.triggerSource`(5-way)와 **다른 별개 필드**
        // 다 — 본 필드는 priority 계산 전용이고 `ExecutionRunJob` payload 에는 싣지 않는다
        // (§9.3 경계, execute() 에서 add priority 로만 소비).
        triggerType?: ExecutionRunTriggerType;
        // webhook/chat-channel 발화 시 호출 메타데이터 (§A.3 호출 이력, WH-MG-05).
        // sourceIp: hooks.service 의 extractClientIp 결과. responseCode: webhook 호출이
        // 받는 실제 HTTP 응답 코드(성공 = '202'). 둘 다 optional → schedule 등 비-HTTP
        // 트리거는 미전달(NULL 영속). DI/생성자 불변(추가 인자 아님).
        sourceIp?: string;
        responseCode?: string;
      }
    | { executedBy?: never; triggerId?: never; triggerType?: never }
  );

/**
 * 근거: [데이터 모델 개요 「참조의 소속」](CLE-PLAT-DATA#참조의-소속)
 *
 * 요청 본문의 참조는 저장 전에 막는다(1차 방어). 그 전에 저장된 트리거 · 스케줄의 `workflow_id`
 * 가 다른 워크스페이스를 가리키면 엔진이 id 로만 읽어 그 워크플로우를 실행했다. `execute()` 는
 * 이 값과 워크플로우의 워크스페이스가 다르면 없는 워크플로우와 같게 거부한다(2차 방어).
 */
export interface ExecuteWorkspaceScope {
  workspaceId: string;
}

/**
 * 워크플로우 실행 엔진의 단일 진입점.
 *
 * 책임 범위 (spec/5-system/4-execution-engine.md 참조):
 *
 *  - **그래프 순회**: 토폴로지 정렬 + back-edge 식별 → `runExecution` /
 *    `executeInline` 의 while-loop dispatch.
 *  - **노드 dispatch**: container (foreach/loop/map) / parallel / background /
 *    blocking (form/buttons/ai_conversation) / standard 분기. Strategy 패턴은
 *    NodeHandlerRegistry 가 type → handler 만 lookup 하고, 라이프사이클별
 *    dispatch 는 본 서비스가 담당.
 *  - **상태 머신**: PENDING → RUNNING → (WAITING_FOR_INPUT ↔ RUNNING)* → COMPLETED
 *    / FAILED / CANCELLED. `updateExecutionStatus` 가 NodeExecution 변경과
 *    함께 단일 트랜잭션으로 묶음 (§1.1, WARN #4).
 *  - **이벤트 발행**: WebsocketService 를 canonical sink 로 emit (§4.4 — 추가
 *    추상화 도입하지 않음).
 *  - **분산 실행**: ContinuationBusService (Redis pub/sub) 가 사용자 입력 fan-out,
 *    `execution_node_log` 테이블 (BIGSERIAL) 이 `executionPath` 응답의 노드 순서를 보장
 *    (§7.4). 재개와 재구동은 노드 실행 행을 읽는다.
 *  - **공개 API**: `execute` / `executeSync` / `executeAsync` / `executeInline` /
 *    `continueExecution` / `continueButtonClick` / `continueAiConversation` /
 *    `endAiConversation` / `cancelWaitingExecution`.
 *
 * ai-review WARNING #4 (2026-07-27, architecture/documentation) — 이 docblock
 * 이 서술하던 정적 줄 수("~4200줄")가 실측(8,422줄)의 절반 이하로 stale 했다.
 * god-class 분해가 진행 중인 파일은 편집마다 줄 수가 바뀌므로 하드코딩된
 * 수치를 다시 넣지 않는다 — 실측이 필요하면 `wc -l` 로 직접 재라. 분해
 * 로드맵/이력은 plan/complete/c1-engine-split.md 참조 (strangler-fig 단계별
 * stacked PR, `EngineDriver` 로 추출 서비스와 통신).
 */
// ─── Helper Interfaces moved to ./types/graph-dispatch.types.ts ─────────────
// `ExecutionGraphState` / `NodeDispatchLoopParams` 는 C-1 후속에서 leaf 타입
// 모듈로 이동 (engine-driver.interface.ts ↔ 본 파일 타입 레벨 순환 해소).

/**
 * `error.name === 'AbortError'` 판별 타입 가드. `AbortSignal.throwIfAborted()` /
 * `AbortController.abort()` / 핸들러의 수동 `err.name = 'AbortError'` 세팅 모두 커버.
 * executeNode catch 블록과 executeWithRetry 루프의 두 호출 지점을 단일 함수로 통일
 * (node-cancellation §5.1 / ai-review W10).
 *
 * `instanceof Error` 만으로는 부족: Jest VM sandbox 등 일부 환경에서 `DOMException`
 * (`AbortSignal.throwIfAborted()` 가 던지는 타입)이 다른 realm 의 `Error` 를 extends
 * 하기 때문에 `instanceof Error` 가 `false` 를 반환할 수 있다. `name` 비교를 우선해
 * 두 경우를 모두 포함한다.
 */
export function isAbortError(err: unknown): err is Error {
  if (err instanceof Error && err.name === 'AbortError') return true;
  // DOMException(AbortError) from AbortSignal.throwIfAborted() — in Jest VM
  // sandbox DOMException may not satisfy `instanceof Error` across realm
  // boundaries. Fallback: duck-type check on `name` only.
  if (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: unknown }).name === 'AbortError'
  ) {
    return true;
  }
  return false;
}

@Injectable()
export class ExecutionEngineService
  implements
    OnModuleInit,
    OnApplicationBootstrap,
    WorkflowExecutor,
    EngineDriver
{
  /** terminal 상태 집합 — 매 호출마다 재생성 방지 (SUMMARY I-5). */
  private static readonly TERMINAL_STATUSES = new Set<ExecutionStatus>([
    ExecutionStatus.COMPLETED,
    ExecutionStatus.FAILED,
    ExecutionStatus.CANCELLED,
  ]);

  /**
   * DB 가드(짝 전이 `FOR UPDATE` 잠금 · else 분기 조건부 UPDATE ·
   * `tryLockActiveExecutionAndSaveNodeExec`)가 쓰는 status SQL 목록. 상태 머신의
   * {@link nonTerminalStatuses} 에서 만든다(CLE-T-9WG82W). 손으로 맞춘 목록이 상태
   * 머신 opt-in 과 어긋나 재진입 짝 전이가 늘 0행이던 것이 ai-review CRITICAL #1
   * (2026-07-30)이었다. enum 값이라 인젝션 우려는 없다.
   *
   * 둘 중 하나를 고르는 규칙은 {@link guardStatusesSql} 한 곳에 있고, opt-in
   * 불변식은 `TransitionOptions` JSDoc 에 있다. 두 상수 이름은 CLE-EXEC-STATE
   * §원자성 보장 6 이 인용한다.
   */
  private static readonly NON_TERMINAL_STATUSES_SQL =
    ExecutionEngineService.toStatusesSql(nonTerminalStatuses());

  /** 재진입 opt-in 용 목록. 기본 목록에 `failed` 가 더해진다. */
  private static readonly NON_TERMINAL_OR_FAILED_STATUSES_SQL =
    ExecutionEngineService.toStatusesSql(
      nonTerminalStatuses({ allowRetryReentry: true }),
    );

  private static toStatusesSql(statuses: readonly ExecutionStatus[]): string {
    return statuses.map((status) => `'${status}'`).join(', ');
  }

  /** DB 가드가 잡을 status 목록을 opts 로 고른다. opt-in 일 때만 `failed` 가 들어간다. */
  private static guardStatusesSql(opts?: TransitionOptions): string {
    return opts?.allowRetryReentry
      ? ExecutionEngineService.NON_TERMINAL_OR_FAILED_STATUSES_SQL
      : ExecutionEngineService.NON_TERMINAL_STATUSES_SQL;
  }

  private readonly logger = new Logger(ExecutionEngineService.name);

  /**
   * PR2a — §8 active-running 누적 타임아웃.
   * `maxActiveRunningMs`: 한도(ms, 0=무제한, 기본 30분, env override 가능).
   *   모듈 초기화 시 1회 평가 — 변경은 인스턴스 재시작 후 반영.
   * `segmentStartMs`: 현재 active 세그먼트의 시작 시각(ms). RUNNING 진입 시 기록,
   *   이탈 시 누적분(`Execution.activeRunningMs`)에 합산 후 제거. 세그먼트는 한
   *   인스턴스 안에서 처리되므로 in-memory Map 으로 충분(누적값은 row 에 영속).
   *
   * **설계 불변식 (W5 명시)**:
   *   단일 Execution 은 한 번에 하나의 active 세그먼트만 처리된다(직렬화 불변).
   *   `execution-run` / `execution-continuation` 큐는 동일 Execution 에 대해 동시
   *   job 을 발행하지 않으므로 `segmentStartMs.set/delete` 쌍 상호 배제가 보장된다.
   *   continuation worker concurrency > 1 이어도 서로 다른 Execution 의 job 이므로
   *   동일 `executionId` 에 대한 `segmentStartMs` 경쟁 조건은 발생하지 않는다.
   *
   * **Graceful Shutdown under-count 허용 (W4 명시)**:
   *   SIGTERM 이후 진행 중 세그먼트가 다른 worker 에 재배달되면 해당 세그먼트의
   *   active 시간이 DB 에 누락(under-count)될 수 있다. 이는 over-count(실제보다 길게
   *   측정해 정상 실행을 조기 종료)보다 덜 위험하므로 의도적으로 허용한다.
   *   **PR4** stalled-job 재배달 + 세그먼트-start 영속 구현 시 flush 훅 추가를 검토한다
   *   (PR3 제어된 re-drive 는 세그먼트-start 를 영속하지 않아 under-count 미해소 —
   *   spec §Rationale "Graceful Shutdown … under-count 허용" 2026-07-04 정정).
   */
  private readonly maxActiveRunningMs = resolveMaxActiveRunningMs();
  private readonly segmentStartMs = new Map<string, number>();

  /**
   * executionId → 이 인스턴스가 돌리는 선형 세그먼트의 실행 신호 controller(CLE-T-6WSCPE).
   * {@link armSegmentAbort} 가 넣고 그 반환 함수가 뺀다. 세그먼트 하나에 하나만 둔다.
   */
  private readonly segmentAbortControllers = new Map<string, AbortController>();

  /**
   * ai-review W10 (2026-07-26) — `assertExecutionNotCancelled` 의 컨테이너
   * 아이템-경계 호출부({@link executeContainerBody})용 시간 기반 스로틀 상태.
   * `executionId` → 마지막으로 실제 DB 조회를 수행한 시각(ms, `Date.now()`).
   * `CONTAINER_CANCEL_CHECK_THROTTLE_MS` 미만 경과 시 DB 조회를 생략하고 직전
   * 결과(= 아직 취소되지 않음)를 재사용한다. `segmentStartMs` 와 동일하게 단일
   * 인스턴스 in-memory Map 으로 충분하다(재시작/재배달 시 소실돼도 다음 호출이
   * 새 baseline 을 세우므로 correctness 에 영향 없음 — 스로틀은 순수 최적화).
   *
   * **누수 방지**: execution 종료 지점 **3곳**에서 반드시 `delete` 한다 —
   * `finalizeRehydrationCleanup`, `runExecution` catch/finally, 그리고
   * `executeBackgroundSubgraph` finally (ai-review W14: background 본문은 부모와
   * executionId 를 공유하는데 fire-and-forget 이라 부모가 먼저 지운 뒤 다시 set 되어
   * 영구 잔류했다). 선형/Parallel 노드 경계 호출은 이 Map 을 쓰지 않으므로(매번 실제
   * 조회) 여기 등록되지 않는다.
   */
  private readonly containerCancelCheckedAtMs = new Map<string, number>();
  /**
   * Parallel 사전 검사와 병렬 분기 계획(CLE-T-8PAPKV). 노드 종류는 핸들러 레지스트리에
   * 묻는다. 생성자에서 만들고 람다는 `this` 가 아니라 생성자 인자를 잡는다. 이유는
   * {@link stuckRecoveryPort} 에 적었다.
   */
  private readonly parallelPrecheck: ParallelPrecheck;
  private readonly nodeKindOf: NodeKindOf;

  /**
   * ai-review W10 (2026-07-26) — 컨테이너 아이템 경계 cancel 가드의 스로틀 간격(ms).
   * 200~300ms 권장 범위의 중간값. 취소 관측이 이 간격만큼 늦어질 수 있는데,
   * `spec/conventions/node-cancellation.md` §2.2(CPU 바운드 / 즉시 완료 노드)가
   * 명시하듯 취소 전파는 애초부터 **best-effort** 계약이라 수백 ms 지연은 무해하다 — 노드 경계
   * (선형/Parallel 브랜치)는 이미 매번 실제 조회를 유지해 그 계약의 "노드 사이"
   * 관측 지연은 이 변경으로 늘지 않는다. 아이템 경계만 대상.
   */
  private static readonly CONTAINER_CANCEL_CHECK_THROTTLE_MS = 250;

  /** `setTimeout` 이 받는 최대 지연(2^31-1 ms). 넘기면 Node 가 1ms 로 바꿔 바로 실행한다. */
  private static readonly MAX_TIMER_DELAY_MS = 2_147_483_647;

  // exec-park D6 full B3 (2026-06-06) — in-memory continuation/barrier 머신 제거.
  // 옛 `pendingContinuations` Map(park coroutine resolver) + `firstSegmentBarriers`
  // (worker 슬롯 해제 배리어) + `armFirstSegmentBarrier`/`settleFirstSegment` 는
  // park 가 항상 코루틴을 해제(release)하고 재개가 §7.5 rehydration 단일 경로로
  // 일원화되면서 전부 불필요해졌다. worker 는 `runExecution` 을 직접 await 한다
  // (park=세그먼트 종료이므로 슬롯 점유 없음). SoT: exec-park-durable-resume.md §B3.

  /**
   * ai-review W2 — detached `runExecution` 의 setup 단계 throw(자체 try 진입 전)
   * 로 execution 이 terminal 마킹되지 못한 경우의 best-effort 마감. 이미 terminal
   * 이면(정상 경로 — runExecution 자체 catch 가 처리) no-op. 본 핸들러 자신이 다시
   * throw 해 unhandled rejection 을 만들지 않도록 전체를 격리한다.
   */
  private async failFirstSegmentSetup(
    executionId: string,
    error: unknown,
  ): Promise<void> {
    try {
      const row = await this.executionRepository.findOneBy({ id: executionId });
      // terminal 집합은 단일 출처(`TERMINAL_STATUSES`)로 비교한다 — 인라인 열거는
      // 원소가 조용히 빠질 수 있다.
      if (!row || ExecutionEngineService.TERMINAL_STATUSES.has(row.status)) {
        return;
      }
      const errMessage = error instanceof Error ? error.message : String(error);
      // `updateExecutionStatus` 는 `error` 를 늘 덮어쓴다. 전이 전에 이번 실패 값으로 맞춘다
      // ({@link buildExecutionStatusUpdateSql} 쓰기 범위 계약).
      row.error = { message: errMessage };
      row.finishedAt = new Date();
      if (row.startedAt) {
        applyResolvedDuration(row);
      }
      // ai-review WARNING #1 (2026-07-27, 7차 라운드) — 무가드 full-entity `save()`
      // 는 형제 종결 헬퍼(`finalizeFailedExecution`/`finalizeCancelledExecution`)가
      // 이미 닫은 것과 같은 클래스의 좁은 SELECT~UPDATE TOCTOU 를 재도입한다.
      // guarded `updateExecutionStatus`(`status IN (non-terminal)`) 경유로 교체해,
      // 위 reload 이후 동시 Stop 이 이미 DB 를 CANCELLED 로 커밋했다면 재마킹하지
      // 않는다. `row.status` 가 PENDING 이면(설정 자체가 RUNNING 진입 전에 이중
      // 실패한 극단 케이스) 상태머신이 PENDING→FAILED 를 의도적으로 금지하므로
      // (`state-machine.spec.ts` "disallow pending -> failed") `assertTransition`
      // 이 throw 하는데, 이는 이 함수 바깥의 best-effort try/catch 가 흡수한다 —
      // 상태머신을 우회해 강제로 FAILED 로 만드는 것보다 §7.1 stale 스윕에 위임하는
      // 편이 안전하다. `CoreEngineDriver` JSDoc 의 choke point 예외 참조.
      const persisted = await this.updateExecutionStatus(
        row,
        ExecutionStatus.FAILED,
      );
      if (!persisted) {
        this.logger.warn(
          `failFirstSegmentSetup(${executionId}): 동시 cancel 이 이미 terminal 로 ` +
            `선점 — FAILED 재마킹·EXECUTION_FAILED emit 을 모두 skip`,
        );
        return;
      }
      await this.eventEmitter.emitTerminalExecution(executionId, {
        type: 'failed',
        durationMs: resolveTerminalDurationMs(row),
        // DB 에 방금 쓴 `row.error` 를 그대로 싣는다 — 문자열을 따로 만들면 두 표현이
        // 갈린다(stalled 경로가 실제로 그렇게 어긋나 있었다).
        error: toTerminalErrorPayload(row.error),
      });
    } catch (markErr) {
      this.logger.error(
        `failFirstSegmentSetup(${executionId}) best-effort 마킹 실패: ${
          markErr instanceof Error ? markErr.message : String(markErr)
        }`,
      );
    }
  }

  /**
   * M-4 (06 concurrency) — `failFirstSegmentSetup` best-effort 마감 호출 + 그
   * 자체의 2차 실패를 로그로 흡수하는 쌍. fire-and-forget/worker catch 진입점
   * (`runExecutionFromQueue`·`executeAsync`)이 공유한다. 2차 실패가 재throw 되면
   * BullMQ worker 로 전파돼 동일 continuation 이중 재시도(double-exec)를 유발하거나
   * fire-and-forget 컨텍스트에서 unhandled rejection 이 되므로, 절대 전파하지 않고
   * 로그로만 관측한다.
   */
  private async failFirstSegmentSetupBestEffort(
    executionId: string,
    error: unknown,
  ): Promise<void> {
    await this.failFirstSegmentSetup(executionId, error).catch(
      (secondaryErr: unknown) => {
        this.logger.error(
          `failFirstSegmentSetup secondary error for ${executionId}: ${
            secondaryErr instanceof Error
              ? secondaryErr.message
              : String(secondaryErr)
          }`,
        );
      },
    );
  }

  /**
   * INFO #10 (Concurrency) — 실행 단위 LLM-default-config lookup 캐시.
   * Key: `${executionId}:${workspaceId}` → cached `Promise<boolean>`.
   *
   * 이전 구현은 `context.variables['__hasDefaultLlmConfig:<wsId>']` 에 저장
   * 했으나 parallel branch 가 `variables` 를 deep clone 한 뒤 (WARN #14) 부터
   * 브랜치별로 독립 호출이 발생해 N+1 회피 효과가 약화됐다. 인스턴스 필드로
   * 옮겨 모든 branch 가 같은 Promise 를 await 하도록 한다.
   *
   * Promise 자체를 저장하므로 동일 키에 대한 동시 호출이 한 번의 DB
   * findDefault 만 발동시킨다 (single-flight).
   *
   * 정리: `runExecution` 의 finally 블록에서 같은 executionId prefix 의
   * 항목을 일괄 삭제 (메모리 누수 차단).
   */
  private readonly llmDefaultConfigCache = new Map<string, Promise<boolean>>();

  /**
   * Sub-workflow 진입점에서 호출자-피호출자 workspace 격리를 강제한다 (W-6).
   *
   * **fail-closed**: 호출자 workspace 컨텍스트(`callerWorkspaceId`)가 없으면
   * 격리를 증명할 수 없으므로 거부한다. 모든 정당한 진입점
   * (`executeInline`/`executeSync`/`executeAsync`)은 부모 실행 컨텍스트의
   * `__workspaceId`(=`runExecution`/`rehydrateContext` 가 주입) 또는
   * `options.parentWorkspaceId`(handler 가 전달)로 항상 workspace 를 넘긴다.
   * 컨텍스트 누락은 정상 플로우가 아니라 미마이그레이션 경로의 신호이므로
   * 통과시키지 않고 `WORKFLOW_FORBIDDEN_WORKSPACE` 로 차단한다 (이전의 점진적
   * 도입용 fail-open 로그-후-통과를 대체).
   */
  private assertSameWorkspace(
    targetWorkspaceId: string,
    callerWorkspaceId: string | undefined,
  ): void {
    if (!callerWorkspaceId) {
      // 호출자 workspace 컨텍스트 누락 — 격리 증명 불가이므로 deny-by-default.
      throw new WorkflowForbiddenWorkspaceError(targetWorkspaceId);
    }
    if (targetWorkspaceId !== callerWorkspaceId) {
      throw new WorkflowForbiddenWorkspaceError(
        targetWorkspaceId,
        callerWorkspaceId,
      );
    }
  }

  constructor(
    @InjectRepository(Execution)
    private readonly executionRepository: Repository<Execution>,
    @InjectRepository(NodeExecution)
    private readonly nodeExecutionRepository: Repository<NodeExecution>,
    @InjectRepository(Node)
    private readonly nodeRepository: Repository<Node>,
    @InjectRepository(Edge)
    private readonly edgeRepository: Repository<Edge>,
    @InjectRepository(Workflow)
    private readonly workflowRepository: Repository<Workflow>,
    @InjectRepository(ExecutionNodeLog)
    private readonly executionNodeLogRepository: Repository<ExecutionNodeLog>,
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly handlerRegistry: NodeHandlerRegistry,
    private readonly contextService: ExecutionContextService,
    private readonly errorPolicyHandler: ErrorPolicyHandler,
    private readonly expressionResolver: ExpressionResolverService,
    private readonly eventEmitter: ExecutionEventEmitter,
    private readonly graphTraversal: GraphTraversalService,
    private readonly configService: ConfigService,
    private readonly llmService: LlmService,
    private readonly foreachExecutor: ForEachExecutor,
    private readonly loopExecutor: LoopExecutor,
    private readonly parallelExecutor: ParallelExecutor,
    @InjectQueue(BACKGROUND_EXECUTION_QUEUE)
    private readonly backgroundQueue: Queue<BackgroundExecutionJob>,
    @InjectQueue(EXECUTION_RUN_QUEUE)
    private readonly executionRunQueue: Queue<ExecutionRunJob>,
    private readonly continuationBus: ContinuationBusService,
    private readonly shutdownState: ShutdownStateService,
    private readonly businessMetrics: BusinessMetricsService,
    // CLE-T-S03WEV — 부팅 복구 스캔. 엔진 동작은 호출마다 포트로 넘겨 순환 DI 를 만들지 않는다.
    private readonly stuckRecovery: StuckExecutionRecoveryService,
    // C-1 step2 — AI 멀티턴 생명주기 위임 대상. orchestrator 가 ENGINE_DRIVER(=본
    // 엔진) 를 주입받으므로 순환 DI → forwardRef 로 해소.
    @Inject(forwardRef(() => AiTurnOrchestrator))
    private readonly aiTurnOrchestrator: AiTurnOrchestrator,
    // C-1 step3 — Form/Button blocking-interaction 위임 대상. 두 서비스가
    // ENGINE_DRIVER(=본 엔진) 를 주입받으므로 순환 DI → forwardRef 로 해소.
    @Inject(forwardRef(() => FormInteractionService))
    private readonly formInteraction: FormInteractionService,
    @Inject(forwardRef(() => ButtonInteractionService))
    private readonly buttonInteraction: ButtonInteractionService,
    // C-1 후속 ④ — RetryTurnService 역방향 주입 제거(engine→Retry 순환 DI 해소).
    // 외부 진입점(websocket.gateway·continuation processor)이 RetryTurnService 를
    // 직접 호출하므로 엔진은 더 이상 retry delegator 를 잔류시키지 않는다. 단방향
    // Retry→engine(ENGINE_DRIVER) 만 유지. AiTurn/Form/Button 은 dispatch-loop·
    // resume-registry 가 그래프 순회 중 위임하므로 forwardRef 양방향 유지.
    // 실행 실패 시 execution_failed 알림 발사 (spec/data-flow/8-notifications.md §1.1).
    // @Optional — 방대한 기존 TestingModule 셋업(4곳)이 mock provider 를 추가하지 않아도
    // 되도록 optional. **주의**: 본 서비스는 WebsocketModule 등과 forwardRef 순환 그래프에
    // 속해 NotificationsModule 보다 먼저 인스턴스화될 수 있어, 생성자 @Optional 주입이
    // undefined 로 남는다(과거 execution_failed 미발사 버그의 근인). 따라서 실제 사용 시엔
    // {@link getNotificationsService} 가 ModuleRef(strict:false)로 런타임 지연 해석한다.
    @Optional()
    private readonly notificationsService?: NotificationsService,
    @Optional()
    private readonly moduleRef?: ModuleRef,
  ) {
    this.nodeKindOf = (type) => handlerRegistry.getMetadata(type).kind;
    this.parallelPrecheck = new ParallelPrecheck(this.nodeKindOf);
  }

  private resolvedNotificationsService?: NotificationsService | null;

  /**
   * NotificationsService 를 안전하게 해석한다. 생성자 @Optional 주입이 순환 그래프
   * 인스턴스화 순서로 undefined 인 경우를 대비해 ModuleRef(strict:false)로 지연 해석하고
   * 결과를 캐시한다. 어느 경로로도 못 찾으면 undefined → 호출부가 no-op 한다.
   */
  private getNotificationsService(): NotificationsService | undefined {
    if (this.notificationsService) return this.notificationsService;
    if (this.resolvedNotificationsService !== undefined) {
      return this.resolvedNotificationsService ?? undefined;
    }
    let svc: NotificationsService | undefined;
    try {
      svc = this.moduleRef?.get(NotificationsService, { strict: false });
    } catch {
      svc = undefined;
    }
    this.resolvedNotificationsService = svc ?? null;
    return svc;
  }

  /**
   * perf #14 — 실행 경로마다 재조회되던 정적 env 2종의 read-once 캐시.
   * spec §1.6/§11 의 자매 env 들("모듈 로드 시 1회 읽음 — 변경은 인스턴스
   * 재시작 시 반영") 과 동일 규약. lifecycle hook 대신 lazy 초기화라 직접
   * 생성되는 단위 테스트에서도 안전하다 (`resolveExecutionRunWorkerConcurrency`
   * 의 read-once 정신과 정렬 — naming W2).
   */
  private maxNodeIterationsOnce: number | null = null;
  private parallelEngineFlagOnce: string | null = null;

  private resolveMaxNodeIterations(): number {
    return (this.maxNodeIterationsOnce ??= this.configService.get<number>(
      'MAX_NODE_ITERATIONS',
      100,
    ));
  }

  private resolveParallelEngineFlag(): string {
    return (this.parallelEngineFlagOnce ??= this.configService.get<string>(
      'PARALLEL_ENGINE',
      'v1',
    ));
  }

  onModuleInit(): void {
    // NOTE: 노드 핸들러 bootstrap (ALL_NODE_COMPONENTS 등록) 은 C-1 step1 에서
    // NodeBootstrapService 로 이전됨. 본 hook 은 큐 깊이 gauge 등록 전용 —
    // 핸들러 등록 책임 없음.
    // NF-OB-07 `clemvion.queue.depth` — 본 서비스가 소유한 두 큐의 깊이를 gauge 에
    // 등록한다 (continuation 큐는 ContinuationDlqMonitorService 가 별도 등록).
    this.businessMetrics.registerQueueDepthProvider(async () => {
      const queues: Array<{ name: string; queue: Queue }> = [
        { name: EXECUTION_RUN_QUEUE, queue: this.executionRunQueue },
        { name: BACKGROUND_EXECUTION_QUEUE, queue: this.backgroundQueue },
      ];
      return Promise.all(
        queues.map(async ({ name, queue }) => {
          const c = await queue.getJobCounts(
            'waiting',
            'active',
            'delayed',
            'failed',
          );
          return {
            queue: name,
            waiting: c.waiting ?? 0,
            active: c.active ?? 0,
            delayed: c.delayed ?? 0,
            failed: c.failed ?? 0,
          };
        }),
      );
    });
    // Phase 2 (workflow-resumable-execution): 옛 ContinuationBusService.on(...)
    // 기반 in-memory listener 등록은 완전 폐기됨 (full B3). continuation 처리는
    // BullMQ Worker (continuation-execution.processor.ts) 가 담당하며 본 서비스의
    // applyContinuation / applyCancellation / claimResumeEntry public
    // 메서드를 호출한다.
  }

  /**
   * 부팅 복구 스캔(`StuckExecutionRecoveryService.recoverStuckExecutions`)은 같은 모듈의
   * `ContinuationBusService.publisher` 가 초기화된 뒤에야 분산 lock 을 잡을 수 있다. NestJS 는 같은 모듈 내
   * providers 의 `onModuleInit` 호출 순서를 등록 순서로만 보장하므로,
   * `OnApplicationBootstrap` (모든 모듈의 `onModuleInit` 완료 후) 단계로
   * 미루어 race 를 원천적으로 회피한다.
   */
  async onApplicationBootstrap(): Promise<void> {
    // PR-G — `NodeHandlerRegistry.register` 가 이미 끝난 시점 (모든 모듈 init
    // 완료 후) 에서 metadata 정합성 일괄 검증. 누락 시 명시적 throw 로 부팅
    // 단계 차단 — silent skip 방지.
    this.handlerRegistry.assertConsistency();
    const port = this.stuckRecoveryPort();
    await this.stuckRecovery.recoverStuckExecutions(port);
    await this.stuckRecovery.watchAbandonedChildren(port);
  }

  /**
   * §7.1/§7.5 case B 재구동(+ §8 orphan pending cancel)을 **on-demand 로 1회 스캔**
   * 트리거한다(`StuckExecutionRecoveryService.recoverStuckExecutions` 전체 위임). 프로덕션에서는
   * recovery 가 부팅 시(onApplicationBootstrap)에만 돌지만, e2e 는 이미 부팅된
   * backend 를 재시작할 수 없어(in-network 러너) 재시작 크래시 re-drive 경로를
   * HTTP 로 검증할 수 없다. 본 메서드가 그 트리거를 제공한다 — 호출자
   * (`ExecutionsController`)가 `NODE_ENV==='test'` 로 엄격 게이팅하므로 프로덕션
   * 표면이 아니다. (운영용 on-demand recovery 트리거는 PR4 관측성으로 별도 검토.)
   */
  async runStuckRecoveryScan(): Promise<void> {
    const port = this.stuckRecoveryPort();
    await this.stuckRecovery.recoverStuckExecutions(port);
    await this.stuckRecovery.closeAbandonedChildren(port);
  }

  /**
   * 부팅 복구 스캔이 엔진에 맡기는 동작(CLE-T-S03WEV). 이 메서드들은 엔진 밖으로 공개하지 않는다.
   *
   * 필드 초기화 식으로 두지 않고 호출할 때 만든다. 엔진은 forwardRef 순환 DI 안에 있어 Nest 가
   * 임시 인스턴스를 만든 뒤 그 필드를 내보낼 인스턴스로 복사한다. 초기화 식의 화살표 함수는
   * 임시 인스턴스를 `this` 로 잡으므로 내보낸 인스턴스의 메서드 · 상태와 어긋날 수 있다.
   */
  private stuckRecoveryPort(): StuckRecoveryEnginePort {
    return {
      redriveStuckExecution: (executionId) =>
        this.redriveStuckExecution(executionId),
      recordRunningSegmentStart: (executionId) =>
        this.recordRunningSegmentStart(executionId),
      markQueueWaitTimeout: (executionId) =>
        this.markQueueWaitTimeout(executionId),
      announceAbandonedChild: (child) => this.announceAbandonedChild(child),
    };
  }

  /** 부른 서버를 잃어 닫은 자식 실행의 종결 이벤트와 지표를 낸다(CLE-EXEC-AWAIT). 행은 이미 닫혀 있다. */
  private async announceAbandonedChild({
    executionId,
    status,
    durationMs,
    error,
  }: AbandonedChild): Promise<void> {
    this.emitTerminalExecutionMetrics({ id: executionId, error }, status, true);
    if (status === ExecutionStatus.CANCELLED) {
      await this.emitCancellationEvent(executionId, {
        ...cancellationReasonFromError(error),
        durationMs,
        logContext: 'announceAbandonedChild',
      });
      return;
    }
    await this.eventEmitter.emitTerminalExecution(executionId, {
      type: 'failed',
      durationMs,
      error: toTerminalErrorPayload(error),
    });
  }

  /**
   * Phase 2 — BullMQ Worker (continuation-execution.processor.ts) 가 호출하는
   * dispatch entry. spec/5-system/4-execution-engine.md §7.5.
   *
   * 재개 경로는 §7.5 rehydration(`rehydrateAndResume`) 하나뿐이다. park 가 늘
   * 코루틴을 해제하므로 어느 인스턴스에도 깨울 in-memory resolver 가 없다.
   *
   * sentinel wrap (spec §10.9 — 'continue' 의 `{type:'form_submitted',formData}`)
   * 은 caller (continueExecution) 가 wrap 한 채로 전달되므로 본 메서드는
   * unwrap 없이 그대로 resolver 에 전달한다.
   *
   * @param executionId Execution UUID
   * @param nodeExecutionId WAITING_FOR_INPUT NodeExecution UUID (rehydration 1차 키)
   * @param payload type 별 형태 (form_submitted sentinel / button_click /
   *                ai_message / ai_end_conversation / sop_approval)
   */
  async applyContinuation(
    executionId: string,
    nodeExecutionId: string,
    payload: unknown,
  ): Promise<void> {
    // ai_message 길이 가드 (인-프로세스 직접 publish 우회 방어)
    if (
      typeof payload === 'object' &&
      payload !== null &&
      (payload as { type?: string }).type === 'ai_message' &&
      typeof (payload as { message?: unknown }).message === 'string' &&
      (payload as { message: string }).message.length >
        ExecutionEngineService.MAX_MESSAGE_LENGTH
    ) {
      this.logger.warn(
        `ai_message 길이 초과로 drop — execution=${executionId}, length=${
          (payload as { message: string }).message.length
        }`,
      );
      return;
    }

    // exec-park D6 full B3 — 단일 재개 경로(slow-path 일원화). park 가 항상
    // 코루틴을 해제(release)하므로 깨울 in-memory resolver 가 없다 →
    // §7.5 rehydration 으로만 재개한다. (옛 pendingContinuations fast-path 제거.)
    await this.rehydrateAndResume(executionId, nodeExecutionId, payload);
  }

  /**
   * Phase 2 — BullMQ Worker 가 호출하는 cancel dispatch.
   * (cancelWaitingExecution → bus.publish → worker pick up → applyCancellation)
   *
   * exec-park D6 full B3 — park 가 항상 코루틴을 해제하므로 깨울 in-memory resolver
   * 가 없다. durable WAITING 행을 `cancelParkedExecution` 으로 직접 CANCELLED 마감한다
   * (WAITING_FOR_INPUT 가드로 멱등 — 이미 terminal/RUNNING 이면 no-op).
   */
  async applyCancellation(executionId: string): Promise<void> {
    await this.cancelParkedExecution(executionId);
  }

  /**
   * Phase B (PR-B1) — park-release 로 in-memory 코루틴이 없는 WAITING 실행을
   * cancel 시 직접 terminal(CANCELLED) 로 마감한다. `WAITING_FOR_INPUT` 가드로
   * 멱등 — 이미 terminal 이거나 재개로 RUNNING 이면 affected=0 → no-op(중복 emit
   * 회피). 옛 fast-path 의 "coroutine 에 ExecutionCancelledError 주입 →
   * runExecution catch 가 CANCELLED + emit" 과 동일 종착점을 코루틴 없이 DB-레벨로
   * 달성한다.
   *
   * NodeExecution 도 함께 CANCELLED 로 마킹한다: Execution 만 CANCELLED 로 전이하고
   * NodeExecution 이 WAITING_FOR_INPUT 으로 잔류하면 UI 가 영구 WAITING 을 표시하고
   * `resolveWaitingNodeExecutionId` 가 stale WAITING row 를 매칭할 수 있다 (W1/W6).
   * `execution_id + status = WAITING_FOR_INPUT` 을 키로 단일 UPDATE — 해당 row 가
   * 없으면(이미 CANCELLED / resume 으로 COMPLETED) 멱등 no-op.
   *
   * park 가 코루틴을 늘 해제하므로 멀티턴 AI 대기도 이 함수로 마감한다(깨울
   * in-memory 코루틴이 없다).
   *
   * @remarks DB 오류는 내부 흡수 — 호출자에 예외 전파 없음 (best-effort cancel).
   *
   * ai-review WARNING #1 (2026-07-27) — Execution/NodeExecution 이중 UPDATE 를
   * `markWebChatIdleTimeout`(아래, 완전히 동형 연산)과 동일하게 **단일
   * 트랜잭션**으로 묶는다. 비-트랜잭션 2단계였을 때는 첫 UPDATE 커밋 후 둘째가
   * 실패(또는 그 사이 크래시)하면 NodeExecution 이 영구 WAITING 으로 잔류하고
   * Execution 만 CANCELLED 로 남는 불일치가 있었다.
   *
   * 잠금 순서는 Execution → NodeExecution 이다. 같은 두 행을 바꾸는 형제 경로
   * (`markWebChatIdleTimeout` · `finalizeStalledExhausted` · `claimResumeEntry`)도
   * 이 순서를 지킨다. 순서를 바꾸면 동시 실행 시 데드락이 날 수 있다.
   */
  private async cancelParkedExecution(executionId: string): Promise<void> {
    try {
      let cancelled = false;
      let cancelledDurationMs: number | null = null;
      const terminalFinishedAt = new Date();
      await this.dataSource.transaction(async (manager) => {
        const result = await manager
          .createQueryBuilder()
          .update(Execution)
          .set({
            status: ExecutionStatus.CANCELLED,
            finishedAt: terminalFinishedAt,
            // 엔티티 미로드 경로 — 같은 문장에서 계산하고 RETURNING 으로 되받는다.
            // `.returning()` 에는 속성 경로를 넘기고 raw 는 컬럼 이름으로 읽는다(근거는
            // `finalizeStalledExhausted` 의 같은 자리 주석).
            durationMs: () => TERMINAL_DURATION_MS_SQL,
          })
          .setParameter(TERMINAL_FINISHED_AT_PARAM, terminalFinishedAt)
          .where('id = :id', { id: executionId })
          .andWhere('status = :waiting', {
            waiting: ExecutionStatus.WAITING_FOR_INPUT,
          })
          .returning(['id', 'durationMs'])
          .execute();
        cancelledDurationMs = extractReturnedDurationMs(result);
        if ((result.affected ?? 0) === 0) {
          // 이미 terminal / 재개로 RUNNING — 멱등 no-op(cancelled=false 유지).
          return;
        }
        // 동반 WAITING NodeExecution 도 CANCELLED 로 마킹한다. Execution UPDATE 가
        // affected:1 이었으므로 여기까지 온 경우만 실행(멱등 안전).
        // `status = WAITING_FOR_INPUT` 가드: resume 으로 이미 COMPLETED/RUNNING 으로
        // 전이된 row 는 건드리지 않는다.
        await manager
          .createQueryBuilder()
          .update(NodeExecution)
          .set({
            status: NodeExecutionStatus.CANCELLED,
            finishedAt: new Date(),
          })
          .where('execution_id = :executionId', { executionId })
          .andWhere('status = :waiting', {
            waiting: NodeExecutionStatus.WAITING_FOR_INPUT,
          })
          .execute();
        cancelled = true;
      });
      if (!cancelled) return;
      // 커밋 이후 best-effort 부수효과 — DB 상태는 이미 원자적으로 일관(둘 다 cancelled).
      // park 시 이미 해제됐을 수 있는 in-memory 잔여(context/resolver/llm 캐시)를
      // 멱등 정리한다.
      this.finalizeRehydrationCleanup(executionId);
      await this.emitCancellationEvent(executionId, {
        durationMs: cancelledDurationMs,
        cancelledBy: 'user',
        logContext: 'cancelParkedExecution',
      });
    } catch (err) {
      this.logger.error(
        `cancelParkedExecution 실패 — execution=${executionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * `EXECUTION_CANCELLED` 를 emit 하되 emit 실패는 warn 으로 흡수한다 — cancel 은 이미 DB 에
   * commit 됐으므로 emit(WS/채널 통지) 실패가 취소 자체를 무효화해선 안 된다. 조건부 cancel
   * 4경로(`cancelParkedExecution`·`markExecutionCancelled`·`markQueueWaitTimeout`·
   * `markWebChatIdleTimeout`)가 공유하던 `try{emit}catch{warn}` 보일러플레이트를 단일화한다.
   * `error` 는 있을 때만 payload 에 실어 기존 방출 형태를 그대로 보존한다(예: `cancelParked` 는
   * error 없이 방출). `cancelledBy` 는 닫힌 3값 union(§6.5)에 고정.
   *
   * @param logContext 실패 로그 prefix — 호출 메서드 식별용.
   */
  private async emitCancellationEvent(
    executionId: string,
    opts: {
      cancelledBy: 'user' | 'system' | 'timeout';
      error?: { code: string; message: string };
      /**
       * EIA §6 — 종결 3종 전부에 실린다. **호출부는 모두 명시적으로 값을 넘긴다** —
       * 엔티티 기로드 경로는 계산값을, raw UPDATE 경로는 `RETURNING` 으로 되받은 영속값을
       * 넘긴다. 계산이 불가능하면 `null`(키는 유지). 종전 JSDoc 은 "엔티티가 없으면
       * 생략한다" 고 적었는데 **어느 호출부도 생략하지 않는다** (`11_09_44` documentation W6).
       */
      durationMs?: number | null;
      logContext: string;
    },
  ): Promise<void> {
    try {
      await this.eventEmitter.emitTerminalExecution(executionId, {
        type: 'cancelled',
        cancelledBy: opts.cancelledBy,
        // 값을 모르면 `null` — 키를 생략하면 "필드 없음" 과 구분되지 않는다.
        durationMs: opts.durationMs ?? null,
        // `error` 는 있을 때만 — 파사드가 키 부재를 보존한다(§6.5 user cancel).
        ...(opts.error ? { error: opts.error } : {}),
      });
    } catch (emitErr) {
      this.logger.warn(
        `${opts.logContext}: EXECUTION_CANCELLED emit 실패 (cancel 은 DB 반영됨) — execution=${executionId}: ${
          emitErr instanceof Error ? emitErr.message : String(emitErr)
        }`,
      );
    }
  }

  /**
   * [Spec EIA §3.4 EIA-RL-07 / §R19] 공개 웹채팅 위젯 idle-wait execution 회수 — 익명 위젯의
   * 모든 발급 토큰이 영구 만료된 park(`waiting_for_input`) execution 을 `cancelled` 로 마감한다.
   *
   * `cancelParkedExecution`(WAITING 가드 + 동반 NodeExecution cancel)와 `markQueueWaitTimeout`
   * (`error.code` + `cancelledBy:'timeout'` emit)의 합성이다. `§1.1` 전이표가 예약한
   * `waiting_for_input → cancelled` "타임아웃" 사유의 공개 위젯 구현이며, 후행 이벤트로 종료를 알린다.
   *
   * - **멱등·race-safe**: `status = WAITING_FOR_INPUT` 조건부 UPDATE — 재개로 이미 RUNNING/terminal
   *   이면 affected=0 → `false` 반환(중복 emit 회피). reaper 는 `true` 일 때만 토큰 revoke.
   * - **고객 요청 승인**: 승인을 기다리거나 결정을 아직 반영하지 않았거나 반영한 지 `graceMs` 가 지나지 않은 실행은
   *   취소하지 않는다. 회수 조회도 같은 조건으로 거르지만 조회와 취소 사이에 요청이 생기거나 결정이 반영될 수 있다.
   *   그래서 실행 행을 잠근 뒤에 다시 확인하고 해당하면 취소를 되돌린다(CLE-SOP-APPROVAL).
   * - **best-effort**: emit 실패는 warn(취소는 DB 반영됨). DB 오류는 내부 흡수(reaper 를 죽이지 않음).
   * - **public**: EIA reaper(`WebChatIdleReaperService`)가 다른 모듈에서 호출한다.
   *
   * - **잠금 순서**: Execution → NodeExecution. 형제 `cancelParkedExecution` ·
   *   `finalizeStalledExhausted` · `claimResumeEntry` 와 같다(데드락 방지).
   *
   * @param graceMs 회수 조회가 쓴 유예. 두 확인이 같은 기준을 쓰도록 호출 측이 넘긴다.
   * @returns 실제로 이 호출이 `waiting_for_input → cancelled` 전이를 일으켰으면 `true`.
   */
  async markWebChatIdleTimeout(
    executionId: string,
    graceMs: number,
  ): Promise<boolean> {
    const code = EngineErrorCode.WEBCHAT_IDLE_TIMEOUT;
    const message =
      'Execution cancelled: public web-chat widget idle-wait timeout';
    try {
      // Execution + 동반 WAITING NodeExecution 을 **단일 트랜잭션**으로 마감한다(형제
      // `cancelParkedExecution` 과 같은 Execution → NodeExecution 순서, review W1). 비-트랜잭션 2단계면 첫 UPDATE 커밋 후 둘째가
      // 실패할 때 NodeExecution 이 영구 WAITING 잔류하고 Execution 만 cancelled 로 남아, 다음 tick
      // (status=waiting_for_input 필터)에서도 재선정 안 돼 복구 경로가 없다 → 트랜잭션으로 원자화해
      // 롤백 시 execution 이 waiting 으로 남아 다음 tick 이 재시도하게 한다.
      let cancelled = false;
      let cancelledDurationMs: number | null = null;
      const terminalFinishedAt = new Date();
      await this.dataSource.transaction(async (manager) => {
        const result = await manager
          .createQueryBuilder()
          .update(Execution)
          .set({
            status: ExecutionStatus.CANCELLED,
            error: { code, message },
            finishedAt: terminalFinishedAt,
            durationMs: () => TERMINAL_DURATION_MS_SQL,
          })
          .setParameter(TERMINAL_FINISHED_AT_PARAM, terminalFinishedAt)
          .where('id = :id', { id: executionId })
          .andWhere('status = :waiting', {
            waiting: ExecutionStatus.WAITING_FOR_INPUT,
          })
          .returning(['id', 'durationMs'])
          .execute();
        cancelledDurationMs = extractReturnedDurationMs(result);
        if ((result.affected ?? 0) === 0) {
          // 이미 terminal / 재개로 RUNNING — 멱등 no-op(cancelled=false 유지).
          return;
        }
        if (await sopApprovalHoldsExecution(manager, executionId, graceMs)) {
          throw new IdleTimeoutHeldError();
        }
        // 동반 WAITING NodeExecution 도 CANCELLED 로 마킹(영구 WAITING UI·stale resolve 방지).
        await manager
          .createQueryBuilder()
          .update(NodeExecution)
          .set({
            status: NodeExecutionStatus.CANCELLED,
            finishedAt: new Date(),
          })
          .where('execution_id = :executionId', { executionId })
          .andWhere('status = :waiting', {
            waiting: NodeExecutionStatus.WAITING_FOR_INPUT,
          })
          .execute();
        cancelled = true;
      });
      if (!cancelled) return false;
      // 커밋 이후 best-effort 부수효과 — DB 상태는 이미 원자적으로 일관(둘 다 cancelled).
      // park 시 잔여 in-memory(context/resolver/llm 캐시) 멱등 정리.
      this.finalizeRehydrationCleanup(executionId);
      await this.emitCancellationEvent(executionId, {
        durationMs: cancelledDurationMs,
        cancelledBy: 'timeout',
        error: { code, message },
        logContext: 'markWebChatIdleTimeout',
      });
      this.eventEmitter.releaseExecutionRouting(executionId);
      return true;
    } catch (err) {
      if (err instanceof IdleTimeoutHeldError) return false;
      this.logger.error(
        `markWebChatIdleTimeout 실패 — execution=${executionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }

  /**
   * 재개 진입 원자 claim (CLE-EXEC-RECOVERY-REHYDRATE, 2026-07-02) — 비원자 SELECT 재검증 가드를
   * 대체한다. 대상 NodeExecution 을 `waiting_for_input` 조건으로 `running` 으로
   * 전이시키는 **조건부 UPDATE** 로 재개 진입을 획득한다. NodeExecution UPDATE 의
   * `affected>=1` 인 worker 만 재개를 진행하고, `affected=0`(다른 worker 가 이미
   * claim 했거나 terminal)이면 false → ack-and-discard.
   *
   * **짝 상태 단일 트랜잭션 (§1.1)**: claim 은 NodeExecution 과 **Execution** 의
   * `waiting_for_input → running` 전이를 **동일 트랜잭션**으로 묶는다. 이렇게 하지
   * 않으면 NodeExecution claim 후 Execution 전이 전 크래시 시 `NodeExecution=RUNNING`·
   * `Execution=WAITING_FOR_INPUT` 불일치가 남고, 그 NodeExecution=RUNNING 은
   * `recoverStuckExecutions`(Execution 대상)가 회수하지 못해 재claim 도 affected=0 으로
   * 막혀 영구 stuck 된다. 페어링으로 크래시 시 둘 다 RUNNING → `recoverStuckExecutions`
   * 가 Execution(+자식 NodeExecution) 을 30분 stale 회수한다.
   *
   * **잠금 순서 Execution → NodeExecution**: 같은 두 행을 한 트랜잭션에서 바꾸는 형제
   * 경로(`cancelParkedExecution` · `markWebChatIdleTimeout` · `finalizeStalledExhausted`)
   * 와 같은 순서로 잠근다. Execution 을 먼저 전이하고, NodeExecution claim 이
   * affected=0 이면 sentinel 로 롤백해 Execution 전이를 취소한다. 레이스 결정은
   * 여전히 NodeExecution `affected=1` 이 한다.
   *
   * check-then-act 창이 없어 멀티 인스턴스(인스턴스당 concurrency=1 이어도 인스턴스
   * 간 병렬)·§7.4 concurrency 상향 양쪽에서 "동일 turn 이중 실행 0" 불변식을
   * 기계적으로 보장한다 (§1.3 `_retryState` "affected=1 인 쪽만 진행" 패턴의 일반화).
   * claim 획득 후 rehydration 프로세스가 실패하면 `markNodeExecutionFailed`
   * (WAITING/RUNNING 둘 다 대상) 가 `RESUME_*` terminal 로 마감한다.
   */
  async claimResumeEntry(
    executionId: string,
    nodeExecutionId: string,
  ): Promise<boolean> {
    return this.claimWaitingEntry(executionId, nodeExecutionId);
  }

  /**
   * 승인 결정을 반영하러 온 job 의 재개 진입 claim. 고객 메시지와 같은 전이를 얻고, 같은 트랜잭션에서 요청이 아직
   * 반영할 수 있는 상태인지 확인한다. 아니면 전이를 되돌리고 false 다(CLE-SOP-APPROVAL 「저장과 반영」).
   *
   * 요청에 저장된 노드 실행으로 온 신호라서 노드 실행 ID 가 빈 job 을 그대로 통과시키지 않는다.
   */
  async claimSopApprovalEntry(
    executionId: string,
    nodeExecutionId: string,
    approvalRequestId: string,
  ): Promise<boolean> {
    if (
      !approvalRequestId ||
      !nodeExecutionId ||
      nodeExecutionId === '__no_node_exec__'
    ) {
      return false;
    }
    return this.claimWaitingEntry(executionId, nodeExecutionId, (manager) =>
      sopApprovalReadyToApply(manager, approvalRequestId, {
        executionId,
        nodeExecutionId,
      }),
    );
  }

  /**
   * 고객 입력이 claim 을 얻지 못한 까닭이 결정 턴인가. 참이면 입력을 버리지 않고 결정 턴이 끝난 뒤 다시 claim 한다
   * (CLE-SOP-APPROVAL 「저장과 반영」). `since` 는 입력을 큐에 넣은 시각이다.
   */
  async sopApprovalTookWait(
    nodeExecutionId: string,
    since: Date,
  ): Promise<boolean> {
    return sopApprovalTookWait(this.dataSource.manager, nodeExecutionId, since);
  }

  /**
   * {@link claimResumeEntry} 의 본체. `accepts` 를 주면 두 행을 얻은 뒤 물어보고 거짓이면 전이를 되돌린다.
   */
  private async claimWaitingEntry(
    executionId: string,
    nodeExecutionId: string,
    accepts?: (manager: EntityManager) => Promise<boolean>,
  ): Promise<boolean> {
    // legacy/skipped nodeExecutionId — status 가드 우회 (claim 없이 진행). 빈 문자열은
    // publisher 가 nodeExecutionId 를 채우지 못한 legacy 경로의 방어값(§7.5.1 사전
    // 검증을 이미 통과한 이후 도달)으로, sentinel 과 동일 취급한다.
    if (!nodeExecutionId || nodeExecutionId === '__no_node_exec__') {
      return true;
    }
    const claimed = await this.dataSource
      .transaction(async (manager) => {
        // (1) 짝 전이 — Execution 을 먼저 WFI→RUNNING (§1.1). 형제 경로
        //     (`cancelParkedExecution` · `markWebChatIdleTimeout` ·
        //     `finalizeStalledExhausted`)와 같은 Execution → NodeExecution 잠금
        //     순서를 지켜 데드락 표면을 없앤다. 재개 가능 상태(WAITING_FOR_INPUT ∪
        //     RUNNING)만 대상. affected=0 이면 Execution 이 이미 terminal(동시 cancel
        //     등) → 바뀐 행이 없으므로 그대로 discard 한다.
        const execRes = await manager
          .createQueryBuilder()
          .update(Execution)
          .set({ status: ExecutionStatus.RUNNING })
          .where('id = :id', { id: executionId })
          .andWhere('status IN (:...resumable)', {
            resumable: [
              ExecutionStatus.WAITING_FOR_INPUT,
              ExecutionStatus.RUNNING,
            ],
          })
          .execute();
        if ((execRes.affected ?? 0) === 0) return false;
        // (2) 레이스 결정자 — NodeExecution 조건부 claim. 동시 claim 은 (1) 의
        //     Execution 행 잠금에서 직렬화되고, 뒤에 온 쪽은 여기서 affected=0 이
        //     된다. 그때 throw(ResumeClaimNodeLostError)로 tx 를 롤백해 (1) 의
        //     Execution 전이도 취소한다 (→ discard).
        const nodeRes = await manager
          .createQueryBuilder()
          .update(NodeExecution)
          .set({ status: NodeExecutionStatus.RUNNING })
          .where('id = :id', { id: nodeExecutionId })
          .andWhere('status = :waiting', {
            waiting: NodeExecutionStatus.WAITING_FOR_INPUT,
          })
          .execute();
        if ((nodeRes.affected ?? 0) === 0) {
          throw new ResumeClaimNodeLostError();
        }
        if (accepts && !(await accepts(manager))) {
          throw new ResumeClaimNodeLostError();
        }
        return true;
      })
      .catch((err: unknown) => {
        // claim 패배 abort(sentinel)는 정상 discard 경로(false). 그 외 DB 오류는 전파.
        if (err instanceof ResumeClaimNodeLostError) return false;
        throw err;
      });
    if (claimed) {
      // active-running 세그먼트 시작 기록 (PR2a/§8) — claim 이 Execution→RUNNING 을
      // updateExecutionStatus 우회로 수행하므로 그 세그먼트 tracking 을 여기서 보정.
      this.recordRunningSegmentStart(executionId);
    }
    return claimed;
  }

  /**
   * §7.5 Resume after Restart (rehydration) — 단일 재개 경로의 본체.
   *
   * BullMQ Worker 가 사용자 입력을 받으면 어느 인스턴스에서든 본 메서드가:
   *   1. Execution / NodeExecution / Node 정의의 invariant 검증
   *   2. `rehydrateContext` — 끝난 노드의 NodeExecution 행으로
   *      ExecutionContext (nodeOutputCache / _restoredCalls / variables) 재구성
   *   3. `resumeFromCheckpoint` — 그래프 순회 재개. executeNode 를 거치지 않고
   *      (기존 NodeExecution row 가 이미 WAITING_FOR_INPUT) 도착 payload 를
   *      `dispatchResumeTurn` 으로 노드 타입별 resume 처리기에 넘긴 뒤 그래프
   *      traversal 을 평소대로 진행.
   *
   * **알려진 한계** (spec §7.5 의 RESUME_INCOMPATIBLE_STATE 사례):
   * - Multi-turn AI 노드의 `_resumeState` 는 보안상 DB 에 저장되지 않으므로
   *   (WARN #6) 인스턴스 재시작 후 재개 불가 — `RESUME_INCOMPATIBLE_STATE`.
   *
   * **에러 분류**:
   * - `RESUME_CHECKPOINT_MISSING` — Execution / NodeExecution / Node 데이터가
   *   부재 또는 invariant 위반 (state mismatch 포함).
   * - `RESUME_INCOMPATIBLE_STATE` — multi-turn AI 등 in-memory 전용 상태가
   *   영속 보존되지 않은 경우.
   * - `RESUME_FAILED` — 일반 런타임 실패. BullMQ attempts 소진 dead-letter.
   *
   * @param payload — sentinel/format wrapped 사용자 입력 (form_submitted,
   *                  button_click, ai_message 등). resume 처리기가 unwrap.
   */
  private async rehydrateAndResume(
    executionId: string,
    nodeExecutionId: string,
    payload: unknown,
  ): Promise<void> {
    let resolvedNodeExecutionId: string | null = null;
    try {
      const execution = await this.executionRepository.findOneBy({
        id: executionId,
      });
      // 재개 진입 원자 claim(CLE-EXEC-RECOVERY-REHYDRATE)이 진입 시 Execution 을 WFI→RUNNING 으로
      // 짝 전이시키므로(processor 경로), 여기서는 **재개 가능 상태**(WAITING_FOR_INPUT
      // = 미claim 직접 진입 / RUNNING = claim 획득)를 허용한다. terminal·부재만
      // checkpoint invariant 위반.
      if (
        !execution ||
        (execution.status !== ExecutionStatus.WAITING_FOR_INPUT &&
          execution.status !== ExecutionStatus.RUNNING)
      ) {
        throw new RehydrationError(
          'RESUME_CHECKPOINT_MISSING',
          `Execution ${executionId} not resumable (status=${execution?.status ?? 'absent'})`,
        );
      }

      // §7.5 / CCH-AD-05 — slow-path 재개 시 in-memory routing context 재등록.
      // execute() 등록과 동일 형태. terminal event 시 WebsocketService 가 자동 release.
      // (spec §4-execution-engine.md §7.5)
      if (execution.triggerId && execution.workflowId) {
        try {
          const chatChannel = extractChatChannelFromInput(execution.inputData);
          this.eventEmitter.registerExecutionRouting(executionId, {
            triggerId: execution.triggerId,
            workflowId: execution.workflowId,
            ...(chatChannel ? { chatChannel } : {}),
          });
        } catch (routingErr) {
          this.logger.warn(
            'routing context 재등록 실패 — best-effort, 실행 계속',
            {
              executionId,
              error:
                routingErr instanceof Error
                  ? routingErr.message
                  : String(routingErr),
            },
          );
        }
      }

      if (nodeExecutionId === '__no_node_exec__') {
        throw new RehydrationError(
          'RESUME_CHECKPOINT_MISSING',
          `Publisher 측 nodeExecutionId 미설정 (legacy path) — execution=${executionId}`,
        );
      }
      const nodeExec = await this.nodeExecutionRepository.findOneBy({
        id: nodeExecutionId,
      });
      // §7.5 재개 진입 가드. 프로덕션 경로에선 processor `claimResumeEntry` 원자
      // claim 이 이미 대상 row 를 WAITING_FOR_INPUT → RUNNING 으로 전이시킨 상태다
      // (레이스 안전은 그 claim 이 담당). 여기서는 **재개 가능 상태**(WAITING_FOR_INPUT
      // = 미claim 직접 진입 / RUNNING = claim 획득) 를 허용하고, terminal·부재만
      // checkpoint invariant 위반 → RESUME_CHECKPOINT_MISSING (catch 가
      // markNodeExecutionFailed 로 마감 — WAITING/RUNNING 둘 다 롤백 대상).
      if (
        !nodeExec ||
        (nodeExec.status !== NodeExecutionStatus.WAITING_FOR_INPUT &&
          nodeExec.status !== NodeExecutionStatus.RUNNING)
      ) {
        throw new RehydrationError(
          'RESUME_CHECKPOINT_MISSING',
          `NodeExecution ${nodeExecutionId} not resumable (status=${nodeExec?.status ?? 'absent'})`,
        );
      }
      resolvedNodeExecutionId = nodeExec.id;

      const node = await this.nodeRepository.findOneBy({ id: nodeExec.nodeId });
      if (!node) {
        throw new RehydrationError(
          'RESUME_CHECKPOINT_MISSING',
          `Node ${nodeExec.nodeId} 정의 부재 (execution=${executionId})`,
        );
      }

      const context = await this.rehydrateContext(execution, nodeExec);

      this.logger.log(
        `Rehydration start — execution=${executionId} waitingNode=${nodeExec.nodeId} (${node.type})`,
      );
      await this.resumeFromCheckpoint(execution, context, {
        node,
        nodeExec,
        payload,
      });
      // 주의: `resumeFromCheckpoint` 는 내부 드라이브(`driveResumeAwaited` 또는
      // `driveCallStackResume`)를 **await** 해 재개 구동 전체를 완료한다 (exec-park D6
      // full B3 이후 fire-and-forget 모델 제거). 따라서 본 로그는 입력 처리 +
      // 그래프 순회 + 종결이 완료된 시점이다.
      this.logger.log(
        `Rehydration completed (drive awaited) — execution=${executionId} waitingNode=${nodeExec.nodeId}`,
      );
    } catch (err) {
      // 본 catch 는 `resumeFromCheckpoint` 내 드라이브(driveResumeAwaited /
      // driveCallStackResume)가 예외를 완전 흡수하고 반환하므로, invariant 검증 /
      // rehydrateContext / resumeFromCheckpoint 의 pre-check·graph load 단계에서
      // throw 된 경우에 도달한다. rehydrateContext 가 생성한 in-memory context /
      // config 캐시를 여기서 정리한다 — 미정리 시 동일 executionId 재시도가 오염된
      // context 를 재사용한다. (`finalizeRehydrationCleanup` 은 멱등.)
      this.finalizeRehydrationCleanup(executionId);
      if (err instanceof RehydrationError) {
        // W19: internal identifiers は structured params へ — error.message は
        // コード分類のみ。BullMQ DLQ Board / 外部ログ集積への情報漏洩防止.
        this.logger.warn('Rehydration failed', {
          code: err.code,
          executionId,
          nodeExecutionId,
        });
        await this.markExecutionCancelled(executionId, err.code);
        if (resolvedNodeExecutionId) {
          await this.markNodeExecutionFailed(resolvedNodeExecutionId, err.code);
        }
        return;
      }
      // ExecutionCancelledError 는 resumeFromCheckpoint 가 자체적으로 CANCELLED
      // 마킹 후 정상 종결하므로 여기까지 도달하지 않는다 (방어적 분기).
      if (err instanceof ExecutionCancelledError) {
        this.logger.log('Rehydration cancelled mid-flight', { executionId });
        return;
      }
      const stack = err instanceof Error ? err.stack : undefined;
      this.logger.error('Rehydration unexpected error', stack, {
        executionId,
        nodeExecutionId,
      });
      await this.markExecutionCancelled(executionId, 'RESUME_FAILED');
      if (resolvedNodeExecutionId) {
        await this.markNodeExecutionFailed(
          resolvedNodeExecutionId,
          'RESUME_FAILED',
        );
      }
    }
  }

  /**
   * Phase 2.3a — ExecutionContext 재구성 (spec §7.5).
   *
   * 우선순위:
   *   1. `ExecutionContextService.getContext(executionId)` 가 살아있으면 그대로
   *      사용 (단일 process 재진입 — 거의 발생하지 않음).
   *   2. 없으면 새로 생성하고 DB 의 `node_execution` 행으로 채운다.
   *
   * 채워지는 항목:
   *   - `variables` — workflow.workspace 의 `__workspaceId / Name / Timezone`.
   *   - `nodeOutputCache` — 끝난 노드의 최신 출력. 에러 포트로 끝난 노드도 넣는다
   *     (`restoreFinishedNodes`).
   *   - Waiting node 의 outputData (status=waiting_for_input + meta) — 별도 set
   *     해 graph loop 의 blocking check 가 인식.
   *   - `_restoredCalls` — 호출별로 끝난 노드. 이어서 실행할 노드를 여기서 구한다
   *     (`restoreFrame`). 살아 있는 context 를 쓸 때도 행에서 새로 읽는다.
   *   - `conversationThread` — park 시 durable commit 된
   *     `Execution.conversation_thread` 스냅샷에서 `rehydrateConversationThread`
   *     로 무손실 복원 (spec §6.2/§7.5, conversation-thread §4·§8.4). NULL(park
   *     이력 없음/배포 이전 row)이면 빈 thread (회귀 없음).
   *   - `variables` — `Execution.user_variables` 스냅샷에서 사용자 정의 변수를
   *     merge 한 뒤 시스템 `__*` 변수를 덮어쓴다 (spec §6.1/§6.2/§7.5).
   *     반환 context.variables 에는 user_variables 스냅샷이 merge 됨.
   *
   * 채워지지 않는 항목 (의도적):
   *   - `_resumeState` — multi-turn AI 의 in-memory 전용 (WARN #6). 영속 보존 X
   *     → 후속 `resumeFromCheckpoint` 가 ai_conversation 케이스를 거부.
   *
   * @internal — EngineDriver 계약(ENGINE_DRIVER)을 통해서만 호출. 모듈 외부 직접 참조 금지.
   */
  // C-1 step4 — EngineDriver member (RetryTurnService.applyRetryLastTurn 가 driver 경유).
  public async rehydrateContext(
    execution: Execution,
    // case A(waiting 재개)는 waiting NodeExecution 을 전달해 그 봉투를 복원한다.
    // case B(크래시 re-drive, §7.5)는 waiting 노드가 없으므로 null — 끝난 노드만
    // 복원한다.
    waitingNodeExec: NodeExecution | null,
    // 이어서 실행할 노드의 행. 어느 호출 안에 있는지로 끝난 노드를 나눈다. 크래시한 AI 턴을 다시 돌릴 때는
    // 대기 봉투 없이 이 값만 넘긴다.
    anchor: NodeExecution | null = waitingNodeExec,
  ): Promise<ExecutionContext> {
    const existing = this.contextService.getContext(execution.id);
    if (existing) {
      const { calls } = await this.restoreFinishedNodes(execution.id, anchor);
      existing._restoredCalls = calls;
      return existing;
    }

    const workflow = await this.workflowRepository.findOne({
      where: { id: execution.workflowId },
      relations: { workspace: true },
    });
    if (!workflow) {
      throw new RehydrationError(
        'RESUME_CHECKPOINT_MISSING',
        `Workflow ${execution.workflowId} 부재 (execution=${execution.id})`,
      );
    }
    const workspaceTimezone = workflow.workspace?.settings?.['timezone'];
    const workspaceName = workflow.workspace?.name;

    const context = this.contextService.createContext(
      execution.id,
      execution.workflowId,
      {
        initialVariables: {
          // 사용자 정의 variables 무손실 복원 (spec §6.1/§6.2/§7.5) — park 시
          // `Execution.user_variables` 에 durable commit 된 스냅샷에서 정규화 복원.
          // NULL(park 이력 없음/배포 이전 row)이면 빈 객체(회귀 없음). 시스템 `__*`
          // 는 아래에서 재주입하므로, user vars 를 먼저 펼쳐 충돌 시 `__*` 가 이긴다.
          ...this.rehydrateUserVariables(execution.userVariables),
          __workspaceId: workflow.workspaceId ?? '',
          __workspaceName:
            typeof workspaceName === 'string' ? workspaceName : '',
          __workspaceTimezone:
            typeof workspaceTimezone === 'string' ? workspaceTimezone : '',
          // dry-run 플래그 복원(재개). 핸들러는 `context.variables.__dryRun === true` 로
          // 부수효과 판정을 한다(CLE-EXEC-RERUN 「부수효과 판정」).
          __dryRun: execution.dryRun ?? false,
        },
        recursionDepth: execution.recursionDepth,
        // conversationThread 무손실 복원 (spec §6.2/§7.5, conversation-thread
        // §4·§8.4). park 시 durable commit 된 `Execution.conversation_thread`
        // 스냅샷에서 thread 를 정규화 복원한다 — 빈 thread 리셋으로 인한 대화
        // 맥락 소실(runningSummary 포함)을 제거. NULL(park 이력 없음/배포 이전
        // row)이면 rehydrateConversationThread 가 빈 thread 를 반환(회귀 없음).
        conversationThread: rehydrateConversationThread(
          execution.conversationThread,
        ),
        // $trigger 소스 — durable inputData(webhook payload)에서 추출·주입한다
        // (spec/5-system/5-expression-language §4.5). manual/schedule 은 undefined
        // → $trigger = {}. 재수화(§7.5)에서도 inputData 로 동일 복원되어 비지 않는다.
        triggerData: extractTriggerData(execution.inputData),
      },
    );
    const { calls, outputs } = await this.restoreFinishedNodes(
      execution.id,
      anchor,
    );
    context._restoredCalls = calls;
    for (const [nodeId, { structured, flat }] of outputs) {
      this.contextService.setNodeOutputs(
        this.contextKeyOf(context),
        nodeId,
        structured,
        flat,
      );
    }

    // Waiting node 의 outputData 복원 — 평면 캐시에는 저장된 대기 봉투(status=
    // waiting_for_input + meta.interactionType)를 그대로 두고 재개 처리기가 그 값을
    // 읽는다. 구조화 캐시는 같은 저장 값에서 만든다(CLE-T-CE5YR3). case B(크래시
    // re-drive)는 waiting 노드가 없어 waitingNodeExec=null → 이 블록 skip(완료 노드만
    // 위에서 복원됨).
    if (waitingNodeExec?.outputData) {
      this.contextService.setNodeOutputs(
        this.contextKeyOf(context),
        waitingNodeExec.nodeId,
        storedOutputAsStructured(waitingNodeExec.outputData),
        waitingNodeExec.outputData,
      );
    }

    return context;
  }

  /** 끝난 노드를 호출별로 읽는다({@link loadFinishedNodes}). */
  private restoreFinishedNodes(
    executionId: string,
    anchor: NodeExecution | null,
  ): Promise<FinishedNodes> {
    return loadFinishedNodes(executionId, anchor, {
      nodeExecutions: this.nodeExecutionRepository,
      nodes: this.nodeRepository,
    });
  }

  /**
   * 그래프 하나를 이어서 실행할 준비를 한다. 그 그래프의 호출에서 끝난 노드를 시작한 순서대로 다시 따라가 실행할 차례가 된
   * 노드를 구한다(`GraphTraversalService.replaySteps`). `depth` 는 맨 바깥이 0 이고 `callCount` 는 이어서 실행할 그래프
   * 수다.
   *
   * 서브 워크플로우의 트리거는 행을 남기지 않는다. 호출할 때(`executeInline`)처럼 호출 입력을 트리거의 출력으로 넣는다. 호출
   * 입력은 그 호출에서 처음 시작한 노드(비활성 노드 제외)의 입력에서 읽고, 알 수 없으면 `workflowInput` 을 쓴다.
   */
  private restoreFrame(
    context: ExecutionContext,
    graphState: ExecutionGraphState,
    opts: {
      depth: number;
      callCount: number;
      workflowInput: Record<string, unknown>;
    },
  ): RestoredFrame {
    const restoredCount = context._restoredCalls?.length ?? opts.callCount;
    // 가장 안쪽 그래프는 이어서 돌릴 때마다 한 번만 준비하므로 경고도 한 번만 남는다.
    if (restoredCount !== opts.callCount && opts.depth === opts.callCount - 1) {
      this.logger.warn(
        `Restored call count ${restoredCount} differs from the saved call chain ${opts.callCount} (execution=${context.executionId}); finished nodes are not split by call`,
      );
    }
    const { steps, firstInput } = restoredCallOf(
      context._restoredCalls,
      opts.depth,
      opts.callCount,
    );
    if (opts.depth === 0) {
      return {
        graphState,
        ...this.graphTraversal.replaySteps(graphState, steps),
        input: opts.workflowInput,
      };
    }
    const triggerIds = graphState.sortedNodeIds.filter((nodeId) => {
      const node = graphState.nodeMap.get(nodeId);
      return node?.category === NodeCategory.TRIGGER && !node.isDisabled;
    });
    const input =
      callInputOf(firstInput, triggerIds, graphState.incomingEdgeMap) ??
      opts.workflowInput;
    for (const nodeId of triggerIds) {
      this.contextService.setNodeOutputs(
        this.contextKeyOf(context),
        nodeId,
        { config: {}, output: input },
        input,
      );
    }
    const triggerSteps = triggerIds.map((nodeId): RestoredStep => ({
      rowId: nodeId,
      nodeId,
      routing: routingOf(input),
      opensNext: true,
    }));
    return {
      graphState,
      ...this.graphTraversal.replaySteps(graphState, [
        ...triggerSteps,
        ...steps,
      ]),
      input,
    };
  }

  /**
   * Workflow id 로 graph state 를 한 번에 재구축. `runExecution` /
   * `resumeFromCheckpoint` / `resumeGraphAfterRetry` 3 곳에서 공유 (이전엔
   * 동일 패턴이 3중 복제 — PR #365 ai-review WARNING #11 해소).
   *
   * 책임:
   *   - `nodeRepository.findBy` / `edgeRepository.findBy` 로 DB 로드
   *   - `buildGraph` → topological filtering (container child / tool area 제외)
   *   - `identifyBackEdges` + `topologicalSort` → forward edges 기반 정렬
   *   - `sortedIndexMap` + `graphTraversal.buildEdgeIndexes` (back / outgoing / incoming)
   *   - `nodeMap` 생성 + `MAX_NODE_ITERATIONS` config 로드
   *
   * 본 helper 자체는 호출자의 nodeOutputCache / executedNodes / reachable 등
   * traversal 상태를 다루지 않는다 — 호출자가 helper 결과를 seed 입력으로 사용한다.
   *
   * @throws {Error} DB 조회 실패(`nodeRepository`/`edgeRepository`) 또는 그래프 빌드
   *   단계(`buildGraph` / `topologicalSort` / `buildEdgeIndexes`) 오류 — 호출자의
   *   catch 블록이 처리한다.
   *
   * @internal — EngineDriver 계약(ENGINE_DRIVER)을 통해서만 호출. 모듈 외부 직접 참조 금지.
   */
  // C-1 step4 — EngineDriver member (RetryTurnService.resumeGraphAfterRetry 가 driver 경유).
  public async loadAndBuildGraph(
    workflowId: string,
  ): Promise<ExecutionGraphState> {
    const nodes = await this.nodeRepository.findBy({ workflowId });
    const edges = await this.edgeRepository.findBy({ workflowId });
    const { graphNodes, graphEdges } = buildGraph(nodes, edges);
    const { forwardEdges, backEdges } = identifyBackEdges(
      graphNodes,
      graphEdges,
    );
    const sortedNodeIds = topologicalSort(graphNodes, forwardEdges);
    const sortedIndexMap = new Map<string, number>();
    for (let i = 0; i < sortedNodeIds.length; i++) {
      sortedIndexMap.set(sortedNodeIds[i], i);
    }
    const { backEdgeMap, outgoingEdgeMap, incomingEdgeMap } =
      this.graphTraversal.buildEdgeIndexes(
        graphEdges,
        backEdges,
        sortedIndexMap,
      );
    const nodeMap = new Map(nodes.map((n) => [n.id, n]));
    const maxNodeIterations = this.resolveMaxNodeIterations();
    return {
      nodes,
      edges,
      graphEdges,
      forwardEdges,
      backEdges,
      sortedNodeIds,
      sortedIndexMap,
      backEdgeMap,
      outgoingEdgeMap,
      incomingEdgeMap,
      nodeMap,
      maxNodeIterations,
    };
  }

  /**
   * 재진입(park-resume / stalled-redelivery re-drive) 시 `runNodeDispatchLoop`
   * 에 넘길 workflowInput. durable `Execution.inputData` 를 재사용한다 — 재진입
   * 시 아직 실행되지 않은 no-incoming 진입 노드(Manual Trigger)가 원래의 트리거
   * 입력(`{ parameters, __triggerSource, ... }`)을 받아 `output.parameters` 를
   * 정상 산출하게 한다. 빈 객체로 대체하면 트리거가 `input={}` 를 받아
   * `output.parameters:{}` 가 되고 다운스트림 `$node[...].output.parameters` /
   * `$params` 표현식이 전부 빈값이 된다. 이미 완료된 노드는 skip 되므로 이 값은
   * predecessor 미실행 노드(진입 트리거 + back-edge 재진입 타깃 등 `gatherNodeInput`
   * 폴백이 닿는 지점)에만 영향하며, 실제 실행 경로도 동일 폴백을 쓴다.
   *
   * **의도적 예외**: AI multi-turn retry 재진입(`retry-turn.service.ts`
   * `resumeGraphAfterRetry`)은 이 helper 를 쓰지 않고 `input: {}` 를 유지한다 —
   * 완료된 중간 AI 노드를 `_retryState` 로 재구동하므로 진입 트리거가 재실행되지
   * 않고, 그 경로의 `$input.*` 미해소는 spec 5-system/4-execution-engine.md §retry
   * 에 문서화된 동작이다.
   */
  private reentryWorkflowInput(
    savedExecution: Execution,
  ): Record<string, unknown> {
    return savedExecution.inputData ?? {};
  }

  /**
   * Pointer 기반 node dispatch loop — `resumeFromCheckpoint` 와
   * `resumeGraphAfterRetry` 가 공유 (이전엔 약 175라인 중복 — PR #365 ai-review
   * WARNING #10 해소).
   *
   * 호출자가 helper 호출 **전에** 처리:
   *   - graph state 구축 (`loadAndBuildGraph`)
   *   - reachable seed. 처음 실행이면 트리거와 들어오는 연결선이 없는 노드, 이어서 실행하면
   *     `GraphTraversalService.replaySteps` 의 결과와 시작 노드
   *   - 시작 노드의 `executedNodes.add` + `propagateReachability` + back-edge
   *     처리 → params.pointer 도출
   *   - `nodeExecutionCount` 초기 entry — **시작 노드는 0 으로 set** (WARNING #16
   *     해소: 첫 +1 이 1 이 되어 MAX_NODE_ITERATIONS=1 환경에서 false positive
   *     방지. 이전 1 초기값은 back-edge 재방문 시 2 가 되어 곧장 한도 초과)
   *
   * 호출자가 helper 호출 **후에** 처리:
   *   - Execution.COMPLETED 마감 + lastNode outputData seed + EXECUTION_COMPLETED emit
   *
   * Loop 내부 동작 (한 노드 visit 당):
   *   1. pointer / reachable / count 가드 (MAX_NODE_ITERATIONS 초과 시 throw)
   *   2. isDisabled → handleDisabledNode + pointer++
   *   3. gatherNodeInput → executeNode (한 번만 호출, parallel 분기에서도 재사용 — WARNING #14)
   *   4. dispatchKind 별 (container / background / parallel) 후속 처리
   *   5. blocking node (form / button / AI multi-turn) → waitForX
   *   6. propagateReachability + back-edge 처리 → pointer 갱신
   *
   * @returns `{ parked: boolean; lastExecutedNodeId?: string }` — `parked: true` 이면 루프가 blocking node
   *   (`waitForX`)에서 PARK_RELEASED 를 수신해 park 로 종료(top-level fresh park,
   *   caller 가 세그먼트 종료 처리). `parked: false` 이면 루프가 정상 완료(다음
   *   노드 없음 또는 완료 경로). 양 경우 모두 caller 가 후속 cleanup 을 수행한다.
   *   `lastExecutedNodeId` 는 이 루프가 마지막으로 실행한 노드다. 꺼진 노드 · 닿지 않은 노드는 세지 않고,
   *   루프가 노드를 하나도 실행하지 않았으면 비어 있다. 중첩 재개 frame 의 결과(`driveResumeFrame`)가
   *   `executeInline` 과 같은 기준(CLE-NODE-SUBWF 「최종 노드 출력」)을 쓰도록 돌려준다.
   *   spec §4.x `runNodeDispatchLoop` 반환 계약 (SPEC-DRIFT W3 — 코드 동작이 옳고
   *   spec 이 따라온다; spec 갱신은 spec-update-execution-engine.md 참조).
   * @throws {Error} `MAX_NODE_ITERATIONS` 초과 — 노드 순환 한도 초과 메시지 포함.
   *   호출자의 catch 블록이 실행 실패로 마감한다.
   * @throws {ExecutionCancelledError} 실행 취소 신호 수신 — 호출자의 catch 블록이
   *   처리한다.
   *
   * @internal — EngineDriver 계약(ENGINE_DRIVER)을 통해서만 호출. 모듈 외부 직접 참조 금지.
   */
  // C-1 step4 — EngineDriver member (RetryTurnService.resumeGraphAfterRetry 가 driver 경유).
  public async runNodeDispatchLoop(
    params: NodeDispatchLoopParams,
  ): Promise<{ parked: boolean; lastExecutedNodeId?: string }> {
    const {
      executionId,
      savedExecution,
      context,
      graphState,
      executedNodes,
      reachable,
      nodeExecutionCount,
      input,
      dispatchMeta,
      callTimeout,
    } = params;
    const {
      nodes,
      edges,
      graphEdges,
      forwardEdges,
      backEdges,
      sortedNodeIds,
      outgoingEdgeMap,
      incomingEdgeMap,
      nodeMap,
      maxNodeIterations,
    } = graphState;
    let pointer = params.pointer;
    let lastExecutedNodeId: string | undefined;

    const disarmSegmentAbort = this.armSegmentAbort(savedExecution, context);
    try {
      while (pointer < sortedNodeIds.length) {
        // 노드 사이마다 서버 쪽 중단 · 시간 한도 · 외부 cancel 을 본다(CLE-T-ST51H4).
        await this.assertNodeBoundary(executionId, context.abortSignal, {
          timeLimitOf: savedExecution,
        });
        callTimeout?.throwIfExpired();
        const nodeId = sortedNodeIds[pointer];
        const node = nodeMap.get(nodeId);
        if (!node) {
          pointer++;
          continue;
        }
        if (!reachable.has(nodeId)) {
          pointer++;
          continue;
        }
        const count = (nodeExecutionCount.get(nodeId) ?? 0) + 1;
        nodeExecutionCount.set(nodeId, count);
        if (maxNodeIterations > 0 && count > maxNodeIterations) {
          throw new Error(
            `Node "${node.label ?? node.type}" exceeded maximum iteration count (${maxNodeIterations}). ` +
              `Set MAX_NODE_ITERATIONS=0 for unlimited.`,
          );
        }
        if (node.isDisabled) {
          await this.handleDisabledNode(
            executionId,
            nodeId,
            node,
            context,
            executedNodes,
          );
          pointer++;
          continue;
        }
        const nodeInput = this.gatherNodeInput(
          nodeId,
          graphEdges,
          executedNodes,
          context,
          input,
          incomingEdgeMap,
        );
        const ranParallel = await this.executeAndDispatchNode({
          node,
          allNodes: nodes,
          allEdges: edges,
          context,
          executionId,
          executedNodes,
          executionMeta: dispatchMeta,
          nodeInput,
          nodeMap,
          outgoingEdgeMap,
          // PR #364 (default ON) 정책 정합 — runExecution / resumeFromCheckpoint
          // 가 모두 'v1' default. helper 도 동일 default 사용해 retry 경로의
          // 우연한 'off' default (PR #365 잔재) 도 동시 통일.
          parallel:
            this.resolveParallelEngineFlag() === 'v1'
              ? { forwardEdges, backEdges, outgoingEdgeMap, reachable }
              : undefined,
        });
        lastExecutedNodeId = nodeId;
        if (ranParallel) {
          pointer++;
          continue;
        }

        // Blocking nodes (form / button / AI multi-turn — downstream 에 존재할 수
        // 있음, 정상 흐름과 동일하게 처리).
        const downstreamOutput = context.nodeOutputCache[node.id] as
          Record<string, unknown> | undefined;
        if (downstreamOutput?.status === 'waiting_for_input') {
          // M-4 — park 진입 분기(form/buttons/ai)를 parkEntryRegistry 로 일원화
          // (resume 측 dispatchResumeTurn 과 대칭). Phase B (PR-B1·B2) — resume/retry
          // 드라이브가 downstream blocking 노드에 도달해 fresh park 하면 release 해
          // PARK_RELEASED 수신 시 이 드라이브 세그먼트를 종료하고 { parked:true } 를
          // caller(driveResumeAwaited / resumeGraphAfterRetry)로 올려 코루틴을 해제한다.
          const parkSignal = await this.dispatchParkEntry({
            savedExecution,
            executionId,
            node,
            context,
            graphEdges,
          });
          if (parkSignal === PARK_RELEASED) return { parked: true };
        }

        pointer = this.graphTraversal.advanceFrom(
          graphState,
          pointer,
          context.nodeOutputCache,
          reachable,
        );
      }
    } catch (err) {
      // exec-park D6 — 그래프 순회 중 중첩 sub-workflow blocking 노드가 durable
      // release park 하면 executeNode/runParallel/runContainer 가 `ParkReleaseSignal`
      // 을 throw 한다. 세그먼트를 park 로 종료(코루틴 해제)하고 caller
      // (driveResumeAwaited / driveCallStackResume / resumeGraphAfterRetry)가
      // COMPLETED 마감을 건너뛰게 한다. 다른 예외(ExecutionCancelledError /
      // MAX_NODE_ITERATIONS 등)는 그대로 전파.
      if (err instanceof ParkReleaseSignal) {
        return { parked: true };
      }
      throw err;
    } finally {
      disarmSegmentAbort();
    }
    // 자연 종결 — 그래프를 끝까지 순회(park 없이). caller 가 completion 진행.
    return { parked: false, lastExecutedNodeId };
  }

  /**
   * Phase 2.3a — §7.5 resume body. 재구성된 context 로 대기 노드의 resume 처리기를
   * 부른 뒤 그래프 순회를 이어 진행한다. runExecution 의 setup/loop/completion/catch
   * 구조와 동일 — 차이점:
   *   - graph state 를 새로 build (재시작 후 in-memory 자료 소실)
   *   - reachability 와 executedNodes 를 rehydrated state 로 seed
   *   - executeNode 우회: 기존 NodeExecution row 가 이미 WAITING_FOR_INPUT
   *     이므로 새 row 를 만들지 않고 `driveResumeAwaited` 가 payload 를
   *     `dispatchResumeTurn` 으로 바로 넘긴다
   */
  private async resumeFromCheckpoint(
    savedExecution: Execution,
    context: ExecutionContext,
    opts: { node: Node; nodeExec: NodeExecution; payload: unknown },
  ): Promise<void> {
    // Persisted interaction type — meta.interactionType (preferred) or top-level
    // (legacy / blocking ai_form_render path). 판정 규칙 SoT 는
    // `readPersistedInteractionType`(= `coalesceInteractionType`) 한 곳 — publisher
    // 표면 가드와 동일 규칙(meta 우선·string-guard)을 재개 경로도 공유한다.
    const cachedOutput = context.nodeOutputCache[opts.node.id] as
      Record<string, unknown> | undefined;
    const persistedInteractionType = readPersistedInteractionType(cachedOutput);

    // Multi-turn AI 재개 (§7.5) — `_resumeCheckpoint` (credential-strip 부분집합)
    // 가 DB 영속돼 있으면 `node.config` 재평가로 `_resumeState` 를 재구성해 재개한다
    // (아래 ai_conversation 분기). checkpoint 가 **부재**(이 기능 배포 이전 진입한
    // waiting row) 또는 손상이면 재구성 불가 — graceful reset 으로 fail-fast 한다.
    // 채널 어댑터(텔레그램 등)는 `RESUME_INCOMPATIBLE_STATE` 를 raw 에러가 아닌
    // "대화 세션 만료 — 새로 시작" 안내로 사용자에게 표시한다.
    const isAiConversation = isAiConversationInteraction(
      persistedInteractionType,
    );
    const storedCheckpoint = cachedOutput?._resumeCheckpoint as
      ResumeCheckpoint | undefined;
    const resumeCheckpoint =
      storedCheckpoint && withStoredTurnDebug(storedCheckpoint, cachedOutput);
    if (isAiConversation && !resumeCheckpoint) {
      throw new RehydrationError(
        'RESUME_INCOMPATIBLE_STATE',
        `Multi-turn AI 노드(${opts.node.type})의 _resumeCheckpoint 부재 — 재구성 불가 (배포 이전 waiting row 또는 손상). graceful reset: 사용자는 새 대화로 시작.`,
      );
    }
    // 스키마 버전 가드 (§1.3 / §7.5) — checkpoint 의 schemaVersion 이 현재 코드
    // 지원 버전을 초과하면(롤링 배포 중 구 인스턴스가 신 포맷 pickup) 안전하게
    // 재구성할 수 없으므로 graceful reset. 버전 부재(구 row)·이하는 호환 처리.
    if (isAiConversation && resumeCheckpoint) {
      const ckptVersion = resumeCheckpoint.schemaVersion;
      if (
        typeof ckptVersion === 'number' &&
        ckptVersion > CHECKPOINT_SCHEMA_VERSION
      ) {
        throw new RehydrationError(
          'RESUME_INCOMPATIBLE_STATE',
          `Multi-turn AI 노드(${opts.node.type})의 _resumeCheckpoint schemaVersion(${ckptVersion}) 이 현재 지원 버전(${CHECKPOINT_SCHEMA_VERSION}) 초과 — 안전 재구성 불가. graceful reset: 사용자는 새 대화로 시작.`,
        );
      }
    }

    // exec-park D6 — 중첩 sub-workflow 안에서 park 한 경우(`resume_call_stack`
    // 영속) frame-by-frame 재진입 드라이브로 분기한다. waiting 노드가 top-level
    // 그래프에 없으므로(서브워크플로 소속) 아래 top-level 경로는 못 쓴다.
    const callStack = savedExecution.resumeCallStack;
    if (
      callStack &&
      Array.isArray(callStack.frames) &&
      callStack.frames.length
    ) {
      // 스키마 버전 가드 — 롤링 배포 중 구 인스턴스가 신 포맷 pickup 방어.
      if (
        typeof callStack.version === 'number' &&
        callStack.version > CALL_STACK_SCHEMA_VERSION
      ) {
        throw new RehydrationError(
          'RESUME_INCOMPATIBLE_STATE',
          `resume_call_stack version(${callStack.version}) 이 지원 버전(${CALL_STACK_SCHEMA_VERSION}) 초과 — 안전 재진입 불가. graceful reset.`,
        );
      }
      // exec-park D6 full B3 — 최내 form/button/AI 모두 직접 처리기(processX /
      // processAiResumeTurn)로 도착 payload 를 전달하므로 in-memory pending/firePayload
      // 폴링이 불필요하다. drive 는 한 세그먼트(또는 re-park 까지)만 처리하고 반환하므로
      // worker 가 직접 await 한다(옛 detach + barrier 제거). drive 는 내부 try/catch/finally
      // 로 단말 상태를 자기 마킹하므로 예외를 worker 로 전파하지 않는다.
      await this.driveCallStackResume(savedExecution, context, {
        node: opts.node,
        nodeExec: opts.nodeExec,
        callStack,
        persistedInteractionType,
        isAiConversation,
        resumeCheckpoint,
        cachedOutput,
        payload: opts.payload,
      });
      return;
    }

    // 그래프 상태 재구축 — `loadAndBuildGraph` 가 3 호출자 공통 (PR #365
    // ai-review WARNING #11 해소).
    const graphState = await this.loadAndBuildGraph(savedExecution.workflowId);
    // graphEdges / backEdgeMap / outgoingEdgeMap 는 detached drive
    // (`driveResumeAwaited`) 가 graphState 에서 직접 destructure — 여기(worker 가
    // await 하는 setup)에서는 reachability seed / pointer 산출만 필요하다.
    const waitingPointer = graphState.sortedIndexMap.get(opts.node.id);
    if (waitingPointer === undefined) {
      throw new RehydrationError(
        'RESUME_CHECKPOINT_MISSING',
        `Waiting node ${opts.node.id} not in sorted graph (workflow=${savedExecution.workflowId})`,
      );
    }

    const { reachable, executedNodes } = this.restoreFrame(
      context,
      graphState,
      { depth: 0, callCount: 1, workflowInput: {} },
    );
    reachable.add(opts.node.id);

    // nodeExecutionCount — 재시작 후 budget 은 fresh. waiting node 의 초기값은
    // helper 호출 직전에 0 으로 set 한다 (WARNING #16 해소, 위 helper 호출 참조).
    const nodeExecutionCount = new Map<string, number>();

    // exec-park D6 full B3 — top-level resume 구동. 도착 payload 를
    // `driveResumeAwaited` 가 직접 처리기(processFormResumeTurn /
    // processButtonResumeTurn / processAiResumeTurn)로 전달하므로 in-memory
    // pendingContinuations/firePayload 폴링이 제거됐다. drive 는 한 세그먼트(또는
    // 멀티턴 AI 의 한 turn → re-park)만 처리하고 반환하므로 worker 가 직접 await 한다
    // (옛 detach 모델 폐기 — 장수 루프가 사라져 worker 슬롯 deadlock 위험 없음).
    // drive 는 내부 try/catch/finally 로 단말 상태를 자기 마킹하므로 예외를 worker 로
    // 전파하지 않는다.
    await this.driveResumeAwaited(savedExecution, context, {
      node: opts.node,
      nodeExec: opts.nodeExec,
      graphState,
      waitingPointer,
      reachable,
      executedNodes,
      nodeExecutionCount,
      persistedInteractionType,
      isAiConversation,
      resumeCheckpoint,
      cachedOutput,
      payload: opts.payload,
    });
  }

  /**
   * §7.5 rehydration 대기-노드 turn dispatch registry (extension seam, ai-review/
   * exec-park B-1). 등록 순서대로 first-match-wins — 우선순위는 배열 순서가 표현한다
   * (form → buttons → ai_conversation, 추출 전 if/else 와 동일). 새 blocking 노드
   * 타입은 여기에 `ResumeTurnDispatch` 항목 1개를 추가하면 top-level
   * (`driveResumeAwaited`)·중첩(`driveResumeFrame`) 양쪽 재개에 자동 반영된다.
   * 지연 초기화 — `this` 처리기 메서드를 캡처하는 closure 이므로 첫 접근 시 빌드.
   */
  private _resumeTurnRegistry?: readonly ResumeTurnDispatch[];
  private _parkEntryRegistry?: readonly ParkEntryDispatch[];

  private get resumeTurnRegistry(): readonly ResumeTurnDispatch[] {
    return (this._resumeTurnRegistry ??= [
      {
        kind: 'form',
        selects: (sel) => sel.blockingInteraction === 'form',
        // C-1 step3 — form resume turn 처리는 FormInteractionService 로 위임.
        handle: async (ctx) => {
          await this.formInteraction.processFormResumeTurn(
            ctx.savedExecution,
            ctx.executionId,
            ctx.node,
            ctx.context,
            ctx.payload,
            ctx.nodeExec,
          );
        },
      },
      {
        kind: 'buttons',
        selects: (sel) => sel.persistedInteractionType === 'buttons',
        // C-1 step3 — button resume turn 처리는 ButtonInteractionService 로 위임.
        handle: async (ctx) => {
          await this.buttonInteraction.processButtonResumeTurn(
            ctx.savedExecution,
            ctx.executionId,
            ctx.node,
            ctx.context,
            ctx.payload,
            ctx.nodeExec,
          );
        },
      },
      {
        kind: 'ai_conversation',
        // selects 가 `this.isCheckpointEligibleNodeType` 를 캡처한다 — registry 항목
        // 자체가 서비스 인스턴스에서 빌드(handle 도 this.processX 를 호출)되므로 의도된
        // 결합이다. (ai-review W6 — 인터페이스는 순수 데이터지만 본 registry 는
        // service-bound 가 전제. 외부에서 독립 구성할 계약이 아니다.)
        selects: (sel) =>
          sel.isAiConversation &&
          sel.hasResumeCheckpoint &&
          this.isCheckpointEligibleNodeType(sel.node.type),
        // C-1 step2 — AI resume turn 진입점은 AiTurnOrchestrator 로 위임.
        handle: (ctx) => this.aiTurnOrchestrator.handleAiResumeTurn(ctx),
      },
    ]);
  }

  /**
   * §7.5 rehydration — 대기 노드의 도착 continuation payload 를 노드-타입별 resume
   * 처리기로 라우팅하는 **단일 진입점**. top-level(`driveResumeAwaited`)·중첩
   * (`driveResumeFrame`) 양쪽이 공유한다 (추출 전 두 곳에 중복돼 있던 form/buttons/ai
   * if/else 를 `resumeTurnRegistry` 조회로 일원화).
   * @returns `PARK_RELEASED` = (AI) turn 처리 후 re-park 로 세그먼트 종료 ·
   *          `void` = 노드 완료(호출측이 그래프 순회 계속).
   * @throws {RehydrationError} code=`RESUME_CHECKPOINT_MISSING` — 매칭 처리기 없음
   *          (지원하지 않는 interaction). 호출측 outer catch 가 단말 마킹.
   * @throws {RehydrationError} code=`RESUME_INCOMPATIBLE_STATE` — AI handler 의
   *          `_resumeCheckpoint` 재구성 실패(schema drift/손상). graceful reset.
   */
  private async dispatchResumeTurn(
    ctx: ResumeTurnContext,
  ): Promise<ProcessTurnResult> {
    const blockingMeta = this.handlerRegistry.getMetadata(ctx.node.type);
    const selector: ResumeTurnSelector = {
      node: ctx.node,
      blockingInteraction:
        blockingMeta.kind === 'blocking' ? blockingMeta.interaction : undefined,
      persistedInteractionType: ctx.persistedInteractionType,
      isAiConversation: ctx.isAiConversation,
      hasResumeCheckpoint: !!ctx.resumeCheckpoint,
    };
    const handler = this.resumeTurnRegistry.find((h) => h.selects(selector));
    if (!handler) {
      throw new RehydrationError(
        'RESUME_CHECKPOINT_MISSING',
        `Unsupported interaction type for rehydration: ${
          ctx.persistedInteractionType ?? '(unknown)'
        } (node type=${ctx.node.type})`,
      );
    }
    try {
      return await handler.handle(ctx);
    } catch (err: unknown) {
      await this.closeResumedRowOnError(ctx, err);
      throw err;
    }
  }

  /**
   * 재개한 턴이 던졌을 때 대기 노드 행이 아직 `running` 이면 닫는다. 재개 진입 claim(`claimResumeEntry`)이 이미 행을
   * `running` 으로 바꿨고 호출부는 실행이나 호출 노드만 마감한다. 턴이 다시 기다리러 멈췄거나(`ParkReleaseSignal`),
   * 재개할 수 없다고 판정했으면(`RehydrationError`, 호출부가 코드와 함께 닫는다) 건드리지 않는다.
   */
  private async closeResumedRowOnError(
    { nodeExec, node, executionId }: ResumeTurnContext,
    err: unknown,
  ): Promise<void> {
    if (
      !nodeExec ||
      err instanceof ParkReleaseSignal ||
      err instanceof RehydrationError
    ) {
      return;
    }
    await closeRowIfRunning(
      {
        nodeExecutions: this.nodeExecutionRepository,
        eventEmitter: this.eventEmitter,
        logger: this.logger,
      },
      {
        row: nodeExec,
        node,
        executionId,
        error: err,
        source: 'dispatchResumeTurn',
      },
    );
  }

  /**
   * 최초 park 진입 registry (`buildParkEntryRegistry`). resume 측
   * `resumeTurnRegistry` 와 대칭이며 lazy 캐시한다. handle 은 `this`-bound
   * `waitForX` 로 위임 — buttons 만 `ctx.graphEdges` 를 읽는다.
   * 신규 blocking 노드 타입은 `park-entry-dispatch.ts` 의 factory 에 항목 1줄 추가.
   */
  private get parkEntryRegistry(): readonly ParkEntryDispatch[] {
    return (this._parkEntryRegistry ??= buildParkEntryRegistry({
      handleForm: (ctx) =>
        this.formInteraction.waitForFormSubmission(
          ctx.savedExecution,
          ctx.executionId,
          ctx.node,
          ctx.context,
        ),
      handleButtons: (ctx) =>
        this.buttonInteraction.waitForButtonInteraction(
          ctx.savedExecution,
          ctx.executionId,
          ctx.node,
          ctx.context,
          ctx.graphEdges,
        ),
      handleAiConversation: (ctx) =>
        this.aiTurnOrchestrator.waitForAiConversation(
          ctx.savedExecution,
          ctx.executionId,
          ctx.node,
          ctx.context,
        ),
    }));
  }

  /**
   * 최초 park 진입의 **단일 진입점** — 대기 노드를 노드-타입별 `waitForX` 로 라우팅.
   * `runExecution`(메인 루프)·`executeInline`(중첩)·`runNodeDispatchLoop`(드라이브)
   * 세 곳이 공유한다 (추출 전 세 곳에 중복돼 있던 form/buttons/ai if/else 를
   * `parkEntryRegistry` 조회로 일원화).
   *
   * **반환값을 호출측이 해석**한다 — `PARK_RELEASED` 후 control-flow 반응이
   * 사이트마다 다르기 때문(bare `return` / `ParkReleaseSignal` throw /
   * `{ parked: true }`). dispatch 는 선택 + `waitForX` 호출만 하고 결과를 그대로
   * 반환한다. 매칭 처리기가 없으면 `undefined`(park 진입 분기 없음 — 추출 전
   * if/else 의 else-fallthrough 와 동일).
   */
  private async dispatchParkEntry(
    ctx: ParkEntryContext,
  ): Promise<ProcessTurnResult> {
    const meta = this.handlerRegistry.getMetadata(ctx.node.type);
    const handler = this.parkEntryRegistry.find((h) =>
      h.selects({
        node: ctx.node,
        blockingInteraction:
          meta.kind === 'blocking' ? meta.interaction : undefined,
        interactionType: this.getInteractionType(ctx.context, ctx.node.id),
      }),
    );
    return handler ? handler.handle(ctx) : undefined;
  }

  /**
   * §7.5 rehydration (top-level) — `resumeFromCheckpoint` 가 **await** 하는 전체
   * resume 구동: 도착 continuation payload 를 대기 노드의 직접 처리기
   * (`processFormResumeTurn` / `processButtonResumeTurn` / `processAiResumeTurn`)로
   * 전달 → 남은 그래프 순회(`runNodeDispatchLoop`) → 종결. **park = 세그먼트 종료**
   * (full B3 — 옛 detached coroutine + `waitForAiConversation` 장수 루프 제거)이므로
   * 한 turn(또는 한 세그먼트)만 처리하고 반환한다 → worker(concurrency=1) 슬롯
   * 점유 deadlock 없음. 본 메서드는 단말 상태(COMPLETED/CANCELLED/FAILED)를 스스로
   * 마킹·cleanup 하고, 그 자체의 2차 실패만 호출측(`rehydrateAndResume` outer catch)이
   * 흡수한다. (메서드명은 옛 detach 모델의 잔재 — 현재는 awaited 구동.)
   */
  private async driveResumeAwaited(
    savedExecution: Execution,
    context: ExecutionContext,
    opts: {
      node: Node;
      nodeExec: NodeExecution;
      graphState: ExecutionGraphState;
      waitingPointer: number;
      reachable: Set<string>;
      executedNodes: Set<string>;
      nodeExecutionCount: Map<string, number>;
      persistedInteractionType: string | undefined;
      isAiConversation: boolean;
      resumeCheckpoint: Record<string, unknown> | undefined;
      cachedOutput: Record<string, unknown> | undefined;
      // Phase B (PR-B2) — 멀티턴 AI turn-park 재개의 도착 continuation payload.
      payload: unknown;
    },
  ): Promise<void> {
    const executionId = savedExecution.id;
    const {
      node,
      graphState,
      reachable,
      executedNodes,
      nodeExecutionCount,
      persistedInteractionType,
      isAiConversation,
      resumeCheckpoint,
      cachedOutput,
    } = opts;
    const { sortedNodeIds, outgoingEdgeMap } = graphState;
    try {
      // 사전 상태 전이: Execution 은 DB 에서 WAITING_FOR_INPUT 으로 로드됨.
      // waitForX 가 (RUNNING → WAITING_FOR_INPUT) 전이를 시도하므로 먼저 RUNNING
      // 으로 옮긴다 (spec §1.1 의 resume sentinel transition). 단 §7.5 재개 진입
      // 원자 claim(CLE-EXEC-RECOVERY-REHYDRATE)이 이미 Execution 을 WFI→RUNNING 페어링 전이시켰으면
      // (savedExecution 은 claim 후 로드되므로 RUNNING) 중복 전이를 건너뛴다
      // (RUNNING→RUNNING assertTransition throw 회피). legacy/직접 호출 경로는 여전히
      // WAITING 이라 정상 전이.
      if (savedExecution.status !== ExecutionStatus.RUNNING) {
        await this.updateExecutionStatus(
          savedExecution,
          ExecutionStatus.RUNNING,
        );
      }

      // 직접 처리기 invoke — executeNode 우회 + in-memory 머신 없이 도착 payload 를
      // 직접 전달(exec-park D6 full B3). 노드-타입별 분기는 `resumeTurnRegistry`
      // (form/buttons/ai)로 일원화됐다 (`dispatchResumeTurn` — 중첩 `driveResumeFrame`
      // 과 공유). AI 가 계속(re-park)이면 PARK_RELEASED 반환 → 세그먼트 종료.
      const turnOutcome = await this.dispatchResumeTurn({
        savedExecution,
        executionId,
        node,
        context,
        nodeExec: opts.nodeExec,
        persistedInteractionType,
        isAiConversation,
        resumeCheckpoint,
        cachedOutput,
        payload: opts.payload,
        ...outOfScopePortFields(node, outgoingEdgeMap),
      });
      if (turnOutcome === PARK_RELEASED) {
        return;
      }

      // waitForX 종결 → waiting node 완료. executedNodes 에 등록 + reachability 전파.
      executedNodes.add(node.id);
      const pointer = this.graphTraversal.advanceFrom(
        graphState,
        opts.waitingPointer,
        context.nodeOutputCache,
        reachable,
      );

      // WARNING #16 — nodeExecutionCount 초기값 0 통일. waitingNode 는 위에서
      // executedNodes 에 추가되어 helper 는 그 다음 노드부터 dispatch.
      nodeExecutionCount.set(node.id, 0);

      // 남은 그래프 traversal — `runNodeDispatchLoop` 가 공통 helper
      // (resumeGraphAfterRetry 와 공유, PR #365 ai-review WARNING #10 해소).
      // workflowInput 규칙은 `reentryWorkflowInput` 참조.
      const dispatchResult = await this.runNodeDispatchLoop({
        executionId,
        savedExecution,
        context,
        graphState,
        executedNodes,
        reachable,
        nodeExecutionCount,
        pointer,
        input: this.reentryWorkflowInput(savedExecution),
        dispatchMeta: {
          startedAt: savedExecution.startedAt?.toISOString(),
          mode: 'manual',
        },
      });

      // Phase B (PR-B1) — 이 resume 드라이브 도중 downstream top-level 블로킹
      // 노드가 fresh park(release)하면 세그먼트가 여기서 종료된다. Execution 은
      // WAITING_FOR_INPUT 으로 남고, 다음 continuation 이 §7.5 rehydration 으로
      // 재개한다. COMPLETED 마감을 건너뛰고 반환 — finally 가 context 해제.
      if (dispatchResult.parked) {
        return;
      }

      // COMPLETED 처리. outputData/finishedAt/durationMs 를 먼저 세팅한 뒤
      // guarded updateExecutionStatus 가 status 와 함께 원자적으로 영속한다 (M-3 —
      // 옛 2-save 를 1 guarded UPDATE 로). affected=0(동시 cancel/park 선점)이면
      // emit skip.
      const lastNodeId = sortedNodeIds[sortedNodeIds.length - 1];
      if (lastNodeId) {
        savedExecution.outputData = resolveExecutionOutputValue(
          context,
          lastNodeId,
        );
      }
      // **조건 밖**이다 — `outputData` 만 마지막 노드에 의존한다. 종전엔 셋 다 `if` 안에
      // 있어서, 노드가 없는 그래프면 `finishedAt`/`durationMs` 가 비어 있는 채로 emit 됐다
      // (`durationMs` 를 payload 에 실으면 `undefined` 가 wire 로 나가는 자리였다).
      savedExecution.finishedAt = new Date();
      applyResolvedDuration(savedExecution);
      const completed = await this.updateExecutionStatus(
        savedExecution,
        ExecutionStatus.COMPLETED,
      );
      if (completed) {
        await this.eventEmitter.emitTerminalExecution(executionId, {
          type: 'completed',
          durationMs: resolveTerminalDurationMs(savedExecution),
        });
      }
    } catch (err: unknown) {
      // 본 메서드는 detached — 에러를 worker 로 전파할 수 없으므로 모두 in-band
      // 단말 처리한다 (BullMQ retry 대상 아님).
      if (err instanceof RehydrationError) {
        // unsupported interaction / ai 재구성 실패 등. 옛 rehydrateAndResume
        // outer catch 와 동일한 graceful reset: Execution cancelled + node failed.
        // markExecutionCancelled 가 EXECUTION_CANCELLED 를 emit → 채널 어댑터
        // (텔레그램 등)에 "세션 만료 — 새 대화 시작" 안내 도달 (#398 routing).
        await this.markExecutionCancelled(executionId, err.code);
        await this.markNodeExecutionFailed(opts.nodeExec.id, err.code);
      } else {
        // 다운스트림 노드 실패 등 — ExecutionCancelledError → cancelled, 그 외
        // → failed. (다운스트림 노드 실패가 continuation 전달을 retry 시키지
        // 않는 게 옳다.)
        await this.finalizeResumedExecutionOutcome(savedExecution, err);
      }
    } finally {
      this.finalizeRehydrationCleanup(executionId);
    }
  }

  /**
   * §7.5 rehydration — 중첩 sub-workflow(executeInline) 안에서 park 한 실행의
   * **frame-by-frame 재진입** 드라이브 (exec-park D6). `Execution.resume_call_stack`
   * (V087) 의 호출 체인을 검사하고 실행을 `running` 으로 옮긴 뒤 {@link driveCalledFrames}
   * 에 진행을 맡긴다. 맨 바깥 그래프까지 끝나면 Execution 을 COMPLETED 로 마감한다. 중간에
   * 새 blocking 노드가 fresh park 하면 Execution 은 WAITING 으로 남고 다음 continuation 으로
   * 재개한다. `driveResumeAwaited`(top-level 단일 frame)의 중첩 일반화 — detach 호출이라
   * 에러는 in-band 단말 처리(worker 전파 없음).
   */
  private async driveCallStackResume(
    savedExecution: Execution,
    context: ExecutionContext,
    opts: {
      node: Node;
      nodeExec: NodeExecution;
      callStack: ResumeCallStack;
      persistedInteractionType: string | undefined;
      isAiConversation: boolean;
      resumeCheckpoint: Record<string, unknown> | undefined;
      cachedOutput: Record<string, unknown> | undefined;
      payload: unknown;
    },
  ): Promise<void> {
    const executionId = savedExecution.id;
    const frames = opts.callStack.frames;
    try {
      // WARNING #6 — frames 가 빈 배열이면 frames[frames.length - 1] 이 undefined 로
      // silent 접근한다. resumeFromCheckpoint 가 length > 0 을 보장하나, 방어적으로
      // try 블록 안에서 체크해 catch 의 in-band 단말 처리(markExecutionCancelled)를 받게 한다.
      if (!frames.length) {
        throw new RehydrationError(
          'RESUME_CHECKPOINT_MISSING',
          `resume_call_stack frames is empty — execution=${executionId}. 데이터 손상 또는 잘못된 호출 경로.`,
        );
      }
      // frame 의 workflowId · invokerNodeId 는 아래 조회의 where 조건이다. 비어 있으면 일반
      // 실패 경로(finalizeResumedExecutionOutcome, 실행 failed)로 끝나므로 조회 전에 체크포인트
      // 결손으로 분류한다. 근거는 findBrokenCallStackFrame 에 있다(CLE-T-BV4YXZ).
      const broken = findBrokenCallStackFrame(frames);
      if (broken) {
        throw new RehydrationError(
          'RESUME_CHECKPOINT_MISSING',
          `resume_call_stack frame[${broken.index}] 에 ${broken.missing.join(' · ')} 가 없다 — execution=${executionId}. 데이터 손상.`,
        );
      }

      // 사전 상태 전이: WAITING_FOR_INPUT → RUNNING (waitForX/processAiResumeTurn 의
      // RUNNING→WAITING 전이 전제. driveResumeAwaited 와 동일). 원자 claim(CLE-EXEC-RECOVERY-REHYDRATE)
      // 이 이미 Execution 을 페어링 전이했으면 (RUNNING) 중복 전이 skip.
      if (savedExecution.status !== ExecutionStatus.RUNNING) {
        await this.updateExecutionStatus(
          savedExecution,
          ExecutionStatus.RUNNING,
        );
      }

      const topResult = await this.driveCalledFrames(savedExecution, context, {
        frames,
        node: opts.node,
        nodeExec: opts.nodeExec,
        runTurn: (outgoingEdgeMap) =>
          this.dispatchResumeTurn({
            savedExecution,
            executionId,
            node: opts.node,
            context,
            nodeExec: opts.nodeExec,
            persistedInteractionType: opts.persistedInteractionType,
            isAiConversation: opts.isAiConversation,
            resumeCheckpoint: opts.resumeCheckpoint,
            cachedOutput: opts.cachedOutput,
            payload: opts.payload,
            ...outOfScopePortFields(opts.node, outgoingEdgeMap),
          }),
        // workflowInput 규칙은 `reentryWorkflowInput` 참조.
        workflowInput: this.reentryWorkflowInput(savedExecution),
      });
      if (topResult.parked) return;

      // COMPLETED 마감 (runExecution / driveResumeAwaited 와 동일 형식). 마감 필드를
      // 먼저 세팅한 뒤 guarded updateExecutionStatus 가 원자적으로 영속한다 (M-3).
      savedExecution.outputData = topResult.output ?? {};
      savedExecution.finishedAt = new Date();
      applyResolvedDuration(savedExecution);
      const completed = await this.updateExecutionStatus(
        savedExecution,
        ExecutionStatus.COMPLETED,
      );
      if (completed) {
        await this.eventEmitter.emitTerminalExecution(executionId, {
          type: 'completed',
          durationMs: resolveTerminalDurationMs(savedExecution),
        });
      }
    } catch (err: unknown) {
      // detach 호출 — 에러를 worker 로 전파할 수 없어 in-band 단말 처리.
      if (err instanceof ParkReleaseSignal) {
        // 방어적 — 정상 경로는 runNodeDispatchLoop 가 {parked} 로 흡수.
        return;
      }
      if (err instanceof RehydrationError) {
        await this.markExecutionCancelled(executionId, err.code);
        await this.markNodeExecutionFailed(opts.nodeExec.id, err.code);
      } else {
        await this.finalizeResumedExecutionOutcome(savedExecution, err);
      }
    } finally {
      this.finalizeRehydrationCleanup(executionId);
    }
  }

  /**
   * 서브 워크플로우 안의 노드에서 턴을 이어 가고 호출 체인을 따라 맨 바깥 그래프까지 진행한다. 대기 뒤 재개
   * (`driveCallStackResume`)와 마지막 턴 재시도(`RetryTurnService.applyRetryLastTurn`)가 함께 쓴다.
   *
   * 1. 가장 안쪽 frame 에서 `runTurn` 을 부르고 그 서브 워크플로우의 나머지 노드를 돌린다.
   * 2. 결과를 바로 바깥 frame 의 호출 노드(Workflow 노드) 출력(`output.result`)으로 넣고 호출 노드 다음부터 돌린다.
   * 3. 맨 바깥 그래프까지 되풀이한다.
   *
   * 도중에 노드가 입력을 기다리면(턴이 다시 대기한 경우도 같다) 거기서 끝내고 `parked` 를 돌려준다. 그때 저장되는
   * 호출 스택은 `context._callStack` 이다.
   *
   * 안쪽(서브 워크플로우) frame 이 실패하면 호출 노드의 에러 포트로 보낸다(REQ-SUBWF-018). 에러 연결선이 없으면
   * `ErrorPortFallbackError` 를 던진다. `RehydrationError` 와 pass-through 에러(`isSubWorkflowPassThroughError`: park ·
   * 사용자 중지 · 서버 쪽 중단 · AbortError)는 에러 포트로 보내지 않고 그대로 던진다. 시간 한도로 끊긴 AbortError 는
   * 아래를 따른다. 맨 바깥 frame 의 실패도 그대로 던진다. 실행을 마감하는 것은 호출부가 한다.
   *
   * 호출마다 frame 에 적힌 남은 시간 한도를 바깥부터 걸고 그 frame 이 끝나면 푼다(REQ-SUBWF-012). 부르는 쪽이 실행
   * 컨텍스트를 되살린 뒤에 부르므로 되살리는 시간은 한도에 들어가지 않는다. 한도를 넘긴 frame 은 실패로 보고 같은
   * 자리에서 에러 포트로 보낸다. 바깥 호출의 한도로 끊긴 안쪽 frame 은 호출 노드 행을 `cancelled` 로 닫고 한도를 넘긴
   * frame 까지 올라간다. 턴에는 신호를 넘기지 않아 턴은 한도를 넘겨도 끝까지 돈다.
   *
   * 호출 노드마다 RUNNING 행이 있어야 한다(`findResumedInvokerRow`). 이 함수가 끝난 frame 의 행을 닫는다.
   *
   * @internal — EngineDriver 계약(ENGINE_DRIVER)을 통해서만 호출. 모듈 외부 직접 참조 금지.
   */
  public async driveCalledFrames(
    savedExecution: Execution,
    context: ExecutionContext,
    params: CalledFramesDriveParams,
  ): Promise<{ parked: boolean; output: unknown }> {
    const timeouts = params.frames.map((frame) =>
      armCallFrameTimeout(context, frame),
    );
    try {
      return await this.driveTimedCalledFrames(
        savedExecution,
        context,
        params,
        timeouts,
      );
    } finally {
      // 도중에 던졌거나 다시 대기하면 바깥 frame 의 한도가 남아 있다. 신호를 되돌리려면 안쪽부터 푼다.
      for (const timeout of [...timeouts].reverse()) timeout.disarm();
    }
  }

  /** {@link driveCalledFrames} 의 본문. `timeouts[i]` 는 `params.frames[i]` 에 걸린 시간 한도다. */
  private async driveTimedCalledFrames(
    savedExecution: Execution,
    context: ExecutionContext,
    params: CalledFramesDriveParams,
    timeouts: readonly SubWorkflowTimeoutGuard[],
  ): Promise<{ parked: boolean; output: unknown }> {
    const { frames, node, nodeExec, runTurn, workflowInput } = params;
    const executionId = savedExecution.id;
    // 맨 바깥 그래프까지 센 호출 수. frames[i] 의 깊이는 i + 1 이다.
    const callCount = frames.length + 1;
    const runningFrames = (count: number) =>
      frames.slice(0, count).map((f, i) => runningCallFrame(f, timeouts[i]));

    // ── 가장 안쪽 frame: 턴 + 그 서브 워크플로우의 나머지 ──
    const innermost = frames[frames.length - 1];
    // 새 park / AI re-park 가 정확한 체인을 영속하도록 call-stack 을 full 로 set.
    context._callStack = runningFrames(frames.length);
    context.recursionDepth = innermost.recursionDepth;
    // 새 children 그룹핑: innermost invoker 의 NodeExecution 아래.
    context.parentNodeExecutionId = nodeExec.parentNodeExecutionId ?? undefined;

    // 서브 워크플로우 frame 의 실패는 던지지 않고 결과로 받아 바깥 frame 의 호출 노드 에러 포트로 보낸다
    // (`resumeFrameFromInvoker`, REQ-SUBWF-018).
    let frameResult = await this.captureCalledFrameFailure(
      timeouts,
      async (callTimeout) =>
        this.driveResumeFrame(savedExecution, context, {
          frame: this.restoreFrame(
            context,
            await this.loadAndBuildGraph(innermost.workflowId),
            { depth: frames.length, callCount, workflowInput },
          ),
          startNode: node,
          runTurn,
          resultBasis: 'last-executed',
          callTimeout,
        }),
    );
    if (frameResult.parked) return { parked: true, output: undefined };

    // 재시도 턴은 실행이 `failed` 인 채로 돌고, 턴이 다시 실패하면 상태도 그대로다. 바깥 frame 을 진행하기 전에 옮긴다.
    // 대기 뒤 재개는 이미 `running` 이라 이 갈래에 들지 않는다. 옮기지 못했으면 그사이 실행이 취소됐다.
    if (
      savedExecution.status === ExecutionStatus.FAILED &&
      !(await this.updateExecutionStatus(
        savedExecution,
        ExecutionStatus.RUNNING,
        undefined,
        { allowRetryReentry: true },
      ))
    ) {
      throw new ExecutionCancelledError(executionId);
    }

    // ── bubble up: 외곽 frame f(k-2)..f0 ──
    for (let i = frames.length - 2; i >= 0; i--) {
      context._callStack = runningFrames(i + 1);
      context.recursionDepth = frames[i].recursionDepth;
      const invokerNodeId = frames[i + 1].invokerNodeId;
      const invokerNode = await this.nodeRepository.findOneBy({
        id: invokerNodeId,
      });
      if (!invokerNode) {
        throw new RehydrationError(
          'RESUME_CHECKPOINT_MISSING',
          `중첩 재개 invoker 노드 ${invokerNodeId} 정의 부재 (execution=${executionId})`,
        );
      }
      const inner = frameResult;
      frameResult = await this.captureCalledFrameFailure(
        timeouts.slice(0, i + 1),
        (callTimeout) =>
          this.resumeFrameFromInvoker(savedExecution, context, {
            workflowId: frames[i].workflowId,
            depth: i + 1,
            callCount,
            invokerNode,
            inner,
            waitingNodeExec: nodeExec,
            invokerRowHops: frames.length - 2 - i,
            workflowInput,
            resultBasis: 'last-executed',
            callTimeout,
          }),
      );
      if (frameResult.parked) return { parked: true, output: undefined };
    }

    // ── top-level (W0): frames[0].invokerNodeId 이후 forward ──
    context._callStack = [];
    context.recursionDepth = savedExecution.recursionDepth;
    const topInvokerNode = await this.nodeRepository.findOneBy({
      id: frames[0].invokerNodeId,
    });
    if (!topInvokerNode) {
      throw new RehydrationError(
        'RESUME_CHECKPOINT_MISSING',
        `중첩 재개 top-level invoker 노드 ${frames[0].invokerNodeId} 부재 (execution=${executionId})`,
      );
    }
    // 맨 바깥 frame 의 실패는 바깥으로 넘길 호출 노드가 없어 그대로 던진다(호출부가 실행을 마감한다).
    return this.resumeFrameFromInvoker(savedExecution, context, {
      workflowId: savedExecution.workflowId,
      depth: 0,
      callCount,
      invokerNode: topInvokerNode,
      inner: frameResult,
      waitingNodeExec: nodeExec,
      invokerRowHops: frames.length - 1,
      workflowInput,
      resultBasis: 'sorted-last',
    });
  }

  /**
   * exec-park D6 — 한 call-stack frame 의 workflow 그래프를 `startNode` 기준으로
   * 재개 구동한다. innermost frame 이면 startNode = 턴을 이어 가는 노드(`runTurn` 을 받는다), 외곽
   * frame 이면 startNode = invoker(Workflow) 노드(출력 이미 주입됨). 공통 후처리:
   * startNode 를 executedNodes 에 등록 + reachability 전파 + back-edge 처리 후
   * `runNodeDispatchLoop` 로 그 frame 의 남은 그래프를 forward. 반환: `{parked}`
   * (forward 중 새 fresh park) 또는 `{output}` (이 frame 결과).
   *
   * 결과 기준은 frame 종류마다 다르다.
   * - 서브 워크플로우 frame: 마지막으로 실행한 노드의 출력(CLE-NODE-SUBWF 「최종 노드 출력」). 대기 없이
   *   끝나는 `executeInline` 과 같은 기준이다. forward 가 노드를 하나도 실행하지 않았으면 `startNode`
   *   (재개한 대기 노드 또는 출력을 주입한 Workflow 노드)가 마지막 실행 노드다.
   * - 맨 바깥 frame(`resultBasis: 'sorted-last'`): 정렬상 마지막 노드의 출력. 이 값은 `Execution.outputData` 가 되고
   *   `runExecution` · `driveResumeAwaited` 의 실행 결과 규칙과 같다.
   */
  private async driveResumeFrame(
    savedExecution: Execution,
    context: ExecutionContext,
    opts: {
      frame: RestoredFrame;
      startNode: Node;
      /** 가장 안쪽 frame 만 준다. `startNode` 의 턴을 돌린다. */
      runTurn?: CalledFramesDriveParams['runTurn'];
      /**
       * 이 frame 의 결과를 어느 노드에서 읽는지(위 JSDoc). 빠뜨리면 컴파일이 막도록 필수로 둔다.
       * - `'last-executed'`: 서브 워크플로우 frame. 마지막으로 실행한 노드의 출력.
       * - `'sorted-last'`: 맨 바깥 frame. 정렬상 마지막 노드의 출력(`Execution.outputData` 기준).
       */
      resultBasis: 'last-executed' | 'sorted-last';
      /** 서브 워크플로우 frame 의 시간 한도. 맨 바깥 frame 에는 없다. */
      callTimeout?: SubWorkflowTimeoutGuard;
    },
  ): Promise<{ parked: boolean; output: unknown }> {
    const executionId = savedExecution.id;
    const { graphState, reachable, executedNodes, input } = opts.frame;
    const { sortedNodeIds, sortedIndexMap, outgoingEdgeMap } = graphState;
    const startPointer = sortedIndexMap.get(opts.startNode.id);
    if (startPointer === undefined) {
      throw new RehydrationError(
        'RESUME_CHECKPOINT_MISSING',
        `중첩 재개 노드 ${opts.startNode.id} 가 workflow ${opts.startNode.workflowId} sorted graph 에 없음`,
      );
    }
    reachable.add(opts.startNode.id);
    const nodeExecutionCount = new Map<string, number>();

    // innermost frame: 턴을 돌린다. AI 가 계속(re-park)이면 PARK_RELEASED.
    if (opts.runTurn) {
      const turnOutcome = await opts.runTurn(outgoingEdgeMap);
      if (turnOutcome === PARK_RELEASED) {
        return { parked: true, output: undefined };
      }
    }

    // startNode 완료 → executedNodes 등록 + reachability 전파 + back-edge.
    executedNodes.add(opts.startNode.id);
    const pointer = this.graphTraversal.advanceFrom(
      graphState,
      startPointer,
      context.nodeOutputCache,
      reachable,
    );
    nodeExecutionCount.set(opts.startNode.id, 0);

    const dispatchResult = await this.runNodeDispatchLoop({
      executionId,
      savedExecution,
      context,
      graphState,
      executedNodes,
      reachable,
      nodeExecutionCount,
      pointer,
      input,
      dispatchMeta: {
        startedAt: savedExecution.startedAt?.toISOString(),
        mode: 'manual',
      },
      callTimeout: opts.callTimeout,
    });
    if (dispatchResult.parked) {
      return { parked: true, output: undefined };
    }
    const resultNodeId =
      opts.resultBasis === 'sorted-last'
        ? sortedNodeIds[sortedNodeIds.length - 1]
        : (dispatchResult.lastExecutedNodeId ?? opts.startNode.id);
    const output = resultNodeId
      ? resolveNodeResultValue(context, resultNodeId)
      : undefined;
    return { parked: false, output };
  }

  /**
   * 재개한 서브 워크플로우가 끝나면 그 결과를 부모 그래프의 호출 노드(Workflow 노드) 출력으로 넣는다. 출력은
   * 대기 없이 끝난 동기 호출에서 `WorkflowHandler` 가 돌려주는 것과 같은 모양이다(설정 에코 다섯 칸 ·
   * `output.result` · `meta.durationMs`). 하류 노드의 `$node["X"]` 표현식이 대기 여부에 따라 달라지지 않게 한다.
   *
   * `durationMs` 가 `undefined` 면(호출 노드 행이 없어 시작 시각을 모를 때) `meta` 를 싣지 않는다.
   *
   * @returns 넣은 출력. 호출 노드 행의 `outputData` 가 된다.
   */
  private injectInvokerOutput(
    context: ExecutionContext,
    invokerNode: Node,
    subOutput: unknown,
    opts: { durationMs: number | undefined; executedNodes: Set<string> },
  ): NodeHandlerOutput {
    const handlerOutput: NodeHandlerOutput = {
      config: buildWorkflowConfigEcho(invokerNode.config ?? {}),
      output: { result: subOutput },
      ...(opts.durationMs === undefined
        ? {}
        : { meta: { durationMs: opts.durationMs } }),
    };
    this.commitAdaptedHandlerOutput(
      context,
      invokerNode.id,
      adaptHandlerReturn(handlerOutput),
      opts.executedNodes,
    );
    return handlerOutput;
  }

  /**
   * 재개한 서브 워크플로우 frame 하나를 구동하고 결과를 {@link ResumedFrameOutcome} 으로 돌려준다. frame 안의 실패는
   * 던지지 않고 `failure` 로 담는다. 대기 없이 끝난 호출에서 `WorkflowHandler` 가 `executeInline` 의 에러를 받는
   * 자리라, 그 핸들러가 다시 던지는 에러(`isSubWorkflowPassThroughError`: park 신호 · 사용자 실행 중지 · 서버 쪽
   * 중단 · 노드 취소)와 재개 절차의 실패(`RehydrationError`)는 그대로 던진다.
   *
   * `timeouts` 는 맨 바깥 호출부터 이 frame 의 호출까지 걸린 시간 한도다. 마지막 것이 이 frame 의 한도이고 frame 이
   * 끝나면 푼다. 한도를 넘긴 frame 은 `executeInline` 과 같은 규칙으로 `SubWorkflowTimeoutError` 를 `failure` 로 담는다.
   * 다시 대기하면 한도를 넘겼어도 대기가 먼저다. 이 frame 의 한도는 남았는데 바깥 호출의 한도로 끊긴 노드 취소는
   * `cancelled` 로 담는다. 바깥 frame 이 호출 노드 행을 닫고 자기 한도 초과로 바꾼다(`resumeFrameFromInvoker`).
   */
  private async captureCalledFrameFailure(
    timeouts: readonly SubWorkflowTimeoutGuard[],
    drive: (
      callTimeout: SubWorkflowTimeoutGuard,
    ) => Promise<{ parked: boolean; output: unknown }>,
  ): Promise<ResumedFrameOutcome> {
    const own = timeouts[timeouts.length - 1];
    try {
      const result = await drive(own);
      if (result.parked) return { parked: true };
      // 마지막 노드가 신호를 보지 않고 한도를 넘겨 끝났어도 한도를 넘긴 호출이다.
      own.throwIfExpired();
      return { parked: false, output: result.output };
    } catch (err: unknown) {
      if (err instanceof RehydrationError) throw err;
      const failure = own.asTimeoutError(err);
      if (
        isAbortError(failure) &&
        timeouts.slice(0, -1).some((outer) => outer.expired())
      ) {
        return { parked: false, cancelled: failure };
      }
      if (isSubWorkflowPassThroughError(failure)) throw failure;
      return { parked: false, failure };
    } finally {
      own.disarm();
    }
  }

  /**
   * 안쪽 frame 의 결과를 호출 노드(Workflow 노드)에 넣고, 그 호출 노드가 있는 frame 을 호출 노드 다음부터 진행한다.
   * 안쪽 frame 이 끝났으면 결과를 넣고 호출 노드 행을 닫는다(`completeCalledFrame`). 실패했으면 대기 없이 끝난
   * 호출이 실패할 때와 같은 런타임 에러 출력으로 바꾸고 에러 포트로 진행한다(`routeCalledFrameFailure`). 호출 노드의
   * 에러 포트에 연결선이 없으면 이 frame 도 `ErrorPortFallbackError` 로 실패한다. 바깥 호출의 시간 한도로 끊겼으면 호출
   * 노드도 취소된 것이라 행을 `cancelled` 로 닫고 그 취소를 다시 던진다. `executeNode` 가 같은 경우에 하는 일과 같다.
   *
   * `invokerRowHops` 는 대기 노드 행에서 이 호출 노드 행까지 부모 행을 따라 올라가는 횟수다
   * (`findResumedInvokerRow`). 이 frame 에서 새로 실행하는 노드는 호출 노드와 같은 frame 에 있으므로 부모 행도 호출
   * 노드 행의 부모 행과 같다. 맨 바깥 frame 의 호출 노드 행에는 부모가 없다.
   */
  private async resumeFrameFromInvoker(
    savedExecution: Execution,
    context: ExecutionContext,
    opts: {
      workflowId: string;
      /** 이 frame 의 깊이와 전체 호출 수(`restoreFrame`). */
      depth: number;
      callCount: number;
      invokerNode: Node;
      inner: Exclude<ResumedFrameOutcome, { parked: true }>;
      waitingNodeExec: NodeExecution;
      invokerRowHops: number;
      workflowInput: Record<string, unknown>;
      resultBasis: 'last-executed' | 'sorted-last';
      /** 이 frame 의 시간 한도(`driveResumeFrame`). */
      callTimeout?: SubWorkflowTimeoutGuard;
    },
  ): Promise<{ parked: boolean; output: unknown }> {
    const frame = this.restoreFrame(
      context,
      await this.loadAndBuildGraph(opts.workflowId),
      opts,
    );
    const invokerRow = await this.findResumedInvokerRow(
      savedExecution.id,
      opts.waitingNodeExec,
      opts.invokerRowHops,
      opts.invokerNode.id,
    );
    context.parentNodeExecutionId =
      invokerRow?.parentNodeExecutionId ?? undefined;
    if ('cancelled' in opts.inner) {
      const { cancelled } = opts.inner;
      if (invokerRow) {
        await this.markNodeCancelled(
          invokerRow,
          opts.invokerNode,
          context,
          savedExecution.id,
          { code: 'AbortError', message: cancelled.message },
        );
      } else {
        this.logger.warn(
          `Execution ${savedExecution.id}: 바깥 호출의 시간 한도로 끊긴 서브 워크플로우의 호출 노드 ` +
            `${opts.invokerNode.id} 의 RUNNING 행이 없다 — 행 마감과 NODE_CANCELLED 이벤트를 건너뛴다`,
        );
      }
      throw cancelled;
    }
    if ('failure' in opts.inner) {
      await this.routeCalledFrameFailure({
        executionId: savedExecution.id,
        context,
        workflowId: opts.workflowId,
        invokerNode: opts.invokerNode,
        invokerRow,
        failure: opts.inner.failure,
        executedNodes: frame.executedNodes,
      });
    } else {
      await this.completeCalledFrame({
        executionId: savedExecution.id,
        context,
        invokerNode: opts.invokerNode,
        invokerRow,
        subOutput: opts.inner.output,
        executedNodes: frame.executedNodes,
      });
    }
    return this.driveResumeFrame(savedExecution, context, {
      frame,
      startNode: opts.invokerNode,
      resultBasis: opts.resultBasis,
      callTimeout: opts.callTimeout,
    });
  }

  /**
   * 대기 뒤 재개한 서브 워크플로우가 끝난 호출을 마감한다. 대기 없이 끝난 호출(`executeNode`)과 같이 출력을 넣고,
   * 호출 노드 행을 `completed` 로 닫고, `execution.node.completed` 를 보내고, 실행 순서 로그에 남긴다. 다음
   * rehydration 은 이 행으로 호출 노드의 출력을 되살린다(`rehydrateContext`). 순서 로그는 읽지 않는다.
   *
   * 호출 시간은 호출 노드 행이 시작된 때부터 잰다. 그래서 입력을 기다린 시간이 들어간다.
   *
   * 호출 노드 행이 없으면(데이터 손실) 행 마감과 노드 이벤트만 건너뛴다.
   */
  private async completeCalledFrame(opts: {
    executionId: string;
    context: ExecutionContext;
    invokerNode: Node;
    invokerRow: NodeExecution | null;
    subOutput: unknown;
    executedNodes: Set<string>;
  }): Promise<void> {
    const { executionId, context, invokerNode, invokerRow } = opts;
    const handlerOutput = this.injectInvokerOutput(
      context,
      invokerNode,
      opts.subOutput,
      {
        durationMs: invokerRow
          ? Date.now() - invokerRow.startedAt.getTime()
          : undefined,
        executedNodes: opts.executedNodes,
      },
    );
    if (invokerRow) {
      await this.markNodeCompleted(
        executionId,
        invokerNode,
        invokerRow,
        context,
        handlerOutput as unknown as Record<string, unknown>,
      );
    } else {
      this.logger.warn(
        `Execution ${executionId}: 재개한 서브 워크플로우가 끝났지만 호출 노드 ${invokerNode.id} 의 RUNNING 행이 없다 — ` +
          `행 마감과 NODE_COMPLETED 이벤트를 건너뛴다`,
      );
    }
    await this.appendExecutionPath(executionId, invokerNode.id);
  }

  /**
   * REQ-SUBWF-018 — 대기 뒤 재개한 서브 워크플로우의 실패를 그 호출 노드(Workflow 노드)의 런타임 에러 출력으로
   * 바꾼다. 대기 없이 끝난 호출이 실패할 때(`WorkflowHandler` → `executeNode`)와 같은 출력 · 노드 실행 행 · 노드
   * 이벤트를 남긴다. 출력은 핸들러와 같은 `buildSubWorkflowErrorOutput` 으로 만들고, `executeNode` 와 같은
   * `commitAdaptedHandlerOutput` 으로 캐시에 넣은 뒤 `finalizeErrorPortNode` 로 호출 노드 행을 `failed` 로 닫는다.
   *
   * 호출 노드 행이 없으면(데이터 손실) 행 마감과 노드 이벤트만 건너뛴다. 출력과 에러 포트 진행은 같다.
   *
   * @throws ErrorPortFallbackError 호출 노드의 에러 포트에 연결선이 없을 때(Stop Workflow 폴백). `executeNode` 가
   *   같은 경우에 던지는 에러와 같다.
   */
  private async routeCalledFrameFailure(opts: {
    executionId: string;
    context: ExecutionContext;
    workflowId: string;
    invokerNode: Node;
    invokerRow: NodeExecution | null;
    failure: unknown;
    executedNodes: Set<string>;
  }): Promise<void> {
    const { executionId, invokerNode, invokerRow } = opts;
    const handlerOutput = buildSubWorkflowErrorOutput(
      buildWorkflowConfigEcho(invokerNode.config ?? {}),
      opts.failure,
    );
    const finalOutput = this.commitAdaptedHandlerOutput(
      opts.context,
      invokerNode.id,
      adaptHandlerReturn(handlerOutput),
      opts.executedNodes,
    );

    const { outgoingEdgeMap } = await this.loadAndBuildGraph(opts.workflowId);
    let fallbackMessage: string | null;
    if (invokerRow) {
      fallbackMessage = await this.finalizeErrorPortNode(
        executionId,
        invokerNode,
        invokerRow,
        invokerRow.parentNodeExecutionId ?? undefined,
        handlerOutput,
        finalOutput,
        outgoingEdgeMap,
      );
    } else {
      this.logger.warn(
        `Execution ${executionId}: 재개한 서브 워크플로우 실패를 넘길 호출 노드 ${invokerNode.id} 의 RUNNING 행이 없다 — ` +
          `행 마감과 NODE_FAILED 이벤트를 건너뛰고 에러 포트로 진행한다`,
      );
      fallbackMessage = this.graphTraversal.hasErrorEdge(
        invokerNode.id,
        outgoingEdgeMap,
      )
        ? null
        : readRoutedError(finalOutput).message;
    }
    // `executeNode` 처럼 에러 포트로 보낸 노드도 순서 로그에 남긴다. 연결선이 없어 아래에서 던질 때도 같다.
    await this.appendExecutionPath(executionId, invokerNode.id);
    if (fallbackMessage !== null) {
      this.logger.warn(
        `Execution ${executionId} node ${invokerNode.id} (${invokerNode.type}) routed a resumed ` +
          `sub-workflow failure to error port with no connected edge — ERROR_PORT_FALLBACK, stopping workflow`,
      );
      throw new ErrorPortFallbackError(fallbackMessage);
    }
  }

  /**
   * 재개한 호출 스택에서 호출 노드의 실행 행(park 때 RUNNING 으로 남은 행)을 찾는다. 대기 노드 행부터 부모 행
   * (`parentNodeExecutionId`)을 따라 `hops + 1` 번 올라간 행이다. `hops` 0 은 대기 노드 행의 부모, 곧 가장 안쪽 호출
   * 노드 행이다. 재귀 호출이면 같은 노드의 RUNNING 행이 여럿 남을 수 있어서 노드 ID 만으로 찾지 않는다.
   *
   * 연결이 끊겼거나(부모 행을 남기기 전의 옛 행) 찾은 행이 그 노드의 RUNNING 행이 아니면, 그 노드의 RUNNING 행 중
   * 가장 늦게 시작한 행을 쓴다.
   */
  private async findResumedInvokerRow(
    executionId: string,
    waitingNodeExec: NodeExecution,
    hops: number,
    invokerNodeId: string,
  ): Promise<NodeExecution | null> {
    let row: NodeExecution | null = null;
    let nextId = waitingNodeExec.parentNodeExecutionId ?? null;
    for (let step = 0; step <= hops; step++) {
      if (!nextId) {
        row = null;
        break;
      }
      row = await this.nodeExecutionRepository.findOne({
        where: { id: nextId, executionId },
      });
      nextId = row?.parentNodeExecutionId ?? null;
    }
    if (
      row?.nodeId === invokerNodeId &&
      row.status === NodeExecutionStatus.RUNNING
    ) {
      return row;
    }
    return this.nodeExecutionRepository.findOne({
      where: {
        executionId,
        nodeId: invokerNodeId,
        status: NodeExecutionStatus.RUNNING,
      },
      order: { startedAt: 'DESC' },
    });
  }

  /**
   * Resume(rehydration) 중 입력 처리 / 그래프 구동 실패를 Execution 단말 상태로
   * 마감한다. `ExecutionCancelledError` → `cancelled`, 그 외 → `failed`.
   * `RehydrationError` 는 호출 측(`driveResumeAwaited` catch / `rehydrateAndResume`
   * outer)이 `markExecutionCancelled` 로 직접 처리하므로 여기로 넘기지 않는다
   * (도달 시 방어적으로 failed 처리).
   *
   * **side-effect**: `failed` 종결 시 top-level 실행에 대해 `execution_failed` 알림도 발사한다
   * (best-effort, `dispatchExecutionFailedNotification`, spec/data-flow/8-notifications.md §1.1).
   * 일반 실행은 대부분 재개 세그먼트로 종결되므로 초기 세그먼트(`runExecution` catch)와 동일하게
   * 여기서도 발사해야 누락이 없다.
   */
  private async finalizeResumedExecutionOutcome(
    savedExecution: Execution,
    error: unknown,
  ): Promise<void> {
    if (error instanceof ExecutionCancelledError) {
      // ai-review C4/W3/W12 (2026-07-26) — runExecution catch 와 동일한 종결
      // 처리를 공유 헬퍼로 위임 ({@link finalizeCancelledExecution} JSDoc 참조).
      await this.finalizeCancelledExecution(
        savedExecution,
        'finalizeResumedExecutionOutcome',
      );
      return;
    }
    // 재개 세그먼트 종결 — 초기 세그먼트(runExecution catch)와 동일한 FAILED 종결 처리를
    // 공유 헬퍼로 위임한다 (상태·error·save·EXECUTION_FAILED emit·execution_failed dispatch).
    await this.finalizeFailedExecution(savedExecution, error, {
      rehydrated: true,
    });
  }

  /**
   * rehydration 종결 시 in-memory resolver / context / config 캐시 정리.
   * executionId 키만 다룬다 — background 본문의 bgKey resolver/context 는
   * `executeBackgroundSubgraph` finally 가 독립 정리하며 rehydration 경로와 교차하지 않는다.
   *
   * ai-review W10 (2026-07-26) — `containerCancelCheckedAtMs` (컨테이너 아이템
   * 경계 cancel 스로틀 상태) 도 함께 정리해 executionId 별 누수를 막는다.
   */
  private finalizeRehydrationCleanup(executionId: string): void {
    this.contextService.deleteContext(executionId);
    this.clearLlmDefaultConfigCache(executionId);
    this.containerCancelCheckedAtMs.delete(executionId);
  }

  private async markExecutionCancelled(
    executionId: string,
    code:
      | 'RESUME_CHECKPOINT_MISSING'
      | 'RESUME_FAILED'
      | 'RESUME_INCOMPATIBLE_STATE',
  ): Promise<void> {
    try {
      const message = ExecutionEngineService.resumeErrorMessage(code);
      const terminalFinishedAt = new Date();
      const result = await this.executionRepository
        .createQueryBuilder()
        .update(Execution)
        .set({
          status: ExecutionStatus.CANCELLED,
          error: {
            code,
            message,
          },
          finishedAt: terminalFinishedAt,
          durationMs: () => TERMINAL_DURATION_MS_SQL,
        })
        .setParameter(TERMINAL_FINISHED_AT_PARAM, terminalFinishedAt)
        .where('id = :id', { id: executionId })
        // WAITING_FOR_INPUT **및 RUNNING** 둘 다 cancel 대상. 호출처 중
        // `driveResumeAwaited` 의 RehydrationError 분기(ai_agent _resumeCheckpoint
        // 재구성 실패 등)는 `updateExecutionStatus(RUNNING)` **이후**에 도달하므로
        // 이 시점 Execution.status 는 RUNNING 이다. WAITING_FOR_INPUT 만 매치하면
        // affected=0 → DB cancel 미반영(Execution RUNNING 고착) + EXECUTION_CANCELLED
        // emit 억제 → 채널(텔레그램) graceful "세션 만료" 안내 무음. 나머지 호출처
        // (rehydrateAndResume outer catch = launch 이전 pre-check)는 WAITING_FOR_INPUT.
        // 두 상태 모두 "재개 실패" 의 합법적 cancel 대상이며, 이미 terminal
        // (CANCELLED/COMPLETED/FAILED) 이면 affected=0 으로 idempotent (중복 emit 회피).
        .andWhere('status IN (:...statuses)', {
          statuses: [
            ExecutionStatus.WAITING_FOR_INPUT,
            ExecutionStatus.RUNNING,
          ],
        })
        .returning(['id', 'durationMs'])
        .execute();
      // §7.5 / 방안 D — rehydration 실패로 cancelled 마킹 시 `EXECUTION_CANCELLED`
      // 를 emit 해 채널 어댑터(텔레그램 등)가 사용자에게 graceful "세션 만료 —
      // 새 대화 시작" 안내를 보낼 수 있게 한다. 과거에는 DB 만 갱신해 채널에
      // 무음이었다 (사용자는 응답 없음 후 다음 메시지가 새 대화로 시작). affected
      // 가 0 (이미 다른 worker 가 처리) 이면 중복 emit 회피.
      if ((result.affected ?? 0) > 0) {
        // emit 은 DB cancel 성공과 독립 — emit 실패가 cancel 자체를 무효화하지
        // 않도록 헬퍼가 별도 try/catch 로 격리해 오해 소지 있는 "markExecutionCancelled
        // 실패" 로그를 방지한다 (cancel 은 이미 commit 됨).
        await this.emitCancellationEvent(executionId, {
          durationMs: extractReturnedDurationMs(result),
          cancelledBy: 'system',
          error: { code, message },
          logContext: `markExecutionCancelled(${code})`,
        });
      }
    } catch (err) {
      this.logger.error(
        `markExecutionCancelled(${code}) 실패 — execution=${executionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * PR2b — §8 큐 대기 5분 초과로 admission 대기 중이던 `pending` Execution 을
   * `cancelled` 로 마감한다. `pending` 조건부 UPDATE(이미 admitted/cancel 이면
   * affected=0 no-op) + `execution.cancelled` emit(`cancelledBy='timeout'` — §7.5
   * rehydration cancel 과 동일 이벤트 경로). spec §8.
   */
  private async markQueueWaitTimeout(executionId: string): Promise<void> {
    const code = EngineErrorCode.EXECUTION_QUEUE_WAIT_TIMEOUT;
    const message = 'Execution cancelled: queue wait time exceeded';
    const terminalFinishedAt = new Date();
    try {
      const result = await this.executionRepository
        .createQueryBuilder()
        .update(Execution)
        .set({
          status: ExecutionStatus.CANCELLED,
          error: { code, message },
          finishedAt: terminalFinishedAt,
          // 이 경로의 `durationMs` 는 **큐 대기 시간**이다(실행 시간이 아니다) —
          // `started_at` 이 admission 전 생성 시각이라 그렇다. 의미가 다르지만 EIA §6 은
          // "종결까지의 경과" 로 정의하므로 계약상 일관된다.
          durationMs: () => TERMINAL_DURATION_MS_SQL,
        })
        .setParameter(TERMINAL_FINISHED_AT_PARAM, terminalFinishedAt)
        .where('id = :id', { id: executionId })
        .andWhere('status = :pending', { pending: ExecutionStatus.PENDING })
        .returning(['id', 'durationMs'])
        .execute();
      if ((result.affected ?? 0) > 0) {
        await this.emitCancellationEvent(executionId, {
          durationMs: extractReturnedDurationMs(result),
          cancelledBy: 'timeout',
          error: { code, message },
          logContext: 'markQueueWaitTimeout',
        });
        this.eventEmitter.releaseExecutionRouting(executionId);
      }
    } catch (err) {
      this.logger.error(
        `markQueueWaitTimeout 실패 — execution=${executionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * PR2b — §8 동시성 cap admission gate. `runExecutionFromQueue` 의 PENDING arm 에서
   * `runExecution` 직전 호출. 반환:
   *  - `'admitted'`: pending→running 원자 전이 성공(슬롯 확보) + `execution.status`
   *    RUNNING 동기화 + `EXECUTION_STARTED` emit → 호출자는 runExecution 진행.
   *  - `'cancelled'`: 큐 대기 5분 초과 → cancelled 마감 → 호출자 return.
   *  - `'deferred'`: ws/wf cap 초과 → delayed 재큐 → 호출자 return.
   *
   * **throw 도 계약의 일부다** — 조건부 UPDATE 의 `RETURNING` 이 배열이 아니면(드라이버
   * 반환 shape 이상) 값을 반환하지 않고 던진다. 트랜잭션이 롤백돼 부분 적용을 막고,
   * 호출자(`runExecutionFromQueue`)는 routing context 를 release 한 뒤 **그대로 재전파**해
   * BullMQ 재배달에 맡긴다. 삼키면 execution 이 running 으로 좌초한다.
   *
   * **TOCTOU**: **per-workspace `pg_advisory_xact_lock` 트랜잭션**으로 admission 을
   * 직렬화한 뒤 조건부 UPDATE(`WHERE status='pending' AND ws COUNT<cap AND wf COUNT<cap
   * RETURNING`)로 카운트-체크-전이한다. **조건부 UPDATE 단독은 불충분** — 서브쿼리
   * COUNT 가 스캔하는 다른 running 행에 락이 없어 서로 다른 execution 두 admission 이
   * 같은 스냅샷을 보고 둘 다 통과(cap 초과)한다(ai-review CRITICAL 실증). advisory lock
   * 이 같은 workspace 의 admission 을 순차화하고 다른 workspace 는 병렬 유지한다.
   * workspace COUNT 는 execution 에 workspace_id 컬럼이 없어 workflow join 으로 센다.
   * admission-time 5분 검사도 여기서 수행한다(별도 스캐너 없음 — delayed 재큐가 job
   * 을 유지, spec §8).
   */
  private async admitExecutionOrDefer(
    execution: Execution,
    input: unknown,
  ): Promise<'admitted' | 'cancelled' | 'deferred'> {
    const executionId = execution.id;
    // (a) 큐 대기 5분 초과 → cancel
    if (execution.queuedAt) {
      const waited = Date.now() - new Date(execution.queuedAt).getTime();
      if (waited > resolveQueueWaitTimeoutMs()) {
        await this.markQueueWaitTimeout(executionId);
        return 'cancelled';
      }
    }
    // (b) cap 로드 — workflow.settings(wf) + workspace.settings(ws)
    const workflow = await this.workflowRepository.findOne({
      where: { id: execution.workflowId },
      relations: { workspace: true },
    });
    const wfCap = resolveConcurrencyCap(
      workflow?.settings,
      DEFAULT_WORKFLOW_MAX_CONCURRENT_EXECUTIONS,
    );
    const wsCap = resolveConcurrencyCap(
      workflow?.workspace?.settings,
      DEFAULT_WORKSPACE_MAX_CONCURRENT_EXECUTIONS,
    );
    const workspaceId = workflow?.workspaceId;
    // (c) 원자 admission — **per-scope pg advisory lock 으로 같은 workspace 의 동시
    //     admission 을 직렬화**한 뒤 COUNT-체크-전이한다. 조건부 UPDATE 단독으로는
    //     서브쿼리 COUNT 가 스캔하는 다른 running 행에 락이 없어, 서로 다른 executionId
    //     두 admission 이 같은 COUNT 스냅샷을 보고 둘 다 통과(cap 초과)하는 TOCTOU
    //     race 가 있다(ai-review CRITICAL — 실 Postgres 재현). `pg_advisory_xact_lock`
    //     은 트랜잭션 종료 시 자동 해제되며, workspace 단위 락이라 서로 다른 workspace
    //     의 admission 은 병렬 진행된다. workspace COUNT 는 execution 에 workspace_id
    //     컬럼이 없어 workflow join. (workflow 미해결 시 workflowId 를 lock key fallback.)
    const lockKey = `exec-cap:${workspaceId ?? execution.workflowId}`;
    const admitted = await this.executionRepository.manager.transaction(
      async (m) => {
        await m.query('SELECT pg_advisory_xact_lock(hashtext($1))', [lockKey]);
        // 제네릭을 **달지 않는다.** `EntityManager.query` 의 선언 타입은 `Promise<any>` 라
        // 어떤 제네릭도 검증되지 않는 주장일 뿐이고, 여기서는 그 주장이 **틀렸었다** —
        // `UPDATE … RETURNING` 의 실제 shape 은 행 배열이 아니라 `[rows, rowCount]` 다.
        // 실제 shape 해석은 `updateReturningRows` 한 곳이 책임진다.
        const rows: unknown = await m.query(
          `UPDATE execution SET status = 'running', started_at = NOW()
           WHERE id = $1 AND status = 'pending'
             AND (SELECT COUNT(*) FROM execution wfe
                  JOIN workflow w ON w.id = wfe.workflow_id
                  WHERE w.workspace_id = $2 AND wfe.status = 'running') < $3
             AND (SELECT COUNT(*) FROM execution
                  WHERE workflow_id = $4 AND status = 'running') < $5
           RETURNING id`,
          [executionId, workspaceId, wsCap, execution.workflowId, wfCap],
        );
        // **던지는 것 자체는 유지한다.** 이 자리에서 `return false`(defer)로 삼키면 트랜잭션이
        // **커밋**되는데, shape 이 어긋났다는 것은 UPDATE 가 실제로 행을 갱신했는지 알 수
        // 없다는 뜻이다. 갱신됐는데 앱이 defer 로 처리하면 DB 는 `running`, 워커는 없음 —
        // 실행이 영영 붕 뜬다. 예외는 트랜잭션을 되돌려 그 분기를 원천 차단한다.
        // 가드가 더하는 것은 **판정 변경이 아니라 진단**이다.
        // **UPDATE 는 `[rows, rowCount]` 튜플을 돌려준다** — `rows.length === 1` 을 그대로
        // 쓰면 항상 2 라 영원히 거짓이었다(실측). 그래도 제품이 돌아간 이유는 이 UPDATE 가
        // **이미 커밋**돼 row 가 running 이 되고, 재큐된 job 을 `runExecutionFromQueue` 의
        // RUNNING arm 이 "stalled 재배달" 로 오인해 §7.5 rehydration 으로 재구동했기 때문이다.
        // 결과만 맞고 경로가 틀렸다 — 매 실행 2s 지연 + 아래 `if (admitted)` 블록
        // (`recordRunningSegmentStart`·`EXECUTION_STARTED` emit) 이 통째로 사문화됐다.
        return (
          updateReturningRows<{ id: string }>(
            rows,
            `admission UPDATE, execution ${executionId} — 트랜잭션을 롤백한다`,
          ).length === 1
        );
      },
    );
    if (admitted) {
      execution.status = ExecutionStatus.RUNNING; // → runExecution 전이 skip
      // §8 active-running 누적 타임아웃(PR2a) — updateExecutionStatus choke point 를
      // 우회했으므로 segmentStartMs baseline 을 여기서 보정한다(ai-review CRITICAL:
      // 누락 시 admission 경유 실행의 첫 세그먼트가 타임아웃 가드에서 0 으로 취급됨).
      this.recordRunningSegmentStart(executionId);
      await this.eventEmitter.emitExecution(
        executionId,
        ExecutionEventType.EXECUTION_STARTED,
        { status: ExecutionStatus.RUNNING },
      );
      return 'admitted';
    }
    // (d) cap 초과 → delayed 재큐. jobId 생략(auto-id) 이라 현재 job 과 충돌 없이
    //     backoff 후 재-pick up → admission 재검사. 여러 재큐가 쌓여도 첫 admitted
    //     이후 나머지는 status!=pending → runExecutionFromQueue terminal arm 이 discard.
    await this.executionRunQueue.add(
      'execution-run',
      { executionId, input },
      {
        delay: EXECUTION_ADMISSION_RETRY_DELAY_MS,
        removeOnComplete: true,
        removeOnFail: false,
      },
    );
    return 'deferred';
  }

  private async markNodeExecutionFailed(
    nodeExecutionId: string,
    code:
      | 'RESUME_CHECKPOINT_MISSING'
      | 'RESUME_FAILED'
      | 'RESUME_INCOMPATIBLE_STATE',
  ): Promise<void> {
    try {
      await this.nodeExecutionRepository
        .createQueryBuilder()
        .update(NodeExecution)
        .set({
          status: NodeExecutionStatus.FAILED,
          error: {
            code,
            message: ExecutionEngineService.resumeErrorMessage(code),
          },
          finishedAt: new Date(),
        })
        .where('id = :id', { id: nodeExecutionId })
        // WAITING_FOR_INPUT **및 RUNNING** 둘 다 fail 대상 (markExecutionCancelled 와
        // 동형). 재개 진입 원자 claim(CLE-EXEC-RECOVERY-REHYDRATE) 이후 대상 row 는 RUNNING 이므로,
        // claim 후 rehydration 프로세스 실패의 롤백은 RUNNING → FAILED 로 이뤄진다 —
        // WAITING_FOR_INPUT 만 매치하면 affected=0 → stuck RUNNING (핵심 회귀). claim
        // 이전 pre-check 단계 실패는 여전히 WAITING_FOR_INPUT 이라 두 상태 모두 대상.
        // 이미 terminal 이면 affected=0 으로 idempotent.
        .andWhere('status IN (:...statuses)', {
          statuses: [
            NodeExecutionStatus.WAITING_FOR_INPUT,
            NodeExecutionStatus.RUNNING,
          ],
        })
        .execute();
    } catch (err) {
      this.logger.error(
        `markNodeExecutionFailed(${code}) 실패 — nodeExec=${nodeExecutionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  private static resumeErrorMessage(
    code:
      | 'RESUME_CHECKPOINT_MISSING'
      | 'RESUME_FAILED'
      | 'RESUME_INCOMPATIBLE_STATE',
  ): string {
    switch (code) {
      case 'RESUME_CHECKPOINT_MISSING':
        return 'Execution checkpoint missing — DB row 부재 또는 상태 불일치로 rehydration 불가';
      case 'RESUME_FAILED':
        return 'Execution rehydration failed — continuation queue retry 소진 또는 후속 (Phase 2.3a) 미구현 분기';
      case 'RESUME_INCOMPATIBLE_STATE':
        return '대화 세션을 재개할 수 없습니다 — 새 대화를 시작해 주세요 (재개 체크포인트 부재/손상)';
    }
  }

  /**
   * 크래시/재시작으로 mid-dispatch 였던 `NodeExecution(status=RUNNING)` orphan row 를
   * terminal(FAILED)로 마감한다. re-drive(§7.5 case B)는 완료 노드 이후를 **새 row** 로
   * 재실행하므로(§7.3 at-least-once) 옛 RUNNING row 는 이 시점에 닫아야 부모 Execution
   * 종결 후 유령 "running" 노드가 남지 않는다 (옛 recoverStuckExecutions cascade 복원).
   * 완료 노드는 이미 COMPLETED 라 대상 아님.
   *
   * `nodeExecutionId` 를 주면 그 행 하나만 마감한다. 크래시한 AI 재개 턴을 다시 돌리는
   * 경로({@link replayCrashedAiTurn})가 쓴다. 중첩 실행에서는 호출 노드 행이 park 중에도
   * RUNNING 이고 재생 뒤 bubble-up 이 그 아래에서 이어 가므로 닫지 않는다.
   *
   * Background 본문의 행은 닫지 않는다({@link findRunningMainRows}). 본문을 돌리던 서버가 죽어 남은 행은
   * 본문을 다시 돌릴 때 {@link failRowsOfInterruptedBody} 가 닫는다.
   */
  private async failOrphanRunningNodeExecutions(
    executionId: string,
    nodeExecutionId?: string,
  ): Promise<void> {
    const ids = nodeExecutionId
      ? [nodeExecutionId]
      : (await this.findRunningMainRows(executionId)).map(({ id }) => id);
    await this.failSupersededRows(executionId, ids, {
      message: 'Node run superseded by crash re-drive (§7.5 case B)',
    });
  }

  /**
   * 메인 실행의 `running` 행. Background 본문은 다른 워커에서 계속 돌 수 있으므로 본문의 행은 뺀다
   * ([「Background 본문의 행」](CLE-EXEC-RECOVERY-RESTORE#background-본문의-행)).
   */
  private async findRunningMainRows(
    executionId: string,
    manager?: EntityManager,
  ): Promise<NodeExecution[]> {
    const nodeExecutions =
      manager?.getRepository(NodeExecution) ?? this.nodeExecutionRepository;
    const nodes = manager?.getRepository(Node) ?? this.nodeRepository;
    const running = await nodeExecutions.find({
      where: { executionId, status: NodeExecutionStatus.RUNNING },
    });
    return withoutBackgroundBodyRows(running, { nodeExecutions, nodes });
  }

  /**
   * 서버가 죽어 끊긴 본문이 남긴 `running` 행을 닫는다. 큐가 같은 작업을 다시 배달하면 본문은 처음부터 새 행으로 돈다.
   * 부르는 노드와 컨테이너의 행은 안쪽이 도는 동안 `running` 이므로 `running` 인 행만 따라 내려간다. 본문 안
   * Background 의 행은 이미 끝나 있어서 그 본문의 행에는 닿지 않는다.
   *
   * 앞선 워커가 죽었는지는 확인하지 않는다. 작업 잠금만 놓치고 살아 있으면 그 워커가 실행 중인 행도 닫힌다. 메인
   * 재구동이 받아들인 한계와 같다([남은 zombie race](CLE-EXEC-RECOVERY-REDRIVE#남은-zombie-race)).
   */
  private async failRowsOfInterruptedBody(
    executionId: string,
    backgroundRowId: string,
  ): Promise<void> {
    const ids = new Set<string>();
    let parents = [backgroundRowId];
    while (parents.length > 0) {
      const rows = await this.nodeExecutionRepository.find({
        where: {
          executionId,
          parentNodeExecutionId: In(parents),
          status: NodeExecutionStatus.RUNNING,
        },
        select: { id: true },
      });
      parents = rows.map(({ id }) => id).filter((id) => !ids.has(id));
      for (const id of parents) ids.add(id);
    }
    await this.failSupersededRows(executionId, [...ids], {
      code: EngineErrorCode.SERVER_INTERRUPTED,
      message:
        'Node run interrupted: the server running the background body stopped',
    });
  }

  /** 새 행으로 다시 실행할 노드의 `running` 행을 `failed` 로 닫는다. */
  private async failSupersededRows(
    executionId: string,
    ids: string[],
    error: { code?: string; message: string },
  ): Promise<void> {
    if (ids.length === 0) return;
    await this.nodeExecutionRepository
      .createQueryBuilder()
      .update(NodeExecution)
      .set({
        status: NodeExecutionStatus.FAILED,
        error,
        finishedAt: new Date(),
      })
      .where('execution_id = :executionId', { executionId })
      .andWhere('status = :running', {
        running: NodeExecutionStatus.RUNNING,
      })
      .andWhere('id IN (:...ids)', { ids })
      .execute();
  }

  /**
   * §7.5 case B — 크래시한 AI 재개 턴이 있으면 그 턴을 다시 돌린다. 돌렸으면 `true`,
   * 대상이 아니거나 재구성이 안 되면 `false` 이고 호출 측이 기존 재구동(처음부터)으로 간다.
   * 재구성 가능 여부는 재생 전에 같은 재구성기로 확인한다. 재생 중에 실패하면 case A 처럼
   * RESUME_INCOMPATIBLE_STATE 로 끝나므로, 여기서 걸러 처음부터 돈다.
   */
  private async tryReplayCrashedAiTurn(
    savedExecution: Execution,
  ): Promise<boolean> {
    const crashedTurn = await this.findCrashedAiTurn(savedExecution);
    if (!crashedTurn) return false;
    const executionId = savedExecution.id;
    const replayContext = await this.rehydrateContext(
      savedExecution,
      null,
      crashedTurn.oldRow,
    );
    try {
      this.buildRetryReentryState(
        savedExecution,
        crashedTurn.node,
        replayContext,
        crashedTurn.checkpoint,
        { resumeMode: true },
      );
    } catch (probeErr) {
      this.logger.warn(
        `[crash-redrive] execution ${executionId} AI 재개 턴 재구성 불가 — 처음부터 재구동: ${
          probeErr instanceof Error ? probeErr.message : String(probeErr)
        }`,
      );
      return false;
    }
    await this.replayCrashedAiTurn(savedExecution, replayContext, crashedTurn);
    return true;
  }

  /**
   * §7.5 case B — 재개 턴의 LLM 호출 중 크래시한 멀티턴 AI 노드를 RUNNING 행에서 찾는다.
   * 정본은 NERV `CLE-EXEC-STATE-RESUME` 「크래시 재구동에서 처리 중이던 턴을 다시 돌린다」다.
   *
   * 아래가 모두 맞을 때만 후보를 돌려준다. 하나라도 어긋나면 `null` 이고 호출 측은 기존
   * 재구동(그 노드를 처음부터)으로 간다.
   * - RUNNING 행 가운데 출력이 AI 대화 재개 스냅샷인 행이 정확히 하나다.
   * - 최상위(`resume_call_stack` 없음)면 그 행에 부모가 없고 다른 RUNNING 행이 없다.
   * - 중첩이면 호출 스택이 지원 버전 이하로 온전하고, 나머지 RUNNING 행이 프레임마다
   *   하나씩인 호출 노드 행이며, AI 행의 부모가 가장 안쪽 호출 노드 행이다. park 한 중첩
   *   실행의 행 모양이 이렇다(`executeNode` 의 `ParkReleaseSignal` 분기).
   * - 노드 정의가 있고 체크포인트 대상 타입이다.
   * - 스냅샷에서 처리 중이던 입력을 읽을 수 있고 `_resumeCheckpoint` 가 객체이며 버전이
   *   지원 범위다(case A {@link resumeFromCheckpoint} 와 같은 검사).
   */
  private async findCrashedAiTurn(savedExecution: Execution): Promise<{
    oldRow: NodeExecution;
    node: Node;
    turn: CrashedAiTurn;
    checkpoint: Record<string, unknown>;
  } | null> {
    const executionId = savedExecution.id;
    const skip = (reason: string): null => {
      this.logger.log(
        `[crash-redrive] execution ${executionId} AI 재개 턴 재생 안 함(${reason}) — 처음부터 재구동.`,
      );
      return null;
    };
    const running = await this.findRunningMainRows(executionId);
    const aiRows = running.filter((r) =>
      isAiResumedWaitingEnvelope(r.outputData),
    );
    if (aiRows.length === 0) return null;
    if (aiRows.length > 1) return skip('재개 스냅샷 행이 여럿');
    const oldRow = aiRows[0];
    const others = running.filter((r) => r.id !== oldRow.id);

    const callStack = savedExecution.resumeCallStack;
    const frames = callStack?.frames;
    if (Array.isArray(frames) && frames.length) {
      if (
        typeof callStack?.version === 'number' &&
        callStack.version > CALL_STACK_SCHEMA_VERSION
      ) {
        return skip('호출 스택 미래 버전');
      }
      if (findBrokenCallStackFrame(frames)) return skip('호출 스택 손상');
      if (!matchesCallStackRowShape(oldRow, others, frames)) {
        return skip('호출 노드 행이 호출 스택과 다름');
      }
    } else if (oldRow.parentNodeExecutionId || others.length) {
      return skip('최상위 행 모양이 다름');
    }

    const node = await this.nodeRepository.findOneBy({ id: oldRow.nodeId });
    if (!node || !this.isCheckpointEligibleNodeType(node.type)) {
      return skip('노드 정의 없음 또는 체크포인트 비대상');
    }
    const turn = readCrashedAiTurn(oldRow.outputData);
    if (!turn) return skip('처리 중이던 입력 없음');
    const checkpoint = readValidCheckpoint(turn.waitingEnvelope);
    if (checkpoint === 'missing') return skip('_resumeCheckpoint 없음 · 손상');
    if (checkpoint === 'future') return skip('_resumeCheckpoint 미래 버전');
    return { oldRow, node, turn, checkpoint };
  }

  /**
   * §7.5 case B — {@link findCrashedAiTurn} 이 찾은 턴을 새 행으로 다시 돌린다.
   *
   * 1. 옛 AI 행 하나만 마감한다(출력은 지우지 않는다). 중첩 호출 노드 행은 둔다.
   * 2. 같은 부모 · 같은 입력으로 새 RUNNING 행을 만들고 `NODE_STARTED` 를 보낸다.
   * 3. 턴 이전 대기 봉투를 컨텍스트에 싣는다. case A 가 대기 행 출력을 싣는 것과 같다.
   * 4. 스냅샷의 입력을 continuation payload 로 바꿔 {@link resumeFromCheckpoint} 에
   *    넘긴다. 최상위는 `driveResumeAwaited`, 중첩은 `driveCallStackResume` 로 갈린다.
   *    새 사용자 메시지를 기다리지 않는다.
   *
   * 재생 진입의 사전 검사(그래프 위치 등)가 실패하면 새 행을 `RESUME_*` 로 마감하고
   * 다시 던진다. 호출 측 catch 가 실행을 마감한다(case A 와 같은 처리).
   */
  private async replayCrashedAiTurn(
    savedExecution: Execution,
    context: ExecutionContext,
    found: { oldRow: NodeExecution; node: Node; turn: CrashedAiTurn },
  ): Promise<void> {
    const executionId = savedExecution.id;
    const { oldRow, node, turn } = found;
    await this.failOrphanRunningNodeExecutions(executionId, oldRow.id);
    const parentNodeExecutionId = oldRow.parentNodeExecutionId ?? undefined;
    const nodeExec = await this.createNodeExecution(
      executionId,
      node.id,
      NodeExecutionStatus.RUNNING,
      parentNodeExecutionId,
      oldRow.inputData,
    );
    this.contextService.setNodeOutputs(
      this.contextKeyOf(context),
      node.id,
      storedOutputAsStructured(turn.waitingEnvelope),
      turn.waitingEnvelope,
    );
    await this.eventEmitter.emitNode(
      executionId,
      node.id,
      NodeEventType.NODE_STARTED,
      {
        nodeExecutionId: nodeExec.id,
        parentNodeExecutionId,
        status: NodeExecutionStatus.RUNNING,
        nodeType: node.type,
        nodeLabel: node.label ?? node.type,
        input: oldRow.inputData,
        startedAt: nodeExec.startedAt?.toISOString?.(),
      },
    );
    const payload = crashedTurnPayloadOf(turn.interaction);
    this.logger.log(
      `[crash-redrive] execution ${executionId} AI 재개 턴 재생 — node=${node.id} oldRow=${oldRow.id} newRow=${nodeExec.id}`,
    );
    try {
      await this.resumeFromCheckpoint(savedExecution, context, {
        node,
        nodeExec,
        payload,
      });
    } catch (err) {
      await this.markNodeExecutionFailed(
        nodeExec.id,
        err instanceof RehydrationError
          ? err.code
          : 'RESUME_CHECKPOINT_MISSING',
      );
      throw err;
    }
  }

  /**
   * PR4 — BullMQ stalled 재배달이 `maxStalledCount` 를 소진해 execution-run job 이
   * dead-letter(failed) 된 경우의 terminal 마감 (`ExecutionRunProcessor.onFailed` 호출).
   *
   * **status='running' 조건부**로만 `failed` + `error.code='WORKER_HEARTBEAT_TIMEOUT'`
   * 를 마킹한다 — setup-throw 경로는 이미 terminal(`failFirstSegmentSetupBestEffort`)
   * 이라 affected=0 no-op 이고, 크래시 세그먼트가 마킹하지 못한 채 stalled 소진된
   * 경우(RUNNING 잔류)만 발동한다. 이 조건이 두 실패 경로를 자연 분기한다.
   * 자식 RUNNING NodeExecution 도 cascade 마감(유령 running 제거).
   *
   * **두 UPDATE 는 단일 트랜잭션이다 (2026-08-15)** — 자매 {@link cancelParkedExecution} ·
   * `markWebChatIdleTimeout` 과 동형이다. 종전엔 **이 함수만** 둘이 각각 autocommit 이라,
   * 첫 문장이 커밋된 뒤 둘째가 실패하면 자식이 **영구 `RUNNING`** 으로 잔류했다 — 자매 두
   * 함수의 주석이 경고하는 바로 그 실패 모드이고, 셋 중 이 하나만 열려 있었다.
   * emit·cleanup 은 **커밋 이후** best-effort 로 실행한다(자매와 같은 순서).
   * 잠금 순서도 자매 · `claimResumeEntry` 와 같은 Execution → NodeExecution 이다.
   *
   * **함수 레벨 `try/catch` 는 의도적으로 없다** — 자매 둘과 다른 유일한 점이다. 유일
   * 호출부(`ExecutionRunProcessor.onFailed`)가 `.catch()` 로 흡수하므로 최종 동작은
   * 동등하고, 여기서 삼키면 트랜잭션 실패가 관측 불가능해진다. 이 계약은 회귀 테스트로
   * 잠겨 있다(중간 실패 시 throw + 종결 이벤트 미발행).
   *
   * ⚠️ **알려진 이론적 race(수용, §7.5 case B 각주와 동일 class)**: job 이 stalled 를
   * 소진해 failed→onFailed 되는 순간, **부팅 backstop `recoverStuckExecutions`** 가
   * 같은 stale RUNNING 을 re-claim 해 재구동 중일 수 있다. 그 경우 본 조건부 UPDATE
   * (`WHERE status='running'`)가 정상 재구동 중인 세그먼트를 `WORKER_HEARTBEAT_TIMEOUT`
   * 로 잘못 마감할 수 있다. 발생 창은 "job stalled 소진 == 서버 부팅 스캔" 이 겹치는
   * 극히 narrow 한 순간에 한정되고, 재구동이 시작할 때 읽은 끝난 노드는 다시 실행하지 않으며,
   * 완전 fencing 은 세그먼트-start/owner-token 영속(defer, §Rationale)에 의존한다.
   * 이는 이미 문서화된 zombie double-drive 노출과 동일 class 로, 신규 회귀가 아니다.
   */
  async finalizeStalledExhausted(executionId: string): Promise<void> {
    const finishedAt = new Date();
    // DB 와 emit 이 **같은 객체**를 쓰게 한 곳에 둔다. 종전엔 emit 이 이 message 를 손으로
    // 다시 적었고, 그 과정에서 `attempts` 가 빠져 두 표현이 이미 어긋나 있었다.
    const stalledError = {
      code: EngineErrorCode.WORKER_HEARTBEAT_TIMEOUT,
      message: 'Execution failed: worker crash (stalled 재배달 attempts 소진)',
    };
    // 자매 둘과 동형인 단일 트랜잭션 — **근거는 위 JSDoc 참조**(같은 설명을 두 곳에 두면
    // 한쪽만 갱신돼 모순된다).
    let stalledDurationMs: number | null = null;
    let finalized = false;
    await this.dataSource.transaction(async (manager) => {
      const result = await manager
        .createQueryBuilder()
        .update(Execution)
        .set({
          status: ExecutionStatus.FAILED,
          error: stalledError,
          finishedAt,
          // 이 경로는 **엔티티를 로드하지 않는다** — `started_at` 이 JS 쪽에 없다. 같은 문장
          // 안에서 SQL 로 계산하고 `RETURNING` 으로 되받아 emit 에 싣는다. DB 와 wire 가
          // **같은 값**을 쓰게 하려는 것이다.
          // 음수(시계 역행)는 `NULL`, int4 상한은 saturate — 근거는 헬퍼 JSDoc 참조.
          durationMs: () => TERMINAL_DURATION_MS_SQL,
        })
        .setParameter(TERMINAL_FINISHED_AT_PARAM, finishedAt)
        .where('id = :id', { id: executionId })
        .andWhere('status = :running', { running: ExecutionStatus.RUNNING })
        .returning(['id', 'durationMs'])
        .execute();
      if ((result.affected ?? 0) === 0) return; // 이미 terminal — no-op
      // `raw` 는 드라이버 원본이라 컬럼명이 snake_case 다 (#1168 에서 배운 형태).
      // 반대로 `.returning([...])` 배열은 **엔티티 속성 경로**(`durationMs`)를 받는다. 컬럼 이름을
      // 넘기면 TypeORM 이 그 항목을 조용히 빼서 이 값이 늘 `null` 이었다(CLE-T-0WDZ5G). 정적 가드:
      // `repo-guards/__tests__/returning-property-path.spec.ts`.
      stalledDurationMs = extractReturnedDurationMs(result);

      // 자식 RUNNING NodeExecution cascade 마감 (유령 running 제거 — 옛 recoverStuck
      // Executions cascade 와 동일). Execution UPDATE 가 affected:1 이었으므로 여기까지
      // 온 경우만 실행된다(멱등 안전). Background 본문은 메인이 끝나도 계속 돌므로 본문의 행은 닫지 않는다.
      const rows = await this.findRunningMainRows(executionId, manager);
      if (rows.length === 0) {
        finalized = true;
        return;
      }
      await manager
        .createQueryBuilder()
        .update(NodeExecution)
        .set({
          status: NodeExecutionStatus.FAILED,
          error: {
            // 부모와 같은 code — 위 `stalledError` 상수를 도입한 이유(손으로 반복하면
            // 갈린다)가 이 자리에서 그대로 재현되고 있었다. 거리를 줄 수로 적으면
            // 코드가 움직일 때마다 틀린다.
            code: stalledError.code,
            message: 'Node failed: parent execution stalled (재배달 소진)',
          },
          finishedAt,
        })
        .where('execution_id = :executionId', { executionId })
        .andWhere('status = :running', { running: NodeExecutionStatus.RUNNING })
        .andWhere('id IN (:...ids)', { ids: rows.map(({ id }) => id) })
        .execute();
      finalized = true;
    });
    if (!finalized) return;

    this.logger.warn(
      `[execution-run] stalled 소진 → Execution ${executionId} failed (WORKER_HEARTBEAT_TIMEOUT)`,
    );
    // 커밋 이후 best-effort 부수효과 — DB 상태는 이미 원자적으로 일관하다.
    this.finalizeRehydrationCleanup(executionId);
    await this.eventEmitter.emitTerminalExecution(executionId, {
      type: 'failed',
      error: toTerminalErrorPayload(stalledError),
      // UPDATE 가 되돌려준 **영속된 값**. 다시 계산하지 않는다.
      durationMs: stalledDurationMs,
    });
  }

  /**
   * §7.5 case B — 크래시/재시작 RUNNING 세그먼트 re-drive 드라이브. waiting 재개
   * (case A, `driveResumeAwaited`)와 달리 도착 payload·waiting 노드·turn 핸들러가
   * 없다. rehydrateContext 로 끝난 노드를 복원한 뒤 그래프를
   * `runNodeDispatchLoop({pointer:0})` 로 frontier 부터
   * forward 재구동한다(임의 노드 타입 — §7.2 일반화). 완료 노드는 미재실행(§7.3).
   *
   * 재구동 도중 새 blocking 노드 도달 시 정상 park → WAITING 유지 + 다음
   * continuation 이 case A 로 재개. 재구동 불가(checkpoint 부재/손상)는
   * `RESUME_CHECKPOINT_MISSING` terminal. 본 메서드는 detached(fire-and-forget)
   * 이므로 모든 예외를 in-band 단말 처리하고 reject 하지 않는다.
   */
  private async redriveStuckExecution(executionId: string): Promise<void> {
    const savedExecution = await this.executionRepository.findOneBy({
      id: executionId,
    });
    // re-claim 후 곧바로 로드 — RUNNING 이어야 한다. 아니면(동시 cancel 등) skip.
    if (!savedExecution || savedExecution.status !== ExecutionStatus.RUNNING) {
      this.logger.debug(
        `[crash-redrive] execution ${executionId} 재구동 불가(status=${savedExecution?.status ?? 'absent'}) — skip.`,
      );
      return;
    }

    try {
      // §7.5 / CCH-AD-05 — slow-path 재개 시 outbound routing context 재등록
      // (case A 와 동일 — terminal event 시 자동 release). best-effort.
      if (savedExecution.triggerId && savedExecution.workflowId) {
        try {
          const chatChannel = extractChatChannelFromInput(
            savedExecution.inputData,
          );
          this.eventEmitter.registerExecutionRouting(executionId, {
            triggerId: savedExecution.triggerId,
            workflowId: savedExecution.workflowId,
            ...(chatChannel ? { chatChannel } : {}),
          });
        } catch (routingErr) {
          this.logger.warn(
            'routing context 재등록 실패 — best-effort, 재구동 계속',
            {
              executionId,
              error:
                routingErr instanceof Error
                  ? routingErr.message
                  : String(routingErr),
            },
          );
        }
      }

      // 크래시 시점 mid-dispatch 였던 자식 RUNNING NodeExecution 을 terminal 로 마감
      // (ai-review side-effect W). 재구동은 완료 노드 이후 frontier 를 **새 NodeExecution
      // row** 로 재실행하므로(§7.3 at-least-once), 옛 RUNNING row 를 방치하면 부모가
      // COMPLETED 로 마감된 뒤에도 그 노드만 영구 `running` orphan 으로 남아 타임라인/
      // 진행률 집계를 오염시킨다. 옛 recoverStuckExecutions 의 cascade FAILED 보장을
      // re-drive 진입 시점으로 옮겨 복원한다.
      // 재개 턴의 LLM 호출 중 크래시한 멀티턴 AI 노드는 그 턴을 새 행으로 다시 돌린다
      // (CLE-T-K9RZQV). 재료가 온전하지 않으면 아래 기존 재구동(처음부터)으로 간다.
      if (await this.tryReplayCrashedAiTurn(savedExecution)) return;

      // 멈춘 행이 아직 `running` 이어야 대상을 찾으므로 행을 마감하기 전에 부른다.
      await closeRestartedSopApprovals(
        { nodes: this.nodeRepository, dataSource: this.dataSource },
        executionId,
        (await this.findRunningMainRows(executionId)).map((row) => row.nodeId),
      );
      await this.failOrphanRunningNodeExecutions(executionId);

      // 끝난 노드 복원 — waiting 노드가 없으므로 null. 끝난 노드의 행으로
      // _restoredCalls/nodeOutputCache 재구성.
      // ⚠️ zombie 잔여 race(§Rationale): stale 판정은 heartbeat 없는 started_at 기준이라
      // 원 워커가 아직 살아있는데(hang/네트워크 단절 후 부활) 재구동될 수 있다. 여기서 읽은
      // 끝난 노드는 다시 실행하지 않지만 그 뒤에 원 워커가 끝낸 노드는 다시 실행할 수 있다.
      const context = await this.rehydrateContext(savedExecution, null);
      const graphState = await this.loadAndBuildGraph(
        savedExecution.workflowId,
      );
      await this.driveStuckRedrive(savedExecution, context, graphState);
    } catch (err) {
      // rehydrateContext / loadAndBuildGraph pre-check 실패 — RESUME_* terminal.
      // (driveStuckRedrive 내부 실패는 그 안에서 in-band 처리되므로 여기 도달 안 함.)
      this.finalizeRehydrationCleanup(executionId);
      if (err instanceof RehydrationError) {
        await this.markExecutionCancelled(executionId, err.code);
      } else {
        await this.markExecutionCancelled(
          executionId,
          'RESUME_CHECKPOINT_MISSING',
        );
        this.logger.error(
          `[crash-redrive] execution ${executionId} 재구동 setup 실패: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
  }

  /**
   * §7.5 case B 재구동 그래프 드라이브. `driveResumeAwaited`(case A)의 turn-이후
   * forward + 완결/park/에러 처리 구조를 공유하되, **turn 단계(dispatchResumeTurn)와
   * waiting 노드 처리를 제거**하고 완료 노드 이후부터 그래프를 forward 한다.
   */
  private async driveStuckRedrive(
    savedExecution: Execution,
    context: ExecutionContext,
    graphState: ExecutionGraphState,
  ): Promise<void> {
    const executionId = savedExecution.id;
    const { sortedNodeIds } = graphState;
    try {
      // 끝난 노드는 `reachable` 에 없으므로 처음부터 훑어도 다시 실행하지 않는다. 순환이
      // 되돌아가며 다시 연 노드만 한 번 더 실행한다. Execution 은 이미 RUNNING
      // (re-claim)이라 상태 전이가 필요 없다. 입력 규칙은 `reentryWorkflowInput` 에 있다.
      // 크래시 전에 끝나지 않은 진입 노드(Manual Trigger)가 저장된 입력을 받는다.
      const { reachable, executedNodes, input } = this.restoreFrame(
        context,
        graphState,
        {
          depth: 0,
          callCount: 1,
          workflowInput: this.reentryWorkflowInput(savedExecution),
        },
      );
      const dispatchResult = await this.runNodeDispatchLoop({
        executionId,
        savedExecution,
        context,
        graphState,
        executedNodes,
        reachable,
        nodeExecutionCount: new Map<string, number>(),
        pointer: 0,
        input,
        dispatchMeta: {
          startedAt: savedExecution.startedAt?.toISOString(),
          mode: 'manual',
        },
      });

      // 재구동 도중 downstream 블로킹 노드가 fresh park 하면 세그먼트 종료 —
      // Execution 은 WAITING_FOR_INPUT 으로 남고 다음 continuation 이 case A 로 재개.
      if (dispatchResult.parked) return;

      // COMPLETED 마감 (driveResumeAwaited 완결부와 동일).
      const lastNodeId = sortedNodeIds[sortedNodeIds.length - 1];
      if (lastNodeId) {
        savedExecution.outputData = resolveExecutionOutputValue(
          context,
          lastNodeId,
        );
      }
      // **조건 밖**이다 — `outputData` 만 마지막 노드에 의존한다. 종전엔 셋 다 `if` 안에
      // 있어서, 노드가 없는 그래프면 `finishedAt`/`durationMs` 가 비어 있는 채로 emit 됐다
      // (`durationMs` 를 payload 에 실으면 `undefined` 가 wire 로 나가는 자리였다).
      savedExecution.finishedAt = new Date();
      applyResolvedDuration(savedExecution);
      const completed = await this.updateExecutionStatus(
        savedExecution,
        ExecutionStatus.COMPLETED,
      );
      if (completed) {
        await this.eventEmitter.emitTerminalExecution(executionId, {
          type: 'completed',
          durationMs: resolveTerminalDurationMs(savedExecution),
        });
      }
    } catch (err: unknown) {
      // detached — 모든 예외를 in-band 단말 처리(BullMQ retry 대상 아님).
      // ExecutionCancelledError → cancelled, 그 외 → failed (§8 타임아웃 포함).
      await this.finalizeResumedExecutionOutcome(savedExecution, err);
    } finally {
      this.finalizeRehydrationCleanup(executionId);
    }
  }

  /**
   * Execute a workflow. Creates the execution record and enqueues execution
   * start — the caller gets the execution ID immediately (PENDING row).
   *
   * **SUMMARY#15 — 타이밍 계약**: 반환 시 Execution row 는 `pending` 상태이며
   * 실제 실행(노드 dispatch)은 `execution-run` 큐의 워커가 임의 시점·인스턴스에서
   * 비동기로 시작한다. 반환 직후 실행이 곧바로 시작된다는 보장이 없다.
   *
   * `options.executedBy` 는 수동 실행(사용자가 ▶ 누름)일 때, `options.triggerId`
   * 는 schedule/webhook 트리거 발화일 때 채운다. 두 값은 Execution 행에 저장되어
   * "최근 실행" 화면이 출처를 분류하는 데 쓰인다 (deriveExecutionTrigger).
   * 판별 유니온이라 둘이 동시에 truthy 로 전달될 수 없다.
   *
   * `options.workspaceId` 는 필수다. 워크플로우가 그 워크스페이스에 없으면 실행 행을 만들지 않는다.
   *
   * @throws WorkflowNotFoundError 워크플로우가 없거나 `options.workspaceId` 의 워크스페이스에 없을 때.
   *   둘을 구분하지 않는다.
   */
  async execute(
    workflowId: string,
    input: unknown,
    options: ExecuteOptions,
  ): Promise<string> {
    // 1. Validate workflow exists in the caller's workspace. 다른 워크스페이스의 워크플로우는 없는
    //    워크플로우와 같게 다룬다(없는 id 와 다른 워크스페이스의 id 를 구분하지 않는다). id 로 읽은 뒤
    //    명시 비교해 값이 비어도 조회 예외 대신 거부로 닫는다.
    const workflow = await this.workflowRepository.findOneBy({
      id: workflowId,
    });
    if (!workflow || workflow.workspaceId !== options.workspaceId) {
      throw new WorkflowNotFoundError(workflowId);
    }

    // 2. Create Execution record
    // Re-run 으로 생성된 실행만 chain 정보 세팅 (decision F2). 일반 실행은 null.
    // `in` 내로잉으로 unsafe cast 회피 — reRunOf/chainId 는 executedBy variant 전용.
    const reRunOf = 'reRunOf' in options ? (options.reRunOf ?? null) : null;
    const chainIdOpt = 'chainId' in options ? (options.chainId ?? null) : null;
    const dryRun = 'dryRun' in options ? (options.dryRun ?? false) : false;
    // webhook/chat-channel 트리거 호출 메타데이터 (§A.3). triggerId variant 전용 —
    // `in` 내로잉으로 unsafe cast 회피. 미전달(schedule/manual)은 NULL 영속.
    const sourceIp = 'sourceIp' in options ? (options.sourceIp ?? null) : null;
    const responseCode =
      'responseCode' in options ? (options.responseCode ?? null) : null;
    // 단일 노드 실행 (§1.3). executedBy variant 전용 — `in` 내로잉으로 unsafe cast
    // 회피. 미전달(일반/부분 실행)은 NULL 영속. previous_execution_id 는 입력 seed
    // 출처일 뿐 chain 관계가 아니다(re_run_of 와 분리).
    const singleNodeId =
      'singleNodeId' in options ? (options.singleNodeId ?? null) : null;
    const previousExecutionId =
      'previousExecutionId' in options
        ? (options.previousExecutionId ?? null)
        : null;
    const execution = this.executionRepository.create({
      workflowId,
      status: ExecutionStatus.PENDING,
      inputData: (input as Record<string, unknown>) ?? {},
      executedBy: options.executedBy,
      triggerId: options.triggerId,
      reRunOf,
      chainId: chainIdOpt,
      dryRun,
      sourceIp,
      responseCode,
      singleNodeId,
      previousExecutionId,
    });
    const savedExecution = await this.executionRepository.save(execution);
    const executionId = savedExecution.id;

    // 3. Enqueue 실행 시작 to `execution-run` intake 큐 (spec §4.1–4.3).
    //    현 fire-and-forget in-process 호출을 대체 — 임의 backend 인스턴스가
    //    work-stealing 으로 첫 active 세그먼트를 처리한다. row 는 위에서 이미
    //    `pending` 으로 저장됐으므로(executionId 즉시 발급 계약 유지) job 에는
    //    executionId + input 만 싣고, worker(`runExecutionFromQueue`)가 row 재조회
    //    → status 재검증 → routing 재등록 → runExecution 을 수행한다.
    //
    //    routing context 등록을 worker 로 옮긴 이유: registerExecutionRouting 은
    //    in-memory Map 이라 job 을 consume 한 인스턴스에 등록돼야 그 인스턴스의
    //    runExecution 이 emit 하는 terminal event 의 release 와 짝이 맞는다
    //    (work-stealing 으로 다른 인스턴스가 consume 할 수 있음). §7.5 rehydration
    //    slow path 가 routing 을 consumer 측에서 재등록하는 것과 동일 패턴.
    //
    //    jobId = executionId (1:1 enqueue) → BullMQ 가 중복 add 를 자동 dedup.
    //    priority 3-tier(§4.3): **executedBy 우선** — 수동 실행(schedule "지금 실행" runNow 포함)은
    //    `manual`. 트리거 발화(triggerId)는 호출부가 전달한 `options.triggerType`
    //    (`Trigger.type`: webhook/schedule)을 쓰고, 미전달 시 `webhook` fallback(비-HTTP
    //    트리거 방어). `manual`(1) > `webhook`(2) > `schedule`(3).
    const triggerType: ExecutionRunTriggerType = options.executedBy
      ? 'manual'
      : (options.triggerType ?? 'webhook');
    await this.executionRunQueue.add(
      'execution-run',
      { executionId, input },
      {
        jobId: buildExecutionRunJobId(executionId),
        priority: resolveExecutionRunPriority(triggerType),
        ...EXECUTION_RUN_QUEUE_DEFAULT_OPTS,
      },
    );

    return executionId;
  }

  /**
   * PR1 — `execution-run` intake 큐 worker 진입점 (spec §4.1–4.3).
   *
   * @internal — `ExecutionRunProcessor` 전용 진입점. NestJS DI 로 인해 `private`
   *   선언이 불가하나 모듈 외부에서 직접 호출해서는 안 된다.
   *
   * `ExecutionRunProcessor` 가 job 을 pick up 해 호출한다. row 를 재조회하고
   * (executionId), 아직 `pending` 인 경우에만 routing 재등록 후 `runExecution` 을
   * 수행한다. fire-and-forget 시절 `execute()` 의 routing 등록(step 3)·실패 시
   * routing release(step 4 .catch)를 이 곳으로 이동했다 — work-stealing 으로
   * job 을 실제 처리하는 인스턴스에서 등록/해제가 짝을 이루도록.
   *
   * **SUMMARY#7 — input 소유권**: `input` 은 `execute()` 가 job payload 에 실어
   * 보낸 원본 입력이다. row.inputData 와 동일 값이지만, worker 는 job payload 의
   * `input` 을 `runExecution(execution, input)` 에 그대로 전달해 원본 형태를
   * 보존한다. PR3 멱등 rehydration 도입 시 `runExecution(execution, execution.inputData)`
   * 로 일원화하고 job payload 에서 `input` 을 제거 예정. 두 값이 diverge 하는
   * 경우의 동작은 현재 미정의 — PR1 에서는 항상 일치한다고 가정.
   *
   * 멱등성: jobId = executionId 라 중복 enqueue 는 BullMQ 가 차단하지만, 큐 대기
   * 중 cancel 된 경우 등을 위해 `status === pending` 을 재검증해 아니면 ack-discard.
   * 실행 실패는 `runExecution` 이 Execution 을 `failed` 로 마킹하고 정상 반환하므로
   * 본 메서드는 setup 단계 미처리 throw 만 catch 해 routing 을 정리한다 (PR1 은
   * crash-retry 미도입 — job 을 re-throw 없이 ack 하여 비멱등 노드 이중 실행 방지).
   *
   * **SUMMARY#1 — TOCTOU 보류**: status 재검증(`findOneBy`)과 `registerExecutionRouting`
   * 사이에 cancel API / recoverStuckExecutions 가 row 상태를 변경하면 stale routing
   * context 가 Map 에 잔류 가능. PR2 동시성 cap 구현 전 conditional UPDATE 원자화
   * 예정 (현 단계: status 불일치 시 debug 로그로 ack-discard — stale routing 의
   * 실질적 위험은 PR2 동시성 증가 후 구체화).
   */
  async runExecutionFromQueue(
    executionId: string,
    input: unknown,
  ): Promise<void> {
    const execution = await this.executionRepository.findOneBy({
      id: executionId,
    });
    if (!execution) {
      this.logger.warn(
        `[execution-run] Execution ${executionId} 없음 — ack-discard (이미 삭제됐거나 잘못된 job).`,
      );
      return;
    }
    // PR4 — execution-run job 은 세 갈래로 처리한다:
    //  (a) PENDING → 정상 첫 세그먼트 시작(아래 fall-through).
    //  (b) RUNNING → BullMQ **stalled 재배달**(워커 크래시로 lock 소실 → 다른 워커에
    //      재배달)이다. 크래시한 active 세그먼트를 §7.5 case B 로 재구동한다(PR3
    //      `redriveStuckExecution` 재사용). BullMQ job lock 이 동시 처리를 막으므로
    //      별도 DB claim 불요; 끝난 노드 복원과 남은 RUNNING 행 마감은 redrive 가 담당.
    //  (c) terminal(completed/failed/cancelled)·WAITING_FOR_INPUT → 이미 종결/park.
    //      재실행 금지 — ack-discard.
    if (execution.status === ExecutionStatus.RUNNING) {
      this.logger.warn(
        `[execution-run] Execution ${executionId} stalled 재배달 감지(status=running) — §7.5 case B 재구동.`,
      );
      // §8 active-running 세그먼트 tracking baseline (reclaimStuckRunningExecution 이
      // 부팅 backstop 에서 하는 것과 동일 — stalled 재배달 경로에서 보정).
      this.recordRunningSegmentStart(executionId);
      await this.redriveStuckExecution(executionId);
      return;
    }
    if (execution.status !== ExecutionStatus.PENDING) {
      // 큐 대기 중 cancel 됐거나(=> cancelled) park(waiting_for_input) 등 다른 경로로
      // 이미 진행됨. 재실행 금지.
      this.logger.debug(
        `[execution-run] Execution ${executionId} 상태가 ${execution.status} (pending/running 아님) — ack-discard.`,
      );
      return;
    }

    // routing context 재등록 (execute() step 3 에서 이동). 트리거 발화 경로만.
    if (execution.triggerId) {
      const chatChannel = extractChatChannelFromInput(input);
      this.eventEmitter.registerExecutionRouting(executionId, {
        triggerId: execution.triggerId,
        workflowId: execution.workflowId,
        ...(chatChannel ? { chatChannel } : {}),
      });
    }

    // PR2b — §8 admission gate: 동시성 cap(workspace/workflow) 검증 + pending→running
    // 원자 전이. cap 초과 → delayed 재큐(routing 은 재-pick up 시 재등록하므로 release),
    // 큐 대기 5분 초과 → cancelled. admitted(전이 성공) 만 runExecution 으로 진행한다.
    // admission 이 **throw** 하면(가드가 드라이버 반환 shape 이상을 잡은 경우 등) 위에서
    // 등록한 routing context 가 남는다 — `deferred` arm 은 이미 명시 release 하는데 이 경로만
    // 비어 있었다 (ai-review `17_15_21` WARNING 2). 그래서 release 후 재전파한다.
    //
    // **재시도는 없다.** `execution-run` 큐는 `attempts: 1` 이라(비멱등 노드 이중 실행 방지,
    // `execution-run.queue.ts` `EXECUTION_RUN_QUEUE_DEFAULT_OPTS`) 명시적 throw 는 재배달되지
    // 않고 job 이 곧바로 failed 로 간다. 재배달은 **stalled**(워커 크래시) 전용의 별개
    // 카운터다. 트랜잭션 롤백으로 execution 은 `pending` 에 남고, 회수는 앱 재기동의
    // orphan-pending backstop 몫이다.
    // (`17_15_21` 대응 때 여기 "BullMQ 재배달로 자가 치유" 라 적었는데 `attempts: 1` 을
    //  안 보고 쓴 오서술이었다 — consistency `18_50_06` WARNING 1 로 정정.)
    //
    // 그럼에도 **삼키지 않고 재전파**하는 이유: 삼키면 job 이 성공으로 보여 `removeOnComplete`
    // 로 사라지고, execution 이 pending 에 좌초한 사실이 아무 데도 안 남는다. 던지면
    // `removeOnFail: false` 로 보존돼 DLQ 모니터(§9.3)가 관측한다. 아래 자매 catch
    // (`runExecution`)가 반대로 swallow 하는 것은 **거기선 노드가 이미 실행됐을 수 있어**
    // 재전파가 이중 실행을 부르기 때문이다 — admission 단계는 노드 미실행이라 그 위험이 없다.
    let admission: 'admitted' | 'cancelled' | 'deferred';
    try {
      admission = await this.admitExecutionOrDefer(execution, input);
    } catch (err: unknown) {
      this.eventEmitter.releaseExecutionRouting(executionId);
      throw err;
    }
    if (admission !== 'admitted') {
      if (admission === 'deferred') {
        this.eventEmitter.releaseExecutionRouting(executionId);
      }
      return;
    }

    // §4.x "active 세그먼트 + durable park" (exec-park D6 full B3) — `runExecution`
    // 은 park 시 즉시 반환(코루틴 해제)하므로 worker 는 첫 active 세그먼트(시작 → 첫
    // BLOCK/완료)만 await 하면 BullMQ job 이 park 내내 점유되지 않는다. 옛 detached
    // 코루틴 + firstSegmentBarriers(arm/await/settle) 모델은 제거됐다 — park 가
    // 세그먼트를 종료하므로 단순 `await` 로 동일 효과. setup 단계 throw 는 runExecution
    // 자체 catch 가 못 잡으므로 여기서 best-effort 마감한다.
    try {
      await this.runExecution(execution, input, { alreadyRunning: true });
    } catch (err: unknown) {
      this.logger.error(
        `Background execution failed for ${executionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      this.eventEmitter.releaseExecutionRouting(executionId);
      // W7 (ai-review) / M-4 — best-effort 마감 + 2차 실패 흡수. 2차 실패가 BullMQ
      // worker 로 전파되면 동일 continuation 이중 재시도(double-exec)를 유발하므로
      // 헬퍼가 로그로만 관측한다.
      await this.failFirstSegmentSetupBestEffort(executionId, err);
    }
  }

  /**
   * Execute a sub-workflow inline within the parent execution.
   * Shares the same executionId, nodeOutputCache, and nodeMap so that
   * $node references work seamlessly and node executions appear in the
   * same history timeline.
   */
  async executeInline(
    workflowId: string,
    input: unknown,
    options: InlineExecutionOptions,
  ): Promise<unknown> {
    const { executionId, context, recursionDepth, parentNodeExecutionId } =
      options;
    // 호출마다 따로 둔다. 같은 서브 워크플로우를 다시 부르면 노드 ID 가 같아서, 함께 쓰면 앞선 호출에서 끝난 노드의
    // 출력을 이번 호출의 노드가 입력으로 받는다.
    const executedNodes = new Set<string>();

    // Strip _selectedPort from input — this is parent execution metadata
    // that must not leak into the sub-workflow (it would cause all downstream
    // nodes to be port-routing-skipped).
    let cleanInput = input;
    if (
      input &&
      typeof input === 'object' &&
      '_selectedPort' in (input as Record<string, unknown>)
    ) {
      const { _selectedPort, ...rest } = input as Record<string, unknown>;
      void _selectedPort;
      cleanInput = rest;
    }
    // 워크플로우 노드의 동기 호출이면 별도 자식 실행과 같이 최상위 identity 를 뺀다(`subWorkflowChildInput`).
    // 안쪽 노드의 $trigger · SOP 고객 식별은 깊이로 가른다(`triggerDataOf`).
    if (options.invokerNodeId !== undefined) {
      cleanInput = subWorkflowChildInput(cleanInput);
    }

    this.logger.log(
      `[executeInline] Starting inline execution of workflow ${workflowId} within execution ${executionId}`,
    );

    // Workspace 격리: target workflow 가 호출자와 다른 workspace 면 차단 (W-6).
    // context.variables.__workspaceId 는 runExecution 이 부모 workflow.workspaceId
    // 로 주입한다 (`runExecution` 의 initialVariables 참고).
    const callerWorkspaceId =
      (context.variables?.__workspaceId as string | undefined) || undefined;
    const targetWorkflow = await this.workflowRepository.findOneBy({
      id: workflowId,
    });
    if (!targetWorkflow) {
      throw new WorkflowNotFoundError(workflowId);
    }
    this.assertSameWorkspace(targetWorkflow.workspaceId, callerWorkspaceId);

    // Load target workflow's nodes and edges
    const subNodes = await this.nodeRepository.findBy({ workflowId });
    const subEdges = await this.edgeRepository.findBy({ workflowId });

    this.warnMissingEntryNodes(workflowId, subNodes, options);

    if (subNodes.length === 0) {
      return cleanInput;
    }

    // Build graph for the sub-workflow. 컨테이너 본문 안 Background 의 본문은 그
    // 컨테이너 단계의 노드로 만든다(CLE-T-MR6ZH3).
    const { graphNodes, graphEdges } = buildGraph(
      subNodes,
      subEdges,
      options.containerScopeId ?? null,
    );
    const { forwardEdges, backEdges } = identifyBackEdges(
      graphNodes,
      graphEdges,
    );
    const sortedNodeIds = topologicalSort(graphNodes, forwardEdges);

    if (sortedNodeIds.length === 0) {
      return cleanInput;
    }

    // Pre-compute sorted-index map for back-edge jumps + edge lookups (CRIT #2).
    const sortedIndexMap = new Map<string, number>();
    for (let i = 0; i < sortedNodeIds.length; i++) {
      sortedIndexMap.set(sortedNodeIds[i], i);
    }
    const { backEdgeMap, outgoingEdgeMap, incomingEdgeMap } =
      this.graphTraversal.buildEdgeIndexes(
        graphEdges,
        backEdges,
        sortedIndexMap,
      );

    // Use target-only nodeMap for expression resolution.
    // $node references in the target workflow should resolve against the
    // target workflow's own nodes only, not the parent (source) workflow.
    const subNodeMap = new Map(subNodes.map((n) => [n.id, n]));

    // Debug: log node labels and execution order. INFO #8 — 매 노드 실행마다
    // O(N) `.map().join()` 비용을 프로덕션에서 회피. `logger.debug` 는 Nest
    // 의 debug level (process.env.LOG_LEVEL='debug') 일 때만 직렬화된다.
    this.logger.debug(
      `[executeInline] Target workflow nodes: ${subNodes.map((n) => `${n.label}(${n.type})`).join(', ')}`,
    );
    this.logger.debug(
      `[executeInline] Sorted execution order (${sortedNodeIds.length} nodes): ${sortedNodeIds.map((id) => subNodeMap.get(id)?.label ?? id).join(' → ')}`,
    );

    // Update context recursionDepth for nested sub-workflow calls
    const prevDepth = context.recursionDepth;
    context.recursionDepth = recursionDepth;

    // Stamp parentNodeExecutionId so every NodeExecution created during this
    // inline run records the invoking Sub-Workflow row id. Restored in
    // the finally block so sibling nodes of the parent don't inherit it.
    const prevParentNodeExecutionId = context.parentNodeExecutionId;
    if (parentNodeExecutionId) {
      context.parentNodeExecutionId = parentNodeExecutionId;
    }

    const maxNodeIterations = this.resolveMaxNodeIterations();
    const nodeExecutionCount = new Map<string, number>();
    // Seed reachability (CRIT #2 — runExecution 과 동일한 helper). Background
    // processor 는 explicit entry ids (targets of `background`-port edges) 를
    // 전달하고, 그 외에는 trigger-first / no-incoming-edge fallback 사용.
    const reachable = this.graphTraversal.seedInitialReachability(
      sortedNodeIds,
      subNodeMap,
      forwardEdges,
      options.entryNodeIds,
    );

    // Retrieve execution meta for expression context
    const execution = await this.executionRepository.findOneBy({
      id: executionId,
    });
    const executionMeta = {
      startedAt: execution?.startedAt?.toISOString(),
      mode: 'manual',
    };

    let lastOutput: unknown = cleanInput;
    let pointer = 0;

    // CLE-T-0DGHGF — 동기 서브 워크플로우는 Parallel 깊이를 새로 센다. 워크플로우 호출
    // 노드의 핸들러 컨텍스트는 호출한 쪽 컨텍스트를 펼친 사본이라, 병렬 분기 안에서 부르면
    // 바깥 병렬 분기의 `parentParallelConcurrency` 가 따라온다. 그대로 두면 서브 워크플로우의
    // 맨 바깥 Parallel 이 깊이 2 로 판정된다. 실행하는 동안 떼었다가 `finally` 에서
    // 되돌린다(`recursionDepth` 와 같은 방식). 저장 단계 규칙도 다른 워크플로우는 보지
    // 않는다.
    const callerBranchContext = context as Partial<ParallelBranchContext>;
    const hadParentParallelConcurrency =
      'parentParallelConcurrency' in callerBranchContext;
    const prevParentParallelConcurrency =
      callerBranchContext.parentParallelConcurrency;
    delete callerBranchContext.parentParallelConcurrency;

    // REQ-SUBWF-012 — Workflow 노드의 sync 호출 시간 한도. 넘기면 진행 중인 안쪽 노드를 노드 취소 신호로
    // 끊고(`cancelled`) 이 호출을 `SubWorkflowTimeoutError` 로 끝낸다. 핸들러가 그 에러를
    // `SUB_WORKFLOW_TIMEOUT` 으로 에러 포트에 보낸다. park(`ParkReleaseSignal`)로 코루틴을 놓으면
    // `finally` 가 타이머를 푼다. 그때까지 쓴 시간은 아래 frame 과 함께 저장되고, 재개한 구간은 `driveCalledFrames` 가
    // 이어 센다(재개 경로는 이 함수를 거치지 않는다).
    const subWorkflowTimeout = armSubWorkflowTimeout(
      context,
      options.timeoutMs,
    );

    // exec-park D6 — 중첩 durable park 호출 체인 추적. 이 inline 진입을
    // `context._callStack` 에 frame 으로 push 한다 (outermost→innermost). sub-workflow
    // 안의 blocking 노드가 release park 하면 `stageDurableResumeSnapshot` 가 이 스택을
    // `Execution.resume_call_stack`(V087) 에 영속하고, §7.5 rehydration 이 frame-by-frame
    // 재진입한다. invokerNodeId 미전달(background body 등 비-Workflow-노드 진입)이면
    // push 하지 않는다 — 그 경로는 외부 재개 대상이 아니다(fire-and-forget). finally 에서 pop.
    const { invokerNodeId } = options;
    const pushedCallStackFrame = invokerNodeId !== undefined;
    if (pushedCallStackFrame) {
      if (!context._callStack) context._callStack = [];
      context._callStack.push(
        runningCallFrame(
          { workflowId, invokerNodeId, recursionDepth },
          subWorkflowTimeout,
        ),
      );
    }

    try {
      while (pointer < sortedNodeIds.length) {
        // §2.3 — 인라인 Sub-Workflow 도 부모의 executionId 를 그대로 쓰므로(위 로그
        // "within execution"), 부모가 외부 cancel 되면 여기서도 dispatch 를 멈춘다.
        // 워크플로우 시간 한도는 부모의 선형 루프가 본다. 서브 워크플로우 호출의 한도는 여기서 본다.
        await this.assertNodeBoundary(executionId, context.abortSignal);
        subWorkflowTimeout.throwIfExpired();
        const nodeId = sortedNodeIds[pointer];
        const node = subNodeMap.get(nodeId);
        if (!node) {
          pointer++;
          continue;
        }

        // Skip unreachable nodes (not on any activated branch)
        if (!reachable.has(nodeId)) {
          pointer++;
          continue;
        }

        // Max iteration guard
        const count = (nodeExecutionCount.get(nodeId) ?? 0) + 1;
        nodeExecutionCount.set(nodeId, count);
        if (maxNodeIterations > 0 && count > maxNodeIterations) {
          throw new Error(
            `Node "${node.label ?? node.type}" exceeded maximum iteration count (${maxNodeIterations}).`,
          );
        }

        // Skip disabled nodes (don't propagate reachability to downstream).
        // CRIT #2 — runExecution 과 동일한 helper 로 통일.
        if (node.isDisabled) {
          await this.handleDisabledNode(
            executionId,
            nodeId,
            node,
            context,
            executedNodes,
          );
          pointer++;
          continue;
        }

        // Skip trigger nodes in sub-workflows (they are entry points only).
        //
        // WARN #17 (Architecture) — sub-workflow 의 trigger 는 `manual_trigger` 만
        // 허용한다. webhook/schedule trigger 는 외부 이벤트 (HTTP / cron) 와
        // 결합된 출처 분류 의미를 가지므로 부모 Execution 의 출처를 silently
        // 덮어쓰면 안 된다. spec/4-nodes/2-flow/1-workflow.md (Workflow node)
        // 의 box 참조. 다른 trigger 타입을 만나면 fail-fast.
        if (node.category === NodeCategory.TRIGGER) {
          if (node.type !== NODE_TYPES.MANUAL_TRIGGER) {
            throw new Error(
              `INVALID_SUB_WORKFLOW_TRIGGER: Sub-workflow can only contain "manual_trigger" entry points. ` +
                `Found "${node.type}" (label="${node.label ?? node.type}"). ` +
                `webhook_trigger / schedule_trigger 등은 외부 이벤트와 결합된 ` +
                `출처 분류를 가지므로 sub-workflow 진입점으로 사용할 수 없다.`,
            );
          }
          executedNodes.add(nodeId);
          // Pass clean input through trigger node's output slot. 다음 노드 `$input` 은
          // 구조화 캐시의 output 을 읽으므로 두 캐시에 같은 입력을 쓴다(CLE-T-CE5YR3).
          this.contextService.setNodeOutputs(
            this.contextKeyOf(context),
            nodeId,
            { config: {}, output: cleanInput },
            cleanInput,
          );
          this.graphTraversal.propagateReachability(
            nodeId,
            outgoingEdgeMap,
            context.nodeOutputCache,
            reachable,
          );
          pointer++;
          continue;
        }

        // Gather input from predecessor nodes within the sub-workflow graph
        const nodeInput = this.gatherNodeInput(
          nodeId,
          graphEdges,
          executedNodes,
          context,
          cleanInput,
          incomingEdgeMap,
        );

        // Execute the node using the parent execution's context but
        // target-only nodeMap for $node expression resolution.
        this.logger.log(
          `[executeInline] Executing node "${node.label}" (type=${node.type}, id=${node.id})`,
        );
        // PR-G — metadata flag dispatch (CRIT #3 시나리오 D). 노드 종류별 실행 경로는
        // `dispatchByNodeKind` 하나가 고른다. CLE-T-0DGHGF — 메인 루프와 같이 Parallel 을
        // 엔진의 Parallel 실행 경로로 넘긴다.
        const ranParallel = await this.executeAndDispatchNode({
          node,
          allNodes: subNodes,
          allEdges: subEdges,
          context,
          executionId,
          executedNodes,
          executionMeta,
          nodeInput,
          nodeMap: subNodeMap,
          outgoingEdgeMap,
          // 컨테이너 본문 · 병렬 분기에서 부른 호출이면 이 안의 노드도 입력을 기다릴 수 없다(CLE-EXEC-CONTAINER).
          inputWaitForbiddenBy: context._inputWaitForbiddenBy,
          endsBodyOnInputWait: this.isBackgroundBody(context),
          parallel:
            this.resolveParallelEngineFlag() === 'v1'
              ? { forwardEdges, backEdges, outgoingEdgeMap, reachable }
              : undefined,
        });
        if (ranParallel) {
          lastOutput = resolveNodeResultValue(context, node.id);
          pointer++;
          continue;
        }

        // Debug: log $node keys available after this node executed
        const availableLabels = [...subNodeMap.entries()]
          .filter(([nid]) => context.nodeOutputCache[nid] !== undefined)
          .map(([, n]) => n.label);
        this.logger.log(
          `[executeInline] After "${node.label}": $node labels available = [${availableLabels.join(', ')}]`,
        );

        // Blocking nodes: pause execution until user interaction
        // (same logic as runExecution — Form, Button, AI Conversation)
        // Background 본문은 여기 오지 않는다. `executeNode` 가 대기 출력을 남기기 전에 본문을 끝낸다.
        const nodeOutput = context.nodeOutputCache[node.id] as
          Record<string, unknown> | undefined;
        const statusForLog =
          typeof nodeOutput?.status === 'string' ? nodeOutput.status : 'none';
        this.logger.log(
          `[executeInline] Node "${node.label}" output status=${statusForLog}, execution=${execution ? 'found' : 'NULL'}`,
        );
        // WARN #19 (Requirement) — execution 이 null 인데 노드가 blocking
        // 상태로 진입하면 user interaction guard 가 통과되지 않아 silent skip.
        // 명시적 에러로 fail-fast 하여 시스템 환경 문제를 빠르게 진단 가능하게.
        if (!execution && nodeOutput?.status === 'waiting_for_input') {
          throw new Error(
            `[executeInline] Cannot enter blocking state for node "${node.label ?? node.type}": Execution record not found (executionId=${executionId}). Sub-workflow blocking nodes require an active Execution row.`,
          );
        }
        if (execution) {
          if (nodeOutput?.status === 'waiting_for_input') {
            this.logger.log(
              `[executeInline] BLOCKING: "${node.label}" is waiting_for_input (type=${node.type})`,
            );
            // exec-park D6 (full B3) — 중첩 blocking 도 top-level 과 동일하게
            // **release park**: durable 영속(thread/variables + `resume_call_stack`)
            // 후 PARK_RELEASED 를 받으면 `ParkReleaseSignal` 을 throw 해 deep call
            // stack 을 unwind(코루틴 해제 → bounded 메모리). 재개는 §7.5 rehydration
            // (`driveCallStackResume`)이 frame-by-frame 으로 재진입한다. 옛 'await'
            // (in-memory pendingContinuations 루프)은 제거됐다.
            // M-4 — park 진입 분기를 parkEntryRegistry 로 일원화. 중첩
            // sub-workflow 는 narrowed `execution` 을 savedExecution 으로 넣는다.
            // PARK_RELEASED 시 `ParkReleaseSignal` 을 throw 해 deep call stack 을
            // unwind(코루틴 해제). 재개는 §7.5 rehydration(driveCallStackResume).
            const parkSignal = await this.dispatchParkEntry({
              savedExecution: execution,
              executionId,
              node,
              context,
              graphEdges,
            });
            if (parkSignal === PARK_RELEASED) {
              throw new ParkReleaseSignal();
            }
          }
        }

        lastOutput = resolveNodeResultValue(context, node.id);

        pointer = this.graphTraversal.advanceFrom(
          { sortedNodeIds, outgoingEdgeMap, backEdgeMap },
          pointer,
          context.nodeOutputCache,
          reachable,
        );
      }
      // 마지막 노드가 신호를 보지 않고 한도를 넘겨 끝났어도 한도를 넘긴 호출이다.
      subWorkflowTimeout.throwIfExpired();
    } catch (err) {
      throw subWorkflowTimeout.asTimeoutError(err);
    } finally {
      subWorkflowTimeout.disarm();
      // Restore parent's recursion depth
      context.recursionDepth = prevDepth;
      context.parentNodeExecutionId = prevParentNodeExecutionId;
      if (hadParentParallelConcurrency) {
        callerBranchContext.parentParallelConcurrency =
          prevParentParallelConcurrency;
      }
      // exec-park D6 — 이 inline frame 을 call-stack 에서 pop. ParkReleaseSignal
      // unwind 경로에서도 실행되지만, park 시점에 이미 `stageDurableResumeSnapshot`
      // 가 DB 에 frame 을 영속했으므로 in-memory pop 은 무해(context 는 곧 해제).
      if (pushedCallStackFrame) {
        context._callStack?.pop();
      }
    }

    return lastOutput;
  }

  /**
   * Background 본문의 진입 노드가 본문 그래프에 없으면 경고를 남긴다. 그런 진입 노드에서는 본문이 한 노드도 돌지
   * 않고 에러 없이 끝나 겉으로 드러나지 않는다. 큐에 넣은 뒤 노드나 컨테이너를 지운 경우가 여기 해당한다.
   */
  private warnMissingEntryNodes(
    workflowId: string,
    nodes: Node[],
    options: InlineExecutionOptions,
  ): void {
    if (!options.entryNodeIds) return;
    const { graphNodes } = buildGraph(
      nodes,
      [],
      options.containerScopeId ?? null,
    );
    const known = new Set(graphNodes.map((n) => n.id));
    const missing = options.entryNodeIds.filter((id) => !known.has(id));
    if (missing.length === 0) return;
    this.logger.warn(
      `[background] ${missing.length} of ${options.entryNodeIds.length} body entry node(s) not found in workflow ${workflowId}: ${missing.join(', ')} (execution=${options.executionId}). Nothing runs from them.`,
    );
  }

  /**
   * 워크플로우를 별도 자식 실행으로 돌리고 끝날 때까지 기다린다. SOP 도구의 워크플로우 바인딩이 부른다.
   * 정본은 [결과를 기다리는 자식 실행](CLE-EXEC-AWAIT)이고 보조 로직은 `awaited-child.ts` 에 있다.
   *
   * **계약**: 예외를 던졌으면 자식 실행이 만들어지지 않았다(깊이 한도 · 없는 워크플로우 · 다른 워크스페이스 · 행 저장
   * 실패). 자식을 만든 뒤에는 던지지 않고 자식의 끝 상태로 알린다. 부른 쪽은 이 구분으로 「부르지 않았다」와 「불렀지만
   * 결과를 모른다」를 가른다.
   *
   * 부른 쪽의 신호가 끊기거나 부른 실행이 끝나면 자식 행을 먼저 닫고 자식을 끊는다. 자식의 마지막 노드가 멈출 때까지
   * 기다리지 않는다. 결과는 늘 DB 행에서 읽는다. 끊는 사이에 자식이 먼저 끝났으면 그 결과가 돌아간다.
   */
  async executeSync(
    workflowId: string,
    input: unknown,
    options: AwaitedChildOptions,
  ): Promise<AwaitedChildResult> {
    const { subInput, childColumns } = await this.prepareChildExecution(
      workflowId,
      input,
      options,
    );
    const savedExecution = await this.executionRepository.save(
      this.executionRepository.create({
        ...childColumns,
        callerNodeExecutionId: options.callerNodeExecutionId,
      }),
    );
    const executionId = savedExecution.id;

    const child = new AwaitedChildRun();
    const finished = this.runExecution(savedExecution, subInput, {
      awaitedChild: child,
    }).catch((err: unknown) => {
      this.logger.error(
        `Awaited sub-workflow execution failed for ${executionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      // 마감이 되지 않은 채 던져졌으면 행이 `running` 으로 남는다. `executeAsync` 와 같은 헬퍼로 닫는다.
      return this.failFirstSegmentSetupBestEffort(executionId, err);
    });
    const caller = watchCaller({
      signal: options.signal,
      readCaller: () =>
        this.executionRepository.findOne({
          where: { id: options.parentExecutionId },
          select: { id: true, status: true, error: true, finishedAt: true },
        }),
      onReadError: (err) =>
        this.logger.warn(
          `executeSync(${executionId}): 부른 실행의 상태를 읽지 못해 다음 차례에 다시 읽는다: ${
            err instanceof Error ? err.message : String(err)
          }`,
        ),
    });
    let stop: CallerStop | undefined;
    try {
      stop = await Promise.race([
        finished.then(() => undefined),
        caller.stopped,
      ]);
      if (stop) {
        await child.stop(stop, (cancel) =>
          this.closeAwaitedChildRow(executionId, cancel.error),
        );
        // 안전 종료는 노드를 돌리던 실행을 먼저 `failed` 로 표시한다. 노드와 노드 사이였던 자식은 표시가 없으므로 다음
        // 노드 경계에서 스스로 마감할 때까지 기다린다.
        if (
          stop.kind === 'shutdown' &&
          !(await this.readEndedRow(executionId))
        ) {
          await finished;
        }
      }
    } finally {
      caller.dispose();
    }
    const row = await this.readEndedRow(executionId);
    if (!row) {
      return {
        executionId,
        status: ExecutionStatus.FAILED,
        output: null,
        callerStopped: stop !== undefined,
        // 행을 닫지 못한 채 자식이 아직 마감 전일 수 있다. 끊은 까닭의 코드를 알려 부른 쪽이 시한을 알아보게 한다.
        ...(stop?.kind === 'cancel' && stop.error
          ? { errorCode: stop.error.code }
          : {}),
      };
    }
    const errorCode = row.error?.code;
    return {
      executionId,
      status: row.status,
      output: row.outputData ?? null,
      callerStopped:
        stop?.kind === 'shutdown'
          ? row.status !== ExecutionStatus.COMPLETED
          : await child.closedByCaller(),
      ...(typeof errorCode === 'string' ? { errorCode } : {}),
    };
  }

  /**
   * 부른 쪽이 그만 기다린 자식의 행을 `cancelled` 로 닫고 취소 이벤트를 보낸다. 아직 끝나지 않은 행만 닫는다.
   *
   * @returns 이 호출이 행을 닫았으면 `true`. 자식이 먼저 끝났거나 닫지 못했으면 `false` 다. 던지지 않는다.
   */
  private async closeAwaitedChildRow(
    executionId: string,
    error: { code: string; message: string } | null,
  ): Promise<boolean> {
    try {
      const row = await this.executionRepository.findOneBy({ id: executionId });
      if (!row || ExecutionEngineService.TERMINAL_STATUSES.has(row.status)) {
        return false;
      }
      row.error = error;
      row.finishedAt = new Date();
      applyResolvedDuration(row);
      const closed = await this.updateExecutionStatus(
        row,
        ExecutionStatus.CANCELLED,
      );
      if (!closed) return false;
      await this.emitCancellationEvent(executionId, {
        ...cancellationReasonFromError(error),
        durationMs: resolveTerminalDurationMs(row),
        logContext: 'executeSync',
      });
      return true;
    } catch (err) {
      // 던지면 자식의 신호가 끊기지 않는다. 행은 자식의 마감이나 버려진 자식 정리(서버가 뜰 때와 그 5분 뒤)가 닫는다.
      this.logger.warn(
        `executeSync(${executionId}): 자식 행을 cancelled 로 닫지 못했다: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return false;
    }
  }

  /**
   * 끝난 자식의 행을 읽는다. 읽지 못했거나 아직 끝나지 않았으면 `null` 이다. 부른 쪽은 자식이 만들어진 것을 알아야
   * 하므로 던지지 않는다.
   */
  private async readEndedRow(executionId: string): Promise<Execution | null> {
    try {
      const row = await this.executionRepository.findOneBy({ id: executionId });
      return row && ExecutionEngineService.TERMINAL_STATUSES.has(row.status)
        ? row
        : null;
    } catch (err) {
      this.logger.warn(
        `executeSync(${executionId}): 자식의 결과를 읽지 못했다: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }

  /**
   * 자식 실행을 만드는 두 진입점({@link executeSync} · {@link executeAsync})의 앞부분이다. 깊이 한도와 대상 워크플로우를
   * 확인하고 자식 행에 넣을 값을 만든다. 걸리면 행을 만들기 전에 던진다.
   */
  private async prepareChildExecution(
    workflowId: string,
    input: unknown,
    options:
      | Pick<
          SubWorkflowOptions,
          'parentExecutionId' | 'parentWorkspaceId' | 'recursionDepth'
        >
      | undefined,
  ): Promise<{ subInput: unknown; childColumns: DeepPartial<Execution> }> {
    // WARN #9 (Security) — workflow A 가 자기 자신을 서브 워크플로우로 부르는 무한 재귀가
    // 메모리 · DB 를 소진하지 않게 공용 한도({@link SUB_WORKFLOW_MAX_RECURSION_DEPTH})로 막는다.
    const depth = options?.recursionDepth ?? 0;
    if (depth > SUB_WORKFLOW_MAX_RECURSION_DEPTH) {
      throw new SubWorkflowRecursionLimitError(
        depth,
        SUB_WORKFLOW_MAX_RECURSION_DEPTH,
      );
    }

    const workflow = await this.workflowRepository.findOneBy({
      id: workflowId,
    });
    if (!workflow) {
      throw new WorkflowNotFoundError(workflowId);
    }
    this.assertSameWorkspace(workflow.workspaceId, options?.parentWorkspaceId);

    // 서브 워크플로우 실행에는 최상위 identity 가 없다(REQ-WCIDENT-025, CLE-WEBCHAT-IDENTITY 「미결 사항」).
    // 입력 매핑이나 앞 노드 출력에 같은 이름의 값이 있어도 자식 실행 입력과 $trigger 로 옮기지 않는다.
    const subInput = subWorkflowChildInput(input);
    return {
      subInput,
      childColumns: {
        workflowId,
        status: ExecutionStatus.PENDING,
        inputData: (subInput as Record<string, unknown>) ?? {},
        parentExecutionId: options?.parentExecutionId ?? undefined,
        recursionDepth: depth,
      },
    };
  }

  /**
   * Execute a sub-workflow asynchronously (fire-and-forget).
   * Returns the execution ID immediately.
   */
  async executeAsync(
    workflowId: string,
    input?: unknown,
    options?: SubWorkflowOptions,
  ): Promise<string> {
    const { subInput, childColumns } = await this.prepareChildExecution(
      workflowId,
      input,
      options,
    );
    const execution = this.executionRepository.create({
      ...childColumns,
      // CLE-T-Y2F1NG — 부모가 dry-run 이면 자식 실행 행에도 남긴다. runExecution 과
      // rehydrateContext 가 이 컬럼으로 `__dryRun` 을 만들어 자식 안 부수효과 노드가
      // 모의 출력으로 돈다.
      dryRun: options?.dryRun === true,
    });
    const savedExecution = await this.executionRepository.save(execution);
    const executionId = savedExecution.id;

    this.runExecution(savedExecution, subInput).catch(async (err: unknown) => {
      this.logger.error(
        `Background sub-workflow execution failed for ${executionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      // M-4 (06 concurrency, Option B) — setup 단계 throw(또는 runExecution 자체
      // catch 의 2차 실패)로 execution 이 terminal 마킹되지 못하면 RUNNING/PENDING
      // 잔류 → §7.1 stale fail(30분) 까지 방치된다. 큐 경로(:runExecutionFromQueue
      // catch)와 동일 헬퍼로 best-effort 마감한다. (sub-workflow 는 execution
      // routing 미등록이라 releaseExecutionRouting 은 불필요.)
      await this.failFirstSegmentSetupBestEffort(executionId, err);
    });

    return executionId;
  }

  /**
   * in-memory ExecutionContext Map 라우팅 키 해소 (spec/conventions/execution-context.md
   * 원칙 4). 비-background context 는 `_contextKey === executionId` 이므로 동작 불변,
   * background 본문만 `bg:<executionId>:<backgroundRunId>` 별도 키를 반환한다. 이 키로
   * contextService 에 접근해야 부모의 `deleteContext(executionId)` race 로 본문 context 가
   * 삭제되는 일을 막는다. `context` 미보유 경로(AI 멀티턴 클러스터)는 `contextKey`
   * 파라미터를 직접 받아 동일 키를 전달한다.
   */
  // C-1 step2 — EngineDriver member (AiTurnOrchestrator 가 driver 경유 호출).
  public contextKeyOf(context: ExecutionContext): string {
    return context._contextKey ?? context.executionId;
  }

  /**
   * Background 본문을 도는 맥락인가. 본문만 실행 ID 와 다른 키를 쓴다({@link contextKeyOf}). 본문이 동기로 부른 서브
   * 워크플로우의 맥락은 부른 쪽의 사본이라 키가 따라오므로 거기서도 참이다.
   */
  private isBackgroundBody(context: ExecutionContext): boolean {
    return this.contextKeyOf(context) !== context.executionId;
  }

  /**
   * Runs the actual execution logic. Called in background after execute()
   * returns the execution ID to the caller.
   */
  private async runExecution(
    savedExecution: Execution,
    input: unknown,
    options: {
      /**
       * PR2b — 큐 경로의 admission gate 가 이미 pending→running 전이 + STARTED emit 을 했으면 true. 그 외
       * 진입점(executeSync · executeAsync)은 비워 두고 여기서 정상 전이한다.
       */
      alreadyRunning?: boolean;
      /**
       * 부른 쪽이 결과를 기다리는 자식 실행이면 그 중단 신호(CLE-EXEC-AWAIT). 입력 대기를 허용하지 않고, 최종 출력은
       * 그래프의 마지막 노드가 아니라 마지막으로 실행한 노드에서 꺼낸다.
       */
      awaitedChild?: AwaitedChildRun;
    } = {},
  ): Promise<void> {
    const { alreadyRunning = false, awaitedChild } = options;
    const executionId = savedExecution.id;
    const workflowId = savedExecution.workflowId;
    let disarmSegmentAbort: (() => void) | undefined;

    try {
      // 3. Transition to RUNNING — PR2b: 큐 경로의 admission gate 가 이미 pending→
      //    running 원자 전이 + EXECUTION_STARTED emit 을 했으면(alreadyRunning) 중복
      //    전이를 건너뛴다(RUNNING→RUNNING assertTransition throw 회피). admission
      //    미경유 경로는 alreadyRunning=false 라 정상 전이·emit 한다.
      if (!alreadyRunning) {
        const started = await this.updateExecutionStatus(
          savedExecution,
          ExecutionStatus.RUNNING,
        );
        if (!started && awaitedChild) {
          // 시작하기 전에 부른 쪽이 그만 기다렸다. 시작 이벤트를 내지 않고 끝낸다.
          // noinspection ExceptionCaughtLocallyJS — 아래 catch 의 취소 마감을 쓴다.
          throw new ExecutionCancelledError(
            'Execution cancelled before it started',
          );
        }
        await this.eventEmitter.emitExecution(
          executionId,
          ExecutionEventType.EXECUTION_STARTED,
          { status: ExecutionStatus.RUNNING },
        );
      }

      // 4-7. Load nodes/edges + build graph + identifyBackEdges +
      // topologicalSort + buildEdgeIndexes + nodeMap + maxNodeIterations —
      // `loadAndBuildGraph` 가 3 호출자 공통 (PR #365 ai-review WARNING #11
      // 해소).
      const {
        nodes,
        edges,
        graphEdges,
        forwardEdges,
        backEdges,
        sortedNodeIds,
        backEdgeMap,
        outgoingEdgeMap,
        incomingEdgeMap,
        nodeMap,
        maxNodeIterations,
      } = await this.loadAndBuildGraph(workflowId);

      // 8. Create execution context (inject workspaceId + workspace timezone
      // for AI handlers — spec/4-nodes/3-ai/0-common.md §11.3 SoT precedence:
      // Workspace.settings.timezone → PRODUCT_DEFAULT_TIMEZONE('Asia/Seoul'). 엔진이 한 번만
      // 조회해 핸들러에 전달한다 (3 AI 핸들러가 각자 조회하면 N+1 발생).
      const workflow = await this.workflowRepository.findOne({
        where: { id: workflowId },
        relations: { workspace: true },
      });
      const workspaceTimezone = workflow?.workspace?.settings?.['timezone'];
      const workspaceName = workflow?.workspace?.name;
      const context = this.contextService.createContext(
        executionId,
        workflowId,
        {
          initialVariables: {
            __workspaceId: workflow?.workspaceId ?? '',
            __workspaceName:
              typeof workspaceName === 'string' ? workspaceName : '',
            __workspaceTimezone:
              typeof workspaceTimezone === 'string' ? workspaceTimezone : '',
            // dry-run 플래그 주입. 핸들러는 `context.variables.__dryRun === true` 로
            // 부수효과 판정을 한다(CLE-EXEC-RERUN 「부수효과 판정」).
            __dryRun: savedExecution.dryRun ?? false,
          },
          recursionDepth: savedExecution.recursionDepth,
          // webhook 트리거 실행의 HTTP transport(body/headers/query/method)를
          // `$trigger` 표현식 소스로 주입 (spec/5-system/5-expression-language §4.5).
          // manual/schedule 은 undefined → `$trigger = {}`. rehydrateContext(§7.5
          // cold resume)도 동일 소스(Execution.inputData)에서 재추출한다.
          triggerData: extractTriggerData(savedExecution.inputData),
        },
      );

      // 9-10. nodeMap + maxNodeIterations 는 loadAndBuildGraph 결과를 그대로
      // 사용 (위에서 destructure). Cyclic workflow 가드 경고는 보존.
      if (maxNodeIterations === 0 && backEdges.length > 0) {
        this.logger.warn(
          `MAX_NODE_ITERATIONS=0 (unlimited) with ${backEdges.length} back-edge(s). ` +
            `Cyclic workflows may run indefinitely if no exit condition is met.`,
        );
      }
      const nodeExecutionCount = new Map<string, number>();
      // NOTE: executedNodes is intentionally NOT cleared on back-edge jumps.
      // Re-executed nodes overwrite their output in nodeOutputCache, and
      // gatherNodeInput uses executedNodes to confirm predecessor completion.
      // Keeping them in the set ensures downstream nodes see predecessor output.
      const executedNodes = new Set<string>();
      // 단일 노드 실행 (§1.3) — singleNodeId 가 세팅되면 대상 노드 1개만 reachable
      // seed 하고(explicitEntryIds) downstream 으로 전파하지 않는다(§1.2 구분).
      // previousExecutionId 의 predecessor 출력을 nodeOutputCache 에 pre-seed 해
      // gatherNodeInput 이 상류 출력을 자동 사용(미지정 시 수동 입력 input fallback).
      const singleNodeId = savedExecution.singleNodeId ?? null;
      // CRIT #2 — executeInline 과 동일한 helper. trigger-first / no-incoming
      // fallback 으로 reachable seed. 단일 노드는 대상 노드만 entry.
      const reachable = this.graphTraversal.seedInitialReachability(
        sortedNodeIds,
        nodeMap,
        forwardEdges,
        singleNodeId ? [singleNodeId] : undefined,
      );
      if (singleNodeId) {
        await this.seedSingleNodePredecessorOutputs(
          savedExecution,
          singleNodeId,
          incomingEdgeMap,
          context,
          executedNodes,
        );
      }

      let pointer = 0;
      // 결과를 기다리는 자식의 최종 출력. 실행한 노드가 없으면 받은 입력이다(`executeInline` 과 같은 규칙).
      let lastNodeResult: unknown = input;
      if (awaitedChild) {
        // 세그먼트 신호가 이 신호를 이어 받는다.
        context.abortSignal = awaitedChild.signal;
        context._calledForResult = true;
      }
      disarmSegmentAbort = this.armSegmentAbort(savedExecution, context);
      while (pointer < sortedNodeIds.length) {
        // 노드 사이마다 서버 쪽 중단 · 시간 한도 · 외부 cancel 을 본다(CLE-T-ST51H4).
        await this.assertNodeBoundary(executionId, context.abortSignal, {
          timeLimitOf: savedExecution,
        });
        const nodeId = sortedNodeIds[pointer];
        const node = nodeMap.get(nodeId);
        if (!node) {
          pointer++;
          continue;
        }

        // Skip unreachable nodes (not on any activated branch)
        if (!reachable.has(nodeId)) {
          pointer++;
          continue;
        }

        // Max iteration guard (0 = unlimited)
        const count = (nodeExecutionCount.get(nodeId) ?? 0) + 1;
        nodeExecutionCount.set(nodeId, count);
        if (maxNodeIterations > 0 && count > maxNodeIterations) {
          // noinspection ExceptionCaughtLocallyJS — intentional: delegates to the catch block's failure handling
          throw new Error(
            `Node "${node.label ?? node.type}" exceeded maximum iteration count (${maxNodeIterations}). ` +
              `Set MAX_NODE_ITERATIONS=0 for unlimited.`,
          );
        }

        // Skip disabled nodes (don't propagate reachability to downstream).
        // CRIT #2 — executeInline 과 동일한 helper 로 통일.
        if (node.isDisabled) {
          await this.handleDisabledNode(
            executionId,
            nodeId,
            node,
            context,
            executedNodes,
          );
          pointer++;
          continue;
        }

        // Gather input from predecessor nodes
        const nodeInput = this.gatherNodeInput(
          nodeId,
          graphEdges,
          executedNodes,
          context,
          input,
          incomingEdgeMap,
        );

        const nodeExecutionMeta = {
          startedAt: savedExecution.startedAt?.toISOString(),
          mode: 'manual',
        };

        // 단일 노드 실행 (§1.3) — 대상 노드 1개만 실행하고 종결한다. container body
        // 순회·parallel branch·downstream 전파·back-edge 재진입을 일절 수행하지 않는다
        // (§1.2 Run-from-Selected 와 구분). blocking(form/buttons/AI 멀티턴) 대화형
        // 노드의 park 도 진입하지 않으므로 — 단일 노드 테스트는 표준/AI/코드/HTTP 등
        // 비-blocking 노드를 대상으로 한다(blocking 노드는 향후 확장). break 직후
        // 완료 분기가 outputData 를 대상 노드 출력으로 마감한다. dispatch 가 없으므로
        // 행을 열어 두지 않고 핸들러 반환값으로 마감한다(CLE-T-JXD0W5).
        if (singleNodeId) {
          await this.executeNode(
            executionId,
            node,
            nodeInput,
            context,
            executedNodes,
            nodeMap,
            nodeExecutionMeta,
            outgoingEdgeMap,
          );
          break;
        }

        // PR-G — metadata flag dispatch (CRIT #3 시나리오 D). 노드 종류별 실행 경로는
        // `dispatchByNodeKind` 하나가 고른다.
        //
        // Parallel dispatch (PARALLEL_ENGINE=v1): run branch subgraphs
        // concurrently. Default is now 'v1' (parallel-p2 결정 B). Set
        // PARALLEL_ENGINE=off explicitly to roll back to legacy sequential
        // propagateReachability behavior — the Parallel handler's
        // `port: string[]` return value is still handled there, preserving
        // existing semantics as a rollback card.
        const ranParallel = await this.executeAndDispatchNode({
          node,
          allNodes: nodes,
          allEdges: edges,
          context,
          executionId,
          executedNodes,
          executionMeta: nodeExecutionMeta,
          nodeInput,
          nodeMap,
          outgoingEdgeMap,
          parallel:
            this.resolveParallelEngineFlag() === 'v1'
              ? { forwardEdges, backEdges, outgoingEdgeMap, reachable }
              : undefined,
        });
        lastNodeResult = resolveNodeResultValue(context, node.id);
        if (ranParallel) {
          // Skip downstream checks — runParallel already handled
          // branch bodies, reachability propagation, and neutralized
          // the Parallel node's _selectedPort sentinel so that the
          // default propagateReachability below is a harmless no-op.
          // However, we explicitly skip blocking/back-edge checks that
          // don't apply to the Parallel node itself.
          pointer++;
          continue;
        }

        // Blocking nodes: pause execution until user interaction
        const nodeOutput = context.nodeOutputCache[node.id] as
          Record<string, unknown> | undefined;
        if (nodeOutput?.status === 'waiting_for_input') {
          // M-4 — park 진입 분기를 parkEntryRegistry 로 일원화. Phase B (PR-B1·B2)
          // — fresh top-level park → 코루틴 해제. PARK_RELEASED 수신 시 세그먼트를
          // 종료하고 반환한다(finally 가 context cleanup + settleFirstSegment 로
          // worker job 반환). 후속 turn 은 §7.5 rehydration.
          const parkSignal = await this.dispatchParkEntry({
            savedExecution,
            executionId,
            node,
            context,
            graphEdges,
          });
          if (parkSignal === PARK_RELEASED) return;
        }

        // Must happen after blocking interactions which may set _selectedPort.
        pointer = this.graphTraversal.advanceFrom(
          { sortedNodeIds, outgoingEdgeMap, backEdgeMap },
          pointer,
          context.nodeOutputCache,
          reachable,
        );
      }

      // 11. Mark execution as completed. outputData/finishedAt/durationMs 를 먼저
      // 세팅한 뒤 guarded updateExecutionStatus 가 status 와 함께 원자적으로 영속
      // (M-3 — 옛 2-save 를 1 guarded UPDATE 로). affected=0(동시 cancel/park 선점)
      // 이면 emit skip.
      // 단일 노드 실행(§1.3)은 topological 최종 노드가 아닌 대상 노드 출력으로 마감
      // (downstream 미진행이라 마지막 실행 노드 = 대상 노드).
      const resultNodeId =
        singleNodeId ?? sortedNodeIds[sortedNodeIds.length - 1];
      if (awaitedChild) {
        savedExecution.outputData = lastNodeResult ?? {};
      } else if (resultNodeId) {
        savedExecution.outputData = resolveExecutionOutputValue(
          context,
          resultNodeId,
        );
      }
      // 위와 같은 이유로 조건 밖 (`outputData` 만 결과 노드에 의존한다).
      savedExecution.finishedAt = new Date();
      applyResolvedDuration(savedExecution);
      const completed = await this.updateExecutionStatus(
        savedExecution,
        ExecutionStatus.COMPLETED,
      );

      // Emit after all DB writes are complete (terminal 선점 시 skip).
      if (completed) {
        await this.eventEmitter.emitTerminalExecution(executionId, {
          type: 'completed',
          durationMs: resolveTerminalDurationMs(savedExecution),
        });
      }
    } catch (err: unknown) {
      // exec-park D6 — 중첩 sub-workflow blocking 노드가 durable release park 했다.
      // `waitForX('release')` 가 이미 Execution 을 WAITING_FOR_INPUT + thread/variables
      // + `resume_call_stack` durable 영속했으므로, 여기서는 단지 세그먼트를 깨끗이
      // 종료(return)한다 — FAILED 마킹하면 안 된다. 재개는 §7.5 rehydration
      // (`driveCallStackResume`). finally 가 worker job 반환·context cleanup 처리.
      if (err instanceof ParkReleaseSignal) {
        return;
      }

      // ai-review C4/W12 (2026-07-26) — §2.3 node-boundary cancel 가드가 관측한
      // 외부 cancel. 재개 세그먼트(finalizeResumedExecutionOutcome)와 동일한 종결
      // 처리를 공유 헬퍼로 위임 ({@link finalizeCancelledExecution} JSDoc 참조).
      //
      // 결과를 기다리는 자식을 부른 쪽이 끊었으면 노드가 어떤 에러로 멈췄든 같은 취소 마감이다. 부른 쪽이 행을 이미
      // 닫았으면 그쪽이 이벤트를 보냈으므로 여기서는 보내지 않는다.
      const awaitedAbort = awaitedChildAbortOf(awaitedChild?.signal);
      if (err instanceof ExecutionCancelledError || awaitedAbort) {
        if (awaitedAbort) savedExecution.error = awaitedAbort.stop.error;
        await this.finalizeCancelledExecution(savedExecution, 'runExecution', {
          announced: (await awaitedChild?.closedByCaller()) ?? false,
        });
        return;
      }

      // 초기 세그먼트 종결 — 재개 세그먼트(finalizeResumedExecutionOutcome)와 동일한 FAILED
      // 종결 처리를 공유 헬퍼로 위임한다 (상태·error·save·EXECUTION_FAILED emit·execution_failed dispatch).
      await this.finalizeFailedExecution(savedExecution, err);
    } finally {
      // exec-park D6 full B3 — park 가 세그먼트를 종료하므로 firstSegmentBarriers /
      // pendingContinuations 정리가 불필요하다. in-memory context / llm 캐시만 정리.
      // ai-review W10 (2026-07-26) — containerCancelCheckedAtMs(컨테이너 아이템
      // 경계 cancel 스로틀 상태) 도 함께 정리해 executionId 별 누수를 막는다.
      disarmSegmentAbort?.();
      this.contextService.deleteContext(executionId);
      this.clearLlmDefaultConfigCache(executionId);
      this.containerCancelCheckedAtMs.delete(executionId);
    }
  }

  /**
   * NodeExecution 한 행을 취소로 마감한다. 이름이 비슷한 {@link markExecutionCancelled} 는
   * Execution 단위로 resume 실패 뒤 시스템이 취소하는 경로이고 이 함수와 무관하다.
   *
   * ai-review 5R (maintainability) — 노드 단위 취소 종결. `executeNode` catch 의 두
   * 분기(`isAbortError` / `ExecutionCancelledError`)가 상태 마킹·`finishedAt`/
   * `durationMs` 계산·`save`·`NODE_CANCELLED` emit 20여 줄을 문자 그대로 복제하고
   * 있었다. Execution 레벨의 같은 중복을 {@link finalizeCancelledExecution} 으로
   * 추출한 선례(W12)와 동일한 처리다.
   *
   * **두 호출부의 유일한 차이는 `errorEnvelope` 유무**다 —
   * `isAbortError` 경로는 §5.1 봉투(`{code:'AbortError', message}`)를 싣고,
   * `ExecutionCancelledError` 경로는 **싣지 않는다**(그 sentinel 의 message 에
   * executionId 가 들어 있어 client 노출 금지 — W15/W19). 그래서 선택 인자로 둔다.
   *
   * throw 는 호출부 책임으로 남긴다 — 각 분기가 던져야 할 원본 에러가 다르고,
   * 여기서 던지면 "무엇을 다시 던지는가" 가 호출부에서 보이지 않게 된다.
   *
   * ai-review WARNING #1 (2026-07-26) — `InteractionEngineDriver.markNodeCancelled`
   * 로 노출해 짝 전이 종결 가드(`linked-transition-guard.ts`)가 짝 전이(linkedNodeExec)
   * 가드 no-op 시 짝이었던 NodeExecution 을 같은 방식으로 terminal 마킹하는 데 재사용한다.
   * 소비처는 AI turn 오케스트레이터와 form · button 상호작용 서비스다(CLE-T-J6GRJ9).
   *
   * **payload 를 직접 비운다** (CLE-T-J6GRJ9) — 짝 전이 소비처는 성공 · 대기 · 실패 payload 를
   * 낙관적으로 채운 행을 넘긴다. 예전에는 호출부가 미리 비워야 한다는 계약이 주석에만 있었다.
   * `outputData` 는 `null`, `error` 는 봉투가 있으면 봉투, 없으면 `null` 이다.
   *
   * **이미 취소로 닫힌 행을 다시 닫으면** `finishedAt` · `durationMs` 를 그대로 둔다. 재시도나 재진입으로
   * 이 경로를 두 번 지나도 저장된 종료 시각과 이벤트의 종료 시각이 바뀌지 않는다(CLE-T-DCD3PH).
   * 소요 시간만 비어 있으면 남아 있는 종료 시각으로 계산해 채운다.
   *
   * **실패는 단계를 실어 알린다** — `save()` 실패와 `NODE_CANCELLED` 발행 실패를
   * {@link NodeCancelMarkingError} 의 `stage` 로 구분한다. 메시지는 원본 그대로다.
   */
  // C-1 step2 후속 — EngineDriver member (InteractionEngineDriver 표면, CLE-T-J6GRJ9).
  public async markNodeCancelled(
    nodeExecution: NodeExecution,
    node: Node,
    context: ExecutionContext,
    executionId: string,
    errorEnvelope?: { code: string; message: string },
  ): Promise<void> {
    const keptFinishedAt =
      nodeExecution.status === NodeExecutionStatus.CANCELLED
        ? nodeExecution.finishedAt
        : null;
    const finishedAt = keptFinishedAt ?? new Date();
    nodeExecution.status = NodeExecutionStatus.CANCELLED;
    nodeExecution.outputData = null;
    nodeExecution.error = errorEnvelope ?? null;
    nodeExecution.finishedAt = finishedAt;
    const keptDurationMs = keptFinishedAt ? nodeExecution.durationMs : null;
    nodeExecution.durationMs =
      keptDurationMs ??
      finishedAt.getTime() - nodeExecution.startedAt.getTime();
    try {
      await this.nodeExecutionRepository.save(nodeExecution);
    } catch (err) {
      throw new NodeCancelMarkingError('save', nodeExecution.id, err);
    }
    try {
      await this.eventEmitter.emitNode(
        executionId,
        node.id,
        NodeEventType.NODE_CANCELLED,
        {
          nodeExecutionId: nodeExecution.id,
          parentNodeExecutionId: context.parentNodeExecutionId,
          status: NodeExecutionStatus.CANCELLED,
          ...(errorEnvelope ? { error: errorEnvelope } : {}),
          nodeType: node.type,
          nodeLabel: node.label ?? node.type,
          input: nodeExecution.inputData,
          startedAt: nodeExecution.startedAt?.toISOString?.(),
          finishedAt: nodeExecution.finishedAt?.toISOString?.(),
        },
      );
    } catch (err) {
      throw new NodeCancelMarkingError('emit', nodeExecution.id, err);
    }
  }

  /**
   * Background 본문이나 결과를 기다리는 자식 실행이 입력 대기 때문에 끝날 때 노드 실행 한 행을 `skipped` 로 닫는다. 대기
   * 노드와 그 노드까지 이어진 바깥 노드(호출 Workflow 노드 · 컨테이너 · Parallel)가 한 번씩 부르고 `error` 는 모두 같다
   * ([컨테이너 안 Background 「본문의 입력 대기」](CLE-EXEC-CONTAINER-BG#본문의-입력-대기) · CLE-EXEC-AWAIT).
   *
   * 아직 `running` 인 행만 닫는다. 그 사이 안전 종료 등 다른 쪽이 먼저 마감했으면 그 상태를 두고 이벤트도 보내지 않는다.
   *
   * 닫기에 실패해도 던지지 않는다. 여기서 다른 에러를 던지면 바깥 호출 노드가 그 에러를 자기 실패로 받아 에러 포트로
   * 보내고 본문이 계속 돈다.
   */
  private async markNodeSkippedByInputWait(
    nodeExecution: NodeExecution,
    node: Node,
    context: ExecutionContext,
    executionId: string,
    signal: InputWaitEndSignal,
  ): Promise<void> {
    const finishedAt = new Date();
    const closed = {
      status: NodeExecutionStatus.SKIPPED,
      error: { code: signal.code, message: signal.message },
      finishedAt,
      durationMs: finishedAt.getTime() - nodeExecution.startedAt.getTime(),
    };
    try {
      const updated = await this.nodeExecutionRepository
        .createQueryBuilder()
        .update(NodeExecution)
        .set(closed)
        .where('id = :id', { id: nodeExecution.id })
        .andWhere('status = :running', {
          running: NodeExecutionStatus.RUNNING,
        })
        .execute();
      if (!updated.affected) return;
      Object.assign(nodeExecution, closed);
      await this.eventEmitter.emitNode(
        executionId,
        node.id,
        NodeEventType.NODE_SKIPPED,
        {
          nodeExecutionId: nodeExecution.id,
          parentNodeExecutionId: context.parentNodeExecutionId,
          status: NodeExecutionStatus.SKIPPED,
          nodeType: node.type,
          nodeLabel: node.label ?? node.type,
          error: closed.error.message,
          input: nodeExecution.inputData,
          startedAt: nodeExecution.startedAt?.toISOString?.(),
          finishedAt: finishedAt.toISOString(),
        },
      );
    } catch (err) {
      this.logger.error(
        `[input-wait] skipped 로 닫거나 이벤트를 보내지 못함 — nodeExec=${nodeExecution.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * top-level 실행을 CANCELLED 로 종결하는 공통 처리. **초기 세그먼트**(`runExecution` catch)와
   * **재개 세그먼트**(`finalizeResumedExecutionOutcome`)가 공유한다 (ai-review W12, 2026-07-26).
   *
   * `stop()` 이 이미 guarded UPDATE(M-3)로 `finishedAt`/`durationMs` 를 포함해 CANCELLED 를
   * 커밋했을 수 있으므로(그 행을 `assertExecutionNotCancelled` 가 읽어 `ExecutionCancelledError`
   * 를 던졌다), 여기서 무조건 `save()` 하면 stale in-memory `savedExecution` 이 그 값을 늦은
   * 시각으로 덮어써 `finishedAt`/`durationMs` 가 부풀려진다. `updateExecutionStatus`(guarded
   * UPDATE, `status IN (비-terminal)`)로 전환해 이미 terminal 인 행은 재마킹하지 않는다 —
   * `assertExecutionNotCancelled` 의 JSDoc(§2.3)이 주장하는 "stop 이 쓴 finishedAt/durationMs 가
   * 보존된다"가 실제로 성립하도록 한다. 값은 방어적으로 채워 둔다(레이스로 이 catch 가 최초
   * 관측자가 되는 극단 케이스 대비 — 그 경우에만 실제로 영속된다).
   *
   * emit 조건 (2026-08-15 정정) — 종전엔 **반환값과 무관하게 항상** 발행했다. 그 근거는
   * 여전히 유효하다: `stop()` 이 RUNNING/PENDING 경로에서는 이벤트를 쏘지 않으므로
   * (WAITING 경로만 `cancelParkedExecution` 이 emit) 이 헬퍼가 **유일한 알림 지점**인
   * 경우가 있다. 그러나 무조건 발행은 반대편 결함을 낳았다 — 다른 종결자가 FAILED 로
   * 먼저 마감했어도 `cancelled` 를 쏴, DB 와 모순되는 사후 오시그널이 됐다.
   *
   * 그래서 **"썼는가" 가 아니라 "DB 가 실제로 뭐라고 하는가"** 로 판정한다. guarded UPDATE 가
   * 0행이면 행을 재조회해 `CANCELLED` 일 때만 발행한다. 자매 `finalizeFailedExecution` 처럼
   * 0행에서 무조건 skip 하면 **위 "유일한 알림 지점" 경로가 침묵한다** — 두 함수는 극성이
   * 반대라 같은 가드를 복사하면 안 된다. `emitCancellationEvent` 로 통일해 `cancelledBy`
   * 계약(W3)을 채우는 것은 그대로다.
   *
   * @param logContext — 호출자 식별용 (`emitCancellationEvent` 로그 태그). 두 호출자가 다른 값을
   *   전달하는 유일한 파라미터라 헬퍼 추출 전에는 이 한 값 차이 때문에 8줄 블록이 손으로 복제됐다.
   * @param opts.announced — 다른 쪽이 행을 닫고 취소 이벤트까지 보냈으면 `true`. 이 함수는 실행 시간만 더하고
   *   이벤트를 다시 보내지 않는다. 부른 쪽이 닫은 자식 실행({@link closeAwaitedChildRow})만 넘긴다.
   */
  private async finalizeCancelledExecution(
    savedExecution: Execution,
    logContext: string,
    opts: { announced?: boolean } = {},
  ): Promise<void> {
    savedExecution.finishedAt = savedExecution.finishedAt ?? new Date();
    // 헬퍼 경유 — `startedAt` 이 없는 행에서 `.getTime()` 이 throw 해 종결 흐름을 깨뜨리던
    // 형태를 이 PR 이 completed 경로에서 실제로 겪었다.
    applyResolvedDuration(savedExecution);
    // 자매 `finalizeFailedExecution` 과 **실제로** 동형으로 만든다. 둘 다 guarded UPDATE
    // (`status IN (non-terminal)`)를 타지만 종전에는 **반환을 읽는 쪽이 하나뿐**이었다 —
    // 자매의 주석이 "형제와 동일한 guarded 경로" 라고 대칭을 주장하는데 절반만 참이었다.
    // 0행이면 다른 writer 가 이미 terminal 로 옮긴 것이다. 그대로 emit 하면 **DB 에 쓰이지
    // 않은 종결 이벤트**가 나가고, 수신자는 DB 가 FAILED 인 실행에 cancelled 를 받는다
    // (EIA §6 계약 위반). 이 저장소가 이미 세 번 CRITICAL 로 잡은 사후 오시그널이다.
    const persisted = await this.updateExecutionStatus(
      savedExecution,
      ExecutionStatus.CANCELLED,
    );
    if (opts.announced) return;
    // 취소 사유는 DB 행의 `error.code` 로 정한다(CLE-T-NP5VPK). 이 함수가 CANCELLED 를
    // 썼으면 방금 쓴 `savedExecution.error` 가, 0행이면 재조회한 `live.error` 가 DB 값이다.
    let dbError = savedExecution.error;
    if (!persisted) {
      // **0행은 두 가지를 뜻한다.** 자매 `finalizeFailedExecution` 처럼 무조건 skip 하면
      // 안 된다 — 그쪽은 "FAILED 로 덮어쓰지 말라" 가 목적이라 극성이 반대다.
      //
      //  (a) DB 가 **이미 CANCELLED** — `stop()` 이 RUNNING/PENDING 을 마감한 정상 경로다.
      //      `stop()` 은 그 경로에서 **이벤트를 쏘지 않으므로**(WAITING 만
      //      `cancelParkedExecution` 이 emit) 여기가 **유일한 알림 지점**이다. skip 하면
      //      사용자가 명시적으로 누른 취소가 외부 수신자에게 **영영 안 간다.**
      //  (b) DB 가 FAILED/COMPLETED — 다른 종결자가 이겼다. `cancelled` 를 쏘면 DB 와
      //      모순되는 사후 오시그널이다.
      //
      // 그래서 "썼는가" 가 아니라 **"DB 가 실제로 뭐라고 하는가"** 를 묻는다.
      // 재조회 자체가 실패할 수 있다. 이 함수의 호출부는 **둘 다 catch 블록 안**이라
      // (`runExecution` catch · `finalizeResumedExecutionOutcome`) 여기서 throw 하면
      // **에러 핸들러가 터진다.** 형제 `emitCancellationEvent` 가 같은 이유로 자체
      // try/catch 를 갖는다 — "emit 실패가 cancel 자체를 무효화하면 안 된다".
      //
      // 실패 시 **skip 한다**(발행하지 않는다). DB 를 읽지 못하면 이 PR 이 세운
      // "wire 는 DB 가 말하는 것만 말한다" 를 지킬 수 없기 때문이다. 반대 선택(모르면
      // 일단 발행)은 더 흔한 경우(a)를 맞히지만 (b)에서 DB 와 모순되는 이벤트를 낸다 —
      // 관측 가능한 무음(warn)이 관측 불가능한 오시그널보다 낫다.
      let live: Execution | null;
      try {
        live = await this.executionRepository.findOneBy({
          id: savedExecution.id,
        });
      } catch (err) {
        this.logger.warn(
          `finalizeCancelledExecution(${savedExecution.id}) [${logContext}]: ` +
            `선점 판정을 위한 재조회 실패 — EXECUTION_CANCELLED emit skip: ${
              err instanceof Error ? err.message : String(err)
            }`,
        );
        return;
      }
      if (live?.status !== ExecutionStatus.CANCELLED) {
        this.logger.warn(
          `finalizeCancelledExecution(${savedExecution.id}) [${logContext}]: ` +
            `다른 종결자가 ${live?.status ?? '알 수 없음'} 으로 선점 — ` +
            `EXECUTION_CANCELLED emit skip (DB 와 모순되는 사후 오시그널 방지)`,
        );
        return;
      }
      // (a) — DB 가 cancelled 다. 값은 DB 정본으로 맞춰 wire 와 일치시킨다.
      savedExecution.durationMs = live.durationMs ?? savedExecution.durationMs;
      savedExecution.finishedAt = live.finishedAt ?? savedExecution.finishedAt;
      // 다른 취소 경로(재개 실패 `RESUME_*` · 큐 대기 · 웹채팅 유휴 회수)가 먼저 썼으면
      // 그 `error.code` 가 사유다. `'user'` 로 고정하면 사유와 `error` 부재가 함께 틀린다.
      dbError = live.error;
    }
    await this.emitCancellationEvent(savedExecution.id, {
      ...cancellationReasonFromError(dbError),
      durationMs: resolveTerminalDurationMs(savedExecution),
      logContext,
    });
  }

  /**
   * top-level 실행을 FAILED 로 종결하는 공통 처리. **초기 세그먼트**(`runExecution` catch)와
   * **재개 세그먼트**(`finalizeResumedExecutionOutcome`)가 공유한다 — 상태 마킹 · error 봉인
   * (§1.4 sentinel code 보존) · `finished_at`/`duration` · guarded DB 전이 · `EXECUTION_FAILED`
   * WS emit · `execution_failed` 알림 dispatch(§1.1) 를 일원화한다.
   *
   * 근거: 두 종결 경로가 near-identical 블록을 각자 보유해, PR #841 에서 재개 경로에만 dispatch 가
   * 누락돼 `execution_failed` 가 사실상 미발사되던 버그가 있었다. 단일 헬퍼로 모아 "한쪽만 갱신"
   * 재발을 구조적으로 막는다. in-memory context/캐시 정리는 경로별로 상이하므로 호출자 finally 가 유지한다.
   *
   * ai-review CRITICAL #1 (2026-07-27, 6차 라운드) — 형제 {@link finalizeCancelledExecution}
   * 은 처음부터 `updateExecutionStatus`(guarded UPDATE, `status IN (non-terminal)`) 경유로
   * CANCELLED 를 마킹하는데, 이 함수는 무조건 full-entity `save()` 로 FAILED 마킹해 상태-머신
   * 가드를 전혀 거치지 않았다. 재현: `finalizeAiNode` 의 `isFailed` 가드(CRITICAL #2, 이전
   * 라운드)가 통과한 뒤에도 이벤트 emit·throw·호출 스택을 경유해 이 함수에 도달하기까지 창이
   * 남고, 그 사이 동시 Stop 이 DB 를 CANCELLED 로 이미 커밋했다면 이 무가드 save 가 CANCELLED
   * 를 FAILED 로 덮어쓴다 — `state-machine.ts` 의 `CANCELLED → []`(항상 불허)를 완전히
   * 우회하는 lost-update. AI 턴 경로 전용이 아니라 `ExecutionCancelledError` 가 아닌 모든
   * 에러가 지나가는 범용 경로(일반 노드 핸들러 throw 포함)라 형제와 동일하게 닫는다.
   * `updateExecutionStatus` 가 `false` 를 반환하면(동시 cancel 선점) FAILED 저장이 이미
   * no-op 이므로 emit/알림 dispatch 도 함께 skip 한다 — 그렇지 않으면 사용자가 명시적으로
   * 취소한 실행에 대해 EXECUTION_FAILED/execution_failed 가 사후 발사된다.
   */
  private async finalizeFailedExecution(
    savedExecution: Execution,
    error: unknown,
    opts: { rehydrated?: boolean } = {},
  ): Promise<void> {
    const executionId = savedExecution.id;
    // WARN #7 (Security) — error.stack 은 파일 경로·모듈명·내부 구조를 노출하므로 DB 에 저장하지
    // 않는다. 디버깅용 stack 은 서버 로그로만 기록.
    const errMessage = error instanceof Error ? error.message : String(error);
    if (error instanceof Error && error.stack) {
      this.logger.error(
        `Execution ${executionId}${
          opts.rehydrated ? ' (rehydrated)' : ''
        } failed: ${errMessage}`,
        error.stack,
      );
    }
    savedExecution.error = toExecutionErrorRecord(error);
    savedExecution.finishedAt = new Date();
    applyResolvedDuration(savedExecution);
    // CRITICAL #1 — 형제 finalizeCancelledExecution 과 동일한 guarded 경로. DB 가
    // 이미 terminal(동시 Stop 이 CANCELLED 로 선점)이면 0행 매칭 → false 반환,
    // FAILED 로 재마킹하지 않는다.
    //
    // ⚠️ **`!persisted` 이후는 극성이 반대다.** 이쪽은 "FAILED 로 덮어쓰지 말라" 가
    // 목적이라 **무조건 skip** 이 맞다. 형제는 반대로 0행이 "`stop()` 이 이미 마감했다"
    // 를 뜻할 수 있고 `stop()` 은 RUNNING/PENDING 에서 emit 하지 않으므로, 재조회해
    // **CANCELLED 면 발행**한다. 이 함수를 본떠 새 guarded 경로를 만들 때 무조건 skip 을
    // 기본으로 가정하지 말 것 — 실제로 그렇게 복사해 사용자가 누른 Stop 이 무음이 됐다
    // (2026-08-15, `13_58_27` W3).
    const persisted = await this.updateExecutionStatus(
      savedExecution,
      ExecutionStatus.FAILED,
    );
    if (!persisted) {
      this.logger.warn(
        `finalizeFailedExecution(${executionId})${
          opts.rehydrated ? ' (rehydrated)' : ''
        }: 동시 cancel/park 이 이미 terminal 로 선점 — FAILED 재마킹·EXECUTION_FAILED emit·` +
          `execution_failed 알림 dispatch 를 모두 skip`,
      );
      return;
    }
    await this.eventEmitter.emitTerminalExecution(executionId, {
      type: 'failed',
      durationMs: resolveTerminalDurationMs(savedExecution),
      error: toTerminalErrorPayload(savedExecution.error),
    });
    // 실행 실패 알림 발사 — 초기/재개 세그먼트 어느 쪽으로 종결되든 top-level 실패는
    // execution_failed 를 발사해야 한다(재개 경로 종결이 일반적이라 누락 시 대부분의 실패가
    // 알림 없이 지나감, spec/data-flow/8-notifications.md §1.1, dispatch 는 best-effort).
    await this.dispatchExecutionFailedNotification(savedExecution, errMessage);
  }

  /**
   * 실행 실패 시 워크플로우 owner + 실행자에게 `execution_failed` 알림 발사
   * (spec/data-flow/8-notifications.md §1.1). **best-effort** — 발사 실패가 실행
   * 종료(FAILED 마킹)를 되돌리면 안 되므로 예외를 삼킨다.
   *
   * **top-level 실행에만** 발사한다(`!parentExecutionId`). background 본문 /
   * sub-workflow 하위 실행은 제외 — background 본문 실패는 `background_failed`
   * (`BackgroundExecutionProcessor`)가 별도 발사하고, 사용자向 알림은 그가 시작한
   * top-level 실행 실패에만 발생시켜 중복·노이즈를 피한다.
   *
   * resource_type='workflow' / resource_id=**workflow.id**. 알림 팝오버 딥링크
   * (`href.ts`, spec/2-navigation/_layout.md §3.1)가 `execution_failed` 를
   * `/workflows/<resource_id>` 로 라우팅하며 resource_id 가 workflow id 임에 의존하므로,
   * execution id 가 아니라 workflow id 를 채운다 (execution 단위 딥링크는 미지원).
   */
  private async dispatchExecutionFailedNotification(
    execution: Execution,
    message: string,
  ): Promise<void> {
    if (execution.parentExecutionId) return;
    const notificationsService = this.getNotificationsService();
    if (!notificationsService) return;
    try {
      const workflow = await this.workflowRepository.findOne({
        where: { id: execution.workflowId },
      });
      if (!workflow) return;
      const recipients = [
        ...new Set(
          [workflow.createdBy, execution.executedBy].filter(
            (id): id is string => !!id,
          ),
        ),
      ];
      if (recipients.length === 0) return;
      // 채널은 수신자마다 인앱 · 이메일 키로 계산한다. 둘 다 끈 수신자(null)는 건너뛴다
      // ([알림 설정 「채널 계산」](CLE-OBS-NOTIFY-SETTINGS#채널-계산)). 채널 계산은 발사원 책임이다.
      const channelByUser =
        await notificationsService.resolveNotificationChannels(
          recipients,
          'execution_failed',
        );
      const targets = recipients.flatMap((userId) => {
        const channel = channelForRecipient(
          channelByUser,
          userId,
          'execution_failed',
        );
        return channel === null ? [] : [{ userId, channel }];
      });
      if (targets.length === 0) return;
      await notificationsService.createMany(
        targets.map(({ userId, channel }) => ({
          workspaceId: workflow.workspaceId,
          userId,
          type: 'execution_failed',
          title: '워크플로우 실행 실패',
          // 원본 노드 예외 메시지에 내부 호스트명·연결 문자열·경로가 담길 수 있어,
          // 인앱+이메일(외부 SMTP) 노출 전 background 경로와 동일하게 새니타이징한다
          // (security review 22_42_32 WARNING — 방어 심도 통일).
          message: `워크플로우 "${workflow.name}" 실행이 실패했어요: ${sanitizeErrorMessage(message)}`,
          // 딥링크 계약(href.ts §3.1) — resource_id = workflow id.
          resourceType: 'workflow',
          resourceId: workflow.id,
          channel,
        })),
      );
    } catch (err) {
      this.logger.error(
        `Failed to dispatch execution_failed notification (execution=${execution.id}): ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Append a node id to the execution's ordered log. Each row's BIGSERIAL
   * `id` is concurrency-safe across instances, so the (execution_id, id)
   * order is the canonical execution sequence. Errors are caught locally so
   * one failing append cannot poison subsequent appends.
   */
  private async appendExecutionPath(
    executionId: string,
    nodeId: string,
  ): Promise<void> {
    try {
      await this.executionNodeLogRepository.insert({ executionId, nodeId });
    } catch (err) {
      this.logger.warn(
        `Failed to append executionPath for ${executionId}/${nodeId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * Read the blocking node's interaction type, preferring the structured
   * cache (new NodeHandlerOutput shape: `meta.interactionType`) and falling
   * back to the legacy flat output root. Single source of truth for the two
   * callers (runExecution blocking dispatch and executeInline resume).
   */
  private getInteractionType(
    context: ExecutionContext,
    nodeId: string,
  ): string | undefined {
    const structuredMeta = context.structuredOutputCache?.[nodeId]?.meta;
    const structuredType = structuredMeta?.interactionType;
    if (typeof structuredType === 'string') return structuredType;
    const flat = context.nodeOutputCache[nodeId] as
      Record<string, unknown> | undefined;
    const flatType = flat?.interactionType;
    return typeof flatType === 'string' ? flatType : undefined;
  }

  /**
   * Resume a paused execution by submitting form data.
   *
   * 다중 인스턴스 환경에서 호출자가 어느 인스턴스로 라우팅됐는지 모르므로,
   * 항상 ContinuationBusService 를 통해 publish 한다. 실제 resume 처리는
   * BullMQ Worker (continuation-execution.processor.ts) 가 담당한다.
   *
   * "No pending continuation" 즉시 에러는 단일 인스턴스 어디에서도 정확히
   * 판단할 수 없으므로 폐기됐다. WAITING_FOR_INPUT 상태 검증은 publisher
   * 측 (controller / WS gateway) 의 책임이다.
   */
  async continueExecution(
    executionId: string,
    formData?: unknown,
    expectedNodeId?: string,
  ): Promise<ContinuationPublishResult> {
    // spec/4-nodes/6-presentation/0-common.md §10.9 — sentinel wrap 책임.
    // raw formData 를 그대로 publish 하지 않고 `{ type: 'form_submitted',
    // formData }` 로 wrap 한 뒤 publish.
    const nodeExecutionId = await this.resolveWaitingNodeExecutionId(
      executionId,
      'form_submitted',
      expectedNodeId,
    );
    // publisher 측 동기 field 검증 — 실패 시 publish 전에 throw 해 execution 을
    // waiting 유지(재제출 가능). EIA 는 400 VALIDATION_ERROR, WS ack 는 errorCode
    // 매핑 (FormValidationError extends ExecutionError). spec form §4·§6.2 / EIA §5.1.
    await this.assertFormSubmissionValid(nodeExecutionId, formData);
    const jobId = await this.continuationBus.publish({
      type: 'continue',
      executionId,
      nodeExecutionId,
      payload: { type: 'form_submitted', formData },
    });
    return ExecutionEngineService.buildPublishResult(jobId);
  }

  /**
   * [spec form §4·§6.2 / EIA §5.1] form 제출 데이터를 노드 field 정의에 대해 검증한다.
   * 적용 규칙: 필수·`type`(email/number)·`validation.minLength`/`maxLength`·`min`/`max`(숫자 범위)·
   * `pattern`(regex)·select/radio 선택지·`type:'file'` MIME/크기/개수.
   * 실패 시 FIRST 오류로 {@link FormValidationError} throw.
   *
   * `validateAllFields` 가 field 정의 순서로 단일 패스(cross-type FIRST 오류 순서 보존) — scalar 는
   * `coerceFormValue` 정규화 후 validateScalarField, `type:'file'` 은 raw metadata 배열로
   * validateFileField. file metadata 는 frontend(`DynamicFormUI`)가 `{name,size,type,lastModified}[]`
   * 로 직렬화한 payload (binary 미전달, §1.5). chat-channel 어댑터(Slack 등)의 다른 file shape 은
   * size/MIME 미보유라 자연 bypass (form §1.5 divergence).
   *
   * 검증 불가(노드/field 정의 부재) 시 통과(기존 whitelist-only 동작 유지) — 방어적.
   */
  private async assertFormSubmissionValid(
    nodeExecutionId: string,
    formData: unknown,
  ): Promise<void> {
    const nodeExec = await this.nodeExecutionRepository.findOne({
      where: { id: nodeExecutionId },
      select: { id: true, nodeId: true },
    });
    if (!nodeExec) return;
    const node = await this.nodeRepository.findOneBy({ id: nodeExec.nodeId });
    if (!node) return;
    // SOP 에이전트 노드의 폼 제출은 확인 카드 응답이다. 형식이 틀리면 노드에 넘기지 않고 거부한다
    // (CLE-NODE-SOP-CARD 「응답」). 키가 지금 카드와 다르기만 한 응답은 받고 노드가 지금 카드를 다시 보인다.
    const sopViolation = sopCardResponseViolationOf(node.type, formData);
    if (sopViolation) {
      throw new FormValidationError(sopViolation.field, sopViolation.message);
    }
    const fields = extractFormFields(node.config);
    if (fields.length === 0) return;
    const rawData =
      formData && typeof formData === 'object'
        ? (formData as Record<string, unknown>)
        : {};
    const err = validateAllFields(
      rawData,
      fields,
      ExecutionEngineService.coerceFormValue,
    );
    if (err) {
      throw new FormValidationError(err.field, err.message);
    }
  }

  /**
   * 단일 form 값 → string (no-base-to-string 회피: 객체는 JSON 으로 명시 직렬화).
   *
   * 변환 규칙:
   *   - `null` / `undefined` → `''` (required 판정: 빈 문자열 = 미입력)
   *   - `string` → 원본 유지
   *   - `number` / `boolean` → `String()` 변환
   *   - `Array` — 빈 배열 → `''`; 비어있지 않은 배열 → 각 요소를 문자열화(비문자열은
   *     `JSON.stringify`)한 뒤 콤마 join. multi-value(multi-select 등) 배열 대응.
   *   - 그 외 객체 → `JSON.stringify`. required 통과(`''` 아님), type 규칙 미해당.
   *
   * scalar 필드 전용 — `type:'file'` 은 raw metadata 배열로 {@link validateFileField} 가 별도 검증.
   */
  private static coerceFormValue(v: unknown): string {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    if (Array.isArray(v)) {
      // multi-value(multi-select 등) — 비어있으면 '', 아니면 요소를 string 화해 join.
      return v.length === 0
        ? ''
        : v
            .map((x) => (typeof x === 'string' ? x : JSON.stringify(x)))
            .join(',');
    }
    // 그 외 객체 — 비어있지 않은 것으로 간주(required 통과), scalar 형식 규칙 미해당.
    // (scalar 전용 — file metadata 는 본 함수를 거치지 않고 validateFileField 가 raw 로 처리.)
    return JSON.stringify(v);
  }

  /**
   * Cancel a waiting execution by rejecting the pending continuation.
   * cancel 은 nodeExecutionId 불필요 (rehydration 대상 아님).
   *
   * C-1 (06-concurrency, refactor 백로그) — 4종 continuation 메서드와 동일하게
   * `ContinuationPublishResult` 를 반환한다 (옛 `void publish` fire-and-forget 의
   * 에러 유실 제거). publish 실패(`queued:false`) 는 caller (REST `stop()`) 가
   * 동기 surface 한다 — WS §4.2 `queued:false` 재시도 계약 준용.
   */
  async cancelWaitingExecution(
    executionId: string,
  ): Promise<ContinuationPublishResult> {
    const jobId = await this.continuationBus.publish({
      type: 'cancel',
      executionId,
    });
    return ExecutionEngineService.buildPublishResult(jobId);
  }

  async continueButtonClick(
    executionId: string,
    buttonId: string,
    expectedNodeId?: string,
  ): Promise<ContinuationPublishResult> {
    const nodeExecutionId = await this.resolveWaitingNodeExecutionId(
      executionId,
      'button_click',
      expectedNodeId,
    );
    const jobId = await this.continuationBus.publish({
      type: 'button_click',
      executionId,
      nodeExecutionId,
      payload: { buttonId },
    });
    return ExecutionEngineService.buildPublishResult(jobId);
  }

  /**
   * Submit a user message in a multi-turn AI conversation.
   */
  private static readonly MAX_MESSAGE_LENGTH = 10_000;

  async continueAiConversation(
    executionId: string,
    message: string,
    expectedNodeId?: string,
  ): Promise<ContinuationPublishResult> {
    if (message.length > ExecutionEngineService.MAX_MESSAGE_LENGTH) {
      throw new MessageTooLongError(
        ExecutionEngineService.MAX_MESSAGE_LENGTH,
        message.length,
      );
    }
    const nodeExecutionId = await this.resolveWaitingNodeExecutionId(
      executionId,
      'ai_message',
      expectedNodeId,
    );
    const jobId = await this.continuationBus.publish({
      type: 'ai_message',
      executionId,
      nodeExecutionId,
      payload: { message },
    });
    return ExecutionEngineService.buildPublishResult(jobId);
  }

  /**
   * End a multi-turn AI conversation.
   */
  async endAiConversation(
    executionId: string,
    expectedNodeId?: string,
  ): Promise<ContinuationPublishResult> {
    const nodeExecutionId = await this.resolveWaitingNodeExecutionId(
      executionId,
      'ai_end_conversation',
      expectedNodeId,
    );
    const jobId = await this.continuationBus.publish({
      type: 'ai_end_conversation',
      executionId,
      nodeExecutionId,
    });
    return ExecutionEngineService.buildPublishResult(jobId);
  }

  /**
   * 고객 요청 승인의 결정이나 만료를 대화에 반영하라고 재개 큐에 넣는다. 결정 API 와 정리 작업이 부른다. 클라이언트
   * 명령이 아니므로 대기 표면을 검사하지 않고, 요청에 저장된 노드 실행을 그대로 싣는다.
   */
  async publishSopApprovalSignal(signal: {
    approvalRequestId: string;
    executionId: string;
    nodeExecutionId: string;
  }): Promise<ContinuationPublishResult> {
    const { approvalRequestId, executionId, nodeExecutionId } = signal;
    const jobId = await this.continuationBus.publish({
      type: 'sop_approval',
      executionId,
      nodeExecutionId,
      payload: { approvalRequestId },
    });
    return ExecutionEngineService.buildPublishResult(jobId);
  }

  /**
   * spec/5-system/6-websocket-protocol.md §4.2 "Continuation Bus 경유 (worker
   * handoff)" — `retryLastTurn` 으로 spawn 된 RUNNING row 의 id 를 담아
   * `retry_last_turn` continuation job 을 publish 한다. worker processor 가
   * 이를 받아 `applyRetryLastTurn` 으로 multi-turn loop 에 재진입한다.
   *
   * 기존 continuation 명령과 달리 `nodeExecutionId` 는 대기중 row 가 아니라
   * spawn 된 RUNNING row 를 가리킨다 (worker idempotency 가드는 WAITING 대신
   * RUNNING 을 기대 — processor 가 type 별로 분기).
   */
  async publishRetryLastTurn(
    executionId: string,
    spawnedNodeExecutionId: string,
  ): Promise<ContinuationPublishResult> {
    const jobId = await this.continuationBus.publish({
      type: 'retry_last_turn',
      executionId,
      nodeExecutionId: spawnedNodeExecutionId,
      payload: { spawnedNodeExecutionId },
    });
    return ExecutionEngineService.buildPublishResult(jobId);
  }

  /**
   * W3 보상 — `publishRetryLastTurn` 실패(`queued: false` / throw) 시 WS gateway
   * 가 호출해 spawn 된 RUNNING row 를 FAILED 로 마감한다.
   *
   * `_retryState` 는 이미 소비됐으므로 재시도 시 RETRY_STATE_NOT_FOUND 가 된다.
   * Execution 은 이미 FAILED 상태이므로 row 만 FAILED 로 정리한다.
   */
  async markSpawnedRowFailedOnPublishError(
    spawnedNodeExecutionId: string,
    reason: string,
  ): Promise<void> {
    try {
      await this.nodeExecutionRepository
        .createQueryBuilder()
        .update(NodeExecution)
        .set({
          status: NodeExecutionStatus.FAILED,
          error: { message: `Retry publish failed: ${reason}` },
          finishedAt: new Date(),
        })
        .where('id = :id', { id: spawnedNodeExecutionId })
        .andWhere('status = :status', { status: NodeExecutionStatus.RUNNING })
        .execute();
    } catch (err) {
      this.logger.error(
        `markSpawnedRowFailedOnPublishError: failed to close row ${spawnedNodeExecutionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * W6/W7/W13 — `_retryState` → `_resumeState` shape 복원 + replay initialAction
   * 도출. `applyRetryLastTurn` 의 orchestration 에서 분리한 순수 준비 단계.
   *
   * credential / context-binding 필드는 `_retryState` (DB 영속) 에 미동봉이므로
   * (spec §7.9 masking) node.config + context 에서 재유도한다 —
   * `processMultiTurnMessageInner` 가 state 에서 직접 읽는 필드들. operational
   * 필드는 `resolveRetryNodeConfig` 로 expression 을 best-effort 평가한 값을 쓰고
   * (#11), config echo 용 `rawConfig` 는 spec config-echo 정책상 raw 값을 유지한다.
   *
   * @returns resumeState (loop seed) + initialAction (실패 last turn replay;
   *   lastUserMessage 부재 시 undefined → replay 없이 wait loop 진입).
   *
   * @remarks IE 노드 확장 (PR-A2b) — `information_extractor` 고유 config 필드
   * (`outputSchema` / `examples` / `instructions` / `maxCollectionRetries`) 는
   * node.config 에서 재유도, runtime state(`partialResult` / `collectionRetryCount`)
   * 는 checkpoint 에서 복원한다. ai_agent 재구성에는 inert (기본값만 주입). spec §1.3
   * allow-list 합집합 — `buildResumeCheckpoint` 와 대칭 유지 필수.
   */
  // C-1 step2 — EngineDriver member (AI resume ↔ retry 공유 재구성기).
  public buildRetryReentryState(
    execution: Execution,
    node: Node,
    context: ExecutionContext,
    retryState: Record<string, unknown>,
    opts?: {
      resumeMode?: boolean;
      nodeExecutionId?: string;
      outOfScopePortConnected?: boolean;
    },
  ): {
    resumeState: Record<string, unknown>;
    initialAction: ContinuationPayload | undefined;
  } {
    // expiresAt 은 resume state 에 불필요. lastUserMessage/Source 는 replay 용.
    // schemaVersion 은 checkpoint 메타데이터 — 버전 검사는 호출 측(§7.5)이 하고
    // 여기서는 resumeState 본문에서 제외한다.
    const {
      expiresAt: _expiresAt,
      schemaVersion: _schemaVersion,
      lastUserMessage,
      lastUserMessageSource,
      approval,
      [RETRIED_NODE_EXECUTION_KEY]: _retriedNodeExecutionId,
      [RETRY_CALL_DEPTH_KEY]: _callDepth,
      ...resumeFields
    } = retryState as Record<string, unknown> & {
      expiresAt?: unknown;
      schemaVersion?: unknown;
      lastUserMessage?: unknown;
      lastUserMessageSource?: unknown;
      approval?: { approvalRequestId?: unknown };
    };
    void _expiresAt;
    void _schemaVersion;
    void _retriedNodeExecutionId;
    void _callDepth;

    const rawNodeConfig = node.config ?? {};
    const resolvedConfig = this.resolveRetryNodeConfig(
      execution,
      node,
      context,
    );
    const workspaceId =
      (context.variables?.__workspaceId as string | undefined) ?? '';
    const resumeState: Record<string, unknown> = {
      ...resumeFields,
      // 핵심 checkpoint 필드 방어적 기본값 — 구(舊)/부분 손상 checkpoint 가
      // 필드를 누락해도 undefined 가 downstream(loop)으로 새지 않게 정규화.
      // retry 모드(full `_retryState`)에서는 값이 이미 있어 no-op.
      messages: Array.isArray(resumeFields.messages)
        ? resumeFields.messages
        : [],
      turnCount:
        typeof resumeFields.turnCount === 'number' ? resumeFields.turnCount : 0,
      totalInputTokens:
        typeof resumeFields.totalInputTokens === 'number'
          ? resumeFields.totalInputTokens
          : 0,
      totalOutputTokens:
        typeof resumeFields.totalOutputTokens === 'number'
          ? resumeFields.totalOutputTokens
          : 0,
      totalThinkingTokens:
        typeof resumeFields.totalThinkingTokens === 'number'
          ? resumeFields.totalThinkingTokens
          : 0,
      toolCalls:
        typeof resumeFields.toolCalls === 'number' ? resumeFields.toolCalls : 0,
      executionId: execution.id,
      nodeId: node.id,
      // 회귀(#501) — context-binding 필드는 checkpoint allow-list(buildResumeCheckpoint)
      // 로 persist 에서 제거되므로 재개 시 재유도한다. `workflowId`/`nodeExecutionId` 가
      // 빠지면 resume 턴 provider-tool(cafe24/makeshop/mcp)의 usage-log 게이트
      // `if (ctx.nodeExecutionId && ctx.workflowId)` 가 false 가 돼 통합 사용 로그가
      // 조용히 누락된다(§4.6 활동 탭 공백). `nodeExecutionId` 는 노드 단위 값이라 context
      // 가 운반하지 않으므로 호출측(대기/재시도 NodeExecution row)이 opts 로 주입한다.
      // 동일 두 필드를 IE / ai_agent resume 핸들러가 llm_usage_log 의 workflow_id/
      // node_execution_id attribution 으로도 소비한다(data-flow/7-llm-usage §1.3).
      workflowId: execution.workflowId,
      nodeExecutionId: opts?.nodeExecutionId,
      workspaceId,
      // dry-run 재실행 여부도 context-binding 값이라 checkpoint 가 아니라
      // context.variables.__dryRun 에서 재유도한다. resume 턴 provider-tool 실행이
      // ProviderExecCtx.dryRun 으로 써서 MCP 도구를 실제로 부르지 않는다
      // ([재실행](CLE-EXEC-RERUN) 의 dry-run 절).
      dryRun: isDryRun(context),
      llmConfigId: resolvedConfig.llmConfigId,
      ...restoreTurnLimits(node.type, resolvedConfig),
      conditions: resolvedConfig.conditions ?? [],
      presentationTools: resolvedConfig.presentationTools ?? [],
      // 서버 목록과 표현식 여부 배열을 함께 다시 만든다. 목록이 없으면 노드 설정에서 첫 턴처럼 둘 다 다시 정하고
      // (사용자가 넣은 `fromExpression` 은 쓰지 않는다), 배열이 없는 옛 행은 항목 값을 배열로 옮긴다
      // (CLE-EXEC-STATE 「보존 예외 `_resumeCheckpoint`」). 위 `...resumeFields` 의 두 키를 덮어쓴다.
      ...restoreMcpServerOrigins(
        resumeFields.mcpServers,
        resumeFields.mcpServerFromExpression,
        rawNodeConfig.mcpServers,
        resolvedConfig.mcpServers,
      ),
      // 메모리 설정을 첫 턴과 같은 함수로 다시 만든다. 메모리 범위 키는 저장한 `memoryScopeKey` 를 쓴다.
      ...restoreMemorySettings(
        node.type,
        resumeFields,
        rawNodeConfig,
        resolvedConfig,
      ),
      // information_extractor config 필드 재유도 (node.config) + 고유 runtime
      // state 기본값 보강 (spec §1.3 합집합). ai_agent 재구성에는 inert —
      // ai_agent 핸들러가 읽지 않으며, IE 핸들러만 자기 필드를 소비한다.
      outputSchema: resolvedConfig.outputSchema ?? [],
      examples: resolvedConfig.examples ?? [],
      instructions: resolvedConfig.instructions ?? '',
      maxCollectionRetries: maxCollectionRetriesOf(resolvedConfig),
      partialResult: resumeFields.partialResult ?? {},
      collectionRetryCount:
        typeof resumeFields.collectionRetryCount === 'number'
          ? resumeFields.collectionRetryCount
          : 0,
      conversationThreadRef: context.conversationThread,
    };
    if (!('rawConfig' in resumeState)) {
      resumeState.rawConfig = Object.freeze({ ...rawNodeConfig });
    }
    prepareSopResumeState(
      node.type,
      resumeState,
      resolvedConfig,
      context,
      opts?.outOfScopePortConnected,
    );

    // 마지막 user message 를 replay 해 실패했던 LLM turn 을 재실행. lastUserMessage
    // 가 없으면 (옛 _retryState 호환) replay 없이 정상 wait loop 진입 — 그 경우
    // 사용자가 다음 메시지를 보내야 진행된다.
    const replayMessage =
      typeof lastUserMessage === 'string' ? lastUserMessage : undefined;
    const replaySource: ResumableMessageSource =
      lastUserMessageSource === 'form_submitted'
        ? 'form_submitted'
        : 'ai_message';
    let initialAction: ContinuationPayload | undefined;
    if (typeof approval?.approvalRequestId === 'string') {
      // 담당자의 결정을 반영하던 턴이 실패했다. 고객 메시지가 없고 결정은 저장된 요청에서 다시 읽는다.
      initialAction = {
        type: 'sop_approval',
        approvalRequestId: approval.approvalRequestId,
      };
    } else if (replayMessage !== undefined) {
      initialAction =
        replaySource === 'form_submitted'
          ? {
              type: 'form_submitted',
              formData: this.tryParseJson(replayMessage),
            }
          : { type: 'ai_message', message: replayMessage };
    }

    // resumeMode (§7.5 rehydration) 에서는 lastUserMessage 부재가 정상이다 —
    // 재개 시 도착한 continuation payload 를 firePayload 가 loop 로 전달하므로
    // replay 가 불필요. retry 재진입(`applyRetryLastTurn`)에서만 anomaly 로 warn.
    if (initialAction === undefined && !opts?.resumeMode) {
      this.logger.warn(
        `applyRetryLastTurn: _retryState has no lastUserMessage for ` +
          `execution=${execution.id} node=${node.id} — re-entering wait loop without replay ` +
          `(user must send a new message to proceed).`,
      );
    }

    return { resumeState, initialAction };
  }

  /**
   * `_resumeCheckpoint` 를 저장하고 재개할 수 있는 노드 타입인지. 노드 정의에 선언한 대화
   * 능력(`supportsConversation`)을 본다. 대화의 누적치와 턴별 기록을 엔진이 저장하는 노드라면
   * `ai-conversation-helpers.ts` 의 `CONVERSATION_META_NODE_TYPES` 에도 더한다.
   */
  // C-1 step2 — EngineDriver member (registry selector + orchestrator 공유 가드).
  public isCheckpointEligibleNodeType(t: string): boolean {
    return this.handlerRegistry.supportsConversation(t);
  }

  /**
   * §7.5 rehydration — in-memory `_resumeState` 에서 DB 영속용
   * `_resumeCheckpoint` 부분집합을 만든다. credential / context-binding 필드
   * (`llmConfigId` / `workspaceId` / `executionId` / `nodeId` / `workflowId` /
   * `presentationTools` / `conditions` / `maxTurns` / `maxToolCalls` /
   * `conversationThreadRef` / `rawConfig` 등) 는 **의도적으로 미동봉** — DB 영속
   * 이므로 credential 참조를 담지 않는다 (`AiAgentHandler.buildRetryState` 와
   * 동일 allow-list 정책; 재구성 시 `buildRetryReentryState` 가 node.config 에서
   * 재유도). `_retryState` 와 달리 `expiresAt`(TTL) / `lastUserMessage` 는 없다 —
   * 재개는 도착한 continuation payload 를 그대로 처리하며 장시간 idle 후에도
   * 가능 (waiting Execution 무기한 보존). 부재 시 graceful reset
   * (`RESUME_INCOMPATIBLE_STATE`).
   *
   * NOTE — allow-list 는 `AiAgentHandler.buildRetryState` 의 부분집합과 동기화
   * 유지. 새 비-credential resume 필드 추가 시 양쪽 모두 갱신.
   *
   * NOTE(IE 확장 — PR-A2b) — `partialResult` / `collectionRetryCount` 는 IE 멀티턴
   * 고유 runtime state. ai_agent `_resumeState` 에는 부재이므로 기본값(빈 객체/0)
   * 으로 inert. `buildRetryReentryState` 에서 대칭적으로 복원. allow-list 합집합
   * (spec §1.3). IE 핸들러 state shape 변경 시 양쪽 함수 모두 갱신.
   */
  // C-1 step2 — EngineDriver member (checkpoint 단일 소스, orchestrator 가 driver 경유).
  public buildResumeCheckpoint(
    resumeState: Record<string, unknown> | undefined,
  ): Record<string, unknown> | undefined {
    if (!resumeState || typeof resumeState !== 'object') return undefined;
    const s = resumeState;
    const pendingFormToolCall = s.pendingFormToolCall as
      Record<string, unknown> | undefined;
    // allow-list invariant — 아래 필드는 credential 을 담지 않는다: `ragSources`/
    // `mcpServers` 는 secret-ref 기반(평문 secret 미포함), `pendingFormToolCall`
    // 은 form schema, `messages` 는 이미 `output.result.messages` 로 평문 영속 중.
    // credential 참조(`llmConfigId` 등)는 미동봉하고 재개 시 node.config 에서 재유도.
    return {
      // 스키마 진화 대비 버전 stamp — 재개 시 미래 버전이면 graceful reset (§7.5).
      schemaVersion: CHECKPOINT_SCHEMA_VERSION,
      messages: s.messages ?? [],
      turnCount: s.turnCount ?? 0,
      totalInputTokens: s.totalInputTokens ?? 0,
      totalOutputTokens: s.totalOutputTokens ?? 0,
      totalThinkingTokens: s.totalThinkingTokens ?? 0,
      toolCalls: s.toolCalls ?? 0,
      model: s.model,
      temperature: s.temperature,
      maxTokens: s.maxTokens,
      knowledgeBases: s.knowledgeBases ?? [],
      ragTopK: s.ragTopK,
      ragThreshold: s.ragThreshold,
      ragSources: s.ragSources ?? [],
      mcpServers: s.mcpServers ?? [],
      // 서버 목록과 짝인 표현식 여부. 없으면 빈 배열이라 길이가 어긋나 모든 서버가 표현식으로 판정된다.
      mcpServerFromExpression: s.mcpServerFromExpression ?? [],
      // information_extractor 고유 runtime state (credential-free) — IE 멀티턴
      // 재개에 필요. ai_agent 의 _resumeState 에는 부재이므로 기본값(빈 객체/0)
      // 으로 inert. allow-list 합집합 정책 (spec §1.3).
      partialResult: s.partialResult ?? {},
      collectionRetryCount: s.collectionRetryCount ?? 0,
      // AI 에이전트가 앞 턴까지 모은 표시물. 다른 노드의 상태에는 없다.
      ...(Array.isArray(s.allPresentations)
        ? { allPresentations: s.allPresentations }
        : {}),
      ...(pendingFormToolCall ? { pendingFormToolCall } : {}),
      // SOP 에이전트 노드 고유 필드(체크포인트 형식은 `sopCheckpointFieldsOf`).
      ...sopCheckpointFieldsOf(s),
      // 이어받은 고객 메시지. SOP 에이전트와 AI 에이전트가 이어받았을 때만 있다(CLE-NODE-AGENT-CARRY 「출력과 상태」).
      ...carryStateFields(s),
      // 노드 설정에서 다시 만들 수 없는 메모리 상태(CLE-AI-MEMORY).
      ...memoryCheckpointFields(s),
    };
  }

  /**
   * #11 (followup) — retry 재진입 시 `node.config` 의 `{{ expression }}` 을
   * best-effort 로 평가해 `applyRetryLastTurn` 의 operational 필드 (llmConfigId /
   * maxTurns 등) 가 정상 dispatch 와 동일한 evaluated 값을 보도록 한다.
   *
   * 재진입 경로는 원본 nodeInput 을 영속하지 않으므로 (`_retryState` 최소화
   * 정책 — spec/conventions/node-output.md §4.2.1) `$input.*` 는 해소되지 않는다.
   * `$node` / `$var` / `$thread` / `$execution` / `$now` 는 rehydrated context
   * (`rehydrateContext` 가 upstream 출력을 seed) 에서 정상 해소된다.
   *
   * 평가 실패 시 raw config 로 안전 fallback — static config 회귀 없음.
   * **config echo (`rawConfig`) 는 본 메서드 결과가 아닌 raw 값을 유지해야 한다**
   * (spec/4-nodes/3-ai/1-ai-agent.md §config-echo: 항상 raw echo).
   */
  private resolveRetryNodeConfig(
    execution: Execution,
    node: Node,
    context: ExecutionContext,
  ): Record<string, unknown> {
    const rawConfig = node.config ?? {};
    try {
      // WARNING #4 수정: `findBy({ workflowId })` 로 전체 노드를 조회하던 것을
      // 이미 파라미터로 받은 `node` 한 건만 포함하는 Map 으로 교체.
      // `buildExpressionContext` 가 nodeMap 을 쓰는 목적은 `$node.<id>.output`
      // 참조 해소이며, 재진입 경로에서 upstream 노드의 outputData 는
      // `rehydrateContext` 가 `nodeOutputCache` 에 seed 한다.
      // 개별 노드 설정 expression(`$node`, `$var`, `$execution` 등) 해소에는
      // 현재 노드 하나로 충분하고, 대형 워크플로에서 수십~수백 row 조회 부작용을
      // 제거한다.
      const nodeMap = new Map([[node.id, node]]);
      const exprContext = this.expressionResolver.buildExpressionContext(
        // 재진입엔 원본 nodeInput 미영속 — `$input.*` 미해소 (documented limit).
        {},
        context,
        nodeMap,
        { startedAt: execution.startedAt?.toISOString?.() },
      );
      return this.expressionResolver.resolveConfig(
        rawConfig,
        exprContext,
        node.type,
      );
    } catch (err) {
      this.logger.warn(
        `applyRetryLastTurn: config expression 재평가 실패 — raw config 로 fallback ` +
          `(execution=${execution.id} node=${node.id}): ${
            err instanceof Error ? err.message : String(err)
          }`,
      );
      return rawConfig;
    }
  }

  /** retry replay 의 form_submitted action 용 — JSON 문자열이면 파싱, 아니면 그대로. */
  private tryParseJson(raw: string): Record<string, unknown> {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // not JSON — fall through.
    }
    return { __raw__: raw };
  }

  /**
   * Phase 2.5 — continuation publish 결과 → WS ack `queued` / `jobId` 매핑 helper.
   *
   * Phase 2 의 라우팅 원칙 (spec §7.4 "모든 진입점은 항상 BullMQ enqueue") 상
   * publish 가 정상 enqueue 되면 항상 `queued: true`. jobId 가 null 이면 Redis
   * 장애 등으로 enqueue 자체가 실패한 케이스 — caller (WS gateway / REST
   * controller) 는 이 경우 `success: false` 로 ack 한 뒤 client 재시도 유도.
   */
  private static buildPublishResult(
    jobId: string | null,
  ): ContinuationPublishResult {
    if (jobId === null) {
      // spec §7.4 publish 측 실패 — Redis 장애. queued 값은 의미 없음 (enqueue
      // 자체가 실패). caller 가 throw 로 다루도록 jobId=null + queued=false 반환.
      return { queued: false, jobId: null };
    }
    return { queued: true, jobId };
  }

  /**
   * Phase 2 (workflow-resumable-execution) — publisher 측 책임.
   * `execution_id + status='waiting_for_input'` 으로 NodeExecution 을 lookup.
   *
   * spec/5-system/4-execution-engine.md §7.5.1 — 변경 2.3. 아래 세 케이스는 BullMQ
   * enqueue 를 시도하지 않고 `INVALID_EXECUTION_STATE` 로 즉시 거부한다
   * ([InvalidExecutionStateError]). caller (continueExecution 등) 가 이를 동기 surface
   * 하므로, 옛 fallback sentinel (`__no_node_exec__`) publish → worker
   * `RESUME_CHECKPOINT_MISSING` (1-2초 지연) 경로를 타지 않는다.
   *
   * - 0건 — Execution 이 다른 상태(running / completed / cancelled / failed)거나
   *   nodeId 미일치.
   * - 2건 이상 — invariant 위반 (정상은 1건). race 또는 데이터 손상 의심. warn 후 거부.
   * - 표면(interactionType) 불일치 — 대기 노드가 노출한 인터랙션 표면이 도착 명령을
   *   받지 않는다. {@link assertCommandMatchesWaitingSurface} 참조.
   *
   * DB lookup 자체의 infra 실패는 `INVALID_EXECUTION_STATE` 가 아닌 원본 에러로
   * 재던져 caller (WS handler: 일반 실패 ack / REST: 500) 가 재시도하도록 한다.
   *
   * **쿼리 형태**: 대기 행 + 노드 타입 + 표면 판정에 필요한 `interactionType` **문자열
   * 하나**만 단일 JOIN 쿼리로 가져온다. `output_data` JSONB 컬럼 전체를 싣지 않는 것이
   * 중요하다 — AI 멀티턴 대기 행의 `output_data._resumeCheckpoint.messages` 는 turn 마다
   * 누적되므로, 본 chokepoint(모든 인터랙션 명령이 통과)가 그 blob 을 매번 읽으면 대화
   * 길이에 비례해 비용이 커진다.
   *
   * @param expectedCommand 도착 명령의 continuation payload type. 대기 표면과의
   *        적합성 검증에만 쓰인다 (`cancel` / `retry_last_turn` 은 표면 무관이라
   *        본 resolver 를 거치지 않는다).
   * @param expectedNodeId (optional) 명령이 지정한 대상 nodeId. 지정 시 실제 대기
   *        노드의 nodeId 와 일치해야 하며, 불일치면 `InvalidExecutionStateError`
   *        (§7.5.1 "nodeId 미일치"). 전달 진입점: 외부 EIA `/interact`(항상), WS
   *        `submit_message`/`click_button`/`end_conversation`(제공 시, F-6). `in_process_trusted`
   *        (chat-channel)는 **scope 단위** 면제라 전달하지 않아 본 검사를 건너뛴다 (§7.5.1 exemption).
   */
  private async resolveWaitingNodeExecutionId(
    executionId: string,
    expectedCommand: WaitingSurfaceCommand,
    expectedNodeId?: string,
  ): Promise<string> {
    let rows: WaitingNodeRow[];
    try {
      rows = await this.nodeExecutionRepository
        .createQueryBuilder('ne')
        .innerJoin('ne.node', 'n')
        .select('ne.id', 'id')
        .addSelect('ne.node_id', 'nodeId')
        .addSelect('n.type', 'nodeType')
        // 표면 판정에 필요한 두 raw 값만 투영한다 (`output_data` blob 전체 미포함).
        // precedence(meta 우선)·string-guard 는 `coalesceInteractionType` 이 소유하므로,
        // 여기서는 COALESCE 로 규칙을 재현하지 않고 두 경로를 그대로 뽑아 넘긴다.
        .addSelect(
          `ne.output_data -> 'meta' ->> 'interactionType'`,
          'metaInteractionType',
        )
        .addSelect(
          `ne.output_data ->> 'interactionType'`,
          'flatInteractionType',
        )
        .where('ne.execution_id = :executionId', { executionId })
        .andWhere('ne.status = :status', {
          status: NodeExecutionStatus.WAITING_FOR_INPUT,
        })
        .orderBy('ne.started_at', 'DESC')
        .getRawMany<WaitingNodeRow>();
    } catch (err) {
      this.logger.error(
        `resolveWaitingNodeExecutionId DB lookup 실패 — execution=${executionId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      throw err instanceof Error ? err : new Error(String(err));
    }

    if (rows.length === 0) {
      // 정상적인 client 에러 (execution 이 대기 상태가 아님). 진단용 상세는 서버
      // 로그에만 남기고 (review W-5) client 응답에는 고정 메시지만 surface.
      this.logger.debug(
        `resolveWaitingNodeExecutionId — execution=${executionId} 에 WAITING_FOR_INPUT NodeExecution 없음 — INVALID_EXECUTION_STATE.`,
      );
      throw new InvalidExecutionStateError(
        `no WAITING_FOR_INPUT NodeExecution for execution=${executionId}`,
      );
    }
    if (rows.length > 1) {
      this.logger.warn(
        `resolveWaitingNodeExecutionId — execution=${executionId} 에 WAITING_FOR_INPUT NodeExecution 이 ${rows.length} 건 (정상은 1). invariant 위반 — INVALID_EXECUTION_STATE 거부.`,
      );
      throw new InvalidExecutionStateError(
        `multiple (${rows.length}) WAITING_FOR_INPUT NodeExecutions for execution=${executionId} (invariant violation)`,
      );
    }
    // [spec §7.5.1] nodeId 미일치 거부 — caller 가 대상 nodeId 를 지정하면(외부 EIA
    // `/interact`) 실제 대기 노드와 일치해야 한다. stale/오지정 nodeId 제출을
    // 현재 대기 노드로 오적용하지 않고 동기 거부한다(§5.1 STATE_MISMATCH "다른 nodeId").
    // in_process_trusted(chat-channel)는 expectedNodeId 미전달 → 이 검사 건너뜀 (exemption).
    if (expectedNodeId !== undefined && rows[0].nodeId !== expectedNodeId) {
      this.logger.debug(
        `resolveWaitingNodeExecutionId — execution=${executionId} 의 대기 노드=${rows[0].nodeId} 이지만 명령 nodeId=${expectedNodeId} 불일치 — INVALID_EXECUTION_STATE 거부.`,
      );
      throw new InvalidExecutionStateError(
        `command nodeId=${expectedNodeId} does not match waiting node=${rows[0].nodeId} for execution=${executionId}`,
      );
    }
    this.assertCommandMatchesWaitingSurface(
      executionId,
      rows[0],
      expectedCommand,
    );
    return rows[0].id;
  }

  /**
   * [spec §7.5.1] 대기 노드 표면 ↔ 도착 명령 적합성 검증 (publisher 사전 검증).
   *
   * 표면 판정은 `dispatchResumeTurn` / `dispatchParkEntry` 의 selects 술어를
   * `resolveWaitingSurface` 로 미러링한다 (form 은 정적 handler metadata, buttons/ai 는
   * 영속된 interactionType). publisher 가 "worker 가 실제로 고를 처리기" 를 예측해야
   * 오처리를 사전에 막을 수 있기 때문이다. 단 `resumeTurnRegistry` 의 ai 분기가 추가로
   * 요구하는 `hasResumeCheckpoint` / `isCheckpointEligibleNodeType` 조건은 재현하지
   * 않는다 — 그 둘은 publisher 가 알 수 없는 worker-시점 상태이고, 불일치 시 worker 가
   * 기존대로 `RESUME_CHECKPOINT_MISSING` / `RESUME_INCOMPATIBLE_STATE` 로 처리한다.
   *
   * **fail-closed** — 표면 판정 불가 시에도 거부한다. 그 행은 `dispatchResumeTurn` 도
   * 매칭 처리기를 못 찾아 `RESUME_CHECKPOINT_MISSING` 으로 실패하므로(단, `form` 은
   * 정적 metadata 로 항상 판정되므로 여기 도달하지 않는다), publish 전 동기 거부가
   * execution 을 waiting 으로 보존해 복구 가능성이 높다. (§7.5 rehydration 의
   * `RESUME_*` fail-fast 와 동일 방향 — 자매 게이트 `dispatchResumeTurn` 도 fail-closed.)
   *
   * client 응답에는 `InvalidExecutionStateError` 의 고정 메시지만 나가고, 대기 노드의
   * 실제 표면·nodeId 는 `serverDetail`(서버 로그 전용)에만 남는다 (§7.5.2).
   */
  private assertCommandMatchesWaitingSurface(
    executionId: string,
    row: WaitingNodeRow,
    expectedCommand: WaitingSurfaceCommand,
  ): void {
    const meta = this.handlerRegistry.getMetadata(row.nodeType);
    const surface = resolveWaitingSurface({
      blockingInteraction:
        meta.kind === 'blocking' ? meta.interaction : undefined,
      interactionType: coalesceInteractionType(
        row.metaInteractionType,
        row.flatInteractionType,
      ),
    });
    if (!surface) {
      this.logger.warn(
        `assertCommandMatchesWaitingSurface — execution=${executionId} node=${row.nodeId} (type=${row.nodeType}) 의 대기 표면을 판정할 수 없음 (interactionType 부재). INVALID_EXECUTION_STATE 거부.`,
      );
      throw new InvalidExecutionStateError(
        `cannot resolve waiting surface for node=${row.nodeId} (type=${row.nodeType}) of execution=${executionId}`,
      );
    }
    if (!isCommandAllowedOnSurface(surface, expectedCommand)) {
      this.logger.debug(
        `assertCommandMatchesWaitingSurface — execution=${executionId} 는 '${surface}' 표면에서 대기 중이라 '${expectedCommand}' 를 받지 않는다. INVALID_EXECUTION_STATE 거부.`,
      );
      throw new InvalidExecutionStateError(
        `command '${expectedCommand}' is not allowed while waiting on a '${surface}' interaction (execution=${executionId}, node=${row.nodeId})`,
      );
    }
  }

  /**
   * 대기하려는 노드가 입력을 기다릴 수 없는 자리에 있으면 던진다. 결과를 기다리는 자식 실행을 먼저 본다. 본문 · 분기의
   * 에러 처리 정책이 이 끝을 바꾸지 못한다(CLE-EXEC-AWAIT). 호출부의 `catch` 가 자식 실행의 신호면 노드 행을 `skipped` 로
   * 닫고, 본문 · 분기의 에러면 에러 정책으로 마감한다.
   */
  private assertInputWaitAllowed(
    node: Node,
    context: ExecutionContext,
    inputWaitForbiddenBy: InputWaitForbiddenBy | undefined,
  ): void {
    if (context._calledForResult) throw new CalledExecutionInputWaitSignal();
    if (inputWaitForbiddenBy) {
      throw forbiddenInputWaitError(node, inputWaitForbiddenBy);
    }
  }

  /**
   * 단일 노드의 핸들러를 실행하고 결과를 컨텍스트 / DB / WS 로 전파한다.
   *
   * 책임 (`runExecution` / `executeInline` / `executeContainerBody` 가 호출):
   *
   *  1. NodeExecution 생성 (RUNNING) + `NODE_STARTED` emit
   *  2. 노드 config 의 expression 평가 → resolvedConfig
   *  3. handler.validate (필요 시) — INVALID_NODE_CONFIG throw
   *  4. handler.execute(input, resolvedConfig, context) 를 retry 정책과 함께 호출
   *  5. 반환값을 `adaptHandlerReturn` 으로 canonical NodeHandlerOutput 정규화
   *     (credential 자동 마스킹 — INFO #5)
   *  6. nodeOutputCache / structuredOutputCache 갱신, NodeExecution finalize,
   *     `NODE_COMPLETED` emit
   *  7. error 시 ErrorPolicyHandler 위임 → SKIP / FAIL / STOP_WORKFLOW
   *
   * @param executionId    부모 Execution UUID (NodeExecution 귀속, WS 채널)
   * @param node           실행할 노드 entity (type, config, label, category)
   * @param nodeInput      gatherNodeInput 으로 수집된 입력 (이전 노드 출력 합집합)
   * @param context        ExecutionContext — variables / nodeOutputCache / itemContext / ...
   * @param executedNodes  본 실행에서 이미 완료된 노드 id 집합 (중복 실행 차단)
   * @param nodeMap        $node expression 해석용 (target workflow 한정)
   * @param executionMeta  startedAt / mode (replay / live)
   * @param outgoingEdgeMap 노드의 outgoing edge 맵. spec/5-system/3-error-handling.md
   *   §3.2 의 "error 포트 연결 여부" 판정에 쓴다 — 핸들러가 `port: 'error'` 로
   *   라우팅했는데 연결된 error 엣지가 없으면 ERROR_PORT_FALLBACK 으로 Stop
   *   Workflow. **required** — 모든 호출 경로(main loop / rehydrate / container /
   *   parallel)가 자기 그래프 맵을 전달해 fallback 판정이 침묵하지 않도록 강제한다.
   *
   * blocking 노드 (form/buttons/ai_conversation) 의 waiting 진입은 본 메서드가
   * 아니라 호출 측 (waitForFormSubmission / waitForButtonInteraction /
   * waitForAiConversation) 가 별도로 다룬다.
   *
   * @param options.completeAfterDispatch 바로 뒤에 `dispatchByNodeKind` 를 부르는
   *   {@link executeAndDispatchNode} 만 켠다(CLE-T-JQHZ99). 켜면 엔진 덮어쓰기를 받는 노드(Loop · ForEach · Map, Parallel 실행 경로가 켜진
   *   Parallel)는 핸들러가 성공해도 행을 COMPLETED 로 저장하지 않고 `execution.node.completed`
   *   도 보내지 않는다. 열린 행을 돌려주고, 받은 실행 경로가 본문이 끝난 뒤 완료 출력과 노드
   *   전체 실행 시간으로 마감한다(CLE-T-JXD0W5). 단일 노드 실행처럼 본문을 돌리지 않는 경로는
   *   끄고 핸들러 반환값으로 마감한다.
   * @returns 열어 둔 노드 실행 행. 열어 두지 않았으면 `undefined`.
   */
  private async executeNode(
    executionId: string,
    node: Node,
    nodeInput: unknown,
    context: ExecutionContext,
    executedNodes: Set<string>,
    nodeMap: Map<string, Node> | undefined,
    executionMeta: { startedAt?: string; mode?: string } | undefined,
    outgoingEdgeMap: Map<string, GraphEdge[]>,
    options?: {
      completeAfterDispatch?: boolean;
      inputWaitForbiddenBy?: InputWaitForbiddenBy;
      endsBodyOnInputWait?: boolean;
    },
  ): Promise<DeferredNodeCompletion | undefined> {
    let pendingCompletion: DeferredNodeCompletion | undefined;
    // §3.2 — error 포트 라우팅 + error 엣지 미연결 시 finally 이후 던질 sentinel.
    let errorPortFallbackMessage: string | null = null;
    const nodeExecution = await this.createNodeExecution(
      executionId,
      node.id,
      NodeExecutionStatus.RUNNING,
      context.parentNodeExecutionId,
      nodeInput,
    );
    await this.eventEmitter.emitNode(
      executionId,
      node.id,
      NodeEventType.NODE_STARTED,
      {
        // Surface the DB row id so the frontend can distinguish iterations of
        // the same body node — without this, multiple runs of the same nodeId
        // collapse into one entry in the run-results timeline.
        nodeExecutionId: nodeExecution.id,
        // Sub-Workflow grouping: when the node runs inside an inline
        // Sub-Workflow, the frontend uses this to nest it under the
        // invoking Sub-Workflow row as a card child.
        parentNodeExecutionId: context.parentNodeExecutionId,
        status: NodeExecutionStatus.RUNNING,
        nodeType: node.type,
        nodeLabel: node.label ?? node.type,
        // Resolved predecessor input — included so the frontend can show
        // input data on the detail panel without a separate REST refetch.
        input: nodeInput,
        startedAt: nodeExecution.startedAt?.toISOString?.(),
      },
    );

    try {
      // Phase 1.2 — Graceful Shutdown 추적. SIGTERM 수신 시 본 in-flight
      // 등록이 ShutdownStateService 의 drain wait + SERVER_INTERRUPTED 마킹
      // 대상이 된다. try 첫 줄에 배치해야 emitNode throw 후에도 finally 의
      // unregisterInFlight 가 보장됨 (W-1 fix — SUMMARY#W-1).
      this.shutdownState.registerInFlight(nodeExecution.id, executionId);

      // Get handler — wrapped 전체가 finally 의 unregisterInFlight 보장 대상.
      const handler = this.handlerRegistry.get(node.type);

      // 입력을 기다릴 수 없는 자리면 종류만 보고 대기를 알 수 있는 노드는 핸들러를 부르기 전에 막는다. 나머지는 아래에서
      // 핸들러가 돌려준 `status` 를 본다.
      const inputWaitForbiddenBy = options?.inputWaitForbiddenBy;
      if (
        (context._calledForResult || inputWaitForbiddenBy) &&
        this.handlerRegistry.getMetadata(node.type).kind === 'blocking'
      ) {
        this.assertInputWaitAllowed(node, context, inputWaitForbiddenBy);
      }

      // Validate config
      const validationResult = handler.validate(node.config);
      if (!validationResult.valid) {
        // AI 노드의 'no-llm-provider' 규칙은 schema-level 에서 워크스페이스
        // 컨텍스트를 알 수 없어 항상 발사된다. 프론트엔드 캔버스가
        // hasDefaultLlmConfig 으로 경고를 억제하는 것과 동일한 의미를
        // 실행 시점에 부여하기 위해 워크스페이스에 기본 LLM 이 등록돼 있다면
        // 이 메시지만 필터링한다. 다른 종류의 에러가 함께 있으면 그대로 throw.
        const filteredErrors = await this.filterAiNoLlmProviderError(
          node.type,
          validationResult.errors,
          context,
        );
        if (filteredErrors.length > 0) {
          // noinspection ExceptionCaughtLocallyJS — intentional: delegates to the catch block's error policy handler
          throw new Error(`INVALID_NODE_CONFIG: ${filteredErrors.join(', ')}`);
        }
      }

      // Resolve expressions in config
      let resolvedConfig: Record<string, unknown>;
      let exprContextForNode: Record<string, unknown> | undefined;
      if (nodeMap) {
        const exprContext = this.expressionResolver.buildExpressionContext(
          nodeInput,
          context,
          nodeMap,
          executionMeta,
        );

        // For template nodes, spread input data as root-level variables
        // so that {{ name }} works in addition to {{ $input.name }}.
        // This must run after buildExpressionContext() which populates
        // the built-in $-prefixed variables that take precedence.
        if (
          node.type === NODE_TYPES.TEMPLATE &&
          typeof nodeInput === 'object' &&
          nodeInput !== null &&
          !Array.isArray(nodeInput)
        ) {
          for (const [key, value] of Object.entries(
            nodeInput as Record<string, unknown>,
          )) {
            if (!Object.hasOwn(exprContext, key)) {
              exprContext[key] = value;
            }
          }
        }

        resolvedConfig = this.expressionResolver.resolveConfig(
          node.config,
          exprContext,
          node.type,
        );

        exprContextForNode = exprContext;
      } else {
        resolvedConfig = node.config;
      }

      // INFO #7 — 3개로 분리돼 있던 nodeContext 스프레드를 단일 spread 로 병합
      // (중간 객체 2개 생성 제거).
      //
      // 포함되는 필드:
      // - `expressionContext` — 핸들러가 per-item 평가를 다시 수행할 때 사용 (Table 등)
      // - `rawConfig` — ENG-RC-* / CONVENTIONS Principle 7. 핸들러가 NodeHandlerOutput.config
      //   echo 시 사용할 **원본(pre-evaluation) config**. shallow `Object.freeze` 로
      //   top-level mutation 차단 (중첩 객체는 read-only 로 다루어야 함; 필요 시
      //   structuredClone 복제). spec: 4-execution-engine.md §5.5 / §6.1
      // - `nodeId` / `nodeExecutionId` — 핸들러가 부수효과를 행/노드에 귀속 (IntegrationUsageLog,
      //   AI Agent tool_call_* WS 이벤트 키 등)
      const nodeContext: ExecutionContext = {
        ...context,
        ...(exprContextForNode
          ? { expressionContext: exprContextForNode }
          : {}),
        rawConfig: Object.freeze({ ...(node.config ?? {}) }),
        nodeId: node.id,
        nodeExecutionId: nodeExecution.id,
        nodeLabel: node.label ?? '',
        nodeType: node.type,
        ...sopEntryContextFields(node.type, context),
        ...outOfScopePortFields(node, outgoingEdgeMap),
      };

      // Execute with potential retry
      const output = await this.executeWithRetry(
        handler,
        nodeInput,
        resolvedConfig,
        nodeContext,
        node,
        nodeExecution,
      );

      // Normalize handler return into the unified NodeHandlerOutput shape.
      // Structured cache powers `$node[X].config/.output/.meta/.port/.status`
      // expressions; the flat cache preserves pre-migration engine internals.
      const adapted = adaptHandlerReturn(output);
      // Check if this is a blocking node (waiting_for_input).
      const isBlocking =
        output &&
        typeof output === 'object' &&
        (output as Record<string, unknown>).status === 'waiting_for_input';
      // 대기 출력을 캐시와 행에 남기기 전에 막는다.
      if (isBlocking) {
        this.assertInputWaitAllowed(node, context, inputWaitForbiddenBy);
      }
      if (isBlocking && options?.endsBodyOnInputWait) {
        // noinspection ExceptionCaughtLocallyJS — 아래 catch 가 행을 `skipped` 로 닫는다.
        throw new BackgroundBodyInputWaitSignal(node.label ?? node.type);
      }
      // Echo channel (structured.config = raw per Principle 7) and engine-
      // side action-parameter channel are now separated. Container paths
      // (runContainer/runParallel) read the evaluated snapshot from this
      // cache instead of `structured.config`, which would otherwise be raw
      // `{{...}}` and Number()/typeof checks would fail (Loop count → NaN,
      // Parallel branchCount → silent default).
      this.contextService.setEngineResolvedConfig(
        this.contextKeyOf(context),
        node.id,
        resolvedConfig,
      );
      // 재개한 서브 워크플로우 실패도 같은 메서드로 넣는다(`routeCalledFrameFailure`).
      const finalOutput = this.commitAdaptedHandlerOutput(
        context,
        node.id,
        adapted,
        executedNodes,
      );

      // For a blocking node, defer NODE_COMPLETED — it will be emitted after user
      // interaction. Emitting it now would cause the frontend to mark the node as
      // done before the WAITING_FOR_INPUT event arrives.
      if (!isBlocking && this.isErrorPortRouted(finalOutput)) {
        // spec/5-system/3-error-handling.md §3.2 — 핸들러가 런타임 실패를
        // `port: 'error'` 로 라우팅한 경우. D4 결정(2026-05-17) 이후 Integration·
        // LLM·Code·Workflow 노드 8종은 throw 대신 이 경로로 실패를 surface 하므로,
        // 엔진이 COMPLETED 로 오인하지 않도록 FAILED 로 finalize 한다. error 엣지
        // 미연결이면 폴백 메시지를 돌려받아 finally 이후 throw (Stop Workflow).
        errorPortFallbackMessage = await this.finalizeErrorPortNode(
          executionId,
          node,
          nodeExecution,
          context.parentNodeExecutionId,
          withCallDepth(output, context),
          finalOutput,
          outgoingEdgeMap,
        );
      } else if (
        !isBlocking &&
        options?.completeAfterDispatch === true &&
        this.completesAfterEngineOverride(node.type)
      ) {
        // CLE-T-JXD0W5 — 엔진 덮어쓰기를 받는 노드는 본문이 끝나야 완료 출력과 끝 시각이
        // 정해진다. 행을 RUNNING 으로 두고 `dispatchByNodeKind` 가 받은 실행 경로에 넘긴다.
        pendingCompletion = {
          nodeExecution,
          handlerOutput: (output as Record<string, unknown>) ?? {},
        };
      } else if (!isBlocking) {
        await this.markNodeCompleted(
          executionId,
          node,
          nodeExecution,
          context,
          (output as Record<string, unknown>) ?? {},
        );
        // presentation 노드(carousel/table/chart/template)가 버튼 없이 자동 진행 완료하면,
        // EIA SSE 표면(웹채팅 위젯 등)이 렌더할 수 있도록 execution-level `execution.message` 를
        // 발행한다. node.completed 는 모든 비차단 노드에 대한 firehose 라 EIA 표면이 직접 구독하지
        // 않으며(내부 라이프사이클 누출), chat-channel 은 node.completed 를 별도 픽업하므로 본
        // 이벤트로 인한 중복 발화가 없다. presentations envelope `{config, output}` 은 위젯
        // classifyPresentation 입력 계약과 동일(AI render_* presentations 와 같은 렌더 경로).
        // spec: spec/5-system/14-external-interaction-api.md §5.2.
        if (PRESENTATION_NODE_TYPES.has(node.type)) {
          await this.eventEmitter.emitExecution(
            executionId,
            ExecutionEventType.EXECUTION_MESSAGE,
            {
              nodeId: node.id,
              nodeType: node.type,
              presentations: [
                { config: adapted.config, output: adapted.output },
              ],
            },
          );
        }
      } else {
        // Save output for blocking nodes (waitForButtonInteraction will update status)
        nodeExecution.outputData = (output as Record<string, unknown>) ?? {};
        await this.nodeExecutionRepository.save(nodeExecution);
      }

      // Update execution path — serialized per execution to tolerate
      // ParallelExecutor branches finishing concurrently.
      await this.appendExecutionPath(executionId, node.id);
    } catch (err: unknown) {
      // 아래 에러 정책 분기가 행을 직접 마감하므로 열어 둔 행을 넘기지 않는다.
      pendingCompletion = undefined;
      // [노드 취소] 규칙 23 — 서버 쪽 중단(안전 종료 · 시간 한도)은 아래 취소 분류(규칙 18 · 19)보다 먼저
      // 본다. 노드 실행을 `cancelled` 가 아니라 `failed` + 코드로 마감하고 에러 처리 정책은 쓰지 않는다.
      const interruption = this.resolveServerInterruption(
        err,
        context.abortSignal,
      );
      if (interruption) {
        await this.markNodeRowFailed(
          executionId,
          node,
          nodeExecution,
          interruption,
        );
        throw interruption;
      }
      // spec/conventions/node-cancellation.md §5.1 — abortSignal 로 노드 외부 I/O
      // 가 중단된 경우(AbortError)는 실패가 아니라 취소다. errorPolicy 와 무관하게
      // NodeExecution.status=cancelled 로 기록하고 NODE_CANCELLED 이벤트를 발행한 뒤
      // abort 를 그대로 re-throw 해 생산자(ParallelExecutor cancel-others-on-fail
      // aggregation 등)가 워크플로 흐름을 마감하게 한다 (§5.2). 타임라인이 running
      // 에 영구 잔류하지 않도록 terminal 이벤트를 반드시 발행한다.
      if (isAbortError(err)) {
        // spec/conventions/node-cancellation.md §5.1 — `output.error` 봉투 형식:
        // `{ code: 'AbortError', message }` (node-output.md Principle 3.2 와 동형).
        await this.markNodeCancelled(
          nodeExecution,
          node,
          context,
          executionId,
          {
            code: 'AbortError',
            message: err.message,
          },
        );
        throw err;
      }

      // exec-park D6 — 중첩 Workflow 노드의 executeInline 이 sub-workflow blocking
      // park 으로 `ParkReleaseSignal` 을 throw 한 경우. 노드 실패가 아니라 park 신호
      // 이므로 error-policy(skip/use_default/fail)를 적용하지 않고 그대로 re-throw 해
      // 상위(runExecution/runNodeDispatchLoop)가 세그먼트를 종료하게 한다. 이 invoker
      // Workflow 노드의 NodeExecution 은 RUNNING 으로 잔류하고(COMPLETED 안 됨),
      // 재개 시 `driveCallStackResume` 가 executeNode 우회로 frame 을 재진입한다.
      if (err instanceof ParkReleaseSignal) {
        throw err;
      }

      // Background 본문과 결과를 기다리는 자식 실행은 입력을 기다리지 않고 여기서 끝난다. 대기 노드가 던진 신호가 호출
      // Workflow 노드들을 차례로 지나 올라가므로 노드마다 자기 행을 닫는다. 재개해서 이 행을 마감할 경로가 없어 park 처럼
      // 두면 안 된다.
      if (err instanceof InputWaitEndSignal) {
        await this.markNodeSkippedByInputWait(
          nodeExecution,
          node,
          context,
          executionId,
          err,
        );
        throw err;
      }

      // ai-review W15 (2026-07-26) — W9(runContainer)와 동형 결함: 이 generic
      // catch 는 instanceof 분기 없이 errorPolicy(기본 stop_workflow)를 적용해
      // NodeExecution 을 FAILED 로 영속하고 executionId 를 포함한 내부 message 를
      // 실어 NODE_FAILED 를 WS 로 방출한다. Sub-Workflow(workflow) 노드의
      // executeInline 이 §2.3 가드로 관측한 `ExecutionCancelledError` 도 이 catch
      // 로 떨어지므로, ParkReleaseSignal 과 대칭으로 FAILED 마킹/NODE_FAILED emit
      // 이전에 우회 재throw 한다.
      // ai-review 4R (side_effect) — 단, `ParkReleaseSignal` 처럼 **아무것도 하지 않고**
      // 재throw 하면 안 된다. park 은 나중에 재개돼 누군가 이 row 를 마감하지만 취소는
      // 재개되지 않고, `finalizeCancelledExecution` 은 top-level Execution 만 갱신하므로
      // 이 NodeExecution 이 `running`/`finishedAt=null` 로 **영구 잔류**한다(프론트 타임라인
      // 이 영원히 spinner). 같은 catch 의 `isAbortError` 분기가 지키는 "terminal 이벤트를
      // 반드시 발행한다" 불변식을 동일하게 지킨다 — 다만 `error` 봉투에는 내부 message
      // (executionId 포함)를 싣지 않는다(W15 의 노출 차단 취지 유지).
      if (err instanceof ExecutionCancelledError) {
        // `errorEnvelope` 를 넘기지 않는다 — 이 sentinel 의 message 에는 executionId 가
        // 들어 있어 client 로 나가면 안 된다(W15/W19). 그것이 위 `isAbortError` 분기와
        // 다른 **유일한** 차이다.
        await this.markNodeCancelled(nodeExecution, node, context, executionId);
        throw err;
      }

      // Apply error policy
      const errorPolicyConfig = this.getErrorPolicyConfig(node);
      const result = this.errorPolicyHandler.handleError(
        err instanceof Error ? err : new Error(String(err)),
        errorPolicyConfig,
        nodeExecution.retryCount,
      );

      switch (result.action) {
        case 'skip':
          this.clearNodeOutput(context, node.id);
          nodeExecution.status = NodeExecutionStatus.SKIPPED;
          nodeExecution.error = {
            message: err instanceof Error ? err.message : String(err),
          };
          nodeExecution.finishedAt = new Date();
          nodeExecution.durationMs =
            nodeExecution.finishedAt.getTime() -
            nodeExecution.startedAt.getTime();
          await this.nodeExecutionRepository.save(nodeExecution);
          await this.eventEmitter.emitNode(
            executionId,
            node.id,
            NodeEventType.NODE_SKIPPED,
            {
              nodeExecutionId: nodeExecution.id,
              parentNodeExecutionId: context.parentNodeExecutionId,
              status: NodeExecutionStatus.SKIPPED,
              nodeType: node.type,
              nodeLabel: node.label ?? node.type,
              error: nodeExecution.error.message,
              input: nodeExecution.inputData,
              startedAt: nodeExecution.startedAt?.toISOString?.(),
              finishedAt: nodeExecution.finishedAt?.toISOString?.(),
            },
          );
          executedNodes.add(node.id);
          break;

        case 'use_default':
          this.commitNodeOutput(
            context,
            node.id,
            defaultOutputCaches(result.output),
          );
          // 원래 에러를 행에 남긴다. 완료인데 에러가 있는 행이 「기본 출력을 쓴 노드」다. 화면의 경고 표시와 재개할 때의
          // 복원(`restoreRow`)이 이것으로 가른다.
          nodeExecution.error = {
            message: err instanceof Error ? err.message : String(err),
          };
          await this.markNodeCompleted(
            executionId,
            node,
            nodeExecution,
            context,
            (result.output as Record<string, unknown>) ?? {},
          );
          executedNodes.add(node.id);
          break;

        case 'route_error': {
          // 핸들러가 throw 한 실패도 `port: 'error'` 출력과 같이 error 포트를 고른다
          // (NERV Task CLE-T-0R8F99). 고른 포트가 없으면 출력 연결선이 포트와
          // 상관없이 모두 열려 정상 경로의 다음 노드까지 실행된다. 노드 마감 ·
          // NODE_FAILED · error 연결선이 없을 때의 ERROR_PORT_FALLBACK 은 port 경로와
          // 같은 finalizeErrorPortNode 가 맡는다.
          const routedOutput = {
            ...(result.output as Record<string, unknown>),
            _selectedPort: RESERVED_ERROR_PORT_ID,
          };
          // 라우팅 표지는 평면 캐시에만 둔다. `$node[X].output` 은 에러 데이터 그대로다.
          this.commitNodeOutput(context, node.id, {
            flat: routedOutput,
            structured: {
              config: {},
              output: result.output,
              port: RESERVED_ERROR_PORT_ID,
            },
          });
          executedNodes.add(node.id);
          errorPortFallbackMessage = await this.finalizeErrorPortNode(
            executionId,
            node,
            nodeExecution,
            context.parentNodeExecutionId,
            result.output,
            routedOutput,
            outgoingEdgeMap,
          );
          break;
        }

        case 'stop':
        default:
          nodeExecution.status = NodeExecutionStatus.FAILED;
          nodeExecution.error = {
            message: err instanceof Error ? err.message : String(err),
          };
          nodeExecution.finishedAt = new Date();
          nodeExecution.durationMs =
            nodeExecution.finishedAt.getTime() -
            nodeExecution.startedAt.getTime();
          await this.nodeExecutionRepository.save(nodeExecution);
          await this.eventEmitter.emitNode(
            executionId,
            node.id,
            NodeEventType.NODE_FAILED,
            {
              nodeExecutionId: nodeExecution.id,
              parentNodeExecutionId: context.parentNodeExecutionId,
              status: NodeExecutionStatus.FAILED,
              error: err instanceof Error ? err.message : String(err),
              nodeType: node.type,
              nodeLabel: node.label ?? node.type,
              input: nodeExecution.inputData,
              startedAt: nodeExecution.startedAt?.toISOString?.(),
              finishedAt: nodeExecution.finishedAt?.toISOString?.(),
            },
          );
          throw err;
      }
    } finally {
      // Phase 1.2 — register 짝. handler 결과·에러·throw 무관 항상 해제.
      this.shutdownState.unregisterInFlight(nodeExecution.id);
    }

    // spec/5-system/3-error-handling.md §3.2 / §1.4 — error 포트로 라우팅됐지만
    // 연결된 엣지가 없는 경우. 노드는 이미 FAILED 로 마킹됐고, 여기서 Stop
    // Workflow 폴백을 트리거한다. throw 가 호출 스택을 타고 runExecution 의
    // top-level catch 로 전파돼 Execution.status=FAILED + EXECUTION_FAILED 가
    // 된다 (errorPolicy `stop` 의 throw 와 동일 메커니즘).
    if (errorPortFallbackMessage !== null) {
      this.logger.warn(
        `Execution ${executionId} node ${node.id} (${node.type}) routed to ` +
          `error port with no connected edge — ERROR_PORT_FALLBACK, stopping workflow`,
      );
      throw new ErrorPortFallbackError(errorPortFallbackMessage);
    }
    return pendingCompletion;
  }

  /**
   * 엔진 덮어쓰기를 받는 노드인지 본다. 컨테이너(Loop · ForEach · Map)는 늘 받고,
   * Parallel 은 Parallel 실행 경로가 켜졌을 때(`PARALLEL_ENGINE=v1`)만 받는다.
   * `off` 되돌림 경로는 완료 출력을 만들지 않으므로 핸들러 반환값으로 바로 마감한다.
   */
  private completesAfterEngineOverride(nodeType: string): boolean {
    const kind = this.handlerRegistry.getMetadata(nodeType).kind;
    if (kind === 'container') return true;
    return kind === 'parallel' && this.resolveParallelEngineFlag() === 'v1';
  }

  /**
   * 노드 실행 행을 COMPLETED 로 저장하고 `execution.node.completed` 를 보낸다. 끝 시각과
   * 실행 시간은 지금 시각으로 잰다. 일반 노드는 핸들러가 끝난 직후에, 엔진 덮어쓰기를 받는
   * 노드는 본문이 끝난 뒤에 부른다. 그래서 행과 이벤트의
   * 실행 시간은 두 경우 모두 노드 전체 실행 시간이다(CLE-T-JXD0W5).
   *
   * 행에 `error` 가 있으면 기본 출력으로 대신 끝난 노드다. 화면이 경고를 보이도록 이벤트에도 싣는다.
   */
  private async markNodeCompleted(
    executionId: string,
    node: Node,
    nodeExecution: NodeExecution,
    context: ExecutionContext,
    outputData: Record<string, unknown>,
  ): Promise<void> {
    nodeExecution.status = NodeExecutionStatus.COMPLETED;
    nodeExecution.outputData = outputData;
    nodeExecution.finishedAt = new Date();
    nodeExecution.durationMs =
      nodeExecution.finishedAt.getTime() - nodeExecution.startedAt.getTime();
    await this.nodeExecutionRepository.save(nodeExecution);
    await this.eventEmitter.emitNode(
      executionId,
      node.id,
      NodeEventType.NODE_COMPLETED,
      {
        nodeExecutionId: nodeExecution.id,
        parentNodeExecutionId: context.parentNodeExecutionId,
        status: NodeExecutionStatus.COMPLETED,
        duration: nodeExecution.durationMs,
        nodeType: node.type,
        nodeLabel: node.label ?? node.type,
        output: nodeExecution.outputData,
        ...(nodeExecution.error ? { error: nodeExecution.error.message } : {}),
        input: nodeExecution.inputData,
        startedAt: nodeExecution.startedAt?.toISOString?.(),
        finishedAt: nodeExecution.finishedAt?.toISOString?.(),
      },
    );
  }

  /**
   * 엔진 덮어쓰기 실행 경로가 외부 취소로 끝났을 때 `executeNode` 가 열어 둔 행을 CANCELLED 로
   * 마감한다. 취소 마감은 best-effort 다. 원래 취소 에러를 호출부가 그대로 던져야 실행이
   * cancelled 로 끝난다.
   */
  private async markEngineOverrideNodeCancelled(
    executionId: string,
    node: Node,
    context: ExecutionContext,
    pending: DeferredNodeCompletion | undefined,
  ): Promise<void> {
    if (!pending) return;
    try {
      await this.markNodeCancelled(
        pending.nodeExecution,
        node,
        context,
        executionId,
      );
    } catch (markErr) {
      this.logger.warn(
        `엔진 덮어쓰기 노드 취소 마감 실패 — execution=${executionId} node=${node.id}: ${
          markErr instanceof Error ? markErr.message : String(markErr)
        }`,
      );
    }
  }

  /**
   * 노드 실행 행을 FAILED 로 바꾸고 `execution.node.failed` 를 보낸다. 행이 없으면(`null`)
   * 이벤트만 보낸다.
   */
  private async markNodeRowFailed(
    executionId: string,
    node: Node,
    nodeExec: NodeExecution | null,
    err: unknown,
  ): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    if (nodeExec) {
      nodeExec.status = NodeExecutionStatus.FAILED;
      // 서버 쪽 중단은 안전 종료의 일괄 UPDATE 와 같은 코드를 남긴다([노드 취소] 규칙 23).
      nodeExec.error =
        err instanceof ExecutionInterruptedError
          ? { code: err.code, message }
          : { message };
      nodeExec.finishedAt = new Date();
      if (nodeExec.startedAt) {
        nodeExec.durationMs =
          nodeExec.finishedAt.getTime() - nodeExec.startedAt.getTime();
      }
      await this.nodeExecutionRepository.save(nodeExec);
    }
    await this.eventEmitter.emitNode(
      executionId,
      node.id,
      NodeEventType.NODE_FAILED,
      {
        nodeExecutionId: nodeExec?.id,
        parentNodeExecutionId: nodeExec?.parentNodeExecutionId ?? undefined,
        status: NodeExecutionStatus.FAILED,
        error: message,
        nodeType: node.type,
        nodeLabel: node.label ?? node.type,
        input: nodeExec?.inputData,
        startedAt: nodeExec?.startedAt?.toISOString?.(),
        finishedAt: nodeExec?.finishedAt?.toISOString?.(),
      },
    );
  }

  /**
   * 엔진 덮어쓰기 실행 경로(컨테이너 · Parallel)가 실패했을 때 `executeNode` 가 열어 둔 행을
   * 마감한다. 외부 취소이거나 결과를 기다리던 쪽이 끊었으면 CANCELLED, 결과를 기다리는 자식의 입력 대기면 SKIPPED,
   * 그 밖의 실패면 FAILED + `execution.node.failed` 다.
   * 원래 에러를 다시 던지는 것은 호출부가 한다(CLE-T-JXD0W5 · CLE-T-JQHZ99).
   */
  private async markDeferredNodeFailed(
    executionId: string,
    node: Node,
    context: ExecutionContext,
    err: unknown,
    pending: DeferredNodeCompletion,
  ): Promise<void> {
    if (
      err instanceof ExecutionCancelledError ||
      awaitedChildAbortOf(context.abortSignal)
    ) {
      await this.markEngineOverrideNodeCancelled(
        executionId,
        node,
        context,
        pending,
      );
      return;
    }
    if (err instanceof InputWaitEndSignal) {
      await this.markNodeSkippedByInputWait(
        pending.nodeExecution,
        node,
        context,
        executionId,
        err,
      );
      return;
    }
    await this.markNodeRowFailed(executionId, node, pending.nodeExecution, err);
  }

  /**
   * 컨테이너(Loop · ForEach · Map) 실행 경로가 실패했을 때 그 노드의 행을 마감한다. 열린 행이
   * 있으면 {@link markDeferredNodeFailed} 로 마감한다. 열린 행이 없을 때 외부 취소이거나 기다리던 쪽이 끊었으면 두고,
   * 그 밖의 실패면 그 노드의 최근 행을 찾아 FAILED 로 바꾼다(예전 동작).
   */
  private async markContainerNodeFailed(
    executionId: string,
    node: Node,
    context: ExecutionContext,
    err: unknown,
    pending: DeferredNodeCompletion | undefined,
  ): Promise<void> {
    if (pending) {
      await this.markDeferredNodeFailed(
        executionId,
        node,
        context,
        err,
        pending,
      );
      return;
    }
    if (
      err instanceof ExecutionCancelledError ||
      awaitedChildAbortOf(context.abortSignal)
    ) {
      return;
    }
    const nodeExec = await this.nodeExecutionRepository.findOne(
      latestRowInCall(executionId, node.id, context),
    );
    await this.markNodeRowFailed(executionId, node, nodeExec, err);
  }

  /**
   * spec/5-system/3-error-handling.md §3.2 — 핸들러가 `port: 'error'` 로 라우팅한
   * 노드와, 핸들러가 throw 한 실패를 `route_to_error_port` 정책으로 라우팅한 노드
   * (`case 'route_error'`)를 FAILED 로 finalize 하고 NODE_FAILED 를 emit 한다. 대기 뒤 재개한 서브 워크플로우가
   * 실패해 그 호출 노드를 에러 포트로 보낼 때(`routeCalledFrameFailure`)도 쓴다.
   *
   * @param parentNodeExecutionId NODE_FAILED 이벤트를 묶을 부모 행. `executeNode` 는 `context.parentNodeExecutionId`,
   *   재개 경로는 그 호출 노드 행에 남은 부모 행을 넘긴다.
   * @returns error 포트에 연결된 엣지가 없으면 Stop Workflow 폴백을 트리거할
   *   메시지(호출부가 finally 이후 ErrorPortFallbackError 로 throw), 연결돼 있으면
   *   `null` (Execution 계속 진행).
   */
  private async finalizeErrorPortNode(
    executionId: string,
    node: Node,
    nodeExecution: NodeExecution,
    parentNodeExecutionId: string | undefined,
    rawOutput: unknown,
    finalOutput: unknown,
    outgoingEdgeMap: Map<string, GraphEdge[]>,
  ): Promise<string | null> {
    const { code: errorCode, message: errorMessage } =
      readRoutedError(finalOutput);
    nodeExecution.status = NodeExecutionStatus.FAILED;
    nodeExecution.outputData = (rawOutput as Record<string, unknown>) ?? {};
    nodeExecution.error = {
      message: errorMessage,
      ...(errorCode ? { code: errorCode } : {}),
    };
    nodeExecution.finishedAt = new Date();
    nodeExecution.durationMs =
      nodeExecution.finishedAt.getTime() - nodeExecution.startedAt.getTime();
    await this.nodeExecutionRepository.save(nodeExecution);
    await this.eventEmitter.emitNode(
      executionId,
      node.id,
      NodeEventType.NODE_FAILED,
      {
        nodeExecutionId: nodeExecution.id,
        parentNodeExecutionId,
        status: NodeExecutionStatus.FAILED,
        duration: nodeExecution.durationMs,
        error: errorMessage,
        nodeType: node.type,
        nodeLabel: node.label ?? node.type,
        output: nodeExecution.outputData,
        input: nodeExecution.inputData,
        startedAt: nodeExecution.startedAt?.toISOString?.(),
        finishedAt: nodeExecution.finishedAt?.toISOString?.(),
      },
    );
    // §3.2 — error 포트에 연결된 엣지가 없으면 Stop Workflow 폴백.
    return this.graphTraversal.hasErrorEdge(node.id, outgoingEdgeMap)
      ? null
      : errorMessage;
  }

  /**
   * 노드 출력이 error 포트로 라우팅됐는지 판정. `toRoutedFlatOutput` 을 거친
   * flat output 의 `_selectedPort === 'error'` (문자열) 여부로 본다. Parallel 완료의 `_selectedPort: 'done'` 처럼 다른
   * 포트는 매칭되지 않는다.
   */
  private isErrorPortRouted(finalOutput: unknown): boolean {
    return (
      !!finalOutput &&
      typeof finalOutput === 'object' &&
      !Array.isArray(finalOutput) &&
      (finalOutput as Record<string, unknown>)._selectedPort ===
        RESERVED_ERROR_PORT_ID
    );
  }

  /**
   * AI 노드(ai_agent / text_classifier / information_extractor) 의 schema 가
   * declarative 로 fire 시키는 `no-llm-provider` 메시지를, 워크스페이스에 기본
   * LLM 이 등록돼 있을 때 한정해 필터링한다.
   *
   * 캔버스에서 hasDefaultLlmConfig === true 일 때 동일 경고를 억제하는 것과
   * 의미를 일치시키기 위함이다. 다른 에러 메시지가 함께 있으면 그대로 두고,
   * 후처리 후에도 남은 에러가 있으면 호출부에서 INVALID_NODE_CONFIG 로 throw 한다.
   *
   * @param nodeType 노드 타입 (AI 노드 3종이 아니면 즉시 통과)
   * @param errors handler.validate 가 반환한 blocking error 배열
   * @param context 실행 컨텍스트. `variables.__workspaceId` 에서 워크스페이스
   *   ID 를 읽는다. 이 필드는 `runExecution` 이 DB 의 `workflow.workspaceId`
   *   로부터 직접 채우며 (server-trusted), 사용자 입력으로 덮어쓰지 않는다 —
   *   AI 핸들러들도 동일 출처를 쓴다.
   *
   * Fail-safe: hasDefaultLlmConfig 호출이 throw 하면 원본 errors 를 그대로
   * 반환해 INVALID_NODE_CONFIG 가 정상 발사되도록 한다 (DB 장애가 노드 실행
   * 오류로 "변형" 되는 것을 막는다 — 명시적 검증 실패가 더 안전).
   *
   * 캐싱: 동일 실행 안에서 N 개 AI 노드가 들어있어도 DB findDefault 는 1 회만
   * 일어나도록 `context.variables[__hasDefaultLlmConfig:<wsId>]` 에 결과를
   * 메모이즈한다 (N+1 회피).
   */
  private async filterAiNoLlmProviderError(
    nodeType: string,
    errors: string[],
    context: ExecutionContext,
  ): Promise<string[]> {
    if (!AI_LLM_PROVIDER_NODE_TYPES.has(nodeType)) return errors;
    if (!errors.includes(AI_NO_LLM_PROVIDER_MESSAGE)) return errors;
    const workspaceId =
      (context.variables?.__workspaceId as string | undefined) || '';
    if (!workspaceId) return errors;
    let hasDefault: boolean;
    try {
      hasDefault = await this.resolveHasDefaultLlmConfigCached(
        workspaceId,
        context,
      );
    } catch (err) {
      this.logger.warn(
        `filterAiNoLlmProviderError: hasDefaultLlmConfig lookup failed (workspaceId=${workspaceId}); keeping original validation errors. ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return errors;
    }
    if (!hasDefault) return errors;
    return errors.filter((err) => err !== AI_NO_LLM_PROVIDER_MESSAGE);
  }

  // C-1 step3 (W5) — orchestrator 가 사용하지 않으므로 EngineDriver 표면에서
  // 제거하고 엔진 내부 전용으로 되돌렸다 (ISP). LLM-default single-flight 캐시.
  private async resolveHasDefaultLlmConfigCached(
    workspaceId: string,
    context: ExecutionContext,
  ): Promise<boolean> {
    // INFO #10 — 인스턴스 필드 캐시 (executionId:workspaceId) 로 parallel
    // 브랜치 간 single-flight 보장. context.variables 캐시 (deep clone 영향)
    // 의 한계 회피.
    const cacheKey = `${context.executionId}:${workspaceId}`;
    const existing = this.llmDefaultConfigCache.get(cacheKey);
    if (existing) return existing;
    const promise = this.llmService.hasDefaultLlmConfig(workspaceId);
    this.llmDefaultConfigCache.set(cacheKey, promise);
    return promise;
  }

  /**
   * INFO #10 — `runExecution` 의 finally 에서 호출. 본 실행에 속한 캐시 항목
   * 을 일괄 정리하여 장기 메모리 누수를 차단한다.
   *
   * @internal — EngineDriver 계약(ENGINE_DRIVER)을 통해서만 호출. 모듈 외부 직접 참조 금지.
   */
  // C-1 step3 (W5) — orchestrator 미사용으로 EngineDriver 표면에서 제거, 엔진
  // 내부 전용으로 되돌림 (ISP).
  // C-1 step4 — EngineDriver member (RetryTurnService.applyRetryLastTurn 가 driver 경유).
  public clearLlmDefaultConfigCache(executionId: string): void {
    const prefix = `${executionId}:`;
    for (const key of this.llmDefaultConfigCache.keys()) {
      if (key.startsWith(prefix)) {
        this.llmDefaultConfigCache.delete(key);
      }
    }
  }

  private async executeWithRetry(
    handler: NodeHandler,
    input: unknown,
    config: Record<string, unknown>,
    context: ExecutionContext,
    node: Node,
    nodeExecution: NodeExecution,
  ): Promise<unknown> {
    const errorPolicyConfig = this.getErrorPolicyConfig(node);

    // 노드 dispatch 직전 사전 abort 체크 (spec/conventions/node-cancellation.md
    // §5.1). 이미 abort 된 cancellation 컨텍스트(예: cancel-others-on-fail 첫
    // 분기 실패 후)면 핸들러를 실행하지 않고 즉시 AbortError 를 throw — executeNode
    // catch 가 이를 cancelled 로 분류한다. signal 미설정 노드는 무영향.
    context.abortSignal?.throwIfAborted();

    if (errorPolicyConfig.policy !== 'retry') {
      return handler.execute(input, config, context);
    }

    const retryConfig = errorPolicyConfig.retryConfig ?? {
      maxRetries: 3,
      retryInterval: 1000,
      backoffMultiplier: 2,
    };

    let lastError: Error | undefined;
    for (let attempt = 0; attempt <= retryConfig.maxRetries; attempt++) {
      try {
        return await handler.execute(input, config, context);
      } catch (err: unknown) {
        lastError = err instanceof Error ? err : new Error(String(err));
        nodeExecution.retryCount = attempt + 1;

        // abort 는 재시도 대상이 아님 — cancellation 은 terminal 이므로 즉시 전파.
        // ai-review 4R (requirement) — `ExecutionCancelledError` 도 같은 이유로 제외한다.
        // 이 sentinel 은 `name` 이 'AbortError' 가 아니라 `isAbortError` 에 걸리지 않아,
        // `policy:'retry'` 인 Sub-Workflow 노드에서 취소가 재시도 대상으로 오분류됐다
        // (최대 3회 재호출 + 최대 7초 백오프 뒤에야 cancelled 로 수렴).
        // 입력 대기로 끝난 것도 다시 부르지 않는다. 다시 불러도 같은 자리에서 또 기다려야 해서 서브
        // 워크플로우만 되풀이해 돈다.
        if (isAbortError(lastError) || endsRunBeforeErrorPolicy(err)) {
          throw lastError;
        }

        if (attempt < retryConfig.maxRetries) {
          const delay =
            retryConfig.retryInterval *
            Math.pow(retryConfig.backoffMultiplier, attempt);
          await this.sleep(delay);
        }
      }
    }

    throw lastError ?? new Error('All retry attempts exhausted');
  }

  private getErrorPolicyConfig(node: Node): ErrorPolicyConfig {
    const config = node.config ?? {};
    const errorHandling = config['errorHandling'] as
      Record<string, unknown> | undefined;

    if (!errorHandling) {
      return { policy: 'stop_workflow' };
    }

    return {
      policy:
        (errorHandling['policy'] as ErrorPolicyConfig['policy']) ??
        'stop_workflow',
      defaultOutput: errorHandling['defaultOutput'],
      retryConfig: errorHandling['retryConfig'] as
        ErrorPolicyConfig['retryConfig'] | undefined,
    };
  }

  /**
   * 단일 노드 실행(§1.3) 입력 pre-seed. `previousExecutionId` 가 가리키는 직전
   * 실행에서 대상 노드의 직속 predecessor 들의 출력을 조회해 현재 실행 context 의
   * nodeOutputCache / structuredOutputCache 에 채우고 `executedNodes` 에 등록한다.
   * 그 결과 main loop 의 `gatherNodeInput` 이 정상 실행과 동일하게 상류 출력을
   * 재구성하고, 대상 노드의 `$node['predecessor']` 표현식도 resolve 된다.
   *
   * previousExecutionId 미지정 또는 predecessor 없음 → no-op (gatherNodeInput 이
   * workflowInput=수동 입력으로 fallback). 직속 predecessor 만 seed 하므로 비인접
   * `$node[...]` 참조나 추가 컨텍스트는 복원하지 않는다(디버그 도구 v1 범위 —
   * spec/5-system/13-replay-rerun.md §15 C3 재조정 주석 참조).
   */
  private async seedSingleNodePredecessorOutputs(
    savedExecution: Execution,
    targetNodeId: string,
    incomingEdgeMap: Map<string, GraphEdge[]>,
    context: ExecutionContext,
    executedNodes: Set<string>,
  ): Promise<void> {
    const previousExecutionId = savedExecution.previousExecutionId;
    if (!previousExecutionId) {
      return;
    }
    const predecessorIds = (incomingEdgeMap.get(targetNodeId) ?? []).map(
      (e) => e.sourceNodeId,
    );
    if (predecessorIds.length === 0) {
      return;
    }
    const rows = await this.getLatestPredecessorRows(
      previousExecutionId,
      predecessorIds,
    );
    const ctxKey = this.contextKeyOf(context);
    for (const [predId, row] of rows) {
      const { structured, flat } = readCompletedOutput(row);
      this.contextService.setNodeOutputs(ctxKey, predId, structured, flat);
      executedNodes.add(predId);
    }
  }

  /**
   * 주어진 실행(executionId)에서 지정 노드들의 출력이 있는 **최신** 완료 행을
   * 조회한다. 컨테이너 반복 등으로 한 노드의 NodeExecution 이 여러 개일 수 있어
   * finishedAt DESC 정렬 후 노드별 첫 행만 취한다. 단일 노드 실행 입력 pre-seed 전용.
   * 그보다 늦게 에러 처리 정책으로 건너뛴 행이 있으면 그 노드는 결과에서 뺀다. 실행
   * 중에도 건너뛴 노드의 앞선 출력은 쓰지 않는다({@link isSkippedByPolicy}).
   * 동일 finishedAt 동점 시 순서가 비결정적이지 않도록 id DESC 로 tie-break 한다.
   */
  private async getLatestPredecessorRows(
    executionId: string,
    predecessorNodeIds: string[],
  ): Promise<Map<string, NodeExecution>> {
    const result = new Map<string, NodeExecution>();
    if (predecessorNodeIds.length === 0) {
      return result;
    }
    const rows = await this.nodeExecutionRepository.find({
      where: {
        executionId,
        nodeId: In(predecessorNodeIds),
        status: In([
          NodeExecutionStatus.COMPLETED,
          NodeExecutionStatus.SKIPPED,
        ]),
      },
      order: { finishedAt: 'DESC', id: 'DESC' },
    });
    const settled = new Set<string>();
    for (const row of rows) {
      if (settled.has(row.nodeId)) continue;
      if (isSkippedByPolicy(row)) {
        settled.add(row.nodeId);
      } else if (
        row.status === NodeExecutionStatus.COMPLETED &&
        row.outputData != null
      ) {
        settled.add(row.nodeId);
        result.set(row.nodeId, row);
      }
    }
    return result;
  }

  /**
   * 다음 노드의 `$input` 을 조립한다. 연결선을 열지는 flat 캐시의 `_selectedPort` 로
   * 판정하고, 넘기는 값은 앞 노드의 핸들러 `output`(구조화 출력 캐시)이다. 그래서
   * `$input` 과 `$node["X"].output` 이 같다(CLE-NODE-OUTPUT Principle 0 7번, NERV Task
   * CLE-T-ZJR3AF). 구조화 출력이 없는 노드만 flat 값에서 제어 필드를 떼어 쓴다
   * ({@link resolveNodeResultValue}).
   */
  private gatherNodeInput(
    nodeId: string,
    edges: GraphEdge[],
    executedNodes: Set<string>,
    caches: Pick<ExecutionContext, 'nodeOutputCache' | 'structuredOutputCache'>,
    workflowInput: unknown,
    incomingEdgeMap?: Map<string, GraphEdge[]>,
  ): unknown {
    // Prefer pre-built map (O(1) lookup) — caller threads it from
    // runExecution / executeInline / planContainerBody startup. Fallback to
    // O(M) filter for legacy call sites that haven't been migrated.
    const incomingEdges =
      incomingEdgeMap?.get(nodeId) ??
      edges.filter((e) => e.targetNodeId === nodeId);

    if (incomingEdges.length === 0) {
      // Start node - use workflow input
      return workflowInput;
    }

    if (incomingEdges.length === 1) {
      const sourceId = incomingEdges[0].sourceNodeId;
      if (executedNodes.has(sourceId)) {
        // Port-aware filtering: if source has _selectedPort, only pass data
        // if the edge's sourcePort matches the selected port
        if (
          this.graphTraversal.isPortFiltered(
            caches.nodeOutputCache[sourceId],
            incomingEdges[0].sourcePort,
          )
        ) {
          return undefined;
        }
        return resolveNodeResultValue(caches, sourceId);
      }
      // No executed predecessor (e.g., back-edge target on first run) → use workflow input
      return workflowInput;
    }

    // Multiple inputs - merge into object keyed by source node ID
    const merged: Record<string, unknown> = {};
    let hasAnyInput = false;
    for (const edge of incomingEdges) {
      if (executedNodes.has(edge.sourceNodeId)) {
        // Port-aware filtering for multi-input nodes
        if (
          this.graphTraversal.isPortFiltered(
            caches.nodeOutputCache[edge.sourceNodeId],
            edge.sourcePort,
          )
        ) {
          continue;
        }
        merged[edge.sourceNodeId] = resolveNodeResultValue(
          caches,
          edge.sourceNodeId,
        );
        hasAnyInput = true;
      }
    }
    // If no predecessor has produced output yet (e.g., all incoming are back-edges
    // and none have executed), fall back to workflow input
    return hasAnyInput ? merged : workflowInput;
  }

  /**
   * CRIT #2 — disabled 노드 SKIPPED 처리 공통화. NodeExecution 생성 → SKIPPED
   * mark → WS emit → executedNodes 등록까지 양 경로가 정확히 동일했다.
   */
  private async handleDisabledNode(
    executionId: string,
    nodeId: string,
    node: Node,
    context: ExecutionContext,
    executedNodes: Set<string>,
  ): Promise<void> {
    const skipped = await this.createNodeExecution(
      executionId,
      nodeId,
      NodeExecutionStatus.SKIPPED,
      context.parentNodeExecutionId,
    );
    await this.eventEmitter.emitNode(
      executionId,
      nodeId,
      NodeEventType.NODE_SKIPPED,
      {
        nodeExecutionId: skipped.id,
        parentNodeExecutionId: context.parentNodeExecutionId,
        status: NodeExecutionStatus.SKIPPED,
        nodeType: node.type,
        nodeLabel: node.label ?? node.type,
        startedAt: skipped.startedAt?.toISOString?.(),
      },
    );
    executedNodes.add(nodeId);
  }

  /**
   * Execute the body subgraph of a container node for a single iteration.
   *
   * Phase 1 behavior:
   * - Runs the body children in topological order.
   * - Supports port-based routing and unreachable branch skipping.
   * - Does NOT support back-edges inside the body (`planContainerBody` 가 막는다) or nodes
   *   that wait for input. 늘 입력을 기다리는 노드(`blocking`)는 `runContainerInner` 가 첫
   *   회차 전에 막고, 실행해야 대기 여부가 정해지는 buttons · ai_conversation 은 여기서
   *   막는다(CLE-T-2YDAQQ).
   * - Collects leaf-node outputs per spec §3.1.2: single leaf → value as-is,
   *   multiple leaves → merged object keyed by nodeId. Phase 2 replaces this
   *   with explicit emit-port collection.
   *
   * 본문 안 Parallel 은 `PARALLEL_ENGINE=v1` 이면 {@link runParallel} 로 넘긴다
   * (CLE-T-0DGHGF). 회차 컨텍스트를 그대로 넘기므로 병렬 분기 노드는 회차의 반복 변수를
   * 읽고, 병렬 분기 안 컨테이너면 바깥 병렬 분기 깊이를 이어받는다. 병렬 분기 노드는 이
   * 루프의 `reachable` 에 들어가지 않으므로 emit 원천이 병렬 분기 안에 있으면
   * `runParallel` 이 돌려준 "출력을 쓴 노드" 로 이번 회차 실행 여부를 판정한다.
   *
   * 본문 안 Loop · ForEach · Map 은 {@link runContainer} 로, Background 는
   * {@link scheduleBackgroundBody} 로 넘긴다(CLE-T-MR6ZH3). 메인 루프 · 병렬 분기 루프와
   * 같은 규칙이고 Parallel 플래그와 상관없다. Background 본문은 그 회차에 Background 가
   * 받은 입력으로 큐에 들어가고 워커는 작업의 `containerScopeId` 로 이 컨테이너 단계의
   * 그래프를 만들어 실행한다.
   */
  private async executeContainerBody(
    containerNode: Node,
    plan: ContainerBodyPlan,
    context: ExecutionContext,
    executionId: string,
    executedNodes: Set<string>,
    executionMeta: { startedAt?: string; mode?: string },
    iterInput: unknown,
  ): Promise<unknown> {
    const {
      childIds,
      bodyEntryNodeIds,
      emitSourceNodeId,
      internalEdges,
      sortedNodeIds,
      outgoingEdgeMap,
      nodeMap,
    } = plan;
    if (sortedNodeIds.length === 0) {
      return undefined;
    }
    const parallelEngineV1 = this.resolveParallelEngineFlag() === 'v1';
    // 이번 회차에 본문 안 Parallel 의 병렬 분기가 출력을 쓴 노드.
    const ranInParallelBranches = new Set<string>();

    // ai-review C3 (2026-07-26) — §2.3 컨테이너 범위 확장. ForEach/Loop/Map 은
    // 매 iteration 마다 이 함수를 호출하므로(내부 노드 루프가 아니라 여기서 한 번만
    // 체크), 노드 경계마다가 아니라 **아이템 경계마다** cancel 을 관측한다 —
    // Stop 이후 다음 아이템으로 넘어가지 않는다. ForEachExecutor 의
    // errorPolicy:'skip'|'continue' 가 이 예외를 삼키지 않도록 별도로 재throw
    // 가드했다(foreach-executor.ts).
    // ai-review W10 (2026-07-26) — 위 SUMMARY INFO 관측("폴링 비용이 곱해지지
    // 않는다")이 실측으로 반증됐다: 입력 배열 길이 상한이 없고 중첩 컨테이너는
    // 곱셈적이라 이 호출이 그대로면 대량 아이템에서 순차 DB 라운드트립이 누적된다.
    // `{ throttle: true }` 로 시간 기반 스로틀을 적용 — 상세 트레이드오프는
    // `assertExecutionNotCancelled` JSDoc 참조.
    await this.assertNodeBoundary(executionId, context.abortSignal, {
      throttle: true,
    });

    // Seed reachability: body entry nodes OR (if none via port) children
    // with no incoming internal edge.
    const reachable = pickIterationEntryIds(
      bodyEntryNodeIds,
      childIds,
      internalEdges,
    );

    for (const nodeId of sortedNodeIds) {
      if (!reachable.has(nodeId)) continue;
      const node = nodeMap.get(nodeId);
      if (!node) continue;

      if (node.isDisabled) {
        const skipped = await this.createNodeExecution(
          executionId,
          nodeId,
          NodeExecutionStatus.SKIPPED,
          context.parentNodeExecutionId,
        );
        await this.eventEmitter.emitNode(
          executionId,
          nodeId,
          NodeEventType.NODE_SKIPPED,
          {
            nodeExecutionId: skipped.id,
            parentNodeExecutionId: context.parentNodeExecutionId,
            status: NodeExecutionStatus.SKIPPED,
            nodeType: node.type,
            nodeLabel: node.label ?? node.type,
            startedAt: skipped.startedAt?.toISOString?.(),
          },
        );
        executedNodes.add(nodeId);
        continue;
      }

      const nodeInput = this.gatherNodeInput(
        nodeId,
        internalEdges,
        executedNodes,
        context,
        iterInput,
      );

      // CLE-T-MR6ZH3 — 메인 루프 · 병렬 분기 루프와 같은 `dispatchByNodeKind` 를 쓴다.
      // 본문 안 Loop · ForEach · Map 은 회차 컨텍스트를 그대로 받아 자기 본문을 반복한다.
      // 반복 변수는 안쪽 실행기가 바깥 값을 저장했다가 되돌린다. Background 는 이번 회차에
      // 받은 입력으로 본문을 큐에 넣고 회차를 이어 간다.
      //
      // Parallel 에는 본문 안 연결선만 넘기므로 병렬 분기 탐색은 본문 안에 머문다.
      // 되돌아가는 연결선은 `planContainerBody` 가 이미 막았다. `runParallel` 이 `done`
      // 포트와 출구 노드의 다음 노드를 `reachable` 에 넣으므로 아래 전파는 건너뛴다.
      const written = await this.executeAndDispatchNode({
        node,
        allNodes: plan.allNodes,
        allEdges: plan.allEdges,
        context,
        executionId,
        executedNodes,
        executionMeta,
        nodeInput,
        nodeMap,
        outgoingEdgeMap,
        parallel: parallelEngineV1
          ? {
              forwardEdges: internalEdges,
              backEdges: [],
              outgoingEdgeMap,
              reachable,
            }
          : undefined,
      });
      if (written) {
        for (const id of written) ranInParallelBranches.add(id);
        continue;
      }

      const nodeOutput = context.nodeOutputCache[node.id] as
        Record<string, unknown> | undefined;
      if (nodeOutput?.status === 'waiting_for_input') {
        throw new Error(blockingInContainerMessage(node, containerNode));
      }

      this.graphTraversal.propagateReachability(
        nodeId,
        outgoingEdgeMap,
        context.nodeOutputCache,
        reachable,
      );
    }

    // If the emit source didn't run this iteration (e.g. port routing
    // short-circuited before reaching it), there is no collectable value.
    // Returning undefined avoids leaking stale output from a previous iter.
    if (
      !reachable.has(emitSourceNodeId) &&
      !ranInParallelBranches.has(emitSourceNodeId)
    ) {
      return undefined;
    }
    // emit 노드의 핸들러 `output` 을 모은다. flat 캐시의 엔진 봉투 · `_selectedPort` 는
    // 모으지 않는다(CLE-EXEC-HANDLER §포트 선택, NERV Task CLE-T-ZJR3AF).
    return resolveNodeResultValue(context, emitSourceNodeId);
  }

  /**
   * Resolve the container body plan: child nodes, internal edges, body entry
   * points, emit source. Validated once at the start of {@link runContainer}
   * so every iteration shares the same wiring and errors surface upfront.
   */
  /**
   * Walk the containerId chain from each container's children upward to make
   * sure no container is its own (transitive) ancestor. Throws when a cycle
   * is found so the engine surfaces a stable, named error instead of looping.
   */
  private assertNoContainerCycle(
    containerNode: Node,
    children: Node[],
    byId: Map<string, Node>,
  ): void {
    // perf #5 — 호출자(planContainerBody)가 이미 빌드한 nodeMap/children 을
    // 재사용한다 (Map 이중 생성 + allNodes 전수 스캔 제거). 검사 의미는
    // 동일: 직접 자식 각각에서 containerId 조상 체인을 따라 사이클 검출.
    for (const node of children) {
      const visited = new Set<string>();
      let cursor: Node | undefined = node;
      while (cursor?.containerId) {
        if (visited.has(cursor.id)) {
          throw new Error(
            `CONTAINER_CYCLE: Container "${containerNode.label ?? containerNode.type}" is part of a containerId cycle involving node "${cursor.label ?? cursor.type}".`,
          );
        }
        visited.add(cursor.id);
        cursor = byId.get(cursor.containerId);
      }
    }
  }

  private planContainerBody(
    containerNode: Node,
    allNodes: Node[],
    allEdges: Edge[],
  ): ContainerBodyPlan {
    const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
    const children = allNodes.filter((n) => n.containerId === containerNode.id);
    // Detect a containerId cycle (e.g. A.containerId=B && B.containerId=A)
    // before doing any further work so the user gets a clear error instead of
    // an infinite loop or stack overflow. (perf #5 — nodeMap/children 빌드만
    // 검사 앞으로 이동: 순수 lookup 자료구조 생성이라 에러 우선순위 불변.)
    this.assertNoContainerCycle(containerNode, children, nodeMap);

    const childIds = new Set(children.map((c) => c.id));

    // Trigger nodes can never live inside a container body — their semantics
    // (workflow entry point) conflict with iterative re-execution.
    const triggerChild = children.find(
      (n) => n.category === NodeCategory.TRIGGER,
    );
    if (triggerChild) {
      throw new Error(
        `CONTAINER_INVALID_CHILD: Trigger node "${triggerChild.label ?? triggerChild.type}" cannot be placed inside container "${containerNode.label ?? containerNode.type}".`,
      );
    }

    const bodyEntryNodeIds = pickContainerBodyTargets(
      containerNode.id,
      allEdges,
    );

    // Emit edges: source is a child, target is the container itself with
    // targetPort='emit'. Exactly one is required — multiple or zero would
    // be ambiguous and are rejected upfront.
    const emitEdges = allEdges.filter(
      (e) =>
        e.targetNodeId === containerNode.id &&
        e.targetPort === 'emit' &&
        childIds.has(e.sourceNodeId),
    );
    if (emitEdges.length === 0) {
      // Distinguish "wire missing" from "wire present but the source isn't
      // tagged as a body child" — the latter is the more common gotcha and
      // pointing the user at the offending node + container assignment helps
      // them recover quickly.
      const orphanEmitEdges = allEdges.filter(
        (e) => e.targetNodeId === containerNode.id && e.targetPort === 'emit',
      );
      if (orphanEmitEdges.length > 0) {
        const sourceLabels = orphanEmitEdges
          .map((e) => {
            const sourceNode = nodeMap.get(e.sourceNodeId);
            return sourceNode?.label ?? sourceNode?.type ?? e.sourceNodeId;
          })
          .join(', ');
        throw new Error(
          `CONTAINER_MISSING_EMIT: Container "${containerNode.label ?? containerNode.type}" has an "emit" wire from "${sourceLabels}" but that node isn't a body child of this container. Open its settings panel and set its "Container" to "${containerNode.label ?? containerNode.type}".`,
        );
      }
      throw new Error(
        `CONTAINER_MISSING_EMIT: Container "${containerNode.label ?? containerNode.type}" has no body node wired to its "emit" port. Connect the node whose output should be collected.`,
      );
    }
    if (emitEdges.length > 1) {
      throw new Error(
        `CONTAINER_MULTIPLE_EMIT: Container "${containerNode.label ?? containerNode.type}" has ${emitEdges.length} nodes wired to its "emit" port. Only one emit source is allowed.`,
      );
    }
    const emitSourceNodeId = emitEdges[0].sourceNodeId;

    const internalEdges = pickContainerInternalEdges(childIds, allEdges);

    const graphNodes = children.map((n) => ({ id: n.id }));
    const { forwardEdges, backEdges } = identifyBackEdges(
      graphNodes,
      internalEdges,
    );
    if (backEdges.length > 0) {
      throw new Error(
        `Container "${containerNode.label ?? containerNode.type}" body contains back-edges, which are not yet supported inside containers.`,
      );
    }
    const sortedNodeIds = topologicalSort(graphNodes, forwardEdges);

    const outgoingEdgeMap = new Map<string, GraphEdge[]>();
    for (const edge of internalEdges) {
      const list = outgoingEdgeMap.get(edge.sourceNodeId) ?? [];
      list.push(edge);
      outgoingEdgeMap.set(edge.sourceNodeId, list);
    }

    return {
      childIds,
      bodyEntryNodeIds,
      emitSourceNodeId,
      internalEdges,
      sortedNodeIds,
      outgoingEdgeMap,
      nodeMap,
      allNodes,
      allEdges,
    };
  }

  /**
   * 노드 하나를 실행하고 종류에 따라 넘긴다. {@link executeNode} 가 노드 실행 행을 만들고
   * 핸들러를 돌린 뒤 {@link dispatchByNodeKind} 가 컨테이너 · Background · Parallel 실행
   * 경로로 넘긴다. 맨 바깥 실행 · 재개 · `executeInline` · 컨테이너 본문 · 병렬 분기 루프가
   * 모두 이 메서드로 노드를 실행한다(CLE-T-JQHZ99).
   *
   * 엔진 덮어쓰기를 받는 노드(Loop · ForEach · Map, Parallel 실행 경로가 켜진 Parallel)의 행은
   * `executeNode` 가 열어 두고 받은 실행 경로가 본문이 끝난 뒤 마감한다(CLE-T-JXD0W5). 열린
   * 행은 이 메서드 밖으로 나가지 않는다. 실행 경로가 행을 마감하기 전에 던지면(예: Parallel
   * 의 설정 해석 · 사전 검사 실패) 여기서 FAILED 나 CANCELLED 로 마감하고 다시 던진다.
   *
   * 단일 노드 실행은 본문을 돌리지 않으므로 이 메서드를 쓰지 않고 `executeNode` 만 부른다.
   *
   * @returns {@link dispatchByNodeKind} 의 반환값
   */
  private async executeAndDispatchNode(
    options: NodeRunOptions,
  ): Promise<ReadonlySet<string> | undefined> {
    const {
      nodeMap,
      outgoingEdgeMap,
      afterExecute,
      inputWaitForbiddenBy,
      endsBodyOnInputWait,
      ...dispatch
    } = options;
    const pendingCompletion = await this.executeNode(
      dispatch.executionId,
      dispatch.node,
      dispatch.nodeInput,
      dispatch.context,
      dispatch.executedNodes,
      nodeMap,
      dispatch.executionMeta,
      outgoingEdgeMap,
      {
        completeAfterDispatch: true,
        inputWaitForbiddenBy,
        endsBodyOnInputWait,
      },
    );
    try {
      afterExecute?.();
      return await this.dispatchByNodeKind({ ...dispatch, pendingCompletion });
    } catch (err) {
      if (
        pendingCompletion?.nodeExecution.status === NodeExecutionStatus.RUNNING
      ) {
        await this.markDeferredNodeFailed(
          dispatch.executionId,
          dispatch.node,
          dispatch.context,
          err,
          pendingCompletion,
        );
      }
      throw err;
    }
  }

  /**
   * 방금 실행한 노드를 종류(핸들러 메타데이터의 `kind`)에 따라 넘긴다. 맨 바깥 실행 ·
   * 재개 · `executeInline` · 컨테이너 본문 · 병렬 분기 루프가 모두
   * {@link executeAndDispatchNode} 를 거쳐 이 규칙을 쓴다(CLE-T-TDAV1G).
   *
   * - container: {@link runContainer} 가 본문을 반복하고 완료 출력을 캐시에 쓴다. 호출한
   *   루프의 전파가 `done` 뒤 노드를 연다.
   * - background: {@link scheduleBackgroundBody} 가 노드가 받은 입력으로 본문을 큐에 넣는다.
   *   `background` 포트 뒤 노드는 핸들러가 `main` 만 고르므로 호출한 루프에서 실행되지 않는다.
   * - parallel: `parallel` 을 줬으면 {@link runParallel} 로 넘긴다.
   *
   * `pendingCompletion` 을 받으면 컨테이너 · Parallel 실행 경로가 본문이 끝난 뒤 행을 마감한다.
   * 받을 실행 경로가 없으면 여기서 바로 마감한다(CLE-T-JXD0W5).
   *
   * @returns Parallel 을 넘겼으면 `runParallel` 이 돌려준 "출력을 쓴 노드" 집합. `runParallel`
   *   이 `done` 포트와 출구 노드의 다음 노드를 `reachable` 에 넣었으므로 호출한 루프는 전파와
   *   blocking 검사를 건너뛴다. 그 밖에는 `undefined` 다.
   */
  private async dispatchByNodeKind({
    node,
    allNodes,
    allEdges,
    context,
    executionId,
    executedNodes,
    executionMeta,
    nodeInput,
    parallel,
    pendingCompletion,
  }: NodeKindDispatchOptions): Promise<ReadonlySet<string> | undefined> {
    const kind = this.handlerRegistry.getMetadata(node.type).kind;
    if (kind === 'container') {
      await this.runContainer(
        node,
        allNodes,
        allEdges,
        context,
        executionId,
        executedNodes,
        executionMeta,
        pendingCompletion,
      );
      return undefined;
    }
    if (kind === 'parallel' && parallel) {
      return this.runParallel({
        parallelNode: node,
        allNodes,
        allEdges,
        ...parallel,
        context,
        executionId,
        executedNodes,
        executionMeta,
        input: nodeInput,
        pendingCompletion,
      });
    }
    // 열린 행을 받을 실행 경로가 없다. `completesAfterEngineOverride` 와 호출부의 `parallel`
    // 판정이 같아 닿지 않지만, 닿으면 행이 RUNNING 으로 남지 않게 핸들러 반환값으로 마감한다.
    if (pendingCompletion) {
      await this.markNodeCompleted(
        executionId,
        node,
        pendingCompletion.nodeExecution,
        context,
        pendingCompletion.handlerOutput,
      );
    }
    if (kind === 'background') {
      await this.scheduleBackgroundBody(
        node,
        allEdges,
        context,
        executionId,
        nodeInput,
      );
    }
    return undefined;
  }

  /**
   * After a Background node executes (handler returned `port: 'main'`),
   * snapshot the current execution context and enqueue the `background`-port
   * body subgraph for asynchronous execution. The main flow continues without
   * waiting. Failures inside the body never affect the main execution.
   *
   * `bodyInput` 은 본문 진입 노드가 받는 입력이다. 어느 루프에서든 Background 노드가 받은
   * 입력을 넘긴다(CLE-NODE-BACKGROUND 의 진입 입력 표, CLE-T-TDAV1G).
   */
  private async scheduleBackgroundBody(
    node: Node,
    allEdges: Edge[],
    context: ExecutionContext,
    executionId: string,
    bodyInput: unknown,
  ): Promise<void> {
    const bodyEntryNodeIds = allEdges
      .filter(
        (e) => e.sourceNodeId === node.id && e.sourcePort === 'background',
      )
      .map((e) => e.targetNodeId);
    if (bodyEntryNodeIds.length === 0) return;

    const config = (node.config ?? {}) as {
      notifyOnFailure?: boolean;
      maxDurationMs?: number;
    };

    // Resolve the Background node's NodeExecution id so children can be
    // grouped under it in the timeline.
    const parentNodeExecution = await this.nodeExecutionRepository.findOne(
      latestRowInCall(executionId, node.id, context),
    );
    const parentNodeExecutionId = parentNodeExecution?.id ?? '';

    // 핸들러가 발급한 backgroundRunId (모니터링 API 의 조회 키) 를 outputData
    // JSONB 에서 꺼내 job 으로 전달. 옛 NodeExecution / 비정상 메타 형태에
    // 대비한 추출 로직은 `extractBackgroundRunId` 가 단일 sink 로 책임진다
    // (W-18 회귀 잠금 — utils/extract-background-run-id.spec.ts).
    const backgroundRunId = extractBackgroundRunId(
      parentNodeExecution?.outputData,
    );

    // workspaceId 는 `context.variables.__workspaceId` 에 저장된다 (`runExecution`
    // 의 initialVariables). 옛 코드가 `context.expressionContext.workspaceId`
    // 를 읽었지만 이 경로에는 아무도 쓰지 않아 항상 빈 문자열이 되었고,
    // 결과적으로 dispatchFailureNotification 의 `if (!data.workspaceId) return;`
    // 가드가 알림을 건너뛰었다 (Background body 모니터링 e2e 가 회귀로 발견).
    const workspaceId =
      typeof context.variables?.['__workspaceId'] === 'string'
        ? context.variables['__workspaceId']
        : '';

    // Snapshot relevant context. Shallow-clone is enough — the body
    // executes against these values, and any mutations the main flow makes
    // afterwards stay isolated to the main flow.
    //
    // For the conversationThread we additionally clone the `turns` array
    // (not just the wrapper object) so the background body cannot reach
    // through and push to the main flow's turn list. ConversationTurn
    // objects themselves are immutable once pushed, so a deeper clone is
    // unnecessary (spec/conventions/conversation-thread.md §3.2).
    const threadSnapshot = cloneThread(context.conversationThread);
    const job: BackgroundExecutionJob = {
      executionId,
      parentNodeExecutionId,
      backgroundRunId,
      workspaceId,
      workflowId: context.workflowId,
      // 동기 호출은 부른 쪽 맥락을 이어 쓴다. 그래서 `context.workflowId` 는 맨 바깥 워크플로우이고 본문 노드는
      // 거기 없다. 워커가 본문 그래프를 찾도록 Background 가 놓인 워크플로우를 따로 싣는다(CLE-T-5649E5).
      ...(node.workflowId && node.workflowId !== context.workflowId
        ? { bodyWorkflowId: node.workflowId }
        : {}),
      bodyEntryNodeIds,
      // CLE-T-MR6ZH3 — 컨테이너 본문 안 Background 의 본문 노드는 에디터의 소속 전파로
      // 같은 컨테이너 소속이다. 워커가 그 컨테이너 단계의 노드로 그래프를 만들도록
      // 컨테이너 ID 를 싣는다. 맨 바깥 Background 는 싣지 않는다(옛 작업 모양 유지).
      ...(node.containerId ? { containerScopeId: node.containerId } : {}),
      // 질문 01a1cd70 답 A — 큐에 넣은 회차의 반복 변수를 값으로 복사해 싣는다. 본문은
      // 그 회차의 `$item` · `$itemIndex` · `$loop` 를 읽고, 컨테이너가 다음 회차로
      // 넘어가도 이미 넣은 작업의 값은 바뀌지 않는다. 병렬 분기가 바깥 반복 변수를
      // 이어받는 규칙(REQ-PARALLEL-009)과 같다. 반복 밖이면 싣지 않는다.
      ...(context.itemContext
        ? { itemContext: { ...context.itemContext } }
        : {}),
      ...(context.loopContext
        ? { loopContext: { ...context.loopContext } }
        : {}),
      ...(context.recursionDepth > 0
        ? { recursionDepth: context.recursionDepth }
        : {}),
      input: bodyInput,
      variables: { ...context.variables },
      // 구조화 항목이 있는 노드의 flat 값은 표지로 줄여 싣는다(CLE-T-XTTSXB). 키는 남아
      // 본문 `$node` 이름과 값이 그대로다.
      nodeOutputCache: compactBackgroundFlatOutputCache(
        context.nodeOutputCache,
        context.structuredOutputCache,
      ),
      structuredOutputCache: { ...context.structuredOutputCache },
      expressionContext: { ...(context.expressionContext ?? {}) },
      conversationThread: threadSnapshot,
      config: {
        notifyOnFailure: config.notifyOnFailure === true,
        maxDurationMs:
          typeof config.maxDurationMs === 'number' && config.maxDurationMs >= 0
            ? config.maxDurationMs
            : 300000,
      },
    };

    // 큐 넣기가 실패해도 메인 흐름은 이어진다. 본문 실패를 메인에 올리지 않는 격리 계약과
    // 같은 규칙이다(CLE-NODE-BACKGROUND, CLE-T-6V9957).
    let enqueuedJobId: string | undefined;
    try {
      const enqueued = await this.backgroundQueue.add(
        'background-run',
        job,
        BACKGROUND_EXECUTION_QUEUE_DEFAULT_OPTS,
      );
      enqueuedJobId = enqueued?.id;
    } catch (err) {
      this.logger.error(
        `Background 본문 큐 넣기 실패 — execution=${executionId} node=${node.id}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return;
    }
    if (enqueuedJobId) {
      await this.stampBackgroundJobId(
        executionId,
        node.id,
        context,
        parentNodeExecutionId,
        enqueuedJobId,
      );
    }
  }

  /**
   * 큐에 넣은 Background 본문의 BullMQ 작업 ID 를 노드 출력의 `meta.jobId` 로 남긴다. 핸들러는
   * 큐를 몰라 이 값을 내지 않는다(CLE-T-6V9957).
   *
   * 큐에 넣는 시점에는 행이 이미 COMPLETED 이고 `execution.node.completed` 도 나갔다. 그래서
   * 순서를 바꾸지 않고 완료된 행의 `output_data.meta` 에 키 하나를 더한다. 행이 COMPLETED 가
   * 아니거나 `output_data` · `meta` 가 객체가 아니면 바꾸지 않는다. 뒤 노드가 `$node["X"].meta`
   * 로 읽도록 구조화 출력 캐시의 `meta` 에도 넣는다. 큐 작업 스냅샷은 그 전에 만들었으므로
   * 본문 쪽에는 이 값이 없다. 스탬프가 실패해도 메인 흐름은 이어진다.
   *
   * 구조화 출력 캐시 쓰기는 {@link stampStructuredMetaJobId} 가 맡는다. Background 노드가 병렬
   * 분기 안에 있으면 `context` 는 분기 사본이라 등록된 루트 컨텍스트의 캐시에도 같이 적어야 한다.
   * 행 갱신은 엔진이 이미 원시 SQL 을 쓰는 다른 지점(`manager.query`, `executionRepository.query`)과
   * 같은 층에서 한다.
   */
  private async stampBackgroundJobId(
    executionId: string,
    nodeId: string,
    context: ExecutionContext,
    nodeExecutionId: string,
    jobId: string,
  ): Promise<void> {
    this.stampStructuredMetaJobId(context, nodeId, jobId);
    if (!nodeExecutionId) return;
    try {
      await this.nodeExecutionRepository.query(
        `UPDATE node_execution
            SET output_data = jsonb_set(
                  output_data,
                  '{meta}',
                  COALESCE(output_data -> 'meta', '{}'::jsonb)
                    || jsonb_build_object('jobId', $2::text)
                )
          WHERE id = $1
            AND status = $3
            AND jsonb_typeof(output_data) = 'object'
            AND jsonb_typeof(COALESCE(output_data -> 'meta', '{}'::jsonb)) = 'object'`,
        [nodeExecutionId, jobId, NodeExecutionStatus.COMPLETED],
      );
    } catch (err) {
      this.logger.warn(
        `Background 작업 ID 스탬프 실패 — execution=${executionId} node=${nodeId}: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }

  /**
   * 구조화 출력 캐시 항목의 `meta.jobId` 를 쓴다(CLE-T-6V9957). `context` 의 캐시에 쓰고, 병렬
   * 분기 사본이라 등록된 루트 컨텍스트의 캐시가 다른 객체면 거기에도 같은 값을 쓴다. 그래야 분기
   * 안 뒤 노드와 분기 뒤 노드가 같은 `meta.jobId` 를 본다. 항목이 없으면 아무것도 하지 않는다.
   */
  private stampStructuredMetaJobId(
    context: ExecutionContext,
    nodeId: string,
    jobId: string,
  ): void {
    const stamp = (cache: ExecutionContext['structuredOutputCache']): void => {
      const structured = cache[nodeId];
      if (!structured) return;
      cache[nodeId] = {
        ...structured,
        meta: { ...(structured.meta ?? {}), jobId },
      };
    };
    stamp(context.structuredOutputCache);
    const registered = this.contextService.getContext(
      this.contextKeyOf(context),
    )?.structuredOutputCache;
    if (registered && registered !== context.structuredOutputCache) {
      stamp(registered);
    }
  }

  /**
   * Run a Background node's body subgraph. Called by the BullMQ processor
   * with the snapshot captured at enqueue time. Reuses {@link executeInline}
   * with `entryNodeIds` so the existing scheduler/topo-sort handles
   * traversal — we just rebuild the context and apply the timeout.
   *
   * 본문의 노드가 입력을 기다려야 하면 본문을 거기서 끝내고 정상으로 돌아온다. 실패 알림도 큐 재시도도 없다
   * ([컨테이너 안 Background 「본문의 입력 대기」](CLE-EXEC-CONTAINER-BG#본문의-입력-대기)). 본문 노드의 실패와
   * 시간 초과는 던진다.
   */
  async executeBackgroundSubgraph(job: BackgroundExecutionJob): Promise<void> {
    // 본문은 메인과 동일한 executionId 를 NodeExecution 그룹핑·WS 채널용으로
    // 공유하되, in-memory context 는 별도 Map 키(bgKey)로 등록해 부모와 격리한다
    // (근거: [Background 노드 「격리 계약」](CLE-NODE-BACKGROUND#격리-계약) ·
    // [실행 컨텍스트 「규칙」](CLE-EXEC-CONTEXT#규칙) 의 4번).
    // 이로써 부모 runExecution finally 의 deleteContext(executionId) 가 fire-and-forget
    // 본문이 쓰던 context 를 삭제하던 race ("Execution context not found") 를 차단.
    // backgroundRunId 가 모니터링 전역 유일 키(UUID v4, spec §5.1)이므로 1차 사용.
    // 옛 BullMQ job(빈 backgroundRunId)은 parentNodeExecutionId(Background 노드별
    // NodeExecution id — 동일 execution 내 bg 노드 간 구분)로, 그마저 없으면 'root'
    // 로 폴백한다. 정상 경로는 backgroundRunId 로 항상 유일. (backgroundRunId 가 모든
    // job 레코드에 채워진 이후엔 이 폴백 체인 제거 가능.)
    const bgKeySuffix =
      job.backgroundRunId || job.parentNodeExecutionId || 'root';
    const bgKey = `bg:${job.executionId}:${bgKeySuffix}`;
    if (job.parentNodeExecutionId) {
      await this.failRowsOfInterruptedBody(
        job.executionId,
        job.parentNodeExecutionId,
      );
    }
    const context = this.contextService.createContext(
      job.executionId,
      job.workflowId,
      { contextKey: bgKey },
    );
    context.variables = { ...job.variables };
    context.nodeOutputCache = { ...job.nodeOutputCache };
    // 본문 식의 `$node["X"]` 가 메인과 같은 구조화 출력을 읽게 한다(CLE-T-JDYHCF 5번). 옛
    // 작업에는 필드가 없어 예전처럼 flat 값으로 읽는다.
    if (job.structuredOutputCache) {
      context.structuredOutputCache = { ...job.structuredOutputCache };
    }
    context.expressionContext = { ...job.expressionContext };
    // Use the enqueue-time snapshot (already turns-cloned) — pushes from
    // here onward stay inside the background subgraph (§3.2 isolation).
    // Backward-compat: jobs enqueued before the conversationThread field was
    // added (legacy BullMQ payloads) lack the field; fall back to an empty
    // thread instead of crashing on `undefined.turns`.
    context.conversationThread =
      job.conversationThread ?? createEmptyConversationThread();
    // 큐에 넣은 회차의 반복 변수를 되살린다(CLE-T-MR6ZH3). 맨 바깥 Background 와
    // 옛 작업에는 필드가 없어 본문의 반복 변수는 비어 있다.
    if (job.itemContext) context.itemContext = { ...job.itemContext };
    if (job.loopContext) context.loopContext = { ...job.loopContext };

    try {
      const run = this.executeInline(
        job.bodyWorkflowId ?? job.workflowId,
        job.input,
        {
          executionId: job.executionId,
          context,
          recursionDepth: job.recursionDepth ?? 0,
          parentNodeExecutionId: job.parentNodeExecutionId || undefined,
          entryNodeIds: job.bodyEntryNodeIds,
          ...(job.containerScopeId
            ? { containerScopeId: job.containerScopeId }
            : {}),
        },
      );

      if (job.config.maxDurationMs > 0) {
        await Promise.race([
          run,
          new Promise<never>((_, reject) =>
            setTimeout(
              () =>
                reject(
                  new Error(
                    `Background body exceeded maxDurationMs (${job.config.maxDurationMs}ms)`,
                  ),
                ),
              job.config.maxDurationMs,
            ),
          ),
        ]);
      } else {
        await run;
      }
    } catch (err) {
      // 본문이나 본문이 부른 서브 워크플로우의 노드가 입력을 기다려야 했다. 노드 행은 `executeNode` 가 이미 닫았다.
      // 실패가 아니므로 삼킨다. 다시 던지면 처리기가 실패 이벤트와 알림을 보낸다.
      if (err instanceof BackgroundBodyInputWaitSignal) {
        this.logger.log(
          `[background] body ended at input wait. execution=${job.executionId} backgroundRun=${job.backgroundRunId ?? '-'}: ${err.message}`,
        );
      } else if (err instanceof ExecutionCancelledError) {
        // ai-review W2 (2026-07-26) — 본문은 부모와 같은 executionId 를 공유하므로
        // §2.3 가드(executeInline 내부)가 외부 cancel 을 관측하면 여기로도
        // ExecutionCancelledError 가 도달한다. re-throw 하면 BackgroundExecutionProcessor
        // 가 일반 실패로 처리해 (a) `background_run.completed(status:'failed')` WS emit,
        // (b) notifyOnFailure admin 허위 알림, (c) BullMQ 재시도(매 재시도마다 알림
        // 중복)를 유발한다 — 사용자가 명시적으로 멈춘 실행인데 "실패"로 통지되는
        // 오분류. 위 입력 대기와 동일하게 graceful 종료(swallow, no retry).
        this.logger.debug(
          `[background] body observed external cancel (§2.3) — graceful 종료(재시도/허위 실패 알림 없음). execution=${job.executionId}`,
        );
      } else {
        throw err;
      }
    } finally {
      // 본문 전용 bgKey context 를 자체 정리 — 메인 runExecution finally 의
      // deleteContext(executionId) 와 독립. (멱등: 미존재 시 no-op.)
      this.contextService.deleteContext(bgKey);
      // ai-review W14 (2026-07-26) — background 본문은 부모와 같은 executionId 를
      // 공유하며 executeInline→컨테이너 경로에서 containerCancelCheckedAtMs 에 동일
      // 키로 set() 한다. background 는 fire-and-forget 이라 부모 runExecution finally
      // 가 먼저 이 키를 지운 뒤에도 본문이 계속 실행되며 다시 set 될 수 있고, 이후
      // 아무도 지우지 않아 무한 성장 누수로 남는다. 여기서도 정리해 어느 순서로
      // 종료되든 최종적으로 키가 남지 않게 한다. (멱등: 미존재 시 no-op.)
      this.containerCancelCheckedAtMs.delete(job.executionId);
    }
  }

  /**
   * Execute a single branch's body subgraph sequentially — the engine runs
   * branches *between* each other in parallel (via ParallelExecutor), but
   * each branch's own nodes remain in topological order inside the branch.
   *
   * Mirrors {@link executeContainerBody}: seeds reachability with the branch
   * entry nodes, routes by port, and rejects any blocking node encountered
   * mid-flight (validation in {@link ParallelPrecheck.planParallelBody} covers statically-
   * declared blocking nodes; this guards against ones emitted via
   * `waiting_for_input` at runtime).
   *
   * 반환값은 이 병렬 분기의 결과 노드 ID 다(REQ-PARALLEL-030). 분기 루프가 위상
   * 순서대로 하나씩 실행하므로 마지막으로 실행해 출력을 남긴 노드가 "실제로 실행된
   * 노드 가운데 위상 순서가 가장 늦은 노드" 다. 비활성 노드 · `skip_node` 로 건너뛴
   * 노드(출력 없음) · 분기 안 컨테이너의 본문 노드(이 루프가 아니라
   * {@link runContainer} 가 실행)는 후보가 아니다. 실행된 노드가 없으면
   * `undefined` 다.
   *
   * "출력을 남겼는가" 는 분기 컨텍스트의 `branchWrittenNodeIds` 로 판정한다
   * ({@link commitNodeOutput} 이 채운다). 캐시 값을 앞뒤로 비교하지 않고 "썼다" 는
   * 사실을 적으므로 앞 실행이 남긴 출력과 값이 같거나(원시값 출력) 같은 객체여도
   * (`use_default_output` 의 `defaultOutput` 참조) 이번 실행이 쓴 노드로 센다.
   */
  private async executeParallelBranchBody({
    parallelNode,
    plan,
    allNodes,
    allEdges,
    branchContext: context,
    executionId,
    executedNodes,
    executionMeta,
    branchInput,
  }: ParallelBranchBodyOptions): Promise<string | undefined> {
    if (plan.sortedNodeIds.length === 0) return undefined;
    const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
    let resultNodeId: string | undefined;
    const writtenNodeIds = context.branchWrittenNodeIds;

    const reachable = new Set<string>();
    for (const id of plan.entryNodeIds) {
      if (plan.bodyNodeIds.has(id)) reachable.add(id);
    }

    for (const nodeId of plan.sortedNodeIds) {
      if (!reachable.has(nodeId)) continue;
      const node = nodeMap.get(nodeId);
      if (!node) continue;

      // ai-review C3 (2026-07-26) — §2.3 컨테이너/Parallel 범위 확장. 브랜치는
      // ForEach/Loop 처럼 대량 아이템 반복이 아니라 정적 노드 그래프이므로, 메인
      // 루프(runExecution/runNodeDispatchLoop)와 동일하게 **노드 경계마다** 체크한다.
      // 시간 한도는 바깥 선형 루프가 본다.
      await this.assertNodeBoundary(executionId, context.abortSignal);

      if (node.isDisabled) {
        const skipped = await this.createNodeExecution(
          executionId,
          nodeId,
          NodeExecutionStatus.SKIPPED,
          context.parentNodeExecutionId,
        );
        await this.eventEmitter.emitNode(
          executionId,
          nodeId,
          NodeEventType.NODE_SKIPPED,
          {
            nodeExecutionId: skipped.id,
            parentNodeExecutionId: context.parentNodeExecutionId,
            status: NodeExecutionStatus.SKIPPED,
            nodeType: node.type,
            nodeLabel: node.label ?? node.type,
            startedAt: skipped.startedAt?.toISOString?.(),
          },
        );
        executedNodes.add(nodeId);
        continue;
      }

      const nodeInput = this.gatherNodeInput(
        nodeId,
        plan.internalEdges,
        executedNodes,
        context,
        branchInput,
      );

      // PR-G — metadata flag dispatch (CRIT #3 시나리오 D). 메인 루프와 같은
      // `dispatchByNodeKind` 를 쓴다. 병렬 분기 안 ForEach · Loop · Map 도 본문을 반복하고,
      // Background 는 본문을 큐에 넣은 뒤 이 병렬 분기를 기다리지 않고 이어 간다.
      //
      // CLE-T-GGZSC2 — 안쪽 Parallel 도 엔진의 Parallel 실행 경로로 넘긴다
      // (REQ-PARALLEL-024 · 025). 이 루프는 `PARALLEL_ENGINE=v1` 에서만 닿으므로
      // 플래그를 다시 보지 않는다. 연결선은 이 병렬 분기 본문 안의 것만 넘긴다.
      // 안쪽 병렬 분기 탐색이 바깥 합류 노드로 새지 않고, `runParallel` 이 넓히는
      // 도달 가능성도 이 병렬 분기 안에 머문다. 되돌아가는 연결선은
      // `planParallelBody` 가 바깥 본문에서 이미 막았다. `runParallel` 이 `done`
      // 포트와 안쪽 출구 노드의 다음 노드까지 `reachable` 에 넣으므로 아래 전파는
      // 건너뛴다.
      const ranParallel = await this.executeAndDispatchNode({
        node,
        allNodes,
        allEdges,
        context,
        executionId,
        executedNodes,
        executionMeta,
        nodeInput,
        nodeMap,
        outgoingEdgeMap: plan.outgoingEdgeMap,
        // `skip_node` 는 출력을 남기지 않으므로 후보에서 빠진다.
        afterExecute: () => {
          if (writtenNodeIds.has(nodeId)) resultNodeId = nodeId;
        },
        parallel: {
          forwardEdges: plan.internalEdges,
          backEdges: [],
          outgoingEdgeMap: plan.outgoingEdgeMap,
          reachable,
        },
      });
      if (ranParallel) continue;

      const nodeOutput = context.nodeOutputCache[node.id] as
        Record<string, unknown> | undefined;
      if (nodeOutput?.status === 'waiting_for_input') {
        throw new Error(blockingInParallelMessage(node, parallelNode));
      }

      this.graphTraversal.propagateReachability(
        nodeId,
        plan.outgoingEdgeMap,
        context.nodeOutputCache,
        reachable,
      );
    }
    return resultNodeId;
  }

  /**
   * 핸들러 반환값을 정규화한 출력(`adaptHandlerReturn` 결과)을 캐시에 넣고 실행한 노드로 표시한다. 포트 출력
   * (`{ port, data }`)이면 평면 출력에 `_selectedPort` 를 붙여 하류 연결선을 고르게 한다(`toRoutedFlatOutput`).
   *
   * `executeNode` 와, 대기 뒤 재개한 서브 워크플로우의 실패를 호출 노드 출력으로 넣는 `routeCalledFrameFailure`
   * 가 함께 쓴다. 대기 없이 끝난 호출과 재개한 호출의 출력이 같아야 해서다(REQ-SUBWF-018).
   *
   * @returns 평면 캐시에 넣은 출력(포트 표지 포함). 에러 포트 판정(`isErrorPortRouted`)과 행 마감이 읽는다.
   */
  private commitAdaptedHandlerOutput(
    context: ExecutionContext,
    nodeId: string,
    adapted: NodeHandlerOutput,
    executedNodes: Set<string>,
  ): unknown {
    const finalOutput = toRoutedFlatOutput(adapted);
    this.commitNodeOutput(context, nodeId, {
      flat: finalOutput,
      structured: adapted,
    });
    executedNodes.add(nodeId);
    return finalOutput;
  }

  /**
   * 노드 출력을 실행 컨텍스트의 `nodeOutputCache` 에 쓰고, 병렬 분기 안이면 그 분기의
   * 사본에도 옮긴다. 병렬 분기 컨텍스트는 `nodeOutputCache` · `structuredOutputCache`
   * 의 얕은 복사본을 들고 있고(REQ-PARALLEL-009) `contextService` 는 등록된 루트
   * 컨텍스트에만 쓰기 때문에, 사본에 옮기지 않으면 같은 분기의 다음 노드 입력
   * ({@link gatherNodeInput}) · 포트 라우팅(`propagateReachability`) · 표현식이 방금
   * 쓴 출력을 못 본다.
   *
   * **병렬 분기 안에서 실행되는 노드의 출력은 모두 이 메서드로 쓴다.** 쓰기와 사본
   * 반영을 따로 부르면 한쪽을 빠뜨려도 예외 없이 입력이 비거나 결과 노드가 `null` 이
   * 되므로 두 동작을 한 곳에 묶었다. 사본 반영은 `structuredOutputCache` 항목도 함께
   * 옮긴다. 구조화 출력은 늘 `structured` 로 받고 평면 출력에서 다시 만들지 않는다.
   * 평면 출력에는 라우팅 표지(`_selectedPort`)가 섞여 있어서 다시 만들면 그 키가
   * `$node[X].output` 과 다음 노드 `$input` 에 보인다(NERV Task CLE-T-CE5YR3).
   * `contextService.seedNodeOutput` · `setNodeOutputs` 를 직접 부르는 다른 지점은 병렬 분기
   * 본문에서 닿지 않는다. 재개 시 캐시 복원(`rehydrateContext`), 단일 노드 실행의 앞 노드
   * 출력 채우기(`seedSingleNodePredecessorOutputs`), 서브 워크플로우의 트리거 출력(`executeInline` 과 재개할 때의
   * `restoreFrame`), 멈춘 AI 턴 재실행(`replayCrashedAiTurn`)은
   * 분기 사본이 만들어지기 전이거나 별도 그래프의 루프에서 실행된다. 폼 · 버튼 · AI 턴 상호작용과 재시도 턴은 분기에 둘 수 없는
   * 블로킹 노드가 쓴다. 이 목록은 `output-write-sites.spec.ts` 가 고정한다.
   */
  private commitNodeOutput(
    context: ExecutionContext,
    nodeId: string,
    outputs: { flat: unknown; structured: NodeHandlerOutput },
  ): void {
    // 이름 있는 인자로 받는다. `setNodeOutputs(key, id, structured, flat)` 와 인자 순서가 달라
    // 둘 다 unknown 계열이면 컴파일러가 순서 실수를 잡지 못한다.
    this.contextService.setNodeOutputs(
      this.contextKeyOf(context),
      nodeId,
      outputs.structured,
      outputs.flat,
    );
    this.syncParallelBranchCacheEntry(context, nodeId);
  }

  /**
   * 건너뛴 노드가 앞선 실행에서 남긴 출력을 캐시에서 지운다. 컨테이너의 다음 회차나 되돌아가는
   * 연결선으로 다시 실행한 노드는 앞 실행의 출력이 캐시에 남아 있어서, 지우지 않으면 다음 노드가
   * 그 값을 이번 입력으로 받는다. 병렬 분기 안이면 그 분기의 사본에서도 지우고 바깥 컨텍스트에서
   * 지울 수 있게 적어 둔다({@link publishBranchOutputsToParent}).
   */
  private clearNodeOutput(context: ExecutionContext, nodeId: string): void {
    this.contextService.clearNodeOutputs(this.contextKeyOf(context), nodeId);
    this.dropCachedOutput(context, nodeId);
  }

  /** {@link clearNodeOutput} 의 사본 반영 단계. 분기 사본이 아니면 적을 곳이 없다. */
  private dropCachedOutput(context: ExecutionContext, nodeId: string): void {
    delete context.nodeOutputCache[nodeId];
    delete context.structuredOutputCache?.[nodeId];
    const branch = context as Partial<ParallelBranchContext>;
    branch.branchWrittenNodeIds?.delete(nodeId);
    branch.branchClearedNodeIds?.add(nodeId);
  }

  /**
   * {@link commitNodeOutput} 의 사본 반영 단계. 등록된 컨텍스트의 캐시와 `context` 의
   * 캐시가 같은 객체면(분기 밖, 컨테이너 반복 컨텍스트) 아무것도 하지 않는다. 다르면
   * (병렬 분기 사본) 방금 쓴 항목을 사본에 옮기고 노드 ID 를 분기 컨텍스트의
   * `branchWrittenNodeIds` 에 적고 `branchClearedNodeIds` 에서는 뺀다. 건너뛴 뒤 다시 출력을
   * 쓴 노드를 바깥 컨텍스트에서 지우지 않기 위해서다. 사본인데 `branchWrittenNodeIds` 가 없으면 결과 노드가 조용히
   * `null` 이 되므로 예외를 던진다.
   */
  private syncParallelBranchCacheEntry(
    context: ExecutionContext,
    nodeId: string,
  ): void {
    const registered = this.contextService.getContext(
      this.contextKeyOf(context),
    );
    if (!registered) return;
    if (
      registered.nodeOutputCache !== context.nodeOutputCache &&
      Object.hasOwn(registered.nodeOutputCache, nodeId)
    ) {
      const written = (context as Partial<ParallelBranchContext>)
        .branchWrittenNodeIds;
      if (!written) {
        throw new Error(
          `Internal error: node "${nodeId}" wrote to a copied output cache that has no branchWrittenNodeIds.`,
        );
      }
      context.nodeOutputCache[nodeId] = registered.nodeOutputCache[nodeId];
      written.add(nodeId);
      (context as Partial<ParallelBranchContext>).branchClearedNodeIds?.delete(
        nodeId,
      );
    }
    const registeredStructured = registered.structuredOutputCache;
    if (
      registeredStructured &&
      context.structuredOutputCache &&
      registeredStructured !== context.structuredOutputCache &&
      Object.hasOwn(registeredStructured, nodeId)
    ) {
      context.structuredOutputCache[nodeId] = registeredStructured[nodeId];
    }
  }

  /**
   * Read the post-expression-evaluation config snapshot for a container
   * node. In the happy path the engine populated this cache right after the
   * handler returned; if a caller bypasses `executeNode` (rare in prod but
   * possible in test fixtures or future code paths) we fall back to the raw
   * `node.config` and emit a warning so the regression is observable rather
   * than silently coercing raw `{{...}}` templates downstream.
   */
  private readEngineResolvedConfig(
    context: ExecutionContext,
    node: Node,
  ): Record<string, unknown> {
    const cached = context.engineResolvedConfigCache?.[node.id];
    if (cached) return cached;
    this.logger.warn(
      `engineResolvedConfigCache miss for node "${node.label ?? node.type}" (${node.id}); ` +
        `falling back to raw node.config — expression-bearing fields will fail strict coercion.`,
    );
    return node.config ?? {};
  }

  /**
   * Build a per-iteration `breakCondition` closure for {@link LoopExecutor}.
   *
   * The expression `template` (raw `{{ ... }}` string) is **re-evaluated**
   * every iteration with a freshly built expression context, so it sees the
   * current `$loop.index`, `$var.*` mutations from body nodes, and
   * `$node[...].output` for nodes that ran inside the body. Truthy result →
   * loop exits early with `meta.exitReason='break'`.
   *
   * Evaluation errors (undefined variables, type mismatches, syntax) are
   * swallowed and treated as `false` — same defensive policy Filter uses
   * for per-item expression failures (`filter.handler.ts:217-223`). The
   * loop continues; users diagnose silent failures via run logs.
   *
   * Spec: `4-nodes/1-logic/3-loop.md` §6 (post-iteration evaluation).
   */
  private buildLoopBreakConditionEvaluator(
    template: string,
    parentContext: ExecutionContext,
    allNodes: Node[],
    executionMeta: { startedAt?: string; mode?: string },
  ): (context: ExecutionContext) => boolean {
    const nodeMap = new Map(allNodes.map((node) => [node.id, node]));
    return (context: ExecutionContext) => {
      const exprContext = this.expressionResolver.buildExpressionContext(
        // Loop body has no per-iteration `$input` (body re-uses
        // previousOutput internally), so we pass the parent's `$input`
        // unchanged — users typically reference `$loop.*`, `$var.*`, or
        // `$node[...].output` here, not `$input`.
        parentContext.expressionContext?.$input ?? null,
        context,
        nodeMap,
        executionMeta,
      );
      try {
        const result = evaluate(template, exprContext);
        return Boolean(result);
      } catch (err) {
        this.logger.debug(
          `Loop breakCondition evaluation failed (treated as false): ${err instanceof Error ? err.message : String(err)}`,
        );
        return false;
      }
    };
  }

  /**
   * Run a Parallel node when `PARALLEL_ENGINE=v1` is active.
   *
   * 1. Plan each branch's exclusive body subgraph.
   * 2. Hand the branches to {@link ParallelExecutor} which enforces
   *    `maxConcurrency` via p-limit and aggregates failures per
   *    `errorPolicy`.
   * 3. After all branches settle, replace the Parallel node's output with
   *    `_selectedPort: 'done'` so the main loop's propagateReachability
   *    activates only the `done` port edges while suppressing `branch_N`
   *    edges (preventing re-execution of branch body nodes).
   * 4. Re-propagate reachability from each branch's exit nodes into the
   *    caller-provided `reachable` set so join nodes (typical Merge) become
   *    executable in the main loop.
   *
   * Called only when the feature flag is `v1`; otherwise the legacy
   * sequential behavior applies (branch edges activate via `propagateReachability`
   * and run one-by-one through the main pointer loop).
   *
   * 메인 실행 루프 두 곳, 바깥 병렬 분기 루프({@link executeParallelBranchBody}), 컨테이너
   * 본문 루프({@link executeContainerBody}), 동기 서브 워크플로우 · Background 본문 루프
   * ({@link executeInline})가 부른다. 병렬 분기 루프에서 부르면 `context` 가 바깥 병렬
   * 분기 사본이고 연결선은 그 병렬 분기 본문 안의 것만 받는다(깊이 2,
   * REQ-PARALLEL-024 · 025). 컨테이너 본문 루프는 회차 컨텍스트를 넘기므로 병렬 분기 안
   * 컨테이너면 깊이 2 가 된다. 동기 서브 워크플로우는 깊이를 새로 센다
   * ({@link executeInline}).
   *
   * 반환값은 병렬 분기들이 출력을 쓴 노드 ID 다. 컨테이너 본문 루프가 emit 원천이 병렬
   * 분기 안에 있을 때 이번 회차에 실행됐는지 판정하는 데 쓴다.
   */
  private async runParallel({
    parallelNode,
    allNodes,
    allEdges,
    forwardEdges,
    backEdges,
    outgoingEdgeMap,
    context,
    executionId,
    executedNodes,
    executionMeta,
    reachable,
    input,
    pendingCompletion,
  }: RunParallelOptions): Promise<ReadonlySet<string>> {
    const structured = context.structuredOutputCache?.[parallelNode.id];
    // `structured?.config` carries the handler's raw echo per CONVENTIONS
    // Principle 7 (`{{...}}` preserved). Reading raw here used to fail every
    // typeof guard and silently fall back to defaults (branchCount=2,
    // maxConcurrency=0, waitAll=true) for any expression input. The engine-
    // resolved cache holds the evaluated values.
    const echoConfig = structured?.config ?? parallelNode.config ?? {};
    const engineResolvedConfig = this.readEngineResolvedConfig(
      context,
      parallelNode,
    );

    const branchCount = Math.max(
      PARALLEL_BRANCH_COUNT_MIN,
      Math.min(
        PARALLEL_BRANCH_COUNT_MAX,
        Math.floor(
          coerceContainerNumber(
            engineResolvedConfig.branchCount ?? PARALLEL_BRANCH_COUNT_MIN,
            'branchCount',
            'parallel',
          ),
        ),
      ),
    );
    const maxConcurrencyRaw = coerceContainerNumberOptional(
      engineResolvedConfig.maxConcurrency,
      'maxConcurrency',
      'parallel',
    );
    const maxConcurrency =
      maxConcurrencyRaw === undefined
        ? PARALLEL_MAX_CONCURRENCY_MIN
        : Math.max(
            PARALLEL_MAX_CONCURRENCY_MIN,
            Math.min(
              PARALLEL_MAX_CONCURRENCY_MAX,
              Math.floor(maxConcurrencyRaw),
            ),
          );
    // 결정 K (2026-05-30): waitAll=false 지원 spec out — schema validate
    // (validateParallelConfig) 가 사전 reject 하므로 engine 도달 불가.
    // ParallelExecutor 의 waitAll 인자는 호환성 위해 hardcoded true 로 전달.

    // W-7: parallel-specific `config.errorPolicy` 가 1순위. 미지정 시 공통
    // `errorHandling.policy` 의 매핑으로 fallback (옛 동선 호환). 둘 다 미지정
    // 이면 'stop'.
    // parallel-p2 §5 (결정 A + H, 2026-05-30): `cancel-others-on-fail` 도 valid.
    const parallelErrorPolicyRaw = engineResolvedConfig.errorPolicy;
    let errorPolicy: ParallelErrorPolicy;
    if (
      parallelErrorPolicyRaw === 'stop' ||
      parallelErrorPolicyRaw === 'continue' ||
      parallelErrorPolicyRaw === 'cancel-others-on-fail'
    ) {
      errorPolicy = parallelErrorPolicyRaw;
    } else {
      const errorPolicyConfig = this.getErrorPolicyConfig(parallelNode);
      errorPolicy =
        errorPolicyConfig.policy === 'skip_node' ||
        errorPolicyConfig.policy === 'use_default_output' ||
        errorPolicyConfig.policy === 'route_to_error_port'
          ? 'continue'
          : 'stop';
    }

    // parallel-p2 결정 #3 + G (2026-05-30): 중첩 Parallel 깊이 판별. 외부 Parallel
    // 이 자기 effectiveConcurrency 를 branch 의 ParallelBranchContext 에 set 하므로,
    // 본 runParallel 의 context 가 ParallelBranchContext 면 자기는 inner
    // (depth=2). 없으면 outermost (depth=1).
    // `parentParallelConcurrency` 는 더 이상 ExecutionContext 공통 필드가 아니라
    // ParallelBranchContext 전용이므로 (spec/conventions/execution-context.md §원칙 2)
    // `in` 연산자로 좁혀 접근한다.
    const parentParallelConcurrency: number | undefined =
      'parentParallelConcurrency' in context
        ? (context as ParallelBranchContext).parentParallelConcurrency
        : undefined;

    const plan = this.parallelPrecheck.planParallelBody(
      parallelNode,
      this.parallelPrecheck.buildPrecheckGraph(allNodes, allEdges),
      forwardEdges,
      backEdges,
      branchCount,
      parallelDepthOf(context),
    );

    // Resolve the Parallel node's current NodeExecution row so branch
    // children can be grouped under it in the run-results timeline
    // (mirrors the Background node's parentNodeExecutionId stamping).
    // `executeNode` 가 열어 둔 행이 있으면 그 행이다. 같은 노드의 행을 다시 찾지 않는다.
    const parentNodeExecution =
      pendingCompletion?.nodeExecution ??
      (await this.nodeExecutionRepository.findOne(
        latestRowInCall(executionId, parallelNode.id, context),
      ));
    const parentNodeExecutionId = parentNodeExecution?.id;
    // W-2 (parallel-p2-followups §7): 명시 `: ExecutionContext` 주석 제거 — 추론에
    // 위임. 주석을 달면 context 가 ParallelBranchContext 일 때 spread 로 따라오는
    // `parentParallelConcurrency` ghost field 가 타입에서 은닉돼, 읽는 쪽이 "없는 필드"
    // 로 오인한다. 추론에 맡기면 실제 객체 shape 이 타입에 그대로 드러난다.
    const branchParentContext = {
      ...context,
      ...(parentNodeExecutionId ? { parentNodeExecutionId } : {}),
      _inputWaitForbiddenBy: {
        messagePrefix: 'PARALLEL_INVALID_CHILD',
        place: `Parallel node "${parallelNode.label ?? parallelNode.type}"`,
      } satisfies InputWaitForbiddenBy,
    };

    // 병렬 분기마다의 결과 노드 ID(REQ-PARALLEL-030). 실패한 분기는 채워지지 않는다.
    const resultNodeIds: (string | undefined)[] = new Array<string | undefined>(
      plan.branches.length,
    );
    const branchWrittenNodeIds = new Set<string>();
    let parallelResult: Awaited<ReturnType<ParallelExecutor['execute']>>;
    try {
      parallelResult = await this.parallelExecutor.execute(
        { branchCount, maxConcurrency, waitAll: true, errorPolicy },
        branchParentContext,
        async (branchIndex, branchContext) => {
          const branchPlan = plan.branches[branchIndex];
          try {
            resultNodeIds[branchIndex] = await this.executeParallelBranchBody({
              parallelNode,
              plan: branchPlan,
              allNodes,
              allEdges,
              branchContext,
              executionId,
              executedNodes,
              executionMeta,
              branchInput: input,
            });
          } finally {
            for (const nodeId of this.publishBranchOutputsToParent(
              context,
              branchContext,
            )) {
              branchWrittenNodeIds.add(nodeId);
            }
          }
        },
        // 결정 #3 + G: 본 Parallel 이 inner (depth=2) 면 부모 분기가 넘긴
        // effectiveConcurrency 를 executor 에 명시 전달해 자기 concurrency 를
        // floor(32/parent) 로 silent clamp 시킨다. outermost (depth=1) 면 undefined.
        parentParallelConcurrency,
      );
    } catch (err) {
      // CLE-T-JXD0W5 — 열린 행이 RUNNING 으로 남지 않게 마감한다. 실패면 FAILED, 외부
      // 취소면 CANCELLED 다. 열린 행이 없으면(핸들러 단계에서 마감) 예전처럼 두고 다시 던진다.
      if (pendingCompletion) {
        await this.markDeferredNodeFailed(
          executionId,
          parallelNode,
          context,
          err,
          pendingCompletion,
        );
      }
      throw err;
    }

    // [Parallel 출력](CLE-NODE-PARALLEL-OUTPUT) — 완료 출력 `{ branches, count, skipped? }`.
    // 실패한 병렬 분기(`errorPolicy='continue'` 에서만 여기까지 온다) 자리는 `null`
    // 이고 실패 정보는 `skipped` 에 병렬 분기 번호 오름차순으로 모은다
    // (ForEach 와 같은 형태, REQ-PARALLEL-012). 실패가 없으면 `skipped` 를 싣지
    // 않는다(REQ-PARALLEL-029).
    const failedBranches = new Map(
      parallelResult.failures.map((f) => [f.branchIndex, f]),
    );
    const branchResults: unknown[] = [];
    for (const branch of plan.branches) {
      const resultNodeId = resultNodeIds[branch.branchIndex];
      if (
        failedBranches.has(branch.branchIndex) ||
        resultNodeId === undefined
      ) {
        branchResults.push(null);
        continue;
      }
      branchResults.push(resolveNodeResultValue(context, resultNodeId) ?? null);
    }
    const skipped = parallelResult.failures.map((f) => ({
      index: f.branchIndex,
      error: { code: f.code, message: f.error.message },
    }));
    const doneOutput = {
      branches: branchResults,
      count: branchResults.length,
      ...(skipped.length > 0 ? { skipped } : {}),
    };

    // parallel-p2 결정 #3 + G + D (runtime 부분, 2026-05-30): 중첩 Parallel 의
    // concurrency cap silent clamp 발생 시 meta.clampedConcurrency 에 기록 —
    // run-results timeline + expression `$node["X"].meta.clampedConcurrency` 로
    // 사용자가 "의도 vs 실제" 차이를 즉시 확인. frontend 사전 경고
    // (cross-node-warning-rules.md) 와 별개로 runtime 추적성 확보.
    const completedOutput = this.commitParallelDoneOutput(
      context,
      parallelNode.id,
      {
        config: echoConfig,
        output: doneOutput,
        ...(parallelResult.clampedConcurrency
          ? {
              meta: { clampedConcurrency: parallelResult.clampedConcurrency },
            }
          : {}),
      },
    );
    if (pendingCompletion) {
      await this.markNodeCompleted(
        executionId,
        parallelNode,
        pendingCompletion.nodeExecution,
        context,
        completedOutput
          ? { ...completedOutput }
          : pendingCompletion.handlerOutput,
      );
    }

    // Activate `done` downstream via the main outgoingEdgeMap (Parallel →
    // done-port edges). Branch exit → join (Merge) edges are also activated.
    this.graphTraversal.propagateReachability(
      parallelNode.id,
      outgoingEdgeMap,
      context.nodeOutputCache,
      reachable,
    );
    this.graphTraversal.openParallelExits(
      plan,
      outgoingEdgeMap,
      context.nodeOutputCache,
      reachable,
    );
    return branchWrittenNodeIds;
  }

  /**
   * Parallel 완료 출력을 쓴다. 병렬 분기 안의 안쪽 Parallel 이면 `context` 가 바깥 병렬
   * 분기의 사본이라 루트 캐시와 사본에 함께 쓴다. 사본에만 쓰면 바깥 Parallel 이 루트
   * 캐시에서 읽는 결과 노드 출력이 핸들러 출력으로 남는다.
   *
   * 평면 출력은 `{ _selectedPort: 'done', ...output }` 이다. 호출한 루프의
   * `propagateReachability` 가 `done` 포트만 열고 `branch_N` 연결선은 닫는다.
   * `_selectedPort` 는 노드 출력 `port` 와 같은 모양이라 단일 문자열이다(CLE-EXEC-ENGINE).
   * 구조화 출력은 평면 출력과 함께 {@link commitNodeOutput} 으로 쓰므로 라우팅 표지가
   * `$node["Parallel"].output` 에 섞이지 않는다.
   *
   * 구조화 출력을 돌려준다. 노드 실행 행에도 같은 값을 저장한다(CLE-T-JXD0W5).
   */
  private commitParallelDoneOutput(
    context: ExecutionContext,
    parallelNodeId: string,
    done: {
      config: Record<string, unknown>;
      output: Record<string, unknown>;
      meta?: Record<string, unknown>;
    },
  ): NodeHandlerOutput {
    const completedOutput: NodeHandlerOutput = {
      config: done.config,
      output: done.output,
      port: 'done',
      ...(done.meta ? { meta: done.meta } : {}),
    };
    this.commitNodeOutput(context, parallelNodeId, {
      flat: { _selectedPort: 'done', ...done.output },
      structured: completedOutput,
    });
    return completedOutput;
  }

  /**
   * 병렬 분기 하나가 끝나면 그 분기가 쓴 노드 출력을 `parentContext` 의 캐시에도
   * 옮긴다. 바깥 병렬 분기 안의 안쪽 Parallel 이면 `parentContext` 는 바깥 병렬
   * 분기의 사본이다. 안쪽 병렬 분기가 쓴 출력은 루트와 안쪽 사본에만 있으므로, 옮기지
   * 않으면 안쪽 완료 출력의 `branches[i]`, 출구 노드의 포트 라우팅, 바깥 병렬 분기
   * 루프가 실행하는 안쪽 합류 노드의 입력이 그 출력을 못 본다. 옮긴 노드는 바깥
   * 병렬 분기의 "쓴 노드" 에도 적힌다. 바깥 병렬 분기의 결과 노드는 그 루프가
   * 실행한 노드에서만 고르므로 안쪽 병렬 분기 노드는 후보가 되지 않는다.
   *
   * 맨 바깥 Parallel 이면 `parentContext` 가 루트 컨텍스트라 옮길 것이 없다.
   * 병렬 분기가 실패해도 그때까지 쓴 출력은 옮긴다(`finally`).
   *
   * 반환값은 그 병렬 분기가 출력을 쓴 노드 ID 다(병렬 분기 루프가 시작되기 전에 실패했으면
   * 빈 집합).
   */
  private publishBranchOutputsToParent(
    parentContext: ExecutionContext,
    branchContext: ParallelBranchContext,
  ): ReadonlySet<string> {
    const written = branchContext.branchWrittenNodeIds;
    for (const nodeId of written) {
      this.syncParallelBranchCacheEntry(parentContext, nodeId);
    }
    for (const nodeId of branchContext.branchClearedNodeIds) {
      this.dropCachedOutput(parentContext, nodeId);
    }
    return written;
  }

  /**
   * Run the container executor (ForEach/Loop) for a container node, wiring
   * the per-iteration callback to {@link executeContainerBody}. Reads the
   * resolved input array / count from the container handler's output, which
   * was just stored in the structured cache by executeNode. The resulting
   * collected array overwrites the container's output so downstream
   * `done`-port edges carry the body results.
   *
   * `pendingCompletion` 을 받으면 본문이 끝난 뒤 그 행을 완료 출력 · 합친 `meta` · 노드 전체
   * 실행 시간으로 마감하고 `execution.node.completed` 를 보낸다(CLE-T-JXD0W5).
   */
  private async runContainer(
    containerNode: Node,
    allNodes: Node[],
    allEdges: Edge[],
    context: ExecutionContext,
    executionId: string,
    executedNodes: Set<string>,
    executionMeta: { startedAt?: string; mode?: string },
    pendingCompletion?: DeferredNodeCompletion,
  ): Promise<void> {
    let completedOutput: NodeHandlerOutput | undefined;
    // 본문에서 부른 서브 워크플로우도 입력을 기다릴 수 없다. 중첩이면 가장 가까운 컨테이너를 적고 끝나면 되돌린다.
    const outerInputWaitForbiddenBy = context._inputWaitForbiddenBy;
    context._inputWaitForbiddenBy = {
      messagePrefix: 'CONTAINER_INVALID_CHILD',
      place: `container "${containerNode.label ?? containerNode.type}"`,
    };
    try {
      completedOutput = await this.runContainerInner(
        containerNode,
        allNodes,
        allEdges,
        context,
        executionId,
        executedNodes,
        executionMeta,
      );
    } catch (err) {
      // ai-review W9 (2026-07-26) — §2.3 가 컨테이너 경로(ForEach/Loop/Map)에
      // `ExecutionCancelledError` 를 처음 실전 발생시켰다. 일반 catch-all 은
      // instanceof 분기 없이 컨테이너 NodeExecution 을 FAILED 로 영속하고
      // 내부 전용 message(executionId 포함)를 실어 NODE_FAILED 를 WS 로 방출
      // 했었다 — Execution 은 결국 cancelled 로 마감되므로 "실행은 취소인데
      // 그 안의 컨테이너 노드는 실패" 라는 상태·감사로그 불일치가 발생했다.
      // C1(workflow.handler)·C3(ForEachExecutor) 와 대칭으로 취소는 FAILED 로
      // 마킹하지 않는다. 열린 행은 CANCELLED 로 마감한다.
      //
      // 그 밖의 실패(예: CONTAINER_MISSING_EMIT)는 컨테이너 행을 FAILED 로 바꿔 UI 가
      // 컨테이너 노드에 실패 이유를 보이게 한다. 열린 행이 없으면(핸들러 단계에서 이미
      // 마감) 그 노드의 최근 행을 찾아 바꾼다.
      await this.markContainerNodeFailed(
        executionId,
        containerNode,
        context,
        err,
        pendingCompletion,
      );
      throw err;
    } finally {
      context._inputWaitForbiddenBy = outerInputWaitForbiddenBy;
    }
    if (pendingCompletion) {
      await this.markNodeCompleted(
        executionId,
        containerNode,
        pendingCompletion.nodeExecution,
        context,
        completedOutput
          ? { ...completedOutput }
          : pendingCompletion.handlerOutput,
      );
    }
  }

  private async runContainerInner(
    containerNode: Node,
    allNodes: Node[],
    allEdges: Edge[],
    context: ExecutionContext,
    executionId: string,
    executedNodes: Set<string>,
    executionMeta: { startedAt?: string; mode?: string },
  ): Promise<NodeHandlerOutput | undefined> {
    // Resolve and validate the container wiring once upfront. planContainerBody
    // throws on missing/duplicate emit edges or back-edges so the user sees
    // the error immediately rather than mid-iteration.
    const plan = this.planContainerBody(containerNode, allNodes, allEdges);
    // CLE-T-0DGHGF — 본문 안 Parallel 의 깊이 · 자식 검사도 회차 전에 한다. 회차 안에서
    // 처음 던지면 컨테이너 `errorPolicy`(`skip` · `continue`)가 그 실패를 흡수한다.
    const checkGraph = this.parallelPrecheck.buildPrecheckGraph(
      allNodes,
      allEdges,
    );
    if (this.resolveParallelEngineFlag() === 'v1') {
      this.parallelPrecheck.assertContainerBodyParallelsAllowed(
        containerNode,
        checkGraph,
        parallelDepthOf(context),
      );
    }
    // 늘 입력을 기다리는 본문 노드도 같은 이유로 회차 전에 막는다(CLE-T-2YDAQQ). Parallel 검사를 먼저 하므로
    // 본문 안 병렬 분기의 입력 대기 노드는 `PARALLEL_INVALID_CHILD` 로 나온다. 이 검사는 Parallel 플래그와 상관없다.
    assertContainerBodyInputWaitAllowed(
      containerNode,
      checkGraph,
      this.nodeKindOf,
    );

    const runIter = async (iterInput: unknown) => {
      return this.executeContainerBody(
        containerNode,
        plan,
        context,
        executionId,
        executedNodes,
        executionMeta,
        iterInput,
      );
    };

    const structured = context.structuredOutputCache?.[containerNode.id];
    // Two distinct config views are needed here:
    //   * `echoConfig` (raw `{{ ... }}` per CONVENTIONS Principle 7) —
    //     preserved in the final structuredOutputCache so `$node["X"].config`
    //     expressions keep returning the original templates.
    //   * `engineResolvedConfig` (expression-evaluated) — drives iteration
    //     parameters (`count`, `maxIterations`, `errorPolicy`). Reading raw
    //     here would feed Number()/typeof guards the un-evaluated string and
    //     produce NaN (Loop) or silent default fallback (Parallel).
    const echoConfig = structured?.config ?? containerNode.config ?? {};
    const engineResolvedConfig = this.readEngineResolvedConfig(
      context,
      containerNode,
    );
    let structuredOutput: Record<string, unknown>;
    let structuredMeta: Record<string, unknown> | undefined;

    if (containerNode.type === 'foreach') {
      const handlerOutput = structured?.output;
      const array = Array.isArray(handlerOutput) ? handlerOutput : [];
      const collected = await this.foreachExecutor.execute(
        {
          array,
          errorPolicy: coerceErrorPolicy(
            engineResolvedConfig.errorPolicy,
            'errorPolicy',
            containerNode.type,
            'stop',
          ),
        },
        context,
        runIter,
      );
      // CONVENTIONS §9.2 — `foreach` finalises as `{ items, count }` so
      // downstream expressions can uniformly read `output.items[i]` / .count
      // across container kinds.
      //
      // Phase 1 (D — spec/4-nodes/1-logic/9-foreach.md §5.3): on
      // `errorPolicy = 'skip' | 'continue'` the executor separates failed
      // iterations into `skipped: [{ index, error }]`. `items[index]` is left
      // as a `null` placeholder so success/skip slots still align by index
      // with the input array. `meta.skippedCount` mirrors `skipped.length`.
      const foreachOutput: Record<string, unknown> = {
        items: collected.items,
        count: collected.items.length,
      };
      if (collected.skipped.length > 0) {
        foreachOutput.skipped = collected.skipped;
      }
      structuredOutput = foreachOutput;
      // Phase 2 (C — spec/4-nodes/1-logic/9-foreach.md §5.2): expose runtime
      // metric `meta.iterations` (Container metric, Principle 2 — meta is
      // execution metrics, not config echoes). This is the body launch count
      // and matches `output.items.length` (skip-policy `null` placeholders
      // are still counted, since the body did run for those indices).
      // Additive / non-breaking; coexists with Phase 1 D `meta.skippedCount`.
      structuredMeta = buildIterationMeta(
        collected.items.length,
        collected.skippedCount,
      );
    } else if (containerNode.type === 'map') {
      const handlerOutput = structured?.output;
      const array = Array.isArray(handlerOutput) ? handlerOutput : [];
      const collected = await this.foreachExecutor.execute(
        {
          array,
          errorPolicy: coerceErrorPolicy(
            engineResolvedConfig.errorPolicy,
            'errorPolicy',
            containerNode.type,
            'stop',
          ),
        },
        context,
        runIter,
      );
      // CONVENTIONS §9.2 — `map` finalises as `{ mapped, count }`.
      //
      // Map keeps the legacy inline `_skipped` marker shape (per
      // spec/4-nodes/1-logic/7-map.md §5.4) since Map's intent is "uniform
      // type transformation array" where downstream typically iterates
      // mapped[i] regardless of skip status. Reconstruct the inline marker
      // from the executor's separated struct.
      const mapped: unknown[] = [...collected.items];
      for (const entry of collected.skipped) {
        mapped[entry.index] = { _skipped: true, error: entry.error };
      }
      structuredOutput = {
        mapped,
        count: mapped.length,
      };
      // ForEach 와 같은 실행 지표다. `skippedCount` 는 `mapped` 안의 `_skipped` 마커 수와 같다.
      structuredMeta = buildIterationMeta(
        mapped.length,
        collected.skippedCount,
      );
    } else if (containerNode.type === 'loop') {
      const count = coerceContainerNumber(
        engineResolvedConfig.count,
        'count',
        'loop',
      );
      const maxIterations = coerceContainerNumberOptional(
        engineResolvedConfig.maxIterations,
        'maxIterations',
        'loop',
      );
      // breakCondition is a `{{ ... }}` boolean expression (frontend ships it
      // as a string). The engine's pre-dispatch resolveConfig would substitute
      // it once with the *initial* loop context (i=0), losing per-iteration
      // reactivity, so we read the **raw** template here and re-resolve every
      // iteration via `expressionResolver.buildExpressionContext` — that's
      // what gives `$loop.index` / `$var.*` / `$node[...].output` their fresh
      // values per tick (spec/4-nodes/1-logic/3-loop.md §6).
      const rawConfig = containerNode.config ?? {};
      const rawBreakExpr = rawConfig.breakCondition;
      const breakCondition =
        typeof rawBreakExpr === 'string' && rawBreakExpr.trim().length > 0
          ? this.buildLoopBreakConditionEvaluator(
              rawBreakExpr,
              context,
              allNodes,
              executionMeta,
            )
          : undefined;
      const collected = await this.loopExecutor.execute(
        { count, maxIterations, breakCondition },
        context,
        runIter,
      );
      const iterations = collected.iterations.map((r) => r.output);
      // CONVENTIONS §9.2 — `loop` finalises as `{ iterations, count }`.
      structuredOutput = { iterations, count: iterations.length };
      // Phase 2 (C — spec/4-nodes/1-logic/3-loop.md §5.2): expose runtime
      // metrics via `meta.*` (Principle 2). `meta.exitReason` distinguishes
      // natural completion from early break / safety-cap termination so
      // observability tools can flag loops that terminated unexpectedly.
      // `meta.maxIterationsReached` is retained for back-compat — true iff
      // the loop ran to its safety cap without breaking.
      structuredMeta = {
        iterations: iterations.length,
        maxIterationsReached: collected.exitReason === 'maxIterations',
        exitReason: collected.exitReason,
      };
    } else {
      return undefined;
    }

    // 컨테이너 쪽 `meta.*`(예: ForEach `skippedCount`)를 컨테이너 핸들러가 먼저 쓴 구조화
    // meta 와 합친다. 엔진은 여기에 `durationMs` 를 넣지 않는다. 실행 시간은 노드 실행 행과
    // 이벤트에 있다. 키가 겹치면 방금 끝난 반복을 설명하는 컨테이너 쪽 값을 쓴다.
    const prevStructuredMeta = structured?.meta;
    const mergedMeta =
      prevStructuredMeta || structuredMeta
        ? { ...(prevStructuredMeta ?? {}), ...(structuredMeta ?? {}) }
        : undefined;

    // 실행 컨텍스트에 쓴 값을 그대로 돌려줘 `runContainer` 가 노드 실행 행에도 같은 값을
    // 저장하게 한다(CLE-T-JXD0W5).
    const completedOutput: NodeHandlerOutput = {
      config: echoConfig,
      output: structuredOutput,
      ...(mergedMeta !== undefined ? { meta: mergedMeta } : {}),
    };
    this.commitNodeOutput(context, containerNode.id, {
      flat: structuredOutput,
      structured: completedOutput,
    });
    return completedOutput;
  }

  /**
   * 상태 전이를 NodeExecution 변경과 함께 단일 트랜잭션으로 묶어 실행한다.
   *
   * WARN #4 (DB) — RUNNING ↔ WAITING_FOR_INPUT 전이 시 Execution 과 NodeExecution
   * 의 두 save 사이 crash window 가 존재해 상태 불일치가 발생할 수 있다. 동일
   * 트랜잭션으로 묶어 둘 다 commit 되거나 둘 다 rollback 되도록 보장한다.
   * (spec/5-system/4-execution-engine.md §1.1)
   *
   * `linkedNodeExec` 가 주어지면 호출 측이 in-memory 로 mutation 한 NodeExecution
   * 을 동일 트랜잭션 안에서 함께 저장한다. 주어지지 않으면 Execution save 만
   * 수행 (transaction overhead 회피).
   *
   * WebSocket emit 은 본 헬퍼 호출 후 (트랜잭션 commit 후) 수행해야 한다 — 그렇지
   * 않으면 rollback 된 상태를 클라이언트가 잠시 관측할 수 있다.
   *
   * **예외 — `claimResumeEntry`**: 재개 진입 원자 claim(CLE-EXEC-RECOVERY-REHYDRATE) 은 조건부
   * 원자성(affected 기반 race 결정)이 필요해 본 choke point(`assertTransition`)를
   * 우회하고 raw conditional UPDATE 로 Execution·NodeExecution WFI→RUNNING 을 직접
   * 갱신한다. 그 경로는 `segmentStartMs` 세그먼트 tracking 도 자체 보정한다 — 본
   * 헬퍼의 RUNNING 진입 로직 변경 시 `claimResumeEntry` 도 함께 점검할 것.
   */
  /**
   * PR2a — §8 active-running 누적 타임아웃 enforce. dispatch loop 가 노드 사이마다
   * 호출한다. 현재까지의 누적 active 시간(영속 `activeRunningMs` + 진행 중 세그먼트의
   * 경과분)이 한도 이상이면 `ExecutionTimeLimitError` throw → run failure 빌더가
   * `Execution.error.code = EXECUTION_TIME_LIMIT_EXCEEDED` 로 종결. 첫 호출은
   * "세그먼트 시작 시 이미 한도 초과" 케이스(multi-segment 누적)를, 이후 호출은
   * 단일 세그먼트가 한도를 넘는 케이스를 잡는다. `maxActiveRunningMs <= 0` 은 무제한.
   * waiting_for_input park 시간은 RUNNING 이 아니라 누적에 포함되지 않는다(불변식).
   */
  private assertActiveTimeWithinLimit(
    execution: Pick<Execution, 'id' | 'activeRunningMs'>,
  ): void {
    if (this.maxActiveRunningMs <= 0) return;
    const activeNow = this.activeRunningNow(execution);
    if (activeNow >= this.maxActiveRunningMs) {
      // W3(ai-review SECURITY) — 수치(누적 ms / 한도 ms)는 서버 로그에만 기록.
      // ExecutionTimeLimitError.message 는 고정 문자열이므로 REST/WS 에 수치가 노출되지 않는다.
      this.logger.warn(
        `Execution ${execution.id} active-running limit reached: ` +
          `${activeNow}ms accumulated, limit ${this.maxActiveRunningMs}ms`,
      );
      throw new ExecutionTimeLimitError(activeNow, this.maxActiveRunningMs);
    }
  }

  /** 영속 누적 실행 시간에 지금 돌고 있는 세그먼트의 경과분을 더한 값(ms). */
  private activeRunningNow(
    execution: Pick<Execution, 'id' | 'activeRunningMs'>,
  ): number {
    const segStart = this.segmentStartMs.get(execution.id);
    const inProgress = segStart !== undefined ? Date.now() - segStart : 0;
    return (execution.activeRunningMs ?? 0) + inProgress;
  }

  /**
   * 노드 경계 가드(CLE-T-ST51H4). 선형 dispatch 루프 두 곳(`runExecution` · `runNodeDispatchLoop`),
   * 인라인 Sub-Workflow, 컨테이너 반복, Parallel 분기 본문이 다음 노드를 dispatch 하기 전에 부른다.
   *
   * 1. 실행 신호가 서버 쪽 생산자 태그로 abort 됐으면 그 중단 에러를 던진다([노드 취소] 규칙 23).
   *    동기 서브 워크플로우 시간 한도로 abort 됐으면 그 이유(`SubWorkflowTimeoutAbortReason`)를 던진다. 컨테이너
   *    아이템 경계에서도 한도를 넘긴 뒤 다음 아이템으로 넘어가지 않는다(REQ-SUBWF-012). 결과를 기다리던 쪽이 끊은
   *    자식 실행도 같은 방식으로 그 이유(`AwaitedChildAbortReason`)를 던진다(CLE-EXEC-AWAIT).
   * 2. `timeLimitOf` 를 넘긴 호출부(선형 루프 두 곳)만 시간 한도를 본다. 인라인 · 분기 · 컨테이너는 바깥
   *    선형 루프가 시간 한도를 보므로 여기서 따로 계산하지 않는다.
   * 3. 실행 행을 다시 읽는다. `cancelled` 면 `ExecutionCancelledError`, 안전 종료가 `failed` +
   *    `SERVER_INTERRUPTED` 로 표시했으면 `ServerShutdownInterruptedError` 다. 다른 사유의 `failed` 는
   *    멈추지 않는다. 백그라운드 서브그래프는 부모와 executionId 를 함께 쓰므로 평범한 부모 실패에
   *    본문이 끊기면 안 된다.
   *
   * 기록되는 상태는 늘 `failed` 다. 이미 `failed` 인 행을 다시 마감하지 않는 것은 각 마감 경로의
   * 상태 가드가 맡는다.
   */
  private async assertNodeBoundary(
    executionId: string,
    signal: AbortSignal | undefined,
    opts: {
      timeLimitOf?: Pick<Execution, 'id' | 'activeRunningMs'>;
      throttle?: boolean;
    } = {},
  ): Promise<void> {
    const interruption = serverInterruptionOf(signal);
    if (interruption) throw interruption;
    rethrowCallerAbort(signal);
    if (opts.timeLimitOf) this.assertActiveTimeWithinLimit(opts.timeLimitOf);
    await this.observeExecutionRow(executionId, {
      throttle: opts.throttle ?? false,
      observeShutdown: true,
    });
  }

  /**
   * 노드 실행이 던진 에러가 서버 쪽 중단이면 마감에 쓸 에러를 돌려준다([노드 취소] 규칙 23).
   * 엔진 자신이 던진 중단 에러는 그대로, 핸들러가 던진 `AbortError` 는 실행 신호의 생산자 태그로 판정한다.
   * fetch 연쇄는 자기 controller 를 `reason` 없이 abort 해서 에러에는 태그가 남지 않기 때문이다.
   */
  private resolveServerInterruption(
    err: unknown,
    signal: AbortSignal | undefined,
  ): ExecutionInterruptedError | undefined {
    if (err instanceof ExecutionInterruptedError) return err;
    return isAbortError(err) ? serverInterruptionOf(signal) : undefined;
  }

  /**
   * 선형 세그먼트 하나의 실행 신호를 만든다(CLE-T-6WSCPE). `context.abortSignal` 에 controller 의 신호를
   * 걸고, 시간 한도에 닿거나 안전 종료가 이 실행을 끊으면 생산자 태그를 실어 abort 한다. 돌고 있는 노드는
   * 이 신호로 멈추고 엔진은 노드 실행 · 실행을 `failed` + 코드로 마감한다([노드 취소] 규칙 23).
   *
   * 같은 실행의 신호가 이미 있으면(재진입) 아무것도 하지 않는다. 컨텍스트에 이전 신호가 있으면 그 취소도
   * 이어 받는다. 반환한 함수는 타이머 · 구독을 풀고 이전 신호를 되돌린다. 호출부는 세그먼트가 끝날 때(`finally`) 꼭 부른다.
   */
  private armSegmentAbort(
    execution: Pick<Execution, 'id' | 'activeRunningMs'>,
    context: ExecutionContext,
  ): () => void {
    const executionId = execution.id;
    if (this.segmentAbortControllers.has(executionId)) return () => {};
    const controller = new AbortController();
    this.segmentAbortControllers.set(executionId, controller);
    const previousSignal = context.abortSignal;
    // 컨텍스트에 이미 신호가 있으면 그 취소도 이어 받는다(`reason` 은 그대로 넘긴다).
    const onPreviousAbort = () => controller.abort(previousSignal?.reason);
    if (previousSignal?.aborted) {
      onPreviousAbort();
    } else {
      previousSignal?.addEventListener('abort', onPreviousAbort, {
        once: true,
      });
    }
    context.abortSignal = controller.signal;

    let timer: NodeJS.Timeout | undefined;
    if (this.maxActiveRunningMs > 0) {
      const remainingMs =
        this.maxActiveRunningMs - this.activeRunningNow(execution);
      // setTimeout 은 2^31-1 ms 를 넘기면 바로 실행된다. 그보다 긴 한도는 노드 경계 검사만 쓴다.
      if (remainingMs <= ExecutionEngineService.MAX_TIMER_DELAY_MS) {
        timer = setTimeout(
          () => {
            const activeNow = this.activeRunningNow(execution);
            this.logger.warn(
              `Execution ${executionId} active-running limit reached during a node: ` +
                `${activeNow}ms accumulated, limit ${this.maxActiveRunningMs}ms — aborting the running node`,
            );
            controller.abort(
              new ServerAbortReason(
                new ExecutionTimeLimitError(activeNow, this.maxActiveRunningMs),
              ),
            );
          },
          Math.max(remainingMs, 0),
        );
        timer.unref();
      }
    }
    const unsubscribe = this.shutdownState.onInterrupted(executionId, () => {
      controller.abort(
        new ServerAbortReason(new ServerShutdownInterruptedError()),
      );
    });

    return () => {
      if (timer) clearTimeout(timer);
      unsubscribe();
      previousSignal?.removeEventListener('abort', onPreviousAbort);
      // 같은 컨텍스트를 다른 세그먼트가 이미 덮어썼다면(백그라운드 본문이 부모와 컨텍스트를 나눌 때)
      // 그 신호를 지우지 않는다. 내 신호가 아직 걸려 있을 때만 이전 신호로 되돌린다.
      if (context.abortSignal === controller.signal) {
        context.abortSignal = previousSignal;
      }
      this.segmentAbortControllers.delete(executionId);
    };
  }

  /**
   * §2.3 / §5.1 — dispatch 사전 cancel 체크. AI 멀티턴 오케스트레이터가 턴 경계에서 부른다.
   * 노드 경계는 {@link assertNodeBoundary} 가 같은 행 조회에 서버 쪽 중단 관측을 더해 쓴다.
   *
   * **왜 DB 를 다시 읽나.** 외부 cancel(`POST /executions/:id/stop`)은 RUNNING 실행에
   * 대해 Execution 행을 CANCELLED 로 UPDATE 할 뿐, 돌고 있는 순회 루프에 아무 신호도
   * 보내지 않는다(AbortController 도, job cancel 도 없다). 루프가 들고 있는
   * `savedExecution` 은 세그먼트 시작 시점의 스냅샷이라 영원히 stale 하다. 그래서
   * **행을 다시 읽는 것 말고는 취소를 관측할 방법이 없다**.
   *
   * 이 가드가 없던 동안 Stop 버튼은 상태 라벨만 바꾸고 **부수효과를 멈추지 못했다** —
   * 취소 후에도 하류 노드가 계속 dispatch 되어 이메일 발송·HTTP POST·DB 쓰기가
   * 그대로 일어났다. (회귀 가드: `execution-engine.service.spec.ts` 의
   * "선형 경로 외부 cancel 전파" describe. e2e 는 노드 A 완주 전에 단언해 이 갭을
   * 관측하지 못했다 — `node-cancellation-propagation.e2e-spec.ts` 참고.)
   *
   * **비용.** 노드 경계마다 PK 인덱스 SELECT 1건(id/status 2개 컬럼 — W1: `findOneBy`
   * 는 `select:false` 가 없는 6개 JSONB 컬럼(`input_data`/`output_data`/`error`/
   * `conversation_thread`/`user_variables`/`resume_call_stack`) 을 포함한 전체 row
   * 를 SELECT 했다. `findOne({select:{id:true,status:true}})` 로 컬럼 투영해 실제로
   * id/status 2개 컬럼만 왕복한다 — ai-review W13, 2026-07-26: 이전 JSDoc 이 "단일
   * 컬럼" 이라 서술했으나 `select` 는 `id`/`status` 2개를 명시한다). 같은 경계에서
   * 이미 NodeExecution INSERT +
   * Execution UPDATE + 이벤트 emit 이 일어나므로 상대 비용은 무시할 만하다.
   * `context.abortSignal` 로 대체할 수 없다. 그 신호를 abort 하는 곳은 NERV CLE-EXEC-CANCEL 규칙 9 에
   * 있고, 외부 cancel 은 신호를 보내지 않는다.
   *
   * CANCELLED 를 관측하면 `ExecutionCancelledError` 를 throw 해 기존 취소 전파 경로
   * (loop catch → 상위 catch 의 cancelled 마감)에 합류한다. 이미 terminal 인 행을
   * 다시 마킹하지 않으므로 stop 이 쓴 `finishedAt`/`durationMs` 가 보존된다.
   *
   * @param opts.throttle — ai-review W10 (2026-07-26). 대량 아이템 반복(ForEach/
   *   Loop/Map) 은 이 함수가 **아이템 경계마다**(노드 경계가 아니라) 호출되므로,
   *   아이템 수에 선형 비례하는 순차 DB 라운드트립이 누적된다(입력 배열 길이
   *   상한 없음 + 중첩 컨테이너는 곱셈적). `{ throttle: true }` 를 전달하면
   *   {@link CONTAINER_CANCEL_CHECK_THROTTLE_MS} 이내 재호출은 실제 DB 조회를
   *   생략하고 직전 결과를 재사용한다 — 노드 경계(선형/Parallel 브랜치) 호출부는
   *   이 옵션을 쓰지 않아 기존과 동일하게 매번 조회한다. 트레이드오프는 위
   *   {@link CONTAINER_CANCEL_CHECK_THROTTLE_MS} JSDoc 참조.
   */
  // EngineDriver 멤버 — AI multi-turn orchestrator 가 **turn 경계**에서 호출한다
  // (park 가 세그먼트를 끝내 노드 경계 가드에 닿지 않는 경로. 2026-07-26).
  public async assertExecutionNotCancelled(
    executionId: string,
    opts?: { throttle: boolean },
  ): Promise<void> {
    await this.observeExecutionRow(executionId, {
      throttle: opts?.throttle ?? false,
      observeShutdown: false,
    });
  }

  /**
   * 실행 행을 다시 읽어 외부 cancel 을 관측한다. `observeShutdown` 이면 안전 종료가 `failed` +
   * `SERVER_INTERRUPTED` 로 표시한 행도 관측해 `ServerShutdownInterruptedError` 를 던진다.
   * `failed` 일 때만 `error` 컬럼을 한 번 더 읽는다(JSONB 를 노드 경계마다 읽지 않으려고).
   *
   * `observeShutdown` 이 `false` 인 호출(턴 경계)은 `failed` 행을 만나도 아무것도 던지지 않고 돌아간다.
   * 백그라운드 서브그래프는 부모와 executionId 를 함께 쓰므로 평범한 부모 실패에 본문이 끊기면 안 된다.
   * 취소 관측과 안전 종료 관측은 호출 경로가 갈려 있고(`assertExecutionNotCancelled` 는 앞쪽만,
   * `assertNodeBoundary` 는 둘 다), 안전 종료는 실행 신호(`onInterrupted`)와 이 행 재조회가 함께 감지한다.
   * 신호는 이 인스턴스의 세그먼트를, 행 재조회는 다른 인스턴스가 표시한 실행을 잡는다.
   */
  private async observeExecutionRow(
    executionId: string,
    opts: { throttle: boolean; observeShutdown: boolean },
  ): Promise<void> {
    if (opts.throttle) {
      const lastCheckedAt = this.containerCancelCheckedAtMs.get(executionId);
      if (
        lastCheckedAt !== undefined &&
        Date.now() - lastCheckedAt <
          ExecutionEngineService.CONTAINER_CANCEL_CHECK_THROTTLE_MS
      ) {
        return;
      }
    }
    const row = await this.executionRepository.findOne({
      where: { id: executionId },
      select: { id: true, status: true },
    });
    if (opts.throttle) {
      this.containerCancelCheckedAtMs.set(executionId, Date.now());
    }
    if (opts.observeShutdown && row?.status === ExecutionStatus.FAILED) {
      const failed = await this.executionRepository.findOne({
        where: { id: executionId },
        select: { id: true, error: true },
      });
      if (failed?.error?.code === EngineErrorCode.SERVER_INTERRUPTED) {
        this.logger.log(
          `Execution ${executionId} interrupted by server shutdown — halting dispatch at node boundary`,
        );
        throw new ServerShutdownInterruptedError();
      }
      return;
    }
    if (row?.status !== ExecutionStatus.CANCELLED) return;
    this.logger.log(
      `Execution ${executionId} cancelled externally — halting dispatch at node boundary`,
    );
    throw new ExecutionCancelledError(
      `Execution ${executionId} cancelled externally`,
    );
  }

  /**
   * ai-review WARNING #1 (2026-07-26, 4차 라운드 — architecture/maintainability
   * 공통 지적) — "Execution 이 non-terminal 인지 행 잠금으로 확인" 하는
   * `SELECT ... FOR UPDATE` 조회가 `tryLockActiveExecutionAndSaveNodeExec` 와
   * `updateExecutionStatus` 의 `linkedNodeExec` 분기 두 곳에 SQL·구조가 그대로
   * 복제돼 있었다 — 상태 머신이 자기-전이(RUNNING→RUNNING)를 표현하지 못해
   * 별도 choke point 가 생긴 것이 근본 원인. 잠금 조회 자체만 이 헬퍼로 공유하고,
   * 잠금 이후의 save 절차(무엇을 save 하는지)는 각 호출부가 자신의 계약대로
   * 그대로 수행한다 — choke point 자체를 합치지는 않는다(두 호출부의 커밋 대상
   * 컬럼 집합이 다르다: 이 헬퍼 호출자는 NodeExecution 만, `updateExecutionStatus`
   * 는 Execution.status 포함).
   *
   * @param opts 재진입 opt-in. 잠금 대상 목록은 {@link guardStatusesSql} 가
   *   고른다(불변식은 `TransitionOptions`).
   * @returns `true` 면 대상 execution 행이 non-terminal(또는 opt-in 시
   *   FAILED)이라 트랜잭션 안에서 행 잠금을 획득했다(커밋까지 유지). `false`
   *   는 동시 cancel/park 가 이미 terminal 로 옮겨(또는 opt-in 없이 FAILED 라)
   *   잠금을 획득하지 않은 경우 — 호출부는 이후 save 를 건너뛰어야 한다.
   */
  private async lockNonTerminalExecutionRow(
    manager: EntityManager,
    executionId: string,
    opts?: TransitionOptions,
  ): Promise<boolean> {
    const statusesSql = ExecutionEngineService.guardStatusesSql(opts);
    const live: unknown[] = await manager.query(
      `SELECT id FROM execution
        WHERE id = $1
          AND status IN (${statusesSql})
        FOR UPDATE`,
      [executionId],
    );
    // 자매 3곳 중 여기만 이미 fail-closed 다 — 배열이 아니면 `.length` 가 undefined 라
    // `> 0` 이 false 가 되고 호출부는 "live 아님" 으로 중단한다. 그래도 가드를 두는 건
    // **조용한 중단과 진짜 중단을 구분**하기 위해서다. 이 함수는 트랜잭션 manager 를 받으므로
    // throw 는 admission 가드와 같은 이유로 롤백을 부른다 (ai-review `17_15_21` WARNING 1).
    assertRowArray(
      live,
      `lockNonTerminalExecutionRow SELECT ... FOR UPDATE, execution ${executionId}. ` +
        `트랜잭션을 롤백한다.`,
    );
    return live.length > 0;
  }

  /**
   * ai-review WARNING #1 (2026-07-26, 3차 라운드 — concurrency/architecture/
   * requirement 3개 reviewer 공통 지적) — `finalizeAiNode` 의 "이미 RUNNING
   * 유지" 분기(turn-park 재개 경로의 정상 multi-turn 대화 종료 주 경로)는
   * Execution.status 가 RUNNING→RUNNING 이라 `updateExecutionStatus`(짝 전이
   * choke point) 를 아예 타지 않는다. 그런데도 짝 `NodeExecution` 을 COMPLETED
   * 로 save 해야 하므로, 그 save 를 형제 분기(`updateExecutionStatus` 의
   * `linkedNodeExec` 분기, FOR UPDATE)와 동일하게 **같은 트랜잭션의 행 잠금**
   * 안에서 원자화한다 — `assertExecutionNotCancelled`(단순 SELECT) 확인
   * 직후~save 사이의 좁은 창에서 동시 Stop 이 끼어드는 검사-후-사용 race 를
   * 완전히 닫는다.
   *
   * `updateExecutionStatus` 의 `linkedNodeExec` 분기와 잠금 조회는
   * {@link lockNonTerminalExecutionRow} 로 공유하지만 Execution.status 자체는
   * 쓰지 않는다(호출 시점에 이미 RUNNING 이라 전이가 없음) — 그래서 그
   * choke point 를 재사용하지 않고 별도 좁은 표면으로 둔다 (ISP,
   * {@link AiTurnEngineDriver} 전용 — 호출자는 `finalizeAiNode` 뿐).
   *
   * ai-review WARNING #4 (2026-07-26, 4차 라운드 — maintainability) — 이
   * 코드베이스의 `assert*` 접두는 "조건 위반 시 throw" 관례인데, 이 메서드는
   * `Promise<boolean>` 을 반환하고 throw 하지 않아 그 관례를 어겼다. 이 PR 이
   * 고친 CRITICAL 이 정확히 "반환값 미확인으로 조용히 진행"이었으므로 이름이
   * 같은 실수를 유도할 수 있어, non-throwing/bool 반환임이 드러나는
   * `tryLockActiveExecutionAndSaveNodeExec` 로 개명한다(이전 이름
   * `assertActiveExecutionAndSaveNodeExec`).
   *
   * ai-review CRITICAL #2 (2026-07-27) — `finalizeAiNode` 의 `isFailed` 분기도
   * 이 헬퍼를 공유한다(두 번째 호출부). 그 분기는 Execution.status 를 전이하지
   * 않고 짝 `nodeExec` 만 (COMPLETED 대신 FAILED 로) save 하므로 계약이 동일하다
   * — 아래 인라인 주석도 두 호출부를 함께 반영하도록 갱신했다.
   *
   * @returns `true` 면 Execution 이 non-terminal 이라 `nodeExec` 를 트랜잭션
   *   안에서 save 했다. `false` 는 동시 cancel 이 Execution 을 이미 terminal
   *   로 옮겨 save 를 건너뛴 경우 — 호출부는 `assertLinkedTransitionApplied`
   *   로 짝 `nodeExec` 를 CANCELLED 재마킹한 뒤 던져야 한다.
   */
  // EngineDriver 멤버 — `finalizeAiNode` RUNNING 유지 분기 + isFailed 분기 전용
  // (AiTurnOrchestrator only, 두 호출부).
  public async tryLockActiveExecutionAndSaveNodeExec(
    executionId: string,
    nodeExec: NodeExecution | null,
    // 재진입 턴은 실행이 failed 인 채로 돈다. opt-in 없이 잠그면 0행이라 살아 있는
    // spawn row 를 「동시 cancel 선점」으로 오판한다(재실패가 취소로 오분류).
    opts?: TransitionOptions,
    // 노드 실행 저장 뒤 같은 트랜잭션에서 함께 쓰는 일(SOP 추적 이벤트). 계약은 `LinkedTransactionWrite`.
    writeInTransaction?: LinkedTransactionWrite,
  ): Promise<boolean> {
    let persisted = false;
    await this.dataSource.transaction(async (manager) => {
      const isNonTerminal = await this.lockNonTerminalExecutionRow(
        manager,
        executionId,
        opts,
      );
      if (!isNonTerminal) {
        // 동시 cancel 이 선점 — save 를 건너뛴다. 호출부가
        // assertLinkedTransitionApplied 로 짝 nodeExec 를 CANCELLED 마킹한다.
        return;
      }
      if (nodeExec) {
        await manager.save(NodeExecution, nodeExec);
      }
      await writeInTransaction?.(manager);
      persisted = true;
    });
    return persisted;
  }

  /**
   * 시스템 변수(`__*` prefix)를 제외한 사용자 정의 변수만 추출한다.
   * `stageDurableResumeSnapshot` 과 `rehydrateUserVariables` 가 공유하는
   * 단일 출처 — `__*` 필터 기준 변경 시 이 한 곳만 수정하면 된다.
   * (INFO #4: `__` prefix 필터 로직 중복 해소)
   */
  private filterUserVariables(
    vars: Record<string, unknown>,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(vars)) {
      if (!key.startsWith('__')) out[key] = value;
    }
    return out;
  }

  /**
   * park(waiting_for_input) 직전, durable resume 에 필요한 in-flight 상태
   * (`conversationThread` + 사용자 정의 `variables`)를 Execution 행에 실어 둔다.
   * 호출자가 곧바로 `updateExecutionStatus(..., WAITING_FOR_INPUT, linkedNodeExec)`
   * 를 호출하면 **상태 전이와 같은 트랜잭션**으로 `Execution.conversation_thread`
   * / `Execution.user_variables` 에 durable commit 된다 (추가 DB 왕복 없음).
   * §7.5 rehydration 이 이 스냅샷에서 thread/variables 를 무손실 복원한다.
   * - thread: cloneThread 로 깊은 복사 (이후 turn mutation 격리).
   * - variables: 시스템 `__*` 제외 사용자분만 스냅샷 — rehydration 이 `__*` 를
   *   별도 재주입하므로 미포함. 값은 coerce-type 보장으로 JSON-serializable. stage→
   *   save 가 동기 연속이라 얕은 필터로 충분(중간 mutation 없음).
   * @remarks 호출처: 3개 park 진입 지점 모두에서 updateExecutionStatus 직전 호출
   *   (form park L~3505, button park L~5115, AI park L~6092).
   * (spec: conversation-thread §4·§8.4, 4-execution-engine §6.1/§6.2/§7.5, 1-data-model §2.13)
   */
  // C-1 step2 — EngineDriver member (§7.5 durable snapshot 스테이징).
  public stageDurableResumeSnapshot(
    execution: Execution,
    context: ExecutionContext,
  ): void {
    execution.conversationThread = cloneThread(context.conversationThread);
    execution.userVariables = this.filterUserVariables(context.variables);
    // exec-park D6 — 중첩 sub-workflow(executeInline) 안에서 park 한 경우
    // (`context._callStack` 비어있지 않음) 호출 체인을 함께 영속해 §7.5 rehydration
    // 이 frame-by-frame 재진입할 수 있게 한다. top-level park(빈 스택)은 NULL 로
    // 명시 재설정 — 같은 Execution 행이 이전 중첩 park 의 stale stack 을 보유하지
    // 않도록(예: 중첩 park→재개→top-level 노드 park). version 으로 스키마 가드.
    execution.resumeCallStack = this.snapshotCallStack(context);
  }

  /**
   * {@link stageDurableResumeSnapshot} 이 싣는 세 열만 바로 저장한다. 실행 중에 도는 첫 턴은 상태가 바뀌지 않아
   * 상태 전이 저장에 실어 보낼 수 없다. 저장하지 않으면 턴을 돌리다 서버가 죽었을 때 앞 노드가 쌓은 고객 메시지가
   * 사라지고, 서브 워크플로우 안의 노드를 크래시 재구동이 찾지 못한다.
   *
   * 실행이 이미 끝났거나 취소됐으면 쓰지 않는다. 그 취소는 이어지는 턴 경계 확인(`assertExecutionNotCancelled`)이 막는다.
   */
  public async saveDurableResumeSnapshot(
    execution: Execution,
    context: ExecutionContext,
  ): Promise<void> {
    this.stageDurableResumeSnapshot(execution, context);
    const { conversationThread, userVariables, resumeCallStack } = execution;
    await this.executionRepository
      .createQueryBuilder()
      .update(Execution)
      .set({
        conversationThread,
        userVariables,
        resumeCallStack,
      } as QueryDeepPartialEntity<Execution>)
      .where('id = :id', { id: execution.id })
      .andWhere('status = :status', { status: ExecutionStatus.RUNNING })
      .execute();
  }

  /**
   * exec-park D6 — `context._callStack`(중첩 executeInline 호출 체인)을
   * `Execution.resume_call_stack`(V087) durable envelope 로 직렬화한다. 비어있거나
   * 미설정(top-level park)이면 `null` 을 반환해 컬럼을 명시적으로 비운다.
   * frames 는 `storedCallFrame` 이 만든 새 객체라 이후 pop mutation 과 격리된다. 시간 한도가 있는 호출이면 그때까지의
   * 누적 실행 시간을 함께 적는다.
   */
  private snapshotCallStack(context: ExecutionContext): ResumeCallStack | null {
    const stack = context._callStack;
    if (!stack || stack.length === 0) return null;
    return {
      version: CALL_STACK_SCHEMA_VERSION,
      frames: stack.map(storedCallFrame),
    };
  }

  /**
   * §7.5 rehydration — `Execution.user_variables` 스냅샷을 안전한 plain object 로
   * 정규화한다. raw 가 null/비객체/배열이면 빈 객체(회귀 없음). 방어적으로 시스템
   * `__*` 키는 제외한다 (스냅샷에 없어야 하나, 손상 대비 — `__*` 는 createContext 가
   * 별도 재주입하므로 사용자 스냅샷이 덮어쓰면 안 됨).
   * Array 입력은 숫자 인덱스 키 유출 방지를 위해 `{}` 반환 (INFO #5).
   */
  private rehydrateUserVariables(raw: unknown): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return this.filterUserVariables(raw as Record<string, unknown>);
  }

  /**
   * PR2a/§8 — RUNNING 세그먼트 시작 시각 기록. `updateExecutionStatus` 의 RUNNING
   * 진입 경로와 `claimResumeEntry`(§7.5 원자 claim, choke point 우회)가 **공유**해
   * "RUNNING 진입 시 세그먼트 tracking" 로직이 두 경로에서 독립 drift 하지 않도록 한다.
   */
  private recordRunningSegmentStart(executionId: string): void {
    this.segmentStartMs.set(executionId, Date.now());
  }

  /**
   * Execution 상태 전이의 단일 choke point.
   *
   * @returns `true` 면 전이가 DB 에 반영됨. `false` 는 동시 cancel/park 가 DB 를
   *   이미 terminal 로 옮겨 전이가 no-op 된 경우다 — else 분기(linkedNodeExec
   *   없음)는 guarded UPDATE 0행 매칭(M-3). **linkedNodeExec 분기(짝 전이)도
   *   동일하게 `false` 를 반환할 수 있다**(2026-07-26 후속 — 트랜잭션 내 행
   *   잠금 조회가 0행, 더 이상 "항상 true" 아님). 호출부는 이때 terminal/park
   *   emit 을 skip 해 이벤트 이중 발행/terminal status 전복을 막아야 한다.
   *   실제 소비 현황은 `engine-driver.interface.ts` 의 `AiTurnEngineDriver`
   *   JSDoc 참조 — AI 경로(3곳)만 현재 소비, form/button 4곳은 후속.
   *
   * **호출 제약 — 자신의 트랜잭션 콜백 안에서 부르지 말 것.** 이제 **두 분기 모두**
   * 내부에서 `dataSource.transaction` 을 연다(짝 전이는 두 save 의 원자성 때문,
   * else 분기는 shape 가드의 throw 가 UPDATE 를 롤백하게 하려고 — 목적이 다르다).
   * 이미 열린 트랜잭션 안에서 호출하면 같은 Execution 행을 두 커넥션이 잠그려 해
   * self-deadlock 이 된다.
   *
   * **현재 스냅샷 (2026-12-27)**: 호출부 **21곳**(이 파일 직접 12 + `EngineDriver` 경유 9)
   * 과 backend `.transaction(` 블록 **76개**(모듈 안 12 + 밖 64)를 대조한 결과
   * **트랜잭션 콜백 안에서 이 메서드를 부르는 경로는 없다.** 한계는 정적 분석이라는 것 —
   * DI·이벤트 핸들러·큐 consumer 가 런타임에 만드는 경로는 못 본다.
   *
   * **새 호출부나 새 `.transaction(` 블록을 추가하면 이 대조를 다시 하라.** 자동 가드는
   * 없다. 세는 패턴은 **제네릭 인자(`.transaction<T>(`)를 포함하고 주석 줄을 제외**해야
   * 한다.
   *
   * 이 수치가 세 판에 걸쳐 어떻게 틀렸다 고쳐졌는지(11 → 20, 어휘적 → 호출 스택)는
   * `plan/in-progress/backend-lint-gate-broken-on-main.md` 의 해당 항목에 있다.
   */
  // C-1 step2 — EngineDriver member (상태 전이 단일 choke point).
  public async updateExecutionStatus(
    execution: Execution,
    newStatus: ExecutionStatus,
    linkedNodeExec?: NodeExecution,
    opts?: TransitionOptions,
    // 짝 전이 트랜잭션에서 노드 실행 저장 뒤에 함께 쓰는 일(SOP 추적 이벤트). 계약은 `LinkedTransactionWrite`.
    writeInTransaction?: LinkedTransactionWrite,
  ): Promise<boolean> {
    if (writeInTransaction && !linkedNodeExec) {
      // else 분기의 조건부 UPDATE 트랜잭션에는 끼울 노드 실행 저장이 없다. 조용히 버리지 않는다.
      throw new Error(
        'updateExecutionStatus: writeInTransaction requires linkedNodeExec',
      );
    }
    assertTransition(execution.status, newStatus, opts);
    // 끝난 실행은 재개하지 않으므로 마지막 park 의 호출 스택을 비운다(CLE-T-AMTCYH). 재개 경로에서만 비우면 크래시
    // 재구동 · 재시도로 끝난 실행에 옛 값이 남는다. 근거: CLE-EXEC-DATA-MODEL `resume_call_stack`.
    if (ExecutionEngineService.TERMINAL_STATUSES.has(newStatus)) {
      execution.resumeCallStack = null;
    }
    // PR2a — §8 active-running 누적 시간 추적. 모든 상태 전이의 단일 choke point.
    // RUNNING 진입(어느 세그먼트 entry point 든) → 세그먼트 시작 시각 기록(단,
    // 아래 가드를 실제로 통과해 persisted===true 인 경우에만 — ai-review WARNING #9,
    // 2026-07-26, concurrency/side_effect 참조). RUNNING 이탈(waiting_for_input /
    // completed / failed / cancelled) → 그 세그먼트의 active 시간을
    // Execution.activeRunningMs 에 합산(아래 save 로 영속). waiting_for_input
    // park 동안은 RUNNING 이 아니므로 자연히 제외된다(불변식).
    const prevStatus = execution.status;
    // ai-review WARNING #9 (2026-07-26) — 진입 여부만 여기서 계산해 두고, 실제
    // 기록(recordRunningSegmentStart)은 각 분기의 terminal 가드 통과(persisted===true)
    // 확인 이후로 미룬다. 예전엔 가드보다 먼저 무조건 기록해, 거부된(no-op) RUNNING
    // 재claim 에도 in-memory segmentStartMs 유령 항목이 남았다 — 그 executionId 는
    // 실제로 RUNNING 이 된 적이 없어 "이탈" 분기가 결코 오지 않으므로 정리 기회 없이
    // 누적되는 in-memory 누수였다(DB 오염은 없음, 자원 회계 문제).
    const enteringRunning =
      newStatus === ExecutionStatus.RUNNING && prevStatus !== newStatus;
    // 전이가 0행이면 이 구간을 REST 중지로 마감된 행에 따로 더한다(`finishStatusTransition`).
    let closedSegment: ClosedRunningSegment | undefined;
    if (
      prevStatus === ExecutionStatus.RUNNING &&
      newStatus !== ExecutionStatus.RUNNING
    ) {
      const segStart = this.segmentStartMs.get(execution.id);
      if (segStart !== undefined) {
        const endMs = Date.now();
        closedSegment = { startMs: segStart, endMs };
        execution.activeRunningMs = addRunningSegmentMs(
          execution.activeRunningMs ?? 0,
          endMs - segStart,
        );
        this.segmentStartMs.delete(execution.id);
      }
    }
    if (linkedNodeExec) {
      // M-3 후속 (2026-07-26) — 짝 전이도 terminal 가드를 받는다.
      //
      // M-3 은 else 분기만 guarded UPDATE 로 고치고 이 분기는 "범위 밖" 으로 남겼는데,
      // 그 자리가 살아있는 lost update 였다: 짝 전이 호출부 8곳은 **전부 park↔resume**
      // 이고 terminal 마킹은 하나도 없다(form/button/AI 의 WAITING_FOR_INPUT park 5곳 +
      // RUNNING 재claim 3곳). 즉 DB 가 이미 terminal 이면 이 전이는 8곳 모두 오동작이다.
      //
      // 재현: AI multi-turn 턴 진행 중(LLM 호출 수 초~분) 사용자가 Stop 을 누르면
      // `stop()` 이 `status IN (RUNNING, PENDING)` 가드 UPDATE 로 DB 를 CANCELLED 로
      // 마감한다. 턴이 끝나고 re-park 가 여기 도달하는데, orchestrator 는 Execution 을
      // 재로드하지 않아 `execution.status` 가 RUNNING(stale) 이다 → 위 `assertTransition`
      // 은 RUNNING→WAITING_FOR_INPUT 을 정상 전이로 통과시키고, full-entity save 가
      // CANCELLED/finishedAt 을 덮어써 **사용자가 누른 Stop 이 소실**된다.
      // (§2.3 노드 경계 가드는 park 가 세그먼트를 끝내므로 이 경로에 닿지 않는다.)
      //
      // 왜 else 분기처럼 partial UPDATE 로 바꾸지 않나 — 이 분기의 full-entity save 는
      // `stageDurableResumeSnapshot` 이 실어둔 park 스냅샷(conversation_thread /
      // user_variables / resume_call_stack)까지 함께 영속하는 것이 계약이다. 컬럼을
      // 열거해 재작성하면 그 스냅샷이 조용히 누락될 위험이 있어, 대신 **같은 트랜잭션
      // 안에서 행을 잠그고**(FOR UPDATE) 비-terminal 을 확인한 뒤 기존 save 를 그대로
      // 수행한다. 잠금이 커밋까지 유지되므로 검사-후-사용 race 도 닫힌다.
      // ai-review WARNING #1 (2026-07-26, 4차 라운드) — 잠금 조회 자체는
      // `tryLockActiveExecutionAndSaveNodeExec` 와 {@link lockNonTerminalExecutionRow}
      // 로 공유한다. save 절차(Execution.status 포함)는 형제와 달라 이 분기에 남긴다.
      let persisted = false;
      await this.dataSource.transaction(async (manager) => {
        // ai-review CRITICAL #1 (2026-07-30) — 이 잠금 조회가 자신이 받은
        // `opts`(retry 재진입 opt-in)를 그동안 전혀 전파하지 않아, FAILED →
        // RUNNING/WAITING_FOR_INPUT 짝 전이가 위 `assertTransition` 은
        // 통과하고도 이 DB 가드에서 항상 0행이었다(구조적으로 절대 persist
        // 되지 않음). `opts` 를 그대로 전달한다.
        const isNonTerminal = await this.lockNonTerminalExecutionRow(
          manager,
          execution.id,
          opts,
        );
        if (!isNonTerminal) {
          // 동시 cancel/마감이 선점 — park·재claim 을 적용하지 않고 no-op.
          // 호출부는 false 를 보고 park 이벤트 emit 을 건너뛰어야 한다.
          return;
        }
        execution.status = newStatus;
        await manager.save(Execution, execution);
        await manager.save(NodeExecution, linkedNodeExec);
        await writeInTransaction?.(manager);
        persisted = true;
      });
      return this.finishStatusTransition(
        execution,
        newStatus,
        enteringRunning,
        persisted,
        closedSegment,
      );
    }

    // M-3 — else 분기: 옛 full-entity save 는 stale 엔티티의 모든 컬럼을 덮어써,
    // 동시 cancel/park 전이를 잃어버리는 lost-update 위험이 있었다. 이를 lifecycle
    // 컬럼만 쓰는 guarded UPDATE 로 교체한다. `status IN (비-terminal)` 가드로 DB 가
    // 이미 terminal 이면 0행 매칭 → no-op + false 반환(호출부 emit skip). 쓰는 컬럼은
    // 옛 full-save 가 쓰던 컬럼의 부분집합(이 엔티티는 full-save 되던 것이므로 안전)
    // 이라, 동시 park 가 기록하는 conversation_thread/user_variables 는 건드리지
    // 않는다. jsonb 는 raw 파라미터에 명시 JSON.stringify(codebase raw-query 관용).
    // else 분기 호출은 RUNNING / COMPLETED / FAILED / CANCELLED 직접 마감(top-level
    // 종결 포함) — linkedNodeExec 짝 전이만 범위 밖(위 if 분기가 별도 처리).
    // ai-review CRITICAL #1 (2026-07-27, 6차 라운드) — `finalizeFailedExecution`
    // 도 이 guarded 경로를 타면서 `error` 컬럼을 잃지 않도록 아래 SET 절에 포함.
    // 가드 목록은 짝 전이 분기와 같은 규칙으로 고른다(재진입 FAILED → RUNNING 이
    // nodeExec 없이 이 분기로 와도 0행이 되지 않게).
    execution.status = newStatus;
    const elseStatusesSql = ExecutionEngineService.guardStatusesSql(opts);
    // 여기서 `false` 는 "동시 cancel 이 이미 terminal 로 옮겼으니 종결 이벤트를 내지 말라"
    // 는 뜻이다. 배열이 아니면 그 신호가 조용히 켜져서 — **DB 는 UPDATE 됐는데
    // `execution.completed`/`failed` 가 영영 발행되지 않는다**(EIA §6 종결 이벤트 계약이
    // 깨지고 클라이언트는 무기한 대기). 그래서 `updateReturningRows` 가 shape 위반에
    // throw 해 **관측 불가능한 유실을 관측 가능한 실패로** 바꾼다 (`17_15_21` WARNING 1).
    //
    // 같은 튜플 문제 — `updated.length > 0` 은 항상 참이라 "동시 cancel 선점" 분기가
    // **한 번도 타지 않았다**. DB 쓰기 자체는 `WHERE status IN (...)` 가드가 지켜 왔으므로
    // 데이터는 안전했고, 틀린 것은 **앱이 자기가 적용했는지 아는 것** 쪽이다.
    //
    // **트랜잭션으로 감싸는 이유** (`18_19_33` concurrency INFO 9): 종전엔 트랜잭션 밖
    // 단발 UPDATE 라 가드가 throw 해도 **이미 커밋된 UPDATE 를 되돌리지 못했다.** 그러면
    // DB 는 terminal 인데 종결 이벤트는 안 나가고, 그 실행은 어떤 재구동 경로에도 안 잡힌다
    // (stuck recovery 는 non-terminal 만 본다) — 가드가 막으려던 바로 그 무기한 대기가
    // **가드가 발동한 순간에** 생긴다. 트랜잭션 안이면 throw 가 UPDATE 를 롤백하므로 행이
    // 비-terminal 로 남아 재구동 대상이 된다. 짝 전이 분기가 이미 같은 이유로 트랜잭션을
    // 쓰고 있어 형태도 맞춘다.
    let persisted = false;
    await this.dataSource.transaction(async (manager) => {
      // 타입 주장 대신 `unknown` — 실제 shape 해석은 `updateReturningRows` 가 한다(위와 동일).
      const updated: unknown = await manager.query(
        buildExecutionStatusUpdateSql(elseStatusesSql),
        [
          execution.id,
          newStatus,
          execution.activeRunningMs ?? 0,
          execution.finishedAt ?? null,
          execution.durationMs ?? null,
          execution.outputData == null
            ? null
            : JSON.stringify(execution.outputData),
          execution.resumeCallStack == null
            ? null
            : JSON.stringify(execution.resumeCallStack),
          execution.error == null ? null : JSON.stringify(execution.error),
        ],
      );
      // throw 는 트랜잭션을 롤백한다 — 위 UPDATE 가 함께 되돌아간다.
      persisted =
        updateReturningRows<{ id: string }>(
          updated,
          `updateExecutionStatus, execution ${execution.id} → ${newStatus}`,
        ).length > 0;
    });
    return this.finishStatusTransition(
      execution,
      newStatus,
      enteringRunning,
      persisted,
      closedSegment,
    );
  }

  /**
   * `updateExecutionStatus` 두 분기가 공유하는 종결부.
   *
   * 종전엔 `linkedNodeExec` 분기와 else 분기가 이 네 줄을 **손으로 복제**하고 있었다.
   * 이번에 else 분기도 트랜잭션을 쓰게 되면서 두 분기가 완전 대칭이 됐고, 그러자
   * 복제가 구조적 위험이 됐다 — 이 파일은 **형제 분기 한쪽만 고치는 drift** 를 이미
   * 여러 번 겪었다(아래 WARNING #9 자체가 그 사례다). 다음에 종결부가 바뀔 때 한쪽만
   * 고치는 경로를 없앤다 (`17_36_15` maintainability W2).
   *
   * **WARNING #9 (2026-07-26)**: 세그먼트 시작 기록은 **가드를 실제로 통과했을 때만**
   * 한다. 예전엔 가드보다 먼저 무조건 기록해, 거부된(no-op) RUNNING 재claim 에도
   * in-memory `segmentStartMs` 유령 항목이 남았다 — 그 executionId 는 실제로 RUNNING 이
   * 된 적이 없어 "이탈" 분기가 결코 오지 않으므로 정리 기회 없이 누적되는 누수였다.
   *
   * **닫은 구간 (CLE-T-ES1J1E)**: RUNNING 을 벗어나며 닫은 구간은 전이 UPDATE 에 실린다. 전이가 0행이면
   * 그 구간이 버려지므로 {@link addSegmentToStoppedExecution} 이 REST 중지로 마감된 행에 따로 더한다.
   */
  private async finishStatusTransition(
    execution: Execution,
    newStatus: ExecutionStatus,
    enteringRunning: boolean,
    persisted: boolean,
    closedSegment: ClosedRunningSegment | undefined,
  ): Promise<boolean> {
    if (enteringRunning && persisted) {
      this.recordRunningSegmentStart(execution.id);
    }
    if (!persisted && closedSegment) {
      await this.addSegmentToStoppedExecution(execution.id, closedSegment);
    }
    this.emitTerminalExecutionMetrics(execution, newStatus, persisted);
    return persisted;
  }

  /**
   * REST 중지(`POST /api/executions/:id/stop`)로 이미 `cancelled` 가 된 행에 엔진이 닫은 마지막 RUNNING
   * 구간을 더한다(CLE-T-ES1J1E).
   *
   * REST 중지는 돌고 있는 엔진에 신호를 보내지 않고 행만 `cancelled` 로 마감한다. 엔진은 다음 노드 ·
   * 아이템 · AI 턴 경계에서야 중지를 알아채고 구간을 닫는다. 그때 상태 전이는 종결 가드에 막혀 0행이라,
   * 종전에는 구간 합산도 함께 버려져 중지된 실행의 실행 시간에서 마지막 구간이 빠졌다.
   *
   * - 쓰는 컬럼은 `active_running_ms` 하나다. status · finished_at · duration_ms · output 은 쓰지 않는다.
   *   종결 행을 덮지 않는다는 가드의 뜻은 그대로다.
   * - `status = 'cancelled'` 인 행에만 더한다. 다른 종결자가 completed · failed 로 마감한 행은 그쪽 값이
   *   정본이다.
   * - 구간 끝은 중지 시각(`finished_at`)과 지금 중 이른 쪽이다. 중지 뒤 엔진이 경계에 닿기까지 돈 시간은
   *   넣지 않으므로 실행 시간이 전체 경과(`duration_ms`)를 넘지 않는다. 음수 · int4 상한 처리를 포함한
   *   SQL 은 `ADD_STOPPED_SEGMENT_SQL`(`executions/utils/active-running-ms.ts`)이 정한다.
   * - 입력 대기(`waiting_for_input`)에서 중지된 실행은 열린 구간이 없어 여기 오지 않는다. 대기 시간은
   *   실행 시간에 들어가지 않는다.
   * - 실패해도 던지지 않는다. 호출부 일부가 종결 처리 catch 블록 안이라(`finalizeCancelledExecution`)
   *   던지면 종결 알림이 깨진다. 실행 시간이 짧게 남는 쪽은 §8 이 이미 허용한다(under-count).
   */
  private async addSegmentToStoppedExecution(
    executionId: string,
    segment: ClosedRunningSegment,
  ): Promise<void> {
    try {
      await this.executionRepository.query(ADD_STOPPED_SEGMENT_SQL, [
        executionId,
        segment.endMs - segment.startMs,
        segment.startMs,
        ExecutionStatus.CANCELLED,
      ]);
    } catch (err) {
      this.logger.warn(
        `addSegmentToStoppedExecution(${executionId}): 중지된 실행에 마지막 구간을 더하지 못했다 ` +
          `(실행 시간이 짧게 남는다): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  /**
   * NF-OB-07 — 실행이 terminal 로 전이했고 그 전이가 실제 영속됐을 때만 메트릭을
   * 발생시킨다 (guarded UPDATE 가 0행이면 이미 terminal 인 중복 전이라 skip).
   * `clemvion.execution.total{status}` + 실패 시 `clemvion.execution.errors{error_code}`,
   * 그리고 노드 지연 histogram(fire-and-forget)을 기록한다. 메트릭 실패가 실행
   * 경로에 영향을 주지 않도록 전부 무동작-안전하다.
   *
   * 이름이 비슷한 `ExecutionEventEmitter.emitTerminalExecution` 과 헷갈리지 않는다. 그쪽은 종결
   * WebSocket 이벤트를 내고 이 함수는 OTel 메트릭만 기록한다(CLE-T-4RG0YN).
   */
  private emitTerminalExecutionMetrics(
    execution: Pick<Execution, 'id' | 'error'>,
    newStatus: ExecutionStatus,
    persisted: boolean,
  ): void {
    if (!persisted) return;
    if (!ExecutionEngineService.TERMINAL_STATUSES.has(newStatus)) return;
    this.businessMetrics.recordExecutionTerminal(newStatus);
    if (newStatus === ExecutionStatus.FAILED) {
      const code =
        (execution.error?.code as string | undefined)?.trim() || 'unknown';
      this.businessMetrics.recordExecutionError(code);
    }
    // 노드 지연 histogram — 종료된 실행의 node_execution duration 을 비동기로 기록.
    // 실행 마감 경로를 막지 않도록 fire-and-forget (오류 swallow).
    void this.recordNodeLatencyMetrics(execution.id);
  }

  /**
   * 실행의 종료된 node_execution 들의 `duration_ms` 를 node_type·status 라벨로
   * histogram 에 기록한다. terminal 전이 시 1회 호출되는 단일 지점이라 노드별
   * 산발 계측 없이 모든 노드 지연을 모은다.
   *
   * QueryBuilder 로 `ne.id / ne.duration_ms / ne.status / n.type` 4컬럼만 SELECT —
   * 전체 엔티티+JOIN 전량 조회 대신 필요한 최소 컬럼만 projection (SUMMARY W-9).
   * `durationMs == null` 는 미완료·레거시 row (finishedAt 이 기록되지 않은 경우) —
   * histogram 에 의미 없는 값이므로 건너뛴다.
   */
  private async recordNodeLatencyMetrics(executionId: string): Promise<void> {
    try {
      const rows = await this.nodeExecutionRepository
        .createQueryBuilder('ne')
        .select(['ne.id', 'ne.duration_ms', 'ne.status'])
        .leftJoin('ne.node', 'n')
        .addSelect('n.type')
        .where('ne.execution_id = :executionId', { executionId })
        .andWhere('ne.status IN (:...statuses)', {
          statuses: [
            NodeExecutionStatus.COMPLETED,
            NodeExecutionStatus.FAILED,
            NodeExecutionStatus.CANCELLED,
          ],
        })
        .getMany();
      for (const row of rows) {
        if (row.durationMs == null) continue;
        this.businessMetrics.recordNodeDuration(
          row.node?.type ?? 'unknown',
          row.status,
          row.durationMs,
        );
      }
    } catch {
      // 메트릭 수집 실패는 무시 — 실행 결과·후속 처리에 영향 없음.
    }
  }

  private async createNodeExecution(
    executionId: string,
    nodeId: string,
    status: NodeExecutionStatus,
    parentNodeExecutionId?: string | null,
    inputData?: unknown,
  ): Promise<NodeExecution> {
    const nodeExecution = this.nodeExecutionRepository.create({
      executionId,
      nodeId,
      status,
      // 화면이 대화 스레드의 시각과 견주므로 스레드와 같은 앱 시계로 적는다(CLE-EXEC-DATA-MODEL).
      startedAt: new Date(),
      inputData: (inputData ?? {}) as Record<string, unknown>,
      parentNodeExecutionId: parentNodeExecutionId ?? null,
    });
    return this.nodeExecutionRepository.save(nodeExecution);
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
