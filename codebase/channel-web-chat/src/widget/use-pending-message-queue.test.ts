import { describe, expect, it, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { usePendingMessageQueue } from "./use-pending-message-queue";
import type { PendingInteraction, WidgetPhase } from "@/lib/widget-state";
import type { PersistedSession } from "@/lib/session-store";

interface Props {
  phase: WidgetPhase;
  pending: PendingInteraction | null;
}

/** 공통 초기 상태 — booting(아직 awaiting 진입 전) + pending 없음. */
const INITIAL_PROPS: Props = { phase: "booting", pending: null };

function setup(initial: Props, hasSession = true) {
  const sendUserMessage = vi.fn();
  const sessionRef = { current: (hasSession ? ({} as PersistedSession) : null) };
  const { result, rerender } = renderHook(
    (props: Props) => usePendingMessageQueue({ ...props, sessionRef, sendUserMessage }),
    { initialProps: initial },
  );
  return { result, rerender, sendUserMessage };
}

describe("usePendingMessageQueue (C1 §R6)", () => {
  // USER_MESSAGE 와 submit_message 의 localId 짝짓기는 `sendUserMessage` 가 한다. 그 동일성은
  // `use-widget-command-failure.test.ts` 「큐에서 보낸 메시지」 회귀가 통합 경로로 단언한다.
  it("enqueue 후 ai_conversation awaiting 진입 → flush(sendUserMessage 1회)", () => {
    const { result, rerender, sendUserMessage } = setup(INITIAL_PROPS);
    act(() => result.current.enqueue("큐텍스트"));
    act(() => rerender({ phase: "awaiting_user_message", pending: { type: "ai_conversation", nodeId: "n1" } }));
    expect(sendUserMessage).toHaveBeenCalledTimes(1);
    expect(sendUserMessage).toHaveBeenCalledWith("큐텍스트", "n1");
  });

  it("첫 표면 buttons → 큐 폐기(미전송)", () => {
    const { result, rerender, sendUserMessage } = setup(INITIAL_PROPS);
    act(() => result.current.enqueue("폐기될 텍스트"));
    act(() => rerender({ phase: "awaiting_user_message", pending: { type: "buttons", nodeId: "n1" } }));
    expect(sendUserMessage).not.toHaveBeenCalled();
  });

  it("첫 표면 form → 큐 폐기(미전송)", () => {
    const { result, rerender, sendUserMessage } = setup(INITIAL_PROPS);
    act(() => result.current.enqueue("폐기될 텍스트"));
    act(() => rerender({ phase: "awaiting_user_message", pending: { type: "form", nodeId: "n1" } }));
    expect(sendUserMessage).not.toHaveBeenCalled();
  });

  it("enqueue 중복 → 최신 1건만 flush", () => {
    const { result, rerender, sendUserMessage } = setup(INITIAL_PROPS);
    act(() => result.current.enqueue("첫번째"));
    act(() => result.current.enqueue("두번째"));
    act(() => rerender({ phase: "awaiting_user_message", pending: { type: "ai_conversation", nodeId: "n1" } }));
    expect(sendUserMessage).toHaveBeenCalledTimes(1);
    expect(sendUserMessage).toHaveBeenCalledWith("두번째", "n1");
  });

  it("clearQueue 후엔 awaiting 진입해도 flush 안 됨", () => {
    const { result, rerender, sendUserMessage } = setup(INITIAL_PROPS);
    act(() => result.current.enqueue("x"));
    act(() => result.current.clearQueue());
    act(() => rerender({ phase: "awaiting_user_message", pending: { type: "ai_conversation", nodeId: "n1" } }));
    expect(sendUserMessage).not.toHaveBeenCalled();
  });

  it("세션 없으면 flush 보류(전송 안 함)", () => {
    const { result, rerender, sendUserMessage } = setup(INITIAL_PROPS, false);
    act(() => result.current.enqueue("대기"));
    act(() => rerender({ phase: "awaiting_user_message", pending: { type: "ai_conversation", nodeId: "n1" } }));
    expect(sendUserMessage).not.toHaveBeenCalled();
  });

  it("pending=null 인 awaiting_user_message → flush(텍스트 표면, nodeId 미동봉)", () => {
    // isTextInputSurface(null)=true — ai_conversation 도달 전 과도 상태도 텍스트 표면으로 flush.
    const { result, rerender, sendUserMessage } = setup(INITIAL_PROPS);
    act(() => result.current.enqueue("선행 텍스트"));
    act(() => rerender({ phase: "awaiting_user_message", pending: null }));
    expect(sendUserMessage).toHaveBeenCalledWith("선행 텍스트", undefined);
  });
});
