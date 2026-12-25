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

vi.mock("next/navigation", () => ({
  usePathname: () => "/w/team/statistics",
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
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
    Bar: () => null,
    XAxis: () => null,
    YAxis: () => null,
    CartesianGrid: () => null,
    Tooltip: () => null,
    Legend: () => null,
    PieChart: Passthrough,
    Pie: () => null,
    Cell: () => null,
  };
});

import StatisticsPage from "../page";

const SUMMARY = {
  totalExecutions: 120,
  successCount: 100,
  failedCount: 15,
  cancelledCount: 5,
  successRate: 83.3,
  avgDurationMs: 1200,
  totalExecutionsChangeRate: 20,
};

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
    cleanup();
    useLocaleStore.setState({ locale: "en" });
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
});
