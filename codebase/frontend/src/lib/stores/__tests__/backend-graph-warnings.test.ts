import { describe, it, expect } from "vitest";
import type { Node } from "@xyflow/react";
import {
  BACKEND_ONLY_GRAPH_WARNING_RULE_IDS,
  attachConfigKeys,
  backendGraphWarningsForConfig,
  nodeConfigEntries,
  snapshotNodeConfigKeys,
  stableConfigKey,
  type GraphWarningResult,
} from "../backend-graph-warnings";

/** CLE-WF-WARN 「편집기의 백엔드 전용 경고 표시」 — 판정한 때의 config 를 기억하고 지금 config 와 견준다. */

const warning = (
  nodeId: string,
  ruleId = "sop_agent:connection-permission",
): GraphWarningResult => ({
  ruleId,
  severity: "warning",
  nodeId,
  message: `msg ${ruleId}`,
  params: { service: "cafe24", operations: "order_get" },
});

const node = (id: string, config?: Record<string, unknown>): Node => ({
  id,
  position: { x: 0, y: 0 },
  data:
    config === undefined
      ? { type: "sop_agent" }
      : { type: "sop_agent", config },
});

describe("stableConfigKey", () => {
  it("키 순서가 달라도 같은 값이면 같은 문자열이다(중첩 객체 포함)", () => {
    const a = { b: 1, a: { y: [1, { q: 2, p: 1 }], x: "s" } };
    const b = { a: { x: "s", y: [1, { p: 1, q: 2 }] }, b: 1 };
    expect(stableConfigKey(a)).toBe(stableConfigKey(b));
  });

  it("배열 순서와 값이 다르면 다른 문자열이다", () => {
    expect(stableConfigKey({ a: [1, 2] })).not.toBe(
      stableConfigKey({ a: [2, 1] }),
    );
    expect(stableConfigKey({ a: "x" })).not.toBe(stableConfigKey({ a: "y" }));
  });

  it("값이 undefined 인 키는 빠진다", () => {
    expect(stableConfigKey({ a: 1, b: undefined })).toBe(
      stableConfigKey({ a: 1 }),
    );
  });
});

describe("BACKEND_ONLY_GRAPH_WARNING_RULE_IDS", () => {
  it("도구 예산 경고와 SOP 에이전트 규칙을 담는다", () => {
    expect([...BACKEND_ONLY_GRAPH_WARNING_RULE_IDS].sort()).toEqual([
      "ai_agent:tool-payload-budget",
      "sop_agent:book-not-approved",
      "sop_agent:connection-missing",
      "sop_agent:connection-permission",
      "sop_agent:knowledge-base-missing",
      "sop_agent:member-source-mismatch",
      "sop_agent:workflow-missing",
      "sop_agent:workflow-params",
      "sop_agent:workflow-waits-input",
    ]);
    // 로컬 평가와 겹치는 규칙은 담지 않는다.
    expect(
      BACKEND_ONLY_GRAPH_WARNING_RULE_IDS.has("graph:unescapable-cycle"),
    ).toBe(false);
    expect(
      BACKEND_ONLY_GRAPH_WARNING_RULE_IDS.has("parallel:nested-depth-exceeded"),
    ).toBe(false);
  });
});

describe("attachConfigKeys", () => {
  it("경고마다 판정한 때의 그 노드 config 직렬화 값을 붙인다", () => {
    const keys = snapshotNodeConfigKeys([
      { id: "n1", config: { connections: { cafe24: "int-1" } } },
    ]);
    const [w] = attachConfigKeys([warning("n1")], keys);
    expect(w).toMatchObject({
      ruleId: "sop_agent:connection-permission",
      nodeId: "n1",
      params: { service: "cafe24", operations: "order_get" },
      configKey: stableConfigKey({ connections: { cafe24: "int-1" } }),
    });
  });

  it("스냅샷에 없는 노드의 경고는 버린다", () => {
    const keys = snapshotNodeConfigKeys([{ id: "n1", config: {} }]);
    expect(attachConfigKeys([warning("ghost")], keys)).toEqual([]);
  });

  it("params 가 없는 경고에는 params 를 만들지 않는다", () => {
    const keys = snapshotNodeConfigKeys([{ id: "n1", config: {} }]);
    const [w] = attachConfigKeys(
      [
        {
          ruleId: "sop_agent:member-source-mismatch",
          severity: "warning",
          nodeId: "n1",
          message: "m",
        },
      ],
      keys,
    );
    expect(w).not.toHaveProperty("params");
  });

  it("편집기 노드에서 뽑은 스냅샷은 config 가 없는 노드를 빈 config 로 본다", () => {
    const keys = snapshotNodeConfigKeys(nodeConfigEntries([node("n1")]));
    expect(keys.get("n1")).toBe(stableConfigKey({}));
  });
});

describe("backendGraphWarningsForConfig", () => {
  const judged = { procedureBookId: "b1", connections: { cafe24: "int-1" } };
  const all = attachConfigKeys(
    [warning("n1"), warning("n2")],
    snapshotNodeConfigKeys([
      { id: "n1", config: judged },
      { id: "n2", config: {} },
    ]),
  );

  it("config 가 판정한 때와 같으면 그 노드의 경고만 돌려준다", () => {
    const out = backendGraphWarningsForConfig(all, "n1", {
      connections: { cafe24: "int-1" },
      procedureBookId: "b1",
    });
    expect(out.map((w) => w.nodeId)).toEqual(["n1"]);
  });

  it("config 가 달라지면 숨기고 되돌리면 다시 돌려준다", () => {
    expect(
      backendGraphWarningsForConfig(all, "n1", {
        ...judged,
        connections: { cafe24: "int-2" },
      }),
    ).toEqual([]);
    expect(
      backendGraphWarningsForConfig(all, "n1", { ...judged }),
    ).toHaveLength(1);
  });

  it("config 가 없으면 빈 config 로 견준다", () => {
    expect(backendGraphWarningsForConfig(all, "n2", undefined)).toHaveLength(1);
  });

  it("경고가 없는 노드는 빈 목록이다", () => {
    expect(backendGraphWarningsForConfig(all, "n3", {})).toEqual([]);
  });
});
