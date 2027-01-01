import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  render,
  screen,
  act,
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocaleStore } from "@/lib/stores/locale-store";

const apiGetMock = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

const { toastError, downloadBlobMock } = vi.hoisted(() => ({
  toastError: vi.fn(),
  downloadBlobMock: vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("@/lib/utils/download-blob", () => ({
  downloadBlob: (...args: unknown[]) => downloadBlobMock(...args),
}));

const nav = vi.hoisted(() => ({ query: "" }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/team/statistics",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(nav.query),
  useParams: () => ({ slug: "team" }),
}));

// recharts ResponsiveContainer relies on layout measurement unavailable in jsdom;
// stub the chart primitives so the page renders without a real chart canvas.
vi.mock("recharts", () => {
  const Passthrough = ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  );
  return {
    ResponsiveContainer: Passthrough,
    BarChart: Passthrough,
    Bar: ({ name, stackId }: { name?: string; stackId?: string }) => (
      <span data-testid={stackId ? "stacked-bar" : "bar"}>{name}</span>
    ),
    XAxis: () => null,
    YAxis: () => null,
    CartesianGrid: () => null,
    // 파이 차트의 툴팁만 `formatter` 를 쓴다. 3건짜리 조각에 올린 것처럼 그 문구를 보인다.
    Tooltip: ({ formatter }: { formatter?: (value: number) => string[] }) =>
      formatter ? <span>{formatter(3)}</span> : null,
    Legend: () => null,
    PieChart: Passthrough,
    Pie: () => null,
    Cell: () => null,
  };
});

import StatisticsPage from "../page";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";

const SUMMARY = {
  totalExecutions: 120,
  successCount: 100,
  failedCount: 15,
  cancelledCount: 5,
  successRate: 83.3,
  avgDurationMs: 1200,
  totalExecutionsChangeRate: 20,
};

/** 지정한 주소만 다르게 답한다. 나머지는 `mockApi` 를 따른다. */
function mockRoute(route: string, respond: () => Promise<unknown>) {
  const base = apiGetMock.getMockImplementation()!;
  apiGetMock.mockImplementation((url: string, ...rest: unknown[]) =>
    url === route ? respond() : base(url, ...rest),
  );
}

function mockApi(summary: Record<string, unknown> = SUMMARY) {
  apiGetMock.mockImplementation((url: string) => {
    if (url === "/workflows") return Promise.resolve({ data: { data: [] } });
    if (url === "/statistics/summary")
      return Promise.resolve({ data: { data: summary } });
    if (url === "/statistics/llm-usage/summary")
      return Promise.resolve({
        data: {
          data: {
            totalPromptTokens: 0,
            totalCompletionTokens: 0,
            totalTokens: 0,
            totalCostUsd: null,
            topProvider: null,
            byModel: [],
          },
        },
      });
    // executions / errors / top-workflows / node-stats
    return Promise.resolve({ data: { data: [] } });
  });
}

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

async function renderPage() {
  await act(async () => {
    render(<StatisticsPage />, { wrapper: createWrapper() });
  });
}

function summaryCalls() {
  return apiGetMock.mock.calls.filter(([url]) => url === "/statistics/summary");
}

describe("StatisticsPage", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    toastError.mockReset();
    downloadBlobMock.mockReset();
    cleanup();
    nav.query = "";
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.setState({ currentWorkspaceId: "ws-1" });
  });

  it("renders the Total Runs change indicator when a change rate is present", async () => {
    mockApi();
    await renderPage();

    await waitFor(() => {
      expect(screen.getByText("120")).toBeInTheDocument();
    });
    // +20% delta vs previous period.
    expect(screen.getByText(/\+20%/)).toBeInTheDocument();
  });

  // 요약의 평균은 완료 실행의 duration_ms(전체 경과) 평균이다. 실행 화면의 「실행 시간」
  // (입력 대기를 뺀 activeRunningMs)과 헷갈리지 않게 「평균 전체 경과」로 부른다(CLE-T-7704WC).
  it.each([
    ["ko", "평균 전체 경과"],
    ["en", "Avg Total Elapsed"],
  ] as const)(
    "labels the average card as total elapsed (%s)",
    async (locale, label) => {
      useLocaleStore.setState({ locale });
      mockApi();
      await renderPage();

      await waitFor(() => {
        expect(screen.getByText(label)).toBeInTheDocument();
      });
      expect(screen.getByText("1.2s")).toBeInTheDocument();
      expect(screen.queryByText("평균 실행 시간")).not.toBeInTheDocument();
      expect(screen.queryByText("Avg Duration")).not.toBeInTheDocument();
    },
  );

  // 근거: NERV `CLE-OBS-STATS` 「지표 정의」. 알림 규칙 `failure_rate` 와 같은 식이다.
  describe("실패율 카드", () => {
    const cardValue = (title: string) =>
      screen.getByRole("heading", { name: title }).parentElement!
        .nextElementSibling!.textContent;

    it.each([
      [
        "취소한 실행은 분모에만 넣는다",
        { totalExecutions: 120, failedCount: 15, cancelledCount: 5 },
        "12.5%",
      ],
      [
        "취소만 있으면 0% 다",
        { totalExecutions: 4, failedCount: 0, cancelledCount: 4 },
        "0.0%",
      ],
      [
        "실행이 없으면 0% 다",
        { totalExecutions: 0, failedCount: 0, cancelledCount: 0 },
        "0.0%",
      ],
    ])("%s", async (_case, counts, expected) => {
      mockApi({ ...SUMMARY, ...counts });
      await renderPage();

      await screen.findByRole("heading", { name: "Failure Rate" });
      expect(cardValue("Failure Rate")).toBe(expected);
    });
  });

  // 근거: NERV `CLE-OBS-STATS` REQ-STATS-009.
  it("실행 추이 차트에 성공 · 실패 · 취소를 쌓는다", async () => {
    mockApi();
    mockRoute("/statistics/executions", () =>
      Promise.resolve({
        data: {
          data: [
            { date: "2027-01-01", total: 7, completed: 4, failed: 2, cancelled: 1 },
          ],
        },
      }),
    );
    await renderPage();

    const bars = await screen.findAllByTestId("stacked-bar");
    expect(bars.map((bar) => bar.textContent)).toEqual([
      "Completed",
      "Failed",
      "Cancelled",
    ]);
  });

  // 노드별 통계의 평균도 node_execution.duration_ms 평균이다. 폼 · 버튼 · AI 멀티턴처럼
  // 입력을 기다린 노드는 재개 때 대기 시간까지 duration_ms 에 들어가므로 「실행 시간」이
  // 아니라 요약과 같은 「전체 경과」로 부른다 (CLE-T-86XM7Z).
  it.each([
    ["ko", "평균 전체 경과", "평균 실행 시간"],
    ["en", "Avg Total Elapsed", "Avg Duration"],
  ] as const)(
    "labels the node stats average column as total elapsed (%s)",
    async (locale, label, oldLabel) => {
      useLocaleStore.setState({ locale });
      mockApi();
      const base = apiGetMock.getMockImplementation()!;
      apiGetMock.mockImplementation((url: string, ...rest: unknown[]) => {
        if (url === "/workflows")
          return Promise.resolve({
            data: { data: [{ id: "wf-1", name: "Flow A" }] },
          });
        if (url === "/statistics/node-stats")
          return Promise.resolve({
            data: {
              data: [
                {
                  nodeId: "n-1",
                  nodeLabel: "Form step",
                  nodeType: "form",
                  executionCount: 3,
                  avgDurationMs: 420,
                  errorRate: 0,
                },
              ],
            },
          });
        return base(url, ...rest);
      });
      await renderPage();

      const allWorkflows = locale === "ko" ? "모든 워크플로우" : "All Workflows";
      fireEvent.click(await screen.findByText(allWorkflows));
      fireEvent.click(await screen.findByText("Flow A"));

      expect(await screen.findByText("Form step")).toBeInTheDocument();
      // 요약 카드와 노드 표 머리가 같은 이름을 쓴다.
      expect(screen.getAllByText(label).length).toBeGreaterThanOrEqual(2);
      expect(screen.queryByText(oldLabel)).not.toBeInTheDocument();
    },
  );

  // 근거: NERV `CLE-OBS-STATS` REQ-STATS-018 · REQ-STATS-019.
  describe("실행 탭의 내보내기", () => {
    const chooseExport = async (label: string) => {
      await renderPage();
      await screen.findByText("120");
      fireEvent.click(screen.getByRole("button", { name: /^export/i }));
      fireEvent.click(await screen.findByText(label));
    };

    it.each([
      ["csv", "Export as CSV"],
      ["json", "Export as JSON"],
    ])("%s 파일을 고른 기간으로 받는다", async (format, label) => {
      mockApi();
      mockRoute("/statistics/export", () => Promise.resolve({ data: "x" }));
      await chooseExport(label);

      await waitFor(() =>
        expect(downloadBlobMock).toHaveBeenCalledWith(
          expect.any(Blob),
          `statistics-7d.${format}`,
        ),
      );
      expect(apiGetMock).toHaveBeenCalledWith("/statistics/export", {
        params: { period: "7d", format },
        responseType: "blob",
      });
      expect(toastError).not.toHaveBeenCalled();
    });

    const typeRange = () => {
      fireEvent.change(screen.getByLabelText(/start date/i), {
        target: { value: "2026-05-01" },
      });
      fireEvent.change(screen.getByLabelText(/end date/i), {
        target: { value: "2026-05-15" },
      });
    };

    it("사용자 지정 기간은 적용한 뒤에만 받는다", async () => {
      mockApi();
      mockRoute("/statistics/export", () => Promise.resolve({ data: "x" }));
      await renderPage();
      await screen.findByText("120");
      const exportButton = () => screen.getByRole("button", { name: /^export/i });

      fireEvent.click(screen.getByRole("button", { name: /^custom$/i }));
      expect(exportButton()).toBeDisabled();
      // 꺼진 버튼은 `pointer-events: none` 이라 브라우저에서는 감싼 요소가 클릭을 받는다.
      fireEvent.click(exportButton().parentElement!);
      expect(screen.queryByText("Export as CSV")).not.toBeInTheDocument();

      typeRange();
      // 날짜를 넣기만 하고 적용하지 않았으면 아직 꺼져 있다.
      expect(exportButton()).toBeDisabled();

      fireEvent.click(screen.getByRole("button", { name: /apply/i }));
      fireEvent.click(exportButton());
      fireEvent.click(await screen.findByText("Export as CSV"));

      await waitFor(() =>
        expect(downloadBlobMock).toHaveBeenCalledWith(
          expect.any(Blob),
          "statistics-custom.csv",
        ),
      );
      expect(apiGetMock).toHaveBeenCalledWith("/statistics/export", {
        params: {
          period: "custom",
          format: "csv",
          startDate: "2026-05-01",
          endDate: "2026-05-15",
        },
        responseType: "blob",
      });
    });

    it("메뉴를 연 채 사용자 지정을 고르면 메뉴를 닫는다", async () => {
      mockApi();
      await renderPage();
      await screen.findByText("120");
      fireEvent.click(screen.getByRole("button", { name: /^export/i }));
      await screen.findByText("Export as CSV");

      // 키보드로 고르면 바깥을 누른 것이 아니라 메뉴가 닫히지 않는다.
      fireEvent.click(screen.getByRole("button", { name: /^custom$/i }));
      expect(screen.queryByText("Export as CSV")).not.toBeInTheDocument();

      // 적용한 뒤에 저절로 다시 열리지 않는다.
      typeRange();
      fireEvent.click(screen.getByRole("button", { name: /apply/i }));
      expect(screen.getByRole("button", { name: /^export/i })).toBeEnabled();
      expect(screen.queryByText("Export as CSV")).not.toBeInTheDocument();
    });

    it("실패하면 알리고 파일을 저장하지 않는다", async () => {
      mockApi();
      mockRoute("/statistics/export", () => Promise.reject(new Error("400")));
      await chooseExport("Export as CSV");

      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith("Export failed"),
      );
      expect(toastError).toHaveBeenCalledTimes(1);
      expect(downloadBlobMock).not.toHaveBeenCalled();
    });
  });

  it("omits the change indicator when change rate is null", async () => {
    mockApi({ ...SUMMARY, totalExecutionsChangeRate: null });
    await renderPage();

    await waitFor(() => {
      expect(screen.getByText("120")).toBeInTheDocument();
    });
    expect(screen.queryByText(/%\s*vs prev period/i)).not.toBeInTheDocument();
  });

  it("sends period=custom with startDate/endDate after applying a custom range", async () => {
    mockApi();
    await renderPage();

    await waitFor(() => {
      expect(summaryCalls().length).toBeGreaterThan(0);
    });

    // Enter custom mode.
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^custom$/i }));
    });

    const start = screen.getByLabelText(/start date/i) as HTMLInputElement;
    const end = screen.getByLabelText(/end date/i) as HTMLInputElement;
    await act(async () => {
      fireEvent.change(start, { target: { value: "2026-05-01" } });
      fireEvent.change(end, { target: { value: "2026-05-15" } });
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /apply/i }));
    });

    await waitFor(() => {
      const lastCustom = summaryCalls().find(
        ([, cfg]) =>
          (cfg as { params?: Record<string, unknown> })?.params?.period ===
          "custom",
      );
      expect(lastCustom).toBeDefined();
      const params = (lastCustom![1] as { params: Record<string, unknown> })
        .params;
      expect(params.startDate).toBe("2026-05-01");
      expect(params.endDate).toBe("2026-05-15");
    });
  });

  it("does not query before a custom range is applied", async () => {
    mockApi();
    await renderPage();

    await waitFor(() => {
      expect(summaryCalls().length).toBeGreaterThan(0);
    });

    apiGetMock.mockClear();
    mockApi();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^custom$/i }));
    });

    // Entering custom mode (without applying) must not fire a custom-range query.
    const customQueries = summaryCalls().filter(
      ([, cfg]) =>
        (cfg as { params?: Record<string, unknown> })?.params?.period ===
        "custom",
    );
    expect(customQueries).toHaveLength(0);
  });

  // 근거: NERV `CLE-OBS-STATS` REQ-STATS-033. 서버가 하루를 나누는 시간대와 같은 규칙으로 고른다.
  describe.each([
    ["실행 탭", ""],
    ["SOP 탭", "tab=sop"],
  ])("기준 시간대 (%s)", (_, query) => {
    const settings = (timezone?: string) =>
      mockRoute("/workspaces/ws-1/settings", () =>
        Promise.resolve({
          data: { data: { interactionAllowedOrigins: [], timezone } },
        }),
      );

    beforeEach(() => {
      nav.query = query;
      mockApi();
      // SOP 리포트의 내용은 `statistics-sop-tab.test.tsx` 가 본다.
      mockRoute("/statistics/sop", () => Promise.reject(new Error("500")));
    });

    it.each([
      ["워크스페이스 시간대", "America/New_York", "America/New_York"],
      ["값이 없으면 제품 기본 시간대", undefined, "Asia/Seoul"],
      ["올바르지 않으면 제품 기본 시간대", "Mars/Base", "Asia/Seoul"],
    ])("%s", async (_case, timezone, shown) => {
      settings(timezone);
      await renderPage();
      expect(
        await screen.findByText(
          `Time zone: ${shown}. Days are counted in this time zone.`,
        ),
      ).toBeInTheDocument();
    });

    it("설정을 읽지 못하면 시간대를 짐작해 보이지 않는다", async () => {
      mockRoute("/workspaces/ws-1/settings", () =>
        Promise.reject(new Error("500")),
      );
      await renderPage();
      await waitFor(() =>
        expect(apiGetMock).toHaveBeenCalledWith("/workspaces/ws-1/settings"),
      );
      expect(screen.queryByText(/Time zone:/)).not.toBeInTheDocument();
    });
  });

  it.each([
    ["ko", "오류가 없어요"],
    ["en", "No errors"],
  ] as const)("오류 분포의 빈 상태를 화면 언어로 보인다 (%s)", async (locale, text) => {
    useLocaleStore.setState({ locale });
    mockApi();
    await renderPage();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByText("No errors recorded")).not.toBeInTheDocument();
  });

  it.each([
    ["ko", "3건의 오류"],
    ["en", "3 errors"],
  ] as const)("오류 분포의 툴팁을 화면 언어로 보인다 (%s)", async (locale, text) => {
    useLocaleStore.setState({ locale });
    mockApi();
    mockRoute("/statistics/errors", () =>
      Promise.resolve({
        data: {
          data: [
            { workflowId: "wf-1", workflowName: "Flow A", errorCount: 3 },
          ],
        },
      }),
    );
    await renderPage();
    expect(await screen.findByText(text)).toBeInTheDocument();
  });
});
