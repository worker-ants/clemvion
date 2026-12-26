import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import type { SopScenarioDefinition, SopScenarioToolValue } from "@/lib/api/sop-scenarios";
import { ScenarioToolValues } from "../scenario-tool-values";
import { SCENARIO_BOOK } from "./scenario-fixtures";

type Tools = SopScenarioDefinition["tools"];

/** 편집 화면처럼 바뀐 도구 값을 다시 넘긴다. 돌려주는 함수는 마지막으로 바뀐 도구 값을 읽는다. */
function renderTools(initial: Tools, book = SCENARIO_BOOK, problemAt: (path: string) => string | null = () => null) {
  const onTools = vi.fn<(tools: Tools) => void>();
  function Harness() {
    const [tools, setTools] = useState(initial);
    const change = (next: Tools) => {
      setTools(next);
      onTools(next);
    };
    return (
      <ScenarioToolValues book={book} tools={tools} onChange={change} problemAt={problemAt} readOnly={false} />
    );
  }
  render(<Harness />);
  return () => onTools.mock.lastCall?.[0];
}

const receipt = (value: string): SopScenarioToolValue => ({
  kind: "output",
  output: { receipt: value, refunded: true },
});
const FAILURE: SopScenarioToolValue = { kind: "failure", errorClass: "not_found" };
const EMPTY: SopScenarioToolValue = { kind: "output", output: { receipt: "", refunded: false } };

/** `n` 번째 값의 「결과」를 고른다. */
const chooseResult = (n: number, kind: string) =>
  fireEvent.change(screen.getAllByLabelText("Result")[n - 1], { target: { value: kind } });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => useLocaleStore.setState({ locale: "en" }));
afterEach(cleanup);

describe("성공과 실패 오가기", () => {
  it("실패로 바꿨다가 성공으로 되돌리면 적던 값이 돌아온다", () => {
    const tools = renderTools({ "cancel-order": [receipt("R-1"), receipt("R-2")] });
    chooseResult(1, "failure");
    chooseResult(2, "failure");
    expect(tools()).toEqual({ "cancel-order": [FAILURE, FAILURE] });
    chooseResult(2, "output");
    chooseResult(1, "output");
    expect(tools()).toEqual({ "cancel-order": [receipt("R-1"), receipt("R-2")] });
  });

  it("지운 값의 내용이 그 자리로 온 값에 나타나지 않는다", () => {
    const tools = renderTools({ "cancel-order": [receipt("R-1"), FAILURE] });
    click("Delete value 1 of cancel-order");
    expect(tools()).toEqual({ "cancel-order": [FAILURE] });
    chooseResult(1, "output");
    expect(tools()).toEqual({ "cancel-order": [EMPTY] });
  });

  it("앞의 값을 지워도 남은 값은 제 내용으로 되돌아온다", () => {
    const tools = renderTools({ "cancel-order": [receipt("R-1"), receipt("R-2")] });
    chooseResult(1, "failure");
    chooseResult(2, "failure");
    click("Delete value 1 of cancel-order");
    chooseResult(1, "output");
    expect(tools()).toEqual({ "cancel-order": [receipt("R-2")] });
  });

  it("값을 지우고 새로 더한 값에도 지운 내용이 나타나지 않는다", () => {
    const tools = renderTools({ "cancel-order": [receipt("R-1"), receipt("R-2")] });
    chooseResult(2, "failure");
    click("Delete value 2 of cancel-order");
    click("Add value");
    expect(tools()).toEqual({ "cancel-order": [receipt("R-1"), EMPTY] });
    chooseResult(2, "failure");
    chooseResult(2, "output");
    expect(tools()).toEqual({ "cancel-order": [receipt("R-1"), EMPTY] });
  });
});

describe("값 적기", () => {
  it("실패 종류를 고른다", () => {
    const tools = renderTools({ "cancel-order": [FAILURE] });
    expect(screen.queryByLabelText("receipt")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Failure type"), { target: { value: "unavailable" } });
    expect(tools()).toEqual({ "cancel-order": [{ kind: "failure", errorClass: "unavailable" }] });
    expect(screen.getByLabelText("Failure type")).toHaveValue("unavailable");
  });

  it("안내 문서를 고르고 뺀다", () => {
    const book = {
      ...SCENARIO_BOOK,
      tools: [{ id: "search-guides", type: "read", returns: "guides" }],
      guides: [
        { id: "refund", title: "Refund policy" },
        { id: "exchange", title: "Exchange policy" },
      ],
    } as unknown as ProcedureBookDefinition;
    const tools = renderTools({}, book);
    fireEvent.change(screen.getByLabelText("Choose a tool"), { target: { value: "search-guides" } });
    for (const id of ["exchange", "refund"]) {
      fireEvent.change(screen.getByLabelText("Guides"), { target: { value: id } });
    }
    expect(tools()).toEqual({ "search-guides": [{ kind: "guides", guideIds: ["exchange", "refund"] }] });
    click("Remove exchange");
    expect(tools()).toEqual({ "search-guides": [{ kind: "guides", guideIds: ["refund"] }] });
  });

  describe("지식 저장소에서 찾는 계약", () => {
    const book = {
      ...SCENARIO_BOOK,
      tools: [{ id: "search-kb", type: "read", returns: "guides", source: "knowledge_base" }],
    } as unknown as ProcedureBookDefinition;
    const doc = (title: string, body: string) => ({ title, body });
    const documentsOf = (...documents: { title: string; body: string }[]): Tools => ({
      "search-kb": [{ kind: "documents", documents }],
    });
    const fill = (n: number, label: string, value: string) =>
      fireEvent.change(within(screen.getByRole("group", { name: `Document ${n}` })).getByLabelText(label), {
        target: { value },
      });

    it("문서의 제목과 본문을 직접 적고 더하고 지운다", () => {
      const tools = renderTools({}, book);
      fireEvent.change(screen.getByLabelText("Choose a tool"), { target: { value: "search-kb" } });
      fill(1, "Title", "Shipping");
      fill(1, "Body", "Three days");
      click("Add document");
      fill(2, "Title", "Returns");
      expect(tools()).toEqual(documentsOf(doc("Shipping", "Three days"), doc("Returns", "")));

      click("Delete document 1");
      expect(tools()).toEqual(documentsOf(doc("Returns", "")));
      click("Delete document 1");
      expect(tools()).toEqual(documentsOf());
      expect(screen.getByText("No documents. Runs as a search that found nothing")).toBeInTheDocument();
    });

    it("문서가 10개면 더하는 버튼을 숨긴다", () => {
      renderTools(documentsOf(...Array.from({ length: 10 }, (_, i) => doc(`t${i}`, "b"))), book);
      expect(screen.queryByRole("button", { name: "Add document" })).not.toBeInTheDocument();
    });

    it("저장 전 검사가 짚은 칸 아래에 문제를 보인다", () => {
      renderTools(documentsOf(doc("Shipping", "")), book, (path) =>
        path === "tools.search-kb[0].documents[0].body" ? "Enter the document body" : null,
      );
      expect(screen.getByLabelText("Body")).toHaveAccessibleDescription("Enter the document body");
      expect(screen.getByLabelText("Title")).not.toHaveAccessibleDescription();
    });

    it("절차집 안에서 찾던 때의 값은 종류가 다르다고 알린다", () => {
      renderTools({ "search-kb": [{ kind: "guides", guideIds: ["refund"] }] }, book);
      expect(screen.getByText(/type differs from the tool in the saved draft/)).toBeInTheDocument();
    });
  });

  it("행을 더하고 가운데 행을 지운다", () => {
    const rowsOf = (...values: string[]): Tools => ({
      "find-orders": [{ kind: "rows", rows: values.map((orderNo) => ({ orderNo })) }],
    });
    const tools = renderTools(rowsOf("A-1", "A-2"));
    click("Add row");
    const third = within(screen.getByRole("group", { name: "Row 3" }));
    fireEvent.change(third.getByLabelText("orderNo"), { target: { value: "A-3" } });
    expect(tools()).toEqual(rowsOf("A-1", "A-2", "A-3"));
    click("Delete row 2");
    expect(tools()).toEqual(rowsOf("A-1", "A-3"));
    expect(screen.getAllByLabelText("orderNo").map((input) => (input as HTMLInputElement).value)).toEqual(["A-1", "A-3"]);

    click("Delete row 1");
    click("Delete row 1");
    expect(tools()).toEqual(rowsOf());
    expect(screen.getByText("No rows. Runs as a lookup that found nothing")).toBeInTheDocument();
  });

  it("값을 더하고 지운다. 마지막 값을 지우면 도구가 빠지고 다시 고를 수 있다", () => {
    const tools = renderTools({ "cancel-order": [receipt("R-1")], "find-orders": [{ kind: "rows", rows: [] }] });
    expect(screen.queryByLabelText("Choose a tool")).not.toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("region", { name: "cancel-order" })).getByRole("button", { name: "Add value" }));
    expect(tools()?.["cancel-order"]).toEqual([receipt("R-1"), EMPTY]);
    click("Delete value 1 of cancel-order");
    expect(tools()?.["cancel-order"]).toEqual([EMPTY]);
    click("Delete value 1 of cancel-order");
    expect(tools()).toEqual({ "find-orders": [{ kind: "rows", rows: [] }] });
    expect(within(screen.getByLabelText("Choose a tool")).getByRole("option", { name: "cancel-order" })).toBeInTheDocument();
  });

  it("계약과 종류가 다른 값은 칸을 보이지 않고 알린다", () => {
    const tools = renderTools({ "cancel-order": [{ kind: "rows", rows: [{ orderNo: "A-1" }] }] });
    expect(screen.getByText(/This value's type differs from the tool in the saved draft/)).toBeInTheDocument();
    expect(screen.queryByLabelText("orderNo")).not.toBeInTheDocument();
    expect(screen.queryByLabelText("receipt")).not.toBeInTheDocument();
    // 실패를 거쳐 성공으로 되돌려도 계약과 다른 값을 되살리지 않는다.
    chooseResult(1, "failure");
    expect(screen.queryByText(/This value's type differs/)).not.toBeInTheDocument();
    chooseResult(1, "output");
    expect(tools()).toEqual({ "cancel-order": [EMPTY] });
  });
});
