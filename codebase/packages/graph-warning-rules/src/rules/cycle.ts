import { hasExit } from '../node-routing';
import {
  GraphRuleEdge,
  GraphRuleGraph,
  GraphRuleNode,
  GraphWarningRuleResult,
} from '../types';

/**
 * `graph:unescapable-cycle` — 정상 경로로 빠져나갈 수 없는 순환에 붙이는 경고.
 *
 * 엔진은 분기 노드의 포트 선택으로 빠져나가는 순환(재시도 · 폴링)을 지원하므로 캔버스는 순환을 막지 않고
 * 위험한 순환만 배지로 알린다. 출구의 뜻, 경고를 붙이는 노드, 예외는 CLE-WF-EDGE 「순환은 경고만 하고
 * 막지 않는다」 가 정한다.
 *
 * @remarks 실행할 때의 포트 선택을 설정만 보고 어림한다. 조건식이 늘 같은 포트를 고르는지는 보지 않는다.
 */
export const UNESCAPABLE_CYCLE_RULE_ID = 'graph:unescapable-cycle';

const UNESCAPABLE_CYCLE_MESSAGE =
  'No node in this cycle can leave it on the normal path, so the loop may never end. Add a node that picks a port (such as If/Else) to the cycle and lead one of its ports out of the cycle.';

/**
 * 노드들을 서로 오갈 수 있는 묶음으로 나누고 순환이 있는 묶음만 돌려준다(Kosaraju). 큰 그래프에서
 * 호출 스택이 넘치지 않게 재귀를 쓰지 않는다.
 */
function findCycleGroups(
  ids: ReadonlySet<string>,
  edges: readonly GraphRuleEdge[],
): Set<string>[] {
  const next = new Map<string, string[]>();
  const prev = new Map<string, string[]>();
  for (const id of ids) {
    next.set(id, []);
    prev.set(id, []);
  }
  for (const { source, target } of edges) {
    if (!ids.has(source) || !ids.has(target)) continue;
    next.get(source)!.push(target);
    prev.get(target)!.push(source);
  }

  const finished: string[] = [];
  const seen = new Set<string>();
  for (const start of ids) {
    if (seen.has(start)) continue;
    seen.add(start);
    const stack = [{ id: start, i: 0 }];
    while (stack.length > 0) {
      const top = stack[stack.length - 1];
      const target = next.get(top.id)![top.i++];
      if (target === undefined) {
        finished.push(top.id);
        stack.pop();
      } else if (!seen.has(target)) {
        seen.add(target);
        stack.push({ id: target, i: 0 });
      }
    }
  }

  const groups: Set<string>[] = [];
  const grouped = new Set<string>();
  for (const start of finished.reverse()) {
    if (grouped.has(start)) continue;
    grouped.add(start);
    const group = new Set([start]);
    // 순회하는 동안 더한 노드도 이어서 방문한다.
    for (const id of group) {
      for (const source of prev.get(id)!) {
        if (grouped.has(source)) continue;
        grouped.add(source);
        group.add(source);
      }
    }
    if (group.size > 1 || next.get(start)!.includes(start)) groups.push(group);
  }
  return groups;
}

/** 순환 밖에서 연결선이 들어오는 노드. 여럿이거나 없으면 그 가운데 노드 ID 순으로 가장 앞선 노드. */
function findStart(
  cycle: ReadonlySet<string>,
  edges: readonly GraphRuleEdge[],
): string {
  const entries = edges
    .filter((e) => cycle.has(e.target) && !cycle.has(e.source))
    .map((e) => e.target);
  return (entries.length > 0 ? entries : [...cycle]).reduce((a, b) =>
    a < b ? a : b,
  );
}

const without = (
  ids: ReadonlySet<string>,
  removed: ReadonlySet<string>,
): Set<string> => new Set([...ids].filter((id) => !removed.has(id)));

/**
 * 정상 경로로 빠져나갈 수 없는 순환을 찾는다. 노드 유형별 규칙과 달리 그래프 전체를 한 번에 보므로 따로
 * 내보낸다. 결과는 노드와 연결선을 넘긴 순서에 기대지 않는다.
 */
export function evaluateGraphCycleWarnings(
  graph: GraphRuleGraph,
): GraphWarningRuleResult[] {
  const nodes = new Map<string, GraphRuleNode>(
    graph.nodes.map((n) => [n.id, n]),
  );
  // 컨테이너가 본문의 결과를 모으는 `emit` 과 본문으로 들어가는 `body` 는 노드 안의 반복이라 순환에서 뺀다.
  // `body` 는 본문 안 순환이 시작하는 노드를 찾을 때만 본다.
  const edgesWithBody = graph.edges.filter(
    (e) =>
      nodes.has(e.source) && nodes.has(e.target) && e.targetHandle !== 'emit',
  );
  const edges = edgesWithBody.filter((e) => e.sourceHandle !== 'body');
  const outgoing = new Map<string, GraphRuleEdge[]>();
  for (const edge of edges) {
    const list = outgoing.get(edge.source);
    if (list) list.push(edge);
    else outgoing.set(edge.source, [edge]);
  }

  const warned = new Set<string>();
  const pending = [new Set(nodes.keys())];
  for (let ids = pending.pop(); ids; ids = pending.pop()) {
    for (const cycle of findCycleGroups(ids, edges)) {
      const exits = new Set(
        [...cycle].filter((id) =>
          hasExit(nodes.get(id)!, outgoing.get(id) ?? [], cycle),
        ),
      );
      if (exits.size > 0) {
        // 남은 노드끼리 다시 순환을 이루는지 본다. 바깥 순환의 출구가 안쪽 순환을 가리지 않게 한다.
        pending.push(without(cycle, exits));
        continue;
      }
      const start = findStart(cycle, edgesWithBody);
      const sources = new Set(
        edges
          .filter((e) => e.target === start && cycle.has(e.source))
          .map((e) => e.source),
      );
      for (const id of sources) warned.add(id);
      // 경고한 노드를 빼고 남은 순환도 따로 경고한다.
      pending.push(without(cycle, sources));
    }
  }

  return [...warned].sort().map((nodeId) => ({
    ruleId: UNESCAPABLE_CYCLE_RULE_ID,
    severity: 'warning',
    nodeId,
    message: UNESCAPABLE_CYCLE_MESSAGE,
  }));
}
