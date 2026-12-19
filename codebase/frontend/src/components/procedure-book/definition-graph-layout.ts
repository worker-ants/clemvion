import type { DefinitionGraph, GraphNode } from "./definition-graph-model";

/**
 * 절차 그래프의 자동 배치(CLE-SOP-BOOK-UI-GRAPH 「배치」).
 *
 * 구역은 왼쪽부터 클래스 · 인스턴스 · 절차 · 없는 항목이다. 절차 구역만 칸으로 나누고 나머지 구역은 한 줄로
 * 세운다. 위치는 저장하지 않는다. 사용자가 끌어 옮긴 위치는 그래프 탭이 이 결과 위에 덮는다.
 */

export const GRAPH_NODE_WIDTH = 208;
export const GRAPH_NODE_HEIGHT = 76;
const COLUMN_GAP = 64;
const ROW_GAP = 20;
const LANE_GAP = 112;

export interface GraphPoint {
  x: number;
  y: number;
}

/**
 * 절차 노드 키 → 칸. 진입 절차가 첫 칸이고, 실제로 쓰는 다음 절차(물려받은 것 포함)를 따라 가장 짧은
 * 길로 칸을 정한다. 진입에서 닿지 않는 절차는 마지막 칸 오른쪽 칸에 모은다.
 */
export function procedureColumns(graph: DefinitionGraph): Map<string, number> {
  const procedures = graph.nodes.filter((node) => node.kind === "procedure");
  const next = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.kind !== "next" || !graph.byKey.has(edge.target)) continue;
    if (graph.byKey.get(edge.target)?.kind !== "procedure") continue;
    next.set(edge.source, [...(next.get(edge.source) ?? []), edge.target]);
  }
  const columns = new Map<string, number>();
  let frontier = procedures.filter((node) => node.entry).map((node) => node.key);
  for (const key of frontier) columns.set(key, 0);
  let column = 0;
  while (frontier.length > 0) {
    const following: string[] = [];
    for (const key of frontier) {
      for (const target of next.get(key) ?? []) {
        if (columns.has(target)) continue;
        columns.set(target, column + 1);
        following.push(target);
      }
    }
    if (following.length > 0) column += 1;
    frontier = following;
  }
  const unreached = columns.size === 0 ? 0 : column + 1;
  for (const node of procedures) if (!columns.has(node.key)) columns.set(node.key, unreached);
  return new Map(procedures.map((node) => [node.key, columns.get(node.key) ?? 0]));
}

/** 클래스를 상위 클래스가 먼저 오도록 세운다. 상위가 없는 클래스부터 정의 순서로 내려간다. */
function classOrder(graph: DefinitionGraph): GraphNode[] {
  const classes = graph.nodes.filter((node) => node.kind === "class");
  const children = new Map<string, string[]>();
  const hasParent = new Set<string>();
  for (const edge of graph.edges) {
    if (edge.kind !== "parent" || graph.byKey.get(edge.target)?.kind !== "class") continue;
    children.set(edge.target, [...(children.get(edge.target) ?? []), edge.source]);
    hasParent.add(edge.source);
  }
  const ordered: GraphNode[] = [];
  const visited = new Set<string>();
  const visit = (key: string) => {
    if (visited.has(key)) return;
    visited.add(key);
    const node = graph.byKey.get(key);
    if (node) ordered.push(node);
    for (const child of children.get(key) ?? []) visit(child);
  };
  for (const node of classes) if (!hasParent.has(node.key)) visit(node.key);
  // 상위 클래스 순환에 든 클래스는 뿌리가 없다. 정의 순서로 남은 것부터 내려간다.
  for (const node of classes) visit(node.key);
  return ordered;
}

/** 인스턴스를 속한 클래스 순서로 묶는다. 없는 클래스에 속한 인스턴스는 끝에 둔다. */
function instanceOrder(graph: DefinitionGraph, classes: GraphNode[]): GraphNode[] {
  const rank = new Map<string, number>();
  classes.forEach((node, position) => {
    if (!rank.has(node.id)) rank.set(node.id, position);
  });
  return graph.nodes
    .filter((node) => node.kind === "instance")
    .map((node, position) => ({ node, position }))
    .sort((a, b) => {
      const ra = rank.get(a.node.classId ?? "") ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b.node.classId ?? "") ?? Number.MAX_SAFE_INTEGER;
      return ra - rb || a.position - b.position;
    })
    .map(({ node }) => node);
}

function stack(nodes: GraphNode[], x: number, out: Map<string, GraphPoint>) {
  nodes.forEach((node, row) => out.set(node.key, { x, y: row * (GRAPH_NODE_HEIGHT + ROW_GAP) }));
}

export function layoutGraph(graph: DefinitionGraph): Map<string, GraphPoint> {
  const out = new Map<string, GraphPoint>();
  let x = 0;
  const lane = (nodes: GraphNode[]) => {
    if (nodes.length === 0) return;
    stack(nodes, x, out);
    x += GRAPH_NODE_WIDTH + LANE_GAP;
  };

  const classes = classOrder(graph);
  lane(classes);
  lane(instanceOrder(graph, classes));

  const columns = procedureColumns(graph);
  const byColumn = new Map<number, GraphNode[]>();
  for (const node of graph.nodes) {
    if (node.kind !== "procedure") continue;
    const column = columns.get(node.key) ?? 0;
    byColumn.set(column, [...(byColumn.get(column) ?? []), node]);
  }
  const columnCount = byColumn.size === 0 ? 0 : Math.max(...byColumn.keys()) + 1;
  for (let column = 0; column < columnCount; column += 1) {
    stack(byColumn.get(column) ?? [], x + column * (GRAPH_NODE_WIDTH + COLUMN_GAP), out);
  }
  if (columnCount > 0) x += columnCount * (GRAPH_NODE_WIDTH + COLUMN_GAP) - COLUMN_GAP + LANE_GAP;

  lane(graph.nodes.filter((node) => node.kind === "missing"));
  return out;
}
