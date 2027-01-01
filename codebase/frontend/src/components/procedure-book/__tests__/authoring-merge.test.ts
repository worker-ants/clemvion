import { describe, expect, it } from "vitest";
import type { ProcedureBookCheckIssue, ProcedureBookDefinition } from "@/lib/api/procedure-books";
import type { SopAuthoringItem } from "@/lib/api/sop-authoring";
import { mergeProposal, newIssues, sameNameKeys, toggleSelection } from "../authoring-merge";
import { collectionItems } from "../definition-edit";
import { makeConcept, makeGuide, makeProcedure } from "./authoring-fixtures";

const EMPTY: ProcedureBookDefinition = {
  formatVersion: 1,
  ontology: { classes: [], instances: [], relations: [], edges: [] },
  procedures: [],
  tools: [],
  guides: [],
};
const bookWith = (ontology: Record<string, unknown>, rest: Record<string, unknown> = {}): ProcedureBookDefinition => ({
  ...EMPTY,
  ...rest,
  ontology: { ...(EMPTY.ontology as object), ...ontology },
});
const ITEMS = [makeProcedure(), makeConcept(), makeGuide()];
const all = (items: readonly SopAuthoringItem[]) => new Set(items.map(({ key }) => key));
const add = (definition: ProcedureBookDefinition, items = ITEMS, selected = all(items)) =>
  mergeProposal(definition, items, selected, { conceptClass: "문의 유형", answeredBy: "문의를 처리하는 절차" });
const idsOf = (definition: ProcedureBookDefinition, collection: Parameters<typeof collectionItems>[1]) =>
  collectionItems(definition, collection).map(({ id }) => id);

describe("toggleSelection", () => {
  it("절차를 고르면 가리키는 개념과 안내 문서도 고르고 따로 뺄 수 있다", () => {
    const picked = toggleSelection(ITEMS, new Set(), "procedure-1", true);
    expect([...picked].sort()).toEqual(["concept-1", "guide-1", "procedure-1"]);
    expect([...toggleSelection(ITEMS, picked, "guide-1", false)].sort()).toEqual(["concept-1", "procedure-1"]);
    expect([...toggleSelection(ITEMS, picked, "procedure-1", false)].sort()).toEqual(["concept-1", "guide-1"]);
  });

  it("문제가 있는 항목은 함께 고르지 않고 직접 골라도 고르지 않는다", () => {
    const problems = [{ code: "SOP_AUTHORING_EVIDENCE_NOT_FOUND" as const, params: {} }];
    const items = [makeProcedure(), makeConcept({ problems }), makeGuide()];
    expect([...toggleSelection(items, new Set(), "procedure-1", true)].sort()).toEqual(["guide-1", "procedure-1"]);
    expect(toggleSelection(items, new Set(), "concept-1", true).size).toBe(0);
  });
});

describe("mergeProposal", () => {
  it("빈 초안에는 클래스와 관계를 함께 더하고 개념에서 절차로 잇는다", () => {
    const before = structuredClone(EMPTY);
    const merged = add(EMPTY);
    expect(EMPTY).toEqual(before);
    expect(merged).toEqual({
      ...EMPTY,
      ontology: {
        classes: [{ id: "문의유형", label: "문의 유형", anchorable: true }],
        instances: [{ id: "inq.refund", classId: "문의유형", label: "환불 문의", description: "환불을 묻는 말" }],
        relations: [
          { name: "answered-by", traversable: true, direction: "out", description: "문의를 처리하는 절차" },
        ],
        edges: [{ from: "inq.refund", name: "answered-by", to: "refund" }],
      },
      procedures: [{ ...makeProcedure().definition, guides: { inject: ["kb.refund"] } }],
      guides: [makeGuide().definition],
    });
  });

  it("분류할 수 있는 클래스와 넘어갈 수 있는 관계가 있으면 처음 것을 쓴다", () => {
    const book = bookWith({
      classes: [{ id: "주문" }, { id: "문의", anchorable: true }, { id: "불만", anchorable: true }],
      relations: [{ name: "about" }, { name: "handled-by", traversable: true }, { name: "next", traversable: true }],
    });
    const merged = add(book);
    expect(idsOf(merged, "classes")).toEqual(["주문", "문의", "불만"]);
    expect(collectionItems(merged, "instances")[0].classId).toBe("문의");
    expect(collectionItems(merged, "relations")).toHaveLength(3);
    expect(collectionItems(merged, "edges")).toEqual([{ from: "inq.refund", name: "handled-by", to: "refund" }]);
  });

  it("토대의 이름이 다른 것과 겹치면 번호를 붙인다", () => {
    const merged = add(
      bookWith({ classes: [{ id: "문의유형" }], relations: [{ name: "answered-by" }, { name: "answered-by-2" }] }),
    );
    expect(idsOf(merged, "classes")).toEqual(["문의유형", "문의유형-2"]);
    expect(collectionItems(merged, "instances")[0].classId).toBe("문의유형-2");
    expect(collectionItems(merged, "edges")[0].name).toBe("answered-by-3");
  });

  it("ID 가 겹치면 새 ID 를 주고 함께 더한 참조도 바꾼다. 있던 항목과 참조는 그대로다", () => {
    const book = bookWith(
      {
        // 클래스 · 인스턴스 · 절차는 한 공간이라 클래스가 쓰는 ID 도 절차가 쓰지 못한다
        classes: [{ id: "refund", anchorable: true }],
        instances: [{ id: "inq.refund", classId: "refund", label: "있던 개념" }],
        relations: [{ name: "answered-by", traversable: true }],
        edges: [{ from: "inq.refund", name: "answered-by", to: "refund-2" }],
      },
      {
        procedures: [{ id: "refund-2", label: "있던 절차", guides: { inject: ["kb.refund"] } }],
        guides: [{ id: "kb.refund", title: "있던 문서" }],
      },
    );
    const merged = add(book);
    expect(idsOf(merged, "instances")).toEqual(["inq.refund", "inq.refund-2"]);
    expect(idsOf(merged, "guides")).toEqual(["kb.refund", "kb.refund-2"]);
    const [old, added] = collectionItems(merged, "procedures");
    expect(old).toBe(collectionItems(book, "procedures")[0]);
    expect(added).toMatchObject({ id: "refund-3", guides: { inject: ["kb.refund-2"] } });
    expect(collectionItems(merged, "edges")).toEqual([
      { from: "inq.refund", name: "answered-by", to: "refund-2" },
      { from: "inq.refund-2", name: "answered-by", to: "refund-3" },
    ]);
  });

  it("안내 문서의 ID 는 절차 · 개념과 겹쳐도 된다", () => {
    const merged = add(bookWith({}, { procedures: [{ id: "kb.refund" }] }));
    expect(idsOf(merged, "guides")).toEqual(["kb.refund"]);
  });

  it("같은 제안을 두 번 더해도 ID 가 겹치지 않는다", () => {
    const merged = add(add(EMPTY));
    expect(idsOf(merged, "procedures")).toEqual(["refund", "refund-2"]);
    expect(idsOf(merged, "classes")).toEqual(["문의유형"]);
    expect(collectionItems(merged, "edges").map(({ from, to }) => [from, to])).toEqual([
      ["inq.refund", "refund"],
      ["inq.refund-2", "refund-2"],
    ]);
  });

  it("절차 ID 는 번호를 붙여도 32자를 넘지 않는다", () => {
    const id = "a".repeat(32);
    const taken = [{ id }, ...Array.from({ length: 8 }, (_, i) => ({ id: `${"a".repeat(30)}-${i + 2}` }))];
    const [item] = [makeProcedure({ definition: { ...makeProcedure().definition, id }, conceptKeys: [], guideKeys: [] })];
    const merged = add(bookWith({}, { procedures: taken }), [item]);
    expect(collectionItems(merged, "procedures").at(-1)?.id).toBe(`${"a".repeat(29)}-10`);
  });

  it("고르지 않은 항목으로 가는 연결은 더하지 않는다", () => {
    const merged = add(EMPTY, ITEMS, new Set(["procedure-1"]));
    expect(merged).toEqual({ ...EMPTY, procedures: [makeProcedure().definition] });
  });

  it("저장된 초안의 개념에 이을 때 편집 중에 지운 개념은 건너뛴다", () => {
    const item = makeProcedure({ conceptKeys: [], guideKeys: [], existingConceptIds: ["inq.kept", "inq.deleted"] });
    const merged = add(bookWith({ instances: [{ id: "inq.kept" }] }), [item]);
    expect(collectionItems(merged, "edges").map(({ from }) => from)).toEqual(["inq.kept"]);
    // 개념을 더하지 않으므로 클래스는 만들지 않는다
    expect(collectionItems(merged, "classes")).toEqual([]);
    const none = add(EMPTY, [item]);
    expect(collectionItems(none, "relations")).toEqual([]);
  });

  it("고를 수 없는 항목은 골라져 있어도 더하지 않는다", () => {
    const problems = [{ code: "SOP_AUTHORING_ITEM_INVALID" as const, params: {} }];
    expect(add(EMPTY, [makeGuide({ problems })])).toBe(EMPTY);
  });

  it("도구 계약은 더하거나 고치지 않는다", () => {
    const tools = [{ id: "refund.create", type: "create" }];
    expect(add(bookWith({}, { tools })).tools).toBe(tools);
  });
});

describe("sameNameKeys", () => {
  it("이름이 같은 절차와 안내 문서만 찾는다. 공백과 대소문자는 보지 않는다", () => {
    const book = bookWith(
      { instances: [{ id: "a", label: "환불 문의" }] },
      { procedures: [{ id: "b", label: "환불접수" }], guides: [{ id: "c", title: " 환불  기한" }] },
    );
    expect([...sameNameKeys(book, ITEMS)].sort()).toEqual(["guide-1", "procedure-1"]);
    expect(sameNameKeys(EMPTY, ITEMS).size).toBe(0);
  });

  it("자모를 풀어 쓴 한글도 같은 이름으로 본다", () => {
    const book = bookWith({}, { procedures: [{ id: "b", label: "환불접수".normalize("NFD") }] });
    expect([...sameNameKeys(book, ITEMS)]).toEqual(["procedure-1"]);
  });
});

describe("newIssues", () => {
  const issue = (over: Partial<ProcedureBookCheckIssue>): ProcedureBookCheckIssue => ({
    severity: "error",
    code: "dangling-tool",
    kind: "procedure",
    target: "a",
    message: "m",
    ...over,
  });

  it("코드 · 대상 · 위치가 모두 같은 것만 처음부터 있던 것으로 본다", () => {
    const before = [issue({ path: "action.toolId" })];
    const added = [
      issue({ path: "action.outcomeCheck.toolId" }),
      issue({ target: "b", path: "action.toolId" }),
      issue({ code: "retry-without-idempotency", path: "action.toolId" }),
      issue({ kind: "tool", path: "action.toolId" }),
    ];
    // 설명 문장이 달라도 같은 문제다
    expect(newIssues(before, [issue({ path: "action.toolId", message: "other" }), ...added])).toEqual(added);
  });

  it("잘린 대상과 위치는 자른 값으로 견준다", () => {
    const cut = { target: "a → b → …", targetTruncated: true, path: "next[0].w…", pathTruncated: true } as const;
    const added = [issue({ ...cut, target: "a → c → …" }), issue({ ...cut, path: "next[1].w…" })];
    expect(newIssues([issue(cut)], [issue(cut), ...added])).toEqual(added);
  });
});
