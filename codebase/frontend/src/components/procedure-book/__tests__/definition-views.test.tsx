import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import {
  definitionAnchorId,
  indexIssues,
  locateIssue,
  readDefinition,
} from "../definition-model";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { GuidesView, OntologyView, ProceduresView, ToolsView } from "../definition-views";
import { makeBook } from "./procedure-book-fixtures";

const definition = readDefinition(makeBook().draft.definition);

function issue(partial: Partial<ProcedureBookCheckIssue>): ProcedureBookCheckIssue {
  return {
    severity: "error",
    code: "c",
    kind: "procedure",
    target: "refund",
    message: "m",
    ...partial,
  };
}

describe("indexIssues", () => {
  it("undefined 와 빈 목록은 빈 색인", () => {
    expect(indexIssues(undefined).size).toBe(0);
    expect(indexIssues([]).size).toBe(0);
  });

  it("같은 대상의 항목을 한 키로 모으고 종류가 다르면 나눈다", () => {
    const a = issue({ code: "a" });
    const b = issue({ code: "b", path: "next" });
    const c = issue({ code: "c", kind: "tool", target: "refund" });
    const index = indexIssues([a, b, c]);
    expect(index.size).toBe(2);
    expect(index.get(definitionAnchorId("procedure", "refund"))).toEqual([a, b]);
    expect(index.get(definitionAnchorId("tool", "refund"))).toEqual([c]);
  });
});

describe("정의 보기 앵커", () => {
  it("절차 항목에 앵커 id 와 필드 경로 요소를 그린다", () => {
    render(<ProceduresView definition={definition} issues={indexIssues([])} />);
    expect(document.getElementById(definitionAnchorId("procedure", "base"))).not.toBeNull();
    const refund = document.getElementById(definitionAnchorId("procedure", "refund"));
    expect(refund).not.toBeNull();
    expect(refund!.querySelector("[data-field-path]")).not.toBeNull();
  });

  it("필요한 값의 허용 값을 값 이름과 함께 적는다", () => {
    const withNames = readDefinition({
      formatVersion: 1,
      procedures: [
        {
          id: "refund",
          label: "환불",
          needs: {
            reason: { type: { kind: "enum", values: ["A", "I"], labels: { A: "고객 변심" } } },
            status: { type: { kind: "string", labels: { T: "배송 완료" } } },
            orderId: { type: { kind: "string" } },
          },
        },
      ],
    });
    render(<ProceduresView definition={withNames} issues={indexIssues([])} />);
    const kindOf = (name: string) =>
      document.querySelector(`[data-field-path="needs.${name}"] td:nth-child(2)`)?.textContent;
    expect(kindOf("reason")).toBe("enum (A = 고객 변심, I)");
    expect(kindOf("status")).toBe("string (T = 배송 완료)");
    expect(kindOf("orderId")).toBe("string");
  });

  it("도구 · 안내 항목도 앵커를 단다", () => {
    render(
      <>
        <ToolsView definition={definition} issues={indexIssues([])} />
        <GuidesView definition={definition} issues={indexIssues([])} />
      </>,
    );
    expect(document.getElementById(definitionAnchorId("tool", "refund.create"))).not.toBeNull();
    expect(document.getElementById(definitionAnchorId("guide", "policy"))).not.toBeNull();
  });

  it("안내 문서 검색 계약의 찾을 곳을 이름으로 적고 없으면 줄을 그리지 않는다", () => {
    useLocaleStore.setState({ locale: "ko" });
    const guides = readDefinition({
      formatVersion: 1,
      tools: [
        { id: "kb", type: "read", returns: "guides", source: "knowledge_base" },
        { id: "book", type: "read", returns: "guides" },
      ],
    });
    render(<ToolsView definition={guides} issues={indexIssues([])} />);
    const sourceOf = (id: string) =>
      document.getElementById(definitionAnchorId("tool", id))!.querySelector('[data-field-path="source"]');
    expect(sourceOf("kb")).toHaveTextContent("찾을 곳");
    expect(sourceOf("kb")).toHaveTextContent("지식 저장소");
    expect(sourceOf("book")).toBeNull();
  });

  it("온톨로지 클래스 항목에 앵커를 단다", () => {
    render(<OntologyView definition={definition} issues={indexIssues([])} />);
    expect(document.getElementById(definitionAnchorId("class", "order"))).not.toBeNull();
  });

  it("locateIssue 가 그려진 앵커를 찾는다", () => {
    render(<ProceduresView definition={definition} issues={indexIssues([])} />);
    const found = locateIssue({ kind: "procedure", target: "refund" });
    expect(found?.id).toBe(definitionAnchorId("procedure", "refund"));
    expect(locateIssue({ kind: "procedure", target: "nope" })).toBeNull();
  });

  it("항목이 없으면 빈 상태 문구를 그린다", () => {
    const empty = readDefinition({});
    render(<ProceduresView definition={empty} issues={indexIssues([])} />);
    expect(screen.queryByText("refund")).toBeNull();
    expect(document.querySelector("[id^='procedure-book-']")).toBeNull();
  });
});
