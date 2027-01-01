import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, screen, act, cleanup, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PointerEventsCheckLevel } from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  useWorkspaceStore,
  type WorkspaceRole,
} from "@/lib/stores/workspace-store";

const mockPush = vi.fn();
const mockReplace = vi.fn();
let currentSearchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: mockPush, replace: mockReplace, back: vi.fn() }),
  usePathname: () => "/triggers",
  useSearchParams: () => currentSearchParams,
}));

const apiGetMock = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

// Renders a marker only while open so tests can assert which trigger the drawer
// was opened for (deep-link) without pulling in the real drawer's data fetching.
vi.mock("@/components/triggers/trigger-detail-drawer", () => ({
  TriggerDetailDrawer: ({
    open,
    triggerId,
  }: {
    open: boolean;
    triggerId: string | null;
  }) =>
    open ? (
      <div data-testid="trigger-detail-drawer" data-trigger-id={triggerId ?? ""} />
    ) : null,
}));

// INFO-14: TriggerHistoryDialog mock — 페이지 테스트 격리성 확보.
// 이 mock 이 없으면 실제 컴포넌트가 렌더링되어 /triggers/:id/history API mock 이
// 설정되지 않은 상태에서 react-query 가 요청을 시도할 수 있다.
vi.mock("@/components/triggers/trigger-history-dialog", () => ({
  TriggerHistoryDialog: () => null,
}));

import { en } from "@/lib/i18n/dict/en";
import TriggersPage from "../page";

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
    render(<TriggersPage />, { wrapper: createWrapper() });
  });
}

function mockTriggersResponse(body: unknown, authConfigs: unknown[] = []) {
  // Queries: /triggers (list), /workflows (dropdown), /auth-configs (auth column).
  apiGetMock.mockImplementation((url: string) => {
    if (url === "/workflows") return Promise.resolve({ data: { data: [] } });
    if (url === "/auth-configs")
      return Promise.resolve({ data: { data: authConfigs } });
    return Promise.resolve({ data: body });
  });
}

function setRole(role: WorkspaceRole) {
  useWorkspaceStore.setState({
    workspaces: [
      { id: "ws-1", name: "Test", type: "team", slug: "team-1", role },
    ],
    currentWorkspaceId: "ws-1",
    loaded: true,
  });
}

describe("TriggersPage — pagination", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    cleanup();
  });

  it("sends ?page=&limit= on the list request", async () => {
    mockTriggersResponse({
      data: [],
      pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 },
    });
    await renderPage();
    const listCall = apiGetMock.mock.calls.find(
      ([url]) => url === "/triggers",
    );
    expect(listCall).toBeDefined();
    expect(listCall?.[1]?.params).toMatchObject({ page: 1, limit: 20 });
  });

  it("renders Pagination nav when totalPages > 1", async () => {
    mockTriggersResponse({
      data: [
        {
          id: "t1",
          name: "Hook A",
          type: "webhook",
          isActive: true,
          workflowId: "w1",
          workflow: { id: "w1", name: "WF" },
        },
      ],
      pagination: { page: 1, limit: 20, totalItems: 50, totalPages: 3 },
    });
    await renderPage();
    await screen.findByText("Hook A");
    expect(screen.getByRole("navigation")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "3" })).toBeInTheDocument();
  });
});

describe("TriggersPage — RBAC", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.getState().reset();
  });

  function row() {
    return {
      data: [
        {
          id: "t1",
          name: "Hook A",
          type: "webhook",
          isActive: true,
          workflowId: "w1",
          workflow: { id: "w1", name: "WF" },
        },
      ],
      pagination: { page: 1, limit: 20, totalItems: 1, totalPages: 1 },
    };
  }

  it("Editor: Add webhook 버튼·⋮ 메뉴 노출", async () => {
    setRole("editor");
    mockTriggersResponse(row());
    await renderPage();
    await screen.findByText("Hook A");
    expect(
      screen.getByRole("button", { name: /add webhook/i }),
    ).toBeInTheDocument();
    // ⋮ 메뉴 trigger (한 행 → 한 trigger)
    expect(
      screen.getByRole("button", { name: /trigger actions/i }),
    ).toBeInTheDocument();
  });

  it("workflow 이름이 slug 경로 에디터 링크로 렌더된다 (buildEditorHref, phase 2)", async () => {
    // setRole 이 활성 워크스페이스 slug "team-1" 을 시딩 → 에디터 링크에 slug 가 붙어야 한다.
    setRole("editor");
    mockTriggersResponse(row());
    await renderPage();
    const link = (await screen.findByText("WF")).closest("a");
    expect(link).toHaveAttribute("href", "/w/team-1/workflows/w1");
  });

  it("Viewer: Add webhook 비노출 (⋮ 메뉴는 read-only 항목용으로 유지)", async () => {
    setRole("viewer");
    mockTriggersResponse(row());
    await renderPage();
    await screen.findByText("Hook A");
    expect(
      screen.queryByRole("button", { name: /add webhook/i }),
    ).toBeNull();
    // ⋮ 메뉴 trigger 는 viewer 도 노출 (상세 보기·호출 이력 진입용).
    expect(
      screen.getByRole("button", { name: /trigger actions/i }),
    ).toBeInTheDocument();
  });

  // W4: viewer 가 ⋮ 메뉴를 열었을 때 "Delete"·"Activate/Deactivate" 항목이 숨겨진다
  it("Viewer: ⋮ 메뉴 열면 Delete·Activate 항목이 없다 (canEdit 가드)", async () => {
    setRole("viewer");
    mockTriggersResponse(row());
    await renderPage();
    await screen.findByText("Hook A");

    // Radix DropdownMenu 는 포인터 이벤트 기반이므로 PointerEventsCheckLevel.Never 사용
    const user = userEvent.setup({
      pointerEventsCheck: PointerEventsCheckLevel.Never,
    });
    const menuButton = screen.getByRole("button", { name: /trigger actions/i });
    await user.click(menuButton);

    // canEdit 가드 항목은 viewer 에게 렌더링되지 않아야 함
    expect(screen.queryByText(/^delete$/i)).toBeNull();
    expect(screen.queryByText(/activate/i)).toBeNull();
    expect(screen.queryByText(/deactivate/i)).toBeNull();
  });
});

// [Spec 2-trigger-list §2.1 "인증" 요소 + R-15] 인증 열 + 무인증 webhook 경고
describe("TriggersPage — 봇 토큰 안내", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.getState().reset();
  });

  it("Telegram 을 골랐을 때만 Telegram 토큰 형식 안내를 보여 준다", async () => {
    setRole("editor");
    mockTriggersResponse({
      data: [],
      pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 },
    });
    await renderPage();
    fireEvent.click(
      screen.getAllByRole("button", { name: /add webhook/i })[0],
    );
    fireEvent.click(
      await screen.findByLabelText(en.triggers.chatChannel.addChatChannelToggle),
    );
    const provider = screen.getByLabelText(en.triggers.chatChannel.provider);
    const help = en.triggers.chatChannel.botTokenFormatHelp;
    expect(screen.getByText(help)).toBeInTheDocument();

    for (const other of ["slack", "discord"]) {
      fireEvent.change(provider, { target: { value: other } });
      expect(screen.queryByText(help)).not.toBeInTheDocument();
    }
    fireEvent.change(provider, { target: { value: "telegram" } });
    expect(screen.getByText(help)).toBeInTheDocument();
  });
});

describe("TriggersPage — auth column", () => {
  const WARNING_LABEL =
    "This webhook is publicly accessible but has no authentication configured — a security risk.";
  const HMAC_CONFIG = { id: "ac-1", name: "Prod HMAC", type: "hmac" };

  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
  });

  function listBody(rows: unknown[]) {
    return {
      data: rows,
      pagination: { page: 1, limit: 20, totalItems: rows.length, totalPages: 1 },
    };
  }

  function webhookRow(authConfigId: string | null) {
    return {
      id: "t1",
      name: "Hook A",
      type: "webhook",
      isActive: true,
      workflowId: "w1",
      workflow: { id: "w1", name: "WF" },
      authConfigId,
    };
  }

  function nonWebhookRow(type: "schedule" | "manual") {
    return {
      id: "t2",
      name: type === "schedule" ? "Daily" : "Run Manually",
      type,
      isActive: true,
      workflowId: "w1",
      workflow: { id: "w1", name: "WF" },
      authConfigId: null,
    };
  }

  it("renders an Authentication column header", async () => {
    mockTriggersResponse(listBody([webhookRow(null)]));
    await renderPage();
    await screen.findByText("Hook A");
    expect(
      screen.getByRole("columnheader", { name: "Authentication" }),
    ).toBeInTheDocument();
  });

  it("webhook with a bound AuthConfig shows its type badge, no warning", async () => {
    mockTriggersResponse(listBody([webhookRow("ac-1")]), [HMAC_CONFIG]);
    await renderPage();
    await screen.findByText("Hook A");
    expect(await screen.findByText("HMAC")).toBeInTheDocument();
    expect(screen.queryByLabelText(WARNING_LABEL)).toBeNull();
  });

  it("webhook without authentication shows a security warning icon", async () => {
    mockTriggersResponse(listBody([webhookRow(null)]));
    await renderPage();
    await screen.findByText("Hook A");
    expect(screen.getByLabelText(WARNING_LABEL)).toBeInTheDocument();
  });

  it("webhook with an authConfigId not present in the list falls back to 'Configured', no warning", async () => {
    // authConfigId 가 설정돼 있으나 워크스페이스 목록에서 해석되지 않는 경우:
    // 무인증으로 오인(경고)하지 않고 'Configured' 폴백을 표시해야 한다.
    mockTriggersResponse(listBody([webhookRow("ac-missing")]), [HMAC_CONFIG]);
    await renderPage();
    await screen.findByText("Hook A");
    expect(await screen.findByText("Configured")).toBeInTheDocument();
    expect(screen.queryByLabelText(WARNING_LABEL)).toBeNull();
  });

  it.each([["schedule"], ["manual"]] as const)(
    "non-webhook (%s) without auth shows '-' and no warning",
    async (type) => {
      mockTriggersResponse(listBody([nonWebhookRow(type)]));
      await renderPage();
      await screen.findByText(type === "schedule" ? "Daily" : "Run Manually");
      expect(screen.queryByLabelText(WARNING_LABEL)).toBeNull();
    },
  );

  it("webhook with auth bound but /auth-configs query failing does not show a false warning", async () => {
    // useAuthConfigs 가 실패하면 type 해석이 불가하지만, authConfigId 가 있으므로
    // 무인증 경고를 띄우면 안 된다 ('Configured' 폴백).
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/workflows") return Promise.resolve({ data: { data: [] } });
      if (url === "/auth-configs")
        return Promise.reject(new Error("boom"));
      return Promise.resolve({ data: listBody([webhookRow("ac-1")]) });
    });
    await renderPage();
    await screen.findByText("Hook A");
    expect(await screen.findByText("Configured")).toBeInTheDocument();
    expect(screen.queryByLabelText(WARNING_LABEL)).toBeNull();
  });
});

describe("TriggersPage — inbound ?triggerId= deep-link (Spec §2.3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    cleanup();
  });

  it("opens the detail drawer for the trigger named in ?triggerId= on landing", async () => {
    // Deep-link from the schedule list's "트리거에서 보기" (→ /triggers?triggerId=…).
    currentSearchParams = new URLSearchParams("triggerId=trg-42");
    mockTriggersResponse({
      data: [],
      pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 },
    });
    await renderPage();

    const drawer = await screen.findByTestId("trigger-detail-drawer");
    expect(drawer).toHaveAttribute("data-trigger-id", "trg-42");
  });

  it("does not open the drawer when no ?triggerId= is present", async () => {
    mockTriggersResponse({
      data: [],
      pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 },
    });
    await renderPage();

    // The drawer's open state is derived synchronously from the URL param at
    // mount, so absence is observable right after the initial render.
    expect(screen.queryByTestId("trigger-detail-drawer")).toBeNull();
  });
});

// 범위를 벗어난 `?page=` 는 마지막 페이지로 옮기고 0건이면 그대로 둔다(CLE-T-4D54B5).
describe("TriggersPage — 범위를 벗어난 ?page=", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    currentSearchParams = new URLSearchParams("page=99&keep=1");
    cleanup();
  });

  it.each([
    ["3페이지까지 있으면 3페이지로 옮긴다", 45, 3, [["/triggers?page=3&keep=1"]]],
    ["0건이면 주소를 그대로 둔다", 0, 0, []],
  ])("%s", async (_label, totalItems, totalPages, calls) => {
    mockTriggersResponse({
      data: [],
      pagination: { page: 99, limit: 20, totalItems, totalPages },
    });
    await renderPage();
    await screen.findByText(en.triggers.noTriggersFound);
    expect(mockReplace.mock.calls).toEqual(calls);
  });
});
