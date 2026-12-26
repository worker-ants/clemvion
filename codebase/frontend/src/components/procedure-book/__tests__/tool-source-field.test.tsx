import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { ToolsEditor } from "../definition-editors";
import { indexIssues } from "../definition-model";
import type { DefinitionEditActions } from "../use-definition-editor";
import { createWrapper } from "./procedure-book-fixtures";

// 안내 문서 검색 계약의 찾을 곳(CLE-SOP-BOOK-UI 「도구 계약의 바인딩」).

type Tool = Record<string, unknown>;

/** 도구 탭을 그리고 지금 도구 하나를 읽는 함수를 돌려준다. */
function renderTool(tool: Tool) {
  let current: ProcedureBookDefinition = { formatVersion: 1, tools: [tool] };
  function Harness() {
    const [definition, setDefinition] = useState(current);
    const actions = {
      update: (change: (from: ProcedureBookDefinition) => ProcedureBookDefinition) => {
        current = change(current);
        setDefinition(current);
      },
      renameItem: vi.fn(),
    } as unknown as DefinitionEditActions;
    return <ToolsEditor definition={definition} actions={actions} issues={indexIssues([])} />;
  }
  render(<Harness />, { wrapper: createWrapper() });
  return () => (current.tools as Tool[])[0];
}

const choose = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const NOTICE = "저장소는 워크플로우의 노드 설정에서 골라요. 저장소의 문서를 고치면 승인하지 않아도 답변이 바뀌어요.";

beforeEach(() => useLocaleStore.setState({ locale: "ko" }));
afterEach(cleanup);

describe("안내 문서 검색 계약의 찾을 곳", () => {
  it("데이터를 돌려주는 계약에는 보이지 않아요", () => {
    renderTool({ id: "order.get", type: "read" });
    expect(screen.queryByLabelText("찾을 곳")).not.toBeInTheDocument();
  });

  it("지식 저장소를 고르면 적고 안내를 보이며 절차집으로 되돌리면 지워요", () => {
    const tool = renderTool({ id: "faq", type: "read", returns: "guides" });
    const select = screen.getByLabelText("찾을 곳") as HTMLSelectElement;
    expect([...select.options].map((option) => option.textContent)).toEqual([
      "이 절차집의 안내 문서",
      "지식 저장소",
    ]);
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();

    choose("찾을 곳", "knowledge_base");
    expect(tool().source).toBe("knowledge_base");
    expect(screen.getByText(NOTICE)).toBeInTheDocument();

    choose("찾을 곳", "");
    expect(tool()).not.toHaveProperty("source");
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
  });

  it("데이터를 돌려주는 계약으로 바꾸면 찾을 곳을 지워요", () => {
    const tool = renderTool({ id: "faq", type: "read", returns: "guides", source: "knowledge_base" });
    choose("반환", "data");
    expect(tool()).toEqual({ id: "faq", type: "read", returns: "data" });
  });
});
