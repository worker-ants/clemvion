import type { GraphEdge } from './graph-builder';

/**
 * 컨테이너 본문 안 연결선(양 끝이 모두 `childIds` 에 있는 연결선)을 고른다.
 * 컨테이너 실행 계획(`ExecutionEngineService.planContainerBody`)과 실행 전 검사(`ParallelPrecheck` ·
 * `readContainerBody`)가 함께 쓴다.
 */
export function pickContainerInternalEdges(
  childIds: ReadonlySet<string>,
  allEdges: readonly GraphEdge[],
): GraphEdge[] {
  return allEdges
    .filter((e) => childIds.has(e.sourceNodeId) && childIds.has(e.targetNodeId))
    .map((e) => ({
      sourceNodeId: e.sourceNodeId,
      sourcePort: e.sourcePort,
      targetNodeId: e.targetNodeId,
      targetPort: e.targetPort,
    }));
}

/** 컨테이너의 `body` 포트 연결선이 가리키는 노드 ID. */
export function pickContainerBodyTargets(
  containerId: string,
  allEdges: readonly GraphEdge[],
): Set<string> {
  return new Set(
    allEdges
      .filter((e) => e.sourceNodeId === containerId && e.sourcePort === 'body')
      .map((e) => e.targetNodeId),
  );
}

/**
 * 회차가 시작하는 본문 노드 ID. `body` 연결선이 가리키는 본문 노드이고, `body` 연결선이 없으면 들어오는 본문
 * 연결선이 없는 노드다. 회차 루프(`ExecutionEngineService.executeContainerBody`)와 실행 전 검사
 * (`readContainerBody`)가 함께 쓴다.
 *
 * @param bodyTargets   {@link pickContainerBodyTargets} 의 결과
 * @param internalEdges {@link pickContainerInternalEdges} 의 결과
 */
export function pickIterationEntryIds(
  bodyTargets: ReadonlySet<string>,
  childIds: ReadonlySet<string>,
  internalEdges: readonly GraphEdge[],
): Set<string> {
  if (bodyTargets.size > 0) {
    return new Set([...bodyTargets].filter((id) => childIds.has(id)));
  }
  const withIncoming = new Set(internalEdges.map((e) => e.targetNodeId));
  return new Set([...childIds].filter((id) => !withIncoming.has(id)));
}
