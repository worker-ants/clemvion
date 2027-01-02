import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { renderHook } from "@testing-library/react";
import { useExecutionStore } from "../../stores/execution-store";
import type { ExecutionData } from "../../api/executions";
import { applyExecutionSnapshot } from "../apply-execution-snapshot";
import { useExecutionEvents } from "../use-execution-events";

const mockClient = {
  connect: vi.fn(),
  disconnect: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
  once: vi.fn(),
  emit: vi.fn(),
  isConnected: vi.fn(() => true),
  getSocket: vi.fn(),
  waitForConnect: vi.fn(() => Promise.resolve()),
};
vi.mock("../ws-client", () => ({
  getWsClient: () => mockClient,
  createWsClient: () => mockClient,
}));
vi.mock("../../api/client", () => ({
  getAccessToken: () => "test-token",
  ensureFreshAccessToken: () => Promise.resolve("test-token"),
}));
vi.mock("../../node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return {
    getNodeDefinition: (type: string) => ({
      category: "unknown",
      ...NODE_CAPABILITIES[type],
    }),
  };
});
vi.mock("../../api/executions", () => ({
  executionsApi: { getById: vi.fn() },
}));

function emitToAll(eventName: string, data: unknown): void {
  for (const [name, handler] of (mockClient.on as Mock).mock.calls) {
    if (name === eventName) (handler as (data: unknown) => void)(data);
  }
}

const AI_ROW = {
  nodeExecutionId: "11111111-1111-4111-8111-111111111111",
  nodeId: "ai-1",
  nodeType: "ai_agent",
  nodeLabel: "상담",
  startedAt: "2027-01-02T00:00:00.000Z",
};

const messages = [
  { role: "user", content: "안녕하세요", source: "live" },
  { role: "assistant", content: "무엇을 도와드릴까요?", source: "live" },
];

const sendCancelled = {
  node: () =>
    emitToAll("execution.node.cancelled", { ...AI_ROW, status: "cancelled" }),
  execution: () =>
    emitToAll("execution.cancelled", { executionId: "exec-1" }),
};

const sendWaiting = (interactionType: string) =>
  emitToAll("execution.waiting_for_input", {
    waitingNodeId: AI_ROW.nodeId,
    waitingNodeType: AI_ROW.nodeType,
    waitingNodeLabel: AI_ROW.nodeLabel,
    nodeExecutionId: AI_ROW.nodeExecutionId,
    startedAt: AI_ROW.startedAt,
    interactionType,
    nodeOutput: { conversationConfig: { messages, turnCount: 1 } },
  });

/**
 * 서버는 턴을 커밋한 뒤 응답 · 입력 대기 이벤트를 보낸다. 커밋 직후 실행이 취소되면 그 이벤트가 취소
 * 이벤트보다 늦게 올 수 있다(CLE-T-DCD3PH).
 */
describe("useExecutionEvents — 취소된 실행에 늦게 온 이벤트", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useExecutionStore.getState().reset();
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
    emitToAll("execution.node.started", AI_ROW);
  });

  it.each(["ai_conversation", "ai_form_render", "buttons", "form"])(
    "입력 대기(%s)가 늦게 와도 입력창을 다시 띄우지 않고 노드를 취소로 둔다",
    (interactionType) => {
      sendCancelled.node();
      sendCancelled.execution();
      sendWaiting(interactionType);

      const state = useExecutionStore.getState();
      expect(state.status).toBe("failed");
      expect(state.waitingNodeId).toBeNull();
      expect(state.waitingInteractionType).toBeNull();
      expect(state.nodeStatuses.get(AI_ROW.nodeId)?.status).toBe("cancelled");
      expect(
        state.findNodeResult(AI_ROW.nodeExecutionId, AI_ROW.nodeId)?.status,
      ).toBe("cancelled");
    },
  );

  it.each(["execution.resumed", "execution.started"])(
    "%s 가 늦게 와도 실행 중으로 되돌리지 않는다",
    (eventName) => {
      sendCancelled.execution();
      emitToAll(eventName, { executionId: "exec-1" });

      expect(useExecutionStore.getState().status).toBe("failed");
    },
  );

  it("AI 응답이 늦게 오면 대화에는 더하고 끝난 상태는 그대로 둔다", () => {
    sendCancelled.node();
    sendCancelled.execution();
    emitToAll("execution.ai_message", {
      nodeExecutionId: AI_ROW.nodeExecutionId,
      nodeId: AI_ROW.nodeId,
      message: "무엇을 도와드릴까요?",
      turnCount: 1,
      messages,
    });

    const state = useExecutionStore.getState();
    expect(state.status).toBe("failed");
    expect(state.conversationMessages.map((item) => item.content)).toEqual([
      "안녕하세요",
      "무엇을 도와드릴까요?",
    ]);
    expect(state.nodeStatuses.get(AI_ROW.nodeId)?.status).toBe("cancelled");
  });

  it("노드 취소 이벤트가 두 번 와도 행과 상태는 하나다", () => {
    sendCancelled.node();
    const first = useExecutionStore.getState().nodeResults;
    sendCancelled.node();

    const { nodeResults } = useExecutionStore.getState();
    expect(nodeResults).toHaveLength(1);
    expect(nodeResults).toEqual(first);
  });

  it.each(["running", "waiting_for_input"])(
    "취소보다 먼저 읽은 조회 응답(%s)이 늦게 와도 끝난 상태를 그대로 둔다",
    (status) => {
      sendCancelled.node();
      sendCancelled.execution();
      applyExecutionSnapshot({
        id: "exec-1",
        status,
        nodeExecutions: [
          {
            id: AI_ROW.nodeExecutionId,
            nodeId: AI_ROW.nodeId,
            node: { type: AI_ROW.nodeType, label: AI_ROW.nodeLabel },
            status,
            startedAt: AI_ROW.startedAt,
            outputData: {
              meta: { interactionType: "ai_conversation" },
              output: { messages },
            },
          },
        ],
      } as unknown as ExecutionData);

      const state = useExecutionStore.getState();
      expect(state.status).toBe("failed");
      expect(state.waitingNodeId).toBeNull();
      expect(state.nodeStatuses.get(AI_ROW.nodeId)?.status).toBe("cancelled");
      expect(
        state.findNodeResult(AI_ROW.nodeExecutionId, AI_ROW.nodeId)?.status,
      ).toBe("cancelled");
    },
  );

  it.each([
    ["completed", "completed"],
    ["failed", "failed"],
    ["skipped", "skipped"],
    ["cancelled", "cancelled"],
    ["pending", undefined],
    ["running", undefined],
    ["waiting_for_input", undefined],
  ])(
    "취소보다 먼저 읽은 조회 응답에서 %s 행은 끝난 노드일 때만 반영한다",
    (rowStatus, applied) => {
      sendCancelled.execution();
      applyExecutionSnapshot({
        id: "exec-1",
        status: "running",
        nodeExecutions: [
          {
            id: "22222222-2222-4222-8222-222222222222",
            nodeId: "http-1",
            node: { type: "http_request", label: "조회" },
            status: rowStatus,
            startedAt: AI_ROW.startedAt,
            outputData: { output: { ok: true } },
          },
        ],
      } as unknown as ExecutionData);

      const state = useExecutionStore.getState();
      expect(state.status).toBe("failed");
      expect(state.nodeStatuses.get("http-1")?.status).toBe(applied);
    },
  );

  it.each(["execution.completed", "execution.failed", "execution.resumed"])(
    "다른 실행의 %s 는 지금 실행의 상태를 바꾸지 않는다",
    (eventName) => {
      sendWaiting("ai_conversation");
      emitToAll(eventName, { executionId: "exec-0" });
      expect(useExecutionStore.getState().status).toBe("waiting_for_input");

      emitToAll(eventName, { executionId: "exec-1" });
      expect(useExecutionStore.getState().status).not.toBe("waiting_for_input");
    },
  );

  it("다른 실행의 취소 이벤트는 지금 실행을 취소로 만들지 않는다", () => {
    emitToAll("execution.cancelled", { executionId: "exec-0" });
    expect(useExecutionStore.getState().status).toBe("running");

    sendWaiting("ai_conversation");
    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
  });

  it("다른 실행의 시작 이벤트는 취소 표시를 지우고 새 실행을 연다", () => {
    sendCancelled.execution();
    emitToAll("execution.started", { executionId: "exec-2" });

    const state = useExecutionStore.getState();
    expect(state.status).toBe("running");
    expect(state.executionId).toBe("exec-2");
    expect(state.cancelledExecutionId).toBeNull();
  });

  it.each([
    ["pauseForForm", () => useExecutionStore.getState().pauseForForm("n", {})],
    [
      "pauseForButtons",
      () => useExecutionStore.getState().pauseForButtons("n", {}),
    ],
    [
      "pauseForConversation",
      () => useExecutionStore.getState().pauseForConversation("n", {}),
    ],
    ["resumeFromForm", () => useExecutionStore.getState().resumeFromForm()],
    [
      "resumeFromButtons",
      () => useExecutionStore.getState().resumeFromButtons(),
    ],
    [
      "resumeFromConversation",
      () => useExecutionStore.getState().resumeFromConversation(),
    ],
    [
      "resumeFromLastTurnRetry",
      () => useExecutionStore.getState().resumeFromLastTurnRetry(),
    ],
  ])("store 의 %s 는 취소된 실행을 바꾸지 않는다", (_name, act) => {
    sendCancelled.execution();
    const before = useExecutionStore.getState();
    act();

    expect(useExecutionStore.getState()).toBe(before);
  });

  it("취소한 뒤 새로 시작한 실행은 입력 대기를 그대로 받는다", () => {
    sendCancelled.execution();
    useExecutionStore.getState().startExecution("exec-2");
    sendWaiting("ai_conversation");

    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
  });

  it("실패로 끝난 실행은 마지막 턴 재시도의 입력 대기를 그대로 받는다", () => {
    emitToAll("execution.failed", { error: { code: null, message: "x" } });
    sendWaiting("ai_conversation");

    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
  });
});
