import { describe, expect, it } from "vitest";
import type { ProcedureBookCheckIssue, ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { translate, type TFunction } from "@/lib/i18n";
import {
  EDGE_STYLES,
  toFlowEdges,
  toFlowNodes,
  type GraphFlowView,
  type GraphNodeFlowView,
} from "../definition-graph-flow";
import { GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH, layoutGraph } from "../definition-graph-layout";
import { buildDefinitionGraph, centerView, neighborhood } from "../definition-graph-model";

/** 절차 그래프를 React Flow 목록으로 바꾸는 함수(CLE-SOP-BOOK-UI-GRAPH 「그래프 노드」 · 「간선」). */

const t: TFunction = (key, params) => translate("ko", key, params);

const definition: ProcedureBookDefinition = {
  formatVersion: 1,
  ontology: {
    classes: [{ id: "order", label: "주문" }],
    instances: [{ id: "vip", classId: "order", label: "VIP" }],
    relations: [{ name: "hasItem" }, { name: "linked", direction: "both" }],
    edges: [
      { from: "order", name: "hasItem", to: "start" },
      { from: "vip", name: "linked", to: "order" },
    ],
  },
  procedures: [
    { id: "base", label: "기본", next: ["start"] },
    { id: "start", label: "시작", entry: true, next: ["lost"] },
    { id: "refund", label: "환불", extends: "base" },
  ],
  tools: [],
  guides: [],
};

const issue = (severity: ProcedureBookCheckIssue["severity"]): ProcedureBookCheckIssue => ({
  severity,
  code: "x",
  kind: "edge",
  target: "order → start",
  message: "m",
});

const graph = buildDefinitionGraph(definition, []);
const auto = layoutGraph(graph);
const all: GraphFlowView = { visible: null, selection: null, focus: null };

function nodesOf(view: Partial<GraphNodeFlowView> = {}) {
  const nodes = toFlowNodes(graph, { ...all, dragged: new Map(), auto, editable: true, ...view }, t);
  return new Map(nodes.map((node) => [node.id, node]));
}

function edgesOf(view: Partial<GraphFlowView> = {}, source = graph) {
  return new Map(toFlowEdges(source, { ...all, ...view }, t).map((edge) => [edge.id, edge]));
}

describe("toFlowNodes", () => {
  it("자동 배치 위치에 정한 크기로 놓고 종류와 ID 를 이름으로 준다", () => {
    const nodes = nodesOf();
    expect([...nodes.keys()]).toEqual(graph.nodes.map((node) => node.key));
    expect(nodes.get("procedure:1")).toMatchObject({
      type: "item",
      position: auto.get("procedure:1"),
      width: GRAPH_NODE_WIDTH,
      height: GRAPH_NODE_HEIGHT,
      measured: { width: GRAPH_NODE_WIDTH, height: GRAPH_NODE_HEIGHT },
      selected: false,
      ariaLabel: "절차 start",
      data: { node: graph.byKey.get("procedure:1"), dimmed: false, connectable: true },
    });
  });

  it("끌어 옮긴 위치를 자동 배치보다 먼저 쓴다", () => {
    const nodes = nodesOf({ dragged: new Map([["procedure:0", { x: 7, y: 8 }]]) });
    expect(nodes.get("procedure:0")!.position).toEqual({ x: 7, y: 8 });
    expect(nodes.get("procedure:1")!.position).toEqual(auto.get("procedure:1"));
  });

  it("읽기 전용이거나 없는 항목이면 이을 수 없다", () => {
    const connectable = (editable: boolean) =>
      [...nodesOf({ editable }).values()].filter((node) => node.data.connectable).map((node) => node.id);
    expect(connectable(false)).toEqual([]);
    expect(connectable(true)).toEqual(["class:0", "instance:0", "procedure:0", "procedure:1", "procedure:2"]);
  });

  it("고른 노드를 표시하고 이웃이 아닌 노드를 흐리게 한다", () => {
    const selection = { type: "node", key: "procedure:2" } as const;
    const nodes = nodesOf({ selection, focus: neighborhood(graph, selection) });
    expect([...nodes.values()].filter((node) => node.selected).map((node) => node.id)).toEqual(["procedure:2"]);
    expect(nodes.get("procedure:0")!.data.dimmed).toBe(false);
    expect(nodes.get("class:0")!.data.dimmed).toBe(true);
  });

  it("같은 키의 간선을 골랐을 때는 노드를 고른 것으로 보지 않는다", () => {
    const nodes = nodesOf({ selection: { type: "edge", key: "procedure:2" } });
    expect([...nodes.values()].some((node) => node.selected)).toBe(false);
  });
});

describe("toFlowEdges", () => {
  it("간선 종류마다 정한 선 모양과 이름으로 그린다", () => {
    const edges = edgesOf();
    expect(edges.get("next:0:0")).toMatchObject({
      source: "procedure:0",
      target: "procedure:1",
      selected: false,
      ariaLabel: "다음 절차 base → start",
      style: { stroke: EDGE_STYLES.next.stroke, strokeWidth: EDGE_STYLES.next.width, opacity: 1 },
    });
    expect(edges.get("next:0:0")!.style!.strokeDasharray).toBeUndefined();
    expect(edges.get("inherited:2:0")!.style!.strokeDasharray).toBe(EDGE_STYLES.inherited.dash);
    expect(edges.get("inherited:2:0")!.ariaLabel).toBe("물려받은 다음 절차 refund → start");
    expect(edges.get("extends:2")!.style!.stroke).toBe(EDGE_STYLES.extends.stroke);
  });

  it("정의에 없는 ID 로 가는 간선도 그 ID 로 이름을 준다", () => {
    expect(edgesOf().get("next:1:0")!.ariaLabel).toContain("start → lost");
  });

  it("관계 간선은 관계 이름을 보이고 양방향이면 양쪽에 화살표를 둔다", () => {
    const edges = edgesOf();
    expect(edges.get("relation:0")).toMatchObject({ label: "hasItem", markerStart: undefined });
    expect(edges.get("relation:1")).toMatchObject({
      label: "linked",
      markerStart: { color: EDGE_STYLES.relation.stroke, orient: "auto-start-reverse" },
      markerEnd: { color: EDGE_STYLES.relation.stroke },
    });
    expect(edges.get("next:0:0")!.label).toBeUndefined();
  });

  it("오류가 있으면 선과 글을 오류 색으로 그리고 경고만 있으면 개수만 보인다", () => {
    const withIssues = (issues: ProcedureBookCheckIssue[]) => {
      const edges = graph.edges.map((edge) => (edge.key === "relation:0" ? { ...edge, issues } : edge));
      return edgesOf({}, { ...graph, edges }).get("relation:0")!;
    };
    const failed = withIssues([issue("error"), issue("warning")]);
    expect(failed.style!.stroke).toBe("hsl(var(--destructive))");
    expect(failed.labelStyle).toEqual({ fill: "hsl(var(--destructive))" });
    expect(failed.label).toBe(
      `hasItem · ${t("procedureBooks.definition.issueCount", { errors: 1, warnings: 1 })}`,
    );
    const warned = withIssues([issue("warning")]);
    expect(warned.style!.stroke).toBe(EDGE_STYLES.relation.stroke);
    expect(warned.labelStyle).toBeUndefined();
    expect(warned.label).toBe(
      `hasItem · ${t("procedureBooks.definition.issueCount", { errors: 0, warnings: 1 })}`,
    );
  });

  it("고른 간선은 굵게, 나머지는 흐리게 그린다", () => {
    const selection = { type: "edge", key: "next:0:0" } as const;
    const edges = edgesOf({ selection, focus: neighborhood(graph, selection) });
    expect(edges.get("next:0:0")).toMatchObject({
      selected: true,
      style: { strokeWidth: EDGE_STYLES.next.width + 1.5, opacity: 1 },
    });
    expect(edges.get("relation:0")).toMatchObject({
      selected: false,
      style: { strokeWidth: EDGE_STYLES.relation.width, opacity: 0.15 },
    });
  });
});

describe("중심 보기", () => {
  it("보이는 노드와 간선만 낸다", () => {
    const visible = centerView(graph, "instance:0", 1)!;
    expect([...nodesOf({ visible }).keys()].sort()).toEqual([...visible.nodes].sort());
    expect([...edgesOf({ visible }).keys()].sort()).toEqual([...visible.edges].sort());
    expect(visible.nodes.size).toBeLessThan(graph.nodes.length);
  });
});
