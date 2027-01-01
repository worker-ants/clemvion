import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { CheckResultsPanel } from "../check-results-panel";
import { CHECK_WITH_ISSUES } from "./procedure-book-fixtures";

describe("CheckResultsPanel", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: "en" });
  });
  afterEach(cleanup);

  it("오류와 경고를 나누고 대상 종류로 묶어 보여 줘요", () => {
    render(<CheckResultsPanel result={CHECK_WITH_ISSUES} onSelect={vi.fn()} />);

    const errors = screen.getByTestId("check-errors");
    expect(within(errors).getByText("1 errors")).toBeInTheDocument();
    expect(within(errors).getByText("Procedures")).toBeInTheDocument();
    expect(within(errors).getByText("없는 도구를 가리켜요")).toBeInTheDocument();
    expect(within(errors).getByText("action.toolId")).toBeInTheDocument();

    const warnings = screen.getByTestId("check-warnings");
    expect(within(warnings).getByText("Guides")).toBeInTheDocument();
    expect(within(warnings).queryByText("없는 도구를 가리켜요")).not.toBeInTheDocument();
  });

  it("항목을 누르면 그 항목을 onSelect 로 넘겨요", () => {
    const onSelect = vi.fn();
    render(<CheckResultsPanel result={CHECK_WITH_ISSUES} onSelect={onSelect} />);

    fireEvent.click(screen.getByText("없는 도구를 가리켜요"));

    expect(onSelect).toHaveBeenCalledWith(CHECK_WITH_ISSUES.issues[0]);
  });

  it("결과가 없으면 아직 검증하지 않았다고, 문제가 없으면 없다고 알려요", () => {
    const { rerender } = render(<CheckResultsPanel result={undefined} onSelect={vi.fn()} />);
    expect(screen.getByText("Not checked yet")).toBeInTheDocument();

    rerender(
      <CheckResultsPanel
        result={{ ok: true, errorCount: 0, warningCount: 0, issues: [] }}
        onSelect={vi.fn()}
      />,
    );
    expect(screen.getByText("No errors or warnings")).toBeInTheDocument();
  });

  describe("서버가 일부만 실은 결과", () => {
    it("제목의 수는 전체 수고 실린 항목이 없는 심각도도 수를 보여요", () => {
      const result = { ok: false, errorCount: 300, warningCount: 7, issues: [CHECK_WITH_ISSUES.issues[0]] };
      render(<CheckResultsPanel result={result} onSelect={vi.fn()} />);

      expect(within(screen.getByTestId("check-errors")).getByText("300 errors")).toBeInTheDocument();
      expect(within(screen.getByTestId("check-warnings")).getByText("7 warnings")).toBeInTheDocument();
    });

    it("실린 항목이 하나도 없어도 문제가 없다고 하지 않아요", () => {
      render(
        <CheckResultsPanel
          result={{ ok: true, errorCount: 0, warningCount: 2, issues: [] }}
          onSelect={vi.fn()}
        />,
      );

      expect(screen.queryByText("No errors or warnings")).not.toBeInTheDocument();
      expect(screen.getByText("2 warnings")).toBeInTheDocument();
    });
  });
});
