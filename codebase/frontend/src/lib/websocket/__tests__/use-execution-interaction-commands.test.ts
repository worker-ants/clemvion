import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

const { emitMock, onceMock, toastErrorMock } = vi.hoisted(() => ({
  emitMock: vi.fn(),
  onceMock: vi.fn(),
  toastErrorMock: vi.fn(),
}));

// 연결된 소켓. 끊긴 소켓의 동작은 use-execution-interaction-commands-disconnected.test.ts 가 본다.
vi.mock("../ws-client", () => ({
  getWsClient: () => ({
    emit: emitMock,
    once: onceMock,
    isConnected: () => true,
  }),
}));

vi.mock("sonner", () => ({
  toast: {
    error: toastErrorMock,
  },
}));

// useT 를 결정적으로 (key) => key 로 mock — localize 결과가 곧 i18n 키라
// locale 의존 없이 매핑 동작을 검증한다 (errorCode 없는 기존 테스트는 t 미호출이라 무영향).
vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string) => key,
}));

import type { toast } from "sonner";
import {
  useExecutionInteractionCommands,
  type RetryLastTurnAck,
} from "../use-execution-interaction-commands";
import { useExecutionStore } from "../../stores/execution-store";

describe("useExecutionInteractionCommands", () => {
  beforeEach(() => {
    emitMock.mockReset();
    onceMock.mockReset();
    toastErrorMock.mockReset();
    useExecutionStore.getState().reset();
  });

  it("submitForm emits execution.submit_form with formData", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.submitForm({ name: "John" });
    });
    expect(emitMock).toHaveBeenCalledWith("execution.submit_form", {
      executionId: "exec-1",
      formData: { name: "John" },
    });
  });

  // spec/4-nodes/6-presentation/0-common.md §Rationale (form submission wire
  // format wrap) — submitForm 도 sendMessage 와 동일한 optimistic UI 패턴
  // (presentation_user 임시 turn + AI 응답 대기 스피너). 사용자 보고
  // "form submit 후 0 frame visual feedback" 회귀 차단.
  it("submitForm appends presentation_user item to conversation store + sets waitingAiResponse", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.submitForm({
        inquiryType: "주문 문의",
        contact: "010-1234-5678",
        message: "샘플상품 3 가격 문의합니다.",
      });
    });
    const state = useExecutionStore.getState();
    expect(state.conversationMessages).toHaveLength(1);
    expect(state.conversationMessages[0]).toMatchObject({
      type: "presentation",
      presentation: {
        interactionType: "form_submitted",
        data: {
          inquiryType: "주문 문의",
          contact: "010-1234-5678",
          message: "샘플상품 3 가격 문의합니다.",
        },
      },
      turnIndex: 1,
    });
    expect(state.isWaitingAiResponse).toBe(true);
  });

  it("submitForm uses waitingNodeId's label/type for the optimistic item", () => {
    useExecutionStore.getState().addNodeResult({
      nodeId: "ai-1",
      nodeLabel: "AI Agent",
      nodeType: "ai_agent",
      nodeCategory: "ai",
      status: "waiting_for_input" as never,
      outputData: null,
    });
    useExecutionStore.getState().pauseForForm("ai-1", {
      fields: [{ name: "qty", type: "number" }],
    });

    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.submitForm({ qty: 3 });
    });
    const item = useExecutionStore.getState().conversationMessages[0];
    expect(item.presentation?.nodeLabel).toBe("AI Agent");
    expect(item.presentation?.nodeType).toBe("ai_agent");
  });

  it("submitForm — WS ack 실패 시 isWaitingAiResponse 해제 + toast", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.submitForm({ name: "John" });
    });
    expect(useExecutionStore.getState().isWaitingAiResponse).toBe(true);

    // once handler 호출 → 실패 응답
    const onceCall = onceMock.mock.calls.find(
      ([event]) => event === "execution.form_submitted",
    );
    expect(onceCall).toBeDefined();
    const ackHandler = onceCall![1] as (resp: unknown) => void;
    act(() => {
      ackHandler({ success: false, error: "form rejected" });
    });
    expect(useExecutionStore.getState().isWaitingAiResponse).toBe(false);
    expect(toastErrorMock).toHaveBeenCalledWith("form rejected");
    // optimistic presentation_user 는 유지 (재시도 안내 차원)
    expect(
      useExecutionStore.getState().conversationMessages,
    ).toHaveLength(1);
  });

  it("submitForm — ack success 시 waiting 인디케이터 유지 (다음 ai_message 가 해제)", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.submitForm({ name: "John" });
    });
    const onceCall = onceMock.mock.calls.find(
      ([event]) => event === "execution.form_submitted",
    );
    const ackHandler = onceCall![1] as (resp: unknown) => void;
    act(() => {
      ackHandler({ success: true });
    });
    expect(useExecutionStore.getState().isWaitingAiResponse).toBe(true);
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  // CLE-NODE-SOP-CARD 「응답」 — SOP 확인 카드 응답도 `submit_form` 으로 보낸다. 서버는 응답을 버튼 문구
  // (확정 · 취소 · 수정)의 사용자 턴으로 남기므로 화면에도 폼 제출 항목 대신 그 문구의 사용자 메시지를 넣는다.
  it("submitForm — optimisticUserText 를 주면 폼 제출 항목 대신 그 문구의 사용자 메시지를 넣는다", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    const formData = {
      decision: "confirm",
      caseId: "case-1",
      actionId: "act-1",
      version: 1,
    };
    let sent = false;
    act(() => {
      sent = result.current.submitForm(formData, { optimisticUserText: "확정" });
    });
    expect(sent).toBe(true);
    const state = useExecutionStore.getState();
    expect(state.conversationMessages).toHaveLength(1);
    expect(state.conversationMessages[0]).toMatchObject({
      type: "user",
      content: "확정",
      turnIndex: 1,
      // 서버는 카드 응답에 `execution.user_message` 를 보내지 않는다. 저장된 대화의 같은 턴과 짝지을
      // 때까지 낙관적 항목으로 두고, 글이 달라도 짝지을 수 있게 카드 응답이라고 표시한다.
      optimisticPending: true,
      viaCard: true,
    });
    expect(state.conversationMessages[0].presentation).toBeUndefined();
    expect(state.isWaitingAiResponse).toBe(true);
    expect(emitMock).toHaveBeenCalledWith("execution.submit_form", {
      executionId: "exec-1",
      formData,
    });
  });

  it.each([
    {
      name: "주입된 메시지는 세지 않는다",
      items: [
        { type: "user" as const, content: "주입", turnIndex: 1, isInjected: true },
        { type: "user" as const, content: "첫 질문", turnIndex: 1 },
      ],
      turn: 2,
    },
    {
      name: "앞 메시지가 지워진 대화는 남은 번호에 이어서 센다",
      items: [
        { type: "user" as const, content: "넷째 질문", turnIndex: 4 },
        { type: "assistant" as const, content: "넷째 답", turnIndex: 4 },
      ],
      turn: 5,
    },
  ])("sendMessage 의 turnIndex — $name", ({ items, turn }) => {
    useExecutionStore.getState().setConversationMessages(items, null);
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.sendMessage("node-1", "다음 질문");
    });
    expect(
      useExecutionStore.getState().conversationMessages.at(-1),
    ).toMatchObject({ content: "다음 질문", turnIndex: turn });
  });

  // 폼 제출 항목은 user · presentation 을 함께 세고, 사용자 메시지로 넣는 카드 응답은 sendMessage 와 같은
  // `nextCustomerTurn` 을 쓴다. 앞선 폼 제출 항목이 하나 있으면 두 기준의 값이 갈린다.
  it("submitForm — optimisticUserText 항목의 turnIndex 에 폼 제출 항목은 세지 않는다", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.submitForm({ name: "A" });
    });
    act(() => {
      result.current.submitForm(
        { decision: "confirm", caseId: "case-1", actionId: "act-1", version: 1 },
        { optimisticUserText: "확정" },
      );
    });
    act(() => {
      result.current.submitForm({ name: "B" });
    });
    expect(
      useExecutionStore
        .getState()
        .conversationMessages.map((m) => [m.type, m.turnIndex]),
    ).toEqual([
      ["presentation", 1],
      ["user", 1],
      ["presentation", 3],
    ]);
  });

  it("clickButton emits execution.click_button with buttonId", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.clickButton("btn-a");
    });
    expect(emitMock).toHaveBeenCalledWith("execution.click_button", {
      executionId: "exec-1",
      buttonId: "btn-a",
    });
  });

  it("clickContinue emits __continue__ sentinel", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.clickContinue();
    });
    expect(emitMock).toHaveBeenCalledWith("execution.click_button", {
      executionId: "exec-1",
      buttonId: "__continue__",
    });
  });

  it("sendMessage appends user item to conversation store and emits event", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.sendMessage("node-1", "Hello");
    });
    const state = useExecutionStore.getState();
    expect(state.conversationMessages).toHaveLength(1);
    expect(state.conversationMessages[0]).toMatchObject({
      type: "user",
      content: "Hello",
      turnIndex: 1,
      // 로컬 optimistic 버블은 optimisticPending 플래그를 단다 — 후속
      // execution.user_message echo 가 이 버블과 reconcile (중복 append 방지).
      optimisticPending: true,
    });
    expect(state.isWaitingAiResponse).toBe(true);
    expect(emitMock).toHaveBeenCalledWith("execution.submit_message", {
      executionId: "exec-1",
      nodeId: "node-1",
      message: "Hello",
    });
  });

  it("sendMessage increments turnIndex across successive user messages", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.sendMessage("node-1", "First");
    });
    // Simulate an AI assistant response arriving between turns so the count
    // mirrors a real multi-turn conversation.
    act(() => {
      useExecutionStore.getState().addConversationMessage({
        type: "assistant",
        content: "Hi",
        turnIndex: 1,
      });
      result.current.sendMessage("node-1", "Second");
    });
    const userTurns = useExecutionStore
      .getState()
      .conversationMessages.filter((m) => m.type === "user")
      .map((m) => m.turnIndex);
    expect(userTurns).toEqual([1, 2]);
  });

  it("endConversation emits execution.end_conversation", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.endConversation("node-1");
    });
    expect(emitMock).toHaveBeenCalledWith("execution.end_conversation", {
      executionId: "exec-1",
      nodeId: "node-1",
    });
  });

  it("sendMessage releases isWaitingAiResponse and toasts on ack failure", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.sendMessage("node-1", "Hello");
    });
    expect(useExecutionStore.getState().isWaitingAiResponse).toBe(true);
    // Replay the ack listener with a failure payload (gateway returns this
    // when continueAiConversation throws — e.g. no pending continuation).
    expect(onceMock).toHaveBeenCalledWith(
      "execution.submit_message.ack",
      expect.any(Function),
    );
    const ackHandler = onceMock.mock.calls[0][1] as (
      ...args: unknown[]
    ) => void;
    act(() => {
      ackHandler({
        success: false,
        error: "No pending continuation for execution: exec-1",
      });
    });
    expect(useExecutionStore.getState().isWaitingAiResponse).toBe(false);
    expect(toastErrorMock).toHaveBeenCalledWith(
      "No pending continuation for execution: exec-1",
    );
  });

  it("sendMessage keeps waiting state when ack reports success", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.sendMessage("node-1", "Hello");
    });
    const ackHandler = onceMock.mock.calls[0][1] as (
      ...args: unknown[]
    ) => void;
    act(() => {
      ackHandler({ success: true });
    });
    // Successful ack does not clear the waiting flag — the AI_MESSAGE event
    // (handled elsewhere) is what resolves the conversation turn.
    expect(useExecutionStore.getState().isWaitingAiResponse).toBe(true);
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  // I#7 (SUMMARY) — submitForm 중복 호출 시 once listener 등록 검증
  it("submitForm 중복 호출 시 each call 에서 once listener 등록 (중복 submit 방어)", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.submitForm({ a: 1 });
      result.current.submitForm({ b: 2 });
    });
    // 각 submitForm 마다 once listener 를 execution.form_submitted 에 등록해야 함.
    const onceRegistrations = onceMock.mock.calls.filter(
      ([event]) => event === "execution.form_submitted",
    );
    expect(onceRegistrations).toHaveLength(2);
  });

  // I#8 (SUMMARY) — presentation 혼합 시 turnIndex 검증
  it("submitForm 과 sendMessage 혼합 시 turnIndex 가 user+presentation 기준으로 증가", () => {
    // 순서: submitForm(1) → presentation(1), sendMessage → user(1), submitForm(2) → presentation(3)
    // submitForm 의 turnIndex 는 conversationMessages 에서 user+presentation 을 카운트.
    // sendMessage 의 turnIndex 는 user 만 카운트.
    // submitForm(1) 시점: user+presentation=0 → turnIndex=1
    // sendMessage 시점: user=0 → turnIndex=1
    // submitForm(2) 시점: messages=[pres(1), user(1)] → user+presentation=2 → turnIndex=3
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.submitForm({ x: 1 });
      result.current.sendMessage("node-1", "hello");
      result.current.submitForm({ x: 2 });
    });
    const msgs = useExecutionStore.getState().conversationMessages;
    const presentations = msgs.filter((m) => m.type === "presentation");
    const users = msgs.filter((m) => m.type === "user");
    // presentation[0]: submitForm(1) 시점 user+presentation=0 → turnIndex=1
    expect(presentations[0].turnIndex).toBe(1);
    // presentation[1]: submitForm(2) 시점 user+presentation=2 → turnIndex=3
    expect(presentations[1].turnIndex).toBe(3);
    // user[0]: sendMessage 시점 user=0 → turnIndex=1
    expect(users[0].turnIndex).toBe(1);
  });

  // I#9 (SUMMARY) — Unknown error fallback toast 검증
  it("submitForm ack — error 필드 없이 success:false 오면 'Unknown error' fallback toast", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands("exec-1"),
    );
    act(() => {
      result.current.submitForm({ name: "John" });
    });
    const onceCall = onceMock.mock.calls.find(
      ([event]) => event === "execution.form_submitted",
    );
    expect(onceCall).toBeDefined();
    const ackHandler = onceCall![1] as (resp: unknown) => void;
    act(() => {
      // error 필드 없이 success:false — emitAndAwaitAckEvent 의 `error ?? "Unknown error"` fallback
      ackHandler({ success: false });
    });
    expect(toastErrorMock).toHaveBeenCalledWith("Unknown error");
  });

  it("no-ops when executionId is null", () => {
    const { result } = renderHook(() =>
      useExecutionInteractionCommands(null),
    );
    act(() => {
      result.current.submitForm({});
      result.current.clickButton("a");
      result.current.clickContinue();
      result.current.sendMessage("n", "m");
      result.current.endConversation("n");
    });
    expect(emitMock).not.toHaveBeenCalled();
  });

  // A-1 §7.5.2 — continuation ack 의 평면 errorCode → localized 메시지 매핑
  describe("continuation ack errorCode localization (§7.5.2)", () => {
    function failSubmitForm(ack: Record<string, unknown>) {
      const { result } = renderHook(() =>
        useExecutionInteractionCommands("exec-1"),
      );
      act(() => {
        result.current.submitForm({ name: "x" });
      });
      const onceCall = onceMock.mock.calls.find(
        ([event]) => event === "execution.form_submitted",
      );
      const ackHandler = onceCall![1] as (resp: unknown) => void;
      act(() => {
        ackHandler({ success: false, ...ack });
      });
    }

    it("매핑된 errorCode 는 localized i18n 키로 toast (backend 영문 message 대신)", () => {
      failSubmitForm({
        error: "Form submission failed",
        errorCode: "EXECUTION_INTERNAL_ERROR",
      });
      expect(toastErrorMock).toHaveBeenCalledWith(
        "executions.interactionError.internalError",
      );
    });

    it("INVALID_EXECUTION_STATE → invalidState 키", () => {
      failSubmitForm({
        error: "Execution is not waiting for input.",
        errorCode: "INVALID_EXECUTION_STATE",
      });
      expect(toastErrorMock).toHaveBeenCalledWith(
        "executions.interactionError.invalidState",
      );
    });

    it("매핑 없는 errorCode 는 backend 의 영문 error 문자열로 fallback", () => {
      failSubmitForm({ error: "some backend message", errorCode: "UNMAPPED" });
      expect(toastErrorMock).toHaveBeenCalledWith("some backend message");
    });

    it("sendMessage 의 EXECUTION_MESSAGE_TOO_LONG → messageTooLong 키", () => {
      const { result } = renderHook(() =>
        useExecutionInteractionCommands("exec-1"),
      );
      act(() => {
        result.current.sendMessage("node-1", "x".repeat(20));
      });
      const ackHandler = onceMock.mock.calls[0][1] as (
        ...args: unknown[]
      ) => void;
      act(() => {
        ackHandler({
          success: false,
          error: "Message exceeds the maximum allowed length.",
          errorCode: "EXECUTION_MESSAGE_TOO_LONG",
        });
      });
      expect(toastErrorMock).toHaveBeenCalledWith(
        "executions.interactionError.messageTooLong",
      );
    });
  });

  // I-12 — clickButton / endConversation localization path (§7.5.2)
  describe("clickButton errorCode localization (§7.5.2, I-12)", () => {
    function failClickButton(ack: Record<string, unknown>) {
      const { result } = renderHook(() =>
        useExecutionInteractionCommands("exec-1"),
      );
      act(() => {
        result.current.clickButton("btn-x");
      });
      const onceCall = onceMock.mock.calls.find(
        ([event]) => event === "execution.click_button.ack",
      );
      const ackHandler = onceCall![1] as (resp: unknown) => void;
      act(() => {
        ackHandler({ success: false, ...ack });
      });
    }

    it("clickButton: INVALID_EXECUTION_STATE → invalidState i18n 키", () => {
      failClickButton({
        error: "Execution is not waiting for input.",
        errorCode: "INVALID_EXECUTION_STATE",
      });
      expect(toastErrorMock).toHaveBeenCalledWith(
        "executions.interactionError.invalidState",
      );
    });

    it("clickButton: EXECUTION_INTERNAL_ERROR → internalError i18n 키", () => {
      failClickButton({
        error: "Button click failed",
        errorCode: "EXECUTION_INTERNAL_ERROR",
      });
      expect(toastErrorMock).toHaveBeenCalledWith(
        "executions.interactionError.internalError",
      );
    });

    it("clickButton: 매핑 없는 errorCode 는 backend 영문 error 로 fallback", () => {
      failClickButton({ error: "some error", errorCode: "UNMAPPED_CODE" });
      expect(toastErrorMock).toHaveBeenCalledWith("some error");
    });
  });

  // I-11/I-13 — endConversation localization path (§7.5.2)
  describe("endConversation errorCode localization (§7.5.2, I-11/I-13)", () => {
    function failEndConversation(ack: Record<string, unknown>) {
      const { result } = renderHook(() =>
        useExecutionInteractionCommands("exec-1"),
      );
      act(() => {
        result.current.endConversation("node-1");
      });
      const onceCall = onceMock.mock.calls.find(
        ([event]) => event === "execution.end_conversation.ack",
      );
      const ackHandler = onceCall![1] as (resp: unknown) => void;
      act(() => {
        ackHandler({ success: false, ...ack });
      });
    }

    it("endConversation: EXECUTION_INTERNAL_ERROR → internalError i18n 키", () => {
      failEndConversation({
        error: "End conversation failed",
        errorCode: "EXECUTION_INTERNAL_ERROR",
      });
      expect(toastErrorMock).toHaveBeenCalledWith(
        "executions.interactionError.internalError",
      );
    });

    it("endConversation: INVALID_EXECUTION_STATE → invalidState i18n 키", () => {
      failEndConversation({
        error: "Execution is not waiting for input.",
        errorCode: "INVALID_EXECUTION_STATE",
      });
      expect(toastErrorMock).toHaveBeenCalledWith(
        "executions.interactionError.invalidState",
      );
    });

    it("endConversation: 매핑 없는 errorCode 는 backend 영문 error 로 fallback", () => {
      failEndConversation({ error: "some error", errorCode: "UNMAPPED_CODE" });
      expect(toastErrorMock).toHaveBeenCalledWith("some error");
    });
  });

  // CT-S11 — SUMMARY#6: retryLastTurn WS command tests
  describe("retryLastTurn", () => {
    it("emits execution.retry_last_turn with executionId and nodeExecutionId", () => {
      const { result } = renderHook(() =>
        useExecutionInteractionCommands("exec-1"),
      );
      act(() => {
        result.current.retryLastTurn("node-exec-123");
      });
      expect(emitMock).toHaveBeenCalledWith("execution.retry_last_turn", {
        executionId: "exec-1",
        nodeExecutionId: "node-exec-123",
      });
    });

    // CLE-API-WS-EVENTS 「마지막 턴 재시도」 — retry 실패 ack 는 재개 명령 넷의 평면 `error: string` 과 달리
    // 중첩 `error: { code, message }` 다. 이 객체가 토스트에 그대로 넘어가면 sonner 가
    // React 자식으로 렌더하다 "Objects are not valid as a React child" 로 깨진다(CLE-T-4BJ3KR).
    function failRetryLastTurn(ack: Record<string, unknown>) {
      const { result } = renderHook(() =>
        useExecutionInteractionCommands("exec-1"),
      );
      act(() => {
        result.current.retryLastTurn("node-exec-abc");
      });
      expect(useExecutionStore.getState().isWaitingAiResponse).toBe(true);
      const onceCall = onceMock.mock.calls.find(
        ([event]) => event === "execution.retry_last_turn.ack",
      );
      const ackHandler = onceCall![1] as (resp: unknown) => void;
      act(() => {
        ackHandler({
          success: false,
          executionId: "exec-1",
          nodeExecutionId: "node-exec-abc",
          resumed: false,
          ...ack,
        });
      });
    }

    function onlyToastArg(): unknown {
      expect(toastErrorMock).toHaveBeenCalledTimes(1);
      return toastErrorMock.mock.calls[0][0];
    }

    // 마지막 턴 재시도 표의 코드 전부. 백엔드 message 는 게이트웨이(`handleRetryLastTurn`)와
    // `RetryLastTurnError` 의 고정 문자열이다.
    it.each([
      ["UNAUTHENTICATED", "Not authenticated", "systemErrorRetryFailedUnauthenticated"],
      ["NOT_FOUND", "Execution not found", "systemErrorRetryFailedExecutionNotFound"],
      ["RETRY_STATE_NOT_FOUND", "Retry state not found or expired.", "systemErrorRetryFailedStateExpired"],
      ["NODE_NOT_RETRYABLE", "This node cannot be retried.", "systemErrorRetryFailedNodeNotRetryable"],
      ["RETRY_TOO_EARLY", "Retry requested before the retry-after window elapsed.", "systemErrorRetryFailedTooEarly"],
      // InvalidExecutionStateError 의 고정 message 는 재개 명령용 문장이라 재시도에는 맞지 않는다.
      ["INVALID_EXECUTION_STATE", "Execution is not waiting for input.", "systemErrorRetryFailedInvalidState"],
      ["INTERNAL_ERROR", "Retry could not be queued. Please try again.", "systemErrorRetryFailedInternal"],
    ])(
      "중첩 error.code %s 는 지역화 문자열로 토스트하고 스피너를 해제한다",
      (code, message, keySuffix) => {
        failRetryLastTurn({ error: { code, message } });
        const arg = onlyToastArg();
        expect(typeof arg).toBe("string");
        expect(arg).toBe(`editor.conversation.${keySuffix}`);
        expect(useExecutionStore.getState().isWaitingAiResponse).toBe(false);
      },
    );

    it("매핑 없는 error.code 는 백엔드 error.message 로 떨어진다", () => {
      failRetryLastTurn({
        error: { code: "SOME_FUTURE_CODE", message: "Retry failed" },
      });
      expect(onlyToastArg()).toBe("Retry failed");
    });

    it.each([
      ["error 없음", {}],
      ["error null", { error: null }],
      ["빈 message", { error: { code: "SOME_FUTURE_CODE", message: "  " } }],
      ["code · message 가 문자열이 아님", { error: { code: 42, message: { nested: true } } }],
      ["옛 평면 문자열 error", { error: "RETRY_TOO_EARLY" }],
    ])(
      "%s 이면 일반 실패 문구로 떨어지고 객체를 넘기지 않는다",
      (_label, ack) => {
        failRetryLastTurn(ack);
        expect(onlyToastArg()).toBe("editor.conversation.systemErrorRetryFailed");
        expect(useExecutionStore.getState().isWaitingAiResponse).toBe(false);
      },
    );

    it("성공 ack 는 토스트를 띄우지 않고 새 턴이 올 때까지 스피너를 둔다", () => {
      const { result } = renderHook(() =>
        useExecutionInteractionCommands("exec-1"),
      );
      act(() => {
        result.current.retryLastTurn("node-exec-abc");
      });
      const ackHandler = onceMock.mock.calls[0][1] as (resp: unknown) => void;
      act(() => {
        ackHandler({
          success: true,
          executionId: "exec-1",
          nodeExecutionId: "node-exec-abc",
          resumed: true,
        });
      });
      expect(toastErrorMock).not.toHaveBeenCalled();
      expect(useExecutionStore.getState().isWaitingAiResponse).toBe(true);
    });

    // 타입 수준 회귀 방지. vitest 는 타입을 지우므로 이 검사는 `tsconfig.typecheck.json`
    // ratchet(`run-test.sh build` · CI frontend-checks)이 본다. `RetryLastTurnAck.error` 를
    // 다시 `string` 으로 선언하면 아래 지시문이 쓰이지 않아 TS2578 이 늘어 ratchet 이 실패한다.
    it("retry ack 의 error 는 토스트 인자 자리에 넣으면 타입 오류다", () => {
      const ack: RetryLastTurnAck = {
        success: false,
        error: { code: "RETRY_TOO_EARLY", message: "m" },
      };
      // @ts-expect-error 중첩 error 객체는 toast.error 의 인자 타입(ReactNode)이 아니다.
      const toastArg: Parameters<typeof toast.error>[0] = ack.error;
      expect(toastArg).toEqual({ code: "RETRY_TOO_EARLY", message: "m" });
    });

    // CLE-T-GKVH1B — 성공 ack 뒤 실행은 재시도 턴이 끝날 때까지 failed 라서 폴링 대체 경로가
    // 이 표시를 보고 폴링을 다시 켠다.
    describe("성공 ack 뒤 재시도 대기 표시", () => {
      function ackRetry(ack: Record<string, unknown>) {
        const ackHandler = onceMock.mock.calls.find(
          ([event]) => event === "execution.retry_last_turn.ack",
        )![1] as (resp: unknown) => void;
        act(() => {
          ackHandler(ack);
        });
      }

      beforeEach(() => {
        useExecutionStore.getState().startExecution("exec-1");
        useExecutionStore.getState().failExecution("LLM 429");
      });

      it("성공 ack 면 재시도한 노드 실행 ID 를 store 에 남긴다", () => {
        const { result } = renderHook(() =>
          useExecutionInteractionCommands("exec-1"),
        );
        act(() => {
          result.current.retryLastTurn("node-exec-abc");
        });
        ackRetry({
          success: true,
          executionId: "exec-1",
          nodeExecutionId: "node-exec-abc",
          resumed: true,
        });
        expect(useExecutionStore.getState().pendingLastTurnRetry).toEqual({
          nodeExecutionId: "node-exec-abc",
        });
      });

      it("실패 ack 면 남기지 않는다", () => {
        const { result } = renderHook(() =>
          useExecutionInteractionCommands("exec-1"),
        );
        act(() => {
          result.current.retryLastTurn("node-exec-abc");
        });
        ackRetry({
          success: false,
          error: { code: "RETRY_TOO_EARLY", message: "m" },
        });
        expect(useExecutionStore.getState().pendingLastTurnRetry).toBeNull();
      });

      it("ack 전에 store 가 다른 실행으로 바뀌었으면 남기지 않는다", () => {
        const { result } = renderHook(() =>
          useExecutionInteractionCommands("exec-1"),
        );
        act(() => {
          result.current.retryLastTurn("node-exec-abc");
        });
        act(() => {
          useExecutionStore.getState().startExecution("exec-2");
          useExecutionStore.getState().failExecution("other");
        });
        ackRetry({ success: true, nodeExecutionId: "node-exec-abc" });
        expect(useExecutionStore.getState().pendingLastTurnRetry).toBeNull();
      });
    });

    it("no-ops when executionId is null", () => {
      const { result } = renderHook(() =>
        useExecutionInteractionCommands(null),
      );
      act(() => {
        result.current.retryLastTurn("node-exec-xyz");
      });
      expect(emitMock).not.toHaveBeenCalled();
      expect(useExecutionStore.getState().isWaitingAiResponse).toBe(false);
    });
  });
});
