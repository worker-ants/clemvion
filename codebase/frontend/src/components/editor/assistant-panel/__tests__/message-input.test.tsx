import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { MessageInput } from "../message-input";

// [어시스턴트 에러 처리](CLE-WF-ASSIST-ERROR) `ASSISTANT_SESSION_NOT_FOUND` —
// 세션이 만료돼 보내지 못한 글을 입력창에 되돌린다.
describe("MessageInput — 보내지 못한 글 되돌리기", () => {
  const baseProps = {
    disabled: false,
    streaming: false,
    onSend: vi.fn(),
    onStop: vi.fn(),
  };

  it("restoreDraft 를 받으면 입력창에 넣고 onDraftRestored 를 부른다", () => {
    const onDraftRestored = vi.fn();
    const { rerender } = render(
      <MessageInput {...baseProps} restoreDraft={null} onDraftRestored={onDraftRestored} />,
    );
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "hello" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(textarea.value).toBe("");

    rerender(
      <MessageInput {...baseProps} restoreDraft="hello" onDraftRestored={onDraftRestored} />,
    );
    expect(textarea.value).toBe("hello");
    expect(onDraftRestored).toHaveBeenCalledTimes(1);
  });

  it("같은 글이 두 번 만료돼도 다시 되돌린다", () => {
    const onDraftRestored = vi.fn();
    const { rerender } = render(
      <MessageInput {...baseProps} restoreDraft="hello" onDraftRestored={onDraftRestored} />,
    );
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(textarea.value).toBe("hello");
    rerender(<MessageInput {...baseProps} restoreDraft={null} onDraftRestored={onDraftRestored} />);
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(textarea.value).toBe("");
    rerender(
      <MessageInput {...baseProps} restoreDraft="hello" onDraftRestored={onDraftRestored} />,
    );
    expect(textarea.value).toBe("hello");
  });

  it("입력창이 공백뿐이면 보낸 글로 채운다", () => {
    const onDraftRestored = vi.fn();
    const { rerender } = render(
      <MessageInput {...baseProps} restoreDraft={null} onDraftRestored={onDraftRestored} />,
    );
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "   " } });
    rerender(
      <MessageInput {...baseProps} restoreDraft="보낸 글" onDraftRestored={onDraftRestored} />,
    );
    expect(textarea.value).toBe("보낸 글");
    expect(onDraftRestored).toHaveBeenCalledTimes(1);
  });

  it("입력창에 글이 있으면 보낸 글을 앞에 붙이고 지금 글은 지우지 않는다", () => {
    const onDraftRestored = vi.fn();
    const { rerender } = render(
      <MessageInput {...baseProps} restoreDraft={null} onDraftRestored={onDraftRestored} />,
    );
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "새로 쓰는 글" } });
    rerender(
      <MessageInput {...baseProps} restoreDraft="보낸 글" onDraftRestored={onDraftRestored} />,
    );
    expect(textarea.value).toBe("보낸 글\n새로 쓰는 글");
    expect(onDraftRestored).toHaveBeenCalledTimes(1);
  });
});
