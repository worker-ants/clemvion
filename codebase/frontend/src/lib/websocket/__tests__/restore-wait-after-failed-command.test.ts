import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ExecutionData } from "../../api/executions";

const { getByIdMock } = vi.hoisted(() => ({ getByIdMock: vi.fn() }));

vi.mock("../../api/executions", () => ({
  executionsApi: { getById: getByIdMock },
}));
vi.mock("../../node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return { getNodeDefinition: (type: string) => NODE_CAPABILITIES[type] };
});

import type { RawMessage } from "../../conversation/conversation-utils";
import { messagesToConversationItems } from "../../conversation/conversation-utils";
import { useExecutionStore } from "../../stores/execution-store";
import { restoreWaitAfterFailedCommand } from "../restore-wait-after-failed-command";

const EXECUTION_ID = "exec-1";
const BUTTON_CONFIG = { buttons: [{ id: "yes", label: "예", type: "port" }] };

const state = () => useExecutionStore.getState();

/** 버튼 노드가 입력을 기다린다는 조회 응답. 부를 때마다 새 객체다. */
function waitingExecution(overrides: Partial<ExecutionData> = {}) {
  return {
    id: EXECUTION_ID,
    status: "waiting_for_input",
    startedAt: "2027-01-02T00:00:00.000Z",
    nodeExecutions: [
      {
        id: "ne-buttons",
        executionId: EXECUTION_ID,
        nodeId: "buttons",
        status: "waiting_for_input",
        startedAt: "2027-01-02T00:00:01.000Z",
        outputData: {
          config: BUTTON_CONFIG,
          output: {},
          meta: { interactionType: "buttons" },
          status: "waiting_for_input",
        },
        node: { id: "buttons", type: "carousel", label: "선택" },
      },
    ],
    ...overrides,
  } as unknown as ExecutionData;
}

/** 조회를 시작하고, 응답을 내보낼 함수를 돌려준다. */
function startRestore() {
  let respond: (execution: ExecutionData) => void = () => {};
  getByIdMock.mockReturnValueOnce(
    new Promise<ExecutionData>((resolve) => {
      respond = resolve;
    }),
  );
  const done = restoreWaitAfterFailedCommand(EXECUTION_ID);
  return async (execution: ExecutionData) => {
    respond(execution);
    await done;
  };
}

describe("restoreWaitAfterFailedCommand", () => {
  beforeEach(() => {
    getByIdMock.mockReset();
    state().reset();
    state().startExecution(EXECUTION_ID);
    state().pauseForButtons("buttons", BUTTON_CONFIG);
    state().resumeFromButtons();
  });
  afterEach(() => vi.restoreAllMocks());

  it("서버가 그대로 입력 대기면 버튼을 다시 띄운다", async () => {
    await startRestore()(waitingExecution());

    expect(getByIdMock).toHaveBeenCalledExactlyOnceWith(EXECUTION_ID);
    expect(state().status).toBe("waiting_for_input");
    expect(state().waitingNodeId).toBe("buttons");
    expect(state().waitingInteractionType).toBe("buttons");
    expect(state().waitingButtonConfig).toEqual(BUTTON_CONFIG);
  });

  it("서버의 실행이 끝났으면 끝난 상태로 맞춘다", async () => {
    await startRestore()(
      waitingExecution({ status: "completed", nodeExecutions: [] }),
    );

    expect(state().status).toBe("completed");
    expect(state().waitingNodeId).toBeNull();
  });

  it("대화 종료가 실패하면 대화 대기를 되살리고 대화를 그대로 둔다", async () => {
    const messages: RawMessage[] = [
      { role: "user", content: "질문" },
      { role: "assistant", content: "답" },
    ];
    state().reset();
    state().startExecution(EXECUTION_ID);
    state().pauseForConversation("ai", { messages });
    state().setConversationMessages(messagesToConversationItems(messages), {
      messages,
    });
    const shown = state().conversationMessages;
    state().resumeFromConversation();

    await startRestore()(
      waitingExecution({
        nodeExecutions: [
          {
            id: "ne-ai",
            executionId: EXECUTION_ID,
            nodeId: "ai",
            status: "waiting_for_input",
            startedAt: "2027-01-02T00:00:01.000Z",
            outputData: {
              config: { mode: "multi_turn" },
              output: { result: { messages } },
              meta: { interactionType: "ai_conversation" },
              status: "waiting_for_input",
            },
            node: { id: "ai", type: "ai_agent", label: "AI" },
          },
        ] as unknown as ExecutionData["nodeExecutions"],
      }),
    );

    expect(state().status).toBe("waiting_for_input");
    expect(state().waitingNodeId).toBe("ai");
    expect(state().waitingInteractionType).toBe("ai_conversation");
    expect(state().conversationMessages.map((item) => item.content)).toEqual(
      shown.map((item) => item.content),
    );
  });

  const moves: [string, () => void][] = [
    [
      "다른 노드가 입력을 기다린다",
      () => state().pauseForForm("next", { fields: [] }),
    ],
    [
      "새 대기에 사용자가 이미 답했다",
      () => {
        state().pauseForButtons("buttons", BUTTON_CONFIG);
        state().resumeFromButtons();
      },
    ],
    [
      "다음 노드가 시작했다",
      () => state().updateNodeStatus("next", { status: "running" }),
    ],
    ["실행이 끝났다", () => state().completeExecution()],
    ["다른 실행을 시작했다", () => state().startExecution("exec-2")],
    ["드로어를 닫았다", () => state().reset()],
  ];
  it.each(moves)("조회하는 사이 %s면 응답을 버린다", async (_name, move) => {
    const respond = startRestore();
    move();
    const before = state();

    await respond(waitingExecution());

    expect(state()).toBe(before);
  });

  it.each([
    ["대기가 내려가지 않은 명령", () => state().pauseForButtons("buttons", {})],
    ["끝난 실행", () => state().failExecution("boom")],
    ["다른 실행", () => state().startExecution("exec-2")],
  ])("%s 에서는 조회하지 않는다", async (_name, move) => {
    move();

    await restoreWaitAfterFailedCommand(EXECUTION_ID);

    expect(getByIdMock).not.toHaveBeenCalled();
  });

  it("조회가 실패하면 화면을 그대로 두고 경고만 남긴다", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    getByIdMock.mockRejectedValueOnce(new Error("Network Error"));
    const before = state();

    await restoreWaitAfterFailedCommand(EXECUTION_ID);

    expect(state()).toBe(before);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
