import { MarkerType, type Edge } from "@xyflow/react";
import type { TFunction } from "@/lib/i18n";
import { GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH, type GraphPoint } from "./definition-graph-layout";
import type {
  DefinitionGraph,
  GraphEdge,
  GraphEdgeKind,
  GraphFocus,
  GraphNode,
  GraphSelection,
} from "./definition-graph-model";
import type { GraphFlowNode } from "./definition-graph-node";

/**
 * 절차 그래프를 React Flow 의 노드 · 간선 목록으로 바꾸는 순수 함수(CLE-SOP-BOOK-UI-GRAPH 「그래프 노드」 · 「간선」).
 *
 * 부를 때마다 새 객체를 만든다. 그래프 탭이 `useStableItems` 로 내용이 같은 항목을 이전 객체로 바꾸므로
 * 항목에는 일반 데이터만 담는다. 함수를 담으면 그 노드는 폼에 한 글자를 칠 때마다 다시 그려진다.
 */

/** 간선 종류. 물려받은 다음 절차는 선 모양과 이름이 달라 따로 센다. */
export type GraphEdgeStyleKey = GraphEdgeKind | "inherited";

/** 간선 종류마다 선 모양과 색. 범례도 이 표로 그린다. */
export const EDGE_STYLES: Record<GraphEdgeStyleKey, { stroke: string; dash?: string; width: number }> = {
  next: { stroke: "#2563eb", width: 1.75 },
  inherited: { stroke: "#2563eb", dash: "6 4", width: 1.5 },
  extends: { stroke: "#7c3aed", dash: "2 3", width: 1.75 },
  onBusiness: { stroke: "#ea580c", dash: "9 3 2 3", width: 1.75 },
  parent: { stroke: "#0d9488", width: 2.25 },
  relation: { stroke: "#64748b", width: 1.25 },
};

/** 노드와 간선이 함께 쓰는 화면 상태 */
export interface GraphFlowView {
  /** 중심 보기에서 그릴 항목. 전체 보기면 `null` 이다. */
  visible: GraphFocus | null;
  selection: GraphSelection | null;
  /** 또렷하게 그릴 항목. 고른 것이 없으면 `null` 이고 모두 또렷하다. */
  focus: GraphFocus | null;
}

export interface GraphNodeFlowView extends GraphFlowView {
  /** 사용자가 끌어 옮긴 위치. 자동 배치보다 먼저 쓴다. */
  dragged: ReadonlyMap<string, GraphPoint>;
  auto: ReadonlyMap<string, GraphPoint>;
  editable: boolean;
}

export function toFlowNodes(graph: DefinitionGraph, view: GraphNodeFlowView, t: TFunction): GraphFlowNode[] {
  const { visible, selection, focus, dragged, auto, editable } = view;
  const toFlowNode = (node: GraphNode): GraphFlowNode => ({
    id: node.key,
    type: "item",
    position: dragged.get(node.key) ?? auto.get(node.key) ?? { x: 0, y: 0 },
    // 크기를 정해 두고 잰 값도 같이 넘긴다. 잰 값이 없으면 노드를 새로 만들 때마다 연결점 위치를
    // 다시 재느라 간선이 한 프레임 사라진다.
    width: GRAPH_NODE_WIDTH,
    height: GRAPH_NODE_HEIGHT,
    measured: { width: GRAPH_NODE_WIDTH, height: GRAPH_NODE_HEIGHT },
    selected: selection?.type === "node" && selection.key === node.key,
    ariaLabel: `${t(`procedureBooks.graph.kinds.${node.kind}`)} ${node.id}`,
    data: {
      node,
      dimmed: focus !== null && !focus.nodes.has(node.key),
      connectable: editable && node.kind !== "missing",
    },
  });
  return graph.nodes.filter((node) => !visible || visible.nodes.has(node.key)).map(toFlowNode);
}

export function toFlowEdges(graph: DefinitionGraph, view: GraphFlowView, t: TFunction): Edge[] {
  const { visible, selection, focus } = view;
  const toFlowEdge = (edge: GraphEdge): Edge => {
    const styleKey: GraphEdgeStyleKey = edge.inherited ? "inherited" : edge.kind;
    const style = EDGE_STYLES[styleKey];
    const selected = selection?.type === "edge" && selection.key === edge.key;
    const dimmed = focus !== null && !focus.edges.has(edge.key);
    const errors = edge.issues.filter((issue) => issue.severity === "error").length;
    const marker = { type: MarkerType.ArrowClosed, color: style.stroke, width: 16, height: 16 };
    const issueLabel =
      edge.issues.length > 0
        ? t("procedureBooks.definition.issueCount", { errors, warnings: edge.issues.length - errors })
        : "";
    return {
      id: edge.key,
      source: edge.source,
      target: edge.target,
      selected,
      label: [edge.relation, issueLabel].filter(Boolean).join(" · ") || undefined,
      labelStyle: errors > 0 ? { fill: "hsl(var(--destructive))" } : undefined,
      ariaLabel: t("procedureBooks.graph.edgeLabel", {
        kind: t(`procedureBooks.graph.edges.${styleKey}`),
        from: graph.byKey.get(edge.source)?.id ?? edge.source,
        to: graph.byKey.get(edge.target)?.id ?? edge.target,
      }),
      style: {
        stroke: errors > 0 ? "hsl(var(--destructive))" : style.stroke,
        strokeWidth: selected ? style.width + 1.5 : style.width,
        strokeDasharray: style.dash,
        opacity: dimmed ? 0.15 : 1,
      },
      markerEnd: marker,
      markerStart: edge.both ? { ...marker, orient: "auto-start-reverse" } : undefined,
    };
  };
  return graph.edges.filter((edge) => !visible || visible.edges.has(edge.key)).map(toFlowEdge);
}
