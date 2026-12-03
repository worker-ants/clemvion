import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const toastInfo = vi.hoisted(() => vi.fn());
const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({
  toast: { info: toastInfo, error: toastError, success: vi.fn() },
}));

import {
  applyAutoResumeEvent,
  applyConfigFallbackEvent,
  handleSseEvent,
  hydrateMessage,
  summarizePlanState,
  useAssistantStore,
  type AssistantDisplayMessage,
  type AssistantPlanCard,
} from "../assistant-store";
import type {
  AssistantMessageData,
  AssistantSseEvent,
} from "@/lib/api/assistant";
import { AssistantStreamError, assistantApi } from "@/lib/api/assistant";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useExecutionStore } from "@/lib/stores/execution-store";

/**
 * `handleSseEvent` 의 done 분기는 "이번 턴이 어떤 형태로 끝났는가" 를 보고
 * 사용자에게 보여줄 systemHint 를 결정한다. 시나리오별 우선순위:
 *   error > stalled > planApprove > completed.
 *
 * 본 spec 은 새로 추가된 plan-only systemHint 분기를 중심으로 검증한다 —
 * propose_plan 직후 LLM 이 prose 를 생략하는 새 규약을 클라이언트가 받아
 * "계획대로 진행해 주세요." 안내를 자동 주입해야 한다.
 */

const ASSISTANT_ID = "asst-1";

function makePlan(overrides: Partial<AssistantPlanCard> = {}): AssistantPlanCard {
  return {
    messageId: ASSISTANT_ID,
    planId: "plan-1",
    title: "주문 취소 플로우",
    summary: "",
    steps: [
      {
        id: "s1",
        action: "add_node",
        description: "HTTP 노드 추가",
        status: "pending",
      },
      {
        id: "s2",
        action: "add_edge",
        description: "trigger → HTTP 연결",
        status: "pending",
      },
    ],
    openQuestions: undefined,
    approved: false,
    ...overrides,
  };
}

function seedAssistant(overrides: Partial<AssistantDisplayMessage> = {}) {
  const baseMessage: AssistantDisplayMessage = {
    id: ASSISTANT_ID,
    role: "assistant",
    content: "",
    toolCalls: [],
    plan: null,
    streaming: true,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
  useAssistantStore.setState({ messages: [baseMessage] });
}

const doneEvent: AssistantSseEvent = {
  event: "done",
  data: { finishReason: "stop" },
};

describe("assistant-store", () => {
  beforeEach(() => {
    useAssistantStore.setState({
      messages: [],
      isStreaming: false,
      streamingMessageId: null,
      error: null,
      abortController: null,
    });
    useLocaleStore.setState({ locale: "ko" });
  });

  describe("error event", () => {
    // REQ-ASSIST-005: 스토어는 영문 폴백 문구를 만들지 않는다. 서버 message 가 비면
    // 빈 문자열로 두고 에러 버블이 사전 문구(assistant.errorUnknown)로 채운다.
    it("keeps an empty message instead of an English fallback when the server sends none", () => {
      seedAssistant();
      handleSseEvent(
        useAssistantStore.setState,
        useAssistantStore.getState,
        ASSISTANT_ID,
        {
          event: "error",
          data: { code: "LLM_SOMETHING_NEW", message: "" },
        } as AssistantSseEvent,
      );
      const msg = useAssistantStore.getState().messages[0];
      expect(msg.error).toEqual({ code: "LLM_SOMETHING_NEW", message: "" });
      expect(msg.streaming).toBe(false);
    });
  });

  describe("done event → systemHint injection", () => {
    it("does NOT inject any hint on a plan-only turn (plan card's '계획대로 진행' button covers the UX)", () => {
      // 2026-04-23 UX 피드백: plan card 가 렌더되면 이미 "계획대로 진행" 버튼이
      // 표시되므로 같은 메시지를 다시 info hint 로 띄우는 것은 중복.
      seedAssistant({ plan: makePlan() });

      handleSseEvent(
        useAssistantStore.setState,
        useAssistantStore.getState,
        ASSISTANT_ID,
        doneEvent,
      );

      const msg = useAssistantStore.getState().messages[0];
      expect(msg.systemHint).toBeUndefined();
      expect(msg.streaming).toBe(false);
    });

    it("does NOT inject any hint when the plan is already approved (plan-only hint was removed in 2026-04-23)", () => {
      // approved=true + 모든 step pending → stalled hint 가 우선 발동.
      seedAssistant({ plan: makePlan({ approved: true }) });

      handleSseEvent(
        useAssistantStore.setState,
        useAssistantStore.getState,
        ASSISTANT_ID,
        doneEvent,
      );

      const msg = useAssistantStore.getState().messages[0];
      expect(msg.systemHint?.kind).toBe("info");
      expect(msg.systemHint?.text).toContain("이어서 진행해줘");
    });

    it("emits the success hint when all actionable steps are done and openQuestions is empty", () => {
      seedAssistant({
        plan: makePlan({
          approved: true,
          steps: [
            {
              id: "s1",
              action: "add_node",
              description: "HTTP 노드 추가",
              status: "done",
            },
            {
              id: "s2",
              action: "add_edge",
              description: "trigger → HTTP 연결",
              status: "done",
            },
          ],
        }),
      });

      handleSseEvent(
        useAssistantStore.setState,
        useAssistantStore.getState,
        ASSISTANT_ID,
        doneEvent,
      );

      const msg = useAssistantStore.getState().messages[0];
      expect(msg.systemHint?.kind).toBe("success");
      expect(msg.systemHint?.text).toContain("작업을 완료했어요");
    });

    it("does NOT inject any hint when the plan still has openQuestions (plan card shows answer-input guidance instead)", () => {
      // openQuestions 가 있으면 plan card 안에 "답변을 입력창에 적어 보내
      // 주세요." 가 이미 노출되므로 systemHint 까지 띄우면 두 메시지가 충돌.
      seedAssistant({
        plan: makePlan({
          openQuestions: ["환불 여부를 어떻게 결정할까요?"],
        }),
      });

      handleSseEvent(
        useAssistantStore.setState,
        useAssistantStore.getState,
        ASSISTANT_ID,
        doneEvent,
      );

      const msg = useAssistantStore.getState().messages[0];
      expect(msg.systemHint).toBeUndefined();
    });

    it("does NOT inject any hint when the message already carries an error (error bubble takes precedence)", () => {
      seedAssistant({
        plan: makePlan(),
        error: { code: "ASSISTANT_TOO_MANY_TOOL_CALLS", message: "budget" },
      });

      handleSseEvent(
        useAssistantStore.setState,
        useAssistantStore.getState,
        ASSISTANT_ID,
        doneEvent,
      );

      const msg = useAssistantStore.getState().messages[0];
      expect(msg.systemHint).toBeUndefined();
    });
  });

  // REQ-ASSIST-009: 지정한 모델 설정이 삭제됐거나 워크스페이스 밖이라 서버가
  // 워크스페이스 기본 설정으로 대신하면 `config_fallback` 이벤트가 온다. 토스트로
  // 알리고 선택 값을 비워 다음 턴부터 없는 id 를 보내지 않는다.
  describe("applyConfigFallbackEvent", () => {
    const fallbackEvent: Extract<
      AssistantSseEvent,
      { event: "config_fallback" }
    > = {
      event: "config_fallback",
      data: {
        requestedConfigId: "cfg-deleted",
        configId: "cfg-default",
        configName: "Workspace GPT",
      },
    };

    beforeEach(() => toastInfo.mockClear());

    it("clears the selected config and shows a localized toast", () => {
      useAssistantStore.setState({ llmConfigId: "cfg-deleted" });

      applyConfigFallbackEvent(useAssistantStore.setState, fallbackEvent);

      expect(useAssistantStore.getState().llmConfigId).toBeNull();
      expect(toastInfo).toHaveBeenCalledTimes(1);
      expect(toastInfo.mock.calls[0][0]).toBe(
        "선택한 모델 설정을 찾지 못해 워크스페이스 기본 설정(Workspace GPT)으로 답해요.",
      );
    });

    it("uses the English dictionary when the locale is en", () => {
      useLocaleStore.setState({ locale: "en" });

      applyConfigFallbackEvent(useAssistantStore.setState, fallbackEvent);

      expect(toastInfo.mock.calls[0][0]).toBe(
        "The selected model config wasn't found, so the workspace default (Workspace GPT) will answer.",
      );
    });

    it("leaves the chat messages untouched", () => {
      seedAssistant({ content: "partial" });
      const before = useAssistantStore.getState().messages;

      applyConfigFallbackEvent(useAssistantStore.setState, fallbackEvent);

      expect(useAssistantStore.getState().messages).toBe(before);
    });
  });

  // 실패 토스트는 영어 하드코딩이 아니라 현재 로케일의 사전 문구로 띄운다
  // (CLE-UI-I18N).
  describe("failure toasts", () => {
    beforeEach(() => {
      toastError.mockClear();
      vi.spyOn(console, "error").mockImplementation(() => {});
      useAssistantStore.setState({
        currentWorkflowId: "wf-1",
        sessionId: null,
        llmConfigId: null,
      });
      // 스트림이 끝난 뒤 세션 목록을 다시 읽는다. 네트워크로 나가지 않게 막는다.
      vi.spyOn(assistantApi, "listSessions").mockResolvedValue([]);
    });

    afterEach(() => vi.restoreAllMocks());

    it.each([
      ["ko", "새 대화를 시작하지 못했어요. 잠시 후 다시 시도해 주세요."],
      ["en", "Couldn't start a new conversation. Try again in a moment."],
    ] as const)(
      "shows the %s session-create failure toast",
      async (locale, expected) => {
        useLocaleStore.setState({ locale });
        vi.spyOn(assistantApi, "createSession").mockRejectedValue(
          new Error("boom"),
        );

        await useAssistantStore.getState().newSession();

        expect(toastError).toHaveBeenCalledTimes(1);
        expect(toastError.mock.calls[0][0]).toBe(expected);
      },
    );

    it.each([
      ["ko", "응답을 받지 못했어요. 같은 메시지를 다시 보내 주세요."],
      ["en", "Couldn't get a response. Send your message again."],
    ] as const)(
      "shows the %s stream failure toast",
      async (locale, expected) => {
        useLocaleStore.setState({ locale });
        useAssistantStore.setState({ sessionId: "sess-1" });
        vi.spyOn(assistantApi, "streamMessage").mockRejectedValue(
          new Error("network down"),
        );

        await useAssistantStore.getState().sendMessage("hello", {
          nodes: [],
          edges: [],
        } as never);

        expect(useAssistantStore.getState().error).toBe(
          "ASSISTANT_STREAM_FAILED",
        );
        expect(toastError).toHaveBeenCalledTimes(1);
        expect(toastError.mock.calls[0][0]).toBe(expected);
      },
    );
  });

  // [어시스턴트 에러 처리](CLE-WF-ASSIST-ERROR) `ASSISTANT_SESSION_NOT_FOUND` —
  // 세션 만료 안내를 띄우고 새 세션을 만든다. 보낸 글은 입력창에 되돌리고
  // 자동으로 다시 보내지 않는다.
  describe("session expired (ASSISTANT_SESSION_NOT_FOUND)", () => {
    beforeEach(() => {
      toastInfo.mockClear();
      toastError.mockClear();
      vi.spyOn(console, "error").mockImplementation(() => {});
      vi.spyOn(console, "warn").mockImplementation(() => {});
      useAssistantStore.setState({
        currentWorkflowId: "wf-1",
        sessionId: "sess-gone",
        sessionTitle: "옛 대화",
        llmConfigId: "cfg-1",
        draftToRestore: null,
        messages: [
          {
            id: "m-old",
            role: "assistant",
            content: "이전 답변",
            toolCalls: [],
            plan: null,
            streaming: false,
            createdAt: "2026-12-01T00:00:00.000Z",
          },
        ],
      });
      vi.spyOn(assistantApi, "listSessions").mockResolvedValue([]);
    });

    afterEach(() => vi.restoreAllMocks());

    it.each([
      ["ko", "세션이 만료되었어요. 새 대화를 시작할게요."],
      ["en", "Your session has expired. Starting a new conversation."],
    ] as const)(
      "shows the %s expiry notice, starts a new session and restores the draft",
      async (locale, expected) => {
        useLocaleStore.setState({ locale });
        const stream = vi
          .spyOn(assistantApi, "streamMessage")
          .mockRejectedValue(
            new AssistantStreamError(404, "ASSISTANT_SESSION_NOT_FOUND"),
          );
        const create = vi
          .spyOn(assistantApi, "createSession")
          .mockResolvedValue({ id: "sess-new", title: "새 대화" } as never);

        await useAssistantStore.getState().sendMessage("hello", {
          nodes: [],
          edges: [],
        } as never);

        const state = useAssistantStore.getState();
        expect(toastInfo).toHaveBeenCalledTimes(1);
        expect(toastInfo.mock.calls[0][0]).toBe(expected);
        expect(toastError).not.toHaveBeenCalled();
        expect(create).toHaveBeenCalledTimes(1);
        expect(create).toHaveBeenCalledWith({
          workflowId: "wf-1",
          llmConfigId: "cfg-1",
        });
        expect(state.sessionId).toBe("sess-new");
        expect(state.messages).toEqual([]);
        expect(state.error).toBeNull();
        expect(state.isStreaming).toBe(false);
        expect(state.draftToRestore).toBe("hello");
        // 자동으로 다시 보내지 않는다.
        expect(stream).toHaveBeenCalledTimes(1);
      },
    );

    it("다른 404 나 코드 없는 실패는 기존 응답 실패 안내를 쓴다", async () => {
      vi.spyOn(assistantApi, "streamMessage").mockRejectedValue(
        new AssistantStreamError(404, "WORKFLOW_NOT_FOUND"),
      );
      const create = vi.spyOn(assistantApi, "createSession");

      await useAssistantStore.getState().sendMessage("hello", {
        nodes: [],
        edges: [],
      } as never);

      expect(create).not.toHaveBeenCalled();
      expect(useAssistantStore.getState().error).toBe("ASSISTANT_STREAM_FAILED");
      expect(useAssistantStore.getState().sessionId).toBe("sess-gone");
      expect(useAssistantStore.getState().draftToRestore).toBeNull();
      expect(toastError).toHaveBeenCalledTimes(1);
    });

    it("새 세션을 만들지 못하면 세션을 비우고 생성 실패 안내를 띄운다", async () => {
      vi.spyOn(assistantApi, "streamMessage").mockRejectedValue(
        new AssistantStreamError(404, "ASSISTANT_SESSION_NOT_FOUND"),
      );
      vi.spyOn(assistantApi, "createSession").mockRejectedValue(
        new Error("boom"),
      );

      await useAssistantStore.getState().sendMessage("hello", {
        nodes: [],
        edges: [],
      } as never);

      const state = useAssistantStore.getState();
      expect(toastInfo).toHaveBeenCalledTimes(1);
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(toastError.mock.calls[0][0]).toBe(
        "새 대화를 시작하지 못했어요. 잠시 후 다시 시도해 주세요.",
      );
      // 다음 전송이 새 세션을 만들도록 삭제된 세션 id 를 남기지 않는다.
      expect(state.sessionId).toBeNull();
      expect(state.draftToRestore).toBe("hello");
      expect(state.isStreaming).toBe(false);
    });

    it("clearDraftToRestore 가 되돌릴 글을 지운다", () => {
      useAssistantStore.setState({ draftToRestore: "hello" });
      useAssistantStore.getState().clearDraftToRestore();
      expect(useAssistantStore.getState().draftToRestore).toBeNull();
    });

    it("워크플로를 바꾸면 되돌릴 글을 비운다", async () => {
      vi.spyOn(assistantApi, "getLatestSession").mockResolvedValue(null);
      vi.spyOn(assistantApi, "listSessions").mockResolvedValue([]);
      useAssistantStore.setState({
        currentWorkflowId: "wf-a",
        draftToRestore: "A 에서 못 보낸 글",
      });
      await useAssistantStore.getState().setWorkflow("wf-b");
      expect(useAssistantStore.getState().draftToRestore).toBeNull();
    });

    it("reset 이 되돌릴 글을 비운다", () => {
      useAssistantStore.setState({ draftToRestore: "hello" });
      useAssistantStore.getState().reset();
      expect(useAssistantStore.getState().draftToRestore).toBeNull();
    });
  });

  describe("applyAutoResumeEvent", () => {
    // Stall 자동 복구(§10) 로 서버가 `auto_resume` 이벤트를 발행하면 프론트는
    // 현재 스트리밍 중인 assistant 버블을 확정하고 **새 버블**을 push 한다.
    // 새 버블에 `autoResume` 메타가 실려 divider 렌더의 트리거가 되고,
    // `streamingMessageId` 가 새 id 로 갱신되어 이후 delta/tool_call 이 새
    // 버블로 쌓인다. 반복 confirmation 문구가 한 버블에 몰리는 gpt-oss-120b
    // quirk 의 UX 문제를 구조적으로 해소하는 핵심 경로.
    it("closes the current bubble and pushes a new one with autoResume meta", () => {
      seedAssistant({ content: "계속 진행해도 될까요?" });
      useAssistantStore.setState({ streamingMessageId: ASSISTANT_ID });

      const nextId = applyAutoResumeEvent(
        useAssistantStore.setState,
        ASSISTANT_ID,
        {
          event: "auto_resume",
          data: { reason: "stall_pending_steps", attempt: 1, max: 2 },
        },
      );

      const state = useAssistantStore.getState();
      expect(state.messages).toHaveLength(2);

      // 첫 번째 row: streaming 확정, 텍스트는 그대로 보존 (서버가 이미
      // 별도 row 로 persist 한 내용과 대응).
      expect(state.messages[0].id).toBe(ASSISTANT_ID);
      expect(state.messages[0].streaming).toBe(false);
      expect(state.messages[0].content).toBe("계속 진행해도 될까요?");
      expect(state.messages[0].autoResume).toBeUndefined();

      // 두 번째 row: 새 버블, 비어있는 상태로 시작, autoResume 메타.
      expect(state.messages[1].id).toBe(nextId);
      expect(state.messages[1].streaming).toBe(true);
      expect(state.messages[1].content).toBe("");
      expect(state.messages[1].autoResume).toEqual({
        reason: "stall_pending_steps",
        attempt: 1,
        max: 2,
      });

      // 이후 delta 가 새 버블로 쌓이도록 streamingMessageId 갱신.
      expect(state.streamingMessageId).toBe(nextId);
    });

    it("preserves earlier messages and only splits at the current streaming bubble", () => {
      // 앞선 user message + assistant 이력이 있는 상태에서 auto_resume 이
      // 도착해도 그 앞의 메시지들은 건드리지 않는다.
      const priorUser: AssistantDisplayMessage = {
        id: "u1",
        role: "user",
        content: "시작",
        toolCalls: [],
        plan: null,
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const priorAssistant: AssistantDisplayMessage = {
        id: "a-old",
        role: "assistant",
        content: "이전 턴 답변",
        toolCalls: [],
        plan: null,
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const current: AssistantDisplayMessage = {
        id: ASSISTANT_ID,
        role: "assistant",
        content: "진행 중",
        toolCalls: [],
        plan: null,
        streaming: true,
        createdAt: new Date().toISOString(),
      };
      useAssistantStore.setState({
        messages: [priorUser, priorAssistant, current],
        streamingMessageId: ASSISTANT_ID,
      });

      applyAutoResumeEvent(
        useAssistantStore.setState,
        ASSISTANT_ID,
        {
          event: "auto_resume",
          data: { reason: "stall_pending_steps", attempt: 2, max: 2 },
        },
      );

      const state = useAssistantStore.getState();
      expect(state.messages).toHaveLength(4);
      expect(state.messages.map((m) => m.id)).toEqual([
        "u1",
        "a-old",
        ASSISTANT_ID,
        state.messages[3].id,
      ]);
      // 앞선 두 메시지는 그대로.
      expect(state.messages[0]).toEqual(priorUser);
      expect(state.messages[1]).toEqual(priorAssistant);
      // 현재 스트리밍 row 만 streaming 이 끊기고 content 는 보존.
      expect(state.messages[2].streaming).toBe(false);
      expect(state.messages[2].content).toBe("진행 중");
      // 새 row 에 attempt=2 메타.
      expect(state.messages[3].autoResume?.attempt).toBe(2);
    });

    // review INFO-1 / W-9: 스트림 조작이나 버그로 attempt/max 에 비정상 값이
    // 실려 와도 UI 에 Infinity/NaN 등이 노출되지 않도록 화이트리스트 적용.
    it("sanitizes non-finite attempt/max values to safe defaults", () => {
      seedAssistant();
      useAssistantStore.setState({ streamingMessageId: ASSISTANT_ID });

      applyAutoResumeEvent(
        useAssistantStore.setState,
        ASSISTANT_ID,
        {
          event: "auto_resume",
          data: {
            reason: "stall_pending_steps",
            attempt: Number.POSITIVE_INFINITY as unknown as number,
            max: Number.NaN as unknown as number,
          },
        },
      );
      const meta = useAssistantStore.getState().messages[1].autoResume;
      expect(meta?.attempt).toBe(1);
      // NaN 은 화이트리스트에 실패하므로 max 는 생략 (rehydrate 폴백과 동일).
      expect(meta?.max).toBeUndefined();
    });
  });

  // review W-6: rehydrate 경로에서 서버의 `autoResumed=true` row 가 divider
  // 렌더용 `autoResume` 메타로 복원되는지 고정. `STALL_MAX_ATTEMPTS` 이중
  // 관리를 제거한 이후 max 는 생략되어야 한다.
  describe("hydrateMessage — auto-resume metadata", () => {
    const baseAssistantRow: AssistantMessageData = {
      id: "row-1",
      sessionId: "sess-1",
      role: "assistant",
      content: "이어서 진행 중",
      toolCalls: null,
      toolCallId: null,
      plan: null,
      usage: null,
      finishReason: "stop",
      createdAt: new Date().toISOString(),
    };

    it("restores autoResume meta without a max field (server-constant agnostic)", () => {
      const hydrated = hydrateMessage({
        ...baseAssistantRow,
        autoResumed: true,
        autoResumeReason: "stall_pending_steps",
        autoResumeAttempt: 2,
      });
      expect(hydrated.autoResume).toEqual({
        reason: "stall_pending_steps",
        attempt: 2,
      });
    });

    it("leaves autoResume undefined on legacy rows (autoResumed false/missing)", () => {
      const hydrated = hydrateMessage({
        ...baseAssistantRow,
        // 마이그레이션 이전 row. 서버가 필드를 보내지 않아도 호환성 유지.
      });
      expect(hydrated.autoResume).toBeUndefined();
    });

    it("drops autoResume meta when the server sends an unknown reason (whitelist guard)", () => {
      const hydrated = hydrateMessage({
        ...baseAssistantRow,
        autoResumed: true,
        // @ts-expect-error — 의도적으로 화이트리스트 밖 값을 전달
        autoResumeReason: "some_future_reason",
        autoResumeAttempt: 1,
      });
      expect(hydrated.autoResume).toBeUndefined();
    });
  });

  describe("summarizePlanState", () => {
    it("returns 'none' for a freshly proposed unapproved plan with no progress", () => {
      const msg: AssistantDisplayMessage = {
        id: ASSISTANT_ID,
        role: "assistant",
        content: "",
        toolCalls: [],
        plan: makePlan(),
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const summary = summarizePlanState(msg, [msg]);
      expect(summary.status).toBe("none");
    });

    it("returns 'pending' when approved and at least one actionable step remains", () => {
      const msg: AssistantDisplayMessage = {
        id: ASSISTANT_ID,
        role: "assistant",
        content: "",
        toolCalls: [],
        plan: makePlan({
          approved: true,
          steps: [
            {
              id: "s1",
              action: "add_node",
              description: "first",
              status: "done",
            },
            {
              id: "s2",
              action: "add_node",
              description: "second",
              status: "pending",
            },
          ],
        }),
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const summary = summarizePlanState(msg, [msg]);
      expect(summary).toEqual({ status: "pending", completedActionable: 1 });
    });

    it("returns 'completed' when all actionable steps are done and no openQuestions", () => {
      const msg: AssistantDisplayMessage = {
        id: ASSISTANT_ID,
        role: "assistant",
        content: "",
        toolCalls: [],
        plan: makePlan({
          approved: true,
          steps: [
            {
              id: "s1",
              action: "add_node",
              description: "x",
              status: "done",
            },
          ],
        }),
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const summary = summarizePlanState(msg, [msg]);
      expect(summary).toEqual({ status: "completed", completedActionable: 1 });
    });

    it("returns 'pending' when all actionable steps are done but openQuestions remain unanswered", () => {
      // 회귀 가드: 모든 actionable step 이 done 이어도 openQuestions 가
      // 있으면 사용자 답을 기다려야 하므로 'completed' 가 아닌 'pending'.
      const msg: AssistantDisplayMessage = {
        id: ASSISTANT_ID,
        role: "assistant",
        content: "",
        toolCalls: [],
        plan: makePlan({
          approved: true,
          steps: [
            {
              id: "s1",
              action: "add_node",
              description: "x",
              status: "done",
            },
          ],
          openQuestions: ["환불 여부를 어떻게 결정할까요?"],
        }),
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const summary = summarizePlanState(msg, [msg]);
      expect(summary).toEqual({ status: "pending", completedActionable: 1 });
    });

    // 이전 턴에서 완료된 plan 을 다음 턴 메시지가 상속해 "5개 단계 실행
    // 성공" 같은 이전 hint 가 반복 표시되던 버그 (2026-04-24 사용자 제보) 의
    // 회귀 가드. plan 이후에 user 메시지가 끼어 있고 plan 의 모든 actionable
    // step 이 이미 done 이면 새 메시지는 plan 을 이어받지 않는다.
    it("does NOT inherit a previous turn's completed plan across a user message", () => {
      const completedPlanMsg: AssistantDisplayMessage = {
        id: "asst-prev",
        role: "assistant",
        content: "",
        toolCalls: [],
        plan: makePlan({
          approved: true,
          steps: [
            {
              id: "s1",
              action: "add_node",
              description: "a",
              status: "done",
            },
            {
              id: "s2",
              action: "add_node",
              description: "b",
              status: "done",
            },
          ],
        }),
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const newUserMsg: AssistantDisplayMessage = {
        id: "user-2",
        role: "user",
        content: "오류잡아라",
        toolCalls: [],
        plan: null,
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const newAssistantMsg: AssistantDisplayMessage = {
        id: "asst-new",
        role: "assistant",
        content: "",
        toolCalls: [],
        plan: null,
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const summary = summarizePlanState(newAssistantMsg, [
        completedPlanMsg,
        newUserMsg,
        newAssistantMsg,
      ]);
      expect(summary.status).toBe("none");
    });

    it("inherits a previous turn's plan across a user message when actionable steps still pending", () => {
      // Multi-turn execution 정상 경로: 턴 1 에 plan, 턴 2 에서 이어 실행.
      // plan 에 pending actionable 이 남아있으면 이번 턴이 continuation 이라
      // 판단해 그대로 상속 (기존 동작 유지).
      const planMsg: AssistantDisplayMessage = {
        id: "asst-prev",
        role: "assistant",
        content: "",
        toolCalls: [],
        plan: makePlan({
          approved: true,
          steps: [
            {
              id: "s1",
              action: "add_node",
              description: "a",
              status: "done",
            },
            {
              id: "s2",
              action: "add_node",
              description: "b",
              status: "pending",
            },
          ],
        }),
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const continueMsg: AssistantDisplayMessage = {
        id: "user-2",
        role: "user",
        content: "계속 진행해줘",
        toolCalls: [],
        plan: null,
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const resumeMsg: AssistantDisplayMessage = {
        id: "asst-new",
        role: "assistant",
        content: "",
        toolCalls: [],
        plan: null,
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const summary = summarizePlanState(resumeMsg, [
        planMsg,
        continueMsg,
        resumeMsg,
      ]);
      expect(summary.status).toBe("pending");
      expect(summary.completedActionable).toBe(1);
    });

    it("ignores 'note'-action steps when counting actionable progress", () => {
      const msg: AssistantDisplayMessage = {
        id: ASSISTANT_ID,
        role: "assistant",
        content: "",
        toolCalls: [],
        plan: makePlan({
          approved: true,
          steps: [
            {
              id: "n1",
              action: "note",
              description: "reminder",
              status: "pending",
            },
            {
              id: "s1",
              action: "add_node",
              description: "real",
              status: "done",
            },
          ],
        }),
        streaming: false,
        createdAt: new Date().toISOString(),
      };
      const summary = summarizePlanState(msg, [msg]);
      // note 는 actionable 이 아니므로 이미 모두 done.
      expect(summary).toEqual({ status: "completed", completedActionable: 1 });
    });
  });

  describe("continueAfterBudget action", () => {
    it("sends '이어서 진행해줘' as a user message using the current locale", async () => {
      // parent 가 workflow snapshot 을 넘기면 store 는 i18n 된 메시지를 그대로
      // sendMessage 에 위임한다. RESUMABLE 에러의 "이어서 진행" 버튼이 이 action
      // 을 호출하므로, 잘못된 메시지 문자열이 전송되면 서버 active-plan-context
      // 가 resume 지시어를 인식하지 못한다.
      let sent: { content: string; locale: string } | null = null;
      useAssistantStore.setState({
        // sendMessage 를 mock 해 실제 API 호출 없이 호출 인자만 캡처.
        sendMessage: async (content) => {
          sent = { content, locale: useLocaleStore.getState().locale };
        },
      });
      const snapshot = { nodes: [], edges: [] };
      await useAssistantStore.getState().continueAfterBudget(snapshot);
      expect(sent).toEqual({ content: "이어서 진행해줘.", locale: "ko" });
    });

    it("uses English translation when locale is 'en'", async () => {
      let sent: string | null = null;
      useAssistantStore.setState({
        sendMessage: async (content) => {
          sent = content;
        },
      });
      useLocaleStore.setState({ locale: "en" });
      await useAssistantStore.getState().continueAfterBudget({
        nodes: [],
        edges: [],
      });
      expect(sent).toBe("Continue.");
    });
  });

  // REQ-ASSIST-028: 에디터 실행 상태가 running · waiting_for_input 이면
  // 메시지 요청에 workflowRunning: true 를 실어 서버가 편집 도구를 거부하게 한다.
  describe("workflowRunning request field", () => {
    // 위 continueAfterBudget 테스트가 sendMessage 를 가짜로 바꿔 둔다.
    // 수집 시점(테스트 실행 전)의 실제 action 을 잡아 매번 되돌린다.
    const realSendMessage = useAssistantStore.getState().sendMessage;

    beforeEach(() => {
      useAssistantStore.setState({
        sendMessage: realSendMessage,
        currentWorkflowId: "wf-1",
        sessionId: "sess-1",
        llmConfigId: null,
        isStreaming: false,
      });
      vi.spyOn(assistantApi, "listSessions").mockResolvedValue([]);
    });

    afterEach(() => {
      useExecutionStore.setState({ status: "idle" });
      vi.restoreAllMocks();
    });

    it.each([
      ["running", true],
      ["waiting_for_input", true],
      ["idle", false],
      ["completed", false],
      ["failed", false],
    ] as const)("sends workflowRunning=%s → %s", async (status, expected) => {
      useExecutionStore.setState({ status } as never);
      const stream = vi
        .spyOn(assistantApi, "streamMessage")
        .mockResolvedValue(undefined);

      await useAssistantStore.getState().sendMessage("hello", {
        nodes: [],
        edges: [],
      } as never);

      expect(stream).toHaveBeenCalledTimes(1);
      expect(stream.mock.calls[0][1].workflowRunning).toBe(expected);
    });
  });
});
