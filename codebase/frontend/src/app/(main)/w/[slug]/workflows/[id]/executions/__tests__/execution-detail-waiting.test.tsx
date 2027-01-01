import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  screen,
  fireEvent,
  act,
  waitFor,
} from "@testing-library/react";
import { Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AxiosError, AxiosHeaders } from "axios";

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
}));

vi.mock("@/lib/api/workflows", () => ({
  workflowsApi: {
    get: vi.fn().mockResolvedValue({
      data: { data: { id: "wf-1", name: "Test Workflow" } },
    }),
  },
}));

const mockGetById = vi.fn();
const mockGetByWorkflow = vi.fn();
const mockContinueExecution = vi.fn();

vi.mock("@/lib/api/executions", () => ({
  executionsApi: {
    getById: (...args: unknown[]) => mockGetById(...args),
    getByWorkflow: (...args: unknown[]) => mockGetByWorkflow(...args),
    continueExecution: (...args: unknown[]) => mockContinueExecution(...args),
  },
}));

// Prevent the events hook from opening real sockets; we drive state via the
// store directly in the tests below.
const { useExecutionEventsMock, loadNodeDefinitionsMock, getNodeDefinitionMock } =
  vi.hoisted(() => ({
    useExecutionEventsMock: vi.fn(),
    loadNodeDefinitionsMock: vi.fn(),
    getNodeDefinitionMock: vi.fn(),
  }));
vi.mock("@/lib/websocket/use-execution-events", () => ({
  useExecutionEvents: (args: { executionId: string | null }) => {
    useExecutionEventsMock(args);
    return { isConnected: false };
  },
}));

const emitMock = vi.fn();
const onceMock = vi.fn();
const isConnectedMock = vi.fn(() => true);
vi.mock("@/lib/websocket/ws-client", () => ({
  getWsClient: () => ({
    emit: emitMock,
    once: onceMock,
    isConnected: () => isConnectedMock(),
  }),
}));

vi.mock("@/lib/node-definitions", () => ({
  getNodeDefinition: (type: string) => getNodeDefinitionMock(type),
  loadNodeDefinitions: () => loadNodeDefinitionsMock(),
  getCategoryColor: () => "#6B7280",
}));

import ExecutionDetailPage from "../[executionId]/page";
import { useExecutionStore } from "@/lib/stores/execution-store";
import { NODE_DEFINITIONS_WAIT_MS } from "@/lib/node-definitions/use-node-definitions-settled";
import { NODE_CAPABILITIES } from "@/test/node-capabilities";
import { EXECUTION_POLL_INTERVAL_MS } from "@/lib/websocket/execution-polling-policy";
import {
  resetWorkspaceViewer,
  seedWorkspaceViewer,
} from "@/test/seed-workspace-viewer";

// 실행을 이어 가는 입력은 편집자 이상에게만 열린다(REQ-WSPACE-075). 뷰어 화면은 `result-detail-read-only.test.tsx` 가 본다.
beforeEach(() => {
  seedWorkspaceViewer("editor");
  loadNodeDefinitionsMock.mockReset().mockResolvedValue(undefined);
});
afterEach(() => {
  resetWorkspaceViewer();
});

function makeWaitingExecution(interactionType: "form" | "buttons" | "ai_conversation") {
  const baseNode = {
    id: "ne-1",
    executionId: "exec-w",
    nodeId: "n1",
    startedAt: "2024-01-15T14:02:30Z",
    finishedAt: null,
    durationMs: null,
    inputData: {},
    error: null,
    retryCount: 0,
  };
  const node =
    interactionType === "form"
      ? { ...baseNode, status: "waiting_for_input", outputData: null, node: { id: "n1", type: "form", label: "Approval" } }
      : interactionType === "buttons"
        ? { ...baseNode, status: "waiting_for_input", outputData: null, node: { id: "n1", type: "http_request", label: "Choose" } }
        : { ...baseNode, status: "waiting_for_input", outputData: null, node: { id: "n1", type: "ai_agent", label: "Assistant" } };
  return {
    id: "exec-w",
    workflowId: "wf-1",
    status: "waiting_for_input",
    startedAt: "2024-01-15T14:02:30Z",
    finishedAt: null,
    durationMs: null,
    inputData: {},
    outputData: null,
    error: null,
    nodeExecutions: [node],
  };
}

// V-05 — 완결(비-waiting) 실행의 노드 상세. AI 노드는 Config·LLM Usage 탭이,
// 일반 노드는 Config 탭이 노출돼야 한다(14-execution-history §3.3/§3.4.2).
function makeCompletedExecution(nodeType: "ai_agent" | "http_request") {
  const isAi = nodeType === "ai_agent";
  return {
    id: "exec-w",
    workflowId: "wf-1",
    status: "completed",
    startedAt: "2024-01-15T14:02:30Z",
    finishedAt: "2024-01-15T14:02:31Z",
    durationMs: 1200,
    inputData: {},
    outputData: null,
    error: null,
    nodeExecutions: [
      {
        id: "ne-1",
        executionId: "exec-w",
        nodeId: "n1",
        status: "completed",
        startedAt: "2024-01-15T14:02:30Z",
        finishedAt: "2024-01-15T14:02:31Z",
        durationMs: 1200,
        inputData: { in: 1 },
        outputData: {
          config: { model: "gpt-4o", temperature: 0.5 },
          output: { text: "done" },
          ...(isAi
            ? {
                meta: {
                  model: "gpt-4o",
                  totalTokens: 100,
                  requestTokens: 60,
                  responseTokens: 40,
                  turnCount: 1,
                  toolCalls: 0,
                },
              }
            : {}),
        },
        error: null,
        retryCount: 0,
        node: { id: "n1", type: nodeType, label: isAi ? "Agent" : "Fetch" },
      },
    ],
  };
}

async function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <Suspense fallback={<div>Loading...</div>}>{children}</Suspense>
    </QueryClientProvider>
  );

  const page = (executionId: string) => (
    <ExecutionDetailPage
      params={Promise.resolve({ id: "wf-1", executionId })}
    />
  );
  let rerender!: ReturnType<typeof render>["rerender"];
  await act(async () => {
    ({ rerender } = render(page("exec-w"), { wrapper }));
  });

  return {
    /** 같은 화면에서 다른 실행으로 옮긴다(이전 · 다음 실행 이동). */
    openExecution: async (executionId: string) => {
      await act(async () => {
        rerender(page(executionId));
      });
    },
    /** 실행을 다시 읽는다(폴링 · 대기 이벤트 뒤 재조회). */
    refetch: () => act(() => queryClient.invalidateQueries()),
  };
}

// 대화 노드인지는 노드 정의에서 읽는다. 정의를 받기 전에 처리한 이벤트 · 스냅샷은 대화를 알아보지 못한다
// (CLE-EXEC-PREVIEW-STORE).
describe("ExecutionDetailPage - 노드 정의를 기다리는 동안", () => {
  beforeEach(() => {
    useExecutionEventsMock.mockClear();
    useExecutionStore.getState().reset();
    const execution = makeWaitingExecution("form");
    mockGetById.mockResolvedValue({
      ...execution,
      nodeExecutions: execution.nodeExecutions.map((row) => ({
        ...row,
        outputData: {
          config: { fields: [] },
          output: null,
          meta: { interactionType: "form" },
        },
      })),
    });
    mockGetByWorkflow.mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 100, totalItems: 0, totalPages: 0 },
    });
  });

  const subscribedId = () =>
    useExecutionEventsMock.mock.lastCall?.[0].executionId;

  it("정의를 받을 때까지 구독과 스냅샷 반영을 미루고 받은 뒤에 시작한다", async () => {
    let finishLoading!: () => void;
    loadNodeDefinitionsMock.mockReturnValue(
      new Promise<void>((resolve) => {
        finishLoading = resolve;
      }),
    );
    await renderPage();
    await screen.findByText("Approval");

    expect(subscribedId()).toBeNull();
    expect(useExecutionStore.getState().waitingNodeId).toBeNull();

    await act(async () => finishLoading());

    expect(subscribedId()).toBe("exec-w");
    expect(useExecutionStore.getState().waitingNodeId).toBe("n1");
  });

  it("기다리는 한도를 넘겨 정의가 오면 끝난 실행도 다시 받아 반영한다", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let finishLoading!: () => void;
      loadNodeDefinitionsMock.mockReturnValue(
        new Promise<void>((resolve) => {
          finishLoading = resolve;
        }),
      );
      mockGetById.mockClear();
      // 요청마다 내용이 같은 새 객체다. React Query 는 이전 객체를 그대로 준다.
      mockGetById.mockImplementation(async () =>
        makeCompletedExecution("ai_agent"),
      );
      await renderPage();
      await act(() => vi.advanceTimersByTimeAsync(NODE_DEFINITIONS_WAIT_MS));
      const category = () =>
        useExecutionStore.getState().nodeResults[0]?.nodeCategory;
      const withoutDefinition = category();
      expect(mockGetById).toHaveBeenCalledTimes(1);

      getNodeDefinitionMock.mockImplementation((type: string) => ({
        ...NODE_CAPABILITIES[type],
        category: "ai",
      }));
      let respond!: () => void;
      mockGetById.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            respond = () => resolve(makeCompletedExecution("ai_agent"));
          }),
      );
      await act(async () => finishLoading());
      await act(() => vi.advanceTimersByTimeAsync(0));

      expect(mockGetById).toHaveBeenCalledTimes(2);
      // 받아 둔 응답으로는 반영하지 않는다.
      expect(category()).toBe(withoutDefinition);

      await act(async () => respond());
      await act(() => vi.advanceTimersByTimeAsync(0));

      expect(withoutDefinition).not.toBe("ai");
      expect(category()).toBe("ai");
    } finally {
      getNodeDefinitionMock.mockReset();
      vi.useRealTimers();
    }
  });

  it("정의를 받지 못해도 구독과 스냅샷 반영을 시작한다", async () => {
    loadNodeDefinitionsMock.mockRejectedValue(new Error("network"));
    await renderPage();
    await screen.findAllByText("Approval");

    expect(subscribedId()).toBe("exec-w");
    expect(useExecutionStore.getState().waitingNodeId).toBe("n1");
  });
});

describe("ExecutionDetailPage - waiting interaction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    emitMock.mockReset();
    isConnectedMock.mockReturnValue(true);
    mockContinueExecution.mockResolvedValue(undefined);
    useExecutionStore.getState().reset();
    mockGetByWorkflow.mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 100, totalItems: 0, totalPages: 0 },
    });
  });

  it("renders dynamic form and submits via WebSocket on Submit click", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("form"));
    await renderPage();
    await screen.findByText("Approval");

    // Seed the store as if useExecutionEvents populated it from REST.
    act(() => {
      useExecutionStore.getState().pauseForForm("n1", {
        title: "Approval",
        fields: [
          { name: "comment", type: "text", label: "Comment" },
        ],
      });
    });

    // Auto-select the waiting node → Preview tab shows form.
    const submitBtn = await screen.findByText("Submit");
    fireEvent.click(submitBtn);

    expect(emitMock).toHaveBeenCalledWith("execution.submit_form", {
      executionId: "exec-w",
      formData: expect.any(Object),
    });
  });

  it("renders buttons and emits click_button on port button press", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("buttons"));
    await renderPage();
    await screen.findByText("Choose");

    act(() => {
      useExecutionStore.getState().pauseForButtons("n1", {
        buttons: [
          { id: "btn-a", label: "Option A", type: "port" },
          { id: "btn-b", label: "Option B", type: "port" },
        ],
      });
    });

    const optionBtn = await screen.findByText("Option A");
    fireEvent.click(optionBtn);

    expect(emitMock).toHaveBeenCalledWith("execution.click_button", {
      executionId: "exec-w",
      buttonId: "btn-a",
    });
  });

  it("resets waitingNodeId after form submit to prevent stale prompts", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("form"));
    await renderPage();
    await screen.findByText("Approval");

    act(() => {
      useExecutionStore.getState().pauseForForm("n1", {
        fields: [{ name: "ok", type: "text", label: "OK" }],
      });
    });

    const submitBtn = await screen.findByText("Submit");
    fireEvent.click(submitBtn);

    expect(useExecutionStore.getState().waitingNodeId).toBeNull();
    expect(useExecutionStore.getState().status).toBe("running");
  });

  it("does not re-auto-select when the same waitingNodeId re-renders", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("form"));
    await renderPage();
    await screen.findByText("Approval");

    act(() => {
      useExecutionStore.getState().pauseForForm("n1", {
        fields: [{ name: "a", type: "text", label: "A" }],
      });
    });

    // Same waitingNodeId re-emitted (e.g., polling re-fires pauseForForm) —
    // the derived-state guard must not thrash the user's selection.
    const firstRenderCount = useExecutionStore.getState().conversationMessages.length;
    act(() => {
      useExecutionStore.getState().pauseForForm("n1", {
        fields: [{ name: "a", type: "text", label: "A" }],
      });
    });
    expect(
      useExecutionStore.getState().conversationMessages.length,
    ).toBe(firstRenderCount);
    expect(useExecutionStore.getState().waitingNodeId).toBe("n1");
  });

  it("emits end_conversation when end button is clicked", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("ai_conversation"));
    await renderPage();
    await screen.findByText("Assistant");

    act(() => {
      useExecutionStore.getState().pauseForConversation("n1", {
        message: "Hi",
        messages: [{ role: "assistant", content: "Hi" }],
        turnCount: 1,
        maxTurns: 5,
      });
    });

    // ConversationInspector exposes an icon-only End button with a
    // localized title attribute (ko default in vitest env).
    const endBtn = screen
      .getAllByRole("button")
      .find((b) => b.getAttribute("title") === "대화 종료");
    if (!endBtn) throw new Error("End conversation button not found");
    fireEvent.click(endBtn);

    expect(emitMock).toHaveBeenCalledWith("execution.end_conversation", {
      executionId: "exec-w",
      nodeId: "n1",
    });
  });

  // V-05: 완결 실행 노드 상세가 에디터 ResultDetail 과 동일 서브탭 구성을 노출.
  it("completed AI node exposes Config and LLM Usage sub-tabs (V-05)", async () => {
    mockGetById.mockResolvedValue(makeCompletedExecution("ai_agent"));
    await renderPage();
    // 완결 실행은 자동 선택이 없으므로 좌측 목록에서 노드를 클릭해 선택.
    const nodeBtn = await screen.findByText("Agent");
    fireEvent.click(nodeBtn);

    // 노드 레벨: Config(설정) + LLM Usage(LLM 사용량) 탭이 노출돼야 한다.
    expect(await screen.findByText("설정")).toBeInTheDocument();
    expect(screen.getByText("LLM 사용량")).toBeInTheDocument();
  });

  it("completed non-AI node exposes Config but not LLM Usage (V-05)", async () => {
    mockGetById.mockResolvedValue(makeCompletedExecution("http_request"));
    await renderPage();
    const nodeBtn = await screen.findByText("Fetch");
    fireEvent.click(nodeBtn);

    expect(await screen.findByText("설정")).toBeInTheDocument();
    // 일반 노드는 LLM Usage 탭이 없어야 한다.
    expect(screen.queryByText("LLM 사용량")).toBeNull();
  });

  // 회귀: toNodeResult 가 inputData 를 매핑하지 않으면 Input 탭이 영구히
  // "입력 데이터 로드 중..." placeholder 로만 뜬다(ai-review requirement CRITICAL).
  it("completed node Input tab renders inputData, not the loading placeholder (V-05)", async () => {
    mockGetById.mockResolvedValue(makeCompletedExecution("http_request"));
    await renderPage();
    fireEvent.click(await screen.findByText("Fetch"));
    fireEvent.click(await screen.findByText("입력"));
    expect(screen.queryByText("입력 데이터 로드 중...")).toBeNull();
  });

  // 회귀: dry-run 실행의 비-effect 노드(output 에 _dryRun 마커 없음)도
  // execution-level 플래그로 dry-run 배지가 떠야 한다(ai-review side_effect WARNING).
  it("shows dry-run badge on a non-effect node when the whole execution is dry-run (V-05)", async () => {
    const exec = makeCompletedExecution("http_request");
    mockGetById.mockResolvedValue({ ...exec, dryRun: true });
    await renderPage();
    fireEvent.click(await screen.findByText("Fetch"));
    expect(await screen.findByText(/dry-run/)).toBeInTheDocument();
  });

  it("renders conversation inspector and emits submit_message", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("ai_conversation"));
    await renderPage();
    await screen.findByText("Assistant");

    act(() => {
      useExecutionStore.getState().pauseForConversation("n1", {
        message: "Hi",
        messages: [{ role: "assistant", content: "Hi" }],
        turnCount: 1,
        maxTurns: 5,
      });
    });

    // The chat input should be present (ConversationInspector renders a textarea).
    const textarea = await screen.findByRole("textbox");
    fireEvent.change(textarea, { target: { value: "Hello AI" } });

    // Submit the message (Enter key or Send button)
    const sendBtn = screen.getAllByRole("button").find(
      (b) => b.textContent === "Send" || b.getAttribute("aria-label") === "Send",
    );
    if (sendBtn) {
      fireEvent.click(sendBtn);
    } else {
      fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });
    }

    expect(emitMock).toHaveBeenCalledWith(
      "execution.submit_message",
      expect.objectContaining({
        executionId: "exec-w",
        nodeId: "n1",
        message: "Hello AI",
      }),
    );
  });

  describe("한 노드의 실행 행이 여럿일 때", () => {
    const row = (id: string, status: string, text: string | null) => {
      const [node] = makeWaitingExecution("ai_conversation").nodeExecutions;
      return {
        ...node,
        id,
        status,
        outputData: text && {
          config: { mode: "multi_turn", maxTurns: 5 },
          output: {
            result: {
              messages: [
                { role: "user", content: `${text} 질문` },
                { role: "assistant", content: `${text} 답` },
              ],
              endReason: "user_ended",
              turnCount: 1,
            },
          },
          status: "ended",
        },
      };
    };
    const openAs = async (status: string, ...rows: ReturnType<typeof row>[]) => {
      mockGetById.mockResolvedValue({
        ...makeWaitingExecution("ai_conversation"),
        status,
        nodeExecutions: rows,
      });
      const page = await renderPage();
      const buttons = await screen.findAllByRole("button", { name: /Assistant/ });
      return { buttons, refetch: page.refetch };
    };
    const open = (...rows: ReturnType<typeof row>[]) =>
      openAs("waiting_for_input", ...rows);
    const pause = () =>
      act(() => {
        useExecutionStore.getState().pauseForConversation("n1", {
          message: "이번 답",
          messages: [{ role: "assistant", content: "이번 답" }],
          turnCount: 1,
          maxTurns: 5,
        });
      });

    it("대기가 시작되면 그 노드의 마지막 행을 고르고 입력창을 띄운다", async () => {
      const { buttons } = await open(
        row("ne-1", "completed", "앞 회차"),
        row("ne-2", "waiting_for_input", null),
      );
      pause();
      expect(await screen.findByRole("textbox")).toBeInTheDocument();
      expect(
        buttons.map((b) => b.classList.contains("bg-[hsl(var(--accent))]")),
      ).toEqual([false, true]);
    });

    it("끝난 앞 행을 고르면 그 행의 저장된 대화만 보이고 입력창은 없다", async () => {
      const { buttons } = await open(
        row("ne-1", "completed", "앞 회차"),
        row("ne-2", "waiting_for_input", null),
      );
      pause();
      fireEvent.click(buttons[0]);
      expect(await screen.findByText("앞 회차 답")).toBeInTheDocument();
      expect(screen.queryByRole("textbox")).toBeNull();
    });

    it("대기 이벤트보다 늦게 온 행은 그사이 고른 것을 바꾸지 않는다", async () => {
      const other = { ...row("ne-0", "completed", "다른 노드"), nodeId: "n0" };
      const { buttons, refetch } = await open(other);
      pause();
      fireEvent.click(buttons[0]);

      mockGetById.mockResolvedValue({
        ...makeWaitingExecution("ai_conversation"),
        nodeExecutions: [other, row("ne-1", "waiting_for_input", null)],
      });
      await refetch();
      await waitFor(() =>
        expect(
          screen.getAllByRole("button", { name: /Assistant/ }),
        ).toHaveLength(2),
      );
      expect(screen.getByText("다른 노드 답")).toBeInTheDocument();
    });

    it("대기 이벤트보다 늦게 온 행은 고른 것이 없으면 그 행의 입력창을 띄운다", async () => {
      const { refetch } = await open(row("ne-1", "completed", "앞 회차"));
      pause();
      mockGetById.mockResolvedValue({
        ...makeWaitingExecution("ai_conversation"),
        nodeExecutions: [
          row("ne-1", "completed", "앞 회차"),
          row("ne-2", "waiting_for_input", null),
        ],
      });
      await refetch();
      await waitFor(() =>
        expect(
          screen
            .getAllByRole("button", { name: /Assistant/ })
            .map((b) => b.classList.contains("bg-[hsl(var(--accent))]")),
        ).toEqual([false, true]),
      );
      expect(screen.getByRole("textbox")).toBeInTheDocument();
    });

    it("끝난 앞 행만 있을 때 고른 것도 늦게 온 행이 바꾸지 않는다", async () => {
      const { buttons, refetch } = await open(
        row("ne-1", "completed", "앞 회차"),
      );
      pause();
      fireEvent.click(buttons[0]);
      mockGetById.mockResolvedValue({
        ...makeWaitingExecution("ai_conversation"),
        nodeExecutions: [
          row("ne-1", "completed", "앞 회차"),
          row("ne-2", "waiting_for_input", null),
        ],
      });
      await refetch();
      await waitFor(() =>
        expect(
          screen
            .getAllByRole("button", { name: /Assistant/ })
            .map((b) => b.classList.contains("bg-[hsl(var(--accent))]")),
        ).toEqual([true, false]),
      );
      expect(screen.getByText("앞 회차 답")).toBeInTheDocument();
    });

    it("대기하던 행이 끝나도 그사이 고른 것을 바꾸지 않는다", async () => {
      const other = { ...row("ne-0", "completed", "다른 노드"), nodeId: "n0" };
      const { buttons, refetch } = await open(
        other,
        row("ne-1", "waiting_for_input", null),
      );
      pause();
      fireEvent.click(buttons[0]);

      const ended = row("ne-1", "completed", "이번 회차");
      mockGetById.mockResolvedValue({
        ...makeWaitingExecution("ai_conversation"),
        nodeExecutions: [
          other,
          { ...ended, node: { ...ended.node, label: "Assistant 끝남" } },
        ],
      });
      await refetch();
      await screen.findByRole("button", { name: /Assistant 끝남/ });
      expect(screen.getByText("다른 노드 답")).toBeInTheDocument();
    });

    it("끝난 실행에서도 고른 행의 결과를 보여 준다", async () => {
      const { buttons } = await openAs(
        "completed",
        row("ne-1", "completed", "1회"),
        row("ne-2", "completed", "2회"),
      );
      fireEvent.click(buttons[1]);
      expect(await screen.findByText("2회 답")).toBeInTheDocument();
      fireEvent.click(buttons[0]);
      expect(await screen.findByText("1회 답")).toBeInTheDocument();
      expect(screen.queryByText("2회 답")).toBeNull();
    });

    it("새 행이 기다리기 시작하면 앞 행을 고른 화면에서 새 행으로 옮긴다", async () => {
      const { buttons, refetch } = await open(
        row("ne-1", "waiting_for_input", null),
      );
      pause();
      fireEvent.click(buttons[0]);

      // 마지막 턴을 재시도하면 같은 노드에 새 행이 생긴다.
      act(() => useExecutionStore.setState({ waitingNodeId: null }));
      mockGetById.mockResolvedValue({
        ...makeWaitingExecution("ai_conversation"),
        nodeExecutions: [
          row("ne-1", "failed", "앞 회차"),
          row("ne-2", "waiting_for_input", null),
        ],
      });
      await refetch();
      expect(await screen.findByText("앞 회차 답")).toBeInTheDocument();
      pause();
      expect(await screen.findByRole("textbox")).toBeInTheDocument();
      expect(screen.queryByText("앞 회차 답")).toBeNull();
    });
  });

  // CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과 폼이 실패했을 때」
  it("render_form 폼 제출이 실패하면 제출한 값으로 폼을 다시 띄운다", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("ai_conversation"));
    await renderPage();
    await screen.findByText("Assistant");
    const formConfig = {
      title: "연락처",
      submitLabel: "보내기",
      fields: [{ name: "contact", type: "text", label: "연락처 입력" }],
    };

    act(() => {
      const store = useExecutionStore.getState();
      store.setConversationMessages([
        {
          type: "assistant",
          content: "연락처를 알려 주세요",
          turnIndex: 1,
          presentations: [{ type: "form", toolCallId: "call_form_1", payload: formConfig }],
        } as never,
      ], null);
      store.pauseForConversation("n1", {
        messages: [],
        turnCount: 1,
        maxTurns: 5,
        pendingFormToolCall: { toolCallId: "call_form_1", formConfig },
      });
      useExecutionStore.setState({ waitingInteractionType: "ai_form_render" });
    });

    fireEvent.change(await screen.findByLabelText(/연락처 입력/), {
      target: { value: "010-1234-5678" },
    });
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    expect(screen.queryByLabelText(/연락처 입력/)).not.toBeInTheDocument();
    const [event, listener] = onceMock.mock.lastCall!;
    expect(event).toBe("execution.form_submitted");
    act(() => listener({ success: false, errorCode: "EXECUTION_INTERNAL_ERROR" }));

    expect(await screen.findByLabelText(/연락처 입력/)).toHaveValue("010-1234-5678");
  });
});

// NERV Task CLE-T-G4RZ2Y — 입력을 기다리는 실행을 새로 열면 대기 이벤트가 오지 않는다. 저장 출력만으로 폼을 그린다.
describe("ExecutionDetailPage - 저장 출력에서 render_form 폼 복원", () => {
  const FORM_CONFIG = {
    title: "연락처",
    submitLabel: "보내기",
    fields: [{ name: "contact", type: "text", label: "연락처 입력" }],
  };

  function makeFormWaitingExecution() {
    const execution = makeWaitingExecution("ai_conversation");
    return {
      ...execution,
      nodeExecutions: [
        {
          ...execution.nodeExecutions[0],
          outputData: {
            config: { mode: "multi_turn", maxTurns: 5 },
            output: {
              result: {
                message: "",
                messages: [
                  { role: "user", content: "상담 신청할게요" },
                  { role: "assistant", content: "" },
                ],
                turnCount: 1,
                presentations: [
                  { type: "form", toolCallId: "call_form_1", payload: FORM_CONFIG },
                ],
              },
              interaction: {
                type: "ai_form_render",
                data: { toolCallId: "call_form_1", formConfig: FORM_CONFIG },
                receivedAt: "2024-01-15T14:02:35Z",
              },
            },
            meta: { interactionType: "ai_conversation" },
            status: "waiting_for_input",
          },
        },
      ],
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    emitMock.mockReset();
    isConnectedMock.mockReturnValue(true);
    useExecutionStore.getState().reset();
    mockGetByWorkflow.mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 100, totalItems: 0, totalPages: 0 },
    });
  });

  it("폼을 그리고 제출한 값을 보낸다", async () => {
    mockGetById.mockResolvedValue(makeFormWaitingExecution());
    await renderPage();

    fireEvent.change(await screen.findByLabelText(/연락처 입력/), {
      target: { value: "010-1234-5678" },
    });
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));

    expect(emitMock).toHaveBeenCalledWith("execution.submit_form", {
      executionId: "exec-w",
      formData: { contact: "010-1234-5678" },
    });
    expect(screen.queryByLabelText(/연락처 입력/)).not.toBeInTheDocument();
  });
});

// CLE-T-5P1ADY — 소켓이 끊겨 있으면 폼은 REST 로 보내고, 버튼 · 대화 명령은 보내지 않는다.
// 보내지 못한 명령은 입력 대기 표시를 풀지 않고, 대화 입력창은 쓴 글을 지우지 않는다.
describe("ExecutionDetailPage - 소켓이 끊겼을 때 입력 대기", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    emitMock.mockReset();
    isConnectedMock.mockReturnValue(false);
    mockContinueExecution.mockResolvedValue(undefined);
    useExecutionStore.getState().reset();
    mockGetByWorkflow.mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 100, totalItems: 0, totalPages: 0 },
    });
  });

  it("폼 제출은 REST 로 보내고 입력 대기를 푼다", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("form"));
    await renderPage();
    await screen.findByText("Approval");

    act(() => {
      useExecutionStore.getState().pauseForForm("n1", {
        title: "Approval",
        fields: [{ name: "comment", type: "text", label: "Comment" }],
      });
    });

    fireEvent.click(await screen.findByText("Submit"));

    expect(mockContinueExecution).toHaveBeenCalledWith(
      "exec-w",
      expect.any(Object),
    );
    expect(emitMock).not.toHaveBeenCalled();
    expect(useExecutionStore.getState().status).toBe("running");
  });

  it("버튼은 보내지 않고 입력 대기를 그대로 둔다", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("buttons"));
    await renderPage();
    await screen.findByText("Choose");

    act(() => {
      useExecutionStore.getState().pauseForButtons("n1", {
        buttons: [{ id: "btn-a", label: "Option A", type: "port" }],
      });
    });

    fireEvent.click(await screen.findByText("Option A"));

    expect(emitMock).not.toHaveBeenCalled();
    const state = useExecutionStore.getState();
    expect(state.status).toBe("waiting_for_input");
    expect(state.waitingNodeId).toBe("n1");
  });

  it("대화 종료는 보내지 않고 입력 대기를 그대로 둔다", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("ai_conversation"));
    await renderPage();
    await screen.findByText("Assistant");

    act(() => {
      useExecutionStore.getState().pauseForConversation("n1", {
        message: "Hi",
        messages: [{ role: "assistant", content: "Hi" }],
        turnCount: 1,
        maxTurns: 5,
      });
    });

    const endBtn = screen
      .getAllByRole("button")
      .find((b) => b.getAttribute("title") === "대화 종료");
    if (!endBtn) throw new Error("End conversation button not found");
    fireEvent.click(endBtn);

    expect(emitMock).not.toHaveBeenCalled();
    const state = useExecutionStore.getState();
    expect(state.status).toBe("waiting_for_input");
    expect(state.waitingNodeId).toBe("n1");
  });

  it("메시지는 보내지 않고 입력창의 글을 남긴다", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("ai_conversation"));
    await renderPage();
    await screen.findByText("Assistant");

    act(() => {
      useExecutionStore.getState().pauseForConversation("n1", {
        message: "Hi",
        messages: [{ role: "assistant", content: "Hi" }],
        turnCount: 1,
        maxTurns: 5,
      });
    });

    const textarea = (await screen.findByRole("textbox")) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: "Hello AI" } });
    fireEvent.keyDown(textarea, { key: "Enter", code: "Enter" });

    expect(emitMock).not.toHaveBeenCalled();
    expect(textarea.value).toBe("Hello AI");
    expect(useExecutionStore.getState().isWaitingAiResponse).toBe(false);
  });
});

// CLE-T-V6KWEE — 실행 상세 페이지의 상시 REST 폴링과 REST → store 배선(CLE-EXEC-RUN).
// 이 페이지는 에디터와 달리 store 의 실행 ID 로 응답을 거르지 않는다. 대기 · 종결 상태로 연 실행은
// store executionId 가 null 로 남으므로, 실행 ID 비교를 넣으면 첫 응답부터 버려진다.
describe("ExecutionDetailPage - 상시 REST 폴링", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // 타이머만 가짜로 둔다. Promise 는 실제로 풀려야 react-query 와 `use(params)` 가 진행한다.
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    isConnectedMock.mockReturnValue(true);
    useExecutionStore.getState().reset();
    mockGetByWorkflow.mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 100, totalItems: 0, totalPages: 0 },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function makeRunningExecution() {
    const exec = makeWaitingExecution("form");
    return {
      ...exec,
      status: "running",
      nodeExecutions: [{ ...exec.nodeExecutions[0], status: "running" }],
    };
  }

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  it("waiting_for_input 으로 연 실행의 첫 응답이 store 에 들어간다(store 실행 ID 가 null 이어도)", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("form"));
    await renderPage();
    await advance(0);

    expect(mockGetById).toHaveBeenCalledTimes(1);
    const state = useExecutionStore.getState();
    // 전제: 대기 상태 스냅샷은 store 의 실행 ID 를 채우지 않는다.
    expect(state.executionId).toBeNull();
    expect(state.nodeStatuses.get("n1")?.status).toBe("waiting_for_input");
    expect(state.nodeResults.some((r) => r.nodeId === "n1")).toBe(true);
  });

  it("폴링 간격은 EXECUTION_POLL_INTERVAL_MS 다", async () => {
    mockGetById.mockResolvedValue(makeRunningExecution());
    await renderPage();
    await advance(0);
    expect(mockGetById).toHaveBeenCalledTimes(1);

    await advance(EXECUTION_POLL_INTERVAL_MS - 1);
    expect(mockGetById).toHaveBeenCalledTimes(1);

    await advance(1);
    expect(mockGetById).toHaveBeenCalledTimes(2);

    await advance(EXECUTION_POLL_INTERVAL_MS);
    expect(mockGetById).toHaveBeenCalledTimes(3);
  });

  it("waiting_for_input 응답 뒤에도 폴링을 이어 간다", async () => {
    mockGetById.mockResolvedValue(makeWaitingExecution("form"));
    await renderPage();
    await advance(0);

    await advance(EXECUTION_POLL_INTERVAL_MS * 2);
    expect(mockGetById).toHaveBeenCalledTimes(3);
  });

  it("종결 응답을 받으면 폴링이 멈춘다", async () => {
    mockGetById
      .mockResolvedValueOnce(makeRunningExecution())
      .mockResolvedValue(makeCompletedExecution("http_request"));
    await renderPage();
    await advance(0);
    expect(mockGetById).toHaveBeenCalledTimes(1);

    await advance(EXECUTION_POLL_INTERVAL_MS);
    expect(mockGetById).toHaveBeenCalledTimes(2);

    await advance(EXECUTION_POLL_INTERVAL_MS * 5);
    expect(mockGetById).toHaveBeenCalledTimes(2);
    expect(useExecutionStore.getState().status).toBe("completed");
  });
});

// CLE-T-RSXC52 — 소켓 이벤트를 받지 못해도 폴링 응답의 저장된 대화에서 다음 턴의 답변 글과 폼을 붙인다
// (CLE-EXEC-HYDRATION 「저장된 대화의 새 턴」).
describe("ExecutionDetailPage - 소켓이 끊긴 사이 끝난 턴", () => {
  const FORM_CONFIG = {
    title: "연락처",
    submitLabel: "보내기",
    fields: [{ name: "contact", type: "text", label: "연락처 입력" }],
  };
  const card = (actionId: string) => ({
    caseId: "case-1",
    procedureId: "p1",
    procedureLabel: "환불 접수",
    actionId,
    version: 1,
    values: [],
  });

  function makeTurnExecution(turn: {
    messages: { role: string; content: string }[];
    cards?: unknown[];
    formCallId?: string;
  }) {
    const execution = makeWaitingExecution("ai_conversation");
    return {
      ...execution,
      nodeExecutions: [
        {
          ...execution.nodeExecutions[0],
          outputData: {
            config: { mode: "multi_turn", maxTurns: 5 },
            output: {
              result: {
                message: "",
                messages: turn.messages,
                turnCount: turn.messages.length / 2,
                ...(turn.formCallId
                  ? {
                      presentations: [
                        {
                          type: "form",
                          toolCallId: turn.formCallId,
                          payload: FORM_CONFIG,
                        },
                      ],
                    }
                  : {}),
              },
              ...(turn.formCallId
                ? {
                    interaction: {
                      type: "ai_form_render",
                      data: {
                        toolCallId: turn.formCallId,
                        formConfig: FORM_CONFIG,
                      },
                    },
                  }
                : {}),
            },
            meta: {
              interactionType: turn.cards ? "sop_confirmation" : "ai_conversation",
            },
            status: "waiting_for_input",
            ...(turn.cards
              ? { conversationConfig: { pendingConfirmations: turn.cards } }
              : {}),
          },
        },
      ],
    };
  }

  const firstTurn = [
    { role: "user", content: "환불해 주세요" },
    { role: "assistant", content: "내용을 확인해 주세요" },
  ];
  const secondTurn = (reply: string, answer: string) => [
    ...firstTurn,
    { role: "user", content: reply },
    { role: "assistant", content: answer },
  ];

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  /** 다음 폴링 응답을 받고 그 내용을 화면에 그릴 때까지 기다린다. react-query 는 응답을 다음 타이머에서 알린다. */
  async function receiveNextPoll() {
    await advance(EXECUTION_POLL_INTERVAL_MS);
    await advance(1);
  }

  beforeEach(() => {
    vi.clearAllMocks();
    // `Date` 도 가짜로 둔다. 명령이 실패한 뒤의 재반영은 폴링 응답마다 받은 시각이 달라야 돈다.
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
      ],
    });
    isConnectedMock.mockReturnValue(false);
    // 쓰지 않고 남은 한 번짜리 실패는 `clearAllMocks` 로 지워지지 않는다.
    mockContinueExecution.mockReset().mockResolvedValue(undefined);
    useExecutionStore.getState().reset();
    mockGetByWorkflow.mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 100, totalItems: 0, totalPages: 0 },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    isConnectedMock.mockReturnValue(true);
  });

  it("카드에 답한 뒤 다음 턴의 답변 글과 새 카드를 함께 보여 준다", async () => {
    mockGetById.mockResolvedValue(
      makeTurnExecution({ messages: firstTurn, cards: [card("act-1")] }),
    );
    await renderPage();
    await advance(0);
    fireEvent.click(screen.getByRole("button", { name: "확정" }));
    expect(mockContinueExecution).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("sop-pending-prompts")).not.toBeInTheDocument();

    mockGetById.mockResolvedValue(
      makeTurnExecution({
        messages: secondTurn("확정", "환불을 접수했어요"),
        cards: [card("act-2")],
      }),
    );
    await receiveNextPoll();

    expect(screen.getByTestId("sop-pending-prompts")).toBeInTheDocument();
    expect(screen.getByText("환불을 접수했어요")).toBeInTheDocument();
    expect(
      useExecutionStore.getState().conversationMessages.map((m) => m.content),
    ).toEqual(["환불해 주세요", "내용을 확인해 주세요", "확정", "환불을 접수했어요"]);
  });

  it("폼을 낸 뒤 다음 턴이 폼을 띄우면 답변 글과 새 폼을 보여 주고 폼을 낼 수 있다", async () => {
    mockGetById.mockResolvedValue(
      makeTurnExecution({ messages: firstTurn, formCallId: "call_1" }),
    );
    await renderPage();
    await advance(0);
    fireEvent.change(screen.getByLabelText(/연락처 입력/), {
      target: { value: "010" },
    });
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    expect(screen.queryByLabelText(/연락처 입력/)).not.toBeInTheDocument();

    mockGetById.mockResolvedValue(
      makeTurnExecution({
        messages: secondTurn("010", "번호가 짧아요. 다시 적어 주세요"),
        formCallId: "call_2",
      }),
    );
    await receiveNextPoll();

    expect(screen.getByText("번호가 짧아요. 다시 적어 주세요")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/연락처 입력/), {
      target: { value: "010-1234-5678" },
    });
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    expect(mockContinueExecution).toHaveBeenLastCalledWith("exec-w", {
      contact: "010-1234-5678",
    });
  });

  it("같은 대기를 다시 받으면 고치던 폼 값을 지우지 않는다", async () => {
    mockGetById.mockImplementation(async () =>
      makeTurnExecution({ messages: firstTurn, formCallId: "call_1" }),
    );
    await renderPage();
    await advance(0);
    fireEvent.change(screen.getByLabelText(/연락처 입력/), {
      target: { value: "010" },
    });

    await advance(EXECUTION_POLL_INTERVAL_MS * 2);

    expect(mockGetById).toHaveBeenCalledTimes(3);
    expect(screen.getByLabelText(/연락처 입력/)).toHaveValue("010");
  });

  // 명령이 실패하면 페이지가 다음 폴링 응답을 내용이 같아도 한 번 더 반영한다(CLE-T-D03HBD). 이미 붙인 대화를 또
  // 붙이거나 되살린 카드 · 폼을 지우면 안 된다.
  const conversationTexts = () =>
    useExecutionStore.getState().conversationMessages.map((m) => m.content);

  it.each(["REST", "WS"] as const)(
    "카드 응답이 %s 로 실패한 뒤 같은 응답을 다시 반영해도 대화가 늘지 않고 카드에 다시 답할 수 있다",
    async (transport) => {
      if (transport === "WS") isConnectedMock.mockReturnValue(true);
      else mockContinueExecution.mockRejectedValueOnce({ response: { status: 503 } });
      mockGetById.mockImplementation(async () =>
        makeTurnExecution({ messages: firstTurn, cards: [card("act-1")] }),
      );
      await renderPage();
      await advance(0);
      const confirm = () => screen.getByRole("button", { name: "확정" });

      fireEvent.click(confirm());
      expect(conversationTexts()).toEqual([...firstTurn.map((m) => m.content), "확정"]);
      if (transport === "WS") {
        const [event, listener] = onceMock.mock.lastCall!;
        expect(event).toBe("execution.form_submitted");
        act(() => listener({ success: false }));
      }
      await advance(0);
      await receiveNextPoll();

      expect(conversationTexts()).toEqual(firstTurn.map((m) => m.content));
      fireEvent.click(confirm());
      await advance(0);

      const nextTurn = secondTurn("확정", "환불을 접수했어요");
      mockGetById.mockImplementation(async () =>
        makeTurnExecution({ messages: nextTurn, cards: [card("act-2")] }),
      );
      await receiveNextPoll();
      expect(conversationTexts()).toEqual(nextTurn.map((m) => m.content));
      expect(confirm()).toBeInTheDocument();
    },
  );

  it("폼 제출이 실패한 뒤 같은 응답을 다시 반영해도 낸 값이 남은 폼 하나만 보인다", async () => {
    mockContinueExecution.mockRejectedValueOnce({ response: { status: 503 } });
    mockGetById.mockImplementation(async () =>
      makeTurnExecution({ messages: firstTurn, formCallId: "call_1" }),
    );
    await renderPage();
    await advance(0);
    fireEvent.change(screen.getByLabelText(/연락처 입력/), {
      target: { value: "010" },
    });
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    expect(useExecutionStore.getState().conversationMessages).toHaveLength(3);
    await advance(0);
    await receiveNextPoll();

    expect(conversationTexts()).toEqual(firstTurn.map((m) => m.content));
    expect(screen.getByLabelText(/연락처 입력/)).toHaveValue("010");
    fireEvent.click(screen.getByRole("button", { name: "보내기" }));
    expect(mockContinueExecution).toHaveBeenCalledTimes(2);
  });
});

// 보낸 명령이 실패하면 서버의 입력 대기는 보내기 전과 내용이 같다. 폼은 실패를 알았을 때 바로 다시 띄우고
// (CLE-T-RVMRYB, CLE-EXEC-PREVIEW-STORE 「그래프 Form 노드의 폼」) 버튼은 다음 폴링 응답이 다시 띄운다
// (CLE-T-D03HBD, CLE-EXEC-RUN-SYNC 「실행 이벤트와 명령」). 성공한 뒤에 같은 응답이 한 번 더 와도 이미 낸 폼을 다시
// 띄우지 않는다.
describe("ExecutionDetailPage - 명령을 보낸 뒤 내용이 같은 폴링 응답", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // `Date` 도 가짜로 둔다. 폴링 응답마다 다른 받은 시각(`dataUpdatedAt`)이 필요하다.
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "Date",
      ],
    });
    useExecutionStore.getState().reset();
    mockGetByWorkflow.mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 100, totalItems: 0, totalPages: 0 },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    isConnectedMock.mockReturnValue(true);
  });

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  /** 서버에 저장된 입력 대기. 부를 때마다 내용이 같은 새 객체를 준다. */
  function makeStoredWait(
    interactionType: "form" | "buttons",
    config: Record<string, unknown>,
  ) {
    const exec = makeWaitingExecution(interactionType);
    return {
      ...exec,
      nodeExecutions: [
        {
          ...exec.nodeExecutions[0],
          outputData: {
            config,
            output: null,
            status: "waiting_for_input",
            meta: { interactionType },
          },
        },
      ],
    };
  }

  const makeStoredFormWait = () =>
    makeStoredWait("form", {
      title: "Approval",
      fields: [{ name: "comment", type: "text", label: "Comment" }],
    });

  const makeStoredButtonWait = () =>
    makeStoredWait("buttons", {
      buttons: [{ id: "btn-a", label: "Option A", type: "port" }],
    });

  const enqueueFailed = {
    response: {
      status: 503,
      data: { error: { code: "EXECUTION_ENQUEUE_FAILED" } },
    },
  };

  const submitButton = () => screen.queryByRole("button", { name: "Submit" });
  const optionButton = () => screen.queryByRole("button", { name: "Option A" });

  /** 페이지를 열고, 보내기 전에 같은 응답을 여러 번 받아 둔다. */
  async function openWaiting(makeExecution: () => unknown) {
    mockGetById.mockImplementation(async () => makeExecution());
    const page = await renderPage();
    await advance(0);
    await advance(EXECUTION_POLL_INTERVAL_MS * 2);
    return page;
  }

  /** 폴링 응답을 하나 더 받아 화면에 넘긴다. */
  async function pollOnce() {
    const before = mockGetById.mock.calls.length;
    await advance(EXECUTION_POLL_INTERVAL_MS);
    expect(mockGetById).toHaveBeenCalledTimes(before + 1);
    // React Query 는 받은 응답을 다음 타이머에서 화면에 알린다. 그 타이머까지 돌려야 응답이 반영된 뒤를 본다.
    await advance(1);
  }

  const commentInput = () => screen.getByLabelText("Comment");

  it("REST 제출이 503 으로 실패하면 적은 값과 함께 폼을 바로 다시 띄우고, 바로 다시 내서 성공하면 띄우지 않는다", async () => {
    isConnectedMock.mockReturnValue(false);
    mockContinueExecution
      .mockRejectedValueOnce(enqueueFailed)
      .mockResolvedValueOnce(undefined);
    await openWaiting(makeStoredFormWait);

    fireEvent.change(commentInput(), { target: { value: "문 앞에 두세요" } });
    fireEvent.click(submitButton()!);
    expect(submitButton()).toBeNull();
    await advance(0);

    // 다음 폴링 응답을 기다리지 않는다.
    expect(commentInput()).toHaveValue("문 앞에 두세요");
    expect(useExecutionStore.getState().status).toBe("waiting_for_input");

    fireEvent.click(submitButton()!);
    await advance(0);
    expect(mockContinueExecution).toHaveBeenCalledTimes(2);
    expect(mockContinueExecution).toHaveBeenLastCalledWith("exec-w", {
      comment: "문 앞에 두세요",
    });

    // 앞선 실패가 재반영을 남기지 않는다. 성공한 제출 뒤의 같은 응답은 폼을 띄우지 않는다.
    await pollOnce();
    expect(submitButton()).toBeNull();
    expect(useExecutionStore.getState().status).toBe("running");
  });

  it("되살린 폼에 이어 적은 값은 같은 응답이 다시 와도 남는다", async () => {
    isConnectedMock.mockReturnValue(true);
    await openWaiting(makeStoredFormWait);
    fireEvent.change(commentInput(), { target: { value: "문 앞" } });
    fireEvent.click(submitButton()!);
    const [, listener] = onceMock.mock.lastCall!;
    act(() => listener({ success: false }));
    fireEvent.change(commentInput(), { target: { value: "문 앞에 두세요" } });

    await pollOnce();
    await pollOnce();

    expect(commentInput()).toHaveValue("문 앞에 두세요");
  });

  it("400 응답의 필드별 문구를 되살린 폼의 그 필드에 보인다", async () => {
    isConnectedMock.mockReturnValue(false);
    const headers = { headers: new AxiosHeaders() };
    mockContinueExecution.mockRejectedValueOnce(
      new AxiosError("Request failed", "ERR_BAD_REQUEST", headers, {}, {
        status: 400,
        statusText: "",
        headers: {},
        config: headers,
        data: {
          error: {
            code: "VALIDATION_ERROR",
            message: "필수 입력 항목입니다.",
            details: [
              {
                field: "comment",
                message: "필수 입력 항목입니다.",
                code: "INVALID_FIELD",
              },
            ],
          },
        },
      }),
    );
    await openWaiting(makeStoredFormWait);

    fireEvent.click(submitButton()!);
    await advance(0);

    expect(screen.getByText("필수 입력 항목입니다.")).toBeInTheDocument();
    fireEvent.change(commentInput(), { target: { value: "확인" } });
    expect(screen.queryByText("필수 입력 항목입니다.")).toBeNull();
  });

  it("제출이 성공한 뒤에는 같은 대기 응답이 다시 와도 폼을 띄우지 않는다", async () => {
    isConnectedMock.mockReturnValue(true);
    await openWaiting(makeStoredFormWait);

    fireEvent.click(submitButton()!);
    const [event, listener] = onceMock.mock.lastCall!;
    expect(event).toBe("execution.form_submitted");
    act(() => listener({ success: true }));

    await pollOnce();
    await pollOnce();

    expect(submitButton()).toBeNull();
    expect(useExecutionStore.getState().status).toBe("running");
  });

  it("버튼 명령의 WS ack 가 실패하면 다음 응답이 버튼을 다시 띄운다", async () => {
    isConnectedMock.mockReturnValue(true);
    await openWaiting(makeStoredButtonWait);

    fireEvent.click(optionButton()!);
    expect(optionButton()).toBeNull();
    // ack 를 받기 전의 같은 응답은 버튼을 띄우지 않는다.
    await pollOnce();
    expect(optionButton()).toBeNull();

    const [event, listener] = onceMock.mock.lastCall!;
    expect(event).toBe("execution.click_button.ack");
    act(() => listener({ success: false }));
    await pollOnce();

    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
    fireEvent.click(optionButton()!);
    expect(emitMock).toHaveBeenCalledTimes(2);
  });

  it("지금 실행의 버튼 명령이 실패한 뒤 앞서 본 실행의 실패 ack 가 늦게 와도 버튼을 다시 띄운다", async () => {
    isConnectedMock.mockReturnValue(true);
    const page = await openWaiting(makeStoredButtonWait);
    fireEvent.click(optionButton()!);
    const [, failPreviousButton] = onceMock.mock.lastCall!;

    await page.openExecution("exec-v");
    await advance(0);
    fireEvent.click(optionButton()!);
    const [, failCurrentButton] = onceMock.mock.lastCall!;
    act(() => failCurrentButton({ success: false }));
    act(() => failPreviousButton({ success: false }));
    await pollOnce();

    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
    expect(optionButton()).not.toBeNull();
  });

  it("앞서 본 실행의 실패 ack 가 늦게 와도 지금 실행의 버튼을 다시 띄우지 않는다", async () => {
    isConnectedMock.mockReturnValue(true);
    const page = await openWaiting(makeStoredFormWait);
    fireEvent.click(submitButton()!);
    const [event, failPreviousForm] = onceMock.mock.lastCall!;
    expect(event).toBe("execution.form_submitted");

    mockGetById.mockImplementation(async () => makeStoredButtonWait());
    await page.openExecution("exec-v");
    await advance(0);
    expect(mockGetById).toHaveBeenLastCalledWith("exec-v");
    fireEvent.click(optionButton()!);
    act(() => failPreviousForm({ success: false }));
    await pollOnce();

    expect(optionButton()).toBeNull();
    expect(useExecutionStore.getState().status).toBe("running");
  });
});

// CLE-T-99QHNG — 실행 상세 화면도 REST 로 받은 cancelled 노드를 종료 상태로 그린다
// (CLE-EXEC-RUN-DRAWER 「결과 상세 탭」 · 「라이프사이클 · 노드 취소」).
describe("ExecutionDetailPage - cancelled 노드", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useExecutionStore.getState().reset();
    mockGetByWorkflow.mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 100, totalItems: 0, totalPages: 0 },
    });
  });

  it("노드 목록은 Ban 아이콘을, 결과 상세는 Cancelled 배지와 입력 · 출력 탭을 보여 준다", async () => {
    const exec = makeCompletedExecution("http_request");
    mockGetById.mockResolvedValue({
      ...exec,
      status: "cancelled",
      nodeExecutions: [
        { ...exec.nodeExecutions[0], status: "cancelled", outputData: null },
      ],
    });
    await renderPage();

    const nodeBtn = await screen.findByText("Fetch");
    expect(
      nodeBtn.closest("button")?.querySelector(".lucide-ban"),
    ).not.toBeNull();

    fireEvent.click(nodeBtn);
    expect(await screen.findByText("Cancelled")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "입력" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "출력" })).toBeInTheDocument();
  });
});
