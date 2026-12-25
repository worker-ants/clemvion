import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  screen,
  act,
  cleanup,
  fireEvent,
  waitFor,
  within,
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

const nav = vi.hoisted(() => ({
  query: "",
  replace: vi.fn(),
  push: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/w/team/statistics",
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
  useSearchParams: () => new URLSearchParams(nav.query),
  useParams: () => ({ slug: "team" }),
}));

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));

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

const NO_VIOLATIONS = {
  counts: {
    unconfirmed_state_change: 0,
    unchecked_owner_call: 0,
    unverified_principal: 0,
  },
  items: [],
  itemsTruncated: false,
};

const REPORT = {
  scope: {
    workspaceId: "ws-1",
    from: "2026-12-18T00:00:00.000Z",
    to: "2026-12-25T00:00:00.000Z",
    bookId: null,
  },
  excludes: ["dry_run"],
  generatedAt: "2026-12-25T00:00:01.000Z",
  metricsVersion: 2,
  counts: {
    conversations: 12,
    endedConversations: 10,
    turns: 40,
    messageTurns: 36,
    toolCalls: 30,
    stateChangeCalls: 8,
  },
  metrics: {
    procedureCompliance: {
      unconfirmedStateChanges: 2,
      stateChangeCalls: 8,
      rate: 0.25,
    },
    autoCompletion: { completed: 7, ended: 10, rate: 0.7 },
    handoffByReason: [
      { reason: "customer_request", conversations: 2, rate: 0.2 },
      { reason: null, conversations: 1, rate: 0.1 },
    ],
    outOfScope: { unmatchedConceptTurns: 9, messageTurns: 36, rate: 0.25 },
    toolCallFailure: [
      {
        contractId: "order.cancel",
        operation: "cancel_order",
        calls: 20,
        failed: 3,
        rate: 0.15,
        byErrorClass: { rejected: 2, unknown: 1 },
      },
      {
        contractId: "order.read",
        operation: null,
        calls: 0,
        failed: 0,
        rate: null,
        byErrorClass: {},
      },
    ],
    toolCallLatency: [
      {
        contractId: "order.cancel",
        operation: "cancel_order",
        samples: 18,
        p95Ms: 840,
      },
      { contractId: "order.read", operation: null, samples: 0, p95Ms: null },
    ],
    aiComposedArgs: { composed: 1, total: 50, rate: 0.02 },
    costPerConversation: {
      conversations: 12,
      totalUsd: 0.6,
      averageUsd: 0.05,
      llmCalls: 90,
      nullCostRows: 4,
    },
  },
  violations: {
    counts: {
      unconfirmed_state_change: 2,
      unchecked_owner_call: 1,
      unverified_principal: 0,
    },
    items: [
      {
        kind: "unconfirmed_state_change",
        executionId: "exec-1",
        nodeExecutionId: "node-exec-1",
        eventId: 501,
      },
    ],
    itemsTruncated: true,
  },
  undecidedViolations: NO_VIOLATIONS,
  droppedFieldExclusions: {
    procedureCompliance: 0,
    autoCompletion: 3,
    handoffByReason: 0,
    outOfScope: 0,
    toolCallFailure: 5,
    toolCallLatency: 0,
    aiComposedArgs: 0,
  },
};

const BOOKS = {
  data: [{ id: "book-1", name: "Refund policy" }],
  pagination: { page: 1, limit: 100, totalItems: 1, totalPages: 1 },
};

function mockApi(report: unknown = REPORT) {
  apiGetMock.mockImplementation((url: string) => {
    if (url === "/statistics/sop")
      return Promise.resolve({ data: { data: report } });
    if (url === "/procedure-books") return Promise.resolve({ data: BOOKS });
    if (url === "/executions/exec-1")
      return Promise.resolve({
        data: { data: { id: "exec-1", workflowId: "wf-9" } },
      });
    if (url === "/statistics/summary")
      return Promise.resolve({
        data: {
          data: {
            totalExecutions: 0,
            successCount: 0,
            failedCount: 0,
            cancelledCount: 0,
            successRate: 0,
            avgDurationMs: 0,
          },
        },
      });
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
    return Promise.resolve({ data: { data: [] } });
  });
}

async function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await act(async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <StatisticsPage />
      </QueryClientProvider>,
    );
  });
}

const callsTo = (url: string) =>
  apiGetMock.mock.calls
    .filter(([u]) => u === url)
    .map(([, cfg]) => (cfg as { params: Record<string, unknown> }).params);

const region = (name: string | RegExp) => screen.findByRole("region", { name });

async function applyCustomRange(start: string, end: string) {
  fireEvent.click(screen.getByRole("button", { name: /^custom$/i }));
  fireEvent.change(screen.getByLabelText(/start date/i), {
    target: { value: start },
  });
  fireEvent.change(screen.getByLabelText(/end date/i), {
    target: { value: end },
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^apply$/i }));
  });
}

describe("StatisticsPage SOP tab", () => {
  beforeEach(() => {
    apiGetMock.mockReset();
    nav.query = "tab=sop";
    nav.replace.mockReset();
    nav.push.mockReset();
    toastError.mockReset();
    useLocaleStore.setState({ locale: "en" });
    mockApi();
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("탭을 바꾸면 주소의 쿼리에 남고 실행 탭으로 돌아가면 지운다", async () => {
    nav.query = "";
    await renderPage();
    expect(callsTo("/statistics/sop")).toHaveLength(0);
    fireEvent.mouseDown(screen.getByRole("tab", { name: "SOP" }), {
      button: 0,
    });
    expect(nav.replace).toHaveBeenLastCalledWith("/w/team/statistics?tab=sop");

    cleanup();
    nav.query = "tab=sop";
    await renderPage();
    fireEvent.mouseDown(screen.getByRole("tab", { name: "Runs" }), {
      button: 0,
    });
    expect(nav.replace).toHaveBeenLastCalledWith("/w/team/statistics");
  });

  it("SOP 탭은 SOP 리포트만 부르고 워크플로우 필터 자리에 절차집 필터를 둔다", async () => {
    await renderPage();
    await region("Stage 1 violations");
    expect(callsTo("/statistics/sop")).toEqual([{ period: "7d" }]);
    expect(callsTo("/statistics/summary")).toHaveLength(0);
    expect(screen.queryByText("All Workflows")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "All procedure books" }));
    fireEvent.click(await screen.findByText("Refund policy"));
    await waitFor(() =>
      expect(callsTo("/statistics/sop")).toContainEqual({
        period: "7d",
        procedureBookId: "book-1",
      }),
    );
  });

  it("위반을 합계와 종류별로 보이고 경고로 표시한다", async () => {
    await renderPage();
    const box = await region("Stage 1 violations");
    expect(within(box).getByTestId("sop-violation-total")).toHaveTextContent(
      "3",
    );
    expect(within(box).getByRole("alert")).toBeInTheDocument();
    expect(box).toHaveTextContent(/State changes run without confirmation\s*2/);
    expect(box).toHaveTextContent(/Owner-only calls without an ownership check\s*1/);
    expect(box).toHaveTextContent(/Customer identity without a verified signature\s*0/);
    expect(within(box).queryByText(/undecided/i)).not.toBeInTheDocument();
  });

  it("위반이 0건이어도 미판정이 있으면 문제가 없다고 하지 않는다", async () => {
    mockApi({
      ...REPORT,
      violations: NO_VIOLATIONS,
      undecidedViolations: {
        ...NO_VIOLATIONS,
        counts: { ...NO_VIOLATIONS.counts, unchecked_owner_call: 4 },
      },
    });
    await renderPage();
    const box = await region("Stage 1 violations");
    expect(within(box).getByTestId("sop-violation-total")).toHaveTextContent(
      "0",
    );
    expect(
      within(box).getByTestId("sop-undecided-total"),
    ).toHaveTextContent("4");
    expect(
      within(box).getByText(/can't be treated as zero violations/i),
    ).toBeInTheDocument();
    expect(within(box).queryByText("No violations")).not.toBeInTheDocument();
  });

  it("위반도 미판정도 없으면 위반이 없다고 보인다", async () => {
    mockApi({ ...REPORT, violations: NO_VIOLATIONS });
    await renderPage();
    const box = await region("Stage 1 violations");
    expect(within(box).getByText("No violations")).toBeInTheDocument();
    expect(within(box).queryByRole("alert")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Violation list" }),
    ).not.toBeInTheDocument();
  });

  it("요약 카드는 비율과 분자 · 분모를 함께 보인다", async () => {
    await renderPage();
    const card = async (name: string) =>
      (await screen.findByRole("group", { name })).textContent;
    expect(await card("Conversations")).toMatch(/12.*10 ended/);
    expect(await card("Auto-completion rate")).toMatch(
      /70\.0%.*7 of 10 ended conversations/,
    );
    expect(await card("Unconfirmed state change rate")).toMatch(
      /25\.0%.*2 of 8 state-changing calls/,
    );
    expect(await card("Out-of-scope rate")).toMatch(
      /25\.0%.*9 of 36 customer message turns/,
    );
    expect(await card("AI-written value rate")).toMatch(
      /2\.0%.*1 of 50 tool arguments/,
    );
    expect(await card("Cost per conversation")).toMatch(
      /\$0\.0500.*4 LLM calls have no known cost/,
    );
  });

  it("값이 없는 지표는 0 이 아니라 — 로 보인다", async () => {
    mockApi({
      ...REPORT,
      metrics: {
        ...REPORT.metrics,
        procedureCompliance: {
          unconfirmedStateChanges: 0,
          stateChangeCalls: 0,
          rate: null,
        },
        costPerConversation: {
          conversations: 12,
          totalUsd: 0,
          averageUsd: null,
          llmCalls: 0,
          nullCostRows: 0,
        },
      },
    });
    await renderPage();
    for (const name of [
      "Unconfirmed state change rate",
      "Cost per conversation",
    ]) {
      const card = await screen.findByRole("group", { name });
      expect(within(card).getByText("—")).toBeInTheDocument();
      expect(card).not.toHaveTextContent(/0\.0%|\$0/);
    }
    const row = screen.getByRole("row", { name: /order\.read/ });
    // 실패율과 p95 둘 다 표본이 없다
    expect(within(row).getAllByText("—").length).toBeGreaterThanOrEqual(2);
    expect(row).not.toHaveTextContent(/0\.0%|0ms/);
  });

  it("처리 넘김 사유와 도구 호출을 라벨로 보인다", async () => {
    await renderPage();
    const handoff = await region("Handoff reasons");
    expect(
      within(handoff).getByRole("row", { name: /No reason/ }),
    ).toHaveTextContent(/1.*10\.0%/);
    expect(within(handoff).queryByText("customer_request")).toBeNull();

    const tool = screen.getByRole("row", { name: /order\.cancel/ });
    expect(tool).toHaveTextContent(/cancel_order.*20.*15\.0%.*840ms/);
    expect(tool).toHaveTextContent(/Unclassified 1/);
    expect(tool).not.toHaveTextContent("rejected");
  });

  it("위반 항목을 누르면 그 실행의 상세로 간다", async () => {
    await renderPage();
    const list = await region("Violation list");
    expect(list).toHaveTextContent("node-exec-1");
    expect(list).toHaveTextContent("501");
    expect(list).toHaveTextContent(/first 1 of 3/i);
    await act(async () => {
      fireEvent.click(within(list).getByRole("button", { name: "exec-1" }));
    });
    await waitFor(() =>
      expect(nav.push).toHaveBeenCalledWith(
        "/w/team/workflows/wf-9/executions/exec-1",
      ),
    );
  });

  it("실행을 찾지 못하면 이동하지 않고 알린다", async () => {
    const base = apiGetMock.getMockImplementation()!;
    apiGetMock.mockImplementation((url: string, ...rest: unknown[]) =>
      url === "/executions/exec-1"
        ? Promise.reject(new Error("404"))
        : base(url, ...rest),
    );
    await renderPage();
    const list = await region("Violation list");
    await act(async () => {
      fireEvent.click(within(list).getByRole("button", { name: "exec-1" }));
    });
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("집계 기준에 정의 버전 · dry-run 제외 · 지운 필드로 뺀 수를 보인다", async () => {
    await renderPage();
    const basis = await region("How this is counted");
    expect(basis).toHaveTextContent(/Metric definition version\s*2/);
    expect(basis).toHaveTextContent(/dry-run/i);
    expect(basis).toHaveTextContent(/Auto-completion rate.*3 conversations/);
    expect(basis).toHaveTextContent(/Tool call failure rate.*5 calls/);
    expect(basis).not.toHaveTextContent(/Out-of-scope rate/);
  });

  it("기간에 대화가 없으면 지표 대신 빈 상태를 보인다", async () => {
    mockApi({
      ...REPORT,
      counts: { ...REPORT.counts, conversations: 0, endedConversations: 0 },
      violations: NO_VIOLATIONS,
    });
    await renderPage();
    expect(
      await screen.findByText("No SOP conversations in this period"),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("region", { name: "Stage 1 violations" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("No violations")).not.toBeInTheDocument();
  });

  // 두 날을 넣어 센다. 서버도 같은 방법으로 세므로 91일은 서버도 400 으로 거부한다.
  it.each([
    ["90일", "2026-01-01", "2026-03-31", true],
    ["91일", "2026-01-01", "2026-04-01", false],
  ])("사용자 지정 범위 %s", async (_, start, end, queried) => {
    await renderPage();
    await region("Stage 1 violations");
    await applyCustomRange(start, end);
    const custom = callsTo("/statistics/sop").filter(
      (p) => p.period === "custom",
    );
    if (queried) {
      expect(custom).toEqual([
        { period: "custom", startDate: start, endDate: end },
      ]);
    } else {
      expect(custom).toHaveLength(0);
      expect(screen.getByText(/up to 90 days/i)).toBeInTheDocument();
      expect(
        screen.getByRole("button", { name: "Export as JSON" }),
      ).toBeDisabled();
    }
  });

  it("조회에 실패하면 실패했다고 보인다", async () => {
    apiGetMock.mockImplementation((url: string) =>
      url === "/statistics/sop"
        ? Promise.reject(new Error("500"))
        : Promise.resolve({ data: { data: [] } }),
    );
    await renderPage();
    expect(
      await screen.findByText("Failed to load SOP metrics"),
    ).toBeInTheDocument();
  });

  it("내보내기는 화면이 받은 리포트를 저장하고 실행 통계를 부르지 않는다", async () => {
    const blobs: Blob[] = [];
    URL.createObjectURL = vi.fn((b: Blob) => {
      blobs.push(b);
      return "blob:x";
    }) as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn();
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(
      function (this: HTMLAnchorElement) {
        names.push(this.download);
      },
    );
    await renderPage();
    await region("Stage 1 violations");
    fireEvent.click(screen.getByRole("button", { name: "Export as JSON" }));
    expect(names).toEqual(["sop-metrics-7d.json"]);
    expect(JSON.parse(await blobs[0].text())).toEqual(REPORT);
    expect(callsTo("/statistics/export")).toHaveLength(0);
    expect(screen.queryByText("Export as CSV")).not.toBeInTheDocument();
  });
});
