import { describe, it, expect, beforeEach, vi, type Mock } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { useExecutionEvents } from "../use-execution-events";
import { applyExecutionSnapshot } from "../apply-execution-snapshot";
import { nextRealtimePhase } from "../realtime-phase";
import {
  useExecutionStore,
  selectAwaitingLastTurnRetry,
  selectSortedNodeResults,
} from "../../stores/execution-store";
import { useSopTraceStore } from "../../stores/sop-trace-store";

// Mock ws-client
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

// Mock API client. 토큰이 없을 때 갱신을 기다리는 경로를 시험하려고 값을 바꿀 수 있게 둔다
// (`vi.resetAllMocks` 가 구현을 지우지 않도록 vi.fn 대신 hoisted 객체를 쓴다).
const { tokenState } = vi.hoisted(() => ({
  tokenState: {
    access: "test-token" as string | null,
    refresh: (): Promise<string | null> => Promise.resolve(null),
  },
}));
vi.mock("../../api/client", () => ({
  getAccessToken: () => tokenState.access,
  ensureFreshAccessToken: () => tokenState.refresh(),
}));

// Mock node-definitions
vi.mock("../../node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return {
    getNodeDefinition: (type: string) => {
      const defs: Record<string, { category: string } | undefined> = {
        table: { category: "presentation" },
        chart: { category: "presentation" },
        form: { category: "presentation" },
        if_else: { category: "logic" },
        http_request: { category: "integration" },
        manual_trigger: { category: "trigger" },
      };
      return {
        category: "unknown",
        ...defs[type],
        ...NODE_CAPABILITIES[type],
      };
    },
  };
});

const { mockGetById } = vi.hoisted(() => ({ mockGetById: vi.fn() }));
vi.mock("../../api/executions", () => ({
  executionsApi: { getById: mockGetById },
}));

// Mock sonner toast — Fix D 회귀 fix 검증용. toast 호출 / dismiss 추적.
// vi.hoisted 로 vi.mock 의 hoisting 시점에서 접근 가능하도록 한다.
const { mockToast } = vi.hoisted(() => ({
  mockToast: {
    warning: vi.fn(),
    dismiss: vi.fn(),
  },
}));
vi.mock("sonner", () => ({
  toast: mockToast,
}));

/**
 * Pulls the handler the hook registered for `eventName` out of the mock
 * client's `.on` call list. Tests use this to fire simulated WS events.
 */
function getHandler(eventName: string): (data: unknown) => void {
  const onCalls = (mockClient.on as Mock).mock.calls;
  const match = onCalls.find((c: unknown[]) => c[0] === eventName);
  return match?.[1] as (data: unknown) => void;
}

/** 훅이 `eventName` 에 단 핸들러를 등록 순서대로 모두 부른다. */
function emitToAll(eventName: string, data: unknown): void {
  for (const [name, handler] of (mockClient.on as Mock).mock.calls) {
    if (name === eventName) (handler as (data: unknown) => void)(data);
  }
}

/** Fire the `execution.snapshot` WS event with a full execution payload. */
function emitSnapshot(execution: Record<string, unknown>): void {
  const handler = getHandler("execution.snapshot");
  handler({ executionId: execution.id, execution });
}

/** 실행 응답. 끝난 상태에는 서버처럼 종료 시각을 채운다(재시도 중인 `failed` 만 비어 있다). */
function createMockExecution(overrides: Record<string, unknown> = {}) {
  const ended = ["completed", "failed", "cancelled"].includes(
    String(overrides.status),
  );
  return {
    id: "exec-1",
    workflowId: "wf-1",
    status: "running",
    error: null,
    nodeExecutions: [],
    inputData: {},
    outputData: null,
    startedAt: "2026-04-01T00:00:00Z",
    finishedAt: ended ? "2026-04-01T00:01:00Z" : null,
    durationMs: null,
    ...overrides,
  };
}

describe("useExecutionEvents", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useExecutionStore.setState({
      executionId: null,
      cancelledExecutionId: null,
      status: "idle",
      nodeStatuses: new Map(),
      nodeResults: [],
      startedAt: null,
      waitingNodeId: null,
      waitingFormConfig: null,
      selectedResultNodeId: null,
    });
    mockClient.waitForConnect.mockResolvedValue(undefined);
    mockClient.isConnected.mockReturnValue(true);
    tokenState.access = "test-token";
    tokenState.refresh = () => Promise.resolve(null);
  });

  it("does nothing when executionId is null", () => {
    renderHook(() => useExecutionEvents({ executionId: null }));
    expect(mockClient.connect).not.toHaveBeenCalled();
  });

  it("connects and subscribes when executionId is provided", async () => {
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    expect(mockClient.connect).toHaveBeenCalledWith("test-token");
    await waitFor(() => {
      expect(mockClient.subscribe).toHaveBeenCalledWith("execution:exec-1");
    });
  });

  it("binds all event handlers", () => {
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    const boundEvents = (mockClient.on as Mock).mock.calls.map(
      (c: unknown[]) => c[0],
    );
    expect(boundEvents).toContain("execution.started");
    expect(boundEvents).toContain("execution.completed");
    expect(boundEvents).toContain("execution.failed");
    expect(boundEvents).toContain("execution.cancelled");
    expect(boundEvents).toContain("execution.node.started");
    expect(boundEvents).toContain("execution.node.completed");
    expect(boundEvents).toContain("execution.node.failed");
    expect(boundEvents).toContain("execution.node.skipped");
    expect(boundEvents).toContain("execution.node.cancelled");
    expect(boundEvents).toContain("execution.waiting_for_input");
    expect(boundEvents).toContain("execution.resumed");
    expect(boundEvents).toContain("execution.snapshot");
  });

  // M-6 (06 concurrency) — 이중 등록 방어. bind 헬퍼가 등록 직전 동일 (event,
  // handler) 를 off 한 뒤 on 하므로, 각 이벤트에서 off 된 핸들러 참조가 on 된
  // 참조와 정확히 일치한다(멱등 등록 — StrictMode 이중 mount 에도 리스너 1개).
  it("registers each handler off-before-on (이중 등록 방어)", () => {
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    const onCalls = (mockClient.on as Mock).mock.calls;
    const offCalls = (mockClient.off as Mock).mock.calls;
    for (const event of [
      "execution.started",
      "execution.node.completed",
      "execution.snapshot",
    ]) {
      const onEntry = onCalls.find((c: unknown[]) => c[0] === event);
      const offEntry = offCalls.find((c: unknown[]) => c[0] === event);
      expect(onEntry).toBeDefined();
      expect(offEntry).toBeDefined();
      // 등록 시점에 동일 핸들러 참조를 off 후 on.
      expect(offEntry![1]).toBe(onEntry![1]);
    }
  });

  // m-5 (06 concurrency) — snapshot 도착 시 warning toast 를 즉시 dismiss 하지 않고
  // ~1s 지연(hysteresis)해 reconnect flap 깜빡임을 막는다.
  it("delays warning dismiss ~1s after snapshot (hysteresis)", () => {
    vi.useFakeTimers();
    try {
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      // 10s 무-snapshot → warning toast.
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(mockToast.warning).toHaveBeenCalled();

      mockToast.dismiss.mockClear();
      // snapshot 도착 → realtimePhase=receiving → dismiss 를 1s 지연 예약.
      act(() => {
        emitSnapshot(createMockExecution());
      });
      // 1s 전 — 아직 dismiss 안 됨(hysteresis).
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(mockToast.dismiss).not.toHaveBeenCalled();
      // 1s 경과 — dismiss.
      act(() => {
        vi.advanceTimersByTime(600);
      });
      expect(mockToast.dismiss).toHaveBeenCalledWith("ws-connection-warning");
    } finally {
      vi.useRealTimers();
    }
  });

  it("handles execution.waiting_for_input WS event", async () => {
    useExecutionStore.getState().startExecution("exec-1");

    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    // Find the registered handler for waiting_for_input
    const onCalls = (mockClient.on as Mock).mock.calls;
    const waitingHandler = onCalls.find(
      (c: unknown[]) => c[0] === "execution.waiting_for_input",
    )?.[1] as (data: unknown) => void;

    expect(waitingHandler).toBeDefined();

    // Simulate the event
    waitingHandler({
      waitingNodeId: "form-1",
      waitingNodeType: "form",
      nodeOutput: {
        type: "form",
        formConfig: { fields: [{ name: "name", type: "text", label: "Name" }] },
      },
    });

    const state = useExecutionStore.getState();
    expect(state.status).toBe("waiting_for_input");
    expect(state.waitingNodeId).toBe("form-1");
    expect(state.waitingFormConfig).toEqual({
      fields: [{ name: "name", type: "text", label: "Name" }],
    });

    // Verify nodeResults is updated with waiting_for_input status
    const results = useExecutionStore.getState().nodeResults;
    const formResult = results.find((r) => r.nodeId === "form-1");
    expect(formResult).toBeDefined();
    expect(formResult?.status).toBe("waiting_for_input");
    expect(formResult?.nodeType).toBe("form");

    // Verify nodeStatuses is updated
    expect(state.nodeStatuses.get("form-1")?.status).toBe("waiting_for_input");
  });

  // NERV Task CLE-T-3SMSHG — 첫 AI 대기 이벤트의 최상위 디버그 필드는 `initialTurnDebug` 다.
  // `nodeOutput.meta.turnDebug`(배열)와 이름이 겹치지 않게 바꿨다. 스레드 스냅샷이 없을 때의
  // 레거시 폴백이 새 이름에서 Turn 1 디버그와 모델을 읽는다.
  describe("AI 첫 대기의 레거시 폴백 디버그", () => {
    function emitAiWaiting(extra: Record<string, unknown>) {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const handler = (mockClient.on as Mock).mock.calls.find(
        (c: unknown[]) => c[0] === "execution.waiting_for_input",
      )?.[1] as (data: unknown) => void;
      handler({
        waitingNodeId: "agent-1",
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeOutput: {
          conversationConfig: {
            turnCount: 1,
            messages: [
              { role: "user", content: "hi" },
              { role: "assistant", content: "hello" },
            ],
          },
        },
        ...extra,
      });
      return useExecutionStore
        .getState()
        .conversationMessages.find((m) => m.type === "assistant");
    }

    it("initialTurnDebug 에서 Turn 1 호출 디버그와 모델을 읽는다", () => {
      const assistant = emitAiWaiting({
        initialTurnDebug: {
          llmCalls: { llmCalls: [{ durationMs: 42 }] },
          metadata: { model: "model-x" },
        },
      });
      expect(assistant).toMatchObject({
        durationMs: 42,
        metadata: { model: "model-x" },
      });
    });

    it("옛 최상위 turnDebug 는 읽지 않는다", () => {
      const assistant = emitAiWaiting({
        turnDebug: {
          llmCalls: { llmCalls: [{ durationMs: 42 }] },
          metadata: { model: "model-x" },
        },
      });
      expect(assistant).toBeDefined();
      expect(assistant!.durationMs).toBeUndefined();
      expect(assistant!.metadata?.model).toBeUndefined();
    });
  });

  it("does not overwrite completed status with running (event order reversal)", async () => {
    useExecutionStore.getState().startExecution("exec-1");

    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    const onCalls = (mockClient.on as Mock).mock.calls;
    const nodeCompletedHandler = onCalls.find(
      (c: unknown[]) => c[0] === "execution.node.completed",
    )?.[1] as (data: unknown) => void;
    const nodeStartedHandler = onCalls.find(
      (c: unknown[]) => c[0] === "execution.node.started",
    )?.[1] as (data: unknown) => void;

    // Completed arrives first (out of order)
    nodeCompletedHandler({
      nodeId: "node-1",
      duration: 100,
      nodeType: "http_request",
      nodeLabel: "Fetch",
      output: { status: 200 },
    });

    expect(useExecutionStore.getState().nodeStatuses.get("node-1")?.status).toBe("completed");

    // Started arrives late — should NOT overwrite completed
    nodeStartedHandler({
      nodeId: "node-1",
      nodeType: "http_request",
      nodeLabel: "Fetch",
    });

    expect(useExecutionStore.getState().nodeStatuses.get("node-1")?.status).toBe("completed");
  });

  it("adds ALL node results from node.completed WS event (not just presentation)", async () => {
    useExecutionStore.getState().startExecution("exec-1");

    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    const onCalls = (mockClient.on as Mock).mock.calls;
    const nodeCompletedHandler = onCalls.find(
      (c: unknown[]) => c[0] === "execution.node.completed",
    )?.[1] as (data: unknown) => void;

    expect(nodeCompletedHandler).toBeDefined();

    // Presentation node
    nodeCompletedHandler({
      nodeId: "table-1",
      duration: 100,
      nodeType: "table",
      nodeLabel: "My Table",
      output: { type: "table", rows: [{ a: 1 }], columns: ["a"] },
    });

    // Non-presentation node (logic)
    nodeCompletedHandler({
      nodeId: "logic-1",
      duration: 50,
      nodeType: "if_else",
      nodeLabel: "Branch",
      output: { port: "true", data: {} },
    });

    // Integration node
    nodeCompletedHandler({
      nodeId: "http-1",
      duration: 200,
      nodeType: "http_request",
      nodeLabel: "Fetch Users",
      output: { statusCode: 200, body: {} },
    });

    const results = useExecutionStore.getState().nodeResults;
    expect(results).toHaveLength(3);
    expect(results[0].nodeType).toBe("table");
    expect(results[0].nodeCategory).toBe("presentation");
    expect(results[1].nodeType).toBe("if_else");
    expect(results[1].nodeCategory).toBe("logic");
    expect(results[2].nodeType).toBe("http_request");
    expect(results[2].nodeCategory).toBe("integration");
  });

  it("keeps the original error of a node that completed with its default output", () => {
    useExecutionStore.getState().startExecution("exec-1");

    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    const nodeCompletedHandler = (mockClient.on as Mock).mock.calls.find(
      (c: unknown[]) => c[0] === "execution.node.completed",
    )?.[1] as (data: unknown) => void;

    nodeCompletedHandler({
      nodeId: "http-1",
      nodeExecutionId: "11111111-1111-4111-8111-111111111111",
      nodeType: "http_request",
      output: { fallback: true },
      error: "upstream timed out",
    });

    const state = useExecutionStore.getState();
    expect(state.nodeStatuses.get("http-1")).toMatchObject({
      status: "completed",
      error: "upstream timed out",
    });
    expect(state.nodeResults[0]).toMatchObject({
      status: "completed",
      error: "upstream timed out",
      outputData: { fallback: true },
    });

    // 반복 본문에서 다음 회차가 성공하면 경고를 남기지 않는다.
    nodeCompletedHandler({
      nodeId: "http-1",
      nodeExecutionId: "22222222-2222-4222-8222-222222222222",
      nodeType: "http_request",
      output: { ok: true },
    });
    expect(
      useExecutionStore.getState().nodeStatuses.get("http-1")?.error,
    ).toBeUndefined();
  });

  it("adds node results from node.started WS event", async () => {
    useExecutionStore.getState().startExecution("exec-1");

    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    const onCalls = (mockClient.on as Mock).mock.calls;
    const nodeStartedHandler = onCalls.find(
      (c: unknown[]) => c[0] === "execution.node.started",
    )?.[1] as (data: unknown) => void;

    nodeStartedHandler({
      nodeId: "node-1",
      nodeType: "http_request",
      nodeLabel: "Fetch API",
    });

    const results = useExecutionStore.getState().nodeResults;
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe("running");
    expect(results[0].nodeType).toBe("http_request");
  });

  // Loop body 의 같은 nodeId 가 N번 실행될 때 후속 iter 의 NODE_STARTED 가
  // out-of-order guard 에 막혀 store add 가 차단되면 row 의 startedAt 이
  // 누락되어 selectSortedNodeResults 이 timeline 끝으로 sink 시키는 회귀 가드 (PR-B
  // hotfix #4 — Loop iter timeline 순서 회귀).
  it("preserves startedAt for every iteration of the same nodeId (Loop body)", async () => {
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    const onCalls = (mockClient.on as Mock).mock.calls;
    const startedHandler = onCalls.find(
      (c: unknown[]) => c[0] === "execution.node.started",
    )?.[1] as (data: unknown) => void;
    const completedHandler = onCalls.find(
      (c: unknown[]) => c[0] === "execution.node.completed",
    )?.[1] as (data: unknown) => void;

    const fire = (
      nodeExecId: string,
      startedAt: string,
      label: "iter1" | "iter2" | "iter3",
    ) => {
      startedHandler({
        nodeExecutionId: nodeExecId,
        nodeId: "loop-body",
        nodeType: "transform",
        nodeLabel: "반복 브릿지",
        startedAt,
      });
      completedHandler({
        nodeExecutionId: nodeExecId,
        nodeId: "loop-body",
        nodeType: "transform",
        nodeLabel: "반복 브릿지",
        duration: 4,
        output: { iter: label },
      });
    };

    // sanitizeUuid 가 UUID format 만 통과하므로 실제 UUID 사용.
    const ITER1 = "164fd9d1-5f54-4789-8277-4e210f1969e8";
    const ITER2 = "85f48254-e3f1-44e5-80ae-1fc3c1e990ed";
    const ITER3 = "e2606475-733b-4b92-b72e-e8e41dad9fa0";
    const DONE = "3c3390ae-5995-43d0-bd54-041a7fa0f9c9";

    fire(ITER1, "2026-05-09T00:20:38.972Z", "iter1");
    fire(ITER2, "2026-05-09T00:20:38.982Z", "iter2");
    fire(ITER3, "2026-05-09T00:20:38.990Z", "iter3");

    // done port 의 후속 노드 (다른 nodeId).
    startedHandler({
      nodeExecutionId: DONE,
      nodeId: "result-display",
      nodeType: "template",
      nodeLabel: "반복문 결과 표시",
      startedAt: "2026-05-09T00:20:38.999Z",
    });
    completedHandler({
      nodeExecutionId: DONE,
      nodeId: "result-display",
      nodeType: "template",
      nodeLabel: "반복문 결과 표시",
      duration: 4,
    });

    const results = useExecutionStore.getState().nodeResults;
    // iter 별 row 가 모두 보존되어야 한다 (총 4개: iter 1/2/3 + 결과 표시).
    expect(results).toHaveLength(4);

    // 모든 row 의 startedAt 이 set 되어 있어야 한다 — undefined 회귀 차단.
    for (const r of results) {
      expect(r.startedAt).toBeTruthy();
    }

    // selectSortedNodeResults 결과가 backend 의 ASC 순서를 그대로 따라야 한다.
    expect(
      selectSortedNodeResults(results).map((r) => r.nodeExecutionId),
    ).toEqual([ITER1, ITER2, ITER3, DONE]);

    // nodeStatuses 의 status 다운그레이드 차단 의도는 보존: 마지막 NODE_COMPLETED
    // 가 통과해서 "completed" 로 남아야 한다.
    expect(
      useExecutionStore.getState().nodeStatuses.get("loop-body")?.status,
    ).toBe("completed");
  });

  it("adds node results from node.failed WS event", async () => {
    useExecutionStore.getState().startExecution("exec-1");

    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    const onCalls = (mockClient.on as Mock).mock.calls;
    const nodeFailedHandler = onCalls.find(
      (c: unknown[]) => c[0] === "execution.node.failed",
    )?.[1] as (data: unknown) => void;

    nodeFailedHandler({
      nodeId: "node-1",
      error: "Timeout",
      nodeType: "http_request",
      nodeLabel: "Fetch API",
    });

    const results = useExecutionStore.getState().nodeResults;
    expect(results).toHaveLength(1);
    expect(results[0].status).toBe("failed");
    expect(results[0].error).toBe("Timeout");
  });

  // PR-B hotfix #6 — backend 가 NODE_COMPLETED/FAILED/SKIPPED payload 에
  // startedAt 을 동봉하도록 일관성 강화. NODE_STARTED race miss / 재연결
  // 등으로 store 에 prior row 가 없는 시나리오에서도 row 의 startedAt 이
  // 누락되지 않아 selectSortedNodeResults 정렬이 정상 동작.
  it("uses payload.startedAt when NODE_COMPLETED arrives without a prior NODE_STARTED row", () => {
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    const onCalls = (mockClient.on as Mock).mock.calls;
    const completedHandler = onCalls.find(
      (c: unknown[]) => c[0] === "execution.node.completed",
    )?.[1] as (data: unknown) => void;

    completedHandler({
      nodeExecutionId: "164fd9d1-5f54-4789-8277-4e210f1969e8",
      nodeId: "node-1",
      nodeType: "transform",
      nodeLabel: "변환",
      duration: 5,
      output: { ok: true },
      startedAt: "2026-05-09T00:20:38.972Z",
    });

    const results = useExecutionStore.getState().nodeResults;
    expect(results).toHaveLength(1);
    expect(results[0].startedAt).toBe("2026-05-09T00:20:38.972Z");
  });

  it("uses payload.startedAt when NODE_FAILED arrives without a prior row (race miss)", () => {
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    const onCalls = (mockClient.on as Mock).mock.calls;
    const failedHandler = onCalls.find(
      (c: unknown[]) => c[0] === "execution.node.failed",
    )?.[1] as (data: unknown) => void;

    failedHandler({
      nodeExecutionId: "85f48254-e3f1-44e5-80ae-1fc3c1e990ed",
      nodeId: "node-x",
      nodeType: "http_request",
      nodeLabel: "Fetch",
      error: "Timeout",
      startedAt: "2026-05-09T00:20:39.100Z",
    });

    const results = useExecutionStore.getState().nodeResults;
    expect(results).toHaveLength(1);
    expect(results[0].startedAt).toBe("2026-05-09T00:20:39.100Z");
  });

  // 실행 상세 화면은 노드 정의를 받은 뒤에 ID 를 넘긴다(CLE-EXEC-PREVIEW-STORE). 그 사이의 이벤트는 구독 전이라 오지
  // 않고, 구독 직후 서버가 보내는 스냅샷에 그동안 바뀐 상태가 모두 들어 있다.
  it("ID 를 늦게 받으면 그때 구독하고 스냅샷과 이벤트를 온 순서대로 반영한다", async () => {
    const { rerender } = renderHook(
      ({ executionId }: { executionId: string | null }) =>
        useExecutionEvents({ executionId }),
      { initialProps: { executionId: null as string | null } },
    );
    await act(async () => {});
    expect(mockClient.subscribe).not.toHaveBeenCalled();
    expect(mockClient.on).not.toHaveBeenCalled();

    rerender({ executionId: "exec-1" });
    await waitFor(() =>
      expect(mockClient.subscribe).toHaveBeenCalledWith("execution:exec-1"),
    );
    const row = (id: string, type: string, status: string) => ({
      id: `ne-${id}`,
      executionId: "exec-1",
      nodeId: id,
      status,
      error: null,
      startedAt: "2026-04-01T00:00:00Z",
      node: { id, type, label: id },
    });
    act(() =>
      emitSnapshot(
        createMockExecution({
          nodeExecutions: [
            row("fetch", "http_request", "completed"),
            row("agent", "ai_agent", "running"),
          ],
        }),
      ),
    );
    expect(
      useExecutionStore.getState().nodeStatuses.get("fetch")?.status,
    ).toBe("completed");

    act(() =>
      getHandler("execution.waiting_for_input")({
        waitingNodeId: "agent",
        waitingNodeType: "ai_agent",
        nodeOutput: {
          conversationConfig: {
            messages: [{ role: "user", content: "안녕하세요" }],
          },
        },
      }),
    );
    const state = useExecutionStore.getState();
    expect(state.nodeStatuses.get("fetch")?.status).toBe("completed");
    expect(state.waitingNodeId).toBe("agent");
    expect(state.waitingInteractionType).toBe("ai_conversation");
  });

  it("binds the execution.snapshot handler", () => {
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
    expect(getHandler("execution.snapshot")).toBeDefined();
  });

  it("updates store to completed when snapshot reports a completed execution", () => {
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    emitSnapshot(
      createMockExecution({
        status: "completed",
        finishedAt: "2026-04-01T00:00:02Z",
        durationMs: 2000,
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "node-1",
            status: "completed",
            durationMs: 100,
            error: null,
            inputData: { url: "https://example.com" },
            startedAt: "2026-04-01T00:00:00Z",
            finishedAt: "2026-04-01T00:00:00.1Z",
            node: { id: "node-1", type: "http_request", label: "Fetch" },
          },
          {
            id: "ne-2",
            executionId: "exec-1",
            nodeId: "node-2",
            status: "completed",
            durationMs: 200,
            error: null,
            inputData: { rows: [] },
            startedAt: "2026-04-01T00:00:00.1Z",
            finishedAt: "2026-04-01T00:00:00.3Z",
            node: { id: "node-2", type: "table", label: "Results" },
          },
        ],
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.status).toBe("completed");
    expect(state.nodeStatuses.get("node-1")?.status).toBe("completed");
    expect(state.nodeStatuses.get("node-1")?.duration).toBe(100);
    expect(state.nodeStatuses.get("node-2")?.status).toBe("completed");

    expect(state.nodeResults).toHaveLength(2);
    // Store now keeps arrival order; chronological order is derived on read.
    const sorted = selectSortedNodeResults(state.nodeResults);
    expect(sorted[0].nodeType).toBe("http_request");
    expect(sorted[0].inputData).toEqual({ url: "https://example.com" });
    expect(sorted[1].nodeType).toBe("table");
    expect(sorted[1].inputData).toEqual({ rows: [] });
  });

  it("updates store to failed when snapshot reports a failed execution", () => {
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    emitSnapshot(
      createMockExecution({
        status: "failed",
        error: { message: "Node C timeout" },
        nodeExecutions: [
          {
            id: "ne-2",
            executionId: "exec-1",
            nodeId: "node-2",
            status: "failed",
            durationMs: 30000,
            error: { message: "Connection timeout" },
            startedAt: "2026-04-01T00:00:00.05Z",
            finishedAt: "2026-04-01T00:00:30.05Z",
            node: { id: "node-2", type: "http_request", label: "Fetch" },
          },
        ],
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.status).toBe("failed");
    expect(state.nodeStatuses.get("node-2")?.status).toBe("failed");
    expect(state.nodeStatuses.get("node-2")?.error).toBe("Connection timeout");
  });

  it("maps a cancelled snapshot to failed", () => {
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    emitSnapshot(createMockExecution({ status: "cancelled" }));

    expect(useExecutionStore.getState().status).toBe("failed");
  });

  it("reconstructs waiting_for_input state from snapshot", () => {
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    emitSnapshot(
      createMockExecution({
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: "ne-2",
            executionId: "exec-1",
            nodeId: "form-node",
            status: "waiting_for_input",
            durationMs: null,
            error: null,
            startedAt: "2026-04-01T00:00:00.05Z",
            finishedAt: null,
            outputData: { type: "form", formConfig: { fields: [] } },
            node: { id: "form-node", type: "form", label: "Approval" },
          },
        ],
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.nodeStatuses.get("form-node")?.status).toBe("waiting_for_input");
    expect(state.status).toBe("waiting_for_input");
    expect(state.waitingNodeId).toBe("form-node");
  });

  it("rehydrates structured form shape from snapshot", () => {
    const formConfig = {
      title: "입력폼",
      description: "테스트 폼이에요",
      notes: "",
      errorPolicy: "stop",
      fields: [
        { name: "useful", type: "number", label: "만족도 (1~5)", required: true },
      ],
    };
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    emitSnapshot(
      createMockExecution({
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "form-node",
            status: "waiting_for_input",
            durationMs: null,
            error: null,
            startedAt: "2026-04-01T00:00:00Z",
            finishedAt: null,
            outputData: {
              config: formConfig,
              output: null,
              status: "waiting_for_input",
              meta: { interactionType: "form" },
            },
            node: { id: "form-node", type: "form", label: "Form" },
          },
        ],
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.waitingInteractionType).toBe("form");
    expect(state.waitingNodeId).toBe("form-node");
    expect(state.waitingFormConfig).toEqual(formConfig);
  });

  it("rehydrates structured buttons shape from snapshot", () => {
    const btnConfig = {
      buttons: [{ id: "b1", label: "Yes", type: "port" }],
    };
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    emitSnapshot(
      createMockExecution({
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "btn-node",
            status: "waiting_for_input",
            durationMs: null,
            error: null,
            startedAt: "2026-04-01T00:00:00Z",
            finishedAt: null,
            outputData: {
              config: btnConfig,
              output: null,
              status: "waiting_for_input",
              meta: { interactionType: "buttons" },
            },
            node: { id: "btn-node", type: "table", label: "Buttons" },
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().waitingInteractionType).toBe("buttons");
    expect(useExecutionStore.getState().waitingButtonConfig).toEqual(btnConfig);
  });

  it("rehydrates legacy flat form shape from snapshot (backward compat)", () => {
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    emitSnapshot(
      createMockExecution({
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "form-node",
            status: "waiting_for_input",
            durationMs: null,
            error: null,
            startedAt: "2026-04-01T00:00:00Z",
            finishedAt: null,
            outputData: { type: "form", formConfig: { fields: [{ name: "x", type: "text", label: "X" }] } },
            node: { id: "form-node", type: "form", label: "Form" },
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().waitingInteractionType).toBe("form");
    expect(useExecutionStore.getState().waitingFormConfig).toEqual({
      fields: [{ name: "x", type: "text", label: "X" }],
    });
  });

  // PR-B hotfix #3 — meta.interactionType 누락 시 nodeType 기반 fallback 으로
  // store 의 waitingInteractionType 이 정확히 hydrate 되어야 한다. 누락 시
  // page.tsx 의 isWaitingButtons=false 가 되어 Carousel Preview 탭의 버튼이
  // 콜백 없이 disabled 로 그려지는 회귀 발생.
  it("infers buttons interaction from carousel nodeType when meta.interactionType is missing", () => {
    const btnConfig = {
      buttons: [{ id: "b1", label: "Logic 노드 테스트", type: "port" }],
    };
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    emitSnapshot(
      createMockExecution({
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            status: "waiting_for_input",
            durationMs: null,
            error: null,
            startedAt: "2026-04-01T00:00:00Z",
            finishedAt: null,
            // meta.interactionType 누락 — backend 가 빠뜨린 시나리오. envelope
            // shape 만으로는 'buttons' 분기를 알 수 없으나 nodeType==='carousel'
            // 로 fallback 하여 정확히 판정.
            outputData: {
              config: btnConfig,
              output: null,
              status: "waiting_for_input",
            },
            node: {
              id: "carousel-node",
              type: "carousel",
              label: "카테고리 선택",
            },
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().waitingInteractionType).toBe("buttons");
    expect(useExecutionStore.getState().waitingButtonConfig).toEqual(btnConfig);
  });

  // Carousel buttons-disabled bug fix (2026-05-09) — handleSnapshot 의
  // 마지막 fallback 강화. REST `/executions/:id` 응답이 `nodeExecutions[].node`
  // 객체를 nest 하지 않거나 (TypeORM eager load 누락 / select fields 제한 등),
  // 대신 row 자체에 `nodeType` 필드만 있는 경우에도 buttons 분기 가능해야 한다.
  it("infers buttons interaction from waitingNode.nodeType when node object is missing", () => {
    const btnConfig = {
      buttons: [{ id: "b1", label: "Logic 노드 테스트", type: "port" }],
    };
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    emitSnapshot(
      createMockExecution({
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            // node 객체 누락 — REST API 가 relation 을 eager load 하지 않은
            // 시나리오. 대신 nodeType 가 row 자체에 있다 (응답 shape 변형).
            nodeType: "carousel",
            status: "waiting_for_input",
            durationMs: null,
            error: null,
            startedAt: "2026-04-01T00:00:00Z",
            finishedAt: null,
            outputData: {
              config: btnConfig,
              output: null,
              status: "waiting_for_input",
            },
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().waitingInteractionType).toBe("buttons");
    expect(useExecutionStore.getState().waitingButtonConfig).toEqual(btnConfig);
  });

  // Carousel buttons-disabled bug fix — handleWaitingForInput 의 nodeType
  // fallback. backend 가 (가설 1 의 race window 또는 향후 회귀로) WS payload 의
  // top-level `interactionType` 과 `nodeOutput.interactionType` 을 모두 누락
  // 했다고 가정. `payload.waitingNodeType: 'carousel'` 만 있어도 정확히
  // 'buttons' 분기로 흘러가야 한다.
  it("infers buttons interaction from payload.waitingNodeType when interactionType is missing", () => {
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    const handler = getHandler("execution.waiting_for_input");
    handler({
      waitingNodeId: "carousel-node",
      waitingNodeType: "carousel",
      waitingNodeLabel: "카테고리 선택",
      nodeExecutionId: "ne-1",
      startedAt: "2026-04-01T00:00:00Z",
      // interactionType / buttonConfig 모두 누락 — backend 가 payload 를
      // 빠뜨린 시나리오를 시뮬.
      nodeOutput: {
        // nodeOutput 자체에도 interactionType 명시 없음.
      },
    });

    expect(useExecutionStore.getState().waitingInteractionType).toBe("buttons");
    expect(useExecutionStore.getState().waitingNodeId).toBe("carousel-node");
  });

  // Loop body 가 같은 nodeId 의 여러 NodeExecution row (iter 1/2/3) 를
  // 가질 때 snapshot reconcile 이 nodeStatuses 가드로 후속 iter row 의
  // addNodeResult 까지 차단하던 회귀 가드 (PR-B hotfix #5 — handleNodeStarted
  // 와 같은 패턴이 snapshot 경로에도 존재).
  it("rehydrates every iteration row from snapshot (Loop body, same nodeId)", () => {
    const ITER1 = "164fd9d1-5f54-4789-8277-4e210f1969e8";
    const ITER2 = "85f48254-e3f1-44e5-80ae-1fc3c1e990ed";
    const ITER3 = "e2606475-733b-4b92-b72e-e8e41dad9fa0";
    const DONE = "3c3390ae-5995-43d0-bd54-041a7fa0f9c9";

    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    emitSnapshot(
      createMockExecution({
        status: "completed",
        nodeExecutions: [
          {
            id: ITER1,
            executionId: "exec-1",
            nodeId: "loop-body",
            status: "completed",
            durationMs: 4,
            error: null,
            startedAt: "2026-05-09T00:20:38.972Z",
            finishedAt: "2026-05-09T00:20:38.976Z",
            outputData: { iter: 1 },
            node: { id: "loop-body", type: "transform", label: "반복 브릿지" },
          },
          {
            id: ITER2,
            executionId: "exec-1",
            nodeId: "loop-body",
            status: "completed",
            durationMs: 3,
            error: null,
            startedAt: "2026-05-09T00:20:38.982Z",
            finishedAt: "2026-05-09T00:20:38.985Z",
            outputData: { iter: 2 },
            node: { id: "loop-body", type: "transform", label: "반복 브릿지" },
          },
          {
            id: ITER3,
            executionId: "exec-1",
            nodeId: "loop-body",
            status: "completed",
            durationMs: 3,
            error: null,
            startedAt: "2026-05-09T00:20:38.990Z",
            finishedAt: "2026-05-09T00:20:38.993Z",
            outputData: { iter: 3 },
            node: { id: "loop-body", type: "transform", label: "반복 브릿지" },
          },
          {
            id: DONE,
            executionId: "exec-1",
            nodeId: "result-display",
            status: "completed",
            durationMs: 4,
            error: null,
            startedAt: "2026-05-09T00:20:38.999Z",
            finishedAt: "2026-05-09T00:20:39.003Z",
            outputData: { final: true },
            node: { id: "result-display", type: "template", label: "결과 표시" },
          },
        ],
      }),
    );

    const results = useExecutionStore.getState().nodeResults;
    // iter 별 row 모두 보존 (총 4개) — guard 가 후속 iter 를 skip 하면 2개만 남음.
    expect(results).toHaveLength(4);

    // 모든 row 의 startedAt 정상 hydrate.
    for (const r of results) expect(r.startedAt).toBeTruthy();

    // selectSortedNodeResults 결과가 backend 의 ASC 순서대로.
    expect(
      selectSortedNodeResults(results).map((r) => r.nodeExecutionId),
    ).toEqual([ITER1, ITER2, ITER3, DONE]);
  });

  it("infers ai_conversation interaction from ai_agent nodeType fallback", () => {
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    emitSnapshot(
      createMockExecution({
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "ai-node",
            status: "waiting_for_input",
            durationMs: null,
            error: null,
            startedAt: "2026-04-01T00:00:00Z",
            finishedAt: null,
            outputData: {
              config: { mode: "multi_turn" },
              output: null,
              status: "waiting_for_input",
            },
            node: { id: "ai-node", type: "ai_agent", label: "AI Agent" },
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().waitingInteractionType).toBe(
      "ai_conversation",
    );
  });

  it("unsubscribes and removes handlers on cleanup without disconnecting", async () => {
    const { unmount } = renderHook(() =>
      useExecutionEvents({ executionId: "exec-1" }),
    );

    await waitFor(() => {
      expect(mockClient.subscribe).toHaveBeenCalled();
    });

    unmount();

    expect(mockClient.unsubscribe).toHaveBeenCalledWith("execution:exec-1");
    // Should NOT disconnect singleton
    expect(mockClient.disconnect).not.toHaveBeenCalled();
    // Should remove all event handlers
    expect(mockClient.off).toHaveBeenCalled();

    // Verify cleanup removes connect handlers (onConnect + onReconnect).
    // M-6 (bind off-before-on) — 각 핸들러는 등록 시 1회(dedup off) + cleanup 시
    // 1회 off 된다. "connect" 는 2개 핸들러(onConnect, onReconnect)라 2*2=4.
    const offCalls = (mockClient.off as Mock).mock.calls;
    const connectOffCalls = offCalls.filter(
      (c: unknown[]) => c[0] === "connect",
    );
    expect(connectOffCalls.length).toBe(4);

    // execution.resumed(핸들러 2개 — 상태 핸들러 + 실시간 수신 표시) — 핸들러마다
    // 등록 dedup off 1 + cleanup off 1 이라 2*2=4.
    const resumedOffCalls = offCalls.filter(
      (c: unknown[]) => c[0] === "execution.resumed",
    );
    expect(resumedOffCalls.length).toBe(4);
  });

  it("unsubscribes from old channel when executionId changes", async () => {
    const { rerender } = renderHook(
      ({ executionId }) => useExecutionEvents({ executionId }),
      { initialProps: { executionId: "exec-1" as string | null } },
    );

    await waitFor(() => {
      expect(mockClient.subscribe).toHaveBeenCalledWith("execution:exec-1");
    });

    rerender({ executionId: "exec-2" });

    expect(mockClient.unsubscribe).toHaveBeenCalledWith("execution:exec-1");
    await waitFor(() => {
      expect(mockClient.subscribe).toHaveBeenCalledWith("execution:exec-2");
    });
  });

  it("silently ignores a snapshot with no execution payload", () => {
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    const handler = getHandler("execution.snapshot");
    handler({ executionId: "exec-1" });

    // Status untouched (still "running" from startExecution)
    expect(useExecutionStore.getState().status).toBe("running");
  });

  it("promotes idle → running when snapshot reports a running execution (mid-run page entry)", () => {
    // Store starts idle — simulates opening the detail page while a
    // workflow is already executing on another tab / device.
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    emitSnapshot(
      createMockExecution({
        id: "exec-1",
        status: "running",
        nodeExecutions: [],
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.status).toBe("running");
    expect(state.executionId).toBe("exec-1");
  });

  it("does not downgrade a completed node when snapshot carries an older running row", () => {
    useExecutionStore.getState().startExecution("exec-1");
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

    // Incremental node.completed arrives first (race: snapshot is in flight
    // but the node already finished on the server).
    getHandler("execution.node.completed")({
      nodeExecutionId: "ne-1",
      nodeId: "node-1",
      duration: 120,
      nodeType: "http_request",
      nodeLabel: "Fetch",
      output: { status: 200 },
    });
    expect(
      useExecutionStore.getState().nodeStatuses.get("node-1")?.status,
    ).toBe("completed");

    // Older snapshot showing the node still "running" must not regress the
    // completed status.
    emitSnapshot(
      createMockExecution({
        status: "running",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "node-1",
            status: "running",
            durationMs: null,
            error: null,
            startedAt: "2026-04-01T00:00:00Z",
            finishedAt: null,
            node: { id: "node-1", type: "http_request", label: "Fetch" },
          },
        ],
      }),
    );

    expect(
      useExecutionStore.getState().nodeStatuses.get("node-1")?.status,
    ).toBe("completed");
  });

  describe("WebSocket event handlers update store correctly", () => {
    function getEventHandler(eventName: string): (...args: unknown[]) => void {
      const onCalls = (mockClient.on as Mock).mock.calls;
      const match = onCalls.find((c: unknown[]) => c[0] === eventName);
      return match?.[1] as (...args: unknown[]) => void;
    }

    it("execution.started updates store", () => {
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.started");
      expect(handler).toBeDefined();
      handler({ executionId: "exec-1" });

      expect(useExecutionStore.getState().executionId).toBe("exec-1");
      expect(useExecutionStore.getState().status).toBe("running");
    });

    it("execution.completed updates store", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.completed");
      handler();

      expect(useExecutionStore.getState().status).toBe("completed");
    });

    it("execution.failed updates store with error", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.failed");
      handler({ error: "Something broke" });

      const state = useExecutionStore.getState();
      expect(state.status).toBe("failed");
      expect(state.nodeStatuses.get("__execution__")?.error).toBe(
        "Something broke",
      );
    });

    // 백엔드가 `error` 를 EIA §6.4 object 로 바꿨다(2026-08-14). 이 테스트가 문자열만
    // 전제하고 있어서 계약 불일치를 못 잡았고, 그대로 두면 `{item.error}` 가 JSX child 로
    // 렌더돼 React 가 던진다 — **스토어에 객체가 들어가지 않는 것**을 고정한다.
    it("execution.failed — error 가 object 면 message 만 스토어에 넣는다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.failed");
      handler({
        error: {
          code: "WORKER_HEARTBEAT_TIMEOUT",
          message: "worker crash",
          nodeId: null,
        },
      });

      const state = useExecutionStore.getState();
      expect(state.status).toBe("failed");
      const stored = state.nodeStatuses.get("__execution__")?.error;
      expect(stored).toBe("worker crash");
      // 회귀 캐너리 — 객체가 통과하면 렌더가 깨진다.
      expect(typeof stored).not.toBe("object");
    });

    it("execution.cancelled 는 실패로 닫고 기다리던 도구 항목도 에러로 닫는다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().setConversationMessages(
        [
          {
            type: "tool",
            toolCallId: "t1",
            content: "",
            toolStatus: "pending",
            turnIndex: 0,
          },
        ],
        null,
      );
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.cancelled");
      handler();

      const state = useExecutionStore.getState();
      expect(state.status).toBe("failed");
      expect(state.nodeStatuses.get("__execution__")?.error).toBe(
        "Execution cancelled",
      );
      expect(state.conversationMessages).toMatchObject([
        { toolCallId: "t1", toolStatus: "error", error: "Execution cancelled" },
      ]);
    });

    // CLE-T-2AZ9KB — 다른 화면에서 보낸 재시도. 판정의 갈래는 last-turn-retry-probe.test.ts 가 본다.
    it("실패로 끝난 화면에 노드 시작 이벤트가 오면 서버에 물어 재시도 대기로 바꾼다", async () => {
      mockGetById.mockResolvedValue(
        createMockExecution({ status: "failed", finishedAt: null }),
      );
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().failExecution("LLM 429");
      const { unmount } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );

      emitToAll("execution.node.started", {
        executionId: "exec-1",
        nodeId: "ai-1",
        nodeExecutionId: "ne-new",
      });
      await waitFor(() => {
        expect(
          selectAwaitingLastTurnRetry(useExecutionStore.getState()),
        ).toBe(true);
      });
      expect(mockGetById).toHaveBeenCalledWith("exec-1");

      // 화면을 닫으면 단 핸들러를 모두 뗀다.
      unmount();
      const bound = (mockClient.on as Mock).mock.calls.filter(
        (c: unknown[]) => c[0] === "execution.node.started",
      );
      const offCalls = (mockClient.off as Mock).mock.calls;
      for (const [event, handler] of bound) {
        // 등록 직전에 한 번, cleanup 에서 한 번.
        expect(
          offCalls.filter((c: unknown[]) => c[0] === event && c[1] === handler),
        ).toHaveLength(2);
      }
    });

    it.each(["execution.failed", "execution.cancelled", "execution.completed"])(
      "묻는 동안 %s 가 오면 재시도 대기로 바꾸지 않는다",
      async (ended) => {
        let answer!: (value: unknown) => void;
        mockGetById.mockReturnValue(
          new Promise((resolve) => {
            answer = resolve;
          }),
        );
        useExecutionStore.getState().startExecution("exec-1");
        useExecutionStore.getState().failExecution("LLM 429");
        renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

        emitToAll("execution.node.started", {
          executionId: "exec-1",
          nodeId: "ai-1",
          nodeExecutionId: "ne-new",
        });
        emitToAll(ended, { executionId: "exec-1", error: null });
        await act(async () => {
          answer(createMockExecution({ status: "failed", finishedAt: null }));
        });
        expect(mockGetById).toHaveBeenCalledTimes(1);
        expect(
          selectAwaitingLastTurnRetry(useExecutionStore.getState()),
        ).toBe(false);
      },
    );

    it("execution.node.started updates node status and adds to results", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.node.started");
      handler({ nodeId: "node-1", nodeType: "http_request", nodeLabel: "Fetch" });

      expect(
        useExecutionStore.getState().nodeStatuses.get("node-1")?.status,
      ).toBe("running");

      const results = useExecutionStore.getState().nodeResults;
      expect(results).toHaveLength(1);
      expect(results[0].status).toBe("running");
    });

    it("execution.node.completed updates node status with duration and adds to results", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.node.completed");
      handler({ nodeId: "node-1", duration: 250, nodeType: "table", nodeLabel: "Results" });

      const nodeStatus = useExecutionStore
        .getState()
        .nodeStatuses.get("node-1");
      expect(nodeStatus?.status).toBe("completed");
      expect(nodeStatus?.duration).toBe(250);

      const results = useExecutionStore.getState().nodeResults;
      expect(results).toHaveLength(1);
      expect(results[0].nodeType).toBe("table");
    });

    it("execution.node.failed updates node status with error and adds to results", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.node.failed");
      handler({ nodeId: "node-1", error: "Timeout", nodeType: "http_request", nodeLabel: "Fetch" });

      const nodeStatus = useExecutionStore
        .getState()
        .nodeStatuses.get("node-1");
      expect(nodeStatus?.status).toBe("failed");
      expect(nodeStatus?.error).toBe("Timeout");

      const results = useExecutionStore.getState().nodeResults;
      expect(results).toHaveLength(1);
      expect(results[0].error).toBe("Timeout");
    });

    it("execution.node.skipped updates node status and adds to results", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.node.skipped");
      handler({ nodeId: "node-1", nodeType: "if_else", nodeLabel: "Branch" });

      expect(
        useExecutionStore.getState().nodeStatuses.get("node-1")?.status,
      ).toBe("skipped");

      const results = useExecutionStore.getState().nodeResults;
      expect(results).toHaveLength(1);
      expect(results[0].status).toBe("skipped");
    });

    it("execution.node.cancelled marks node cancelled (not failed) with error and adds to results", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.node.cancelled");
      handler({
        nodeId: "node-1",
        error: "The operation was aborted",
        nodeType: "http_request",
        nodeLabel: "Fetch",
      });

      const nodeStatus = useExecutionStore
        .getState()
        .nodeStatuses.get("node-1");
      expect(nodeStatus?.status).toBe("cancelled");
      expect(nodeStatus?.error).toBe("The operation was aborted");

      const results = useExecutionStore.getState().nodeResults;
      expect(results).toHaveLength(1);
      expect(results[0].status).toBe("cancelled");
    });

    it("execution.resumed resumes without clearing nodeResults", () => {
      // Set up: execution is waiting for form input with existing results
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().addNodeResult({
        nodeId: "node-1",
        nodeLabel: "HTTP Request",
        nodeType: "http_request",
        nodeCategory: "integration",
        status: "completed",
        outputData: { status: 200 },
        startedAt: "2026-04-01T00:00:00Z",
      });
      useExecutionStore.getState().pauseForForm("form-1", { fields: [] });

      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.resumed");
      expect(handler).toBeDefined();
      handler({ executionId: "exec-1" });

      const state = useExecutionStore.getState();
      // Status should be running (resumed)
      expect(state.status).toBe("running");
      // Waiting state should be cleared
      expect(state.waitingNodeId).toBeNull();
      // Previous nodeResults should be preserved (NOT cleared)
      expect(state.nodeResults).toHaveLength(1);
      expect(state.nodeResults[0].nodeId).toBe("node-1");
    });

    it("execution.started does NOT reset results when status is waiting_for_input (backward compat guard)", () => {
      // Set up: execution is waiting for form with existing results
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().addNodeResult({
        nodeId: "node-1",
        nodeLabel: "HTTP Request",
        nodeType: "http_request",
        nodeCategory: "integration",
        status: "completed",
        outputData: { status: 200 },
        startedAt: "2026-04-01T00:00:00Z",
      });
      useExecutionStore.getState().addNodeResult({
        nodeId: "form-1",
        nodeLabel: "Form",
        nodeType: "form",
        nodeCategory: "presentation",
        status: "waiting_for_input",
        outputData: null,
        startedAt: "2026-04-01T00:00:01Z",
      });
      useExecutionStore.getState().pauseForForm("form-1", { fields: [] });

      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.started");
      // Simulate old backend sending execution.started on resume
      handler({ executionId: "exec-1" });

      const state = useExecutionStore.getState();
      // Should resume, NOT reset
      expect(state.status).toBe("running");
      expect(state.waitingNodeId).toBeNull();
      // All previous results preserved
      expect(state.nodeResults).toHaveLength(2);
      expect(state.nodeResults[0].nodeId).toBe("node-1");
      expect(state.nodeResults[1].nodeId).toBe("form-1");
    });

    it("execution.started DOES reset results for a fresh execution", () => {
      // Status is idle (not waiting_for_input)
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      const handler = getEventHandler("execution.started");
      handler({ executionId: "exec-1" });

      const state = useExecutionStore.getState();
      expect(state.status).toBe("running");
      expect(state.executionId).toBe("exec-1");
      expect(state.nodeResults).toHaveLength(0);
    });
  });

  // spec/5-system/6-websocket-protocol.md §4.4 execution.user_message —
  // 사용자 발화(q) 조기 노출.
  describe("user_message (q) early surface", () => {
    function bindUserMessage() {
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const onCalls = (mockClient.on as Mock).mock.calls;
      return onCalls.find(
        (c: unknown[]) => c[0] === "execution.user_message",
      )?.[1] as ((data: unknown) => void) | undefined;
    }

    it("registers a handler for execution.user_message", () => {
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const bound = (mockClient.on as Mock).mock.calls.map(
        (c: unknown[]) => c[0],
      );
      expect(bound).toContain("execution.user_message");
    });

    it("appends an optimistic user bubble on execution.user_message", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const handler = bindUserMessage();
      expect(handler).toBeDefined();

      handler!({
        nodeExecutionId: "ne-1",
        nodeId: "agent-1",
        message: "주문 확인해줘",
        receivedAt: "2026-06-01T00:00:00.000Z",
      });

      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        type: "user",
        content: "주문 확인해줘",
        timestamp: "2026-06-01T00:00:00.000Z",
      });
      expect(useExecutionStore.getState().isWaitingAiResponse).toBe(true);
    });

    it("dedups repeated user_message by receivedAt", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const handler = bindUserMessage();
      const payload = {
        nodeId: "agent-1",
        message: "주문 확인해줘",
        receivedAt: "2026-06-01T00:00:00.000Z",
      };
      handler!(payload);
      handler!(payload);
      expect(useExecutionStore.getState().conversationMessages).toHaveLength(1);
    });

    it("ignores empty/missing message", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const handler = bindUserMessage();
      handler!({ nodeId: "agent-1", message: "", receivedAt: "t" });
      handler!({ nodeId: "agent-1", receivedAt: "t2" });
      expect(useExecutionStore.getState().conversationMessages).toHaveLength(0);
    });

    // W-1 회귀 방어 — 버그의 실제 발생 경로(이벤트 핸들러 레이어) 통합 시나리오.
    // sendMessage 가 로컬 optimisticPending 버블을 store 에 삽입한 상태에서
    // execution.user_message echo(handleUserMessage)가 도달했을 때 버블이
    // 1개로 유지되어야 한다 (중복 append 없음).
    it("reconciles pre-existing optimisticPending bubble when handleUserMessage echo arrives (W-1)", () => {
      useExecutionStore.getState().startExecution("exec-1");

      // sendMessage 가 즉시 삽입하는 로컬 optimistic 버블 (클라이언트 timestamp,
      // optimisticPending: true). handleUserMessage 이전에 store 에 존재한다.
      useExecutionStore.getState().addConversationMessage({
        type: "user",
        content: "주문 확인해줘",
        turnIndex: 1,
        timestamp: "2026-06-01T00:00:00.000Z", // 클라이언트 timestamp
        optimisticPending: true,
      });

      expect(useExecutionStore.getState().conversationMessages).toHaveLength(1);

      // execution.user_message echo 가 도착 — 서버 receivedAt 포함.
      const handler = bindUserMessage();
      handler!({
        nodeExecutionId: "ne-1",
        nodeId: "agent-1",
        message: "주문 확인해줘",
        receivedAt: "2026-06-01T00:00:09.999Z",
      });

      const items = useExecutionStore.getState().conversationMessages;
      // 핵심 회귀 방어: 버블이 1개로 유지 (중복 append 없음).
      expect(items).toHaveLength(1);
      // 서버 권위 receivedAt 로 스탬프됨.
      expect(items[0].timestamp).toBe("2026-06-01T00:00:09.999Z");
      // optimisticPending 플래그 해제됨.
      expect(items[0].optimisticPending).toBeUndefined();
      // turnIndex 보존됨.
      expect(items[0].turnIndex).toBe(1);
      // isWaitingAiResponse 활성화됨.
      expect(useExecutionStore.getState().isWaitingAiResponse).toBe(true);
    });

    // W-1 추가 — receivedAt="" (옛 backend,빈 문자열) + optimisticPending 버블
    // 조합. handleUserMessage 가 payload.receivedAt ?? "" 로 빈 문자열을
    // appendOptimisticUserMessage 에 넘길 때 기존 optimisticPending 버블이
    // 중복 append 되지 않고 reconcile(1개 유지)되어야 한다.
    it("reconciles optimisticPending bubble when handleUserMessage receives receivedAt='' (legacy backend)", () => {
      useExecutionStore.getState().startExecution("exec-1");

      // sendMessage 가 즉시 삽입한 로컬 optimistic 버블.
      useExecutionStore.getState().addConversationMessage({
        type: "user",
        content: "주문 확인해줘",
        turnIndex: 1,
        timestamp: "2026-06-01T00:00:00.000Z",
        optimisticPending: true,
      });

      expect(useExecutionStore.getState().conversationMessages).toHaveLength(1);

      // 옛 backend 가 receivedAt 을 빈 문자열로 보낸 echo.
      const handler = bindUserMessage();
      handler!({
        nodeExecutionId: "ne-1",
        nodeId: "agent-1",
        message: "주문 확인해줘",
        receivedAt: "", // 옛 backend — payload.receivedAt ?? "" 경로
      });

      const items = useExecutionStore.getState().conversationMessages;
      // 핵심 회귀 방어: receivedAt="" 이어도 버블이 1개로 유지 (중복 append 없음).
      expect(items).toHaveLength(1);
      // receivedAt="" 이면 기존 클라이언트 타임스탬프가 보존됨 (receivedAt || i.timestamp).
      expect(items[0].timestamp).toBe("2026-06-01T00:00:00.000Z");
      // optimisticPending 플래그 해제됨.
      expect(items[0].optimisticPending).toBeUndefined();
      // isWaitingAiResponse 활성화됨.
      expect(useExecutionStore.getState().isWaitingAiResponse).toBe(true);
    });

    // W-1 보완 — optimisticPending 버블 없이 echo 가 도착하면 정상 append
    // (observer / 채널 인입 클라이언트 시나리오).
    it("appends normally when no optimisticPending bubble exists (observer path)", () => {
      useExecutionStore.getState().startExecution("exec-1");

      const handler = bindUserMessage();
      handler!({
        nodeId: "agent-1",
        message: "채널 인입 발화",
        receivedAt: "2026-06-01T00:00:00.000Z",
      });

      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        type: "user",
        content: "채널 인입 발화",
        timestamp: "2026-06-01T00:00:00.000Z",
      });
      expect(items[0].optimisticPending).toBeUndefined();
    });
  });

  describe("tool call events", () => {
    function bind() {
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const onCalls = (mockClient.on as Mock).mock.calls;
      const get = (name: string) =>
        onCalls.find((c: unknown[]) => c[0] === name)?.[1] as
          | ((data: unknown) => void)
          | undefined;
      return {
        toolStarted: get("execution.tool_call_started"),
        toolCompleted: get("execution.tool_call_completed"),
        aiMessage: get("execution.ai_message"),
      };
    }

    it("registers handlers for execution.tool_call_started/completed", () => {
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const bound = (mockClient.on as Mock).mock.calls.map(
        (c: unknown[]) => c[0],
      );
      expect(bound).toContain("execution.tool_call_started");
      expect(bound).toContain("execution.tool_call_completed");
    });

    it("tool_call_started appends a pending tool item", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { toolStarted } = bind();
      expect(toolStarted).toBeDefined();

      toolStarted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "call_1",
        name: "kb_search",
        arguments: '{"query":"hi"}',
      });

      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        type: "tool",
        content: "kb_search",
        toolStatus: "pending",
        toolCallId: "call_1",
        turnIndex: 1,
      });
      expect(items[0].toolArgs).toEqual({ query: "hi" });
    });

    it("tool_call_started ignores duplicate toolCallId (idempotent)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { toolStarted } = bind();

      const payload = {
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "call_1",
        name: "kb_search",
        arguments: "{}",
      };
      toolStarted!(payload);
      toolStarted!(payload);

      expect(useExecutionStore.getState().conversationMessages).toHaveLength(1);
    });

    it("tool_call_completed flips pending → success and fills result/duration", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { toolStarted, toolCompleted } = bind();

      toolStarted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "call_1",
        name: "kb_search",
        arguments: "{}",
      });
      toolCompleted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "call_1",
        content: '{"ok":1}',
        status: "success",
        durationMs: 42,
      });

      const item = useExecutionStore
        .getState()
        .conversationMessages.find((i) => i.toolCallId === "call_1");
      expect(item).toMatchObject({
        toolStatus: "success",
        durationMs: 42,
      });
      expect(item?.toolResult).toEqual({ ok: 1 });
    });

    // spec/5-system/6-websocket-protocol.md §4.4 (W1) — tool 발생 시각은
    // backend startedAt 을 권위값으로 쓰고, 미동봉(legacy) 시에만 client 시각 폴백.
    it("tool_call_started uses backend startedAt when present", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { toolStarted } = bind();
      toolStarted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "call_1",
        name: "kb_search",
        arguments: "{}",
        startedAt: "2026-05-10T06:42:03.100Z",
      });
      const item = useExecutionStore
        .getState()
        .conversationMessages.find((i) => i.toolCallId === "call_1");
      expect(item?.timestamp).toBe("2026-05-10T06:42:03.100Z");
    });

    it("tool_call_started falls back to a client ISO timestamp when startedAt absent", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { toolStarted } = bind();
      toolStarted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "call_1",
        name: "kb_search",
        arguments: "{}",
      });
      const item = useExecutionStore
        .getState()
        .conversationMessages.find((i) => i.toolCallId === "call_1");
      // legacy 폴백: 정확한 값은 단정하지 않되 ISO8601 형태여야 한다.
      expect(item?.timestamp).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });

    it("tool_call_completed reconciles timestamp from backend startedAt (started lost)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { toolCompleted } = bind();
      // started 이벤트 유실 → completed 만 도착. backend startedAt 으로 시각 복원.
      toolCompleted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "call_lost",
        content: '{"ok":1}',
        status: "success",
        durationMs: 42,
        startedAt: "2026-05-10T06:42:05.000Z",
        finishedAt: "2026-05-10T06:42:05.042Z",
      });
      const item = useExecutionStore
        .getState()
        .conversationMessages.find((i) => i.toolCallId === "call_lost");
      expect(item?.timestamp).toBe("2026-05-10T06:42:05.000Z");
      expect(item?.durationMs).toBe(42);
    });

    it("tool_call_completed marks status='error' and stores error message", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { toolStarted, toolCompleted } = bind();

      toolStarted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "c1",
        name: "mcp_x",
        arguments: "{}",
      });
      toolCompleted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "c1",
        content: '{"error":"timeout"}',
        status: "error",
        error: "timeout",
        durationMs: 30000,
      });

      const item = useExecutionStore
        .getState()
        .conversationMessages.find((i) => i.toolCallId === "c1");
      expect(item).toMatchObject({
        toolStatus: "error",
        error: "timeout",
      });
    });

    it("ai_message replaces conversationMessages with full snapshot (incl. tool items)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { aiMessage } = bind();
      expect(aiMessage).toBeDefined();

      // Simulate optimistic user-side append from sendMessage
      useExecutionStore.getState().addConversationMessage({
        type: "user",
        content: "오늘 날씨",
        turnIndex: 1,
      });

      aiMessage!({
        nodeId: "agent-1",
        message: "기온 12.3도입니다.",
        turnCount: 1,
        messages: [
          { role: "user", content: "오늘 날씨" },
          {
            role: "assistant",
            content: "",
            toolCalls: [
              {
                id: "call_1",
                name: "get_weather",
                arguments: '{"city":"Seoul"}',
              },
            ],
          },
          {
            role: "tool",
            toolCallId: "call_1",
            content: '{"temperature":12.3}',
          },
          { role: "assistant", content: "기온 12.3도입니다." },
        ],
        metadata: { model: "gpt-5", inputTokens: 100, outputTokens: 50 },
      });

      const items = useExecutionStore.getState().conversationMessages;
      expect(items.map((i) => i.type)).toEqual([
        "user",
        "assistant",
        "tool",
        "assistant",
      ]);
      expect(items[2]).toMatchObject({
        type: "tool",
        content: "get_weather",
        toolCallId: "call_1",
      });
    });

    it("폼 제출로 시작한 턴의 ai_message 는 호출 기록을 그 턴의 답에 붙인다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { aiMessage } = bind();

      aiMessage!({
        nodeId: "agent-1",
        message: "접수했어요",
        // 노드는 폼 제출도 턴으로 센다. 화면의 사용자 메시지는 하나다.
        turnCount: 2,
        messages: [
          { role: "user", content: "신청할게요" },
          {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "f1", name: "render_form", arguments: "{}" }],
          },
          {
            role: "tool",
            toolCallId: "f1",
            content: '{"ok":true,"type":"form_submitted","data":{}}',
          },
          { role: "assistant", content: "접수했어요" },
        ],
        llmCalls: [{ requestPayload: {}, responsePayload: {}, durationMs: 120 }],
      });

      const answers = useExecutionStore
        .getState()
        .conversationMessages.filter((item) => item.type === "assistant");
      expect(answers.map((item) => item.durationMs)).toEqual([undefined, 120]);
    });

    it("ai_message snapshot supersedes prior pending tool items (dedup by toolCallId)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { toolStarted, aiMessage } = bind();

      // Pending tool from live event
      toolStarted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "call_1",
        name: "get_weather",
        arguments: "{}",
      });
      expect(useExecutionStore.getState().conversationMessages).toHaveLength(1);

      // Snapshot arrives — should fully replace
      aiMessage!({
        nodeId: "agent-1",
        message: "done",
        turnCount: 1,
        messages: [
          { role: "user", content: "u" },
          {
            role: "assistant",
            content: "",
            toolCalls: [
              { id: "call_1", name: "get_weather", arguments: "{}" },
            ],
          },
          { role: "tool", toolCallId: "call_1", content: '{"ok":1}' },
          { role: "assistant", content: "done" },
        ],
      });

      const items = useExecutionStore.getState().conversationMessages;
      // No duplicate tool items — should only have the one from snapshot
      const toolItems = items.filter((i) => i.toolCallId === "call_1");
      expect(toolItems).toHaveLength(1);
    });

    it("ai_message ignores payloads missing the messages snapshot (invariant violation)", () => {
      // spec/5-system/6-websocket-protocol.md §4.4 — backend always sends
      // a messages snapshot; payloads without one are an invariant
      // violation and are silently dropped (with a dev-only warning).
      useExecutionStore.getState().startExecution("exec-1");
      const { aiMessage } = bind();

      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        aiMessage!({
          nodeId: "agent-1",
          message: "legacy reply",
          turnCount: 1,
        });

        const items = useExecutionStore.getState().conversationMessages;
        expect(items).toHaveLength(0);
        // The dev-only warning is the only visible signal — assert it fires
        // and only carries non-sensitive identifiers (no raw payload).
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledWith(
          expect.stringContaining(
            "execution.ai_message without messages snapshot",
          ),
          { nodeId: "agent-1", turnCount: 1 },
        );
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("ai_message ignores payloads with messages: [] (empty snapshot)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { aiMessage } = bind();

      const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        aiMessage!({
          nodeId: "agent-1",
          message: "ignored",
          turnCount: 1,
          messages: [],
        });

        const items = useExecutionStore.getState().conversationMessages;
        expect(items).toHaveLength(0);
        expect(warnSpy).toHaveBeenCalledTimes(1);
      } finally {
        warnSpy.mockRestore();
      }
    });

    it("ai_message snapshot preserves toolStatus from prior tool_call_completed events", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { toolStarted, toolCompleted, aiMessage } = bind();

      // Live: pending → success via tool_call_started/completed
      toolStarted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "call_1",
        name: "get_weather",
        arguments: "{}",
      });
      toolCompleted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "call_1",
        content: '{"ok":1}',
        status: "success",
        durationMs: 42,
      });

      // Snapshot arrives without meta.turnDebug.toolCalls — toolStatus should
      // not regress to undefined.
      aiMessage!({
        nodeId: "agent-1",
        message: "done",
        turnCount: 1,
        messages: [
          { role: "user", content: "weather" },
          {
            role: "assistant",
            content: "",
            toolCalls: [
              { id: "call_1", name: "get_weather", arguments: "{}" },
            ],
          },
          { role: "tool", toolCallId: "call_1", content: '{"ok":1}' },
          { role: "assistant", content: "done" },
        ],
      });

      const tool = useExecutionStore
        .getState()
        .conversationMessages.find((i) => i.toolCallId === "call_1");
      expect(tool?.toolStatus).toBe("success");
      expect(tool?.durationMs).toBe(42);
    });

    it("tool_call_completed creates a synthetic item when no started arrived first (out-of-order)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { toolCompleted } = bind();

      toolCompleted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "out_of_order",
        content: '{"ok":1}',
        status: "success",
        durationMs: 10,
      });

      const item = useExecutionStore
        .getState()
        .conversationMessages.find((i) => i.toolCallId === "out_of_order");
      // Without this defensive upsert a dangling pending could appear later.
      expect(item).toBeDefined();
      expect(item?.toolStatus).toBe("success");
    });

    // 폴백 우변(`?? "Execution failed before the tool completed"`)은 **dangling pending
    // tool item 이 있을 때만 관측된다** — 초판은 그것 없이 써서 폴백을 지운 뮤턴트가
    // 생존했다 (`00_02_43` testing W3). 아래 자매 테스트와 같은 셋업이 필요하다.
    it.each([
      ["message 없는 object", { error: { code: "X", nodeId: null } }],
      ["error 필드 자체 부재", {}],
    ])(
      "execution.failed — %s 이면 dangling tool 에 폴백 문구가 찍힌다",
      (_label, payload) => {
        useExecutionStore.getState().startExecution("exec-1");
        const { toolStarted } = bind();
        toolStarted!({
          nodeId: "agent-1",
          turnIndex: 1,
          toolCallId: "call_fallback",
          name: "kb_search",
          arguments: "{}",
        });

        const failed = (mockClient.on as Mock).mock.calls.find(
          (c: unknown[]) => c[0] === "execution.failed",
        )?.[1] as ((data: unknown) => void) | undefined;
        failed?.(payload);

        const item = useExecutionStore
          .getState()
          .conversationMessages.find((i) => i.toolCallId === "call_fallback");
        expect(item?.error).toBe("Execution failed before the tool completed");
      },
    );

    it("execution.failed flips dangling pending tool items to error (Inv-6 — conversation preserved)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { toolStarted } = bind();
      toolStarted!({
        nodeId: "agent-1",
        turnIndex: 1,
        toolCallId: "call_dangling",
        name: "kb_search",
        arguments: "{}",
      });

      const failed = (mockClient.on as Mock).mock.calls.find(
        (c: unknown[]) => c[0] === "execution.failed",
      )?.[1] as ((data: unknown) => void) | undefined;
      failed?.({ error: "backend crashed" });

      // spec/conventions/conversation-thread.md §9.7.1 + §9.9 Inv-6 — 노드/실행
      // 실패 시 store conversationMessages 는 비워지지 않는다. dangling pending
      // tool 은 failExecution 이 error 상태로 flip 시켜 보존됨.
      const item = useExecutionStore
        .getState()
        .conversationMessages.find((i) => i.toolCallId === "call_dangling");
      expect(item).toBeDefined();
      expect(item?.toolStatus).toBe("error");
      expect(item?.error).toBe("backend crashed");
    });
  });

  // spec/conventions/conversation-thread.md §9.10 CT-S9 / CT-S10 / CT-S11
  // — node.failed / node.completed (with **`output.output.error`** — `output` 은
  //   `NodeHandlerOutput` 래퍼다) → system_error APPEND
  describe("system_error inline marker (CT-S9 / CT-S10 / CT-S11)", () => {
    function bindNodeHandlers() {
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const failed = (mockClient.on as Mock).mock.calls.find(
        (c: unknown[]) => c[0] === "execution.node.failed",
      )?.[1] as ((data: unknown) => void) | undefined;
      const completed = (mockClient.on as Mock).mock.calls.find(
        (c: unknown[]) => c[0] === "execution.node.completed",
      )?.[1] as ((data: unknown) => void) | undefined;
      return { failed, completed };
    }

    /**
     * `NodeHandlerOutput` **래퍼**를 만든다 — 이벤트의 `output` 이 그것이고 도메인 값은
     * 한 겹 아래다 (node-output.md Principle 0 · 6-websocket-protocol.md §4.1-a).
     *
     * **왜 빌더인가**: 이 결함의 근본 원인이 *"fixture 가 production shape 을 못 따라가
     * 결함을 가렸다"* 였다. 래퍼를 손으로 5곳에 복제하면 **같은 drift 를 다시 심는다** —
     * 래퍼 모양이 바뀔 때 고칠 자리가 한 곳이어야 한다 (`01_26_11` maintainability W3).
     */
    function wrapNodeHandlerOutput(
      domain: Record<string, unknown>,
    ): Record<string, unknown> {
      return { output: domain, config: {}, meta: {} };
    }

    function seedConversation() {
      useExecutionStore.getState().setConversationMessages([
        { type: "user", content: "주문 상태 확인", turnIndex: 1 },
        { type: "assistant", content: "주문번호 알려주세요", turnIndex: 1 },
        { type: "user", content: "ORD-12345", turnIndex: 2 },
      ], null);
    }

    it("CT-S9: node.failed (retryable=true) APPENDs system_error with retry signal", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { failed } = bindNodeHandlers();

      // **production shape** — top-level `error` 는 문자열, 구조화 객체는 래퍼
      // 한 겹 아래(`output.output.error`). 종전 fixture 는 `error` 를 객체로 보내
      // 정정 전 §4.1 문구를 인코딩했고, 그래서 결함이 있는 채로 초록이었다.
      failed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        nodeLabel: "CS Bot",
        nodeExecutionId: "11111111-1111-1111-1111-111111111111",
        error: "Anthropic API returned 429 (Too Many Requests)",
        output: wrapNodeHandlerOutput({
          error: {
            code: "LLM_RATE_LIMIT",
            message: "Anthropic API returned 429 (Too Many Requests)",
            details: {
              provider: "anthropic",
              statusCode: 429,
              retryable: true,
              retryAfterSec: 30,
            },
          },
        }),
      });

      const items = useExecutionStore.getState().conversationMessages;
      // 기존 3개 turn + system_error 1개
      expect(items).toHaveLength(4);
      const last = items[items.length - 1];
      expect(last.type).toBe("system_error");
      expect(last.systemError).toMatchObject({
        code: "LLM_RATE_LIMIT",
        retryable: true,
        retryAfterSec: 30,
        nodeId: "agent-1",
        nodeLabel: "CS Bot",
        nodeExecutionId: "11111111-1111-1111-1111-111111111111",
      });
      expect(last.content).toBe(
        "Anthropic API returned 429 (Too Many Requests)",
      );
    });

    it("CT-S10: node.failed (retryable=false) APPENDs system_error without retry signal", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { failed } = bindNodeHandlers();

      failed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        nodeLabel: "CS Bot",
        error: "401 unauthorized",
        output: wrapNodeHandlerOutput({
          error: {
            code: "LLM_CALL_FAILED",
            message: "401 unauthorized",
            details: { statusCode: 401, retryable: false },
          },
        }),
      });

      const items = useExecutionStore.getState().conversationMessages;
      const last = items[items.length - 1];
      expect(last.type).toBe("system_error");
      expect(last.systemError?.retryable).toBe(false);
      expect(last.systemError?.retryAfterSec).toBeUndefined();
    });

    // spec/conventions/conversation-thread.md §9.10 CT-S15 — 엔진은 실패 시에도
    // `nodeExec.outputData` 를 영속하고 NODE_FAILED payload 에 `output` 으로
    // 동봉한다 (spec/4-nodes/3-ai/1-ai-agent.md §7.9). 프론트가 이를 버리면
    // 미리보기가 복원 매체를 잃는다 (Inv-8).
    it("CT-S15: node.failed carries conversation output into NodeResult.outputData", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { failed } = bindNodeHandlers();

      // `output` 은 `NodeHandlerOutput` **래퍼**다 (`nodeExec.outputData`).
      // 도메인 값은 한 겹 아래 — node-output.md Principle 0.
      const conversationWrapper = wrapNodeHandlerOutput({
        result: {
          messages: [{ role: "user", content: "ORD-12345" }],
          turnCount: 2,
        },
        error: {
          code: "LLM_CALL_FAILED",
          message: "Request timed out.",
          details: { retryable: true },
        },
      });

      failed?.({
        nodeExecutionId: "11111111-1111-4111-8111-111111111111",
        nodeId: "agent-1",
        nodeType: "ai_agent",
        nodeLabel: "CS Bot",
        error: "Request timed out.",
        output: conversationWrapper,
      });

      const result = useExecutionStore
        .getState()
        .nodeResults.find((r) => r.nodeId === "agent-1");
      expect(result?.status).toBe("failed");
      // 회귀 지점: `outputData: null` 하드코딩이면 여기서 실패한다.
      expect(result?.outputData).toEqual(conversationWrapper);
    });

    // PR #959 후속 — `handleNodeFailed` 의 `outputData: payload.output ?? null` 은
    // nodeType 무관 범용 경로라 error-port 라우팅되는 비AI 노드(HTTP/Code/DB 등)의
    // 실패에도 적용된다. 기존 커버리지는 `output` 필드가 아예 없는 http_request
    // 케이스와 ai_agent 전용 CT-S15 뿐이라 "비AI 실패 + 실제 output" 조합이
    // 무테스트였다. outputData 는 Output/Meta/Port 탭 가시성의 입력이므로 회귀 시
    // 조용히 탭이 사라진다.
    it("node.failed on a NON-AI node also carries output into outputData (no system_error)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const { failed } = bindNodeHandlers();

      const httpOutput = {
        config: { url: "https://api.example.com" },
        output: { error: { code: "HTTP_500", message: "Internal Server Error" } },
        meta: { durationMs: 120, statusCode: 500 },
        port: "error",
        status: "ended",
      };

      failed?.({
        nodeExecutionId: "22222222-2222-4222-8222-222222222222",
        nodeId: "http-1",
        nodeType: "http_request",
        nodeLabel: "Call API",
        // production shape — 자매 non-AI 테스트는 직전 라운드에 고쳤는데 이쪽을 갈랐다
        // (`02_02_18` INFO 1).
        error: "Internal Server Error",
        output: httpOutput,
      });

      const result = useExecutionStore
        .getState()
        .nodeResults.find((r) => r.nodeId === "http-1");
      expect(result?.status).toBe("failed");
      expect(result?.outputData).toEqual(httpOutput);
      // 비AI 노드는 conversation thread 를 건드리지 않는다 (isMultiTurnConversationContext).
      expect(
        useExecutionStore
          .getState()
          .conversationMessages.filter((m) => m.type === "system_error"),
      ).toHaveLength(0);
    });

    // 단일 턴 AI 에이전트의 LLM 실패도 error 포트 출력(output.output.error)을 싣는다(REQ-AGENT-024).
    // 앞선 다른 노드의 대화가 store 에 있어도 단일 턴 실패는 대화에 system_error 를 붙이지 않는다.
    // 붙이면 동작하지 않는 [다시 시도](_retryState 없음)가 함께 뜬다.
    it.each(["failed", "completed"] as const)(
      "node.%s for a single-turn ai_agent error does NOT append system_error",
      (event) => {
        useExecutionStore.getState().startExecution("exec-1");
        seedConversation();
        const handlers = bindNodeHandlers();

        handlers[event]?.({
          nodeId: "agent-2",
          nodeType: "ai_agent",
          nodeLabel: "Summarizer",
          nodeExecutionId: "33333333-3333-4333-8333-333333333333",
          error: "503 Service Unavailable",
          output: {
            config: { mode: "single_turn", model: "gpt-4o" },
            output: {
              error: {
                code: "LLM_CALL_FAILED",
                message: "503 Service Unavailable",
                details: { retryable: true },
              },
            },
            meta: {},
            port: "error",
            status: "ended",
          },
        });

        const items = useExecutionStore.getState().conversationMessages;
        expect(items).toHaveLength(3);
        expect(items.every((i) => i.type !== "system_error")).toBe(true);
      },
    );

    // 정보 추출기 단일 턴도 같은 이유로 붙이지 않는다. 설정 에코의 `mode` 가 `single_turn` 이다.
    it.each(["failed", "completed"] as const)(
      "node.%s for a single-turn information_extractor error does NOT append system_error",
      (event) => {
        useExecutionStore.getState().startExecution("exec-1");
        seedConversation();
        const handlers = bindNodeHandlers();

        handlers[event]?.({
          nodeId: "extractor-2",
          nodeType: "information_extractor",
          nodeLabel: "Order Extractor",
          nodeExecutionId: "55555555-5555-4555-8555-555555555555",
          error: "503 Service Unavailable",
          output: {
            config: { mode: "single_turn", model: "gpt-4o" },
            output: {
              error: {
                code: "LLM_CALL_FAILED",
                message: "503 Service Unavailable",
                details: { retryable: true },
              },
            },
            meta: {},
            port: "error",
            status: "ended",
          },
        });

        const items = useExecutionStore.getState().conversationMessages;
        expect(items).toHaveLength(3);
        expect(items.every((i) => i.type !== "system_error")).toBe(true);
      },
    );

    // CLE-EXEC-RUN-DRAWER 「멀티턴 에러 종료」: 대화 노드 세 종류(AI 에이전트 멀티턴 · 정보 추출기 멀티턴 ·
    // SOP 에이전트)는 에러로 끝나면 이벤트 종류와 상관없이 대화에 에러 줄을 붙인다. 정보 추출기의 재개 턴 LLM
    // 실패는 error 포트 출력을 정상 턴 결과로 내서 `node.completed` 로 오고, SOP 에이전트의 재개 턴 실패는
    // `node.failed` 로 온다. `[다시 시도]` 는 `execution.retry_last_turn` 을 받는 노드(AI 에이전트 · SOP
    // 에이전트)에만 뜬다. 그래서 그 두 노드의 항목에만 재시도 명령의 키(`nodeExecutionId`)를 싣는다.
    // 키가 없는 정보 추출기 항목은 REQ-CONVPV-047 에 따라 버튼이 숨는다.
    describe.each([
      {
        nodeType: "ai_agent",
        config: { mode: "multi_turn", model: "gpt-4o" },
        acceptsRetry: true,
      },
      {
        nodeType: "sop_agent",
        // SOP 에이전트의 설정 에코에는 `mode` 가 없다(`buildSopAgentConfigEcho`).
        config: { procedureBookId: "book-1", model: "gpt-4o" },
        acceptsRetry: true,
      },
      {
        nodeType: "information_extractor",
        config: { mode: "multi_turn", model: "gpt-4o" },
        acceptsRetry: false,
      },
    ] as const)(
      "multi-turn error end of $nodeType",
      ({ nodeType, config, acceptsRetry }) => {
        const nodeExecutionId = "44444444-4444-4444-8444-444444444444";

        it.each(["failed", "completed"] as const)(
          "node.%s appends the error line, retry key only if the node takes retry_last_turn",
          (event) => {
            useExecutionStore.getState().startExecution("exec-1");
            seedConversation();
            const handlers = bindNodeHandlers();

            handlers[event]?.({
              nodeId: "conv-1",
              nodeType,
              nodeLabel: "Conversation Node",
              nodeExecutionId,
              error: "Request timed out.",
              output: {
                config,
                output: {
                  result: { messages: [], turnCount: 2, endReason: "error" },
                  error: {
                    code: "LLM_CALL_FAILED",
                    message: "Request timed out.",
                    details: { retryable: true, retryAfterSec: 12 },
                  },
                },
                meta: { interactionType: "ai_conversation" },
                port: "error",
                status: "ended",
              },
            });

            const items = useExecutionStore.getState().conversationMessages;
            expect(items).toHaveLength(4);
            const last = items[3];
            expect(last.type).toBe("system_error");
            expect(last.content).toBe("Request timed out.");
            // `retryable` · `retryAfterSec` 는 노드 종류와 상관없이 `output.error.details` 를 그대로 옮긴다.
            expect(last.systemError).toMatchObject({
              code: "LLM_CALL_FAILED",
              message: "Request timed out.",
              retryable: true,
              retryAfterSec: 12,
              nodeId: "conv-1",
              nodeLabel: "Conversation Node",
            });
            expect(last.systemError?.nodeExecutionId).toBe(
              acceptsRetry ? nodeExecutionId : undefined,
            );
            expect(last.systemError?.rowId).toBe(nodeExecutionId);
          },
        );

        // 이전 대화(seed)가 없으면 에러 줄을 붙일 자리가 없다. 노드 종류와 상관없이 `system_error` 가 생기지 않는다.
        it.each(["failed", "completed"] as const)(
          "node.%s without a prior conversation does not append the error line",
          (event) => {
            useExecutionStore.getState().startExecution("exec-1");
            const handlers = bindNodeHandlers();

            handlers[event]?.({
              nodeId: "conv-1",
              nodeType,
              nodeLabel: "Conversation Node",
              nodeExecutionId,
              error: "Request timed out.",
              output: {
                config,
                output: {
                  result: { messages: [], turnCount: 2, endReason: "error" },
                  error: {
                    code: "LLM_CALL_FAILED",
                    message: "Request timed out.",
                    details: { retryable: true, retryAfterSec: 12 },
                  },
                },
                meta: { interactionType: "ai_conversation" },
                port: "error",
                status: "ended",
              },
            });

            const items = useExecutionStore.getState().conversationMessages;
            expect(items.every((i) => i.type !== "system_error")).toBe(true);
          },
        );
      },
    );

    it("node.completed with output.output.error APPENDs system_error (multi-turn AI port=error)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { completed } = bindNodeHandlers();

      completed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        nodeLabel: "CS Bot",
        output: wrapNodeHandlerOutput({
          result: { messages: [], turnCount: 2 },
          error: {
            code: "LLM_RATE_LIMIT",
            message: "Rate limited",
            details: { retryable: true, retryAfterSec: 10 },
          },
        }),
      });

      const items = useExecutionStore.getState().conversationMessages;
      const last = items[items.length - 1];
      expect(last.type).toBe("system_error");
      expect(last.systemError?.code).toBe("LLM_RATE_LIMIT");
      expect(last.systemError?.retryAfterSec).toBe(10);
    });

    /**
     * **이 결함의 정확한 형태를 문다** (`12_24_55` CRITICAL).
     *
     * 라이브 WS 는 top-level `error` 를 **문자열**로 보내고 구조화 객체는 래퍼 한 겹
     * 아래(`output.output.error`)에만 있다. 종전 코드는 (a) `error` 를 객체로 파싱하고
     * (b) `rawOutput` 에 `undefined` 를 넘겨 **항상 `null`** 이었다 — 배너가 한 번도
     * 뜨지 않았다.
     *
     * ~~*"위 CT-S9/S10 은 `error` 를 객체로 보내므로 `direct` 분기로 통과한다"*~~
     * — **이 문장은 같은 PR 안에서 낡았다**(`01_44_22` W1). CT-S9/S10 도 production
     * shape(문자열 `error`)으로 정정했고 `direct` 분기 자체를 지웠다.
     *
     * **그래도 이 케이스를 따로 두는 이유**: CT-S9/S10 은 `retryable` 유무라는 **다른 축**을
     * 검증하느라 payload 에 여러 필드가 섞여 있다. 이 캐너리는 결함의 **최소 조합**
     * (문자열 `error` + 래퍼 `output` 하나)만 남겨, 회귀 시 *"무엇이 깨졌는지"* 가
     * 한 줄로 읽히게 한다.
     */
    it("[캐너리] 문자열 error + 래퍼 output 조합에서 배너가 뜬다 (라이브 WS 실제 shape)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { failed } = bindNodeHandlers();

      failed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        nodeLabel: "CS Bot",
        // 백엔드 emit 4곳 전수가 이 형태다 — message only.
        error: "Anthropic API returned 529 (Overloaded)",
        output: wrapNodeHandlerOutput({
          result: { messages: [], turnCount: 2 },
          error: {
            code: "LLM_OVERLOADED",
            message: "Anthropic API returned 529 (Overloaded)",
            details: { retryable: true, retryAfterSec: 5 },
          },
        }),
      });

      const items = useExecutionStore.getState().conversationMessages;
      const last = items[items.length - 1];
      expect(last.type).toBe("system_error");
      expect(last.systemError?.code).toBe("LLM_OVERLOADED");
      expect(last.systemError?.retryable).toBe(true);
      expect(last.systemError?.retryAfterSec).toBe(5);
    });

    /**
     * **`!code || !message` 가드를 문다** (`01_44_22` W2 → `02_21_19` W1).
     *
     * 이력이 두 단계다:
     * 1. `01_44_22` 가 `if (false)` 뮤테이션으로 **커버리지 0** 을 실증했다. 이 PR 은 같은
     *    함수의 `direct` 분기를 *"커버리지 0인 방어는 위험"* 이라며 지웠으면서 **형제
     *    가드에는 그 원칙을 안 적용**하고 있었다.
     * 2. 그래서 테스트를 붙였는데 **두 키를 동시에 비웠다**. 그러면 `||`→`&&` 뮤테이션이
     *    살아남는다(`02_21_19` W1 이 실증) — **분기를 못 가르는 fixture** 다.
     *
     * 그래서 **각 항을 따로 가른다**. 가드를 지우지 않는 이유는 `direct` 와 달리
     * **도달하기 때문**이다 — 백엔드가 코드 없는 `error` 객체를 싣는 것은 타입상 막히지
     * 않고, 그때 `code`/`message` 가 `undefined` 인 배너가 사용자에게 빈 칸으로 보인다.
     */
    it("[가드] `message` 만 없어도 배너를 안 띄운다 (`||` 좌항)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { failed } = bindNodeHandlers();

      failed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        error: "something went wrong",
        output: wrapNodeHandlerOutput({
          error: { code: "LLM_CALL_FAILED", details: { retryable: true } },
        }),
      });

      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(3);
      expect(items.every((i) => i.type !== "system_error")).toBe(true);
    });

    it("[가드] `code` 만 없어도 배너를 안 띄운다 (`||` 우항)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { failed } = bindNodeHandlers();

      failed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        error: "something went wrong",
        output: wrapNodeHandlerOutput({
          error: { message: "Upstream refused", details: { retryable: true } },
        }),
      });

      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(3);
      expect(items.every((i) => i.type !== "system_error")).toBe(true);
    });

    /**
     * `output` 이 배열이어도 배너가 안 뜨는지.
     *
     * ⚠️ **이 테스트는 `!Array.isArray(v)` 항을 가르지 못한다 — 그래도 남긴다.**
     * 그 항을 지우는 뮤테이션(M7)을 돌려도 **92/92 GREEN** 이다(실측). 이유는 배열이
     * `asRecord` 를 통과하더라도 `[].output` 이 `undefined` 라 다음 단계에서 어차피
     * `null` 로 떨어지기 때문 — **모든 현실 입력에 대해 등가 뮤턴트**다. WS JSON 은
     * 프로퍼티를 가진 배열을 만들 수 없으므로 그 항은 타입 수준 방어로만 존재한다.
     *
     * 검증하는 것은 *"배열이 와도 배너가 안 뜬다"* 는 **동작**이고, 그건 실제로 유효한
     * 회귀 방어다(`asRecord` 를 통째로 없애는 변경 등은 이 테스트가 문다). 항 하나를
     * 가른다고 **주장하지는 않는다** — 이름과 주석이 실제 검증 범위와 어긋나면 그것이
     * 이 PR 이 세 번 겪은 결함이다.
     */
    it("`output` 이 배열이면 배너를 안 띄운다 (동작 고정 — 항 분리는 못 함)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { failed } = bindNodeHandlers();

      failed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        error: "something went wrong",
        output: [],
      });

      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(3);
      expect(items.every((i) => i.type !== "system_error")).toBe(true);
    });

    /**
     * **`details` 하위 필드의 타입 가드를 문다** (`02_39_10` W1 · INFO 12).
     *
     * `retryable`/`retryAfterSec` 는 `typeof` 로 좁힌 뒤에만 쓰고, 아니면 각각 `false` /
     * `undefined` 로 떨어진다. 백엔드가 `retryable: "true"`(문자열) 같은 스키마 drift 를
     * 보내면 그 가드가 유일한 방어다 — 없으면 `"true"` 가 truthy 라 **`[다시 시도]` 가
     * 잘못 노출**되고, `retryAfterSec: "30"` 이면 숫자 자리에 문자열이 들어간다.
     *
     * `details` 자체가 object 가 아닌 경우(`"n/a"`)도 같은 자리에서 함께 가른다.
     *
     * **두 핸들러 모두에 넣는다** — 그 블록은 완전히 복제돼 있어서 한쪽만 테스트하면
     * 나머지가 무방비다. 이 PR 이 세 번 겪은 "형제 중 하나만" 을 반복하지 않는다.
     */
    it("[가드] `details` 필드 타입이 틀리면 안전값으로 떨어진다 — failed", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { failed } = bindNodeHandlers();

      failed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        error: "Rate limited",
        output: wrapNodeHandlerOutput({
          error: {
            code: "LLM_RATE_LIMIT",
            message: "Rate limited",
            // 스키마 drift — 둘 다 타입이 틀렸다.
            details: { retryable: "true", retryAfterSec: "30" },
          },
        }),
      });

      const last = useExecutionStore.getState().conversationMessages.at(-1);
      expect(last?.type).toBe("system_error");
      expect(last?.systemError?.retryable).toBe(false);
      expect(last?.systemError?.retryAfterSec).toBeUndefined();
    });

    it("[가드] `details` 필드 타입이 틀리면 안전값으로 떨어진다 — completed", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { completed } = bindNodeHandlers();

      completed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        output: wrapNodeHandlerOutput({
          error: {
            code: "LLM_RATE_LIMIT",
            message: "Rate limited",
            details: { retryable: "true", retryAfterSec: "30" },
          },
        }),
      });

      const last = useExecutionStore.getState().conversationMessages.at(-1);
      expect(last?.type).toBe("system_error");
      expect(last?.systemError?.retryable).toBe(false);
      expect(last?.systemError?.retryAfterSec).toBeUndefined();
    });

    it("[가드] `details` 가 object 가 아니면 안전값으로 떨어진다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { failed } = bindNodeHandlers();

      failed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        error: "Rate limited",
        output: wrapNodeHandlerOutput({
          error: { code: "LLM_RATE_LIMIT", message: "Rate limited", details: "n/a" },
        }),
      });

      const last = useExecutionStore.getState().conversationMessages.at(-1);
      expect(last?.type).toBe("system_error");
      expect(last?.systemError?.retryable).toBe(false);
    });

    /**
     * `handleNodeCompleted` 쪽 **대칭 케이스** (`02_21_19` INFO 8) — 공유 함수라 간접
     * 방어는 되지만, 두 핸들러가 각자 `isMultiTurnConversationContext` 를 부르므로 한쪽 배선이
     * 끊겨도 다른 쪽 테스트로는 안 잡힌다.
     */
    it("completed 도 이전 대화가 없으면 배너를 안 띄운다 (single-turn 대칭)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      // no seedConversation
      const { completed } = bindNodeHandlers();

      completed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        output: wrapNodeHandlerOutput({
          error: { code: "LLM_RATE_LIMIT", message: "429" },
        }),
      });

      expect(useExecutionStore.getState().conversationMessages).toHaveLength(0);
    });

    /**
     * `details` **키 자체가 없는** 조합 — `retryable` 이 `false` 로 떨어져 CT-S10 과 같이
     * `[다시 시도]` 를 숨겨야 한다 (`01_44_22` testing INFO 7).
     */
    it("[가드] `details` 가 없으면 retryable 은 false 로 떨어진다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { failed } = bindNodeHandlers();

      failed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        error: "Upstream refused the request.",
        output: wrapNodeHandlerOutput({
          error: { code: "LLM_CALL_FAILED", message: "Upstream refused the request." },
        }),
      });

      const last = useExecutionStore.getState().conversationMessages.at(-1);
      expect(last?.type).toBe("system_error");
      expect(last?.systemError?.retryable).toBe(false);
      expect(last?.systemError?.retryAfterSec).toBeUndefined();
    });

    // §4.1-a — pre-flight throw · container 실패 2경로는 `output` **키 자체가 없다**.
    // 그래서 구조화 에러에 도달할 방법이 없고 배너도 안 뜬다. 이것은 결함이 아니라
    // spec 이 규정한 정상이다. (종전 라벨은 *"옛 backend 호환"* 이었는데, 사유가 호환이
    // 아니라 **경로별 동봉 여부**다.)
    it("`output` 미동봉 경로(문자열 error 단독)는 system_error 를 APPEND 하지 않는다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { failed } = bindNodeHandlers();

      failed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        error: "Some plain string error",
      });

      const items = useExecutionStore.getState().conversationMessages;
      // 기존 3개 turn 유지 — 구조화 에러에 도달할 경로가 없다.
      expect(items).toHaveLength(3);
      expect(items.every((i) => i.type !== "system_error")).toBe(true);
    });

    it("non-AI node failure does NOT APPEND system_error", () => {
      useExecutionStore.getState().startExecution("exec-1");
      seedConversation();
      const { failed } = bindNodeHandlers();

      failed?.({
        nodeId: "http-1",
        nodeType: "http_request",
        // production shape — 이 PR 이 세운 "fixture = production shape" 원칙을
        // 음성 테스트에도 적용한다 (`01_44_22` testing INFO 8).
        error: "Server error",
        output: wrapNodeHandlerOutput({
          error: { code: "HTTP_5XX", message: "Server error" },
        }),
      });

      const items = useExecutionStore.getState().conversationMessages;
      expect(items).toHaveLength(3);
      expect(items.every((i) => i.type !== "system_error")).toBe(true);
    });

    /**
     * **`isMultiTurnConversationContext` 의 "이전 대화 없음" 분기를 실제로 태운다** (`02_02_18` W1).
     *
     * 종전 fixture 는 `output` 이 없어 `errorPayload` 가 `null` 이었고, `&&` 단락 평가로
     * **`isMultiTurnConversationContext` 를 호출하기도 전에** 차단됐다. 그래서 그 함수를
     * `return true` 로 뮤테이션해도 89/89 GREEN — 이 테스트가 검증한다고 믿은 분기가
     * 실은 무검증이었다.
     *
     * 직전 라운드가 이 케이스를 *"공허 테스트는 아니다"* 로 판정했는데 **단락 평가 순서를
     * 놓친 오판**이었고, 이번 라운드가 뮤테이션으로 반증했다.
     *
     * 그래서 `output` 을 실어 `errorPayload` 를 non-null 로 만들고, `seedConversation()` 은
     * **일부러 호출하지 않는다** — 배너를 막는 것이 `errorPayload` 부재가 아니라
     * **대화 이력 부재**임을 그 자리에서 가른다.
     */
    it("AI node failure without prior conversation context does NOT APPEND (single-turn case)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      // no seedConversation — conversationMessages empty
      const { failed } = bindNodeHandlers();

      failed?.({
        nodeId: "agent-1",
        nodeType: "ai_agent",
        error: "429",
        output: wrapNodeHandlerOutput({
          error: { code: "LLM_RATE_LIMIT", message: "429" },
        }),
      });

      // single-turn AI 는 thread 가 없으므로 inline marker 안 함
      expect(useExecutionStore.getState().conversationMessages).toHaveLength(0);
    });
  });

  describe("waiting_for_input — conversation seeding with tool messages", () => {
    function bindAndGetWaitingHandler() {
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      return (mockClient.on as Mock).mock.calls.find(
        (c: unknown[]) => c[0] === "execution.waiting_for_input",
      )?.[1] as (data: unknown) => void;
    }

    it("seeds tool items from convConfig.messages on initial waiting payload", () => {
      useExecutionStore.getState().startExecution("exec-1");
      const handler = bindAndGetWaitingHandler();

      handler({
        waitingNodeId: "agent-1",
        nodeOutput: {
          interactionType: "ai_conversation",
          conversationConfig: {
            turnCount: 1,
            messages: [
              { role: "user", content: "weather?" },
              {
                role: "assistant",
                content: "",
                toolCalls: [
                  { id: "c1", name: "get_weather", arguments: '{"city":"S"}' },
                ],
              },
              { role: "tool", toolCallId: "c1", content: '{"ok":1}' },
              { role: "assistant", content: "기온 12.3도" },
            ],
          },
        },
      });

      const items = useExecutionStore.getState().conversationMessages;
      expect(items.map((i) => i.type)).toEqual([
        "user",
        "assistant",
        "tool",
        "assistant",
      ]);
      const toolItem = items.find((i) => i.type === "tool");
      expect(toolItem).toMatchObject({
        toolCallId: "c1",
        content: "get_weather",
      });
    });
  });

  // Fix D 회귀 fix — 실시간 수신(realtimePhase=receiving) 기반 toast 신호.
  // 이전 isConnected 기반 toast 가 WS singleton 의 기존 연결 상태를 무시하여
  // 페이지 navigation 마다 false positive 발화. 새 신호 (handleSnapshot 이
  // 받았는지) 로 정확도 향상.
  describe("WS toast — realtimePhase signal (Fix D 회귀)", () => {
    beforeEach(() => {
      mockToast.warning.mockClear();
      mockToast.dismiss.mockClear();
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("snapshot 수신 시 즉시 toast dismiss + 이후 timer 발화 안 함", async () => {
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      // 초기 mount — realtimePhase=awaiting → 10초 timer 가 시작됨.
      expect(mockToast.warning).not.toHaveBeenCalled();

      // WS snapshot 도착 시뮬.
      const snapshotHandler = getHandler("execution.snapshot");
      snapshotHandler({
        executionId: "exec-1",
        execution: createMockExecution({ status: "running" }),
      });

      // dismiss 호출 (realtimePhase → receiving 의 effect).
      // React state update 가 다음 microtask 에 propagate.
      await vi.runOnlyPendingTimersAsync();
      expect(mockToast.dismiss).toHaveBeenCalledWith("ws-connection-warning");

      // 이제 10초 타이머가 발화해도 toast 가 뜨지 않아야 함 (effect 가 cleanup
      // 됐기 때문에).
      vi.advanceTimersByTime(15000);
      expect(mockToast.warning).not.toHaveBeenCalled();
    });

    it("snapshot 안 도착 + 10초 경과 시 toast 발화", async () => {
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      expect(mockToast.warning).not.toHaveBeenCalled();

      // 9초 → 아직 발화 안 함.
      vi.advanceTimersByTime(9000);
      expect(mockToast.warning).not.toHaveBeenCalled();

      // 11초 → 발화.
      vi.advanceTimersByTime(2000);
      expect(mockToast.warning).toHaveBeenCalledWith(
        expect.stringContaining("실시간 업데이트"),
        expect.objectContaining({ id: "ws-connection-warning" }),
      );
    });

    describe("REST 폴링이 회복할 수 없는 실패로 멈췄을 때 (CLE-T-EXP40W)", () => {
      const stopped = [
        expect.stringContaining("갱신이 멈췄어요"),
        expect.objectContaining({ id: "ws-connection-warning" }),
      ];
      const stop = (id: string) =>
        act(() => useExecutionStore.getState().setPollingStoppedFor(id));

      afterEach(() => useExecutionStore.getState().setPollingStoppedFor(null));

      it("지연 안내를 기다리지 않고 멈춤 안내로 바꾼다", () => {
        renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

        stop("exec-1");
        expect(mockToast.warning.mock.calls).toEqual([stopped]);

        // 10초 타이머가 지연 안내로 되돌리지 않는다.
        act(() => vi.advanceTimersByTime(15000));
        expect(mockToast.warning).toHaveBeenCalledTimes(1);
      });

      it("다른 실행이 멈춘 표시에는 반응하지 않는다", () => {
        renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

        stop("exec-0");

        expect(mockToast.warning).not.toHaveBeenCalled();
      });

      it("실시간 수신이 돌아오면 멈춤 안내를 닫는다", () => {
        renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
        stop("exec-1");
        expect(mockToast.dismiss).not.toHaveBeenCalled();

        act(() =>
          getHandler("execution.snapshot")({
            executionId: "exec-1",
            execution: createMockExecution({ status: "running" }),
          }),
        );

        expect(mockToast.dismiss).toHaveBeenCalledWith("ws-connection-warning");
      });

      it("멈춘 뒤 실행이 끝나면 안내를 닫고 지연 안내도 띄우지 않는다", () => {
        useExecutionStore.getState().startExecution("exec-1");
        renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
        stop("exec-1");
        mockToast.warning.mockClear();

        act(() => {
          useExecutionStore.getState().completeExecution();
          useExecutionStore.getState().setPollingStoppedFor(null);
        });
        act(() => vi.advanceTimersByTime(15000));

        expect(mockToast.dismiss).toHaveBeenCalledWith("ws-connection-warning");
        expect(mockToast.warning).not.toHaveBeenCalled();
      });

      it("실행이 바뀌면 멈춤 안내를 닫는다", () => {
        const { rerender } = renderHook(
          ({ id }: { id: string }) => useExecutionEvents({ executionId: id }),
          { initialProps: { id: "exec-1" } },
        );
        stop("exec-1");
        expect(mockToast.dismiss).not.toHaveBeenCalled();

        rerender({ id: "exec-2" });

        expect(mockToast.dismiss).toHaveBeenCalledWith("ws-connection-warning");
      });
    });

    describe("실행이 끝나 더 받을 것이 없을 때", () => {
      const delayed = [
        expect.stringContaining("실시간 업데이트"),
        expect.objectContaining({ id: "ws-connection-warning" }),
      ];

      afterEach(() => useExecutionStore.getState().reset());

      it("떠 있던 지연 안내를 닫는다", () => {
        useExecutionStore.getState().startExecution("exec-1");
        renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
        act(() => vi.advanceTimersByTime(11000));
        expect(mockToast.warning.mock.calls).toEqual([delayed]);
        mockToast.dismiss.mockClear();

        act(() => useExecutionStore.getState().completeExecution());

        expect(mockToast.dismiss).toHaveBeenCalledWith("ws-connection-warning");
      });

      it("마지막 턴 재시도를 기다리는 동안은 안내하고 재시도를 그만두면 닫는다", () => {
        useExecutionStore.getState().startExecution("exec-1");
        useExecutionStore.getState().failExecution("실패");
        useExecutionStore.getState().markLastTurnRetryPending("ne-1");
        renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

        act(() => vi.advanceTimersByTime(11000));
        expect(mockToast.warning.mock.calls).toEqual([delayed]);
        mockToast.dismiss.mockClear();

        act(() => useExecutionStore.getState().clearLastTurnRetryPending());

        expect(mockToast.dismiss).toHaveBeenCalledWith("ws-connection-warning");
      });

      it("실행 상세 화면에서 끝난 실행을 처음 열면 지연 안내를 띄우지 않는다", () => {
        // 상세 화면은 열 때 store 를 비우고 REST 응답을 바로 넣는다. 끝난 실행의 응답은 실행 ID 를 채우지 않는다.
        useExecutionStore.getState().reset();
        renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

        act(() =>
          applyExecutionSnapshot({
            ...createMockExecution({ status: "completed" }),
            status: "completed",
            activeRunningMs: 0,
            triggerSource: "manual",
            triggerLabel: null,
          }),
        );
        expect(useExecutionStore.getState().executionId).toBeNull();
        act(() => vi.advanceTimersByTime(15000));

        expect(mockToast.warning).not.toHaveBeenCalled();
      });

      it("store 에 남은 다른 실행이 끝난 것에는 반응하지 않는다", () => {
        useExecutionStore.getState().startExecution("exec-0");
        useExecutionStore.getState().completeExecution();
        renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

        act(() => vi.advanceTimersByTime(11000));

        expect(mockToast.warning.mock.calls).toEqual([delayed]);
      });
    });

    it("executionId 변경 시 realtimePhase reset → 새 timer 시작", async () => {
      const { rerender } = renderHook(
        ({ id }: { id: string }) => useExecutionEvents({ executionId: id }),
        { initialProps: { id: "exec-1" } },
      );

      // exec-1 의 snapshot 도착 → realtimePhase=receiving.
      const snapshotHandler = getHandler("execution.snapshot");
      snapshotHandler({
        executionId: "exec-1",
        execution: createMockExecution({ id: "exec-1" }),
      });
      await vi.runOnlyPendingTimersAsync();
      mockToast.warning.mockClear();
      mockToast.dismiss.mockClear();

      // exec-2 로 navigate — render-time prop change reset 이 realtimePhase
      // 를 awaiting 으로 되돌려 새 timer 시작.
      rerender({ id: "exec-2" });
      expect(mockToast.warning).not.toHaveBeenCalled();

      vi.advanceTimersByTime(11000);
      expect(mockToast.warning).toHaveBeenCalled();
    });
  });

  // CLE-T-KMQ43W — WS 구독이 실패하거나 스냅샷이 10초 안에 오지 않으면
  // `needsRestPolling` 을 켜서 호출자(에디터)가 REST 폴링으로 store 를 채우게 한다.
  // 스냅샷이나 이 실행의 이벤트가 오면 끈다.
  describe("needsRestPolling — REST 폴링 대체 경로 신호", () => {
    /** 같은 이벤트에 붙은 핸들러를 모두 부른다(실제 socket 의 emit 과 같다). */
    function fireAll(eventName: string, data: unknown): void {
      for (const call of (mockClient.on as Mock).mock.calls) {
        if (call[0] === eventName) (call[1] as (d: unknown) => void)(data);
      }
    }

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("처음에는 꺼져 있고 스냅샷 없이 10초가 지나면 켜진다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      expect(result.current.needsRestPolling).toBe(false);
      expect(result.current.receivingRealtime).toBe(false);

      act(() => {
        vi.advanceTimersByTime(9_999);
      });
      expect(result.current.needsRestPolling).toBe(false);

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(result.current.needsRestPolling).toBe(true);
      expect(result.current.receivingRealtime).toBe(false);
    });

    it("스냅샷이 오면 꺼진다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(result.current.needsRestPolling).toBe(true);

      act(() => {
        fireAll("execution.snapshot", {
          executionId: "exec-1",
          execution: createMockExecution(),
        });
      });
      expect(result.current.needsRestPolling).toBe(false);
      expect(result.current.receivingRealtime).toBe(true);
    });

    it("이 실행의 노드 이벤트가 오면 스냅샷 없이도 꺼지고 토스트를 닫는다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(result.current.needsRestPolling).toBe(true);
      mockToast.dismiss.mockClear();

      act(() => {
        fireAll("execution.node.started", {
          executionId: "exec-1",
          nodeId: "n1",
          nodeType: "manual_trigger",
          nodeLabel: "Start",
        });
      });
      expect(result.current.needsRestPolling).toBe(false);
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(mockToast.dismiss).toHaveBeenCalledWith("ws-connection-warning");
    });

    it("다른 실행의 이벤트로는 꺼지지 않는다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      act(() => {
        vi.advanceTimersByTime(10_000);
      });

      act(() => {
        fireAll("execution.node.started", {
          executionId: "exec-other",
          nodeId: "n1",
        });
      });
      expect(result.current.needsRestPolling).toBe(true);
    });

    // 서버(`websocket.gateway.ts` handleSubscribe)의 실패 ack 에는 요청한 channel 이 실린다
    // (CLE-API-WS-MSG §4.4). 이 실행 채널의 실패만 켜고 다른 채널의 실패는 거른다.
    it("이 실행 채널의 구독 실패 ack 가 오면 10초를 기다리지 않고 켠다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      act(() => {
        fireAll("subscribed", {
          success: false,
          error: "Not authorized to subscribe",
          code: "FORBIDDEN",
          channel: "execution:exec-1",
        });
      });
      expect(result.current.needsRestPolling).toBe(true);
      expect(result.current.receivingRealtime).toBe(false);
      expect(mockToast.warning).not.toHaveBeenCalled();
    });

    it("다른 채널의 구독 실패 ack 로는 켜지 않는다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      act(() => {
        for (const channel of [
          "execution:exec-2",
          "background:run:run-1",
          "kb:doc-1",
          "",
        ]) {
          fireAll("subscribed", {
            success: false,
            error: "Not authorized to subscribe",
            code: "FORBIDDEN",
            channel,
          });
        }
      });
      expect(result.current.needsRestPolling).toBe(false);

      // 거른 ack 가 신호를 남기지 않았다. 10초가 지나야 켜진다.
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(result.current.needsRestPolling).toBe(true);
    });

    // 실패 응답에 channel 을 싣기 전의 서버는 channel 없이 보낸다. 어느 구독의 실패인지 가릴
    // 수 없어 이 실행의 실패로 보고 켠다.
    it("channel 이 없는 구독 실패 ack 가 오면 10초를 기다리지 않고 켠다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      act(() => {
        fireAll("subscribed", {
          success: false,
          error: "Not authorized to subscribe",
          code: "FORBIDDEN",
        });
      });
      expect(result.current.needsRestPolling).toBe(true);
      // 토스트는 그대로 10초 뒤에 뜬다(재연결 깜빡임 방지).
      expect(mockToast.warning).not.toHaveBeenCalled();
    });

    it("성공 ack 로는 켜지 않는다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      act(() => {
        fireAll("subscribed", { success: true, channel: "execution:exec-1" });
      });
      expect(result.current.needsRestPolling).toBe(false);
    });

    it("연결을 기다리다 실패하면 바로 켠다", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      mockClient.waitForConnect.mockRejectedValue(new Error("connect_error"));

      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(result.current.needsRestPolling).toBe(true);
      warn.mockRestore();
    });

    it("스냅샷을 받은 뒤 늦게 온 구독 실패 ack 로는 켜지 않는다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      act(() => {
        fireAll("execution.snapshot", {
          executionId: "exec-1",
          execution: createMockExecution(),
        });
      });
      act(() => {
        fireAll("subscribed", {
          success: false,
          error: "Subscription limit exceeded",
          code: "SUBSCRIPTION_LIMIT_EXCEEDED",
        });
      });
      expect(result.current.needsRestPolling).toBe(false);

      // 실패 ack 가 신호를 남기지 않았는지는 연결이 끊긴 뒤에 드러난다. 남겼다면
      // 끊기는 즉시 켜지고, 아니면 다시 10초를 기다린다.
      act(() => {
        fireAll("disconnect", "transport close");
      });
      expect(result.current.needsRestPolling).toBe(false);
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(result.current.needsRestPolling).toBe(true);
    });

    it("이벤트만 받은 뒤 늦게 온 구독 실패 ack 로도 켜지 않는다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      act(() => {
        fireAll("execution.node.started", {
          executionId: "exec-1",
          nodeId: "n1",
        });
      });
      act(() => {
        fireAll("subscribed", {
          success: false,
          error: "Not authorized to subscribe",
          code: "FORBIDDEN",
        });
        fireAll("disconnect", "transport close");
      });
      expect(result.current.needsRestPolling).toBe(false);
    });

    it("연결이 끊겨 실시간 수신 표시가 지워지면 실패 ack 가 다시 켠다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      act(() => {
        fireAll("execution.snapshot", {
          executionId: "exec-1",
          execution: createMockExecution(),
        });
      });
      act(() => {
        fireAll("disconnect", "transport close");
      });
      act(() => {
        fireAll("subscribed", {
          success: false,
          error: "Not authenticated",
          code: "UNAUTHENTICATED",
        });
      });
      expect(result.current.needsRestPolling).toBe(true);
    });

    it("연결이 끊기면 다시 10초를 기다려 켠다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      act(() => {
        fireAll("execution.snapshot", {
          executionId: "exec-1",
          execution: createMockExecution(),
        });
      });
      expect(result.current.needsRestPolling).toBe(false);
      expect(result.current.receivingRealtime).toBe(true);

      act(() => {
        fireAll("disconnect", "transport close");
      });
      expect(result.current.receivingRealtime).toBe(false);
      act(() => {
        vi.advanceTimersByTime(9_000);
      });
      expect(result.current.needsRestPolling).toBe(false);
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(result.current.needsRestPolling).toBe(true);
    });

    it("executionId 가 바뀌면 꺼진 상태에서 다시 기다린다", () => {
      const { result, rerender } = renderHook(
        ({ id }: { id: string }) => useExecutionEvents({ executionId: id }),
        { initialProps: { id: "exec-1" } },
      );
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(result.current.needsRestPolling).toBe(true);

      rerender({ id: "exec-2" });
      expect(result.current.needsRestPolling).toBe(false);
    });

    // `disposed` 가드: 앞 실행의 연결 대기(`waitForConnect`)가 cleanup 뒤에 늦게 실패해도
    // 새 실행의 폴링 신호를 켜면 안 된다. 켜지면 새 실행이 10초를 기다리지 않고 폴링한다.
    it("앞 실행의 연결 대기가 cleanup 뒤에 늦게 실패해도 새 실행의 폴링 신호를 켜지 않는다", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      let rejectFirst: (err: Error) => void = () => {};
      mockClient.waitForConnect.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectFirst = reject;
          }),
      );

      const { result, rerender } = renderHook(
        ({ id }: { id: string }) => useExecutionEvents({ executionId: id }),
        { initialProps: { id: "exec-1" } },
      );
      // 새 실행으로 바뀌면 앞 effect 가 cleanup 된다. 새 effect 의 연결 대기는 바로 성공한다.
      rerender({ id: "exec-2" });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(result.current.needsRestPolling).toBe(false);
      expect(warn).not.toHaveBeenCalled();

      await act(async () => {
        rejectFirst(new Error("connect_error"));
        await Promise.resolve();
        await Promise.resolve();
      });

      // 늦은 실패가 실제로 catch 에 닿았다(경고가 남는다)는 것을 확인한 뒤 신호를 본다.
      expect(warn).toHaveBeenCalledTimes(1);
      expect(result.current.needsRestPolling).toBe(false);
      warn.mockRestore();
    });

    // 이벤트 이름 표 하나로 상태 핸들러와 실시간 수신 표시 핸들러를 함께 다는지 지킨다.
    // 표 밖에서 이벤트를 따로 bind 하거나 표시 핸들러를 빼먹으면 폴링이 꺼지지 않는다.
    it("상태 핸들러가 붙은 모든 execution 이벤트에 수신 표시 핸들러도 붙고 cleanup 에서 함께 떨어진다", () => {
      const { unmount } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      const byEvent = new Map<string, Set<unknown>>();
      for (const [name, handler] of (mockClient.on as Mock).mock.calls) {
        // snapshot 은 핸들러 하나가 상태 반영과 수신 표시를 함께 한다.
        if (!name.startsWith("execution.") || name === "execution.snapshot") {
          continue;
        }
        byEvent.set(name, (byEvent.get(name) ?? new Set()).add(handler));
      }
      expect(byEvent.size).toBeGreaterThan(0);
      // 다른 화면의 재시도를 알아채는 핸들러(last-turn-retry-probe)가 하나 더 붙는 이벤트.
      const withRetryProbe = new Set([
        "execution.node.started",
        "execution.completed",
        "execution.failed",
        "execution.cancelled",
      ]);
      for (const [name, handlers] of byEvent) {
        expect(handlers.size, `${name} 의 핸들러 수`).toBe(
          withRetryProbe.has(name) ? 3 : 2,
        );
      }

      (mockClient.off as Mock).mockClear();
      unmount();
      const offCalls = (mockClient.off as Mock).mock.calls;
      for (const [name, handlers] of byEvent) {
        for (const handler of handlers) {
          expect(offCalls, `${name} cleanup`).toContainEqual([name, handler]);
        }
      }
    });

    it("cleanup 에서 subscribed · 이벤트 표시 리스너를 함께 뗀다", () => {
      const { unmount } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      const onCalls = (mockClient.on as Mock).mock.calls;
      const ackHandler = onCalls.find((c) => c[0] === "subscribed")?.[1];
      // 상태 반영 · 수신 표시 · 다른 화면의 재시도 알아채기.
      const markers = onCalls.filter((c) => c[0] === "execution.node.started");
      expect(ackHandler).toBeDefined();
      expect(markers.length).toBe(3);

      (mockClient.off as Mock).mockClear();
      unmount();
      const offCalls = (mockClient.off as Mock).mock.calls;
      expect(offCalls).toContainEqual(["subscribed", ackHandler]);
      for (const [, handler] of markers) {
        expect(offCalls).toContainEqual(["execution.node.started", handler]);
      }
    });
  });

  // CLE-T-TP2T6Q — 실시간 경로 상태는 "수신 대기 / 실시간 수신 중 / 폴링 필요" 세 값이다.
  // 신호마다 다음 상태를 정하는 순수 함수를 표로 고정한다.
  describe("nextRealtimePhase — 실시간 경로 상태 전이", () => {
    it.each([
      // 실시간 데이터(이 실행의 스냅샷 · 이벤트)가 오면 어느 상태에서든 수신 중이 된다.
      ["awaiting", "received", "receiving"],
      ["receiving", "received", "receiving"],
      ["fallback", "received", "receiving"],
      // 연결이 끊기면 수신 표시만 지운다. 폴링 중이면 폴링을 이어 간다.
      ["awaiting", "disconnected", "awaiting"],
      ["receiving", "disconnected", "awaiting"],
      ["fallback", "disconnected", "fallback"],
      // 구독 · 연결 실패는 아직 받은 데이터가 없을 때만 폴링을 켠다.
      ["awaiting", "failed", "fallback"],
      ["receiving", "failed", "receiving"],
      ["fallback", "failed", "fallback"],
      // 10초 무수신은 기다리는 중일 때만 폴링을 켠다.
      ["awaiting", "timedOut", "fallback"],
      ["receiving", "timedOut", "receiving"],
      ["fallback", "timedOut", "fallback"],
    ] as const)("%s + %s → %s", (phase, signal, expected) => {
      expect(nextRealtimePhase(phase, signal)).toBe(expected);
    });
  });

  describe("needsRestPolling 전이 · effect 실행별 취소 표시 (CLE-T-TP2T6Q)", () => {
    /** 같은 이벤트에 붙은 핸들러를 모두 부른다(실제 socket 의 emit 과 같다). */
    function fireAll(eventName: string, data: unknown): void {
      for (const call of (mockClient.on as Mock).mock.calls) {
        if (call[0] === eventName) (call[1] as (d: unknown) => void)(data);
      }
    }

    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    // 폴링 중에 스냅샷이 오면 폴링 신호를 지워야 한다. 지우지 않으면 연결이 끊기는 즉시
    // 10초를 기다리지 않고 다시 켜진다.
    it("10초 경과(켜짐) → 스냅샷(꺼짐) → 연결 끊김(꺼짐) → 10초 경과(켜짐)", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(result.current.needsRestPolling).toBe(true);

      act(() => {
        fireAll("execution.snapshot", {
          executionId: "exec-1",
          execution: createMockExecution(),
        });
      });
      expect(result.current.needsRestPolling).toBe(false);

      act(() => {
        fireAll("disconnect", "transport close");
      });
      expect(result.current.needsRestPolling).toBe(false);
      act(() => {
        vi.advanceTimersByTime(9_999);
      });
      expect(result.current.needsRestPolling).toBe(false);

      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(result.current.needsRestPolling).toBe(true);
    });

    // 실시간 데이터를 받은 뒤 늦게 끝난 연결 대기의 실패는 폴링을 켜지 않는다.
    it("연결 대기 중 스냅샷이 먼저 오고 그 뒤 연결 대기가 실패해도 켜지 않는다", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      let rejectConnect: (err: Error) => void = () => {};
      mockClient.waitForConnect.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectConnect = reject;
          }),
      );
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-1" }),
      );

      act(() => {
        fireAll("execution.snapshot", {
          executionId: "exec-1",
          execution: createMockExecution(),
        });
      });
      await act(async () => {
        rejectConnect(new Error("connect_error"));
        await Promise.resolve();
        await Promise.resolve();
      });

      // 실패가 catch 에 닿았는지 확인한 뒤 신호를 본다.
      expect(warn).toHaveBeenCalledTimes(1);
      expect(result.current.needsRestPolling).toBe(false);
      warn.mockRestore();
    });

    // 앞 effect 실행의 연결 대기가 새 실행이 시작된 뒤에 성공해도 옛 채널을 구독하지 않는다.
    // 예전에는 공유 ref 를 새 실행이 곧바로 false 로 되돌려 옛 채널을 구독했다.
    it("앞 실행의 연결 대기가 새 실행 뒤에 성공해도 옛 채널을 구독하지 않는다", async () => {
      let resolveFirst: () => void = () => {};
      mockClient.waitForConnect.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveFirst = resolve;
          }),
      );
      const { rerender } = renderHook(
        ({ id }: { id: string }) => useExecutionEvents({ executionId: id }),
        { initialProps: { id: "exec-1" } },
      );
      rerender({ id: "exec-2" });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockClient.subscribe).toHaveBeenCalledWith("execution:exec-2");

      await act(async () => {
        resolveFirst();
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockClient.subscribe).not.toHaveBeenCalledWith("execution:exec-1");
    });

    it("앞 실행의 토큰 갱신이 새 실행 뒤에 끝나도 그 토큰으로 연결하지 않는다", async () => {
      tokenState.access = null;
      const pending: Array<(token: string) => void> = [];
      tokenState.refresh = () =>
        new Promise<string | null>((resolve) => {
          pending.push(resolve);
        });

      const { rerender } = renderHook(
        ({ id }: { id: string }) => useExecutionEvents({ executionId: id }),
        { initialProps: { id: "exec-1" } },
      );
      rerender({ id: "exec-2" });
      expect(pending).toHaveLength(2);

      await act(async () => {
        pending[0]("token-from-exec-1");
        await Promise.resolve();
      });
      expect(mockClient.connect).not.toHaveBeenCalledWith("token-from-exec-1");

      await act(async () => {
        pending[1]("token-from-exec-2");
        await Promise.resolve();
      });
      expect(mockClient.connect).toHaveBeenCalledWith("token-from-exec-2");
    });

    // cleanup 은 리스너를 떼지만 이미 떠 있던 콜백(소켓 emit 도중 · 비동기 이어 하기)은
    // 늦게 불릴 수 있다. 앞 실행이 단 핸들러를 새 실행 뒤에 불러도 새 실행에 닿지 않는다.
    it("앞 실행이 단 핸들러가 새 실행 뒤에 불려도 구독 · 폴링 신호 · store 에 닿지 않는다", async () => {
      const { result, rerender } = renderHook(
        ({ id }: { id: string }) => useExecutionEvents({ executionId: id }),
        { initialProps: { id: "exec-1" } },
      );
      await act(async () => {
        await Promise.resolve();
      });
      const firstRunHandlers = (mockClient.on as Mock).mock.calls.slice();
      const fireFirstRun = (eventName: string, data: unknown) => {
        for (const [name, handler] of firstRunHandlers) {
          if (name === eventName) (handler as (d: unknown) => void)(data);
        }
      };

      rerender({ id: "exec-2" });
      await act(async () => {
        await Promise.resolve();
      });
      (mockClient.subscribe as Mock).mockClear();

      // 재연결 콜백 → 옛 채널 재구독 금지.
      await act(async () => {
        fireFirstRun("connect", undefined);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(mockClient.subscribe).not.toHaveBeenCalled();

      // 옛 실행의 스냅샷 → 새 실행의 수신 표시 · store 반영 금지.
      act(() => {
        fireFirstRun("execution.snapshot", {
          executionId: "exec-1",
          execution: createMockExecution({ id: "exec-1", status: "completed" }),
        });
      });
      expect(useExecutionStore.getState().status).toBe("idle");

      // 실패 ack → 새 실행의 폴링 신호 금지.
      act(() => {
        fireFirstRun("subscribed", {
          success: false,
          error: "Not authorized to subscribe",
          code: "FORBIDDEN",
        });
      });
      expect(result.current.needsRestPolling).toBe(false);

      // 새 실행은 스냅샷을 받지 못했으므로 10초 뒤에 폴링으로 넘어간다.
      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(result.current.needsRestPolling).toBe(true);
    });

    // 같은 소켓으로 다른 실행의 스냅샷이 올 수 있다(앞 실행 채널의 늦은 스냅샷 등).
    // 이 실행의 스냅샷만 store 에 넣고 실시간 수신으로 센다.
    it("다른 실행의 스냅샷은 store 에 넣지 않고 실시간 수신으로 세지 않는다", () => {
      const { result } = renderHook(() =>
        useExecutionEvents({ executionId: "exec-2" }),
      );
      act(() => {
        fireAll("execution.snapshot", {
          executionId: "exec-1",
          execution: createMockExecution({ id: "exec-1", status: "completed" }),
        });
      });
      expect(useExecutionStore.getState().status).toBe("idle");

      act(() => {
        vi.advanceTimersByTime(10_000);
      });
      expect(result.current.needsRestPolling).toBe(true);
    });
  });

  // spec/conventions/conversation-thread.md §9.3 — conversation Preview 의
  // 1차 데이터 소스는 conversationThread.turns snapshot.
  describe("ai_conversation waiting_for_input — conversationThread snapshot 우선", () => {
    it("nodeOutput.meta.turnDebug 의 LLM 호출 기록을 스레드의 답에 붙인다 (CLE-T-QEAJ4P)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const ai = { nodeId: "ai-1", nodeLabel: "AI Agent", nodeType: "ai_agent" };
      const call = { requestPayload: { q: 1 }, responsePayload: { a: 1 }, durationMs: 7 };

      getWaitingHandler()({
        waitingNodeId: "ai-1",
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeOutput: {
          conversationConfig: {
            messages: [
              { role: "user", content: "질문" },
              { role: "assistant", content: "답" },
            ],
            turnCount: 1,
            maxTurns: 5,
          },
          meta: { turnDebug: [{ turnIndex: 1, llmCalls: [call] }] },
        },
        conversationThread: {
          id: "default",
          nextSeq: 2,
          turns: [
            { ...ai, seq: 0, source: "ai_user", text: "질문" },
            { ...ai, seq: 1, source: "ai_assistant", text: "답" },
          ],
        },
      });

      expect(
        useExecutionStore.getState().conversationMessages.at(-1),
      ).toMatchObject({ type: "assistant", content: "답", ...call });
    });

    function getWaitingHandler() {
      const onCalls = (mockClient.on as Mock).mock.calls;
      return onCalls.find(
        (c: unknown[]) => c[0] === "execution.waiting_for_input",
      )?.[1] as (data: unknown) => void;
    }

    it("conversationThread.turns 가 있으면 emit messages 대신 thread snapshot 으로 변환", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const handler = getWaitingHandler();

      handler({
        waitingNodeId: "ai-1",
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeOutput: {
          conversationConfig: {
            // emit messages 는 prefix 박힌 형태로 들어와도 무시되어야 한다
            messages: [{ role: "user", content: "[from Template] noise" }],
            turnCount: 1,
            maxTurns: 5,
          },
        },
        conversationThread: {
          id: "default",
          nextSeq: 2,
          turns: [
            {
              seq: 0,
              nodeId: "tpl-1",
              nodeLabel: "Template",
              nodeType: "template",
              source: "presentation_user",
              text: "clicked: AI와 대화하기",
              data: { buttonId: "open_chat", buttonLabel: "AI와 대화하기" },
            },
            {
              seq: 1,
              nodeId: "ai-1",
              nodeLabel: "AI Agent",
              nodeType: "ai_agent",
              source: "ai_user",
              text: "질문",
            },
          ],
        },
      });

      const msgs = useExecutionStore.getState().conversationMessages;
      expect(msgs).toHaveLength(2);
      expect(msgs[0].type).toBe("presentation");
      expect(msgs[0].presentation?.nodeLabel).toBe("Template");
      expect(msgs[1].type).toBe("user");
      expect(msgs[1].content).toBe("질문");
    });

    it("재emit 시 동일 snapshot 은 store 를 덮어쓰지 않는다 (idempotency)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const handler = getWaitingHandler();

      const payload = {
        waitingNodeId: "ai-1",
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeOutput: { conversationConfig: { messages: [] } },
        conversationThread: {
          id: "default",
          nextSeq: 1,
          turns: [
            {
              seq: 0,
              nodeId: "ai-1",
              nodeLabel: "AI Agent",
              nodeType: "ai_agent",
              source: "ai_user",
              text: "안녕",
            },
          ],
        },
      };

      handler(payload);
      const first = useExecutionStore.getState().conversationMessages;
      expect(first).toHaveLength(1);

      // Mid-snapshot 로컬로 추가된 in-flight live turn 을 시뮬레이션.
      useExecutionStore.getState().addConversationMessage({
        type: "assistant",
        content: "응답 중...",
        turnIndex: 1,
      });
      const accumulated = useExecutionStore.getState().conversationMessages;
      expect(accumulated).toHaveLength(2);

      // 같은 payload 재emit (WS reconnect 시뮬레이션). 동일 nextSeq 이므로
      // 누적된 live turn 을 덮어쓰지 않아야 한다.
      handler(payload);
      const after = useExecutionStore.getState().conversationMessages;
      expect(after).toHaveLength(2);
      expect(after[1].content).toBe("응답 중...");
    });

    it("새 turn 이 추가된 snapshot 이 오면 (nextSeq advance) 덮어쓴다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const handler = getWaitingHandler();

      handler({
        waitingNodeId: "ai-1",
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeOutput: { conversationConfig: { messages: [] } },
        conversationThread: {
          id: "default",
          nextSeq: 1,
          turns: [
            {
              seq: 0,
              nodeId: "ai-1",
              nodeLabel: "AI Agent",
              nodeType: "ai_agent",
              source: "ai_user",
              text: "first",
            },
          ],
        },
      });

      handler({
        waitingNodeId: "ai-1",
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeOutput: { conversationConfig: { messages: [] } },
        conversationThread: {
          id: "default",
          nextSeq: 3,
          turns: [
            {
              seq: 0,
              nodeId: "ai-1",
              nodeLabel: "AI Agent",
              nodeType: "ai_agent",
              source: "ai_user",
              text: "first",
            },
            {
              seq: 1,
              nodeId: "ai-1",
              nodeLabel: "AI Agent",
              nodeType: "ai_agent",
              source: "ai_assistant",
              text: "reply",
            },
            {
              seq: 2,
              nodeId: "ai-1",
              nodeLabel: "AI Agent",
              nodeType: "ai_agent",
              source: "ai_user",
              text: "second",
            },
          ],
        },
      });

      const msgs = useExecutionStore.getState().conversationMessages;
      expect(msgs).toHaveLength(3);
      expect(msgs[1].content).toBe("reply");
      expect(msgs[2].content).toBe("second");
    });

    // 회귀: ai_message 가 thread items 를 message-derived items 로 덮어쓴
    // 직후 후속 waiting_for_input 의 thread snapshot 이 source 분기
    // (presentation_user) 를 복원해야 한다 (spec §9.1). 기존 idempotency
    // 가드는 `conversationMessages.length` 와 비교했고 multi-turn 사이클이
    // 끝나면 length 가 마침 thread nextSeq 와 같아져 영구 skip — Template
    // click 이 plain user bubble 로 박혀버리는 회귀가 있었다.
    it("ai_message 덮어쓰기 후 후속 waiting_for_input snapshot 으로 presentation 복원", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const waitingHandler = getWaitingHandler();
      const onCalls = (mockClient.on as Mock).mock.calls;
      const aiMessageHandler = onCalls.find(
        (c: unknown[]) => c[0] === "execution.ai_message",
      )?.[1] as (data: unknown) => void;

      // 1) 초기 waiting — thread 에 Template presentation_user + AI 인사.
      waitingHandler({
        waitingNodeId: "ai-1",
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeOutput: { conversationConfig: { messages: [], turnCount: 0, maxTurns: 5 } },
        conversationThread: {
          id: "default",
          nextSeq: 2,
          turns: [
            {
              seq: 0,
              nodeId: "tpl-1",
              nodeLabel: "Template",
              nodeType: "template",
              source: "presentation_user",
              text: "clicked: AI와 대화하기",
              data: { buttonId: "open_chat", buttonLabel: "AI와 대화하기" },
            },
            {
              seq: 1,
              nodeId: "ai-1",
              nodeLabel: "AI Agent",
              nodeType: "ai_agent",
              source: "ai_assistant",
              text: "안녕하세요",
            },
          ],
        },
      });
      expect(
        useExecutionStore.getState().conversationMessages[0].type,
      ).toBe("presentation");

      // 2) 사용자가 turn 진행 후 ai_message 도착 — 주입된 메시지의 출처 접두를 읽어 첫 항목을 같은 카드로
      //    그린다. 노드 종류와 버튼 ID 는 메시지에 없다.
      aiMessageHandler({
        nodeId: "ai-1",
        message: "안녕하세요. 무엇을 도와드릴까요?",
        turnCount: 1,
        messages: [
          {
            role: "user",
            content: "[from Template] clicked: AI와 대화하기",
            source: "injected",
          },
          { role: "user", content: "지금 어떤 상품이 판매중이야?" },
          {
            role: "assistant",
            content: "현재 판매중인 상품 목록입니다.",
          },
        ],
      });
      const afterAiMessage =
        useExecutionStore.getState().conversationMessages;
      // length 가 새 nextSeq 와 우연히 같아지는 시나리오 재현.
      expect(afterAiMessage).toHaveLength(3);
      expect(afterAiMessage[0]).toMatchObject({
        type: "presentation",
        presentation: {
          nodeLabel: "Template",
          interactionType: "button_click",
          data: { buttonLabel: "AI와 대화하기" },
        },
      });

      // 3) 후속 waiting_for_input — nextSeq 가 advance 했으므로 thread
      //    snapshot 으로 다시 적용되고 presentation 분기가 복원된다.
      waitingHandler({
        waitingNodeId: "ai-1",
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeOutput: { conversationConfig: { messages: [], turnCount: 1, maxTurns: 5 } },
        conversationThread: {
          id: "default",
          nextSeq: 3,
          turns: [
            {
              seq: 0,
              nodeId: "tpl-1",
              nodeLabel: "Template",
              nodeType: "template",
              source: "presentation_user",
              text: "clicked: AI와 대화하기",
              data: { buttonId: "open_chat", buttonLabel: "AI와 대화하기" },
            },
            {
              seq: 1,
              nodeId: "ai-1",
              nodeLabel: "AI Agent",
              nodeType: "ai_agent",
              source: "ai_user",
              text: "지금 어떤 상품이 판매중이야?",
            },
            {
              seq: 2,
              nodeId: "ai-1",
              nodeLabel: "AI Agent",
              nodeType: "ai_agent",
              source: "ai_assistant",
              text: "현재 판매중인 상품 목록입니다.",
            },
          ],
        },
      });

      const restored = useExecutionStore.getState().conversationMessages;
      expect(restored).toHaveLength(3);
      expect(restored[0].type).toBe("presentation");
      // 버튼 ID 와 노드 종류는 스냅샷에만 있다. 스냅샷이 다시 적용됐다는 표시다.
      expect(restored[0].presentation).toMatchObject({
        nodeLabel: "Template",
        nodeType: "template",
        data: { buttonId: "open_chat" },
      });
      expect(restored[1].type).toBe("user");
      expect(restored[2].type).toBe("assistant");
    });

    it("includeToolTurns:false 시 직전 ai_message 가 만든 🔧 tool row 가 thread 적용 후에도 보존된다 (PR #206 회귀)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const handler = getWaitingHandler();

      // Setup: 직전 ai_message 가 store 에 user / intermediate assistant / tool /
      // final assistant 를 채워둔 상태 — `setConversationMessages` 로 시뮬레이션.
      useExecutionStore.getState().setConversationMessages([
        { type: "user", content: "질문", turnIndex: 1 },
        {
          type: "assistant",
          content: "",
          turnIndex: 1,
          assistantToolCalls: [{ name: "kb_search", arguments: "{}" }],
        },
        {
          type: "tool",
          content: "kb_search",
          turnIndex: 1,
          toolCallId: "call_1",
          toolStatus: "success",
        },
        { type: "assistant", content: "최종 답변", turnIndex: 1 },
      ], null);

      // 그 후 waiting_for_input 이 lean thread (includeToolTurns:false) 로 도착.
      handler({
        waitingNodeId: "ai-1",
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeOutput: { conversationConfig: { messages: [], turnCount: 1, maxTurns: 5 } },
        conversationThread: {
          id: "default",
          nextSeq: 2,
          turns: [
            {
              seq: 0,
              nodeId: "ai-1",
              nodeLabel: "AI Agent",
              nodeType: "ai_agent",
              source: "ai_user",
              text: "질문",
            },
            {
              seq: 1,
              nodeId: "ai-1",
              nodeLabel: "AI Agent",
              nodeType: "ai_agent",
              source: "ai_assistant",
              text: "최종 답변",
            },
          ],
        },
      });

      const msgs = useExecutionStore.getState().conversationMessages;
      // tool row + intermediate assistant 가 thread items 사이에 보존돼야 한다.
      expect(msgs.map((i) => i.type)).toEqual([
        "user",
        "assistant",
        "tool",
        "assistant",
      ]);
      expect(msgs[2].toolCallId).toBe("call_1");
      expect(msgs[2].toolStatus).toBe("success");
    });

    it("thread snapshot 부재 시 emit messages fallback (backward compat)", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      const handler = getWaitingHandler();

      handler({
        waitingNodeId: "ai-1",
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeOutput: {
          conversationConfig: {
            messages: [{ role: "user", content: "fallback msg" }],
            turnCount: 1,
            maxTurns: 5,
          },
        },
        // conversationThread 미동봉 (옛 backend)
      });

      const msgs = useExecutionStore.getState().conversationMessages;
      expect(msgs).toHaveLength(1);
      expect(msgs[0].type).toBe("user");
      expect(msgs[0].content).toBe("fallback msg");
    });
  });

  // CLE-IX-TYPES 처리 분기 매트릭스 `sop_confirmation` (a)·(b) — SOP 에이전트 노드의 확인 카드
  // 대기는 `ai_conversation` 과 같이 적용하고 대기 유형만 `sop_confirmation` 으로 둔다. 카드 ·
  // 선택지는 `nodeOutput.conversationConfig` 에 실려 오고 store 의 대기 설정에 그대로 남는다.
  describe("sop_confirmation waiting_for_input — SOP 확인 카드 대기", () => {
    const CARD = {
      caseId: "case-1",
      actionId: "act-1",
      version: 1,
      procedureName: "주문 취소",
      actionKind: "delete",
      level: "confirm",
      summary: "주문 #1001 을 취소합니다.",
      values: [],
    };
    const CHOICE = {
      caseId: "case-2",
      options: [{ procedureId: "p-refund", label: "환불" }],
    };

    function getWaitingHandler() {
      return (mockClient.on as Mock).mock.calls.find(
        (c: unknown[]) => c[0] === "execution.waiting_for_input",
      )?.[1] as (data: unknown) => void;
    }

    it("대기 유형을 sop_confirmation 으로 두고 카드 · 선택지를 대기 설정에 싣는다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      getWaitingHandler()({
        waitingNodeId: "sop-1",
        waitingNodeType: "sop_agent",
        interactionType: "sop_confirmation",
        nodeOutput: {
          conversationConfig: {
            messages: [
              { role: "user", content: "주문 취소해 주세요" },
              { role: "assistant", content: "아래 내용으로 취소할까요?" },
            ],
            turnCount: 1,
            pendingConfirmations: [CARD],
            pendingChoices: [CHOICE],
          },
        },
      });

      const state = useExecutionStore.getState();
      expect(state.status).toBe("waiting_for_input");
      expect(state.waitingNodeId).toBe("sop-1");
      expect(state.waitingInteractionType).toBe("sop_confirmation");
      expect(state.isWaitingAiResponse).toBe(false);
      expect(state.waitingConversationConfig).toMatchObject({
        pendingConfirmations: [CARD],
        pendingChoices: [CHOICE],
      });
      expect(state.conversationMessages.map((m) => m.type)).toEqual([
        "user",
        "assistant",
      ]);
    });

    it("선택지만 있는 대기는 ai_conversation 으로 두고 선택지를 싣는다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));

      getWaitingHandler()({
        waitingNodeId: "sop-1",
        waitingNodeType: "sop_agent",
        interactionType: "ai_conversation",
        nodeOutput: {
          conversationConfig: { messages: [], pendingChoices: [CHOICE] },
        },
      });

      const state = useExecutionStore.getState();
      expect(state.waitingInteractionType).toBe("ai_conversation");
      expect(state.waitingConversationConfig).toMatchObject({
        pendingChoices: [CHOICE],
      });
    });

    it("확인 카드 대기 중 execution.resumed 를 받으면 대화 대기를 푼다", () => {
      useExecutionStore.getState().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      getWaitingHandler()({
        waitingNodeId: "sop-1",
        waitingNodeType: "sop_agent",
        interactionType: "sop_confirmation",
        nodeOutput: { conversationConfig: { pendingConfirmations: [CARD] } },
      });

      getHandler("execution.resumed")({ executionId: "exec-1" });

      const state = useExecutionStore.getState();
      expect(state.status).toBe("running");
      expect(state.waitingNodeId).toBeNull();
      expect(state.waitingInteractionType).toBeNull();
      expect(state.waitingConversationConfig).toBeNull();
    });
  });
});

// CLE-NODE-SOP-OUTPUT 「절차 추적 탭」 「데이터」 — WS 로 받은 SOP 추적 묶음을 탭 store 에 덧붙이고,
// 스냅샷(구독 · 재구독)마다 놓친 이벤트를 다시 읽도록 보충 차수를 올린다.
describe("useExecutionEvents — execution.sop_trace", () => {
  const SESSION = "11111111-1111-4111-8111-111111111111";

  function sopPayload(executionId: string, ids: number[]) {
    return {
      executionId,
      nodeId: "sop-1",
      nodeExecutionId: "22222222-2222-4222-8222-222222222222",
      sessionId: SESSION,
      events: ids.map((id) => ({
        id,
        type: "turn_start",
        turnIndex: 1,
        caseId: null,
        bookId: "book-1",
        bookVersion: 3,
        at: "2026-12-11T00:00:00.000Z",
        data: { input: { kind: "message", text: `m${id}` } },
      })),
      timestamp: "2026-12-11T00:00:00.000Z",
    };
  }

  beforeEach(() => {
    vi.resetAllMocks();
    useSopTraceStore.getState().reset();
    mockClient.waitForConnect.mockResolvedValue(undefined);
    mockClient.isConnected.mockReturnValue(true);
    tokenState.access = "test-token";
    tokenState.refresh = () => Promise.resolve(null);
  });

  it("binds the execution.sop_trace handler", () => {
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
    expect(getHandler("execution.sop_trace")).toBeDefined();
  });

  it("appends events to the trace store and drops duplicate ids", () => {
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
    const handler = getHandler("execution.sop_trace");

    handler(sopPayload("exec-1", [1, 2]));
    handler(sopPayload("exec-1", [2, 3]));

    const events = useSopTraceStore.getState().eventsByExecution["exec-1"];
    expect(events.map((e) => e.id)).toEqual([1, 2, 3]);
    expect(events[0]).toMatchObject({
      executionId: "exec-1",
      sessionId: SESSION,
      nodeId: "sop-1",
    });
  });

  it("ignores batches for another execution", () => {
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
    getHandler("execution.sop_trace")(sopPayload("exec-2", [1]));
    expect(useSopTraceStore.getState().eventsByExecution).toEqual({});
  });

  it("requests a resync with the last received id on every snapshot", () => {
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
    getHandler("execution.sop_trace")(sopPayload("exec-1", [4, 7]));

    emitSnapshot(createMockExecution({ id: "exec-1" }));

    expect(useSopTraceStore.getState().resyncByExecution["exec-1"]).toEqual({
      seq: 1,
      afterId: 7,
    });
  });

  // 화면의 대기는 주로 이 이벤트가 만든다. 뒤따르는 스냅샷은 저장 출력(`output.result.turnCount`)으로
  // 같은 대기인지 가르므로 두 경로가 읽는 값이 맞아야 한다(CLE-EXEC-HYDRATION 「같은 노드의 다음 입력 대기」).
  describe("waiting_for_input 이 만든 대기 뒤에 온 스냅샷", () => {
    const NODE_ID = "sop-node";
    const ROW_ID = "0b8f5b1e-6c1e-4d8a-9a3f-2f4f6f0a1c11";
    const STARTED_AT = "2026-04-01T00:00:00Z";
    const card = (actionId: string) => ({
      caseId: "case-1",
      actionId,
      version: 1,
      values: [],
    });
    const state = () => useExecutionStore.getState();
    const config = () =>
      state().waitingConversationConfig as Record<string, unknown>;

    function snapshotOf(turnCount: number, actionId: string) {
      return createMockExecution({
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: ROW_ID,
            executionId: "exec-1",
            nodeId: NODE_ID,
            nodeType: "sop_agent",
            status: "waiting_for_input",
            startedAt: STARTED_AT,
            outputData: {
              config: {},
              output: { result: { messages: [], turnCount } },
              status: "waiting_for_input",
              meta: { interactionType: "sop_confirmation" },
              conversationConfig: {
                pendingConfirmations: [card(actionId)],
              },
            },
          },
        ],
      }) as unknown as Parameters<typeof applyExecutionSnapshot>[0];
    }

    it.each([
      ["nodeExecutionId 가 있는", { nodeExecutionId: ROW_ID, startedAt: STARTED_AT }],
      ["nodeExecutionId 가 없는", {}],
    ])(
      "%s 페이로드: 같은 턴의 스냅샷은 카드를 그대로 두고 다음 턴의 스냅샷은 새 카드를 띄운다",
      (_label, ids) => {
        state().startExecution("exec-1");
        renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
        act(() => {
          getHandler("execution.waiting_for_input")({
            executionId: "exec-1",
            waitingNodeId: NODE_ID,
            waitingNodeType: "sop_agent",
            interactionType: "sop_confirmation",
            ...ids,
            nodeOutput: {
              conversationConfig: {
                messages: [],
                turnCount: 1,
                pendingConfirmations: [card("act-1")],
              },
            },
          });
        });
        const promptRender = state().promptRender;
        const configBefore = config();
        expect(configBefore.pendingConfirmations).toEqual([card("act-1")]);

        act(() => applyExecutionSnapshot(snapshotOf(1, "act-1")));

        expect(state().promptRender).toBe(promptRender);
        expect(config()).toBe(configBefore);

        act(() => applyExecutionSnapshot(snapshotOf(2, "act-2")));

        expect(config().pendingConfirmations).toEqual([card("act-2")]);
        expect(state().promptRender.epoch).toBeGreaterThan(promptRender.epoch);
      },
    );
  });

  // CLE-T-RSXC52 — 소켓이 끊긴 사이 끝난 턴은 재연결 스냅샷의 저장된 대화에서 붙인다
  // (CLE-EXEC-HYDRATION 「저장된 대화의 새 턴」).
  describe("소켓이 끊긴 사이 끝난 턴", () => {
    const NODE_ID = "ai-node";
    const ROW_ID = "0b8f5b1e-6c1e-4d8a-9a3f-2f4f6f0a1c11";
    const STARTED_AT = "2026-04-01T00:00:00Z";
    const FORM = { title: "연락처", fields: [] };
    const state = () => useExecutionStore.getState();
    const texts = () =>
      state().conversationMessages.map((m) => `${m.type}:${m.content}`);
    const formCalls = () =>
      state()
        .conversationMessages.flatMap((m) => m.presentations ?? [])
        .map((p) => p.toolCallId);
    const messagesOf = (turns: number) =>
      Array.from({ length: turns }, (_, i) => [
        { role: "user", content: `질문 ${i + 1}` },
        { role: "assistant", content: `답 ${i + 1}` },
      ]).flat();

    /** 라이브 대기 이벤트. 스레드에는 앞 폼 노드의 제출 항목이 하나 더 있다. */
    function liveWait(turnCount: number, withThread = true) {
      getHandler("execution.waiting_for_input")({
        executionId: "exec-1",
        waitingNodeId: NODE_ID,
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeExecutionId: ROW_ID,
        startedAt: STARTED_AT,
        nodeOutput: {
          conversationConfig: { messages: messagesOf(turnCount), turnCount },
        },
        ...(withThread
          ? {
              conversationThread: {
                nextSeq: turnCount * 2 + 1,
                turns: [
                  {
                    seq: 0,
                    nodeId: "form-1",
                    nodeLabel: "접수",
                    nodeType: "form",
                    source: "presentation_user",
                    text: "이름: 홍길동",
                  },
                  ...messagesOf(turnCount).map((m, i) => ({
                    seq: i + 1,
                    nodeId: NODE_ID,
                    nodeLabel: "Agent",
                    nodeType: "ai_agent",
                    source: m.role === "user" ? "ai_user" : "ai_assistant",
                    text: m.content,
                  })),
                ],
              },
            }
          : {}),
      });
    }

    function snapshotOf(turnCount: number, formCallId?: string) {
      return createMockExecution({
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: ROW_ID,
            executionId: "exec-1",
            nodeId: NODE_ID,
            nodeType: "ai_agent",
            status: "waiting_for_input",
            startedAt: STARTED_AT,
            outputData: {
              config: {},
              output: {
                result: {
                  messages: messagesOf(turnCount),
                  turnCount,
                  ...(formCallId
                    ? {
                        presentations: [
                          { type: "form", toolCallId: formCallId, payload: FORM },
                        ],
                      }
                    : {}),
                },
                ...(formCallId
                  ? {
                      interaction: {
                        type: "ai_form_render",
                        data: { toolCallId: formCallId, formConfig: FORM },
                      },
                    }
                  : {}),
              },
              status: "waiting_for_input",
              meta: { interactionType: "ai_conversation" },
            },
          },
        ],
      });
    }

    function sendQuestion2() {
      state().addConversationMessage({
        type: "user",
        content: "질문 2",
        turnIndex: 2,
        timestamp: "2026-04-01T00:00:05Z",
        optimisticPending: true,
      });
      state().setWaitingAiResponse(true);
    }

    beforeEach(() => {
      state().reset();
      state().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
    });

    it.each([
      ["대화 스레드가 있는", true],
      ["대화 스레드가 없는", false],
    ])("%s 대기 이벤트 뒤의 스냅샷은 놓친 턴만 붙인다", (_label, withThread) => {
      act(() => liveWait(1, withThread));
      const shown = texts();
      act(sendQuestion2);

      act(() => emitSnapshot(snapshotOf(2)));

      expect(texts()).toEqual([...shown, "user:질문 2", "assistant:답 2"]);
      expect(state().isWaitingAiResponse).toBe(false);
      expect(state().conversationMessages.some((m) => m.optimisticPending)).toBe(
        false,
      );
    });

    it("놓친 턴이 render_form 폼을 띄웠으면 폼도 대화에 붙인다", () => {
      act(() => liveWait(1));
      act(sendQuestion2);

      act(() => emitSnapshot(snapshotOf(2, "call_2")));

      expect(state().waitingInteractionType).toBe("ai_form_render");
      expect(formCalls()).toEqual(["call_2"]);
    });

    it("ai_message 만 받고 대기 이벤트를 놓쳤으면 글은 두고 폼만 붙인다", () => {
      act(() => liveWait(1));
      act(() =>
        getHandler("execution.ai_message")({
          executionId: "exec-1",
          nodeId: NODE_ID,
          nodeExecutionId: ROW_ID,
          message: "답 2",
          messages: messagesOf(2),
          turnCount: 2,
        }),
      );
      const shown = texts();
      expect(formCalls()).toEqual([]);

      act(() => emitSnapshot(snapshotOf(2, "call_2")));
      expect(texts()).toEqual(shown);
      expect(formCalls()).toEqual(["call_2"]);

      act(() => emitSnapshot(snapshotOf(3)));
      expect(texts()).toEqual([...shown, "user:질문 3", "assistant:답 3"]);
    });

    // 다른 노드의 대화는 `ai_message` 가 적은 행의 시작 시각보다 늦게 시작했을 때만 붙인다.
    it("ai_message 만 받고 소켓이 끊긴 사이 다음 AI 노드가 시작했으면 그 대화도 붙인다", () => {
      act(() =>
        getHandler("execution.node.started")({
          executionId: "exec-1",
          nodeId: NODE_ID,
          nodeExecutionId: ROW_ID,
          nodeType: "ai_agent",
          nodeLabel: "Agent",
          startedAt: STARTED_AT,
        }),
      );
      act(() =>
        getHandler("execution.ai_message")({
          executionId: "exec-1",
          nodeId: NODE_ID,
          nodeExecutionId: ROW_ID,
          message: "답 1",
          messages: messagesOf(1),
          turnCount: 1,
        }),
      );
      expect(state().conversationCoverage).toMatchObject({
        nodeExecutionId: ROW_ID,
        startedAt: STARTED_AT,
      });

      const next = snapshotOf(1);
      const [row] = next.nodeExecutions as Array<Record<string, unknown>>;
      act(() =>
        emitSnapshot({
          ...next,
          nodeExecutions: [
            {
              ...row,
              id: "0b8f5b1e-6c1e-4d8a-9a3f-2f4f6f0a1c12",
              nodeId: "ai-node-2",
              startedAt: "2026-04-01T00:01:00Z",
            },
          ],
        }),
      );

      expect(texts()).toEqual([
        "user:질문 1",
        "assistant:답 1",
        "user:질문 1",
        "assistant:답 1",
      ]);
    });

    // 압축 뒤의 목록은 옛 저장본과 앞부분이 달라서 글만 견주면 옛 턴을 새 턴으로 잘못 붙인다.
    it("ai_message 로 받은 턴보다 앞선 턴의 늦은 스냅샷은 붙이지 않는다", () => {
      act(() => liveWait(2));
      act(() =>
        getHandler("execution.ai_message")({
          executionId: "exec-1",
          nodeId: NODE_ID,
          nodeExecutionId: ROW_ID,
          message: "답 3",
          messages: messagesOf(3).slice(2),
          turnCount: 3,
        }),
      );
      const before = state().conversationMessages;

      act(() => emitSnapshot(snapshotOf(2)));

      expect(state().conversationMessages).toBe(before);
    });

    it("이미 라이브로 받은 턴의 스냅샷은 대화를 바꾸지 않는다", () => {
      act(() => liveWait(2));
      const before = state().conversationMessages;

      act(() => emitSnapshot(snapshotOf(2)));
      act(() => emitSnapshot(snapshotOf(1)));

      expect(state().conversationMessages).toBe(before);
    });

    it("스냅샷으로 붙인 뒤 다음 라이브 대기 이벤트가 오면 그 스레드로 맞춘다", () => {
      act(() => liveWait(1));
      act(() => emitSnapshot(snapshotOf(2)));

      act(() => liveWait(3));

      expect(texts().slice(-6)).toEqual([
        "user:질문 1",
        "assistant:답 1",
        "user:질문 2",
        "assistant:답 2",
        "user:질문 3",
        "assistant:답 3",
      ]);
      expect(state().conversationMessages).toHaveLength(7);
    });
  });

  // 앞 노드가 범위 밖 메시지를 넘기면 다음 SOP 노드는 입력 대기 없이 첫 턴을 돈다(CLE-NODE-SOP-CARRY 「첫 턴」).
  // 이벤트의 순서와 payload 는 `sop-agent-handover.e2e-spec.ts` 와 `sop-agent.handler.ts` 의 턴 에러 출력을 따랐다.
  describe("앞 노드가 넘긴 메시지로 시작한 첫 턴", () => {
    const FIRST = "sop-first";
    const SECOND = "sop-second";
    const FIRST_ROW = "0b8f5b1e-6c1e-4d8a-9a3f-2f4f6f0a1c21";
    const SECOND_ROW = "0b8f5b1e-6c1e-4d8a-9a3f-2f4f6f0a1c22";
    const SENT = "돈을 돌려받고 싶어요";
    const CARRIED = `신발을 샀어요\n${SENT}`;
    const TURN1 = [
      { role: "user", content: "신발을 샀어요" },
      { role: "assistant", content: "무엇을 도와드릴까요?" },
    ];
    const state = () => useExecutionStore.getState();
    const texts = () =>
      state().conversationMessages.map((m) => `${m.type}:${m.content}`);
    const fire = (event: string, payload: Record<string, unknown>) =>
      act(() => getHandler(event)({ executionId: "exec-1", ...payload }));
    const second = {
      nodeId: SECOND,
      nodeExecutionId: SECOND_ROW,
      nodeType: "sop_agent",
      nodeLabel: "환불",
      startedAt: "2026-04-01T00:01:00Z",
    };
    /** `runnerTurnError` · `llmTurnError` 가 남기는 error 포트 출력 */
    const turnError = (messages?: { role: string; content: string }[]) => ({
      config: { maxTurns: 20 },
      output: {
        error: {
          code: "SOP_TURN_FAILED",
          message: "절차를 진행하지 못했습니다",
          details: { retryable: false },
        },
        result: { turnCount: messages ? 1 : 0, ...(messages ? { messages } : {}) },
      },
      status: "ended",
      port: "error",
    });
    const errorLine = "system_error:절차를 진행하지 못했습니다";

    /** 앞 노드가 기다리는 화면에서 고객이 메시지를 보내고, 앞 노드가 끝나 다음 노드가 시작한 데까지 */
    function handOver(): void {
      fire("execution.waiting_for_input", {
        waitingNodeId: FIRST,
        waitingNodeType: "sop_agent",
        interactionType: "ai_conversation",
        nodeExecutionId: FIRST_ROW,
        startedAt: "2026-04-01T00:00:00Z",
        nodeOutput: { conversationConfig: { messages: TURN1, turnCount: 1 } },
      });
      fire("execution.user_message", {
        nodeId: FIRST,
        nodeExecutionId: FIRST_ROW,
        message: SENT,
        receivedAt: "2026-04-01T00:00:50Z",
      });
      fire("execution.node.completed", {
        nodeId: FIRST,
        nodeExecutionId: FIRST_ROW,
        nodeType: "sop_agent",
        output: {
          config: {},
          output: {
            result: {
              messages: [...TURN1, { role: "user", content: SENT }],
              endReason: "out_of_scope",
            },
          },
          status: "ended",
          port: "out_of_scope",
        },
      });
      fire("execution.resumed", { status: "running" });
      fire("execution.node.started", second);
      expect(state().selectedResultNodeId).toBe(FIRST_ROW);
    }
    const aiMessage = () =>
      fire("execution.ai_message", {
        ...second,
        message: "환불을 도와드릴게요",
        messages: [
          { role: "user", content: CARRIED },
          { role: "assistant", content: "환불을 도와드릴게요" },
        ],
        turnCount: 1,
      });

    beforeEach(() => {
      state().reset();
      state().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      handOver();
    });

    // error 포트에 다음 노드가 이어져 있으면 `node.completed` 로 온다.
    it.each([
      ["execution.node.failed"],
      ["execution.node.completed"],
    ])("안내 없이 끝난 에러는 앞 노드의 대화가 아니라 그 노드의 대화에 붙인다(%s)", (event) => {
      fire(event, {
        ...second,
        error: "절차를 진행하지 못했습니다",
        output: turnError([{ role: "user", content: CARRIED }]),
      });

      expect(texts()).toEqual([`user:${CARRIED}`, errorLine]);
      expect(state().conversationCoverage?.nodeExecutionId).toBe(SECOND_ROW);
      expect(state().selectedResultNodeId).toBe(SECOND_ROW);
      // 앞 노드의 대화는 그 노드의 결과에 남아 있어 행을 고르면 다시 보인다.
      expect(
        state().nodeResults.find((r) => r.nodeId === FIRST)?.outputData,
      ).toMatchObject({
        output: {
          result: { messages: [...TURN1, { role: "user", content: SENT }] },
        },
      });
    });

    // 대화 스레드에는 여러 노드의 메시지가 섞여 있어 대기의 행이 그 대화의 행이라고 할 수 없다. 그래서 바꾸지 않고 붙인다.
    it("앞 노드의 대기가 대화 스레드만 실었으면 보이던 대화를 두고 에러를 그 뒤에 붙인다", () => {
      state().reset();
      state().startExecution("exec-1");
      fire("execution.waiting_for_input", {
        waitingNodeId: FIRST,
        waitingNodeType: "sop_agent",
        interactionType: "ai_conversation",
        nodeExecutionId: FIRST_ROW,
        startedAt: "2026-04-01T00:00:00Z",
        nodeOutput: { conversationConfig: { turnCount: 0 } },
        conversationThread: {
          turns: [{ seq: 0, source: "ai_user", nodeId: FIRST, text: SENT }],
          nextSeq: 1,
        },
      });
      expect(state().conversationCoverage?.nodeExecutionId).toBeUndefined();
      expect(state().conversationWait?.nodeExecutionId).toBe(FIRST_ROW);

      fire("execution.node.started", second);
      fire("execution.node.failed", {
        ...second,
        error: "절차를 진행하지 못했습니다",
        output: turnError([{ role: "user", content: CARRIED }]),
      });
      expect(texts()).toEqual([`user:${SENT}`, errorLine]);
    });

    // 에러로 대화를 바꾼 뒤에 오는 스냅샷은 그때 적어 둔 반영 위치(`conversationCoverage`)부터 이어 붙인다.
    describe("에러로 대화를 바꾼 뒤의 스냅샷", () => {
      const RETRY_ROW = "0b8f5b1e-6c1e-4d8a-9a3f-2f4f6f0a1c23";
      const carried = { role: "user", content: CARRIED };
      const row = (id: string, overrides: Record<string, unknown>) => ({
        id,
        executionId: "exec-1",
        nodeId: SECOND,
        node: { type: "sop_agent", label: "환불" },
        startedAt: second.startedAt,
        ...overrides,
      });
      /** 첫 턴을 돌리는 중(`resumed`)이거나 끝내고 기다리는 저장 출력 */
      const turnOutput = (status: string, messages: unknown[]) => ({
        config: {},
        output: { result: { messages, turnCount: 1 } },
        meta: { interactionType: "ai_conversation" },
        status,
      });
      const snapshot = (rows: ReturnType<typeof row>[]) =>
        act(() =>
          emitSnapshot(
            createMockExecution({
              nodeExecutions: rows,
            }) as Parameters<typeof emitSnapshot>[0],
          ),
        );

      /** 앞 노드의 대화가 떠 있는 화면에서 첫 턴이 실패해 이 노드의 대화로 바뀐다. */
      const failFirstTurn = (messages: Parameters<typeof turnError>[0]) =>
        fire("execution.node.failed", {
          ...second,
          error: "절차를 진행하지 못했습니다",
          output: turnError(messages),
        });

      it("실패하기 전의 응답이 늦게 와도 고객 메시지를 되풀이하지 않는다", () => {
        failFirstTurn([carried]);
        expect(texts()).toEqual([`user:${CARRIED}`, errorLine]);
        snapshot([
          row(SECOND_ROW, {
            status: "running",
            outputData: turnOutput("resumed", [carried]),
          }),
        ]);
        expect(texts()).toEqual([`user:${CARRIED}`, errorLine]);
      });

      it("재시도한 행의 응답은 새 메시지만 붙인다", () => {
        failFirstTurn([carried]);
        snapshot([
          row(SECOND_ROW, {
            status: "failed",
            outputData: turnError([carried]),
          }),
          row(RETRY_ROW, {
            status: "waiting_for_input",
            startedAt: "2026-04-01T00:02:00Z",
            outputData: turnOutput("waiting_for_input", [
              carried,
              { role: "assistant", content: "환불을 도와드릴게요" },
            ]),
          }),
        ]);
        expect(texts()).toEqual([
          `user:${CARRIED}`,
          errorLine,
          "assistant:환불을 도와드릴게요",
        ]);
      });

      it("도구를 쓴 뒤 실패했고 재시도한 행이 도구를 다시 불렀으면 그 호출부터 붙인다", () => {
        const useTool = (id: string) => [
          {
            role: "assistant",
            content: "",
            toolCalls: [{ id, name: "order_lookup", arguments: "{}" }],
          },
          { role: "tool", toolCallId: id, content: "{}" },
        ];
        // 첫 호출은 성공하고 도구 결과를 받은 뒤의 호출이 실패했다.
        failFirstTurn([carried, ...useTool("call-1")]);
        const before = state().conversationMessages.length;

        snapshot([
          row(SECOND_ROW, {
            status: "failed",
            outputData: turnError([carried, ...useTool("call-1")]),
          }),
          row(RETRY_ROW, {
            status: "waiting_for_input",
            startedAt: "2026-04-01T00:02:00Z",
            outputData: turnOutput("waiting_for_input", [
              carried,
              ...useTool("call-2"),
              { role: "assistant", content: "환불을 도와드릴게요" },
            ]),
          }),
        ]);

        const added = state().conversationMessages.slice(before);
        expect(added.map((item) => item.type)).toEqual([
          "assistant",
          "tool",
          "assistant",
        ]);
        expect(added[1].toolCallId).toBe("call-2");
        expect(added[2].content).toBe("환불을 도와드릴게요");
      });
    });

    it("대화를 시작하기 전에 끝난 에러는 앞 노드의 대화에 붙이지 않는다", () => {
      const before = texts();
      fire("execution.node.failed", {
        ...second,
        error: "절차를 진행하지 못했습니다",
        output: turnError(),
      });

      expect(texts()).toEqual(before);
      expect(
        state().nodeResults.find((r) => r.nodeId === SECOND)?.status,
      ).toBe("failed");
    });

    it("안내를 보낸 뒤 끝난 에러는 그 안내 뒤에 한 번 붙인다", () => {
      aiMessage();
      fire("execution.node.failed", {
        ...second,
        error: "절차를 진행하지 못했습니다",
        output: turnError([
          { role: "user", content: CARRIED },
          { role: "assistant", content: "환불을 도와드릴게요" },
        ]),
      });

      expect(texts()).toEqual([
        `user:${CARRIED}`,
        "assistant:환불을 도와드릴게요",
        errorLine,
      ]);
    });

    it("입력 대기 없이 끝난 첫 턴의 노드를 고른다", () => {
      aiMessage();
      expect(state().selectedResultNodeId).toBe(SECOND_ROW);

      fire("execution.node.completed", {
        ...second,
        output: { config: {}, output: { result: {} }, status: "ended", port: "completed" },
      });
      fire("execution.completed", {});
      expect(state().selectedResultNodeId).toBe(SECOND_ROW);
    });

    it("같은 노드의 다음 응답은 사용자가 고른 노드를 바꾸지 않는다", () => {
      aiMessage();
      act(() => state().selectResultNode(FIRST_ROW));
      aiMessage();
      expect(state().selectedResultNodeId).toBe(FIRST_ROW);
    });

    // 메시지를 싣지 않고 대화 스레드만 실은 대기는 `conversationCoverage` 에 행 ID 를 남기지 않는다.
    it("대화 스레드만 실은 대기 뒤 같은 행의 응답도 사용자가 고른 노드를 바꾸지 않는다", () => {
      state().reset();
      state().startExecution("exec-1");
      fire("execution.node.started", second);
      fire("execution.waiting_for_input", {
        waitingNodeId: SECOND,
        waitingNodeType: "sop_agent",
        interactionType: "ai_conversation",
        nodeExecutionId: SECOND_ROW,
        startedAt: second.startedAt,
        nodeOutput: { conversationConfig: { turnCount: 0 } },
        conversationThread: {
          turns: [{ seq: 0, source: "ai_user", nodeId: SECOND, text: SENT }],
          nextSeq: 1,
        },
      });
      expect(state().conversationCoverage?.nodeExecutionId).toBeUndefined();
      expect(state().conversationWait?.nodeExecutionId).toBe(SECOND_ROW);

      act(() => state().selectResultNode(FIRST_ROW));
      aiMessage();
      expect(state().selectedResultNodeId).toBe(FIRST_ROW);
    });

    it("실패로 끝난 다른 노드의 대화에는 다음 노드의 에러를 붙이지 않는다", () => {
      aiMessage();
      fire("execution.node.failed", {
        ...second,
        error: "절차를 진행하지 못했습니다",
        output: turnError([{ role: "user", content: CARRIED }]),
      });
      const third = {
        ...second,
        nodeId: "sop-third",
        nodeExecutionId: "0b8f5b1e-6c1e-4d8a-9a3f-2f4f6f0a1c24",
        startedAt: "2026-04-01T00:03:00Z",
      };
      fire("execution.node.started", third);
      fire("execution.node.failed", {
        ...third,
        error: "절차를 진행하지 못했습니다",
        output: turnError([{ role: "user", content: "다른 문의" }]),
      });

      expect(texts()).toEqual(["user:다른 문의", errorLine]);
    });

    it("반복 안에서 같은 노드의 새 행이 실패하면 앞 행의 대화에 붙이지 않는다", () => {
      const again = { ...second, nodeId: FIRST };
      fire("execution.node.started", again);
      fire("execution.node.failed", {
        ...again,
        error: "절차를 진행하지 못했습니다",
        output: turnError([{ role: "user", content: CARRIED }]),
      });

      expect(texts()).toEqual([`user:${CARRIED}`, errorLine]);
    });

    it("마지막 턴 재시도의 새 행이 실패하면 보이던 대화 뒤에 붙인다", () => {
      aiMessage();
      const failed = {
        error: "절차를 진행하지 못했습니다",
        output: turnError([
          { role: "user", content: CARRIED },
          { role: "assistant", content: "환불을 도와드릴게요" },
        ]),
      };
      fire("execution.node.failed", { ...second, ...failed });
      const shown = texts();
      const retried = {
        ...second,
        nodeExecutionId: "0b8f5b1e-6c1e-4d8a-9a3f-2f4f6f0a1c23",
        startedAt: "2026-04-01T00:02:00Z",
      };
      fire("execution.node.started", retried);
      fire("execution.node.failed", { ...retried, ...failed });

      expect(texts()).toEqual([...shown, errorLine]);
    });
  });

  // 멀티턴 AI 에이전트는 조건 포트로 나가는 턴에도 응답을 남긴다. 글이 비어도 남긴다(CLE-NODE-SOP-CARRY 「앞 노드가 넘긴
  // 메시지만 이어받는다」). 그 응답은 고객 메시지에 답한 것이 아니다. 이어받는 노드는 SOP 에이전트이거나 멀티턴 AI
  // 에이전트다(CLE-NODE-AGENT-CARRY).
  describe.each([
    ["SOP", "sop_agent"],
    ["AI 에이전트", "ai_agent"],
  ])("AI 에이전트가 응답을 남기고 끝난 뒤 시작한 %s 노드", (_name, nextType) => {
    const AGENT = "ai-agent";
    const NEXT = "next-agent";
    const AGENT_ROW = "0b8f5b1e-6c1e-4d8a-9a3f-2f4f6f0a1c31";
    const NEXT_ROW = "0b8f5b1e-6c1e-4d8a-9a3f-2f4f6f0a1c32";
    const SENT = "환불해 주세요";
    const user = { role: "user", content: SENT };
    const state = () => useExecutionStore.getState();
    const texts = () =>
      state().conversationMessages.map((m) => `${m.type}:${m.content}`);
    const fire = (event: string, payload: Record<string, unknown>) =>
      act(() => getHandler(event)({ executionId: "exec-1", ...payload }));
    const agentOutput = (endReason: string, reply: string) => ({
      config: { mode: "multi_turn" },
      output: {
        result: {
          response: reply,
          messages: [user, { role: "assistant", content: reply }],
          turnCount: 1,
          endReason,
        },
      },
      meta: { interactionType: "ai_conversation" },
      port: endReason,
      status: "ended",
    });

    /** AI 에이전트가 고객 메시지를 받아 응답을 남기고 끝난 데까지의 이벤트 */
    function agentEnds(endReason: string, reply: string): void {
      fire("execution.waiting_for_input", {
        waitingNodeId: AGENT,
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeExecutionId: AGENT_ROW,
        startedAt: "2026-04-01T00:00:00Z",
        nodeOutput: { conversationConfig: { messages: [], turnCount: 0 } },
      });
      fire("execution.user_message", {
        nodeId: AGENT,
        nodeExecutionId: AGENT_ROW,
        message: SENT,
        receivedAt: "2026-04-01T00:00:50Z",
      });
      fire("execution.node.completed", {
        nodeId: AGENT,
        nodeExecutionId: AGENT_ROW,
        nodeType: "ai_agent",
        output: agentOutput(endReason, reply),
      });
      fire("execution.ai_message", {
        nodeId: AGENT,
        nodeExecutionId: AGENT_ROW,
        message: reply,
        messages: [user, { role: "assistant", content: reply }],
        turnCount: 1,
      });
      fire("execution.resumed", { status: "running" });
      expect(texts()).toEqual([`user:${SENT}`, `assistant:${reply}`]);
    }

    /** 이어받은 노드가 첫 턴을 돌리는 중이거나 끝낸 응답 */
    const snapshot = (
      endReason: string,
      reply: string,
      next: { status: "resumed" | "waiting_for_input"; messages: unknown[] },
    ) =>
      act(() =>
        emitSnapshot(
          createMockExecution({
            nodeExecutions: [
              {
                id: AGENT_ROW,
                executionId: "exec-1",
                nodeId: AGENT,
                node: { type: "ai_agent", label: "상담" },
                status: "completed",
                startedAt: "2026-04-01T00:00:00Z",
                outputData: agentOutput(endReason, reply),
              },
              {
                id: NEXT_ROW,
                executionId: "exec-1",
                nodeId: NEXT,
                node: { type: nextType, label: "환불" },
                status:
                  next.status === "resumed" ? "running" : "waiting_for_input",
                startedAt: "2026-04-01T00:01:00Z",
                outputData: {
                  config: {},
                  output: { result: { messages: next.messages, turnCount: 1 } },
                  meta: { interactionType: "ai_conversation" },
                  status: next.status,
                },
              },
            ],
          }) as Parameters<typeof emitSnapshot>[0],
        ),
      );

    beforeEach(() => {
      state().reset();
      state().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
    });

    it.each([
      ["글을 낸", "담당 부서로 연결할게요"],
      ["빈 글을 남긴", ""],
    ])("조건 포트로 나가며 %s 응답이 있어도 넘긴 고객 메시지를 되풀이하지 않는다", (_label, reply) => {
      agentEnds("condition", reply);

      snapshot("condition", reply, { status: "resumed", messages: [user] });
      expect(texts()).toEqual([`user:${SENT}`, `assistant:${reply}`]);

      snapshot("condition", reply, {
        status: "waiting_for_input",
        messages: [user, { role: "assistant", content: "주문 번호를 알려 주세요" }],
      });
      expect(texts()).toEqual([
        `user:${SENT}`,
        `assistant:${reply}`,
        "assistant:주문 번호를 알려 주세요",
      ]);
    });

    // AI 에이전트는 대화 맥락으로 주입한 앞 대화도 메시지 목록에 남긴다.
    it("주입한 앞 대화가 목록 앞에 있어도 넘긴 고객 메시지를 되풀이하지 않는다", () => {
      const reply = "담당 부서로 연결할게요";
      agentEnds("condition", reply);

      snapshot("condition", reply, {
        status: "waiting_for_input",
        messages: [
          { role: "assistant", content: reply, source: "injected" },
          user,
          { role: "assistant", content: "주문 번호를 알려 주세요" },
        ],
      });
      expect(texts()).toEqual([
        `user:${SENT}`,
        `assistant:${reply}`,
        "assistant:주문 번호를 알려 주세요",
      ]);
    });

    it.each(["max_turns", "user_ended"])(
      "다른 까닭으로 끝났으면(%s) 같은 글은 고객이 다시 보낸 것으로 보고 붙인다",
      (endReason) => {
        const reply = "무엇을 도와드릴까요?";
        agentEnds(endReason, reply);

        snapshot(endReason, reply, { status: "resumed", messages: [user] });
        expect(texts()).toEqual([
          `user:${SENT}`,
          `assistant:${reply}`,
          `user:${SENT}`,
        ]);
      },
    );
  });

  // 스레드는 실행 전체의 대화이고 턴 번호도 실행 전체에서 센다. 검색 기록은 대기하는 행의 답에만 붙으므로 다른 행의
  // 항목을 표시해 둔다(CLE-EXEC-PREVIEW-STORE 「다른 노드 실행의 항목」).
  describe("앞 노드 실행의 대화가 섞인 스레드", () => {
    const AGENT = "agent-a";
    const NEXT = "agent-b";
    const ROW = (n: number) => `0b8f5b1e-6c1e-4d8a-9a3f-2f4f6f0a1c4${n}`;
    const at = (minute: number) =>
      `2026-04-01T00:${String(minute).padStart(2, "0")}:00.000Z`;
    const state = () => useExecutionStore.getState();
    const fire = (event: string, payload: Record<string, unknown>) =>
      act(() => getHandler(event)({ executionId: "exec-1", ...payload }));
    /** 화면의 항목을 `앞|내:턴 번호:종류:글` 로 적는다 */
    const shown = () =>
      state().conversationMessages.map(
        (m) =>
          `${m.isFromOtherRow ? "앞" : "내"}:${m.turnIndex}:${m.type}:${m.content}`,
      );

    beforeEach(() => {
      state().reset();
      state().startExecution("exec-1");
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
    });

    /** 노드가 `minute` 분에 받은 질문과 30초 뒤에 낸 답 */
    const exchange = (nodeId: string, minute: number, name: string) => [
      {
        source: "ai_user",
        nodeId,
        text: `질문 ${name}`,
        timestamp: at(minute),
      },
      {
        source: "ai_assistant",
        nodeId,
        text: `답 ${name}`,
        timestamp: at(minute).replace(":00.000Z", ":30.000Z"),
      },
    ];
    const messagesOf = (...names: string[]) =>
      names.flatMap((name) => [
        { role: "user", content: `질문 ${name}` },
        { role: "assistant", content: `답 ${name}` },
      ]);
    const start = (nodeId: string, row: number, minute: number) =>
      fire("execution.node.started", {
        nodeId,
        nodeExecutionId: ROW(row),
        nodeType: "ai_agent",
        nodeLabel: nodeId,
        startedAt: at(minute),
      });
    const fail = (nodeId: string, row: number) =>
      fire("execution.node.failed", {
        nodeId,
        nodeExecutionId: ROW(row),
        nodeType: "ai_agent",
        error: "LLM 호출 실패",
      });
    const wait = (
      nodeId: string,
      row: number,
      minute: number,
      turns: ReturnType<typeof exchange>,
      messages: unknown[],
    ) =>
      fire("execution.waiting_for_input", {
        waitingNodeId: nodeId,
        waitingNodeType: "ai_agent",
        interactionType: "ai_conversation",
        nodeExecutionId: ROW(row),
        startedAt: at(minute),
        nodeOutput: { conversationConfig: { messages, turnCount: 1 } },
        conversationThread: {
          turns: turns.map((turn, seq) => ({ ...turn, seq })),
          nextSeq: turns.length,
        },
      });

    const agentTurns = [
      ...exchange(AGENT, 1, "가1"),
      ...exchange(AGENT, 2, "가2"),
    ];
    const agentShown = [
      "앞:1:user:질문 가1",
      "앞:1:assistant:답 가1",
      "앞:2:user:질문 가2",
      "앞:2:assistant:답 가2",
    ];

    it("답을 받은 뒤의 대기에서 뒤 노드의 도구 행을 그 노드의 답 앞에 둔다", () => {
      start(AGENT, 1, 0);
      start(NEXT, 2, 3);
      const messages = [
        { role: "user", content: "질문 나1" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call-1", name: "lookup", arguments: "{}" }],
        },
        { role: "tool", content: "{}", toolCallId: "call-1" },
        { role: "assistant", content: "답 나1" },
      ];
      fire("execution.ai_message", {
        nodeId: NEXT,
        nodeExecutionId: ROW(2),
        message: "답 나1",
        messages,
        turnCount: 1,
      });
      wait(NEXT, 2, 3, [...agentTurns, ...exchange(NEXT, 4, "나1")], messages);

      const items = shown();
      expect(items.slice(0, 5)).toEqual([...agentShown, "내:3:user:질문 나1"]);
      expect(items.at(-1)).toBe("내:3:assistant:답 나1");
      expect(
        state().conversationMessages.slice(5, -1).map((m) => [
          m.type,
          m.turnIndex,
          m.isFromOtherRow,
        ]),
      ).toEqual([
        ["assistant", 3, undefined],
        ["tool", 3, undefined],
      ]);
    });

    it("재시도한 행이 기다리면 실패한 행에서 옮긴 도구 행도 자기 대화로 본다", () => {
      start(AGENT, 1, 0);
      start(NEXT, 2, 3);
      const messages = [
        { role: "user", content: "질문 나1" },
        {
          role: "assistant",
          content: "",
          toolCalls: [{ id: "call-1", name: "lookup", arguments: "{}" }],
        },
        { role: "tool", content: "{}", toolCallId: "call-1" },
        { role: "assistant", content: "답 나1" },
      ];
      fire("execution.ai_message", {
        nodeId: NEXT,
        nodeExecutionId: ROW(2),
        message: "답 나1",
        messages,
        turnCount: 1,
      });
      fail(NEXT, 2);
      start(NEXT, 3, 6);
      wait(
        NEXT,
        3,
        6,
        [...agentTurns, ...exchange(NEXT, 4, "나1"), ...exchange(NEXT, 7, "나2")],
        [...messages, ...messagesOf("나2")],
      );

      const items = shown();
      expect(items.slice(0, 5)).toEqual([...agentShown, "내:3:user:질문 나1"]);
      expect(items.slice(5, 7).map((line) => line.split(":")[2])).toEqual([
        "assistant",
        "tool",
      ]);
      expect(items.slice(5, 7).every((line) => line.startsWith("내:3:"))).toBe(
        true,
      );
      expect(items.slice(7)).toEqual([
        "내:3:assistant:답 나1",
        "내:4:user:질문 나2",
        "내:4:assistant:답 나2",
      ]);
    });

    it("뒤 노드가 기다리기 시작하면 앞 노드의 도구 행을 다른 노드 실행의 것으로 남긴다", () => {
      start(AGENT, 1, 0);
      fire("execution.ai_message", {
        nodeId: AGENT,
        nodeExecutionId: ROW(1),
        message: "답 가1",
        messages: [
          { role: "user", content: "질문 가1" },
          {
            role: "assistant",
            content: "",
            toolCalls: [{ id: "call-1", name: "lookup", arguments: "{}" }],
          },
          { role: "tool", content: "{}", toolCallId: "call-1" },
          { role: "assistant", content: "답 가1" },
        ],
        turnCount: 1,
      });
      start(NEXT, 2, 3);
      wait(NEXT, 2, 3, exchange(AGENT, 1, "가1"), []);

      expect(
        state().conversationMessages.map((m) => [
          m.type,
          m.turnIndex,
          m.isFromOtherRow,
        ]),
      ).toEqual([
        ["user", 1, true],
        ["assistant", 1, true],
        ["tool", 1, true],
        ["assistant", 1, true],
      ]);
    });

    it("같은 노드의 앞 회차가 남긴 대화는 다른 노드 실행의 것이다", () => {
      start(NEXT, 1, 0);
      start(NEXT, 2, 3);
      wait(
        NEXT,
        2,
        3,
        [...exchange(NEXT, 1, "1회"), ...exchange(NEXT, 4, "2회")],
        messagesOf("2회"),
      );
      expect(shown()).toEqual([
        "앞:1:user:질문 1회",
        "앞:1:assistant:답 1회",
        "내:2:user:질문 2회",
        "내:2:assistant:답 2회",
      ]);
    });

    it("앞 회차가 실패로 끝났어도 이어 간 대화가 아니면 다른 노드 실행의 것이다", () => {
      start(NEXT, 1, 0);
      fail(NEXT, 1);
      start(NEXT, 2, 3);
      wait(
        NEXT,
        2,
        3,
        [...exchange(NEXT, 1, "1회"), ...exchange(NEXT, 4, "2회")],
        messagesOf("2회"),
      );
      expect(shown().map((line) => line.slice(0, 3))).toEqual([
        "앞:1",
        "앞:1",
        "내:2",
        "내:2",
      ]);
    });

    it.each([
      ["한 번", 1],
      ["두 번", 2],
    ])(
      "마지막 턴을 %s 재시도한 행은 실패한 행의 답까지 자기 대화로 본다",
      (_name, retries) => {
        start(AGENT, 1, 0);
        start(NEXT, 2, 3);
        fail(NEXT, 2);
        if (retries === 2) {
          start(NEXT, 3, 6);
          fail(NEXT, 3);
        }
        start(NEXT, 4, 8);
        wait(
          NEXT,
          4,
          8,
          [
            ...agentTurns,
            ...exchange(NEXT, 4, "나1"),
            ...exchange(NEXT, 9, "나2"),
          ],
          messagesOf("나1", "나2"),
        );
        expect(shown()).toEqual([
          ...agentShown,
          "내:3:user:질문 나1",
          "내:3:assistant:답 나1",
          "내:4:user:질문 나2",
          "내:4:assistant:답 나2",
        ]);
      },
    );

    describe("뒤 노드의 두 번째 턴에 부른 도구", () => {
      const TOOL = { nodeId: NEXT, toolCallId: "call-1", turnIndex: 2 };
      const started = () =>
        fire("execution.tool_call_started", {
          ...TOOL,
          name: "lookup",
          arguments: "{}",
        });
      const firstTurns = [...agentTurns, ...exchange(NEXT, 4, "나1")];

      // 노드가 센 턴은 2 이고 화면의 턴은 4 다.
      beforeEach(() => {
        start(AGENT, 1, 0);
        start(NEXT, 2, 3);
        wait(NEXT, 2, 3, firstTurns, messagesOf("나1"));
        fire("execution.user_message", {
          nodeId: NEXT,
          nodeExecutionId: ROW(2),
          message: "질문 나2",
          receivedAt: at(5),
        });
      });

      it.each([
        { event: "tool_call_started", receive: started },
        {
          event: "짝 없는 tool_call_completed",
          receive: () =>
            fire("execution.tool_call_completed", {
              ...TOOL,
              content: "{}",
              status: "success",
            }),
        },
      ])(
        "앞 노드의 대화가 있으면 $event 의 도구 행에 화면의 턴 번호를 매긴다",
        ({ receive }) => {
          receive();
          expect(state().conversationMessages.at(-1)).toMatchObject({
            type: "tool",
            toolCallId: "call-1",
            turnIndex: 4,
          });
        },
      );

      it("ai_message 없이 대기가 와도 도구 행을 자기 턴의 답 앞에 둔다", () => {
        started();
        wait(
          NEXT,
          2,
          3,
          [...firstTurns, ...exchange(NEXT, 5, "나2")],
          messagesOf("나1", "나2"),
        );
        expect(shown()).toEqual([
          ...agentShown,
          "내:3:user:질문 나1",
          "내:3:assistant:답 나1",
          "내:4:user:질문 나2",
          "내:4:tool:lookup",
          "내:4:assistant:답 나2",
        ]);
      });
    });

    // `excludeFromConversationThread` 를 켠 노드의 대화는 스레드에 없다.
    it("대기하는 노드의 대화가 스레드에 없으면 자기 답도 없다", () => {
      start(AGENT, 1, 0);
      start(NEXT, 2, 3);
      wait(NEXT, 2, 3, agentTurns, messagesOf("나1"));
      expect(shown()).toEqual(agentShown);
    });
  });
});
