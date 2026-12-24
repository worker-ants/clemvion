import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { AxiosError, AxiosHeaders, type AxiosResponse } from "axios";

/**
 * 보낸 SOP 확인 카드 응답과 `render_form` 폼 제출이 실패했을 때(CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과 폼이
 * 실패했을 때」). 명령 훅과 실제 store 를 함께 쓴다. 카드 · 폼을 내리는 일은 화면처럼 보낸 직후 store 액션으로 한다.
 */

const {
  emitMock,
  onceMock,
  isConnectedMock,
  toastErrorMock,
  continueExecutionMock,
} = vi.hoisted(() => ({
  emitMock: vi.fn(),
  onceMock: vi.fn(),
  isConnectedMock: vi.fn(() => true),
  toastErrorMock: vi.fn(),
  continueExecutionMock: vi.fn(),
}));

vi.mock("../ws-client", () => ({
  getWsClient: () => ({
    emit: emitMock,
    once: onceMock,
    isConnected: isConnectedMock,
  }),
}));

vi.mock("sonner", () => ({ toast: { error: toastErrorMock } }));

vi.mock("@/lib/i18n", () => ({ useT: () => (key: string) => key }));

vi.mock("../../api/executions", () => ({
  executionsApi: { continueExecution: continueExecutionMock },
}));

import { applyExecutionSnapshot } from "../apply-execution-snapshot";
import { useExecutionInteractionCommands } from "../use-execution-interaction-commands";
import {
  useExecutionStore,
  type ConversationItem,
} from "../../stores/execution-store";
import type { ExecutionData } from "../../api/executions";

const EXECUTION_ID = "exec-1";
const NODE_ID = "node-ai";

const CARDS = [
  { caseId: "case-1", actionId: "act-1", version: 2, values: [] },
  { caseId: "case-2", actionId: "act-2", version: 1, values: [] },
];
const CHOICES = [{ caseId: "case-3", options: [{ procedureId: "p", label: "환불" }] }];
const CARD_DRAFTS = { "case-1:act-1:2": { reason: "배송 지연" } };
const CARD_FORM_DATA = {
  decision: "modify",
  caseId: "case-1",
  actionId: "act-1",
  version: 2,
  changes: { reason: "배송 지연" },
};

const FORM_CALL = { toolCallId: "call_form_1", formConfig: { fields: [] } };
const FORM_VALUES = { contact: "010-1234-5678" };

const HISTORY: ConversationItem[] = [
  { type: "user", content: "주문 취소", turnIndex: 1 },
  { type: "assistant", content: "확인해 주세요", turnIndex: 1 },
];

const state = () => useExecutionStore.getState();
const config = () => state().waitingConversationConfig as Record<string, unknown>;

/** 보낸 응답 하나. 두 종류가 같은 규칙을 따르는지 같은 표로 본다. */
interface ReplyKind {
  name: string;
  wait: () => void;
  send: () => void;
  /** 다시 띄웠을 때 store 가 채워 주는 값 */
  restoredInputs: Record<string, unknown>;
  promptKey: "pendingConfirmations" | "pendingFormToolCall";
  prompt: unknown;
}

function submit(
  ...args: Parameters<ReturnType<typeof useExecutionInteractionCommands>["submitForm"]>
): boolean {
  const { result } = renderHook(() => useExecutionInteractionCommands(EXECUTION_ID));
  let sent = false;
  act(() => {
    sent = result.current.submitForm(...args);
  });
  return sent;
}

/** 서버가 보낸 새 입력 대기. `handleWaitingForInput` 처럼 대기 유형을 뒤에 덮는다. */
function waitForCards(cards: unknown = CARDS, nodeId = NODE_ID): void {
  act(() => {
    state().pauseForConversation(nodeId, {
      message: "확인해 주세요",
      pendingConfirmations: cards,
      pendingChoices: CHOICES,
    });
    useExecutionStore.setState({ waitingInteractionType: "sop_confirmation" });
  });
}

function waitForForm(): void {
  act(() => {
    state().pauseForConversation(NODE_ID, {
      message: "양식을 채워 주세요",
      pendingFormToolCall: FORM_CALL,
    });
    useExecutionStore.setState({ waitingInteractionType: "ai_form_render" });
  });
}

const CARD_REPLY: ReplyKind = {
  name: "SOP 확인 카드",
  wait: () => waitForCards(),
  send: () => {
    submit(CARD_FORM_DATA, {
      optimisticUserText: "수정",
      sopCardDrafts: CARD_DRAFTS,
    });
    act(() => state().resumeFromSopConfirmation());
  },
  restoredInputs: { sopCardDrafts: CARD_DRAFTS },
  promptKey: "pendingConfirmations",
  prompt: CARDS,
};

const FORM_REPLY: ReplyKind = {
  name: "render_form 폼",
  wait: waitForForm,
  send: () => {
    submit(FORM_VALUES);
    act(() => state().resumeFromAiRenderForm());
  },
  restoredInputs: { formValues: FORM_VALUES },
  promptKey: "pendingFormToolCall",
  prompt: FORM_CALL,
};

const REPLIES = [CARD_REPLY, FORM_REPLY];

/** n 번째로 보낸 응답의 ack 를 돌려준다. */
function ack(payload: unknown, index = 0): void {
  const calls = onceMock.mock.calls.filter(
    ([event]) => event === "execution.form_submitted",
  );
  const handler = calls[index][1] as (resp: unknown) => void;
  act(() => handler(payload));
}

function restError(status: number, code?: string): AxiosError {
  const headers = { headers: new AxiosHeaders() };
  return new AxiosError("Request failed", "ERR_BAD_REQUEST", headers, {}, {
    status,
    statusText: "",
    headers: {},
    config: headers,
    data: code ? { error: { code, message: "서버 문구" } } : "",
  } as AxiosResponse);
}

async function flushRest(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function expectRestored({ promptKey, prompt, restoredInputs }: ReplyKind, epoch: number) {
  expect(config()[promptKey]).toBe(prompt);
  expect(state().conversationMessages).toEqual(HISTORY);
  expect(state().isWaitingAiResponse).toBe(false);
  expect(state().promptRender.restoredInputs).toMatchObject(restoredInputs);
  // 카드 · 폼을 채운 값으로 새로 그리게 한다.
  expect(state().promptRender.epoch).toBeGreaterThan(epoch);
}

beforeEach(() => {
  for (const mock of [emitMock, onceMock, toastErrorMock, continueExecutionMock]) {
    mock.mockReset();
  }
  isConnectedMock.mockReset();
  isConnectedMock.mockReturnValue(true);
  state().reset();
  state().startExecution(EXECUTION_ID);
  state().setConversationMessages(HISTORY);
});

describe.each(REPLIES)("$name — 실패하면 고치던 값과 함께 다시 띄운다", (reply) => {
  it("보낸 직후에는 내려가 있고 보낸 항목이 하나 는다", () => {
    reply.wait();
    reply.send();

    expect(config()[reply.promptKey]).toBeNull();
    expect(state().conversationMessages).toHaveLength(HISTORY.length + 1);
    expect(state().isWaitingAiResponse).toBe(true);
  });

  it.each([
    ["VALIDATION_ERROR", { errorCode: "VALIDATION_ERROR" }],
    ["EXECUTION_INTERNAL_ERROR", { errorCode: "EXECUTION_INTERNAL_ERROR" }],
    ["errorCode 없음", {}],
  ])("WebSocket 실패 ack(%s)", (_name, extra) => {
    reply.wait();
    const { epoch } = state().promptRender;
    reply.send();

    ack({ success: false, error: "거절", ...extra });

    expectRestored(reply, epoch);
    expect(toastErrorMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["400 VALIDATION_ERROR", () => restError(400, "VALIDATION_ERROR")],
    ["500", () => restError(500)],
    ["503 EXECUTION_ENQUEUE_FAILED", () => restError(503, "EXECUTION_ENQUEUE_FAILED")],
    ["네트워크 오류", () => new AxiosError("Network Error", "ERR_NETWORK")],
  ])("REST 실패(%s)", async (_name, error) => {
    isConnectedMock.mockReturnValue(false);
    continueExecutionMock.mockRejectedValue(error());
    reply.wait();
    const { epoch } = state().promptRender;
    reply.send();
    await flushRest();

    expect(continueExecutionMock).toHaveBeenCalledTimes(1);
    expectRestored(reply, epoch);
    expect(toastErrorMock).toHaveBeenCalledTimes(1);
  });

  it("다시 띄운 뒤 한 번 더 보내 또 실패해도 다시 띄운다", () => {
    reply.wait();
    reply.send();
    ack({ success: false, error: "거절" }, 0);
    const { epoch } = state().promptRender;
    reply.send();
    ack({ success: false, error: "거절" }, 1);

    expectRestored(reply, epoch);
  });
});

describe.each(REPLIES)("$name — 실행이 입력 대기가 아니면 다시 띄우지 않는다", (reply) => {
  function expectLoweredWithSentItem() {
    expect(config()[reply.promptKey]).toBeNull();
    // 보낸 항목은 남기고 응답 대기 표시만 끈다.
    expect(state().conversationMessages).toHaveLength(HISTORY.length + 1);
    expect(state().isWaitingAiResponse).toBe(false);
    expect(state().promptRender.restoredInputs).toBeNull();
    expect(toastErrorMock).toHaveBeenCalledWith(
      "executions.interactionError.invalidState",
    );
  }

  it("WebSocket INVALID_EXECUTION_STATE", () => {
    reply.wait();
    reply.send();
    ack({ success: false, error: "not waiting", errorCode: "INVALID_EXECUTION_STATE" });

    expectLoweredWithSentItem();
  });

  it("REST 422 INVALID_STATE", async () => {
    isConnectedMock.mockReturnValue(false);
    continueExecutionMock.mockRejectedValue(restError(422, "INVALID_STATE"));
    reply.wait();
    reply.send();
    await flushRest();

    expectLoweredWithSentItem();
  });
});

describe("실패를 알았을 때 화면이 보낸 직후와 다르면 토스트만 띄운다", () => {
  /** 화면을 바꾼 뒤 첫 응답의 늦은 실패를 받고 store 가 그대로인지 본다. */
  function expectUntouchedByLateFailure(change: () => void, fail = () => ack({ success: false, error: "거절" })) {
    waitForCards();
    CARD_REPLY.send();
    change();
    const before = state();

    fail();

    expect(state().waitingConversationConfig).toBe(before.waitingConversationConfig);
    expect(state().conversationMessages).toBe(before.conversationMessages);
    expect(state().isWaitingAiResponse).toBe(before.isWaitingAiResponse);
    expect(state().promptRender).toBe(before.promptRender);
    expect(toastErrorMock).toHaveBeenCalledTimes(1);
  }

  it("같은 노드의 새 입력 대기가 왔다", () => {
    expectUntouchedByLateFailure(() =>
      waitForCards([{ caseId: "case-9", actionId: "act-9", version: 1, values: [] }]),
    );
  });

  it("새 입력 대기에 이미 답해 다시 응답을 기다린다", () => {
    expectUntouchedByLateFailure(() => {
      waitForCards();
      CARD_REPLY.send();
      expect(state().isWaitingAiResponse).toBe(true);
    });
  });

  it("다른 노드가 입력을 기다린다", () => {
    expectUntouchedByLateFailure(() => waitForCards(CARDS, "node-other"));
  });

  it("실행이 끝났다", () => {
    expectUntouchedByLateFailure(() => act(() => state().completeExecution()));
  });

  it("실행이 실패로 끝났다", () => {
    expectUntouchedByLateFailure(() => act(() => state().failExecution("실패")));
  });

  it("다른 실행으로 바뀌었다", () => {
    expectUntouchedByLateFailure(() => {
      act(() => state().startExecution("exec-2"));
      waitForCards();
    });
  });

  it("같은 실행을 새로 불러 같은 카드를 다시 기다린다", () => {
    expectUntouchedByLateFailure(() => {
      act(() => state().startHistoryView(EXECUTION_ID, null));
      waitForCards();
    });
  });
});

// NERV Task CLE-T-G4RZ2Y — 소켓이 끊긴 동안에는 보낸 응답의 결과와 2초 폴링 응답이 어느 순서로든 온다.
describe.each(REPLIES)("$name — 보낸 응답의 실패와 폴링 응답이 겹칠 때", (reply) => {
  /** 폴링이 받은 입력 대기. 카드와 폼이 각자 저장되는 자리에 싣는다. */
  function poll(turnCount: number, prompt: unknown): void {
    const isCard = reply.promptKey === "pendingConfirmations";
    act(() =>
      applyExecutionSnapshot(
        {
          id: EXECUTION_ID,
          status: "waiting_for_input",
          startedAt: "2026-04-01T00:00:00Z",
          nodeExecutions: [
            {
              id: "ne-1",
              executionId: EXECUTION_ID,
              nodeId: NODE_ID,
              status: "waiting_for_input",
              startedAt: "2026-04-01T00:00:00Z",
              outputData: {
                config: {},
                output: {
                  result: { turnCount, messages: [] },
                  ...(isCard
                    ? {}
                    : { interaction: { type: "ai_form_render", data: prompt } }),
                },
                status: "waiting_for_input",
                meta: {
                  interactionType: isCard ? "sop_confirmation" : "ai_conversation",
                },
                ...(isCard
                  ? { conversationConfig: { pendingConfirmations: prompt } }
                  : {}),
              },
            },
          ],
        } as unknown as ExecutionData,
        undefined,
        { refreshConversation: true },
      ),
    );
  }

  const NEXT_PROMPT =
    reply.promptKey === "pendingConfirmations"
      ? [{ caseId: "case-1", actionId: "act-9", version: 1, values: [] }]
      : { toolCallId: "call_form_9", formConfig: { fields: [] } };

  let rejectRest: (error: unknown) => void;

  beforeEach(() => {
    isConnectedMock.mockReturnValue(false);
    continueExecutionMock.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectRest = reject;
        }),
    );
    poll(1, reply.prompt);
    expect(config()[reply.promptKey]).toEqual(reply.prompt);
  });

  async function failRest(error: unknown): Promise<void> {
    rejectRest(error);
    await flushRest();
  }

  it("실패를 알기 전에 새 입력 대기가 오면 새 카드 · 폼을 그대로 둔다", async () => {
    reply.send();
    poll(2, NEXT_PROMPT);

    await failRest(restError(500));

    expect(config()[reply.promptKey]).toEqual(NEXT_PROMPT);
    expect(state().promptRender.restoredInputs).toBeNull();
    expect(toastErrorMock).toHaveBeenCalled();
  });

  it("실패를 알기 전에 같은 입력 대기가 와도 실패하면 고치던 값과 함께 다시 띄운다", async () => {
    reply.send();
    poll(1, reply.prompt);
    expect(config()[reply.promptKey]).toBeNull();

    await failRest(restError(500));

    expect(config()[reply.promptKey]).toEqual(reply.prompt);
    expect(state().promptRender.restoredInputs).toMatchObject(reply.restoredInputs);
  });

  it("다시 띄운 뒤 같은 입력 대기를 또 받아도 고치던 값을 지우지 않는다", async () => {
    reply.send();
    await failRest(restError(500));
    const restored = state().promptRender;

    poll(1, reply.prompt);

    expect(state().promptRender).toBe(restored);
    expect(config()[reply.promptKey]).toEqual(reply.prompt);
  });

  it("응답을 받지 못했지만 서버가 처리했으면 다시 띄운 것을 새 입력 대기로 바꾼다", async () => {
    reply.send();
    await failRest(new AxiosError("Network Error", "ERR_NETWORK"));
    expect(state().promptRender.restoredInputs).toMatchObject(reply.restoredInputs);

    poll(2, NEXT_PROMPT);

    expect(config()[reply.promptKey]).toEqual(NEXT_PROMPT);
    expect(state().promptRender.restoredInputs).toBeNull();
  });
});

describe("그 밖의 제출", () => {
  it("카드와 함께 있던 선택지는 그대로 둔다", () => {
    waitForCards();
    CARD_REPLY.send();
    ack({ success: false, error: "거절" });

    expect(config().pendingChoices).toBe(CHOICES);
    expect(config().message).toBe("확인해 주세요");
  });

  it("ack 를 받지 못하면 카드를 다시 띄우지 않는다", () => {
    waitForCards();
    CARD_REPLY.send();

    expect(config().pendingConfirmations).toBeNull();
    expect(state().isWaitingAiResponse).toBe(true);
  });

  it("카드를 이미 내린 뒤에 보내면 되살릴 것이 없어 실패해도 응답 대기 표시만 끈다", () => {
    waitForCards();
    act(() => state().resumeFromSopConfirmation());
    submit(CARD_FORM_DATA, { optimisticUserText: "수정", sopCardDrafts: CARD_DRAFTS });
    const { promptRender } = state();
    expect(state().isWaitingAiResponse).toBe(true);

    ack({ success: false, error: "거절" });

    expect(config().pendingConfirmations).toBeNull();
    expect(state().isWaitingAiResponse).toBe(false);
    expect(state().conversationMessages).toHaveLength(HISTORY.length + 1);
    expect(state().promptRender).toBe(promptRender);
    expect(toastErrorMock).toHaveBeenCalledTimes(1);
  });

  it.each(REPLIES)("$name 성공 ack 는 내려간 채로 두고 토스트를 띄우지 않는다", (reply) => {
    reply.wait();
    reply.send();
    const { promptRender } = state();

    ack({ success: true });

    expect(config()[reply.promptKey]).toBeNull();
    expect(state().conversationMessages).toHaveLength(HISTORY.length + 1);
    expect(state().isWaitingAiResponse).toBe(true);
    expect(state().promptRender).toBe(promptRender);
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it.each(REPLIES)("$name REST 성공은 내려간 채로 두고 토스트를 띄우지 않는다", async (reply) => {
    isConnectedMock.mockReturnValue(false);
    continueExecutionMock.mockResolvedValue({});
    reply.wait();
    reply.send();
    const { promptRender } = state();
    await flushRest();

    expect(continueExecutionMock).toHaveBeenCalledTimes(1);
    expect(config()[reply.promptKey]).toBeNull();
    expect(state().isWaitingAiResponse).toBe(true);
    expect(state().promptRender).toBe(promptRender);
    expect(toastErrorMock).not.toHaveBeenCalled();
  });

  it("그래프 Form 노드는 응답 대기 표시만 끄고 보낸 항목과 실행 중 상태를 둔다", () => {
    act(() => state().pauseForForm("node-form", { fields: [] }));
    const { promptRender } = state();
    submit(FORM_VALUES);
    act(() => state().resumeFromForm());
    act(() => state().setWaitingAiResponse(true));

    ack({ success: false, error: "거절" });

    expect(state().status).toBe("running");
    expect(state().waitingNodeId).toBeNull();
    expect(state().waitingConversationConfig).toBeNull();
    expect(state().isWaitingAiResponse).toBe(false);
    expect(state().conversationMessages).toHaveLength(HISTORY.length + 1);
    expect(state().promptRender).toBe(promptRender);
  });
});
