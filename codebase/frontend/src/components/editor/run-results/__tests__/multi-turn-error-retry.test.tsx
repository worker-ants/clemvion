/**
 * 대화 노드가 에러로 끝났을 때 결과 상세 미리보기에 보이는 에러 줄과 `[다시 시도]` 버튼.
 * 정본은 CLE-EXEC-RUN-DRAWER 「멀티턴 에러 종료」와 CLE-EXEC-STATE-TURNFAIL 이다.
 *
 * 실행 이벤트 훅에 `execution.node.failed` · `execution.node.completed` 를 넣어 store 에 적용하고, 그 store 로
 * 결과 상세를 그린다. 훅 단위 시험(`use-execution-events.test.ts`)은 store 에 쌓인 항목을 보고, 이 시험은 그
 * 항목이 화면에서 에러 줄 · 버튼 · 보낸 명령으로 이어지는지 본다.
 */
import {
  describe,
  it,
  expect,
  vi,
  beforeEach,
  afterEach,
  type Mock,
} from "vitest";
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
} from "@testing-library/react";
import { ResultDetail } from "../result-detail";
import { useExecutionEvents } from "@/lib/websocket/use-execution-events";
import { useExecutionStore } from "@/lib/stores/execution-store";
import { parseHistoryMessages } from "@/lib/conversation/conversation-utils";
import {
  resetWorkspaceViewer,
  seedWorkspaceViewer,
} from "@/test/seed-workspace-viewer";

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
vi.mock("@/lib/websocket/ws-client", () => ({
  getWsClient: () => wsClient,
  createWsClient: () => wsClient,
}));

vi.mock("@/lib/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/client")>()),
  getAccessToken: () => "test-token",
  ensureFreshAccessToken: () => Promise.resolve(null),
}));

vi.mock("@/lib/api/sop-trace", () => ({
  sopTraceApi: { listAll: vi.fn(() => Promise.resolve([])) },
}));

vi.mock("@/lib/node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return {
    getNodeDefinition: (type: string) => {
      const defs: Record<string, { label: string; category: string }> = {
        ai_agent: { label: "AI Agent", category: "ai" },
        information_extractor: { label: "Information Extractor", category: "ai" },
        sop_agent: { label: "SOP Agent", category: "ai" },
      };
      return defs[type] && { ...defs[type], ...NODE_CAPABILITIES[type] };
    },
    getCategoryColor: () => "#10B981",
  };
});

const defaultProps = {
  isWaitingForm: false,
  formConfig: null,
  isWaitingButtons: false,
  buttonConfig: null,
  isWaitingConversation: false,
  conversationConfig: null,
  selectedConversationItemIndex: null,
  isWaitingAiResponse: false,
  executionId: "exec-1",
  onFormSubmit: vi.fn(),
  onButtonClick: vi.fn(),
  onConversationEnd: vi.fn(),
};

const NODE_ID = "conv-1";
const NODE_EXECUTION_ID = "66666666-6666-4666-8666-666666666666";
const ERROR_MESSAGE = "Upstream model timed out.";

/** 노드 종류마다 백엔드가 내는 설정 에코. SOP 에이전트에는 `mode` 가 없다. */
const CONFIG_ECHO: Record<string, Record<string, unknown>> = {
  ai_agent: { mode: "multi_turn", model: "gpt-4o" },
  sop_agent: { procedureBookId: "book-1", model: "gpt-4o" },
  information_extractor: { mode: "multi_turn", model: "gpt-4o" },
};

function seedConversation() {
  useExecutionStore.getState().setConversationMessages([
    { type: "user", content: "주문 상태 확인", turnIndex: 1 },
    { type: "assistant", content: "주문번호를 알려주세요", turnIndex: 1 },
    { type: "user", content: "ORD-12345", turnIndex: 2 },
  ], null);
}

/** 대화 노드의 error 포트 출력(`NodeHandlerOutput`). 세 노드 모두 `output.result` 와 `output.error` 를 싣는다. */
function errorPortOutput(
  nodeType: string,
  retryable: boolean,
  retryAfterSec?: number,
) {
  return {
    config: CONFIG_ECHO[nodeType],
    output: {
      result: {
        messages: [
          { role: "user", content: "주문 상태 확인" },
          { role: "assistant", content: "주문번호를 알려주세요" },
          { role: "user", content: "ORD-12345" },
        ],
        turnCount: 2,
        endReason: "error",
      },
      error: {
        code: retryable ? "LLM_CALL_FAILED" : "LLM_AUTH_FAILED",
        message: ERROR_MESSAGE,
        details:
          retryAfterSec === undefined
            ? { retryable }
            : { retryable, retryAfterSec },
      },
    },
    meta: { interactionType: "ai_conversation" },
    port: "error",
    status: "ended",
  };
}

/** 실행 이벤트 훅을 붙이고 노드 종료 이벤트 하나를 넣는다. */
function dispatchNodeEnd(
  event: "failed" | "completed",
  nodeType: string,
  retryable: boolean,
  retryAfterSec?: number,
) {
  renderHook(() => useExecutionEvents({ executionId: "exec-1" }));
  const handler = (wsClient.on as Mock).mock.calls.find(
    (c: unknown[]) => c[0] === `execution.node.${event}`,
  )?.[1] as ((data: unknown) => void) | undefined;
  expect(handler).toBeDefined();
  act(() => {
    handler?.({
      nodeId: NODE_ID,
      nodeType,
      nodeLabel: "Conversation Node",
      nodeExecutionId: NODE_EXECUTION_ID,
      error: ERROR_MESSAGE,
      output: errorPortOutput(nodeType, retryable, retryAfterSec),
    });
  });
}

/** store 에 쌓인 노드 결과와 대화로 결과 상세를 그린다. */
function renderResultDetail() {
  const state = useExecutionStore.getState();
  const result = state.nodeResults.find((r) => r.nodeId === NODE_ID);
  expect(result).toBeDefined();
  render(
    <ResultDetail
      result={result ?? null}
      {...defaultProps}
      conversationMessages={state.conversationMessages}
    />,
  );
}

// 실행을 이어 가는 입력은 편집자 이상에게만 열린다(REQ-WSPACE-075). 뷰어 화면은 `result-detail-read-only.test.tsx` 가 본다.
beforeEach(() => {
  seedWorkspaceViewer("editor");
});
afterEach(() => {
  resetWorkspaceViewer();
});

describe("대화 노드 에러 종료의 에러 줄과 [다시 시도] (CLE-EXEC-RUN-DRAWER 「멀티턴 에러 종료」)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    wsClient.isConnected.mockReturnValue(true);
    wsClient.waitForConnect.mockResolvedValue(undefined);
    useExecutionStore.getState().reset();
    useExecutionStore.getState().startExecution("exec-1");
    seedConversation();
  });

  describe.each(["failed", "completed"] as const)("node.%s", (event) => {
    it.each(["ai_agent", "sop_agent"])(
      "%s: 재시도할 수 있는 에러면 에러 줄과 [다시 시도] 가 보인다",
      (nodeType) => {
        dispatchNodeEnd(event, nodeType, true);
        renderResultDetail();

        expect(screen.getByText("ORD-12345")).toBeDefined();
        expect(screen.getByText(ERROR_MESSAGE)).toBeDefined();
        expect(screen.getByText("다시 시도")).toBeDefined();
      },
    );

    it.each(["ai_agent", "sop_agent"])(
      "%s: 재시도할 수 없는 에러면 에러 줄만 보인다",
      (nodeType) => {
        dispatchNodeEnd(event, nodeType, false);
        renderResultDetail();

        expect(screen.getByText(ERROR_MESSAGE)).toBeDefined();
        expect(screen.queryByText("다시 시도")).toBeNull();
      },
    );

    it("information_extractor: 재시도할 수 있는 에러여도 에러 줄만 보이고 [다시 시도] 는 없다", () => {
      dispatchNodeEnd(event, "information_extractor", true);
      renderResultDetail();

      expect(screen.getByText("ORD-12345")).toBeDefined();
      expect(screen.getByText(ERROR_MESSAGE)).toBeDefined();
      expect(screen.queryByText("다시 시도")).toBeNull();
    });
  });

  it("sop_agent: [다시 시도] 를 누르면 그 노드 실행으로 execution.retry_last_turn 을 보낸다", () => {
    dispatchNodeEnd("failed", "sop_agent", true);
    renderResultDetail();

    fireEvent.click(screen.getByText("다시 시도"));

    expect(wsClient.emit).toHaveBeenCalledWith("execution.retry_last_turn", {
      executionId: "exec-1",
      nodeExecutionId: NODE_EXECUTION_ID,
    });
  });
});

describe("에러 줄 상세의 재시도 대기 문구 (CLE-EXEC-PREVIEW-RENDER 「[다시 시도] 버튼 조건」)", () => {
  const RETRY_AFTER_SEC = 30;
  const RETRY_AFTER_TEXT = "30초 후 재시도 가능";

  beforeEach(() => {
    vi.clearAllMocks();
    wsClient.isConnected.mockReturnValue(true);
    wsClient.waitForConnect.mockResolvedValue(undefined);
    useExecutionStore.getState().reset();
    useExecutionStore.getState().startExecution("exec-1");
    seedConversation();
  });

  /** 대화 목록에서 `system_error` 항목을 고른 채로 결과 상세를 그린다. 상세 패널이 열린다. */
  function renderSelectedSystemError(source: "live" | "history") {
    const state = useExecutionStore.getState();
    const result = state.nodeResults.find((r) => r.nodeId === NODE_ID);
    expect(result).toBeDefined();
    // 실시간은 store 대화를, 내역은 출력 재구성을 쓴다. 결과 상세는 store 에 그 노드의 `system_error` 가
    // 없으면 내역 재구성으로 그린다.
    const conversationMessages = source === "live" ? state.conversationMessages : [];
    const items =
      source === "live"
        ? conversationMessages
        : parseHistoryMessages(result?.outputData);
    const index = items.findIndex((m) => m.type === "system_error");
    expect(index).toBeGreaterThanOrEqual(0);
    render(
      <ResultDetail
        result={result ?? null}
        {...defaultProps}
        conversationMessages={conversationMessages}
        selectedConversationItemIndex={index}
      />,
    );
  }

  it.each(["ai_agent", "sop_agent"])(
    "%s: 에러 줄의 [다시 시도] 에 대기 시간을 붙이고 누르면 명령을 보낸다",
    (nodeType) => {
      dispatchNodeEnd("failed", nodeType, true, RETRY_AFTER_SEC);
      renderResultDetail();

      fireEvent.click(screen.getByRole("button", { name: /^다시 시도 · 30초/ }));

      expect(wsClient.emit).toHaveBeenCalledWith("execution.retry_last_turn", {
        executionId: "exec-1",
        nodeExecutionId: NODE_EXECUTION_ID,
      });
    },
  );

  it.each(["ai_agent", "sop_agent"])(
    "%s 실시간 항목: 상세에 재시도 대기 문구가 보인다",
    (nodeType) => {
      dispatchNodeEnd("failed", nodeType, true, RETRY_AFTER_SEC);
      renderSelectedSystemError("live");

      expect(screen.getByText(ERROR_MESSAGE)).toBeDefined();
      expect(screen.getByText(RETRY_AFTER_TEXT)).toBeDefined();
    },
  );

  it.each(["failed", "completed"] as const)(
    "information_extractor 실시간 항목(node.%s): retryable 이어도 상세에 재시도 대기 문구가 없다",
    (event) => {
      dispatchNodeEnd(event, "information_extractor", true, RETRY_AFTER_SEC);
      renderSelectedSystemError("live");

      expect(screen.getByText(ERROR_MESSAGE)).toBeDefined();
      expect(screen.queryByText(RETRY_AFTER_TEXT)).toBeNull();
    },
  );

  it.each(["ai_agent", "sop_agent", "information_extractor"])(
    "%s 내역 항목: 상세에 재시도 대기 문구가 없다",
    (nodeType) => {
      dispatchNodeEnd("failed", nodeType, true, RETRY_AFTER_SEC);
      renderSelectedSystemError("history");

      expect(screen.getByText(ERROR_MESSAGE)).toBeDefined();
      expect(screen.queryByText(RETRY_AFTER_TEXT)).toBeNull();
    },
  );
});
