/**
 * 노드 에러 코드가 실시간 이벤트와 REST 스냅샷 두 경로로 store 에 같은 값으로 남는지 본다. 화면은 이 코드로
 * 한국어 문구를 고르므로(CLE-UI-I18N-BACKEND 규칙 5) 한쪽이 코드를 잃으면 같은 에러가 실행 중과 새로고침 뒤에
 * 다른 언어로 보인다.
 *
 * 이벤트와 행의 모양은 백엔드가 종결 경로마다 내는 것과 같게 적었다(CLE-API-WS-EVENTS).
 */
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { applyExecutionSnapshot } from "../apply-execution-snapshot";
import { useExecutionEvents } from "../use-execution-events";
import { useExecutionStore } from "@/lib/stores/execution-store";

const { wsClient } = vi.hoisted(() => ({
  wsClient: {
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
  },
}));
vi.mock("../ws-client", () => ({
  getWsClient: () => wsClient,
  createWsClient: () => wsClient,
}));
vi.mock("@/lib/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/client")>()),
  getAccessToken: () => "test-token",
  ensureFreshAccessToken: () => Promise.resolve(null),
}));
vi.mock("@/lib/node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return { getNodeDefinition: (type: string) => NODE_CAPABILITIES[type] };
});

const NODE_EXECUTION_ID = "44444444-4444-4444-8444-444444444444";
const NODE_ID = "n1";

interface FailureCase {
  name: string;
  /** 순서대로 오는 실시간 이벤트. */
  events: Array<[event: string, payload: Record<string, unknown>]>;
  /** 같은 실패가 남긴 REST 응답. */
  row: { status: string; error: unknown; outputData: unknown };
  executionError: { code?: string; message: string } | null;
  expected: { error: string; errorCode: string | undefined };
}

const routedOutput = {
  config: {},
  output: { error: { code: "HTTP_BLOCKED", message: "Blocked." } },
  port: "error",
};
const policyOutput = { error: { code: "CODE_TIMEOUT", message: "Timed out." } };
const aiTurnOutput = {
  config: { model: "m" },
  output: {
    result: { messages: [], endReason: "error" },
    error: { code: "SOP_TURN_FAILED", message: "Turn failed." },
  },
  port: "error",
  status: "ended",
};
const TIME_LIMIT_MESSAGE = "Execution active-running time limit exceeded.";

const CASES: FailureCase[] = [
  {
    name: "노드가 에러 포트로 끝났다(연결선 없음)",
    events: [
      ["execution.node.failed", { error: "Blocked.", output: routedOutput }],
      [
        "execution.failed",
        { error: { code: "ERROR_PORT_FALLBACK", message: "Blocked.", nodeId: null } },
      ],
    ],
    row: {
      status: "failed",
      error: { code: "HTTP_BLOCKED", message: "Blocked." },
      outputData: routedOutput,
    },
    executionError: { code: "ERROR_PORT_FALLBACK", message: "Blocked." },
    expected: { error: "Blocked.", errorCode: "HTTP_BLOCKED" },
  },
  {
    name: "에러 처리 정책 「에러 포트로 보내기」가 평면 출력을 만들었다",
    events: [["execution.node.failed", { error: "Timed out.", output: policyOutput }]],
    row: {
      status: "failed",
      error: { code: "CODE_TIMEOUT", message: "Timed out." },
      outputData: policyOutput,
    },
    executionError: null,
    expected: { error: "Timed out.", errorCode: "CODE_TIMEOUT" },
  },
  {
    name: "AI 턴이 실패했다(행의 error 에는 message 만 있다)",
    events: [["execution.node.failed", { error: "Turn failed.", output: aiTurnOutput }]],
    row: {
      status: "failed",
      error: { message: "Turn failed." },
      outputData: aiTurnOutput,
    },
    executionError: { message: "Turn failed." },
    expected: { error: "Turn failed.", errorCode: "SOP_TURN_FAILED" },
  },
  {
    name: "시간 한도로 서버가 끊었다(코드는 execution.failed 에만 온다)",
    events: [
      ["execution.node.failed", { error: TIME_LIMIT_MESSAGE }],
      [
        "execution.failed",
        {
          error: {
            code: "EXECUTION_TIME_LIMIT_EXCEEDED",
            message: TIME_LIMIT_MESSAGE,
            nodeId: null,
          },
        },
      ],
    ],
    row: {
      status: "failed",
      error: { code: "EXECUTION_TIME_LIMIT_EXCEEDED", message: TIME_LIMIT_MESSAGE },
      outputData: null,
    },
    executionError: {
      code: "EXECUTION_TIME_LIMIT_EXCEEDED",
      message: TIME_LIMIT_MESSAGE,
    },
    expected: {
      error: TIME_LIMIT_MESSAGE,
      errorCode: "EXECUTION_TIME_LIMIT_EXCEEDED",
    },
  },
  {
    name: "중지로 노드가 취소됐다",
    events: [
      [
        "execution.node.cancelled",
        { error: { code: "AbortError", message: "This operation was aborted" } },
      ],
    ],
    row: {
      status: "cancelled",
      error: { code: "AbortError", message: "This operation was aborted" },
      outputData: null,
    },
    executionError: null,
    expected: { error: "This operation was aborted", errorCode: "AbortError" },
  },
  {
    name: "코드 없이 실패했다(에러 처리 정책 「중지」)",
    events: [
      ["execution.node.failed", { error: "boom" }],
      ["execution.failed", { error: { code: null, message: "boom", nodeId: null } }],
    ],
    row: { status: "failed", error: { message: "boom" }, outputData: null },
    executionError: { message: "boom" },
    expected: { error: "boom", errorCode: undefined },
  },
];

/** store 에 남은 노드 에러를 결과 행과 상태 맵에서 함께 읽는다. */
function storedErrors() {
  const state = useExecutionStore.getState();
  const row = state.nodeResults.find((r) => r.nodeId === NODE_ID);
  const status = state.nodeStatuses.get(NODE_ID);
  return {
    row: { error: row?.error, errorCode: row?.errorCode },
    status: { error: status?.error, errorCode: status?.errorCode },
  };
}

function dispatch(event: string, payload: Record<string, unknown>) {
  const handler = (wsClient.on as Mock).mock.calls.find(
    (c: unknown[]) => c[0] === event,
  )?.[1] as ((data: unknown) => void) | undefined;
  expect(handler).toBeDefined();
  act(() => {
    handler?.({
      nodeId: NODE_ID,
      nodeExecutionId: NODE_EXECUTION_ID,
      nodeType: "http_request",
      nodeLabel: "Node",
      ...payload,
    });
  });
}

describe("노드 에러 코드: 실시간 이벤트와 REST 스냅샷이 같은 값을 남긴다", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    wsClient.isConnected.mockReturnValue(true);
    wsClient.waitForConnect.mockResolvedValue(undefined);
    useExecutionStore.getState().reset();
    useExecutionStore.getState().startExecution("exec-1");
  });

  describe.each(CASES)("$name", ({ events, row, executionError, expected }) => {
    it("실시간 이벤트", () => {
      renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
      for (const [event, payload] of events) dispatch(event, payload);

      expect(storedErrors()).toEqual({ row: expected, status: expected });
    });

    it("REST 스냅샷", () => {
      applyExecutionSnapshot({
        id: "exec-1",
        workflowId: "wf-1",
        status: executionError ? "failed" : "running",
        error: executionError,
        nodeExecutions: [
          {
            id: NODE_EXECUTION_ID,
            executionId: "exec-1",
            nodeId: NODE_ID,
            startedAt: "2026-12-18T00:00:00Z",
            finishedAt: null,
            durationMs: null,
            inputData: null,
            node: { id: NODE_ID, type: "http_request", label: "Node" },
            ...row,
          },
        ],
        startedAt: "2026-12-18T00:00:00Z",
      } as unknown as Parameters<typeof applyExecutionSnapshot>[0]);

      expect(storedErrors()).toEqual({ row: expected, status: expected });
    });
  });

  it("execution.failed 의 코드를 실행 상태에 남긴다", () => {
    renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
    dispatch("execution.failed", {
      error: { code: "ERROR_PORT_FALLBACK", message: "m", nodeId: null },
    });

    expect(useExecutionStore.getState().nodeStatuses.get("__execution__")).toEqual({
      status: "failed",
      error: "m",
      errorCode: "ERROR_PORT_FALLBACK",
    });
  });
});
