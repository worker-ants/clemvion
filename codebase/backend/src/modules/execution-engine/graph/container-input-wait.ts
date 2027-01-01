import type { Node } from '../../nodes/entities/node.entity';
import { blockingInContainerMessage } from './invalid-child-message';
import type { NodeKindOf, PrecheckGraph } from './precheck-graph';
import { collectRunnableIds, readContainerBody } from './runnable-nodes';

/**
 * 컨테이너 회차에서 실행될 수 있는 본문 노드 가운데 늘 입력을 기다리는 노드(`blocking`)가
 * 있으면 첫 회차 전에 던진다(CLE-EXEC-CONTAINER §본문 제약, NERV Task CLE-T-2YDAQQ). 회차
 * 안에서 처음 막으면 그 회차 하나의 실패가 되어 항목 에러 정책(`skip` · `continue`)에
 * 묻히고, 앞 노드의 부수효과가 회차마다 남는다.
 *
 * 엔진의 `runContainerInner` 가 첫 회차 전에, `ParallelPrecheck` 가 병렬 분기 안 컨테이너를
 * 병렬 분기 시작 전에 검사하려고 부른다.
 *
 * 회차가 실행하지 않는 노드는 보지 않는다. 비활성 노드, 본문 진입 노드에서 닿지 않거나
 * 비활성 노드를 거쳐야만 닿는 노드, Background 본문 노드다({@link collectRunnableIds}).
 * 안쪽 컨테이너는 그 본문까지 내려간다. `containerId` 가 돌고 도는 그래프는 `visited` 로
 * 멈춘다.
 *
 * buttons · ai_conversation 처럼 실행해야 대기 여부가 정해지는 노드는 엔진의
 * `executeContainerBody` 가 실행 중에 막는다. 에러 문구는 그 가드와 같다.
 */
export function assertContainerBodyInputWaitAllowed(
  containerNode: Node,
  graph: PrecheckGraph,
  kindOf: NodeKindOf,
  visited: Set<string> = new Set(),
): void {
  if (visited.has(containerNode.id)) return;
  visited.add(containerNode.id);
  const { children, internalEdges, entryIds } = readContainerBody(
    containerNode,
    graph,
  );
  const runnableIds = collectRunnableIds(
    entryIds,
    internalEdges,
    graph,
    kindOf,
  );
  for (const child of children) {
    if (!runnableIds.has(child.id)) continue;
    const childKind = kindOf(child.type);
    if (childKind === 'blocking') {
      throw new Error(blockingInContainerMessage(child, containerNode));
    }
    if (childKind === 'container') {
      assertContainerBodyInputWaitAllowed(child, graph, kindOf, visited);
    }
  }
}
