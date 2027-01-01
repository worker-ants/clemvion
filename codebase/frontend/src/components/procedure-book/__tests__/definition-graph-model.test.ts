import { describe, expect, it } from "vitest";
import type { ProcedureBookCheckIssue, ProcedureBookDefinition } from "@/lib/api/procedure-books";
import {
  buildDefinitionGraph,
  centerView,
  classSummary,
  graphItemIds,
  neighborhood,
  procedureSummary,
  referringFields,
  remapGraphState,
  remapIndexes,
  remapNodeKey,
  searchGraphNodes,
  type GraphItemIds,
  type GraphViewState,
} from "../definition-graph-model";

/** 절차 그래프 모델(CLE-SOP-BOOK-UI-GRAPH 「그래프 노드」 · 「간선」 · 「고르기와 옆 패널」 · 「중심 · 단계 보기」). */

function sample(): ProcedureBookDefinition {
  return {
    formatVersion: 1,
    ontology: {
      classes: [
        { id: "order", label: "주문", anchorable: true },
        { id: "refundOrder", label: "환불 주문", parent: "order" },
      ],
      instances: [
        { id: "vip", classId: "order", label: "VIP 주문" },
        { id: "ghost", classId: "noClass", label: "유령" },
      ],
      relations: [{ name: "hasItem" }, { name: "linked", direction: "both" }],
      edges: [
        { from: "order", name: "hasItem", to: "refund" },
        { from: "vip", name: "linked", to: "nowhere" },
      ],
    },
    procedures: [
      { id: "base", label: "공통", next: ["start"] },
      { id: "start", label: "시작", entry: true, automation: "auto", next: ["refund", "lost"] },
      {
        id: "refund",
        label: "환불",
        extends: "base",
        failure: { onBusiness: "start" },
        action: { toolId: "refund.create", type: "create" },
      },
      { id: "child", label: "하위", extends: "base" },
    ],
    tools: [],
    guides: [],
  };
}

const issue = (
  kind: ProcedureBookCheckIssue["kind"],
  target: string,
  severity: ProcedureBookCheckIssue["severity"] = "error",
): ProcedureBookCheckIssue => ({ severity, code: "x", kind, target, message: "m" });

describe("buildDefinitionGraph 노드", () => {
  it("클래스 · 인스턴스 · 절차를 컬렉션 위치로 키를 정해 노드로 만든다", () => {
    const graph = buildDefinitionGraph(sample());
    const keys = graph.nodes.map((node) => node.key);
    expect(keys).toEqual(
      expect.arrayContaining([
        "class:0",
        "class:1",
        "instance:0",
        "instance:1",
        "procedure:0",
        "procedure:1",
        "procedure:2",
        "procedure:3",
      ]),
    );
    const order = graph.byKey.get("class:0");
    expect(order).toMatchObject({ kind: "class", id: "order", label: "주문", anchorable: true, index: 0 });
    const start = graph.byKey.get("procedure:1");
    expect(start).toMatchObject({ kind: "procedure", id: "start", entry: true, automation: "auto" });
    expect(graph.byKey.get("procedure:2")).toMatchObject({ toolId: "refund.create" });
  });

  it("인스턴스의 classId 가 없는 클래스면 표시하고 간선은 만들지 않는다", () => {
    const graph = buildDefinitionGraph(sample());
    expect(graph.byKey.get("instance:0")).toMatchObject({ classId: "order", classMissing: false });
    expect(graph.byKey.get("instance:1")).toMatchObject({ classId: "noClass", classMissing: true });
    expect(graph.byKey.has("missing:noClass")).toBe(false);
  });

  it("없는 ID 는 가리키는 값이 여럿이어도 없는 항목 노드 하나로 잇는다", () => {
    const definition = sample();
    (definition.procedures as Record<string, unknown>[])[3].next = ["lost"];
    const graph = buildDefinitionGraph(definition);
    const missing = graph.nodes.filter((node) => node.kind === "missing");
    expect(missing.map((node) => node.id).sort()).toEqual(["lost", "nowhere"]);
    expect(graph.edges.filter((edge) => edge.target === "missing:lost")).toHaveLength(2);
  });

  it("모양이 틀린 항목은 건너뛰지만 다른 항목의 위치는 그대로 둔다", () => {
    const definition = sample();
    (definition.procedures as unknown[]).splice(0, 0, "broken");
    const graph = buildDefinitionGraph(definition);
    expect(graph.byKey.has("procedure:0")).toBe(false);
    expect(graph.byKey.get("procedure:1")).toMatchObject({ id: "base", index: 1 });
  });

  it("검증 항목을 kind · target 노드에 붙이고 relation · tool · guide 항목은 붙이지 않는다", () => {
    const graph = buildDefinitionGraph(sample(), [
      issue("procedure", "refund"),
      issue("class", "order", "warning"),
      issue("instance", "vip"),
      issue("relation", "hasItem"),
      issue("tool", "refund.create"),
    ]);
    expect(graph.byKey.get("procedure:2")?.issues.map((item) => item.kind)).toEqual(["procedure"]);
    expect(graph.byKey.get("class:0")?.issues[0].severity).toBe("warning");
    expect(graph.byKey.get("instance:0")?.issues).toHaveLength(1);
    const all = [...graph.nodes.flatMap((node) => node.issues), ...graph.edges.flatMap((edge) => edge.issues)];
    expect(all.map((item) => item.kind).sort()).toEqual(["class", "instance", "procedure"]);
  });

  it.each(["extends-cycle", "next-cycle", "parent-cycle"])(
    "%s 순환 항목은 target 사슬의 노드마다 붙인다",
    (code) => {
      const kind = code === "parent-cycle" ? "class" : "procedure";
      const target = kind === "class" ? "order → refundOrder → order" : "base → refund → base";
      const graph = buildDefinitionGraph(sample(), [{ ...issue(kind, target), code }]);
      const keys = kind === "class" ? ["class:0", "class:1"] : ["procedure:0", "procedure:2"];
      for (const key of keys) expect(graph.byKey.get(key)?.issues.map((item) => item.code)).toEqual([code]);
      const others = graph.nodes.filter((node) => !keys.includes(node.key));
      expect(others.every((node) => node.issues.length === 0)).toBe(true);
    },
  );

  it("잘린 대상의 마지막 ID 에는 붙이지 않는다", () => {
    const graph = buildDefinitionGraph(sample(), [
      { ...issue("procedure", "base → refund"), code: "next-cycle", targetTruncated: true },
      { ...issue("edge", "order-hasItem->refund"), targetTruncated: true },
    ]);
    expect(graph.byKey.get("procedure:0")?.issues).toHaveLength(1);
    expect(graph.byKey.get("procedure:2")?.issues).toHaveLength(0);
    expect(graph.edges.every((edge) => edge.issues.length === 0)).toBe(true);
  });

  it("kind 가 edge 인 검증 항목은 그 관계 간선에 붙인다", () => {
    const graph = buildDefinitionGraph(sample(), [issue("edge", "order-hasItem->refund", "warning")]);
    expect(graph.edges.find((edge) => edge.key === "relation:0")?.issues).toHaveLength(1);
    expect(graph.edges.find((edge) => edge.key === "relation:1")?.issues).toHaveLength(0);
  });
});

describe("buildDefinitionGraph 간선", () => {
  it("다음 절차 · 상속 · 업무 거절 이동 · 상위 클래스 · 관계 간선을 만든다", () => {
    const graph = buildDefinitionGraph(sample());
    const own = graph.edges.filter((edge) => !edge.inherited);
    const summary = own.map((edge) => `${edge.kind} ${edge.source}->${edge.target}`).sort();
    expect(summary).toEqual(
      [
        "next procedure:0->procedure:1",
        "next procedure:1->procedure:2",
        "next procedure:1->missing:lost",
        "extends procedure:2->procedure:0",
        "extends procedure:3->procedure:0",
        "onBusiness procedure:2->procedure:1",
        "parent class:1->class:0",
        "relation class:0->procedure:2",
        "relation instance:0->missing:nowhere",
      ].sort(),
    );
    expect(graph.edges.find((edge) => edge.key === "relation:0")).toMatchObject({ relation: "hasItem", both: false });
    expect(graph.edges.find((edge) => edge.key === "relation:1")).toMatchObject({ relation: "linked", both: true });
  });

  it("자기 next 가 비어 조상의 목록을 쓰면 물려받은 다음 절차 간선을 만든다", () => {
    const graph = buildDefinitionGraph(sample());
    const inherited = graph.edges.filter((edge) => edge.inherited);
    expect(inherited.map((edge) => `${edge.source}->${edge.target}`).sort()).toEqual([
      "procedure:2->procedure:1",
      "procedure:3->procedure:1",
    ]);
    const childEdge = inherited.find((edge) => edge.source === "procedure:3");
    expect(childEdge?.owner).toMatchObject({ collection: "procedures", index: 0, id: "base", field: "next" });
  });

  it("자기 next 가 있으면 조상 목록을 그리지 않는다", () => {
    const definition = sample();
    (definition.procedures as Record<string, unknown>[])[3].next = ["start"];
    const graph = buildDefinitionGraph(definition);
    expect(graph.edges.filter((edge) => edge.source === "procedure:3" && edge.kind === "next")).toEqual([
      expect.objectContaining({ target: "procedure:1", inherited: false }),
    ]);
  });

  it("상속 순환이 있어도 멈춘다", () => {
    const definition = sample();
    (definition.procedures as Record<string, unknown>[])[0].extends = "refund";
    (definition.procedures as Record<string, unknown>[])[0].next = [];
    expect(() => buildDefinitionGraph(definition)).not.toThrow();
  });

  it("관계 간선 끝은 클래스 · 인스턴스 · 절차 순서로 찾는다", () => {
    const definition = sample();
    (definition.ontology as { edges: unknown[] }).edges = [{ from: "start", name: "hasItem", to: "vip" }];
    const graph = buildDefinitionGraph(definition);
    expect(graph.edges.find((edge) => edge.kind === "relation")).toMatchObject({
      source: "procedure:1",
      target: "instance:0",
    });
  });
});

describe("옆 패널 요약", () => {
  it("절차 요약은 상속 사슬 · 실제로 쓰는 다음 절차와 그 목록을 적은 절차 · 업무 거절 이동 · 실행 도구다", () => {
    expect(procedureSummary(sample(), 2)).toEqual({
      chain: ["refund", "base"],
      next: ["start"],
      nextFrom: "base",
      onBusiness: "start",
      toolId: "refund.create",
    });
    expect(procedureSummary(sample(), 1)).toMatchObject({ chain: ["start"], next: ["refund", "lost"], nextFrom: "start" });
  });

  it("클래스 요약은 상위 클래스 사슬과 인스턴스 수다", () => {
    expect(classSummary(sample(), 1)).toEqual({ parentChain: ["order"], instanceCount: 0 });
    expect(classSummary(sample(), 0)).toEqual({ parentChain: [], instanceCount: 1 });
  });

  it("상위 클래스 순환에서도 사슬이 끝난다", () => {
    const definition = sample();
    ((definition.ontology as { classes: Record<string, unknown>[] }).classes[0]).parent = "refundOrder";
    expect(classSummary(definition, 1)?.parentChain).toEqual(["order"]);
  });

  it("없는 항목은 그 ID 를 가리키는 필드 목록을 겹치지 않게 낸다", () => {
    const definition = sample();
    (definition.procedures as Record<string, unknown>[])[0].next = ["lost"];
    const graph = buildDefinitionGraph(definition);
    expect(referringFields(graph, "missing:lost")).toEqual([
      { collection: "procedures", index: 0, id: "base", field: "next", position: 0 },
      { collection: "procedures", index: 1, id: "start", field: "next", position: 1 },
    ]);
  });
});

describe("고르기 · 중심 · 단계 보기 · 검색", () => {
  it("노드를 고르면 그 노드와 바로 이어진 노드 · 간선을 낸다", () => {
    const graph = buildDefinitionGraph(sample());
    const focus = neighborhood(graph, { type: "node", key: "procedure:1" });
    expect([...focus.nodes].sort()).toEqual([
      "missing:lost",
      "procedure:0",
      "procedure:1",
      "procedure:2",
      "procedure:3",
    ]);
    expect([...focus.edges].sort()).toEqual([
      "inherited:2:0",
      "inherited:3:0",
      "next:0:0",
      "next:1:0",
      "next:1:1",
      "onBusiness:2",
    ]);
  });

  it("간선을 고르면 그 간선과 양 끝 노드를 낸다", () => {
    const graph = buildDefinitionGraph(sample());
    const focus = neighborhood(graph, { type: "edge", key: "parent:1" });
    expect([...focus.nodes].sort()).toEqual(["class:0", "class:1"]);
    expect([...focus.edges]).toEqual(["parent:1"]);
  });

  it("중심 · 단계 보기는 방향과 상관없이 단계 수 이하로 닿는 노드와 그 사이 간선만 낸다", () => {
    const graph = buildDefinitionGraph(sample());
    const one = centerView(graph, "class:1", 1);
    expect([...one.nodes].sort()).toEqual(["class:0", "class:1"]);
    const two = centerView(graph, "class:1", 2);
    expect([...two.nodes].sort()).toEqual(["class:0", "class:1", "procedure:2"]);
    expect([...two.edges].sort()).toEqual(["parent:1", "relation:0"]);
    const three = centerView(graph, "instance:0", 1);
    expect([...three.nodes].sort()).toEqual(["instance:0", "missing:nowhere"]);
  });

  it("검색은 ID 나 label 일부로 노드를 찾는다", () => {
    const graph = buildDefinitionGraph(sample());
    expect(searchGraphNodes(graph, "환불").map((node) => node.key)).toEqual(["class:1", "procedure:2"]);
    expect(searchGraphNodes(graph, "VIP").map((node) => node.key)).toEqual(["instance:0"]);
    expect(searchGraphNodes(graph, "  ")).toEqual([]);
  });
});

describe("편집 뒤 노드 키 다시 맞추기", () => {
  it("목록 길이가 같으면 위치를 그대로 둔다(ID 바꾸기)", () => {
    const remap = remapIndexes(["a", "b", "c"], ["a", "x", "c"]);
    expect([0, 1, 2].map(remap)).toEqual([0, 1, 2]);
  });

  it("항목이 빠지면 뒤 항목의 위치를 당기고 빠진 항목은 null 이다", () => {
    const remap = remapIndexes(["a", "b", "c"], ["a", "c"]);
    expect([0, 1, 2].map(remap)).toEqual([0, null, 1]);
  });

  it("항목이 늘면 같은 ID 끼리 맞춘다", () => {
    const remap = remapIndexes(["a", "c"], ["a", "b", "c"]);
    expect([0, 1].map(remap)).toEqual([0, 2]);
  });

  it("노드 키를 컬렉션별로 다시 맞춘다", () => {
    const prev = graphItemIds(sample());
    const definition = sample();
    (definition.procedures as unknown[]).splice(1, 1);
    const next = graphItemIds(definition);
    expect(remapNodeKey("procedure:2", prev, next)).toBe("procedure:1");
    expect(remapNodeKey("procedure:1", prev, next)).toBeNull();
    expect(remapNodeKey("class:1", prev, next)).toBe("class:1");
    expect(remapNodeKey("missing:lost", prev, next)).toBe("missing:lost");
  });
});

// 항목을 지우거나 더해 노드 키가 밀렸을 때 화면 상태(끌어 옮긴 위치 · 고른 항목 · 보기)를 옮기는 규칙.
const viewBefore: GraphItemIds = { classes: ["order", "member"], instances: ["vip"], procedures: ["a", "b", "c"] };
const withoutB: GraphItemIds = { ...viewBefore, procedures: ["a", "c"] };
const withD: GraphItemIds = { ...viewBefore, procedures: ["a", "b", "c", "d"] };

function viewState(overrides: Partial<GraphViewState> = {}): GraphViewState {
  return { dragged: new Map(), selection: null, view: { mode: "all" }, pendingAdd: null, ...overrides };
}

describe("remapGraphState", () => {
  it("끌어 옮긴 위치를 새 키로 옮기고 지운 노드의 위치는 버린다", () => {
    const dragged = new Map([
      ["procedure:0", { x: 1, y: 1 }],
      ["procedure:1", { x: 2, y: 2 }],
      ["procedure:2", { x: 3, y: 3 }],
      ["class:1", { x: 4, y: 4 }],
      ["missing:lost", { x: 5, y: 5 }],
    ]);
    const next = remapGraphState(viewState({ dragged }), viewBefore, withoutB);
    expect([...next.dragged]).toEqual([
      ["procedure:0", { x: 1, y: 1 }],
      ["procedure:1", { x: 3, y: 3 }],
      ["class:1", { x: 4, y: 4 }],
      ["missing:lost", { x: 5, y: 5 }],
    ]);
  });

  it("고른 노드를 새 키로 옮긴다", () => {
    const next = remapGraphState(viewState({ selection: { type: "node", key: "procedure:2" } }), viewBefore, withoutB);
    expect(next.selection).toEqual({ type: "node", key: "procedure:1" });
  });

  it("고른 노드를 지웠으면 고르지 않는다", () => {
    const next = remapGraphState(viewState({ selection: { type: "node", key: "procedure:1" } }), viewBefore, withoutB);
    expect(next.selection).toBeNull();
  });

  it("고른 간선은 풀어 둔다", () => {
    const next = remapGraphState(
      viewState({ selection: { type: "edge", key: "next:procedure:0->procedure:1" } }),
      viewBefore,
      withD,
    );
    expect(next.selection).toBeNull();
  });

  it("「노드 더하기」로 그 종류의 노드가 생겼으면 그 노드를 고르고 기다림을 지운다", () => {
    const next = remapGraphState(
      viewState({ selection: { type: "node", key: "procedure:0" }, pendingAdd: "procedure" }),
      viewBefore,
      withD,
    );
    expect(next.selection).toEqual({ type: "node", key: "procedure:3" });
    expect(next.pendingAdd).toBeNull();
  });

  it("기다리던 종류가 늘지 않았으면 고른 노드를 새 키로 옮기고 기다림을 지운다", () => {
    const selection = { type: "node", key: "procedure:2" } as const;
    const other = remapGraphState(viewState({ selection, pendingAdd: "class" }), viewBefore, withD);
    expect(other.selection).toEqual(selection);
    expect(other.pendingAdd).toBeNull();
    const removed = remapGraphState(viewState({ selection, pendingAdd: "procedure" }), viewBefore, withoutB);
    expect(removed.selection).toEqual({ type: "node", key: "procedure:1" });
    expect(removed.pendingAdd).toBeNull();
  });

  it("중심 보기의 중심을 새 키로 옮기고 깊이는 그대로 둔다", () => {
    const next = remapGraphState(
      viewState({ view: { mode: "center", center: "procedure:2", depth: 2 } }),
      viewBefore,
      withoutB,
    );
    expect(next.view).toEqual({ mode: "center", center: "procedure:1", depth: 2 });
  });

  it("중심 노드를 지웠으면 전체 보기로 돌린다", () => {
    const next = remapGraphState(
      viewState({ view: { mode: "center", center: "procedure:1", depth: 3 } }),
      viewBefore,
      withoutB,
    );
    expect(next.view).toEqual({ mode: "all" });
  });

  it("전체 보기는 같은 객체로 둔다", () => {
    const current = viewState();
    expect(remapGraphState(current, viewBefore, withoutB).view).toBe(current.view);
  });

  it("받은 상태는 바꾸지 않는다", () => {
    const dragged = new Map([["procedure:2", { x: 3, y: 3 }]]);
    const current = viewState({ dragged, selection: { type: "node", key: "procedure:2" } });
    remapGraphState(current, viewBefore, withoutB);
    expect([...dragged]).toEqual([["procedure:2", { x: 3, y: 3 }]]);
    expect(current.selection).toEqual({ type: "node", key: "procedure:2" });
  });
});
