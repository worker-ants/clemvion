import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { ChartConfig } from "../presentation-configs";
import { useLocaleStore } from "@/lib/stores/locale-store";

// CLE-NODE-CHART 「설정 화면」 — Data Field 입력, 호환 키 dataSource 안내 · 지우기,
// pie · donut 의 Group By 숨김, 집계 없음 선택.
describe("ChartConfig 설정 화면 (CLE-NODE-CHART)", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: "en" });
    cleanup();
  });

  it("Data Field 입력을 보여 주고 dataSource 표현식 입력은 두지 않는다", () => {
    render(<ChartConfig config={{ chartType: "bar" }} onChange={vi.fn()} />);
    expect(screen.getByText("Data Field")).toBeDefined();
    expect(screen.queryByText("Data Source")).toBeNull();
    expect(screen.queryByTestId("chart-legacy-data-source")).toBeNull();
  });

  it("저장된 dataSource 가 있으면 호환 안내와 함께 보여 주고 지우기는 키를 없앤다", () => {
    const onChange = vi.fn();
    const config = { chartType: "bar", dataSource: "{{$var.items}}", title: "T" };
    render(<ChartConfig config={config} onChange={onChange} />);
    const legacy = screen.getByTestId("chart-legacy-data-source");
    expect(legacy.textContent).toContain("{{$var.items}}");
    expect(legacy.textContent).toContain("used only while Data Field is empty");
    // 표현식은 Data Field 로 옮길 수 없으므로 옮기라는 안내가 아니라 입력으로 연결하라고 안내한다.
    expect(legacy.textContent).toContain("cannot be moved to Data Field");
    expect(legacy.textContent).toContain("connect it as the input");
    expect(legacy.textContent).not.toContain("Move it to Data Field");
    fireEvent.click(screen.getByRole("button", { name: /Clear/ }));
    expect(onChange).toHaveBeenCalledWith({ chartType: "bar", title: "T" });
  });

  it("빈 문자열 dataSource 는 저장된 값으로 보지 않는다", () => {
    render(<ChartConfig config={{ chartType: "bar", dataSource: "" }} onChange={vi.fn()} />);
    expect(screen.queryByTestId("chart-legacy-data-source")).toBeNull();
  });

  it.each(["bar", "line", "area"])("%s 는 Group By 입력을 보여 준다", (chartType) => {
    render(<ChartConfig config={{ chartType }} onChange={vi.fn()} />);
    expect(screen.getByText("Group By")).toBeDefined();
  });

  it.each(["pie", "donut"])(
    "%s 는 Group By 입력을 감추고 저장된 값은 건드리지 않는다",
    (chartType) => {
      const onChange = vi.fn();
      render(<ChartConfig config={{ chartType, groupBy: "region" }} onChange={onChange} />);
      expect(screen.queryByText("Group By")).toBeNull();
      expect(onChange).not.toHaveBeenCalled();
    },
  );

  it("집계가 없으면 None 을 보여 주고, None 을 고르면 aggregation 키를 없앤다", () => {
    const onChange = vi.fn();
    render(
      <ChartConfig
        config={{ chartType: "bar", yAxis: { field: "v", aggregation: "sum" } }}
        onChange={onChange}
      />,
    );
    const select = screen.getByDisplayValue("Sum") as HTMLSelectElement;
    fireEvent.change(select, { target: { value: "" } });
    expect(onChange).toHaveBeenCalledWith({ chartType: "bar", yAxis: { field: "v" } });
    cleanup();
    render(<ChartConfig config={{ chartType: "bar", yAxis: { field: "v" } }} onChange={vi.fn()} />);
    expect(screen.getByDisplayValue("None (raw values)")).toBeDefined();
  });
});

// CLE-NODE-CHART 「설정 화면」 그룹과 색상 행의 Colors 입력. 허용 형식(REQ-CHART-020) 밖의 값은 넣을 때 막는다.
describe("ChartConfig Colors 입력 (CLE-NODE-CHART · REQ-CHART-004 · 020)", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: "en" });
    cleanup();
  });

  const colorInput = () => screen.getByLabelText("New color") as HTMLInputElement;
  const addButton = () => screen.getByRole("button", { name: "Add color" });

  it.each(["bar", "line", "area", "pie", "donut"])("%s 는 Colors 입력을 보여 준다", (chartType) => {
    render(<ChartConfig config={{ chartType }} onChange={vi.fn()} />);
    expect(screen.getByText("Colors")).toBeDefined();
    expect(colorInput()).toBeDefined();
  });

  it("저장된 색을 칩으로 보여 준다", () => {
    render(
      <ChartConfig config={{ chartType: "bar", colors: ["#3b82f6", "red"] }} onChange={vi.fn()} />,
    );
    const chips = screen.getAllByTestId("chart-color-chip");
    expect(chips.map((c) => c.textContent)).toEqual(["#3b82f6", "red"]);
  });

  it.each([
    ["#ff0000", "#ff0000"],
    ["rgb(1, 2, 3)", "rgb(1, 2, 3)"],
    ["hsla(10, 50%, 50%, 0.5)", "hsla(10, 50%, 50%, 0.5)"],
    ["  red  ", "red"],
  ])("허용 형식 %j 는 [+] 로 colors 끝에 더한다", (typed, saved) => {
    const onChange = vi.fn();
    render(<ChartConfig config={{ chartType: "bar", colors: ["#111111"] }} onChange={onChange} />);
    fireEvent.change(colorInput(), { target: { value: typed } });
    fireEvent.click(addButton());
    expect(onChange).toHaveBeenCalledWith({ chartType: "bar", colors: ["#111111", saved] });
  });

  it("colors 가 없으면 새 배열을 만들고 Enter 로도 더한다", () => {
    const onChange = vi.fn();
    render(<ChartConfig config={{ chartType: "pie" }} onChange={onChange} />);
    fireEvent.change(colorInput(), { target: { value: "#abc" } });
    fireEvent.keyDown(colorInput(), { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith({ chartType: "pie", colors: ["#abc"] });
    expect(colorInput().value).toBe("");
  });

  it.each(["var(--brand)", "url(https://x.test/a.png)", "#12345", "rgb(1,2,3);", "light-blue"])(
    "허용 밖 값 %j 는 더하지 않고 안내를 보여 준다",
    (typed) => {
      const onChange = vi.fn();
      render(<ChartConfig config={{ chartType: "bar" }} onChange={onChange} />);
      fireEvent.change(colorInput(), { target: { value: typed } });
      fireEvent.click(addButton());
      expect(onChange).not.toHaveBeenCalled();
      const alert = screen.getByRole("alert").textContent;
      // 렌더러가 받는 형식을 모두 알린다(hex 3 · 4 · 6 · 8자리, rgb · hsl 함수, 색 이름).
      expect(alert).toContain("3-, 4-, 6-, or 8-digit hex colors");
      expect(alert).toContain("rgb() · rgba() · hsl() · hsla()");
      expect(alert).toContain("color names such as red");
      // 입력한 값은 고칠 수 있게 남겨 둔다.
      expect(colorInput().value).toBe(typed);
    },
  );

  it("65자 이상이면 형식이 맞아도 더하지 않는다", () => {
    const onChange = vi.fn();
    render(<ChartConfig config={{ chartType: "bar" }} onChange={onChange} />);
    fireEvent.change(colorInput(), { target: { value: "a".repeat(65) } });
    fireEvent.click(addButton());
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("alert")).toBeDefined();
  });

  it("빈 입력은 아무것도 하지 않고 안내도 띄우지 않는다", () => {
    const onChange = vi.fn();
    render(<ChartConfig config={{ chartType: "bar" }} onChange={onChange} />);
    fireEvent.change(colorInput(), { target: { value: "   " } });
    fireEvent.click(addButton());
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("안내는 입력을 고치면 사라진다", () => {
    render(<ChartConfig config={{ chartType: "bar" }} onChange={vi.fn()} />);
    fireEvent.change(colorInput(), { target: { value: "var(--x)" } });
    fireEvent.click(addButton());
    expect(screen.getByRole("alert")).toBeDefined();
    fireEvent.change(colorInput(), { target: { value: "#fff" } });
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("칩의 삭제 버튼은 그 색만 지운다", () => {
    const onChange = vi.fn();
    render(
      <ChartConfig
        config={{ chartType: "bar", colors: ["#111111", "#222222", "#333333"] }}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Remove color #222222" }));
    expect(onChange).toHaveBeenCalledWith({ chartType: "bar", colors: ["#111111", "#333333"] });
  });

  it("저장된 허용 밖 값은 지우지 않고 차트에 쓰지 않는다고 표시한다", () => {
    const onChange = vi.fn();
    render(
      <ChartConfig
        config={{ chartType: "bar", colors: ["#111111", "var(--brand)"] }}
        onChange={onChange}
      />,
    );
    expect(onChange).not.toHaveBeenCalled();
    const chips = screen.getAllByTestId("chart-color-chip");
    expect(chips.map((c) => c.getAttribute("data-usable"))).toEqual(["true", "false"]);
    expect(screen.getByText(/not used in the chart/)).toBeDefined();
    // 허용 밖 값도 삭제 버튼으로 지울 수 있고 나머지는 그대로 둔다.
    fireEvent.click(screen.getByRole("button", { name: "Remove color var(--brand)" }));
    expect(onChange).toHaveBeenCalledWith({ chartType: "bar", colors: ["#111111"] });
  });

  it("문자열이 아닌 저장값도 지우지 않고 줄 그어 표시하며 견본을 칠하지 않는다", () => {
    const onChange = vi.fn();
    const colors = [5, { a: 1 }, null, "#111"];
    render(<ChartConfig config={{ chartType: "bar", colors }} onChange={onChange} />);
    expect(onChange).not.toHaveBeenCalled();
    const chips = screen.getAllByTestId("chart-color-chip");
    // 문자열이 아니면 JSON 으로 적는다.
    expect(chips.map((c) => c.textContent)).toEqual(["5", '{"a":1}', "null", "#111"]);
    expect(chips.map((c) => c.getAttribute("data-usable"))).toEqual(["false", "false", "false", "true"]);
    // 견본은 허용 값 칩에만 있다.
    expect(chips.map((c) => c.querySelector("[aria-hidden='true'][style]") !== null)).toEqual([
      false,
      false,
      false,
      true,
    ]);
    expect(chips[0].querySelector(".line-through")).not.toBeNull();
    expect(chips[3].querySelector(".line-through")).toBeNull();
    expect(screen.getByText(/not used in the chart/)).toBeDefined();

    // 새 색은 기존 값을 그대로 둔 채 끝에 더한다.
    fireEvent.change(colorInput(), { target: { value: "#222" } });
    fireEvent.click(addButton());
    expect(onChange).toHaveBeenLastCalledWith({ chartType: "bar", colors: [...colors, "#222"] });

    // 삭제는 그 자리의 값만 지운다.
    fireEvent.click(screen.getByRole("button", { name: 'Remove color {"a":1}' }));
    expect(onChange).toHaveBeenLastCalledWith({ chartType: "bar", colors: [5, null, "#111"] });
  });

  it.each([
    ["문자열", "red"],
    ["undefined", undefined],
    ["객체", { 0: "#111" }],
  ])("colors 가 배열이 아니면(%s) 빈 목록으로 보고 새 배열로 더한다", (_label, stored) => {
    const onChange = vi.fn();
    render(<ChartConfig config={{ chartType: "line", colors: stored }} onChange={onChange} />);
    expect(screen.queryAllByTestId("chart-color-chip")).toEqual([]);
    expect(screen.queryByText(/not used in the chart/)).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(colorInput(), { target: { value: "#abc" } });
    fireEvent.click(addButton());
    expect(onChange).toHaveBeenCalledWith({ chartType: "line", colors: ["#abc"] });
  });

  it("허용 값만 있으면 쓰지 않는다는 안내를 보이지 않는다", () => {
    render(<ChartConfig config={{ chartType: "bar", colors: ["#111111"] }} onChange={vi.fn()} />);
    expect(screen.queryByText(/not used in the chart/)).toBeNull();
  });
});

