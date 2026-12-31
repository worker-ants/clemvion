import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Composer } from "./composer";

// Composer 단독 단위 테스트 — loading(§R6 AI 응답 중) prop 의 라벨/aria-busy/스피너 + 전송 가드.
// Panel 통합 게이팅은 panel.test.tsx 에서 별도 검증.

describe("Composer — loading 상태 (§R6 AI 응답 중)", () => {
  it("loading=true → 'AI 응답 중' 라벨·aria-busy·스피너, 버튼 비활성", () => {
    render(<Composer loading onSend={vi.fn()} />);
    const btn = screen.getByLabelText("AI 응답 중");
    expect(btn).toHaveAttribute("aria-busy", "true");
    expect(btn).toBeDisabled();
    expect(btn.querySelector(".wc-composer-spinner")).not.toBeNull();
  });

  it("loading=true 시 텍스트가 있어도 전송 차단(onSend 미호출)", () => {
    const onSend = vi.fn();
    render(<Composer loading onSend={onSend} />);
    const input = screen.getByLabelText("메시지 입력");
    fireEvent.change(input, { target: { value: "안녕" } });
    fireEvent.submit(input.closest("form")!);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("loading 아님 + 텍스트 → '전송' 라벨·aria-busy 없음·onSend 호출", () => {
    const onSend = vi.fn();
    render(<Composer onSend={onSend} />);
    const btn = screen.getByLabelText("전송");
    expect(btn).not.toHaveAttribute("aria-busy");
    expect(screen.queryByLabelText("AI 응답 중")).toBeNull();
    const input = screen.getByLabelText("메시지 입력");
    fireEvent.change(input, { target: { value: "보낼말" } });
    fireEvent.submit(input.closest("form")!);
    expect(onSend).toHaveBeenCalledWith("보낼말");
  });

  it("loading 생략(undefined) → '전송' 라벨(하위호환)", () => {
    render(<Composer onSend={vi.fn()} />);
    expect(screen.getByLabelText("전송")).toBeInTheDocument();
    expect(screen.queryByLabelText("AI 응답 중")).toBeNull();
  });

  it("disabled=true → 버튼·입력 비활성('전송' 라벨 유지, 스피너 없음)", () => {
    render(<Composer disabled onSend={vi.fn()} />);
    expect(screen.getByLabelText("메시지 입력")).toBeDisabled();
    const btn = screen.getByLabelText("전송");
    expect(btn).toBeDisabled();
    expect(btn).not.toHaveAttribute("aria-busy");
  });
});

describe("Composer — draft (명령 실패 뒤 되돌린 글, REQ-WCWIDGET-054)", () => {
  it("draft 가 있으면 입력창을 그 글로 채운다", () => {
    render(<Composer draft={{ text: "되돌린 글" }} onSend={vi.fn()} />);
    expect(screen.getByLabelText("메시지 입력")).toHaveValue("되돌린 글");
  });

  it("마운트 뒤 새 draft 객체가 오면 입력창을 다시 채운다", () => {
    const { rerender } = render(<Composer onSend={vi.fn()} />);
    const input = screen.getByLabelText("메시지 입력");
    expect(input).toHaveValue("");
    rerender(<Composer draft={{ text: "첫 실패" }} onSend={vi.fn()} />);
    expect(input).toHaveValue("첫 실패");
    // 같은 글이라도 새 실패면 새 객체다 — 사용자가 지운 뒤 다시 실패해도 채운다.
    fireEvent.change(input, { target: { value: "" } });
    rerender(<Composer draft={{ text: "첫 실패" }} onSend={vi.fn()} />);
    expect(input).toHaveValue("첫 실패");
  });

  it("같은 draft 객체로 다시 렌더되면 사용자가 고친 글을 덮지 않는다", () => {
    const draft = { text: "되돌린 글" };
    const { rerender } = render(<Composer draft={draft} onSend={vi.fn()} />);
    const input = screen.getByLabelText("메시지 입력");
    fireEvent.change(input, { target: { value: "고친 글" } });
    rerender(<Composer draft={draft} onSend={vi.fn()} />);
    expect(input).toHaveValue("고친 글");
  });

  it.each([
    ["되돌린 글 그대로면 비운다", "되돌린 글", ""],
    ["사용자가 고쳐 썼으면 둔다", "고친 글", "고친 글"],
  ])("replaces 가 있는 draft 가 오면: %s", (_, typed, expected) => {
    const { rerender } = render(<Composer draft={{ text: "되돌린 글" }} onSend={vi.fn()} />);
    const input = screen.getByLabelText("메시지 입력");
    fireEvent.change(input, { target: { value: typed } });
    rerender(<Composer draft={{ text: "", replaces: "되돌린 글" }} onSend={vi.fn()} />);
    expect(input).toHaveValue(expected);
  });
  it("draft 가 사라져도(undefined) 입력창 글은 그대로 둔다", () => {
    const { rerender } = render(<Composer draft={{ text: "되돌린 글" }} onSend={vi.fn()} />);
    rerender(<Composer onSend={vi.fn()} />);
    expect(screen.getByLabelText("메시지 입력")).toHaveValue("되돌린 글");
  });
});
