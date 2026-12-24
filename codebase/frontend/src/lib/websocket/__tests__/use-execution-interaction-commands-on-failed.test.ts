import { describe, it, expect, beforeEach, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";

/**
 * 명령이 실패한 것을 알게 될 때마다 훅이 `onCommandFailed` 를 부른다. 실행 상세 화면은 이 신호를 받은 뒤에만
 * 내용이 같은 폴링 응답을 다시 넣어 입력 대기를 되살린다. 성공했거나 보내지 않은 명령에서는 부르지 않는다.
 */

const { emitMock, onceMock, isConnectedMock, continueExecutionMock } =
  vi.hoisted(() => ({
    emitMock: vi.fn(),
    onceMock: vi.fn(),
    isConnectedMock: vi.fn(() => true),
    continueExecutionMock: vi.fn(),
  }));

vi.mock("../ws-client", () => ({
  getWsClient: () => ({
    emit: emitMock,
    once: onceMock,
    isConnected: isConnectedMock,
  }),
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

vi.mock("@/lib/i18n", () => ({ useT: () => (key: string) => key }));

vi.mock("../../api/executions", () => ({
  executionsApi: { continueExecution: continueExecutionMock },
}));

import {
  useExecutionInteractionCommands,
  type ExecutionInteractionCommands,
} from "../use-execution-interaction-commands";
import { useExecutionStore } from "../../stores/execution-store";

type Send = (commands: ExecutionInteractionCommands) => boolean;

const COMMANDS: Array<[name: string, send: Send]> = [
  ["submitForm", (c) => c.submitForm({ comment: "ok" })],
  ["clickButton", (c) => c.clickButton("btn-a")],
  ["clickContinue", (c) => c.clickContinue()],
  ["sendMessage", (c) => c.sendMessage("node-1", "안녕하세요")],
  ["endConversation", (c) => c.endConversation("node-1")],
  ["retryLastTurn", (c) => c.retryLastTurn("ne-1")],
];

const onCommandFailed = vi.fn();

/** 명령을 보내고, 보냈으면 `true` 를 돌려준다. */
function send(command: Send): boolean {
  const { result } = renderHook(() =>
    useExecutionInteractionCommands("exec-1", onCommandFailed),
  );
  let sent = false;
  act(() => {
    sent = command(result.current);
  });
  return sent;
}

/** 마지막으로 보낸 명령의 ack 를 받은 것처럼 리스너를 부른다. */
function ack(payload: unknown): void {
  const [, listener] = onceMock.mock.lastCall!;
  act(() => listener(payload));
}

async function flushRest(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useExecutionInteractionCommands — onCommandFailed", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isConnectedMock.mockReturnValue(true);
    useExecutionStore.getState().reset();
  });

  it.each(COMMANDS)("%s 의 WS 실패 ack 에서 한 번 부른다", (_name, command) => {
    expect(send(command)).toBe(true);
    expect(onCommandFailed).not.toHaveBeenCalled();

    ack({ success: false });

    expect(onCommandFailed).toHaveBeenCalledTimes(1);
  });

  it.each(COMMANDS)("%s 의 WS 성공 ack 에서는 부르지 않는다", (_name, command) => {
    expect(send(command)).toBe(true);

    ack({ success: true });

    expect(onCommandFailed).not.toHaveBeenCalled();
  });

  it("REST 폼 제출이 실패하면 한 번 부른다", async () => {
    isConnectedMock.mockReturnValue(false);
    continueExecutionMock.mockRejectedValueOnce(new Error("503"));

    expect(send((c) => c.submitForm({ comment: "ok" }))).toBe(true);
    await flushRest();

    expect(onCommandFailed).toHaveBeenCalledTimes(1);
  });

  it("REST 폼 제출이 성공하면 부르지 않는다", async () => {
    isConnectedMock.mockReturnValue(false);
    continueExecutionMock.mockResolvedValueOnce(undefined);

    expect(send((c) => c.submitForm({ comment: "ok" }))).toBe(true);
    await flushRest();

    expect(continueExecutionMock).toHaveBeenCalledTimes(1);
    expect(onCommandFailed).not.toHaveBeenCalled();
  });

  it("소켓이 끊겨 보내지 않은 명령에서는 부르지 않는다", () => {
    isConnectedMock.mockReturnValue(false);

    expect(send((c) => c.clickButton("btn-a"))).toBe(false);

    expect(emitMock).not.toHaveBeenCalled();
    expect(onCommandFailed).not.toHaveBeenCalled();
  });
});
