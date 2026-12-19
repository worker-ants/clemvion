import { describe, expect, it } from "vitest";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { buildDefinitionGraph, type GraphEdge, type GraphNode } from "../definition-graph-model";
import {
  addGraphNode,
  applyConnect,
  connectMenu,
  deleteGraphEdge,
  deleteGraphNode,
  nodeReferenceCount,
} from "../definition-graph-edit";

/** 그래프에서 고치기(CLE-SOP-BOOK-UI-GRAPH 「간선 잇기」 · 「간선 지우기」 · 「노드 더하기와 지우기」). */

function sample(): ProcedureBookDefinition {
  return {
    formatVersion: 1,
    ontology: {
      classes: [{ id: "order" }, { id: "refundOrder", parent: "order" }],
      instances: [{ id: "vip", classId: "order", label: "" }],
      relations: [{ name: "hasItem" }, { name: "linked" }],
      edges: [{ from: "order", name: "hasItem", to: "refund" }],
    },
    procedures: [
      { id: "base", label: "", next: ["start"] },
      { id: "start", label: "", entry: true, next: ["refund"] },
      { id: "refund", label: "", extends: "base", failure: { onBusiness: "start", retries: 1 } },
    ],
    tools: [],
    guides: [],
  };
}

const procedures = (definition: ProcedureBookDefinition) => definition.procedures as Record<string, unknown>[];
const ontology = (definition: ProcedureBookDefinition) =>
  definition.ontology as Record<string, Record<string, unknown>[]>;

function nodeOf(definition: ProcedureBookDefinition, key: string): GraphNode {
  const node = buildDefinitionGraph(definition).byKey.get(key);
  if (!node) throw new Error(key);
  return node;
}

function edgeOf(definition: ProcedureBookDefinition, key: string): GraphEdge {
  const edge = buildDefinitionGraph(definition).edgeByKey.get(key);
  if (!edge) throw new Error(key);
  return edge;
}

describe("connectMenu", () => {
  it("절차 → 절차는 다음 절차 · 상속 · 업무 거절 이동 · 관계 간선을 낸다", () => {
    const definition = sample();
    const menu = connectMenu(definition, buildDefinitionGraph(definition), "procedure:1", "procedure:0");
    expect(menu?.options.map((option) => option.kind)).toEqual(["next", "extends", "onBusiness"]);
    expect(menu?.relations).toEqual([
      { name: "hasItem", exists: false },
      { name: "linked", exists: false },
    ]);
  });

  it("클래스 → 클래스는 상위 클래스와 관계 간선이고 그 밖의 쌍은 관계 간선만이다", () => {
    const definition = sample();
    const graph = buildDefinitionGraph(definition);
    expect(connectMenu(definition, graph, "class:0", "class:1")?.options.map((option) => option.kind)).toEqual([
      "parent",
    ]);
    const mixed = connectMenu(definition, graph, "class:0", "procedure:2");
    expect(mixed?.options).toEqual([]);
    expect(mixed?.relations.find((relation) => relation.name === "hasItem")?.exists).toBe(true);
  });

  it("같은 노드 · 없는 항목 노드로는 메뉴를 열지 않는다", () => {
    const definition = sample();
    procedures(definition)[1].next = ["lost"];
    const graph = buildDefinitionGraph(definition);
    expect(connectMenu(definition, graph, "procedure:1", "procedure:1")).toBeNull();
    expect(connectMenu(definition, graph, "procedure:1", "missing:lost")).toBeNull();
    expect(connectMenu(definition, graph, "missing:lost", "procedure:1")).toBeNull();
  });

  it("이미 있는 값과 같은 간선은 exists 로, 값이 하나인 필드는 지금 값을 낸다", () => {
    const definition = sample();
    const graph = buildDefinitionGraph(definition);
    const menu = connectMenu(definition, graph, "procedure:2", "procedure:1");
    expect(menu?.options).toEqual([
      { kind: "next", exists: false, replacesInherited: true },
      { kind: "extends", exists: false, current: "base" },
      { kind: "onBusiness", exists: true, current: "start" },
    ]);
    const own = connectMenu(definition, graph, "procedure:1", "procedure:2");
    expect(own?.options[0]).toEqual({ kind: "next", exists: true, replacesInherited: false });
    expect(connectMenu(definition, graph, "class:1", "class:0")?.options[0]).toEqual({
      kind: "parent",
      exists: true,
      current: "order",
    });
  });

  it("관계가 없으면 관계 목록이 비어 있다", () => {
    const definition = sample();
    ontology(definition).relations = [];
    const menu = connectMenu(definition, buildDefinitionGraph(definition), "class:0", "instance:0");
    expect(menu?.relations).toEqual([]);
  });
});

describe("applyConnect", () => {
  it("다음 절차는 시작 절차의 자기 next 에 더하고 물려받은 항목은 옮겨 적지 않는다", () => {
    const definition = sample();
    const next = applyConnect(definition, nodeOf(definition, "procedure:2"), nodeOf(definition, "procedure:1"), {
      kind: "next",
    });
    expect(procedures(next)[2].next).toEqual(["start"]);
    const more = applyConnect(next, nodeOf(next, "procedure:1"), nodeOf(next, "procedure:0"), { kind: "next" });
    expect(procedures(more)[1].next).toEqual(["refund", "base"]);
  });

  it("상속 · 업무 거절 이동 · 상위 클래스는 값을 바꾸고 다른 칸은 그대로 둔다", () => {
    const definition = sample();
    const a = applyConnect(definition, nodeOf(definition, "procedure:2"), nodeOf(definition, "procedure:1"), {
      kind: "extends",
    });
    expect(procedures(a)[2].extends).toBe("start");
    const b = applyConnect(definition, nodeOf(definition, "procedure:2"), nodeOf(definition, "procedure:0"), {
      kind: "onBusiness",
    });
    expect(procedures(b)[2].failure).toEqual({ onBusiness: "base", retries: 1 });
    const c = applyConnect(definition, nodeOf(definition, "class:0"), nodeOf(definition, "class:1"), {
      kind: "parent",
    });
    expect(ontology(c).classes[0].parent).toBe("refundOrder");
    expect(definition).toEqual(sample());
  });

  it("관계 간선은 ontology.edges 에 항목을 더한다", () => {
    const definition = sample();
    const next = applyConnect(definition, nodeOf(definition, "instance:0"), nodeOf(definition, "procedure:1"), {
      kind: "relation",
      relation: "linked",
    });
    expect(ontology(next).edges.at(-1)).toEqual({ from: "vip", name: "linked", to: "start" });
  });
});

describe("deleteGraphEdge", () => {
  it("다음 절차는 next 에서 그 항목만 빼고 비면 키를 지운다", () => {
    const definition = sample();
    procedures(definition)[1].next = ["refund", "base"];
    const next = deleteGraphEdge(definition, edgeOf(definition, "next:1:0"));
    expect(procedures(next!)[1].next).toEqual(["base"]);
    const empty = deleteGraphEdge(sample(), edgeOf(sample(), "next:1:0"));
    expect(procedures(empty!)[1]).not.toHaveProperty("next");
  });

  it("상속 · 업무 거절 이동 · 상위 클래스는 그 필드를 비우고 관계 간선은 항목을 지운다", () => {
    const definition = sample();
    expect(procedures(deleteGraphEdge(definition, edgeOf(definition, "extends:2"))!)[2]).not.toHaveProperty("extends");
    expect(procedures(deleteGraphEdge(definition, edgeOf(definition, "onBusiness:2"))!)[2].failure).toEqual({ retries: 1 });
    expect(ontology(deleteGraphEdge(definition, edgeOf(definition, "parent:1"))!).classes[1]).not.toHaveProperty("parent");
    expect(ontology(deleteGraphEdge(definition, edgeOf(definition, "relation:0"))!).edges).toEqual([]);
  });

  it("물려받은 다음 절차 간선은 지우지 못한다", () => {
    const definition = sample();
    expect(deleteGraphEdge(definition, edgeOf(definition, "inherited:2:0"))).toBeNull();
  });
});

describe("노드 더하기와 지우기", () => {
  it("폼의 「추가」와 같은 기본값으로 컬렉션 맨 뒤에 더한다", () => {
    const definition = sample();
    expect(procedures(addGraphNode(definition, "procedure")).slice(3)).toEqual([{ id: "new-procedure", label: "" }]);
    expect(addGraphNode(definition, "instance")).toMatchObject({
      ontology: { instances: [{ id: "vip" }, { id: "new-instance", classId: "order", label: "" }] },
    });
    expect(ontology(addGraphNode(definition, "class")).classes).toHaveLength(3);
  });

  it("클래스가 없으면 인스턴스를 더하지 못해 정의를 그대로 돌려준다", () => {
    const definition = sample();
    ontology(definition).classes = [];
    expect(addGraphNode(definition, "instance")).toBe(definition);
  });

  it("지우면 그 항목만 지우고 가리키던 값은 남긴다", () => {
    const definition = sample();
    const next = deleteGraphNode(definition, nodeOf(definition, "procedure:1"));
    expect(procedures(next).map((item) => item.id)).toEqual(["base", "refund"]);
    expect(procedures(next)[0].next).toEqual(["start"]);
    expect(buildDefinitionGraph(next).byKey.has("missing:start")).toBe(true);
  });

  it("확인 대화상자에 그 ID 를 가리키는 필드 수를 낸다", () => {
    const definition = sample();
    expect(nodeReferenceCount(definition, nodeOf(definition, "procedure:1"))).toBe(2);
    expect(nodeReferenceCount(definition, nodeOf(definition, "class:0"))).toBe(3);
  });

  it("없는 항목 노드는 지우지 못한다", () => {
    const definition = sample();
    procedures(definition)[1].next = ["lost"];
    const missing = nodeOf(definition, "missing:lost");
    expect(deleteGraphNode(definition, missing)).toBe(definition);
    expect(nodeReferenceCount(definition, missing)).toBe(0);
  });
});
