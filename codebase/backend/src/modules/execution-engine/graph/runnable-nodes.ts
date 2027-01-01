import { reachSkippingBackgroundEdges } from '@workflow/graph-warning-rules';
import type { Node } from '../../nodes/entities/node.entity';
import {
  pickContainerBodyTargets,
  pickContainerInternalEdges,
  pickIterationEntryIds,
} from './container-internal-edges';
import type { GraphEdge } from './graph-builder';
import type { NodeKindOf, PrecheckGraph } from './precheck-graph';

/*
 * 본문에서 실행될 수 있는 노드. 어느 포트를 고를지는 실행해야 알 수 있으므로 모든 포트의 연결선을 따른다. 비활성 노드는 빼고
 * 비활성 노드 뒤로는 나아가지 않는다. 회차 루프와 병렬 분기 루프가 같은 규칙으로 나아간다.
 */

const isDisabled = (graph: PrecheckGraph, nodeId: string): boolean =>
  graph.nodeMap.get(nodeId)?.isDisabled === true;

const enabledRuleEdges = (
  internalEdges: readonly GraphEdge[],
  graph: PrecheckGraph,
) =>
  internalEdges
    .filter((e) => !isDisabled(graph, e.sourceNodeId))
    .map((e) => ({
      source: e.sourceNodeId,
      sourceHandle: e.sourcePort,
      target: e.targetNodeId,
    }));

const withoutDisabled = (
  ids: Iterable<string>,
  graph: PrecheckGraph,
): Set<string> => new Set([...ids].filter((id) => !isDisabled(graph, id)));

/** 본문 루프가 실행할 수 있는 노드 ID. Background 의 `background` 연결선 뒤로는 나아가지 않는다. */
export function collectRunnableIds(
  entryIds: Iterable<string>,
  internalEdges: readonly GraphEdge[],
  graph: PrecheckGraph,
  kindOf: NodeKindOf,
): Set<string> {
  const reached = reachSkippingBackgroundEdges(
    entryIds,
    enabledRuleEdges(internalEdges, graph),
    (id) => {
      const node = graph.nodeMap.get(id);
      return node !== undefined && kindOf(node.type) === 'background';
    },
  );
  return withoutDisabled(reached, graph);
}

/**
 * {@link collectRunnableIds} 에 워커가 실행할 수 있는 Background 본문 노드를 더한 것. 실행되지 않는 Background
 * (비활성이거나 비활성 노드를 거쳐야만 닿는 것)의 본문은 들어가지 않는다.
 */
export function collectRunnableIdsWithBackground(
  entryIds: Iterable<string>,
  internalEdges: readonly GraphEdge[],
  graph: PrecheckGraph,
): Set<string> {
  return withoutDisabled(
    reachSkippingBackgroundEdges(
      entryIds,
      enabledRuleEdges(internalEdges, graph),
    ),
    graph,
  );
}

/** 컨테이너의 본문 노드 · 본문 안 연결선 · 회차가 시작하는 노드. */
export function readContainerBody(
  containerNode: Node,
  graph: PrecheckGraph,
): {
  children: readonly Node[];
  internalEdges: GraphEdge[];
  entryIds: Set<string>;
} {
  const children = graph.childrenByContainer.get(containerNode.id) ?? [];
  const childIds = new Set(children.map((c) => c.id));
  const internalEdges = pickContainerInternalEdges(childIds, graph.allEdges);
  const entryIds = pickIterationEntryIds(
    pickContainerBodyTargets(containerNode.id, graph.allEdges),
    childIds,
    internalEdges,
  );
  return { children, internalEdges, entryIds };
}
