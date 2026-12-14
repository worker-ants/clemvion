import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { createWrapper, makeBook } from "./procedure-book-fixtures";

/**
 * 정의 탭 넷은 forceMount 로 늘 그려진다. 한 칸을 고칠 때 고친 항목의 카드만 다시 그리는지 센다.
 * 카드마다 한 번씩 그리는 `ItemCard` 를 감싸 `kind/target` 별 렌더 횟수를 모은다.
 */

vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "team-1" }),
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("sonner", async () =>
  (await import("./procedure-book-fixtures")).mockSonnerModule({ success: () => vi.fn(), error: () => vi.fn() }),
);

vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("./procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(await importActual<typeof import("@/lib/api/procedure-books")>(), {});
});

const renders = new Map<string, number>();
vi.mock("../definition-views", async (importActual) => {
  const actual = await importActual<typeof import("../definition-views")>();
  function CountingItemCard(props: ComponentProps<typeof actual.ItemCard>) {
    const key = `${props.kind}/${props.target}`;
    renders.set(key, (renders.get(key) ?? 0) + 1);
    return <actual.ItemCard {...props} />;
  }
  return { ...actual, ItemCard: CountingItemCard };
});

import { GuidesEditor, OntologyEditor, ProceduresEditor, ToolsEditor } from "../definition-editors";
import { indexIssues } from "../definition-model";
import { useDefinitionEditor } from "../use-definition-editor";

const definition: ProcedureBookDefinition = {
  formatVersion: 1,
  ontology: {
    classes: [
      { id: "order", label: "주문", properties: ["orderId", "memberId"] },
      { id: "member", label: "회원" },
    ],
    instances: [{ id: "vip", classId: "member", label: "VIP" }],
    relations: [{ name: "placedBy" }],
    edges: [{ from: "order", name: "placedBy", to: "member" }],
  },
  procedures: [
    { id: "base", label: "기본", next: ["refund"] },
    {
      id: "refund",
      label: "환불",
      entry: true,
      extends: "base",
      needs: { orderId: { type: { kind: "string" }, acquire: ["ask"] } },
      action: { toolId: "refund.create", type: "create" },
    },
    { id: "exchange", label: "교환", entry: true },
  ],
  tools: [
    { id: "refund.create", type: "create", binding: { service: "cafe24" } },
    { id: "order.get", type: "read", returns: "data" },
  ],
  guides: [
    { id: "policy", title: "환불 정책", body: "7일 안에 환불해요" },
    { id: "faq", title: "자주 묻는 질문", body: "배송은 3일" },
  ],
};

const book = makeBook({ draft: { revision: 7, definition } });
const NO_ISSUES = indexIssues([]);
const onSaved = vi.fn();

function Harness() {
  const editor = useDefinitionEditor({ book, onSaved });
  const props = { definition: editor.definition ?? definition, actions: editor.actions, issues: NO_ISSUES };
  return (
    <>
      <ProceduresEditor {...props} />
      <OntologyEditor {...props} />
      <ToolsEditor {...props} />
      <GuidesEditor {...props} />
    </>
  );
}

function card(kind: string, id: string): HTMLElement {
  const element = document.getElementById(`procedure-book-${kind}-${encodeURIComponent(id)}`);
  if (!element) throw new Error(`card ${kind}/${id} not found`);
  return element;
}

function type(kind: string, id: string, path: string, value: string) {
  const field = card(kind, id).querySelector<HTMLElement>(`[data-field-path="${path}"]`);
  if (!field) throw new Error(`field ${path} not found`);
  act(() => {
    fireEvent.change(within(field).getByRole("textbox"), { target: { value } });
  });
}

/** 다시 그린 카드의 `kind/target` 목록. */
function rerendered(): string[] {
  return [...renders.keys()].sort();
}

describe("정의 편집 폼의 카드 재렌더", () => {
  beforeEach(() => {
    render(<Harness />, { wrapper: createWrapper() });
    // 처음 그릴 때 모든 카드가 한 번씩 그려졌는지 보고 센 값을 비운다.
    expect(renders.get("procedure/base")).toBeGreaterThan(0);
    expect(renders.get("guide/faq")).toBeGreaterThan(0);
    renders.clear();
  });
  afterEach(() => {
    cleanup();
    renders.clear();
  });

  it("안내 문서 본문을 고치면 그 안내 문서 카드만 다시 그려요", () => {
    type("guide", "policy", "body", "14일 안에 환불해요");
    expect(rerendered()).toEqual(["guide/policy"]);
  });

  it("절차의 의미 조건을 고치면 그 절차 카드만 다시 그려요", () => {
    type("procedure", "refund", "semanticCondition", "환불을 원할 때");
    expect(rerendered()).toEqual(["procedure/refund"]);
  });

  it("도구 계약 설명을 고치면 그 계약 카드만 다시 그려요", () => {
    type("tool", "order.get", "description", "주문 한 건을 읽어요");
    expect(rerendered()).toEqual(["tool/order.get"]);
  });

  it("인스턴스 설명을 고치면 그 인스턴스 카드만 다시 그려요", () => {
    type("instance", "vip", "description", "우수 회원");
    expect(rerendered()).toEqual(["instance/vip"]);
  });

  it("관계 설명을 고치면 그 관계 카드만 다시 그려요", () => {
    type("relation", "placedBy", "description", "주문한 회원");
    expect(rerendered()).toEqual(["relation/placedBy"]);
  });

  it("클래스 이름을 고치면 그 클래스 카드를 다시 그려요", () => {
    type("class", "member", "label", "고객");
    expect(rerendered()).toContain("class/member");
    // 안내 문서 · 절차 카드는 클래스 이름과 무관하다(도구 계약은 클래스 후보를 쓴다).
    expect(rerendered().filter((key) => /^(guide|procedure)\//.test(key))).toEqual([]);
  });

  it("같은 카드를 여러 번 고쳐도 다른 카드는 다시 그리지 않아요", () => {
    for (const body of ["1", "12", "123"]) type("guide", "faq", "body", body);
    expect(rerendered()).toEqual(["guide/faq"]);
    expect(renders.get("guide/faq")).toBe(3);
  });
});
