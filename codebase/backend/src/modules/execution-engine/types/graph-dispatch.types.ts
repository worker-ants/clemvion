import type { Node } from '../../nodes/entities/node.entity';
import type { Edge } from '../../edges/entities/edge.entity';
import type { Execution } from '../../executions/entities/execution.entity';
import type { ExecutionContext } from '../../../nodes/core/node-handler.interface';
import type { NodeExecution } from '../../node-executions/entities/node-execution.entity';
import type { ProcessTurnResult } from '../../../shared/execution-resume/process-turn-result';
import type { ResumeCallStackFrame } from '../../../shared/execution-resume/resume-call-stack.types';
import type { GraphEdge } from '../graph/graph-builder';

/**
 * `loadAndBuildGraph` / `runNodeDispatchLoop` 의 그래프·dispatch 헬퍼 인터페이스.
 *
 * C-1 후속 — `engine-driver.interface.ts`(leaf 계약)가 god-class
 * `execution-engine.service.ts` 에서 본 타입들을 `import type` 하던 타입 레벨
 * 순환(`execution-engine.service.ts` → `engine-driver.interface.ts` 역방향
 * import)을 끊기 위해, 두 소비자(engine-driver.interface.ts ·
 * execution-engine.service.ts) 중 어느 쪽도 소유하지 않는 중립 leaf 타입
 * 모듈로 분리했다.
 */

/**
 * Graph rebuild 결과를 한 번에 운반하는 구조체. `loadAndBuildGraph` 가 반환하며
 * `runExecution` / `resumeFromCheckpoint` / `resumeGraphAfterRetry` 가 traversal
 * 단계에서 사용한다. `runNodeDispatchLoop` 의 입력 `graphState` 이기도 하다.
 *
 * **`GraphTraversalSummary` (knowledge-base RAG) 와 의미 분리** — 본 타입은
 * execution-engine 의 워크플로 graph 재구축 결과만 담는다.
 */
export interface ExecutionGraphState {
  /** Workflow 에 속한 모든 노드 (container child / tool area 포함 — runContainer / runParallel 에 그대로 전달). */
  nodes: Node[];
  /** Workflow 에 속한 모든 edge (graph-builder filter 적용 전). */
  edges: Edge[];
  /** 최상위 노드만 필터된 graph edges (buildGraph 결과). */
  graphEdges: GraphEdge[];
  /** identifyBackEdges 가 forward 로 분류한 edges (topologicalSort 입력). */
  forwardEdges: GraphEdge[];
  /** identifyBackEdges 가 back 으로 분류한 edges (cyclic workflow). */
  backEdges: GraphEdge[];
  /** Topological 정렬된 노드 id 순서. */
  sortedNodeIds: string[];
  /** `sortedNodeIds` 의 id → index 역방향 O(1) lookup. */
  sortedIndexMap: Map<string, number>;
  /** sourceNodeId → list of back-edge + target sorted index. */
  backEdgeMap: Map<string, Array<{ edge: GraphEdge; targetIndex: number }>>;
  /** sourceNodeId → forward outgoing edges. */
  outgoingEdgeMap: Map<string, GraphEdge[]>;
  /** targetNodeId → forward incoming edges. */
  incomingEdgeMap: Map<string, GraphEdge[]>;
  /** id → Node 객체 lookup. */
  nodeMap: Map<string, Node>;
  /** `MAX_NODE_ITERATIONS` config (기본 100, 0 = unlimited). */
  maxNodeIterations: number;
}

/**
 * `runNodeDispatchLoop` 의 파라미터. 호출자 (`resumeFromCheckpoint` /
 * `resumeGraphAfterRetry`) 가 시작 단계 (graph rebuild + reachability seed +
 * 시작 노드 전파) 와 종결 단계 (Execution.COMPLETED 마감 + outputData seed) 를
 * 모두 책임지고, 본 helper 는 그 사이의 pointer 기반 node dispatch loop 만
 * 책임진다.
 *
 * **`GraphTraversalService` 와의 책임 분리**: `GraphTraversalService` 는 pure
 * graph reachability / propagation (외부 service 호출 없음). 본 helper 는
 * dispatch (executeNode / runContainer / runParallel / scheduleBackgroundBody)
 * + blocking wait (form / button / AI multi-turn) 까지 포함하므로 도메인 책임
 * 이 다르다.
 */
export interface NodeDispatchLoopParams {
  /** 현재 처리 중인 Execution UUID. */
  executionId: string;
  savedExecution: Execution;
  context: ExecutionContext;
  graphState: ExecutionGraphState;
  /** Loop 가 mutate — 호출자가 helper 호출 전에 seed (예: completedNode / waitingNode 추가). */
  executedNodes: Set<string>;
  /** Loop 가 mutate — 호출자가 helper 호출 전에 seed (트리거 + no-incoming + executedNodes + 시작 노드). */
  reachable: Set<string>;
  /** Loop 가 mutate (+1 per visit) — 호출자가 helper 호출 전에 초기 entry (시작 노드 = 0) 만 set, 본 helper 의 첫 +1 이 1 이 되도록. */
  nodeExecutionCount: Map<string, number>;
  /** Loop 시작 pointer — 호출자가 시작 노드의 `sortedIndexMap.get(...) + 1` 로 설정 (시작 노드는 helper 호출 전 propagateReachability 가 이미 다음을 reachable 에 추가). */
  pointer: number;
  /** Input 객체 — gatherNodeInput 의 default fallback. resume / retry 경로엔 `{}`. */
  input: Record<string, unknown>;
  /** executeNode 의 meta — startedAt + mode. */
  dispatchMeta: { startedAt?: string; mode: 'manual' };
  /**
   * (case B 크래시 re-drive 전용, §7.3 멱등) `true` 면 이미 `executedNodes` 에 있는
   * 노드를 dispatch 하지 않고 skip 한다 — 완료 노드 재실행 방지(exactly-once).
   * 기본 경로(runExecution / case A waiting 재개)는 미전달(=false): cycle 재실행이
   * pointer 되감기로 이뤄지므로 skip 하면 안 된다. case B 는 pointer=0 에서 시작해
   * 완료 prefix 를 이 가드로 건너뛰고 frontier 부터 forward 한다.
   */
  skipExecutedNodes?: boolean;
}

/** `driveCalledFrames` 의 파라미터. 서브 워크플로우 안의 노드에서 턴을 이어 가는 두 경로(대기 뒤 재개 · 마지막 턴 재시도)가 쓴다. */
export interface CalledFramesDriveParams {
  /** 호출 체인. 맨 바깥 호출부터 가장 안쪽 호출까지이고 하나 이상이어야 한다. */
  frames: ResumeCallStackFrame[];
  /** 가장 안쪽 frame 에서 턴을 이어 가는 노드. */
  node: Node;
  /** 그 노드의 실행 행. 부모 행을 따라 올라가면 호출 노드마다의 RUNNING 행이 나와야 한다. */
  nodeExec: NodeExecution;
  /** 턴을 돌린다. 다시 대기하면 `PARK_RELEASED` 를 돌려준다. 인자는 가장 안쪽 frame 그래프의 나가는 연결선이다. */
  runTurn: (
    outgoingEdgeMap: Map<string, GraphEdge[]>,
  ) => Promise<ProcessTurnResult>;
  /** 앞 노드가 없는 노드가 받을 입력(`NodeDispatchLoopParams.input`). */
  workflowInput: Record<string, unknown>;
}
