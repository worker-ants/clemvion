import { describe, expect, it } from "vitest";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { buildDefinitionGraph } from "../definition-graph-model";
import { layoutGraph, procedureColumns } from "../definition-graph-layout";

/** 절차 그래프 자동 배치(CLE-SOP-BOOK-UI-GRAPH 「배치」). */

function definition(procedures: Record<string, unknown>[], ontology: Record<string, unknown> = {}): ProcedureBookDefinition {
  return { formatVersion: 1, ontology, procedures, tools: [], guides: [] };
}

describe("procedureColumns", () => {
  it("진입 절차를 첫 칸에 두고 다음 절차를 따라 한 칸씩 오른쪽에 둔다", () => {
    const graph = buildDefinitionGraph(
      definition([
        { id: "a", entry: true, next: ["b"] },
        { id: "b", next: ["c"] },
        { id: "c" },
      ]),
    );
    expect(procedureColumns(graph)).toEqual(
      new Map([
        ["procedure:0", 0],
        ["procedure:1", 1],
        ["procedure:2", 2],
      ]),
    );
  });

  it("여러 길로 닿으면 가장 짧은 길로 칸을 정한다", () => {
    const graph = buildDefinitionGraph(
      definition([
        { id: "a", entry: true, next: ["b", "c"] },
        { id: "b", next: ["c"] },
        { id: "c" },
      ]),
    );
    expect(procedureColumns(graph).get("procedure:2")).toBe(1);
  });

  it("물려받은 다음 절차도 따라간다", () => {
    const graph = buildDefinitionGraph(
      definition([
        { id: "base", next: ["c"] },
        { id: "a", entry: true, extends: "base" },
        { id: "c" },
      ]),
    );
    const columns = procedureColumns(graph);
    expect(columns.get("procedure:1")).toBe(0);
    expect(columns.get("procedure:2")).toBe(1);
  });

  it("진입에서 닿지 않는 절차는 마지막 칸 오른쪽 칸에 모은다", () => {
    const graph = buildDefinitionGraph(
      definition([
        { id: "base", next: ["a"] },
        { id: "a", entry: true, next: ["b"] },
        { id: "b" },
        { id: "orphan" },
      ]),
    );
    const columns = procedureColumns(graph);
    expect(columns.get("procedure:1")).toBe(0);
    expect(columns.get("procedure:2")).toBe(1);
    expect(columns.get("procedure:0")).toBe(2);
    expect(columns.get("procedure:3")).toBe(2);
  });

  it("순환이 있어도 칸이 정해진다", () => {
    const graph = buildDefinitionGraph(
      definition([
        { id: "a", entry: true, next: ["b"] },
        { id: "b", next: ["a"] },
      ]),
    );
    expect(procedureColumns(graph)).toEqual(
      new Map([
        ["procedure:0", 0],
        ["procedure:1", 1],
      ]),
    );
  });

  it("진입 절차가 없으면 모두 첫 칸이다", () => {
    const graph = buildDefinitionGraph(definition([{ id: "a", next: ["b"] }, { id: "b" }]));
    expect([...procedureColumns(graph).values()]).toEqual([0, 0]);
  });
});

describe("layoutGraph", () => {
  const sample = definition(
    [
      { id: "start", entry: true, next: ["lost"] },
      { id: "end" },
    ],
    {
      classes: [{ id: "child", parent: "root" }, { id: "other" }, { id: "root" }],
      instances: [
        { id: "i1", classId: "root" },
        { id: "i2", classId: "child" },
        { id: "i3", classId: "root" },
      ],
    },
  );

  it("구역을 왼쪽부터 클래스 · 인스턴스 · 절차 · 없는 항목 순서로 둔다", () => {
    const positions = layoutGraph(buildDefinitionGraph(sample));
    const x = (key: string) => positions.get(key)?.x ?? Number.NaN;
    expect(x("class:0")).toBeLessThan(x("instance:0"));
    expect(x("instance:0")).toBeLessThan(x("procedure:0"));
    expect(x("procedure:1")).toBeLessThan(x("missing:lost"));
  });

  it("상위 클래스를 하위 클래스보다 위에 둔다", () => {
    const positions = layoutGraph(buildDefinitionGraph(sample));
    const y = (key: string) => positions.get(key)?.y ?? Number.NaN;
    expect(y("class:2")).toBeLessThan(y("class:0"));
  });

  it("인스턴스는 속한 클래스 순서로 묶는다", () => {
    const positions = layoutGraph(buildDefinitionGraph(sample));
    const order = ["instance:0", "instance:1", "instance:2"].sort(
      (a, b) => (positions.get(a)?.y ?? 0) - (positions.get(b)?.y ?? 0),
    );
    // 클래스 순서는 other → root → child 이므로 root 의 i1 · i3 다음에 child 의 i2 다.
    expect(order).toEqual(["instance:0", "instance:2", "instance:1"]);
  });

  it("모든 노드에 위치를 정하고 같은 자리에 두 노드를 두지 않는다", () => {
    const graph = buildDefinitionGraph(sample);
    const positions = layoutGraph(graph);
    expect([...positions.keys()].sort()).toEqual(graph.nodes.map((node) => node.key).sort());
    const spots = new Set([...positions.values()].map((point) => `${point.x},${point.y}`));
    expect(spots.size).toBe(graph.nodes.length);
  });

  it("빈 정의도 배치한다", () => {
    expect(layoutGraph(buildDefinitionGraph(definition([]))).size).toBe(0);
  });

  it("클래스 부모가 서로를 가리키는 순환이어도 끝나고 모든 노드에 위치를 정한다", () => {
    const graph = buildDefinitionGraph(
      definition([], { classes: [{ id: "a", parent: "b" }, { id: "b", parent: "a" }] }),
    );
    const positions = layoutGraph(graph);
    expect([...positions.keys()].sort()).toEqual(graph.nodes.map((node) => node.key).sort());
  });

  it("없는 항목이 여럿이어도 같은 자리에 겹치지 않는다", () => {
    const graph = buildDefinitionGraph(definition([{ id: "a", entry: true, next: ["x", "y", "z"] }]));
    const positions = layoutGraph(graph);
    const spots = new Set([...positions.values()].map((point) => `${point.x},${point.y}`));
    expect(spots.size).toBe(graph.nodes.length);
  });
});
