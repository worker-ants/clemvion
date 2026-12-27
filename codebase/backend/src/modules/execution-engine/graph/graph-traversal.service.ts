import { Injectable } from '@nestjs/common';
import { NODE_TYPES } from '../../../nodes/core/node-types.constants';
import { RESERVED_ERROR_PORT_ID } from '../../../nodes/core/port-id.util';
import type {
  RestoredRouting,
  RestoredStep,
} from '../../../shared/execution-resume/restored-call.types';
import { Node, NodeCategory } from '../../nodes/entities/node.entity';
import type { ExecutionGraphState } from '../types/graph-dispatch.types';

import { GraphEdge } from './graph-builder';
import {
  collectParallelBranchMembership,
  type ParallelBranchMembership,
} from './parallel-branch-membership';
import { PARALLEL_BRANCH_COUNT_MAX } from './parallel-precheck';

/** 병렬 분기를 모두 마친 Parallel 이 고르는 포트. */
const PARALLEL_DONE_PORT_ID = 'done';

/** {@link GraphTraversalService.replaySteps} 의 결과. */
export interface ReplayedReachability {
  /** 실행할 차례가 된 노드. 끝난 노드는 되돌아가는 연결선이 다시 연 것만 있다. */
  reachable: Set<string>;
  /** 끝난 노드. 뒤 노드가 입력을 모을 때 본다. */
  executedNodes: Set<string>;
}

/** {@link GraphTraversalService.replaySteps} 가 읽는 그래프. */
export type ReplayGraph = Pick<
  ExecutionGraphState,
  | 'sortedNodeIds'
  | 'sortedIndexMap'
  | 'nodeMap'
  | 'forwardEdges'
  | 'outgoingEdgeMap'
  | 'backEdgeMap'
>;

/**
 * 실행 엔진의 그래프 순회·reachability 보조 연산을 모은 서비스.
 *
 * 옛 코드는 `ExecutionEngineService` 가 `buildEdgeIndexes` /
 * `seedInitialReachability` / `propagateReachability` / `isPortFiltered` 를
 * 모두 자기 private 메서드로 들고 있었다. 모두 외부 의존성 없는 pure 그래프
 * 연산이라 별도 책임으로 분리한다 (C-6 strangle step 2).
 *
 * 의도적으로 stateless — 호출자가 데이터를 전부 인자로 전달하고, 결과는 반환값
 * 으로만 받는다. 따라서 unit test 가 NestJS 모듈 컴파일 없이도 가능.
 */
@Injectable()
export class GraphTraversalService {
  /**
   * `executeInline` / `runExecution` 양쪽이 공통으로 필요한 edge lookup 맵 3종.
   *
   * - **backEdgeMap**: sourceNodeId → list of `{ edge, targetIndex }` (back-edge 도착 인덱스 포함)
   * - **outgoingEdgeMap**: sourceNodeId → outgoing edges (back-edge 포함)
   * - **incomingEdgeMap**: targetNodeId → incoming edges (back-edge 포함). `gatherNodeInput` 이
   *   입력 모양을 고를 때 세는 연결선 수에도 back-edge 가 들어간다(CLE-EXEC-ENGINE 「다중 입력 조립」).
   *
   * back-edge 의 target 이 sortedIndexMap 에 없으면 방어적으로 skip — 옛 동작 동일.
   */
  buildEdgeIndexes(
    graphEdges: GraphEdge[],
    backEdges: GraphEdge[],
    sortedIndexMap: Map<string, number>,
  ): {
    backEdgeMap: Map<string, Array<{ edge: GraphEdge; targetIndex: number }>>;
    outgoingEdgeMap: Map<string, GraphEdge[]>;
    incomingEdgeMap: Map<string, GraphEdge[]>;
  } {
    const backEdgeMap = new Map<
      string,
      Array<{ edge: GraphEdge; targetIndex: number }>
    >();
    for (const edge of backEdges) {
      const targetIndex = sortedIndexMap.get(edge.targetNodeId);
      if (targetIndex === undefined) continue;
      const list = backEdgeMap.get(edge.sourceNodeId) ?? [];
      list.push({ edge, targetIndex });
      backEdgeMap.set(edge.sourceNodeId, list);
    }

    const outgoingEdgeMap = new Map<string, GraphEdge[]>();
    const incomingEdgeMap = new Map<string, GraphEdge[]>();
    for (const edge of graphEdges) {
      const outList = outgoingEdgeMap.get(edge.sourceNodeId) ?? [];
      outList.push(edge);
      outgoingEdgeMap.set(edge.sourceNodeId, outList);
      const inList = incomingEdgeMap.get(edge.targetNodeId) ?? [];
      inList.push(edge);
      incomingEdgeMap.set(edge.targetNodeId, inList);
    }

    return { backEdgeMap, outgoingEdgeMap, incomingEdgeMap };
  }

  /**
   * 그래프 순회의 reachability 초기 시드 셋업. 두 entry 정책 지원:
   *
   *   - `explicitEntryIds` (Background subgraph): 호출자가 명시한 진입점만 seed.
   *     다른 노드는 단방향 edge propagation 으로 도달.
   *   - **trigger-first / no-incoming fallback**: TRIGGER category 노드를 seed.
   *     없으면 indegree=0 노드를 seed (sub-workflow / 일반 실행).
   *
   * 옛 ExecutionEngineService.seedInitialReachability 와 동작 100% 동일.
   */
  seedInitialReachability(
    sortedNodeIds: string[],
    nodeMap: Map<string, Node>,
    forwardEdges: GraphEdge[],
    explicitEntryIds?: string[],
  ): Set<string> {
    const reachable = new Set<string>();
    if (explicitEntryIds && explicitEntryIds.length > 0) {
      for (const id of explicitEntryIds) {
        if (nodeMap.has(id)) reachable.add(id);
      }
      return reachable;
    }
    for (const id of sortedNodeIds) {
      const node = nodeMap.get(id);
      if (node?.category === NodeCategory.TRIGGER) reachable.add(id);
    }
    if (reachable.size === 0) {
      const nodesWithIncoming = new Set(
        forwardEdges.map((e) => e.targetNodeId),
      );
      for (const id of sortedNodeIds) {
        if (!nodesWithIncoming.has(id)) reachable.add(id);
      }
    }
    return reachable;
  }

  /**
   * Output 객체의 `_selectedPort` 메타데이터를 기준으로 edge 의 sourcePort 가
   * 라우팅에서 제외됐는지 판정. `_selectedPort` 가 없으면 `error` 를 뺀 모든
   * 포트가 활성. 배열이면 비어있을 때 같은 규칙, 그 외엔 included 여부로 판단.
   *
   * `error` 연결선은 출력이 `error` 포트를 고를 때만 연다. 동적 에러 포트를 단
   * 노드는 성공할 때 포트를 고르지 않으므로 이 규칙이 없으면 에러 분기가 성공할
   * 때도 실행된다. 근거: [노드 에러 처리 정책 「2. 에러 포트로 라우팅」](CLE-NODE-ERROR#2-에러-포트로-라우팅).
   */
  isPortFiltered(sourceOutput: unknown, edgeSourcePort: string): boolean {
    const selectedPort =
      sourceOutput &&
      typeof sourceOutput === 'object' &&
      '_selectedPort' in (sourceOutput as Record<string, unknown>)
        ? (sourceOutput as Record<string, unknown>)._selectedPort
        : undefined;
    const noSelection =
      selectedPort === undefined ||
      (Array.isArray(selectedPort) && selectedPort.length === 0);
    if (noSelection) return edgeSourcePort === RESERVED_ERROR_PORT_ID;
    if (Array.isArray(selectedPort)) {
      return !selectedPort.includes(edgeSourcePort);
    }
    return edgeSourcePort !== selectedPort;
  }

  /**
   * 노드 실행 후 outgoing edges 를 따라 reachability 를 downstream 으로 전파.
   * `_selectedPort` 가 있으면 그에 해당하는 edge 만 활성화하고, 없으면 `error` 를
   * 뺀 모든 edge 를 활성화한다(근거는 `isPortFiltered`). disabled 노드의
   * 호출자 책임으로 본 메서드를 호출하지 않는다.
   */
  propagateReachability(
    nodeId: string,
    outgoingEdgeMap: Map<string, GraphEdge[]>,
    nodeOutputCache: Record<string, unknown>,
    reachable: Set<string>,
  ): void {
    const sourceOutput = nodeOutputCache[nodeId];
    const outgoingEdges = outgoingEdgeMap.get(nodeId) ?? [];
    for (const edge of outgoingEdges) {
      if (this.isPortFiltered(sourceOutput, edge.sourcePort)) {
        continue;
      }
      reachable.add(edge.targetNodeId);
    }
  }

  /**
   * 노드 하나를 마치고 다음에 볼 자리를 돌려준다. 고른 포트의 다음 노드를 열고, 되돌아가는 연결선을 골랐으면 그 대상으로
   * 되감는다. 되감는 구간의 노드는 닫고 대상만 다시 연다. 되감지 않으면 바로 다음 자리다.
   *
   * 그래프를 도는 루프와 {@link replaySteps} 가 함께 쓴다. 두 쪽의 규칙이 다르면 이어서 돌린 실행이 다른 갈래로 간다.
   *
   * @param pointer 마친 노드의 `sortedNodeIds` 안 자리.
   */
  advanceFrom(
    {
      sortedNodeIds,
      outgoingEdgeMap,
      backEdgeMap,
    }: Pick<
      ExecutionGraphState,
      'sortedNodeIds' | 'outgoingEdgeMap' | 'backEdgeMap'
    >,
    pointer: number,
    nodeOutputCache: Record<string, unknown>,
    reachable: Set<string>,
  ): number {
    const nodeId = sortedNodeIds[pointer];
    this.propagateReachability(
      nodeId,
      outgoingEdgeMap,
      nodeOutputCache,
      reachable,
    );
    const backEdge = this.findActivatedBackEdge(
      nodeId,
      backEdgeMap.get(nodeId) ?? [],
      nodeOutputCache,
    );
    if (!backEdge) return pointer + 1;
    for (let i = backEdge.targetIndex; i <= pointer; i++) {
      reachable.delete(sortedNodeIds[i]);
    }
    reachable.add(sortedNodeIds[backEdge.targetIndex]);
    return backEdge.targetIndex;
  }

  /**
   * 끝난 Parallel 의 본문에서 밖으로 나가는 연결선의 대상을 연다. 출구 노드는 같은 병렬 분기 안으로 이어지는 연결선도
   * 가질 수 있다. 본문 노드는 이미 실행했으므로 열지 않는다. 열면 호출한 루프가 그 노드를 한 번 더 실행한다.
   */
  openParallelExits(
    {
      exitNodeIds,
      allBodyNodeIds,
    }: Pick<ParallelBranchMembership, 'exitNodeIds' | 'allBodyNodeIds'>,
    outgoingEdgeMap: Map<string, GraphEdge[]>,
    nodeOutputCache: Record<string, unknown>,
    reachable: Set<string>,
  ): void {
    const targets = new Set<string>();
    for (const nodeId of exitNodeIds) {
      this.propagateReachability(
        nodeId,
        outgoingEdgeMap,
        nodeOutputCache,
        targets,
      );
    }
    for (const nodeId of targets) {
      if (!allBodyNodeIds.has(nodeId)) reachable.add(nodeId);
    }
  }

  /**
   * 되돌아가는 연결선 가운데 노드의 출력이 고른 첫 연결선. 포트를 고르지 않은 출력은 `error` 를 뺀 모든 연결선을 연다.
   */
  private findActivatedBackEdge(
    sourceNodeId: string,
    backEdges: Array<{ edge: GraphEdge; targetIndex: number }>,
    nodeOutputCache: Record<string, unknown>,
  ): { edge: GraphEdge; targetIndex: number } | null {
    const sourceOutput = nodeOutputCache[sourceNodeId];
    return (
      backEdges.find(
        ({ edge }) => !this.isPortFiltered(sourceOutput, edge.sourcePort),
      ) ?? null
    );
  }

  /**
   * 끝난 노드를 시작한 순서대로 다시 따라가 다음에 실행할 노드를 구한다. 실행하던 루프가 남겼을 값과 같다
   * ([「이어서 실행할 노드」](CLE-EXEC-RECOVERY-RESTORE#이어서-실행할-노드)).
   *
   * 끝난 노드의 ID 만 보면 세 가지를 잃는다. 대기 노드와 나란히 열린 분기, 순환을 한 바퀴 돈 노드가 이번 바퀴에 고른
   * 포트, 이미 끝난 Parallel 의 본문이다.
   *
   * `error` 포트로 끝났는데 에러 연결선이 없는 노드는 그 자리에서 멈춘 것이라 끝난 노드로 치지 않는다. Parallel 본문의
   * 노드는 그 Parallel 이 끝났을 때만 끝난 노드다. 도중에 멈춘 Parallel 은 처음부터 다시 실행한다.
   */
  replaySteps(
    graph: ReplayGraph,
    steps: readonly RestoredStep[],
  ): ReplayedReachability {
    const { sortedIndexMap, outgoingEdgeMap } = graph;
    const reachable = this.seedInitialReachability(
      graph.sortedNodeIds,
      graph.nodeMap,
      graph.forwardEdges,
    );
    const executedNodes = new Set<string>();
    /** 노드마다 가장 늦은 바퀴의 값. 출력 캐시 자리에 넘긴다. */
    const outputs: Record<string, RestoredRouting> = {};
    const finishedRowIds = new Set(
      steps.filter((step) => !step.withinRowId).map((step) => step.rowId),
    );
    let openParallel: RestoredStep | null = null;
    const leaveParallel = () => {
      if (!openParallel) return;
      this.openParallelExits(
        collectParallelBranchMembership(
          openParallel.nodeId,
          graph.forwardEdges,
          openParallel.routing?.branchCount ?? PARALLEL_BRANCH_COUNT_MAX,
        ),
        outgoingEdgeMap,
        outputs,
        reachable,
      );
      openParallel = null;
    };

    for (const step of steps) {
      const { nodeId, withinRowId } = step;
      const index = sortedIndexMap.get(nodeId);
      if (index === undefined) continue;
      if (withinRowId) {
        if (!finishedRowIds.has(withinRowId)) continue;
        if (step.routing) outputs[nodeId] = step.routing;
        executedNodes.add(nodeId);
        continue;
      }
      leaveParallel();
      if (step.failed && !this.hasErrorEdge(nodeId, outgoingEdgeMap)) continue;
      if (step.routing) outputs[nodeId] = step.routing;
      executedNodes.add(nodeId);
      reachable.delete(nodeId);
      if (!step.opensNext) continue;
      this.advanceFrom(graph, index, outputs, reachable);
      if (isFinishedParallel(graph.nodeMap.get(nodeId), step.routing)) {
        openParallel = step;
      }
    }
    leaveParallel();
    return { reachable, executedNodes };
  }

  /** `error` 포트에서 나가는 연결선이 있는가. */
  hasErrorEdge(
    nodeId: string,
    outgoingEdgeMap: Map<string, GraphEdge[]>,
  ): boolean {
    return (outgoingEdgeMap.get(nodeId) ?? []).some(
      (edge) => edge.sourcePort === RESERVED_ERROR_PORT_ID,
    );
  }
}

/** 병렬 분기를 엔진이 직접 돌려서 끝낸 Parallel 인가. 분기 포트를 고른 출력이면 본문은 보통 노드로 실행됐다. */
function isFinishedParallel(
  node: Node | undefined,
  routing: RestoredRouting | undefined,
): boolean {
  return (
    node?.type === NODE_TYPES.PARALLEL &&
    routing?._selectedPort === PARALLEL_DONE_PORT_ID
  );
}
