import { describe, expect, it } from "vitest";
import {
  addItem,
  collectionItems,
  countReferences,
  isValidIdOrName,
  isValidProcedureId,
  newItem,
  removeItem,
  renameReferences,
  setIn,
  uniqueId,
  updateItem,
} from "../definition-edit";

function sample(): Record<string, unknown> {
  return {
    formatVersion: 1,
    ontology: {
      classes: [
        { id: "order", label: "주문", properties: ["orderNo", "memberId"], verifyTool: "orders.get" },
        { id: "refundOrder", parent: "order" },
      ],
      instances: [{ id: "vip", classId: "order", label: "VIP 주문", guides: ["policy"] }],
      relations: [{ name: "hasItem" }],
      edges: [
        { from: "order", name: "hasItem", to: "refund" },
        { from: "vip", name: "hasItem", to: "order" },
      ],
    },
    procedures: [
      { id: "base", label: "기본", next: ["refund"], failure: { retries: 0, onBusiness: "refund" } },
      {
        id: "refund",
        label: "환불",
        extends: "base",
        needs: {
          orderNo: {
            type: { kind: "string" },
            acquire: ["extract", { api: "orders.get", params: { order_id: "orderNo" } }],
          },
        },
        action: {
          toolId: "refund.create",
          type: "create",
          params: { order_id: "orderNo" },
          outcomeCheck: { toolId: "orders.get", succeeded: { "==": [1, 1] } },
        },
        guides: { inject: ["policy"], search: { toolId: "guides.search", topK: 3 } },
      },
    ],
    tools: [
      { id: "orders.get", type: "read", owner: { class: "order", via: "memberId" } },
      {
        id: "refund.create",
        type: "create",
        binding: { service: "cafe24", operation: "x", owner: { check: "orders.get" } },
      },
      { id: "guides.search", type: "read", returns: "guides" },
    ],
    guides: [{ id: "policy", title: "환불 정책", body: "7일" }],
  };
}

/** `a.b.c` 경로의 값을 읽는다. 중간이 객체가 아니면 undefined. */
function dig(value: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>(
    (current, key) =>
      typeof current === "object" && current !== null ? (current as Record<string, unknown>)[key] : undefined,
    value,
  );
}

describe("setIn", () => {
  it("중첩 경로에 값을 넣고 원본은 바꾸지 않아요", () => {
    const item = { id: "a", action: { toolId: "x" } };
    const next = setIn(item, ["action", "type"], "read");
    expect(next).toEqual({ id: "a", action: { toolId: "x", type: "read" } });
    expect(item).toEqual({ id: "a", action: { toolId: "x" } });
  });

  it("빈 문자열이나 undefined 를 넣으면 선택 키를 지워요", () => {
    expect(setIn({ id: "a", extends: "b" }, ["extends"], "")).toEqual({ id: "a" });
    expect(setIn({ id: "a", guides: { search: { toolId: "t", topK: 3 } } }, ["guides", "search", "toolId"], undefined)).toEqual({
      id: "a",
      guides: { search: { topK: 3 } },
    });
  });

  it("필수 문자열 칸은 keepEmpty 로 빈 문자열을 남겨요", () => {
    expect(setIn({ id: "a", label: "x" }, ["label"], "", { keepEmpty: true })).toEqual({ id: "a", label: "" });
    expect(setIn({ id: "a", label: "x" }, ["label"], undefined, { keepEmpty: true })).toEqual({ id: "a" });
  });

  it("없는 중간 객체는 만들어요", () => {
    expect(setIn({ id: "a" }, ["failure", "onBusiness"], "b")).toEqual({ id: "a", failure: { onBusiness: "b" } });
  });
});

describe("컬렉션 편집", () => {
  it("개념 체계 컬렉션은 ontology 아래에서 읽고 고쳐요", () => {
    const def = sample();
    expect(collectionItems(def, "classes")).toHaveLength(2);
    const next = updateItem(def, "classes", 0, (item) => ({ ...item, label: "주문 건" }));
    expect(collectionItems(next, "classes")[0]).toMatchObject({ id: "order", label: "주문 건" });
    expect(collectionItems(def, "classes")[0]).toMatchObject({ label: "주문" });
  });

  it("ontology 가 없으면 만들어 넣어요", () => {
    const next = addItem({ formatVersion: 1 }, "relations", { name: "r" });
    expect(next).toEqual({ formatVersion: 1, ontology: { relations: [{ name: "r" }] } });
  });

  it("항목을 지우면 그 자리만 빠져요", () => {
    const next = removeItem(sample(), "procedures", 0);
    expect(collectionItems(next, "procedures").map((item) => item.id)).toEqual(["refund"]);
  });
});

describe("uniqueId · newItem", () => {
  it("겹치지 않는 ID 를 만들어요", () => {
    expect(uniqueId([], "new-procedure")).toBe("new-procedure");
    expect(uniqueId(["new-procedure", "new-procedure-2"], "new-procedure")).toBe("new-procedure-3");
  });

  it("새 항목은 스키마의 필수 키를 채워요", () => {
    const def = sample();
    expect(newItem(def, "procedures")).toEqual({ id: "new-procedure", label: "" });
    expect(newItem(def, "instances")).toEqual({ id: "new-instance", classId: "order", label: "" });
    expect(newItem(def, "edges")).toEqual({ from: "order", name: "hasItem", to: "order" });
    expect(newItem(def, "tools")).toEqual({ id: "new-tool", type: "read" });
    expect(newItem(def, "guides")).toEqual({ id: "new-guide", title: "", body: "" });
    expect(newItem(def, "relations")).toEqual({ name: "new-relation" });
    expect(newItem(def, "classes")).toEqual({ id: "new-class" });
  });

  it("클래스나 관계가 없으면 인스턴스 · 간선을 만들 수 없어요", () => {
    const empty = { formatVersion: 1, ontology: { classes: [], relations: [] } };
    expect(newItem(empty, "instances")).toBeNull();
    expect(newItem(empty, "edges")).toBeNull();
  });
});

describe("참조 세기 · 함께 바꾸기", () => {
  it("클래스 ID 를 가리키는 필드를 모두 세요", () => {
    // parent 1 · instance.classId 1 · tool.owner.class 1 · edge from 1 · edge to 1
    expect(countReferences(sample(), "class", "order")).toBe(5);
  });

  it("클래스 ID 를 바꾸면 parent · classId · owner.class · 간선을 함께 바꿔요", () => {
    const next = renameReferences(sample(), "class", "order", "purchase");
    expect(collectionItems(next, "classes")[1].parent).toBe("purchase");
    expect(collectionItems(next, "instances")[0].classId).toBe("purchase");
    expect(collectionItems(next, "tools")[0].owner).toEqual({ class: "purchase", via: "memberId" });
    expect(collectionItems(next, "edges")).toEqual([
      { from: "purchase", name: "hasItem", to: "refund" },
      { from: "vip", name: "hasItem", to: "purchase" },
    ]);
    // 항목 자신의 ID 는 호출부가 바꾼다.
    expect(collectionItems(next, "classes")[0].id).toBe("order");
  });

  it("절차 ID 를 바꾸면 extends · next · failure.onBusiness · 간선을 함께 바꿔요", () => {
    expect(countReferences(sample(), "procedure", "refund")).toBe(3);
    const next = renameReferences(sample(), "procedure", "refund", "refund-v2");
    const [base] = collectionItems(next, "procedures");
    expect(base.next).toEqual(["refund-v2"]);
    expect(base.failure).toEqual({ retries: 0, onBusiness: "refund-v2" });
    expect(collectionItems(next, "edges")[0].to).toBe("refund-v2");
    expect(countReferences(sample(), "procedure", "base")).toBe(1);
  });

  it("도구 ID 를 바꾸면 verifyTool · 조회 단계 · action · outcomeCheck · 바인딩 owner.check 를 함께 바꿔요", () => {
    expect(countReferences(sample(), "tool", "orders.get")).toBe(4);
    const next = renameReferences(sample(), "tool", "orders.get", "orders.find");
    expect(collectionItems(next, "classes")[0].verifyTool).toBe("orders.find");
    const refund = collectionItems(next, "procedures")[1];
    expect(dig(refund, "needs.orderNo.acquire")).toEqual([
      "extract",
      { api: "orders.find", params: { order_id: "orderNo" } },
    ]);
    expect(dig(refund, "action.outcomeCheck.toolId")).toBe("orders.find");
    expect(dig(collectionItems(next, "tools")[1], "binding.owner.check")).toBe("orders.find");

    const renamedSearch = renameReferences(sample(), "tool", "guides.search", "kb.search");
    expect(dig(collectionItems(renamedSearch, "procedures")[1], "guides.search.toolId")).toBe("kb.search");
    const renamedAction = renameReferences(sample(), "tool", "refund.create", "refund.make");
    expect(dig(collectionItems(renamedAction, "procedures")[1], "action.toolId")).toBe("refund.make");
  });

  it("안내 문서 · 관계 · 인스턴스 ID 를 함께 바꿔요", () => {
    expect(countReferences(sample(), "guide", "policy")).toBe(2);
    const guide = renameReferences(sample(), "guide", "policy", "refund-policy");
    expect(collectionItems(guide, "instances")[0].guides).toEqual(["refund-policy"]);
    expect(dig(collectionItems(guide, "procedures")[1], "guides.inject")).toEqual(["refund-policy"]);

    expect(countReferences(sample(), "relation", "hasItem")).toBe(2);
    const relation = renameReferences(sample(), "relation", "hasItem", "contains");
    expect(collectionItems(relation, "edges").map((edge) => edge.name)).toEqual(["contains", "contains"]);

    expect(countReferences(sample(), "instance", "vip")).toBe(1);
    const instance = renameReferences(sample(), "instance", "vip", "gold");
    expect(collectionItems(instance, "edges")[1].from).toBe("gold");
  });

  it("가리키는 곳이 없으면 0 이고 정의를 바꾸지 않아요", () => {
    const def = sample();
    expect(countReferences(def, "guide", "none")).toBe(0);
    expect(renameReferences(def, "guide", "none", "x")).toEqual(def);
  });
});

describe("ID 형식", () => {
  it("ID 는 앞뒤 공백 없는 1~100자예요", () => {
    expect(isValidIdOrName("주문")).toBe(true);
    expect(isValidIdOrName(" a")).toBe(false);
    expect(isValidIdOrName("")).toBe(false);
    expect(isValidIdOrName("가".repeat(100))).toBe(true);
    expect(isValidIdOrName("가".repeat(101))).toBe(false);
  });

  it("절차 ID 는 32자 이하의 ASCII 인쇄 가능 문자예요", () => {
    expect(isValidProcedureId("a".repeat(32))).toBe(true);
    expect(isValidProcedureId("refund request")).toBe(true);
    expect(isValidProcedureId("a".repeat(33))).toBe(false);
    expect(isValidProcedureId("환불")).toBe(false);
  });
});
