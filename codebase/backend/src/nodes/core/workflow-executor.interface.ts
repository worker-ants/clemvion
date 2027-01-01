import type { ExecutionStatus } from '../../modules/executions/entities/execution.entity.js';
import { ExecutionContext } from './node-handler.interface.js';

export interface SubWorkflowOptions {
  parentExecutionId?: string;
  recursionDepth?: number;
  /**
   * 호출자 workspace 의 ID. 엔진은 target workflow 의 workspaceId 와 비교해
   * 일치하지 않으면 `WORKFLOW_FORBIDDEN_WORKSPACE` 로 차단한다.
   * 옛 동작과의 호환을 위해 optional 이지만, 모든 신규 호출자는 반드시 전달해야 한다.
   */
  parentWorkspaceId?: string;
  /**
   * 부모 실행이 dry-run 이면 `true`. 비동기 자식 실행은 이 값을 자기 실행 행
   * (`execution.dry_run`)에 남기고 `context.variables.__dryRun` 으로 이어받는다
   * ([재실행](CLE-EXEC-RERUN) 의 dry-run 절, CLE-T-Y2F1NG). 비우면 `false` 다.
   */
  dryRun?: boolean;
}

export interface InlineExecutionOptions {
  executionId: string;
  context: ExecutionContext;
  recursionDepth: number;
  /**
   * Stamp every NodeExecution produced by this inline run with this parent
   * id so the timeline can group children under the invoking Sub-Workflow
   * row. Normally the id of the `workflow` node's own NodeExecution.
   */
  parentNodeExecutionId?: string;
  /**
   * 부모 그래프에서 이 sub-workflow 를 호출한 Workflow 노드의 `Node.id`.
   * `executeInline` 가 `context._callStack` frame 의 `invokerNodeId` 로 push 해
   * 중첩 blocking park 시 `resume_call_stack`(V087) 에 영속한다 — §7.5 rehydration
   * 이 부모 그래프에서 이 노드까지 전진한 뒤 sub-workflow 를 frame-by-frame
   * 재진입하는 키. `WorkflowHandler` 가 sync inline 호출 시 `context.nodeId`
   * (= 현 Workflow 노드)를 전달한다. 미전달(background body 등 비-Workflow-노드
   * 진입)이면 call-stack frame 을 push 하지 않는다.
   */
  invokerNodeId?: string;
  /**
   * If provided, override the default reachability seeding (which uses
   * trigger nodes, falling back to nodes with no incoming edges) and instead
   * start traversal from exactly these node ids. Used by the Background node
   * to run a body subgraph rooted at the `background`-port edge targets.
   */
  entryNodeIds?: string[];
  /**
   * 그래프를 이 컨테이너의 본문 노드(`containerId` 가 이 값인 노드)로 만든다. 비우면
   * 지금처럼 맨 바깥 노드(`containerId` 가 없는 노드)로 만든다. 컨테이너 본문 안
   * Background 의 본문을 워커가 실행할 때만 쓴다(CLE-T-MR6ZH3). 그 본문 노드는 에디터의
   * 소속 전파로 Background 와 같은 컨테이너 소속이라 맨 바깥 그래프에 없다.
   */
  containerScopeId?: string;
  /**
   * 동기 호출의 시간 한도(ms, REQ-SUBWF-012). 넘기면 진행 중인 안쪽 노드를 노드 취소 신호로 끊고
   * `SubWorkflowTimeoutError` 를 던진다. `0` 이거나 비우면 한도를 걸지 않는다. Workflow 노드의 sync
   * 호출만 넘긴다(Background 본문은 넘기지 않는다). 입력을 기다리다 재개한 구간은 엔진이 저장한 누적 실행 시간부터
   * 이어 센다.
   */
  timeoutMs?: number;
}

/** {@link WorkflowExecutor.executeSync} 의 옵션. */
export interface AwaitedChildOptions {
  /** 부른 실행. 자식의 `parent_execution_id` 이고 기다리는 동안 이 실행의 상태를 본다. */
  parentExecutionId: string;
  /** 부른 쪽의 워크스페이스. 대상 워크플로우가 다른 워크스페이스에 있으면 부르지 않는다. */
  parentWorkspaceId: string;
  /** 부른 노드 실행. 부른 쪽이 기다리는 자식이라는 표시로 자식 행에 남긴다. */
  callerNodeExecutionId: string;
  /** 자식의 재귀 깊이. 부른 실행의 깊이에 1 을 더한 값이다. */
  recursionDepth: number;
  /**
   * 부른 쪽의 신호. 시한은 중단 이유의 이름(`TimeoutError`)으로 알아본다.
   *
   * 버려진 자식 정리는 부른 쪽의 시한이 5분(`AWAITED_CHILD_STALE_MS`)보다 짧다고 본다. 부른 쪽은 그보다 짧은 시한이
   * 있는 신호를 넘긴다. 시한 없이 오래 기다리면 살아 있는 자식이 `CALLER_LOST` 로 닫힌다.
   */
  signal?: AbortSignal;
}

/** {@link WorkflowExecutor.executeSync} 의 결과. */
export interface AwaitedChildResult {
  executionId: string;
  status: ExecutionStatus;
  /** 최종 출력. `completed` 가 아니면 뜻이 없다. */
  output: unknown;
  /**
   * 자식 행의 `error.code`. 끝난 행을 읽지 못했고 부른 쪽이 끊은 자식이면 끊은 까닭의 코드(`CALLER_WAIT_TIMEOUT` ·
   * `CALLER_ENDED`)다. 이때 자식은 아직 마감 전일 수 있다.
   */
  errorCode?: string;
  /**
   * 부른 쪽이 그만 기다려 끊은 자식인가. 시한 · 부른 실행의 끝 · 사용자 취소 · 안전 종료가 여기 든다. 사용자가 부른 실행을
   * 취소하면 자식의 `error` 가 비어 `errorCode` 만으로는 스스로 취소된 자식과 가를 수 없다. 끊기 전에 자식이 먼저 끝났으면
   * 거짓이다.
   */
  callerStopped: boolean;
}

export interface WorkflowExecutor {
  /**
   * Execute a sub-workflow inline within the parent execution.
   * Nodes are executed under the same executionId and share the parent's
   * nodeOutputCache, so $node references and history timeline are seamless.
   */
  executeInline(
    workflowId: string,
    input: unknown,
    options: InlineExecutionOptions,
  ): Promise<unknown>;

  /**
   * Execute a sub-workflow asynchronously (fire-and-forget).
   * Creates a separate Execution record and returns its ID immediately.
   */
  executeAsync(
    workflowId: string,
    input: unknown,
    options?: SubWorkflowOptions,
  ): Promise<string>;

  /**
   * 별도 자식 실행을 만들고 끝날 때까지 기다린다. 부르는 곳은 SOP 도구의 워크플로우 바인딩이다.
   *
   * 예외를 던졌으면 자식을 만들지 않은 것이다. 만든 뒤에는 던지지 않고 결과로 알린다. 부른 쪽의 신호가 끊기면 자식도
   * 끊는다([결과를 기다리는 자식 실행](CLE-EXEC-AWAIT)).
   */
  executeSync(
    workflowId: string,
    input: unknown,
    options: AwaitedChildOptions,
  ): Promise<AwaitedChildResult>;
}

/**
 * DI 토큰 — {@link WorkflowExecutor} capability 를 주입받기 위한 토큰.
 * `ExecutionEngineModule` 에서 canonical executor 인 `ExecutionEngineService` 에
 * `useExisting` 으로 바인딩한다.
 *
 * 노드 핸들러 bootstrap (`NodeBootstrapService`) 이 엔진 클래스를 직접 import
 * 하는 대신 본 토큰으로 executor capability 만 주입받게 해, 엔진↔노드 레이어
 * 결합을 DI 경계로 한정한다 (forwardRef 자기참조 `handlerDeps.build(this)` 대체).
 */
export const WORKFLOW_EXECUTOR = 'WORKFLOW_EXECUTOR';
