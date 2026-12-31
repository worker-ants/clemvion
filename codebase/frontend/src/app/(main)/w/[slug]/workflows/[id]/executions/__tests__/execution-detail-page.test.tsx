import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, fireEvent, act, waitFor } from "@testing-library/react";
import { Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useAuthStore } from "@/lib/stores/auth-store";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import {
  selectAwaitingLastTurnRetry,
  useExecutionStore,
} from "@/lib/stores/execution-store";
import { ERROR_KO } from "@/lib/i18n/backend-labels";

const mockPush = vi.fn();
vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: mockPush, back: vi.fn() }),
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
const mockGetChain = vi.fn();
const mockStop = vi.fn();

vi.mock("@/lib/api/executions", () => ({
  executionsApi: {
    getById: (...args: unknown[]) => mockGetById(...args),
    getByWorkflow: (...args: unknown[]) => mockGetByWorkflow(...args),
    getChain: (...args: unknown[]) => mockGetChain(...args),
    stop: (...args: unknown[]) => mockStop(...args),
  },
}));

vi.mock("@/lib/node-definitions", () => ({
  getNodeDefinition: () => undefined,
  loadNodeDefinitions: vi.fn().mockResolvedValue(undefined),
  getCategoryColor: () => "#6B7280",
}));

import ExecutionDetailPage from "../[executionId]/page";

function makeExecution(overrides: Record<string, unknown> = {}) {
  return {
    id: "exec-1",
    workflowId: "wf-1",
    status: "completed",
    startedAt: "2024-01-15T14:02:30Z",
    finishedAt: "2024-01-15T14:02:33Z",
    durationMs: 3200,
    activeRunningMs: 1640,
    inputData: { key: "value" },
    outputData: { result: "success" },
    error: null,
    nodeExecutions: [
      {
        id: "ne-1",
        executionId: "exec-1",
        nodeId: "n1",
        status: "completed",
        startedAt: "2024-01-15T14:02:30Z",
        finishedAt: "2024-01-15T14:02:31Z",
        durationMs: 800,
        inputData: { input: "data" },
        outputData: { output: "result" },
        error: null,
        retryCount: 0,
        node: { id: "n1", type: "transform", label: "Data Transform" },
      },
      {
        id: "ne-2",
        executionId: "exec-1",
        nodeId: "n2",
        status: "completed",
        startedAt: "2024-01-15T14:02:31Z",
        finishedAt: "2024-01-15T14:02:33Z",
        durationMs: 2400,
        inputData: { from: "transform" },
        outputData: { final: "data" },
        error: null,
        retryCount: 0,
        node: { id: "n2", type: "http_request", label: "API Call" },
      },
    ],
    ...overrides,
  };
}

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>
        <Suspense fallback={<div>Loading...</div>}>{children}</Suspense>
      </QueryClientProvider>
    );
  };
}

function setupAuth(
  role: "owner" | "admin" | "editor" | "viewer" | null,
  userId = "user-me",
) {
  useAuthStore.setState({
    user: userId
      ? {
          id: userId,
          email: "me@test.dev",
          name: "Me",
          locale: "en",
          theme: "light",
          twoFactorEnabled: false,
        }
      : null,
    isAuthenticated: !!userId,
    isLoading: false,
  });
  useWorkspaceStore.setState({
    workspaces: role
      ? [{ id: "ws-1", name: "WS", type: "team", slug: "ws", role }]
      : [],
    currentWorkspaceId: role ? "ws-1" : null,
    loaded: true,
  });
}

async function renderPage(executionId = "exec-1") {
  // Create fresh wrapper per render to avoid query cache from previous tests
  const wrapper = createWrapper();
  await act(async () => {
    render(
      <ExecutionDetailPage
        params={Promise.resolve({ id: "wf-1", executionId })}
      />,
      { wrapper },
    );
  });
}

describe("ExecutionDetailPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setupAuth("editor");
    const exec = makeExecution({ executedBy: "user-me" });
    mockGetById.mockResolvedValue(exec);
    mockGetByWorkflow.mockResolvedValue({
      data: [exec],
      pagination: { page: 1, limit: 100, totalItems: 1, totalPages: 1 },
    });
    mockGetChain.mockResolvedValue([]);
  });

  it("renders execution summary card with status", async () => {
    await renderPage();
    expect(await screen.findByText("Completed")).toBeDefined();
  });

  /** 요약 카드에서 라벨 바로 다음 값 칸의 글자를 읽는다. */
  async function summaryValue(label: string): Promise<string | null> {
    const labels = await screen.findAllByText(label);
    const summaryLabel = labels.find(
      (el) => el.tagName === "SPAN" && el.nextElementSibling?.tagName === "P",
    );
    return summaryLabel?.nextElementSibling?.textContent ?? null;
  }

  it("요약 카드는 실행 시간(activeRunningMs)과 전체 경과(durationMs)를 함께 보인다", async () => {
    await renderPage();
    expect(await summaryValue("Duration")).toBe("1.6s");
    expect(await summaryValue("Total elapsed")).toBe("3.2s");
  });

  it("실행 시간이 측정되지 않았으면(null) 실행 시간은 —, 전체 경과는 값 그대로 보인다", async () => {
    mockGetById.mockResolvedValue(
      makeExecution({ executedBy: "user-me", activeRunningMs: null, durationMs: 5000 }),
    );
    await renderPage();
    expect(await summaryValue("Duration")).toBe("\u2014");
    expect(await summaryValue("Total elapsed")).toBe("5s");
  });

  // CLE-T-2AZ9KB — 실행 중지(CLE-EXEC-RUN-START 「실행 중지」).
  describe("중지 버튼", () => {
    const RETRYING = { status: "failed", finishedAt: null };
    const stopButton = () => screen.queryByRole("button", { name: "Stop" });

    it.each([
      { status: "pending", finishedAt: null },
      { status: "running", finishedAt: null },
      { status: "waiting_for_input", finishedAt: null },
      RETRYING,
    ])("편집자에게 $status(종료 시각 없음) 실행의 중지 버튼을 보인다", async (state) => {
      mockGetById.mockResolvedValue(makeExecution(state));
      await renderPage();
      await screen.findByText("Data Transform");
      expect(stopButton()).toBeInTheDocument();
    });

    it.each(["completed", "failed", "cancelled"])(
      "끝난 실행(%s)에는 보이지 않는다",
      async (status) => {
        mockGetById.mockResolvedValue(makeExecution({ status }));
        await renderPage();
        await screen.findByText("Data Transform");
        expect(stopButton()).not.toBeInTheDocument();
      },
    );

    it("뷰어에게는 보이지 않는다", async () => {
      setupAuth("viewer");
      mockGetById.mockResolvedValue(makeExecution(RETRYING));
      await renderPage();
      await screen.findByText("Data Transform");
      expect(stopButton()).not.toBeInTheDocument();
    });

    it("누르면 실행을 중지하고 상태를 바로 다시 받는다", async () => {
      mockGetById.mockResolvedValue(makeExecution(RETRYING));
      mockStop.mockResolvedValue({ id: "exec-1", status: "cancelled" });
      await renderPage();
      await screen.findByText("Data Transform");
      mockGetById.mockClear();
      mockGetById.mockResolvedValue(makeExecution({ status: "cancelled" }));

      fireEvent.click(stopButton()!);
      await waitFor(() => expect(stopButton()).not.toBeInTheDocument());
      expect(mockStop).toHaveBeenCalledWith("exec-1");
      expect(mockGetById).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Cancelled")).toBeInTheDocument();
    });

    // 받아 둔 응답은 재시도 전의 끝난 실행이라 폴링이 멈춰 있다. 재시도를 알면 다시 받는다.
    it("끝난 실행의 재시도를 알면 버튼을 보이고 폴링을 다시 켠다", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      try {
        mockGetById.mockResolvedValue(makeExecution({ status: "failed" }));
        await renderPage();
        await screen.findByText("Data Transform");
        mockGetById.mockClear();
        await act(() => vi.advanceTimersByTimeAsync(6000));
        expect(mockGetById).not.toHaveBeenCalled();

        mockGetById.mockResolvedValue(makeExecution(RETRYING));
        act(() => useExecutionStore.getState().enterLastTurnRetry());
        expect(stopButton()).toBeInTheDocument();
        await act(() => vi.advanceTimersByTimeAsync(2100));
        expect(mockGetById).toHaveBeenCalledTimes(1);

        // 재시도한 턴이 다시 실패하면 종료 시각이 찬다. 버튼이 사라지고 폴링이 멈춘다.
        mockGetById.mockResolvedValue(
          makeExecution({ status: "failed", finishedAt: "2024-01-15T14:05:00Z" }),
        );
        await act(() => vi.advanceTimersByTimeAsync(2100));
        expect(stopButton()).not.toBeInTheDocument();
        expect(selectAwaitingLastTurnRetry(useExecutionStore.getState())).toBe(
          false,
        );
        mockGetById.mockClear();
        await act(() => vi.advanceTimersByTimeAsync(6000));
        expect(mockGetById).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it("renders node count summary", async () => {
    await renderPage();
    expect(await screen.findByText(/2\/2 completed/)).toBeDefined();
  });

  it("renders node list with names", async () => {
    await renderPage();
    expect(await screen.findByText("Data Transform")).toBeDefined();
    expect(screen.getByText("API Call")).toBeDefined();
  });

  it("shows placeholder when no node is selected", async () => {
    await renderPage();
    await screen.findByText("Data Transform");
    expect(screen.getByText("Select a node to view details")).toBeDefined();
  });

  it("shows node detail when clicking a node", async () => {
    await renderPage();
    await screen.findByText("Data Transform");

    const buttons = screen.getAllByRole("button");
    const transformButton = buttons.find(
      (btn) => btn.textContent?.includes("Data Transform"),
    );
    if (transformButton) fireEvent.click(transformButton);

    expect(screen.getByText("transform")).toBeDefined();
  });

  it("navigates to execution list on back button click", async () => {
    await renderPage();
    await screen.findByText("Completed");

    const buttons = screen.getAllByRole("button");
    fireEvent.click(buttons[0]);

    expect(mockPush).toHaveBeenCalledWith("/w/ws/workflows/wf-1/executions");
  });
});

describe("ExecutionDetailPage - Failed Execution", () => {
  it("renders error message for failed execution", async () => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    const failedExec = makeExecution({
      status: "failed",
      error: { message: "Connection timeout" },
      nodeExecutions: [
        {
          id: "ne-1",
          executionId: "exec-1",
          nodeId: "n1",
          status: "completed",
          startedAt: "2024-01-15T14:02:30Z",
          finishedAt: "2024-01-15T14:02:31Z",
          durationMs: 800,
          inputData: {},
          outputData: {},
          error: null,
          retryCount: 0,
          node: { id: "n1", type: "transform", label: "Data Transform" },
        },
        {
          id: "ne-2",
          executionId: "exec-1",
          nodeId: "n2",
          status: "failed",
          startedAt: "2024-01-15T14:02:31Z",
          finishedAt: "2024-01-15T14:02:33Z",
          durationMs: 1000,
          inputData: {},
          outputData: null,
          error: { message: "Connection timeout" },
          retryCount: 0,
          node: { id: "n2", type: "http_request", label: "API Call" },
        },
      ],
    });
    setupAuth("editor");
    mockGetById.mockResolvedValue(failedExec);
    mockGetByWorkflow.mockResolvedValue({
      data: [failedExec],
      pagination: { page: 1, limit: 100, totalItems: 1, totalPages: 1 },
    });
    mockGetChain.mockResolvedValue([]);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>
        <Suspense fallback={<div>Loading...</div>}>{children}</Suspense>
      </QueryClientProvider>
    );

    await act(async () => {
      render(
        <ExecutionDetailPage
          params={Promise.resolve({ id: "wf-1", executionId: "exec-fail" })}
        />,
        { wrapper },
      );
    });

    expect(await screen.findByText("Failed")).toBeDefined();
    expect(screen.getAllByText(/Connection timeout/).length).toBeGreaterThanOrEqual(1);
  });
});

// 실행 에러와 노드 에러는 한국어 로케일에서 에러 코드로 고른 한국어 문구를 보인다(CLE-UI-I18N-BACKEND 규칙 5).
describe("ExecutionDetailPage - 에러 문구", () => {
  const TIME_LIMIT = {
    code: "EXECUTION_TIME_LIMIT_EXCEEDED",
    message: "Execution active-running time limit exceeded.",
  };

  afterEach(() => {
    useLocaleStore.setState({ locale: "en" });
  });

  async function renderFailed(
    locale: "ko" | "en",
    executionError: { code?: string; message: string },
    node: { error: { code?: string; message: string }; outputData: unknown },
  ) {
    vi.clearAllMocks();
    setupAuth("editor");
    useLocaleStore.setState({ locale });
    const exec = makeExecution({
      status: "failed",
      executedBy: "user-me",
      error: executionError,
      nodeExecutions: [
        {
          id: "ne-1",
          executionId: "exec-1",
          nodeId: "n1",
          status: "failed",
          startedAt: "2024-01-15T14:02:30Z",
          finishedAt: "2024-01-15T14:02:31Z",
          durationMs: 800,
          inputData: {},
          retryCount: 0,
          node: { id: "n1", type: "code", label: "My Code" },
          ...node,
        },
      ],
    });
    mockGetById.mockResolvedValue(exec);
    mockGetByWorkflow.mockResolvedValue({
      data: [exec],
      pagination: { page: 1, limit: 100, totalItems: 1, totalPages: 1 },
    });
    mockGetChain.mockResolvedValue([]);
    await renderPage();
    await screen.findByText("My Code");
  }

  it("요약 카드: 한국어 로케일이면 실행 에러를 한국어 문구로 보인다", async () => {
    await renderFailed("ko", TIME_LIMIT, { error: TIME_LIMIT, outputData: null });
    expect(
      screen.getByText(ERROR_KO.EXECUTION_TIME_LIMIT_EXCEEDED, { exact: false }),
    ).toBeDefined();
    expect(screen.queryByText(TIME_LIMIT.message, { exact: false })).toBeNull();
  });

  it.each([
    ["영어 로케일", "en", TIME_LIMIT],
    ["매핑이 없는 코드", "ko", { code: "UNMAPPED_TEST_CODE", message: TIME_LIMIT.message }],
    ["코드가 없는 에러", "ko", { message: TIME_LIMIT.message }],
  ] as const)("요약 카드: %s 이면 영문 메시지를 보인다", async (_name, locale, error) => {
    await renderFailed(locale, error, { error: TIME_LIMIT, outputData: null });
    expect(screen.getByText(TIME_LIMIT.message, { exact: false })).toBeDefined();
  });

  it.each([
    [
      "행의 error.code",
      { error: { code: "CODE_EXECUTION_FAILED", message: "boom" }, outputData: null },
    ],
    [
      "출력의 output.error.code",
      {
        error: { message: "boom" },
        outputData: {
          output: { error: { code: "CODE_EXECUTION_FAILED", message: "boom" } },
        },
      },
    ],
  ])("노드 결과의 오류 탭: %s 로 한국어 문구를 고른다", async (_name, node) => {
    await renderFailed("ko", { message: "stopped" }, node);
    fireEvent.click(screen.getByText("My Code"));
    expect(
      await screen.findByText(JSON.stringify(ERROR_KO.CODE_EXECUTION_FAILED)),
    ).toBeDefined();
  });
});

describe("ExecutionDetailPage - prev/next navigation (slug-aware)", () => {
  // 리스트를 started_at desc(최신 우선)로 두고, 가운데 실행(exec-1)을 본다.
  // prev = 더 오래된(index+1) = exec-old, next = 더 최신(index-1) = exec-new.
  // 이 두 사이트는 PR #865 에서 slug 를 빠뜨린 bare-push latent 버그였다.
  const list = [
    makeExecution({ id: "exec-new", executedBy: "user-me" }),
    makeExecution({ id: "exec-1", executedBy: "user-me" }),
    makeExecution({ id: "exec-old", executedBy: "user-me" }),
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setupAuth("editor"); // workspace-store 에 slug "ws" 시딩
    mockGetById.mockResolvedValue(list[1]);
    mockGetByWorkflow.mockResolvedValue({
      data: list,
      pagination: { page: 1, limit: 100, totalItems: 3, totalPages: 1 },
    });
    mockGetChain.mockResolvedValue([]);
  });

  it("Prev → 더 오래된 실행으로 slug 경로 이동", async () => {
    await renderPage("exec-1");
    await screen.findByText("Completed");
    const prev = screen.getByRole("button", { name: "Prev" });
    await waitFor(() => expect(prev).not.toBeDisabled());
    fireEvent.click(prev);
    expect(mockPush).toHaveBeenCalledWith(
      "/w/ws/workflows/wf-1/executions/exec-old",
    );
  });

  it("Next → 더 최신 실행으로 slug 경로 이동", async () => {
    await renderPage("exec-1");
    await screen.findByText("Completed");
    const next = screen.getByRole("button", { name: "Next" });
    await waitFor(() => expect(next).not.toBeDisabled());
    fireEvent.click(next);
    expect(mockPush).toHaveBeenCalledWith(
      "/w/ws/workflows/wf-1/executions/exec-new",
    );
  });
});

describe("ExecutionDetailPage - Re-run entry point (spec §10.1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    mockGetByWorkflow.mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 100, totalItems: 0, totalPages: 0 },
    });
    mockGetChain.mockResolvedValue([]);
  });

  function rerunButton(): HTMLButtonElement | undefined {
    return screen
      .getAllByRole("button")
      .find((b) => b.textContent?.includes("Re-run")) as
      | HTMLButtonElement
      | undefined;
  }

  it("editor + 본인 실행이면 Re-run 버튼이 enabled", async () => {
    setupAuth("editor", "user-me");
    mockGetById.mockResolvedValue(
      makeExecution({ executedBy: "user-me" }),
    );
    await renderPage();
    await screen.findByText("Completed");
    const btn = rerunButton();
    expect(btn).toBeDefined();
    expect(btn).not.toBeDisabled();
  });

  it("viewer 면 Re-run 버튼이 disabled", async () => {
    setupAuth("viewer", "user-me");
    mockGetById.mockResolvedValue(
      makeExecution({ executedBy: "user-me" }),
    );
    await renderPage();
    await screen.findByText("Completed");
    const btn = rerunButton();
    expect(btn).toBeDefined();
    expect(btn).toBeDisabled();
  });

  it("editor 인데 타인 실행이면 Re-run 버튼이 disabled", async () => {
    setupAuth("editor", "user-me");
    mockGetById.mockResolvedValue(
      makeExecution({ executedBy: "user-other" }),
    );
    await renderPage();
    await screen.findByText("Completed");
    expect(rerunButton()).toBeDisabled();
  });

  /** root 실행과 그 dry-run 재실행(본 실행 exec-1)으로 이뤄진 길이 2 chain. */
  function mockRerunChain(executedBy: string) {
    const root = {
      id: "exec-root",
      workflowId: "wf-1",
      status: "completed",
      triggerSource: "manual",
      triggerLabel: null,
      startedAt: "2024-01-15T14:00:00Z",
      finishedAt: "2024-01-15T14:00:03Z",
      durationMs: 3000,
      recursionDepth: 0,
      executionPath: [],
      reRunOf: null,
      chainId: "exec-root",
      dryRun: false,
    };
    const me = {
      ...root,
      id: "exec-1",
      startedAt: "2024-01-15T14:05:00Z",
      reRunOf: "exec-root",
      dryRun: true,
    };
    mockGetById.mockResolvedValue(
      makeExecution({
        executedBy,
        reRunOf: "exec-root",
        chainId: "exec-root",
        dryRun: true,
      }),
    );
    mockGetChain.mockResolvedValue([root, me]);
  }

  it("reRunOf 가 있으면 chain badge 와 원본 링크를 표시", async () => {
    setupAuth("editor", "user-me");
    mockRerunChain("user-me");
    await renderPage();
    await screen.findByText("Completed");
    // "#1-th re-run" (root 제외, 재실행 목록 1번째) + dry-run suffix
    expect(await screen.findByText(/#1-th re-run/)).toBeDefined();
    expect(screen.getByText("#exec-root")).toBeDefined();
    // chain 길이 2 → View chain 드롭다운
    expect(screen.getByText(/View chain \(2\)/)).toBeDefined();
  });

  // chain 조회는 Viewer 도 쓴다(백엔드 200). 재실행만 Editor 이상이라 버튼이 꺼진다.
  it("viewer 는 타인 실행에서도 chain badge · View chain 을 보고 Re-run 은 disabled", async () => {
    setupAuth("viewer", "user-me");
    mockRerunChain("user-other");
    await renderPage();
    await screen.findByText("Completed");
    expect(await screen.findByText(/#1-th re-run/)).toBeDefined();
    expect(screen.getByText(/View chain \(2\)/)).toBeDefined();
    expect(rerunButton()).toBeDisabled();
  });
});
