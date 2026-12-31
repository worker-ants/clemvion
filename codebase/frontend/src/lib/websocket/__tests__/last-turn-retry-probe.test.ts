import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { ExecutionData } from "../../api/executions";
import {
  selectAwaitingLastTurnRetry,
  useExecutionStore,
} from "../../stores/execution-store";
import { createLastTurnRetryProbe } from "../last-turn-retry-probe";

const { getById } = vi.hoisted(() => ({ getById: vi.fn() }));
vi.mock("../../api/executions", () => ({ executionsApi: { getById } }));

const EVENT = { executionId: "exec-1" };

function answer(overrides: Partial<ExecutionData> = {}) {
  return { id: "exec-1", status: "failed", finishedAt: null, ...overrides };
}
const ENDED = answer({ finishedAt: "2026-04-01T00:01:00Z" });

/** 응답이 오는 때를 시험이 정하는 요청. */
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};

const awaiting = () => selectAwaitingLastTurnRetry(useExecutionStore.getState());

describe("createLastTurnRetryProbe — 실패로 끝난 화면에 노드 시작 이벤트가 올 때", () => {
  let disposed: boolean;
  let probe: ReturnType<typeof createLastTurnRetryProbe>;

  beforeEach(() => {
    getById.mockReset();
    disposed = false;
    probe = createLastTurnRetryProbe({
      executionId: "exec-1",
      isDisposed: () => disposed,
    });
    useExecutionStore.getState().reset();
    useExecutionStore.getState().startExecution("exec-1");
    useExecutionStore.getState().failExecution("LLM 429");
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("서버가 재시도 중이라고 답하면 재시도 대기로 바꾼다", async () => {
    getById.mockResolvedValue(answer());
    probe.onNodeStarted(EVENT);
    await flush();
    expect(getById).toHaveBeenCalledWith("exec-1");
    expect(awaiting()).toBe(true);
  });

  it("그사이 재시도 턴이 끝나 실행이 이어지면 실행 중으로 돌린다", async () => {
    getById.mockResolvedValue(answer({ status: "running" }));
    probe.onNodeStarted(EVENT);
    await flush();
    expect(useExecutionStore.getState().status).toBe("running");
  });

  it("끝난 실행이면(실패 뒤 늦게 온 이벤트) 그대로 둔다", async () => {
    getById.mockResolvedValue(ENDED);
    probe.onNodeStarted(EVENT);
    await flush();
    expect(useExecutionStore.getState().status).toBe("failed");
    expect(awaiting()).toBe(false);
  });

  it("답을 기다리는 동안 실행 종료 이벤트가 오면 그 답을 버린다", async () => {
    const request = deferred();
    getById.mockReturnValue(request.promise);
    probe.onNodeStarted(EVENT);
    probe.onExecutionEnded(EVENT);
    request.resolve(answer());
    await flush();
    expect(awaiting()).toBe(false);
  });

  it("다른 실행의 종료 이벤트로는 답을 버리지 않는다", async () => {
    const request = deferred();
    getById.mockReturnValue(request.promise);
    probe.onNodeStarted(EVENT);
    probe.onExecutionEnded({ executionId: "exec-2" });
    request.resolve(answer());
    await flush();
    expect(awaiting()).toBe(true);
  });

  it("이벤트가 이어서 와도 요청은 하나만 보낸다", async () => {
    getById.mockResolvedValue(answer());
    probe.onNodeStarted(EVENT);
    probe.onNodeStarted(EVENT);
    probe.onNodeStarted(EVENT);
    await flush();
    expect(getById).toHaveBeenCalledTimes(1);
    expect(awaiting()).toBe(true);
  });

  it("답을 기다리는 동안 새 이벤트가 왔는데 답이 끝난 실행이면 한 번 더 묻는다", async () => {
    const request = deferred();
    getById.mockReturnValueOnce(request.promise).mockResolvedValue(answer());
    probe.onNodeStarted(EVENT);
    probe.onNodeStarted(EVENT);
    request.resolve(ENDED);
    await flush();
    expect(getById).toHaveBeenCalledTimes(2);
    expect(awaiting()).toBe(true);
  });

  it("요청이 실패하면 그대로 두고 다음 이벤트에서 다시 묻는다", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    getById.mockRejectedValueOnce(new Error("network")).mockResolvedValue(answer());
    probe.onNodeStarted(EVENT);
    await flush();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(awaiting()).toBe(false);
    probe.onNodeStarted(EVENT);
    await flush();
    expect(awaiting()).toBe(true);
  });

  it("화면이 닫힌 뒤 온 답은 버린다", async () => {
    const request = deferred();
    getById.mockReturnValue(request.promise);
    probe.onNodeStarted(EVENT);
    disposed = true;
    request.resolve(answer());
    await flush();
    expect(awaiting()).toBe(false);
  });

  it("답을 기다리는 동안 화면이 다른 상태로 넘어갔으면 그대로 둔다", async () => {
    const request = deferred();
    getById.mockReturnValue(request.promise);
    probe.onNodeStarted(EVENT);
    useExecutionStore.getState().pauseForForm("form-1", { fields: [] });
    request.resolve(answer({ status: "running" }));
    await flush();
    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
  });

  it.each([
    ["다른 실행의 이벤트", { executionId: "exec-2" }, () => {}],
    [
      "이미 재시도 대기",
      EVENT,
      () => useExecutionStore.getState().markLastTurnRetryPending("ne-r"),
    ],
    [
      "실행 중인 화면",
      EVENT,
      () => useExecutionStore.getState().startExecution("exec-1"),
    ],
    [
      "완료된 화면",
      EVENT,
      () => useExecutionStore.getState().completeExecution(),
    ],
  ])("%s 이면 묻지 않는다", (_label, event, arrange) => {
    arrange();
    probe.onNodeStarted(event);
    expect(getById).not.toHaveBeenCalled();
  });
});
