import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BackgroundRunSection } from "../background-run-section";
import * as api from "@/lib/api/executions";
import { ERROR_KO } from "@/lib/i18n/backend-labels";
import { useLocaleStore } from "@/lib/stores/locale-store";

// useBackgroundRun depends on WS client; mock the module so subscribe/unsubscribe
// becomes no-op and we focus on rendering behavior.
vi.mock("@/lib/websocket/ws-client", () => ({
  getWsClient: () => ({
    isConnected: () => true,
    connect: () => {},
    waitForConnect: () => Promise.resolve(),
    on: () => {},
    off: () => {},
    subscribe: () => {},
    unsubscribe: () => {},
  }),
}));

vi.mock("@/lib/api/client", () => ({
  ensureFreshAccessToken: () => Promise.resolve("tok"),
  getAccessToken: () => "tok",
  apiClient: { get: vi.fn() },
}));

const renderWithClient = (ui: React.ReactElement) => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
};

describe("BackgroundRunSection", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders nothing when backgroundRunId is null (legacy NodeExecution)", () => {
    const { container } = renderWithClient(
      <BackgroundRunSection executionId="exec-1" backgroundRunId={null} />,
    );
    expect(container.firstChild).toBeNull();
  });

  it("renders header, status, and body node list when API returns data", async () => {
    vi.spyOn(api.backgroundRunsApi, "getById").mockResolvedValue({
      backgroundRunId: "bg-1",
      executionId: "exec-1",
      parentNodeExecutionId: "p-1",
      status: "completed",
      startedAt: "2026-05-15T05:04:37.123Z",
      completedAt: "2026-05-15T05:04:50.000Z",
      durationMs: 12877,
      nodeExecutions: {
        data: [
          {
            id: "ne-a",
            executionId: "exec-1",
            nodeId: "node-A",
            parentNodeExecutionId: "p-1",
            status: "completed",
            startedAt: "2026-05-15T05:04:38.000Z",
            finishedAt: "2026-05-15T05:04:39.000Z",
            durationMs: 1000,
            inputData: null,
            outputData: null,
            error: null,
          },
        ],
        nextCursor: null,
        hasMore: false,
      },
      notifications: [],
    });

    renderWithClient(
      <BackgroundRunSection executionId="exec-1" backgroundRunId="bg-1" />,
    );

    await waitFor(() => {
      expect(screen.getByText("완료")).toBeInTheDocument();
    });
    expect(screen.getByText(/Run ID: bg-1/)).toBeInTheDocument();
    expect(screen.getByText(/본문 노드/)).toBeInTheDocument();
    expect(screen.getByText("node-A")).toBeInTheDocument();
  });

  describe("노드 행의 사유", () => {
    const REASON =
      'The Background body ended at "문의 폼" because that node needs user input and a Background body cannot wait for it.';
    const row = (
      over: Partial<api.BackgroundRunNodeExecution>,
    ): api.BackgroundRunNodeExecution => ({
      id: "ne-a",
      executionId: "exec-1",
      nodeId: "node-A",
      parentNodeExecutionId: "p-1",
      status: "skipped",
      startedAt: "2026-12-26T05:04:38.000Z",
      finishedAt: "2026-12-26T05:04:39.000Z",
      durationMs: 1000,
      inputData: null,
      outputData: null,
      error: null,
      ...over,
    });
    const renderRow = async (
      over: Partial<api.BackgroundRunNodeExecution>,
    ): Promise<HTMLElement> => {
      vi.spyOn(api.backgroundRunsApi, "getById").mockResolvedValue({
        backgroundRunId: "bg-1",
        executionId: "exec-1",
        parentNodeExecutionId: "p-1",
        status: "completed",
        startedAt: "2026-12-26T05:04:37.123Z",
        completedAt: "2026-12-26T05:04:50.000Z",
        durationMs: 12877,
        nodeExecutions: { data: [row(over)], nextCursor: null, hasMore: false },
        notifications: [],
      });
      renderWithClient(
        <BackgroundRunSection executionId="exec-1" backgroundRunId="bg-1" />,
      );
      return (await screen.findByText("node-A")).closest("li") as HTMLElement;
    };

    beforeEach(() => useLocaleStore.setState({ locale: "ko" }));
    afterEach(() => useLocaleStore.setState({ locale: "ko" }));

    it.each([
      ["ko", ERROR_KO.BACKGROUND_BODY_INPUT_WAIT],
      ["en", REASON],
    ] as const)(
      "입력을 기다려야 해서 끝난 노드의 사유를 %s 문구로 빨간색 없이 보인다",
      async (locale, expected) => {
        useLocaleStore.setState({ locale });
        const li = await renderRow({
          error: { code: "BACKGROUND_BODY_INPUT_WAIT", message: REASON },
        });
        expect(li).toHaveTextContent(expected);
        // 멈춘 노드의 이름은 원문에만 있다. 원문은 한 번만 보인다.
        expect(li.textContent?.split(REASON)).toHaveLength(2);
        expect(li.outerHTML).not.toMatch(/red-/);
      },
    );

    it("실패한 노드에는 한국어 문구만 보인다. 원문은 오류 탭에 있다", async () => {
      const li = await renderRow({
        status: "failed",
        error: { code: "HTTP_BLOCKED", message: "timeout of 100ms exceeded" },
      });
      expect(li).toHaveTextContent(ERROR_KO.HTTP_BLOCKED);
      expect(li).not.toHaveTextContent("timeout of 100ms exceeded");
    });

    it("실패한 노드의 에러 문구는 빨간색으로 보인다", async () => {
      const li = await renderRow({
        status: "failed",
        error: { message: "Send email failed" },
      });
      expect(screen.getByText("Send email failed")).toHaveClass("text-red-700");
      expect(li).toHaveClass("border-red-200");
    });

    it.each([
      ["error 가 없는 행", null],
      ["message 가 문자열이 아닌 행", { message: { nested: true } }],
    ])("%s에는 사유 줄이 없다", async (_name, error) => {
      const li = await renderRow({ error });
      expect(li.querySelector("p")).toBeNull();
    });
  });

  it("renders a 'more' hint when hasMore is true", async () => {
    vi.spyOn(api.backgroundRunsApi, "getById").mockResolvedValue({
      backgroundRunId: "bg-1",
      executionId: "exec-1",
      parentNodeExecutionId: "p-1",
      status: "running",
      startedAt: "2026-05-15T05:04:37.123Z",
      completedAt: null,
      durationMs: null,
      nodeExecutions: {
        data: [
          {
            id: "ne-a",
            executionId: "exec-1",
            nodeId: "node-A",
            parentNodeExecutionId: "p-1",
            status: "running",
            startedAt: "2026-05-15T05:04:38.000Z",
            finishedAt: null,
            durationMs: null,
            inputData: null,
            outputData: null,
            error: null,
          },
        ],
        nextCursor: "opaque",
        hasMore: true,
      },
      notifications: [],
    });

    renderWithClient(
      <BackgroundRunSection executionId="exec-1" backgroundRunId="bg-1" />,
    );

    await waitFor(() => {
      expect(screen.getByText(/본문 노드가 더 있어요/)).toBeInTheDocument();
    });
  });

  it("shows an error message when the API call fails", async () => {
    vi.spyOn(api.backgroundRunsApi, "getById").mockRejectedValue(
      new Error("boom"),
    );

    renderWithClient(
      <BackgroundRunSection executionId="exec-1" backgroundRunId="bg-1" />,
    );

    await waitFor(() => {
      expect(
        screen.getByText(/본문 실행 정보를 가져오지 못했어요/),
      ).toBeInTheDocument();
    });
  });

  it("renders notifications when present", async () => {
    vi.spyOn(api.backgroundRunsApi, "getById").mockResolvedValue({
      backgroundRunId: "bg-1",
      executionId: "exec-1",
      parentNodeExecutionId: "p-1",
      status: "failed",
      startedAt: "2026-05-15T05:04:37.123Z",
      completedAt: "2026-05-15T05:04:40.000Z",
      durationMs: 2877,
      nodeExecutions: { data: [], nextCursor: null, hasMore: false },
      notifications: [
        {
          id: "n1",
          type: "background_failed",
          title: "Background 본문 실패",
          message: "Send email failed",
          channel: "in_app",
          createdAt: "2026-05-15T05:04:40.000Z",
        },
      ],
    });

    renderWithClient(
      <BackgroundRunSection executionId="exec-1" backgroundRunId="bg-1" />,
    );

    await waitFor(() => {
      expect(screen.getByText("Send email failed")).toBeInTheDocument();
    });
    expect(screen.getByText(/알림 \(1\)/)).toBeInTheDocument();
  });
});
