import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import type { ProcedureBookCheckIssue } from "@/lib/api/procedure-books";
import { definitionAnchorId, locateIssue, readDefinition } from "../definition-model";
import {
  GuidesView,
  OntologyView,
  ProceduresView,
  ToolsView,
  indexIssues,
} from "../definition-views";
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
