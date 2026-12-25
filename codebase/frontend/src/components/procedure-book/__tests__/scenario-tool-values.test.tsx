import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type { SopScenarioDefinition, SopScenarioToolValue } from "@/lib/api/sop-scenarios";
import { ScenarioToolValues } from "../scenario-tool-values";
import { SCENARIO_BOOK } from "./scenario-fixtures";

type Tools = SopScenarioDefinition["tools"];

/** 편집 화면처럼 바뀐 도구 값을 다시 넘긴다. 돌려주는 함수는 마지막으로 바뀐 도구 값을 읽는다. */
function renderTools(initial: Tools, book = SCENARIO_BOOK) {
  const onTools = vi.fn<(tools: Tools) => void>();
  function Harness() {
    const [tools, setTools] = useState(initial);
    const change = (next: Tools) => {
      setTools(next);
      onTools(next);
    };
    return <ScenarioToolValues book={book} tools={tools} onChange={change} readOnly={false} />;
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
