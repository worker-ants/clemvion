import { describe, expect, it } from "vitest";
import {
  PRINCIPAL_USER_ID,
  actionToolOptions,
  classOptions,
  classPropertyOptions,
  edgeNodeOptions,
  guideOptions,
  guideToolOptions,
  needNameOptions,
  otherProcedureOptions,
  ownerCheckToolOptions,
  paramValueOptions,
  readDataToolOptions,
  relationOptions,
  toolInputOptions,
  toolTypeOf,
} from "../id-candidates";

const def = {
  formatVersion: 1,
  ontology: {
    classes: [
      { id: "order", label: "주문", properties: ["orderNo", "memberId"] },
      { id: "member" },
    ],
    instances: [{ id: "vip", classId: "order", label: "VIP" }],
    relations: [{ name: "hasItem" }],
    edges: [],
  },
  procedures: [
    { id: "base", label: "기본", needs: { memberId: { type: { kind: "string" } } } },
    { id: "refund", label: "환불", extends: "base", needs: { orderNo: { type: { kind: "string" } } } },
    { id: "order", label: "주문 문의" },
  ],
  tools: [
    { id: "orders.get", type: "read", input: { order_id: { kind: "string" } } },
    { id: "refund.create", type: "create", returns: "data" },
    { id: "kb.search", type: "read", returns: "guides" },
  ],
  guides: [{ id: "policy", title: "환불 정책", body: "" }],
};

const values = (options: { value: string }[]) => options.map((option) => option.value);

describe("ID 드롭다운 후보(CLE-SOP-BOOK-UI 「ID 필드 드롭다운」)", () => {
  it("클래스 후보는 표시 이름을 함께 보여요", () => {
    expect(classOptions(def)).toEqual([
      { value: "order", label: "order · 주문" },
      { value: "member", label: "member" },
    ]);
  });

  it("식별자 · 소유자 후보는 그 클래스의 속성이에요", () => {
    expect(values(classPropertyOptions(def, "order"))).toEqual(["orderNo", "memberId"]);
    expect(classPropertyOptions(def, "member")).toEqual([]);
    expect(classPropertyOptions(def, undefined)).toEqual([]);
  });

  it("확인 도구 · 조회 단계 · 결과 확인 후보는 returns: data 인 read 계약이에요", () => {
    expect(values(readDataToolOptions(def))).toEqual(["orders.get"]);
  });

  it("바인딩 owner.check 후보는 returns: data 인 read 계약 가운데 자기 자신을 뺀 것이에요", () => {
    expect(values(ownerCheckToolOptions(def, "refund.create"))).toEqual(["orders.get"]);
    expect(ownerCheckToolOptions(def, "orders.get")).toEqual([]);
  });

  it("action 후보는 returns: data 인 계약이고 안내 문서 검색 후보는 returns: guides 계약이에요", () => {
    expect(values(actionToolOptions(def))).toEqual(["orders.get", "refund.create"]);
    expect(values(guideToolOptions(def))).toEqual(["kb.search"]);
  });

  it("고른 계약의 type 을 action.type 으로 읽어요", () => {
    expect(toolTypeOf(def, "refund.create")).toBe("create");
    expect(toolTypeOf(def, "missing")).toBeUndefined();
  });

  it("안내 문서 · 관계 후보", () => {
    expect(guideOptions(def)).toEqual([{ value: "policy", label: "policy · 환불 정책" }]);
    expect(values(relationOptions(def))).toEqual(["hasItem"]);
  });

  it("간선 from · to 후보는 클래스 · 인스턴스 · 절차이고 같은 ID 는 한 번만 보여요", () => {
    expect(values(edgeNodeOptions(def))).toEqual(["order", "member", "vip", "base", "refund"]);
  });

  it("extends · next · onBusiness 후보는 자신을 뺀 절차예요", () => {
    expect(values(otherProcedureOptions(def, "refund"))).toEqual(["base", "order"]);
  });

  it("params 키 후보는 그 계약의 입력 필드예요", () => {
    expect(values(toolInputOptions(def, "orders.get"))).toEqual(["order_id"]);
    expect(toolInputOptions(def, undefined)).toEqual([]);
  });

  it("params 값 후보는 상속한 것까지 포함한 필요한 값 이름과 $principal.userId 예요", () => {
    expect(values(needNameOptions(def, "refund"))).toEqual(["orderNo", "memberId"]);
    expect(values(paramValueOptions(def, "refund"))).toEqual(["orderNo", "memberId", PRINCIPAL_USER_ID]);
    expect(PRINCIPAL_USER_ID).toBe("$principal.userId");
  });
});
