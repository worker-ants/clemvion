import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  screen,
  act,
  cleanup,
  fireEvent,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";
import type { FolderData } from "@/lib/api/folders";

// next/navigation mock — must be hoisted via vi.mock
const mockPush = vi.fn();
const mockReplace = vi.fn();
let currentSearchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: vi.fn() }),
  usePathname: () => "/workflows",
  useSearchParams: () => currentSearchParams,
}));

// Workflows API mock — controlled per test via setListResponse / setCreateResult
let listResponse: unknown = {};
const createMock = vi.fn();
const duplicateMock = vi.fn();
const importMock = vi.fn();
vi.mock("@/lib/api/workflows", () => ({
  workflowsApi: {
    list: vi.fn(() => Promise.resolve({ data: listResponse })),
    create: (...args: unknown[]) => createMock(...args),
    duplicate: (...args: unknown[]) => duplicateMock(...args),
    importWorkflow: (...args: unknown[]) => importMock(...args),
  },
}));

// 토스트 호출을 확인한다(복제 · 가져오기가 비운 통합 참조 경고).
const { toastSuccessMock, toastWarningMock, toastErrorMock } = vi.hoisted(
  () => ({
    toastSuccessMock: vi.fn(),
    toastWarningMock: vi.fn(),
    toastErrorMock: vi.fn(),
  }),
);
vi.mock("sonner", () => ({
  toast: {
    success: toastSuccessMock,
    warning: toastWarningMock,
    error: toastErrorMock,
  },
}));

// Folders API mock — foldersApi.list() returns FolderData[] directly (the
// real impl unwraps `{ data: [] }`). Default empty so the folder filter stays
// hidden and unrelated tests are unaffected; the folder describe overrides it.
// FolderData is imported type-only (elided at runtime) so the mock shape stays
// in lockstep with the real API contract instead of drifting from a local copy.
let foldersResponse: FolderData[] = [];
vi.mock("@/lib/api/folders", () => ({
  foldersApi: {
    list: vi.fn(() => Promise.resolve(foldersResponse)),
  },
}));

import { workflowsApi } from "@/lib/api/workflows";
import WorkflowsPage from "../page";

function setListResponse(body: unknown) {
  listResponse = body;
}

function setFoldersResponse(body: FolderData[]) {
  foldersResponse = body;
}

let lastQueryClient: QueryClient | null = null;
function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  lastQueryClient = queryClient;
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    );
  };
}

async function renderPage() {
  await act(async () => {
    render(<WorkflowsPage />, { wrapper: createWrapper() });
  });
}

// 목록을 연 직후 디바운스 타이머가 `router.replace` 를 부르면 진행 중이던 화면 이동이 취소된다
// (CLE-T-W2GMJH). 초대 알림을 눌러도 수락 페이지가 열리지 않고 목록에 머무는 증상이었다.
describe("WorkflowsPage — 검색 · 태그 디바운스와 주소", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.setState({
      workspaces: [],
      currentWorkspaceId: null,
      loaded: true,
    });
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 25, totalPages: 3 },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  async function advance(ms: number) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  }

  // 전체 3페이지. 마지막 페이지(page=3)도 범위 안이다.
  it.each(["", "page=2", "page=3"])(
    "입력이 없으면 목록을 열어 두어도 주소를 바꾸지 않는다 (쿼리: '%s')",
    async (query) => {
      currentSearchParams = new URLSearchParams(query);
      await renderPage();

      await advance(1000);

      expect(mockReplace).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["검색어", () => screen.getByPlaceholderText("Search workflows...")],
    ["태그", () => screen.getByTestId("workflow-tag-filter")],
  ])("%s를 입력하면 300ms 뒤 첫 페이지로 한 번 돌린다", async (_label, input) => {
    currentSearchParams = new URLSearchParams("page=2");
    await renderPage();

    fireEvent.change(input(), { target: { value: "sales" } });
    await advance(299);
    expect(mockReplace).not.toHaveBeenCalled();
    await advance(1000);

    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith("/workflows");
  });

  // 입력 직후 다른 화면으로 가면 타이머가 이동 중에 돈다. 같은 주소로 가는 `router.replace` 도 그 이동을 취소한다.
  it("1페이지에서 입력하면 조회만 바꾸고 주소는 건드리지 않는다", async () => {
    await renderPage();

    fireEvent.change(screen.getByPlaceholderText("Search workflows..."), {
      target: { value: "sales" },
    });
    await advance(1000);

    expect(workflowsApi.list).toHaveBeenLastCalledWith(
      expect.objectContaining({ search: "sales", page: "1" }),
    );
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("조건 초기화는 검색어와 태그를 기다리지 않고 비우고 주소를 한 번만 바꾼다", async () => {
    currentSearchParams = new URLSearchParams("page=2");
    setListResponse(emptyPage(0));
    await renderPage();
    fireEvent.change(screen.getByPlaceholderText("Search workflows..."), {
      target: { value: "sales" },
    });
    fireEvent.change(screen.getByTestId("workflow-tag-filter"), {
      target: { value: "vip" },
    });
    await advance(300);
    await advance(0); // 확정된 조건의 조회가 끝나 빈 상태와 초기화 버튼이 뜬다.
    expect(vi.mocked(workflowsApi.list).mock.lastCall?.[0]).toMatchObject({
      search: "sales",
      tag: "vip",
    });
    mockReplace.mockClear();

    fireEvent.click(screen.getByRole("button", { name: /reset/i }));
    await advance(0);
    const params = vi.mocked(workflowsApi.list).mock.lastCall?.[0];
    expect(params).not.toHaveProperty("search");
    expect(params).not.toHaveProperty("tag");

    await advance(1000);
    expect(mockReplace).toHaveBeenCalledTimes(1);
  });

  it("입력했다가 300ms 안에 지우면 주소를 바꾸지 않는다", async () => {
    currentSearchParams = new URLSearchParams("page=2");
    await renderPage();
    const search = screen.getByPlaceholderText("Search workflows...");

    fireEvent.change(search, { target: { value: "s" } });
    await advance(100);
    fireEvent.change(search, { target: { value: "" } });
    await advance(1000);

    expect(mockReplace).not.toHaveBeenCalled();
  });

  function emptyPage(totalItems: number) {
    return {
      data: [],
      pagination: {
        page: 99,
        limit: 10,
        totalItems,
        totalPages: Math.ceil(totalItems / 10),
      },
    };
  }

  it.each([
    [99, 25, "/workflows?page=3"],
    [4, 25, "/workflows?page=3"],
    [99, 4, "/workflows"],
  ])(
    "범위를 벗어난 ?page=%i 는 마지막 페이지로 옮긴다 (전체 %i건)",
    async (page, totalItems, href) => {
      currentSearchParams = new URLSearchParams(`page=${page}`);
      setListResponse(emptyPage(totalItems));
      await renderPage();

      await advance(1000);

      expect(mockReplace).toHaveBeenCalledTimes(1);
      expect(mockReplace).toHaveBeenCalledWith(href);
    },
  );

  it("결과가 0건이면 범위 밖 ?page= 여도 빈 상태를 보여 주고 주소를 그대로 둔다", async () => {
    currentSearchParams = new URLSearchParams("page=99");
    setListResponse(emptyPage(0));
    await renderPage();

    await advance(1000);

    expect(screen.getByText("No workflows found")).toBeInTheDocument();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  // 캐시에 남은 옛 전체 건수(10건)로는 2페이지가 범위 밖이다. 다시 조회해 확인하기 전에는 옮기지 않는다.
  it.each([
    ["아직 끝나지 않았으면", () => new Promise<never>(() => {})],
    ["실패했으면", () => Promise.reject(new Error("list failed"))],
  ])("다시 조회가 %s 캐시의 전체 건수로 옮기지 않는다", async (_label, list) => {
    currentSearchParams = new URLSearchParams("page=2");
    vi.mocked(workflowsApi.list).mockImplementationOnce(list);
    const Wrapper = createWrapper();
    lastQueryClient!.setQueryData(
      ["workflows", "", "all", "all", "created", "", "", 2],
      { items: [], total: 10 },
      { updatedAt: 0 },
    );
    await act(async () => {
      render(<WorkflowsPage />, { wrapper: Wrapper });
    });

    await advance(1000);

    // 항목이 하나여야 화면이 심어 둔 캐시를 쓴 것이다. queryKey 가 바뀌면 여기서 실패한다.
    expect(
      lastQueryClient!.getQueryCache().findAll({ queryKey: ["workflows"] }),
    ).toHaveLength(1);
    expect(workflowsApi.list).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
  });
});

describe("WorkflowsPage — pagination", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    // ownership describe 가 store 에 팀 워크스페이스를 셋업하므로, 이 describe
    // 시작 시점에 명시적으로 빈 상태로 초기화해 테스트 간 누수를 차단한다.
    useWorkspaceStore.setState({
      workspaces: [],
      currentWorkspaceId: null,
      loaded: true,
    });
    cleanup();
  });

  it("shows pagination when totalItems > pageSize (regression for parse bug)", async () => {
    // Backend returns 10 items per page but reports totalItems=25 → 3 pages.
    // The previous bug read responseData.length (= 10) and concluded
    // totalPages=1, hiding the pagination UI.
    setListResponse({
      data: Array.from({ length: 10 }, (_, i) => ({
        id: `wf-${i}`,
        name: `Workflow ${i}`,
        isActive: true,
        tags: [],
      })),
      pagination: { page: 1, limit: 10, totalItems: 25, totalPages: 3 },
    });

    await renderPage();

    // Wait for query to settle
    await screen.findByText("Workflow 0");

    // Pagination nav must be present and reach page 3
    expect(screen.getByRole("navigation")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "3" })).toBeInTheDocument();
    expect(screen.getByLabelText("Next page")).not.toBeDisabled();
  });

  it("hides pagination when totalItems <= pageSize", async () => {
    setListResponse({
      data: [
        { id: "wf-0", name: "Only", isActive: true, tags: [] },
      ],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });

    await renderPage();
    await screen.findByText("Only");

    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });

  it("invalidates the workflows query after create (regression for stale-cache bug)", async () => {
    // The cause: createMutation.onSuccess pushed to /workflows/[id] without
    // invalidating ["workflows"]. With the global staleTime: 60s, returning
    // to the list within 60s would render stale cache.
    setListResponse({
      data: [],
      pagination: { page: 1, limit: 10, totalItems: 0, totalPages: 0 },
    });
    createMock.mockResolvedValue({
      data: { data: { id: "new-wf", name: "New", isActive: true, tags: [] } },
    });

    await renderPage();
    const invalidateSpy = vi.spyOn(lastQueryClient!, "invalidateQueries");

    // Empty state shows the "Create Workflow" CTA. The header "+ New" button
    // is also present — both wire to createMutation.
    const createBtn = await screen.findByRole("button", {
      name: /Create Workflow/i,
    });
    await userEvent.click(createBtn);

    await vi.waitFor(() => {
      expect(createMock).toHaveBeenCalled();
      expect(invalidateSpy).toHaveBeenCalledWith({
        queryKey: ["workflows"],
      });
    });
    expect(mockPush).toHaveBeenCalledWith("/workflows/new-wf");
  });

  it("pushes to the slug-prefixed editor after create when a workspace is active", async () => {
    // slug 라우팅 phase 2: create-then-push 는 buildEditorHref 로 slug 를 붙여야 한다.
    useWorkspaceStore.setState({
      workspaces: [
        { id: "ws-1", name: "Team", type: "team", slug: "team-x", role: "editor" },
      ],
      currentWorkspaceId: "ws-1",
      loaded: true,
    });
    setListResponse({
      data: [],
      pagination: { page: 1, limit: 10, totalItems: 0, totalPages: 0 },
    });
    createMock.mockResolvedValue({
      data: { data: { id: "new-wf", name: "New", isActive: true, tags: [] } },
    });
    await renderPage();
    await userEvent.click(
      await screen.findByRole("button", { name: /Create Workflow/i }),
    );
    await vi.waitFor(() =>
      expect(mockPush).toHaveBeenCalledWith("/w/team-x/workflows/new-wf"),
    );
  });

  it("tolerates legacy response shape (bare array under `data`)", async () => {
    // Some older deployments may return data: WorkflowData[] without a
    // pagination block. Page should still render without crashing.
    setListResponse({
      data: [
        { id: "wf-0", name: "Legacy", isActive: false, tags: [] },
      ],
    });

    await renderPage();
    expect(await screen.findByText("Legacy")).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });
});

describe("WorkflowsPage — ownership filter (NAV-WF-07)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.setState({
      workspaces: [],
      currentWorkspaceId: null,
      loaded: true,
    });
    cleanup();
  });

  // 마지막 it 가 끝난 뒤에도 DOM 이 남으면 후속 test file 로 잔류해 false-positive
  // duplicate-text 매칭이 발생할 수 있어 명시적으로 cleanup.
  afterEach(() => {
    cleanup();
    useWorkspaceStore.setState({
      workspaces: [],
      currentWorkspaceId: null,
      loaded: true,
    });
  });

  it("hides ownership filter group in personal workspace", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-1",
          name: "Personal",
          type: "personal",
          slug: "personal-1",
          role: "owner",
        },
      ],
      currentWorkspaceId: "ws-1",
      loaded: true,
    });
    setListResponse({
      data: [{ id: "wf-0", name: "Mine", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Mine");
    expect(
      screen.queryByRole("group", { name: /Ownership filter/i }),
    ).toBeNull();
  });

  it("renders ownership filter and sends ?ownership=mine when 'Mine' is clicked in team workspace", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-1",
          name: "Team Alpha",
          type: "team",
          slug: "team-alpha",
          role: "editor",
        },
      ],
      currentWorkspaceId: "ws-1",
      loaded: true,
    });
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Doc");

    const group = screen.getByRole("group", { name: /Ownership filter/i });
    expect(group).toBeInTheDocument();

    const { workflowsApi } = await import("@/lib/api/workflows");
    const listSpy = workflowsApi.list as unknown as ReturnType<typeof vi.fn>;
    listSpy.mockClear();

    await userEvent.click(
      screen.getByRole("button", { name: /^Mine$/ }),
    );

    await vi.waitFor(() => expect(listSpy).toHaveBeenCalled());
    // The most recent invocation should carry ownership=mine.
    const lastParams = listSpy.mock.calls.at(-1)?.[0] as
      | Record<string, string>
      | undefined;
    expect(lastParams?.ownership).toBe("mine");
  });

  it("omits ownership param when 'All' is selected (default state)", async () => {
    useWorkspaceStore.setState({
      workspaces: [
        {
          id: "ws-1",
          name: "Team Alpha",
          type: "team",
          slug: "team-alpha",
          role: "editor",
        },
      ],
      currentWorkspaceId: "ws-1",
      loaded: true,
    });
    setListResponse({
      data: [],
      pagination: { page: 1, limit: 10, totalItems: 0, totalPages: 0 },
    });
    await renderPage();

    const { workflowsApi } = await import("@/lib/api/workflows");
    const listSpy = workflowsApi.list as unknown as ReturnType<typeof vi.fn>;
    const firstCallParams = listSpy.mock.calls[0]?.[0] as
      | Record<string, string>
      | undefined;
    expect(firstCallParams?.ownership).toBeUndefined();
  });
});

describe("WorkflowsPage — search/filter no-results reset CTA", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.setState({
      workspaces: [],
      currentWorkspaceId: null,
      loaded: true,
    });
    cleanup();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows the reset-filters CTA (not the create CTA) when a filter is active and no results match, and clears the filter on click", async () => {
    setListResponse({
      data: [],
      pagination: { page: 1, limit: 10, totalItems: 0, totalPages: 0 },
    });
    await renderPage();

    // Default empty state (no active filters) offers the create CTA.
    expect(
      await screen.findByRole("button", { name: /Create Workflow/i }),
    ).toBeInTheDocument();

    // Activating the "Active" status filter makes hasActiveFilters true.
    await userEvent.click(screen.getByRole("button", { name: /^Active$/ }));

    // Now the no-results state offers a reset CTA instead of create.
    const resetBtn = await screen.findByRole("button", {
      name: /Reset Filters/i,
    });
    expect(resetBtn).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Create Workflow/i }),
    ).toBeNull();

    // Clicking reset restores the default empty state (create CTA returns).
    await userEvent.click(resetBtn);
    expect(
      await screen.findByRole("button", { name: /Create Workflow/i }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Reset Filters/i }),
    ).toBeNull();
  });
});

describe("WorkflowsPage — sort (NAV §2.4)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.setState({
      workspaces: [],
      currentWorkspaceId: null,
      loaded: true,
    });
    cleanup();
  });

  afterEach(() => {
    cleanup();
  });

  it("omits sort/order params on the default (created) sort", async () => {
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Doc");

    const { workflowsApi } = await import("@/lib/api/workflows");
    const listSpy = workflowsApi.list as unknown as ReturnType<typeof vi.fn>;
    const firstCallParams = listSpy.mock.calls[0]?.[0] as
      | Record<string, string>
      | undefined;
    // Default sort delegates to the server default — no explicit params sent.
    expect(firstCallParams?.sort).toBeUndefined();
    expect(firstCallParams?.order).toBeUndefined();
  });

  it("sends sort=last_run&order=desc when 'Last run' is selected", async () => {
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Doc");

    const { workflowsApi } = await import("@/lib/api/workflows");
    const listSpy = workflowsApi.list as unknown as ReturnType<typeof vi.fn>;
    listSpy.mockClear();

    await userEvent.selectOptions(
      screen.getByTestId("workflow-sort"),
      "lastRun",
    );

    await vi.waitFor(() => expect(listSpy).toHaveBeenCalled());
    const lastParams = listSpy.mock.calls.at(-1)?.[0] as
      | Record<string, string>
      | undefined;
    expect(lastParams?.sort).toBe("last_run");
    expect(lastParams?.order).toBe("desc");
  });

  it("sends sort=updated_at&order=desc when 'Recently updated' is selected", async () => {
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Doc");

    const { workflowsApi } = await import("@/lib/api/workflows");
    const listSpy = workflowsApi.list as unknown as ReturnType<typeof vi.fn>;
    listSpy.mockClear();

    await userEvent.selectOptions(
      screen.getByTestId("workflow-sort"),
      "updated",
    );

    await vi.waitFor(() => expect(listSpy).toHaveBeenCalled());
    const lastParams = listSpy.mock.calls.at(-1)?.[0] as
      | Record<string, string>
      | undefined;
    expect(lastParams?.sort).toBe("updated_at");
    expect(lastParams?.order).toBe("desc");
  });

  it("resets page to 1 when the sort changes (carries page=1, not the prior page)", async () => {
    // 3 pages so the pagination nav renders and page 2 is reachable.
    setListResponse({
      data: Array.from({ length: 10 }, (_, i) => ({
        id: `wf-${i}`,
        name: `Workflow ${i}`,
        isActive: true,
        tags: [],
      })),
      pagination: { page: 1, limit: 10, totalItems: 25, totalPages: 3 },
    });
    await renderPage();
    await screen.findByText("Workflow 0");

    // Go to page 2 first.
    await userEvent.click(screen.getByRole("button", { name: "2" }));

    const { workflowsApi } = await import("@/lib/api/workflows");
    const listSpy = workflowsApi.list as unknown as ReturnType<typeof vi.fn>;
    listSpy.mockClear();

    // Changing the sort must reset to page 1.
    await userEvent.selectOptions(
      screen.getByTestId("workflow-sort"),
      "name",
    );

    await vi.waitFor(() => expect(listSpy).toHaveBeenCalled());
    const lastParams = listSpy.mock.calls.at(-1)?.[0] as
      | Record<string, string | number>
      | undefined;
    // page is serialized as a string in the list params.
    expect(String(lastParams?.page)).toBe("1");
    expect(lastParams?.sort).toBe("name");
  });

  it("treats a non-default sort as an active filter: empty results show the Reset CTA, and reset restores the default sort", async () => {
    setListResponse({
      data: [],
      pagination: { page: 1, limit: 10, totalItems: 0, totalPages: 0 },
    });
    await renderPage();

    // Default sort + no other filters → create CTA.
    expect(
      await screen.findByRole("button", { name: /Create Workflow/i }),
    ).toBeInTheDocument();

    // Switching to a non-default sort makes hasActiveFilters true even though
    // no search/status/ownership filter is set.
    await userEvent.selectOptions(
      screen.getByTestId("workflow-sort"),
      "lastRun",
    );

    const resetBtn = await screen.findByRole("button", {
      name: /Reset Filters/i,
    });
    expect(resetBtn).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /Create Workflow/i }),
    ).toBeNull();

    // Reset restores default sort → create CTA returns, select goes back to created.
    await userEvent.click(resetBtn);
    expect(
      await screen.findByRole("button", { name: /Create Workflow/i }),
    ).toBeInTheDocument();
    expect(
      (screen.getByTestId("workflow-sort") as HTMLSelectElement).value,
    ).toBe("created");
  });
});

describe("WorkflowsPage — folder filter (NAV §2.3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.setState({
      workspaces: [],
      currentWorkspaceId: null,
      loaded: true,
    });
    setFoldersResponse([
      { id: "fld-1", name: "Marketing", sortOrder: 0 },
      { id: "fld-2", name: "Sales", sortOrder: 1 },
    ]);
    cleanup();
  });

  afterEach(() => {
    cleanup();
    // Reset so the empty default leaks back to other describes regardless of
    // execution order — the folder filter must stay hidden elsewhere.
    setFoldersResponse([]);
  });

  it("hides the folder filter when the workspace has no folders", async () => {
    setFoldersResponse([]);
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Doc");
    expect(screen.queryByTestId("workflow-folder-filter")).toBeNull();
  });

  it("renders the folder filter with a leading 'All folders' option when folders exist", async () => {
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Doc");

    const select = await screen.findByTestId("workflow-folder-filter");
    expect(select).toBeInTheDocument();
    // First option is the "all" sentinel with an empty value.
    const options = within(select as HTMLSelectElement).getAllByRole("option");
    expect(options[0]).toHaveValue("");
    expect(options[0]).toHaveTextContent(/All folders/i);
    expect(
      within(select as HTMLSelectElement).getByRole("option", {
        name: "Marketing",
      }),
    ).toHaveValue("fld-1");
  });

  it("sends ?folderId=<id> on the first page when a folder is selected", async () => {
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Doc");

    const { workflowsApi } = await import("@/lib/api/workflows");
    const listSpy = workflowsApi.list as unknown as ReturnType<typeof vi.fn>;
    listSpy.mockClear();

    await userEvent.selectOptions(
      screen.getByTestId("workflow-folder-filter"),
      "fld-2",
    );

    await vi.waitFor(() => expect(listSpy).toHaveBeenCalled());
    const lastParams = listSpy.mock.calls.at(-1)?.[0] as
      | Record<string, string>
      | undefined;
    expect(lastParams?.folderId).toBe("fld-2");
    // The onChange handler calls setPage(1) alongside setFolderId, so the query
    // carries the first page. (This mock's searchParams is static, so we assert
    // the emitted page param rather than a live 2→1 transition.)
    expect(String(lastParams?.page)).toBe("1");
  });

  it("omits folderId on the default (all folders) selection", async () => {
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Doc");

    const { workflowsApi } = await import("@/lib/api/workflows");
    const listSpy = workflowsApi.list as unknown as ReturnType<typeof vi.fn>;
    const firstCallParams = listSpy.mock.calls[0]?.[0] as
      | Record<string, string>
      | undefined;
    expect(firstCallParams?.folderId).toBeUndefined();
  });

  it("treats a selected folder as an active filter and clears it on reset", async () => {
    setListResponse({
      data: [],
      pagination: { page: 1, limit: 10, totalItems: 0, totalPages: 0 },
    });
    await renderPage();

    // No filters yet → create CTA.
    expect(
      await screen.findByRole("button", { name: /Create Workflow/i }),
    ).toBeInTheDocument();

    await userEvent.selectOptions(
      screen.getByTestId("workflow-folder-filter"),
      "fld-1",
    );

    // Selecting a folder makes hasActiveFilters true → reset CTA appears.
    const resetBtn = await screen.findByRole("button", {
      name: /Reset Filters/i,
    });
    expect(resetBtn).toBeInTheDocument();

    // Reset restores the default: folder select returns to the "all" value and
    // the create CTA comes back.
    await userEvent.click(resetBtn);
    expect(
      await screen.findByRole("button", { name: /Create Workflow/i }),
    ).toBeInTheDocument();
    expect(
      (screen.getByTestId("workflow-folder-filter") as HTMLSelectElement).value,
    ).toBe("");
  });

  it("clears the selected folder when the workspace is switched", async () => {
    // Folders are workspace-scoped: a folderId from the old workspace would
    // match nothing after a switch, so switching must reset it to 'all'.
    useWorkspaceStore.setState({
      workspaces: [
        { id: "ws-1", name: "One", type: "team", slug: "one", role: "editor" },
        { id: "ws-2", name: "Two", type: "team", slug: "two", role: "editor" },
      ],
      currentWorkspaceId: "ws-1",
      loaded: true,
    });
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Doc");

    // Select a folder in ws-1.
    await userEvent.selectOptions(
      screen.getByTestId("workflow-folder-filter"),
      "fld-2",
    );
    expect(
      (screen.getByTestId("workflow-folder-filter") as HTMLSelectElement).value,
    ).toBe("fld-2");

    // Switching workspace fires the store subscribe callback → setFolderId("").
    await act(async () => {
      useWorkspaceStore.setState({ currentWorkspaceId: "ws-2" });
    });

    // Generous timeout: the reset flows through a store subscribe callback and a
    // folders refetch, which can brush the 1000ms default on a cold start.
    await vi.waitFor(
      () =>
        expect(
          (screen.getByTestId("workflow-folder-filter") as HTMLSelectElement)
            .value,
        ).toBe(""),
      { timeout: 3000 },
    );
  });
});

describe("WorkflowsPage — tag filter (NAV §2.3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.setState({
      workspaces: [],
      currentWorkspaceId: null,
      loaded: true,
    });
    cleanup();
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the tag filter input", async () => {
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Doc");
    expect(screen.getByTestId("workflow-tag-filter")).toBeInTheDocument();
  });

  it("sends ?tag=<value> (debounced) on the first page when a tag is typed", async () => {
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: ["sales"] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Doc");

    const { workflowsApi } = await import("@/lib/api/workflows");
    const listSpy = workflowsApi.list as unknown as ReturnType<typeof vi.fn>;
    listSpy.mockClear();

    await userEvent.type(screen.getByTestId("workflow-tag-filter"), "sales");

    // The 300ms debounce fires within waitFor's window, then the query re-runs
    // carrying tag=sales.
    await vi.waitFor(() => {
      const lastParams = listSpy.mock.calls.at(-1)?.[0] as
        | Record<string, string>
        | undefined;
      expect(lastParams?.tag).toBe("sales");
    });
    const lastParams = listSpy.mock.calls.at(-1)?.[0] as
      | Record<string, string>
      | undefined;
    // Documents the emitted first-page param. Like the folder-filter test, this
    // mock's searchParams is static (the next/navigation router.replace is a
    // no-op), so page stays 1 regardless of setPage — this asserts the emitted
    // value, not a live 2→1 reset transition.
    expect(String(lastParams?.page)).toBe("1");
  });

  it("omits tag on the empty (default) input", async () => {
    setListResponse({
      data: [{ id: "wf-0", name: "Doc", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    await renderPage();
    await screen.findByText("Doc");

    const { workflowsApi } = await import("@/lib/api/workflows");
    const listSpy = workflowsApi.list as unknown as ReturnType<typeof vi.fn>;
    const firstCallParams = listSpy.mock.calls[0]?.[0] as
      | Record<string, string>
      | undefined;
    expect(firstCallParams?.tag).toBeUndefined();
  });

  it("currently sends a whitespace-only tag as-is (no trimming, matching the search filter)", async () => {
    // Pins the intentional no-trim behavior: like search, a whitespace-only
    // entry is sent verbatim (server `= ANY(tags)` safely yields 0 rows) and
    // counts as an active filter. If trimming is ever added, this test flips.
    setListResponse({
      data: [],
      pagination: { page: 1, limit: 10, totalItems: 0, totalPages: 0 },
    });
    await renderPage();

    const { workflowsApi } = await import("@/lib/api/workflows");
    const listSpy = workflowsApi.list as unknown as ReturnType<typeof vi.fn>;
    listSpy.mockClear();

    await userEvent.type(screen.getByTestId("workflow-tag-filter"), "   ");

    await vi.waitFor(() => {
      const lastParams = listSpy.mock.calls.at(-1)?.[0] as
        | Record<string, string>
        | undefined;
      expect(lastParams?.tag).toBe("   ");
    });
    // Whitespace-only still flips hasActiveFilters → reset CTA is shown.
    expect(
      await screen.findByRole("button", { name: /Reset Filters/i }),
    ).toBeInTheDocument();
  });

  it("treats a typed tag as an active filter and clears it on reset", async () => {
    setListResponse({
      data: [],
      pagination: { page: 1, limit: 10, totalItems: 0, totalPages: 0 },
    });
    await renderPage();

    // No filters yet → create CTA.
    expect(
      await screen.findByRole("button", { name: /Create Workflow/i }),
    ).toBeInTheDocument();

    await userEvent.type(screen.getByTestId("workflow-tag-filter"), "sales");

    // Once the debounce promotes the tag, hasActiveFilters flips → reset CTA.
    const resetBtn = await screen.findByRole("button", {
      name: /Reset Filters/i,
    });
    expect(resetBtn).toBeInTheDocument();

    await userEvent.click(resetBtn);
    expect(
      await screen.findByRole("button", { name: /Create Workflow/i }),
    ).toBeInTheDocument();
    expect(
      (screen.getByTestId("workflow-tag-filter") as HTMLInputElement).value,
    ).toBe("");
  });
});

describe("WorkflowsPage — 복제 · 가져오기가 비운 통합 참조 경고 (REQ-WFLIST-054 · 055)", () => {
  const cleared = [
    { nodeId: "n1", nodeLabel: "Mail", field: "config.integrationId" },
    // 한 노드에서 MCP 서버 항목 여럿을 비워도 레이블은 한 번만 적는다.
    { nodeId: "n2", nodeLabel: "Agent", field: "config.mcpServers[0].integrationId" },
    { nodeId: "n2", nodeLabel: "Agent", field: "config.mcpServers[1].integrationId" },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.setState({
      workspaces: [
        { id: "ws-1", name: "Team", type: "team", slug: "team-x", role: "editor" },
      ],
      currentWorkspaceId: "ws-1",
      loaded: true,
    });
    setListResponse({
      data: [{ id: "wf-0", name: "Source", isActive: true, tags: [] }],
      pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
    });
    cleanup();
  });

  afterEach(() => {
    cleanup();
    useWorkspaceStore.setState({
      workspaces: [],
      currentWorkspaceId: null,
      loaded: true,
    });
  });

  async function duplicateFirstRow() {
    await renderPage();
    await screen.findByText("Source");
    await userEvent.click(screen.getByRole("button", { name: "More options" }));
    await userEvent.click(await screen.findByText("Duplicate"));
  }

  async function importFile() {
    await renderPage();
    await screen.findByText("Source");
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([JSON.stringify({ name: "W", nodes: [], edges: [] })], "w.json", {
      type: "application/json",
    });
    // jsdom 의 File 에는 text() 가 없을 수 있어 같은 내용을 돌려주게 둔다.
    file.text = () => Promise.resolve(JSON.stringify({ name: "W", nodes: [], edges: [] }));
    await userEvent.upload(input, file);
  }

  it("복제 응답에 비운 참조가 있으면 성공 토스트 뒤에 경고를 한 번 더한다(레이블은 중복 없이)", async () => {
    duplicateMock.mockResolvedValue({
      data: { data: { id: "wf-1", name: "Source (Copy)", clearedIntegrationRefs: cleared } },
    });
    await duplicateFirstRow();

    await vi.waitFor(() => expect(toastWarningMock).toHaveBeenCalledTimes(1));
    expect(duplicateMock).toHaveBeenCalledWith("wf-0");
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
    const message = toastWarningMock.mock.calls[0][0] as string;
    expect(message).toContain("Mail, Agent");
    expect(message.match(/Agent/g)).toHaveLength(1);
  });

  it("복제 응답의 비운 참조가 비어 있거나 없으면 경고하지 않는다", async () => {
    duplicateMock.mockResolvedValue({
      data: { data: { id: "wf-1", name: "Source (Copy)", clearedIntegrationRefs: [] } },
    });
    await duplicateFirstRow();
    await vi.waitFor(() => expect(toastSuccessMock).toHaveBeenCalledTimes(1));
    expect(toastWarningMock).not.toHaveBeenCalled();

    // 옛 서버처럼 키가 없는 응답도 같다.
    cleanup();
    vi.clearAllMocks();
    duplicateMock.mockResolvedValue({ data: { data: { id: "wf-2", name: "Source (Copy)" } } });
    await duplicateFirstRow();
    await vi.waitFor(() => expect(toastSuccessMock).toHaveBeenCalledTimes(1));
    expect(toastWarningMock).not.toHaveBeenCalled();
  });

  it("가져오기 응답에 비운 참조가 있으면 성공 토스트 뒤에 경고를 한 번 더한다", async () => {
    importMock.mockResolvedValue({
      data: { data: { id: "wf-3", name: "W", clearedIntegrationRefs: cleared } },
    });
    await importFile();

    await vi.waitFor(() => expect(toastWarningMock).toHaveBeenCalledTimes(1));
    expect(importMock).toHaveBeenCalledTimes(1);
    expect(toastSuccessMock).toHaveBeenCalledTimes(1);
    expect(toastWarningMock.mock.calls[0][0]).toContain("Mail, Agent");
  });

  it("가져오기 응답의 비운 참조가 비어 있으면 경고하지 않는다", async () => {
    importMock.mockResolvedValue({
      data: { data: { id: "wf-3", name: "W", clearedIntegrationRefs: [] } },
    });
    await importFile();

    await vi.waitFor(() => expect(toastSuccessMock).toHaveBeenCalledTimes(1));
    expect(toastWarningMock).not.toHaveBeenCalled();
  });
});
