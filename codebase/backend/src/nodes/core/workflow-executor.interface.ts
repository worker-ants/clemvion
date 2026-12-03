import { ExecutionStatus } from '../../modules/executions/entities/execution.entity.js';
import { ExecutionContext } from './node-handler.interface.js';

export interface SubWorkflowOptions {
  parentExecutionId?: string;
  recursionDepth?: number;
  timeoutMs?: number;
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

export interface SubWorkflowResult {
  executionId: string;
  output: unknown;
  status: ExecutionStatus;
}

export interface InlineExecutionOptions {
  executionId: string;
  context: ExecutionContext;
  executedNodes: Set<string>;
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
   * 호출만 넘긴다(Background 본문은 넘기지 않는다).
   */
  timeoutMs?: number;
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
    options?: Omit<SubWorkflowOptions, 'timeoutMs'>,
  ): Promise<string>;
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
