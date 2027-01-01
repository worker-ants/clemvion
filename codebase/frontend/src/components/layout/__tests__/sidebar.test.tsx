/**
 * sidebar.tsx — notification 관련 컴포넌트 테스트.
 *
 * 커버 범위:
 *   1. integration_action_required 알림에 Reconnect 버튼 렌더링
 *   2. 다른 타입 알림에는 Reconnect 버튼 미노출
 *   3. 필터 칩 "통합 액션 필요" 클릭 시 해당 타입 알림만 표시
 *   4. Reconnect 버튼 클릭 시 router.push 가 올바른 경로로 호출됨
 *   5. popover 닫힘 후 재열기 시 필터가 "all" 로 리셋됨
 *
 * Sidebar 는 useRouter, useQuery, 여러 store 에 의존하므로
 * vi.mock 으로 격리하고, React Query 는 QueryClient 로직이 아닌
 * apiClient mock 으로 응답을 주입한다.
 */
import { describe, it, expect, beforeEach, vi, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";

// vi.mock 팩토리는 호이스팅 때문에 각 파일에 인라인이어야 한다 — 그 외 setup 만 공유.
// 사유: sidebar-test-utils 헤더.
import { stubMatchMedia, createWrapper } from "./sidebar-test-utils";

stubMatchMedia();

// ─── next/navigation mock ─────────────────────────────────────────────────
const mockPush = vi.fn();
vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: mockPush, back: vi.fn() }),
  usePathname: () => "/dashboard",
}));

// ─── next/link mock ───────────────────────────────────────────────────────
vi.mock("next/link", () => ({
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) => <a href={href}>{children}</a>,
}));

// ─── API client mock ──────────────────────────────────────────────────────
const apiGetMock = vi.fn();
const apiPatchMock = vi.fn().mockResolvedValue({});
const apiPostMock = vi.fn().mockResolvedValue({});
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => apiGetMock(...args),
    patch: (...args: unknown[]) => apiPatchMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
  },
}));

// ─── auth / workspace / sidebar stores mock ──────────────────────────────
vi.mock("@/lib/stores/auth-store", () => ({
  useAuthStore: (sel: (s: unknown) => unknown) =>
    sel({ user: { name: "Test User" }, logout: vi.fn() }),
}));
vi.mock("@/lib/stores/workspace-store", () => ({
  useWorkspaceStore: (sel: (s: unknown) => unknown) =>
    sel({
      workspaces: [],
      currentWorkspaceId: null,
      setWorkspaces: vi.fn(),
      switchWorkspace: vi.fn(),
    }),
}));
const sidebarState = vi.hoisted(() => ({ collapsed: false }));
vi.mock("@/lib/stores/sidebar-store", () => ({
  useSidebarStore: (sel: (s: unknown) => unknown) =>
    sel({
      collapsed: sidebarState.collapsed,
      toggleCollapse: vi.fn(),
      setIsSmall: vi.fn(),
      setIsMedium: vi.fn(),
    }),
  selectCollapsed: (s: { collapsed: boolean }) => s.collapsed,
}));

// ─── i18n mock — passthrough key as label ────────────────────────────────
vi.mock("@/lib/i18n", () => ({
  useT: () => (key: string, params?: Record<string, unknown>) =>
    params ? `${key} ${Object.values(params).join(" ")}` : key,
}));

// ─── workspace API mock ───────────────────────────────────────────────────
vi.mock("@/lib/api/workspaces", () => ({
  workspacesApi: {
    list: vi.fn().mockResolvedValue({ data: { data: [] } }),
  },
}));

// ─── auth API mock ────────────────────────────────────────────────────────
vi.mock("@/lib/api/auth", () => ({
  authApi: { logout: vi.fn() },
}));

// ─── CreateTeamWorkspaceDialog mock ──────────────────────────────────────
vi.mock("@/components/workspace/create-team-workspace-dialog", () => ({
  CreateTeamWorkspaceDialog: () => null,
}));

// ─── Logo mock ────────────────────────────────────────────────────────────
vi.mock("@/components/ui/logo", () => ({
  Logo: () => <span data-testid="logo" />,
  LogoMark: () => <span data-testid="logomark" />,
}));

// ─── workspace utils mock ─────────────────────────────────────────────────
vi.mock("@/lib/utils/workspace", () => ({
  roleLabelKey: () => "sidebar.roleLabel.member",
}));

import { Sidebar } from "../sidebar";

// ─── helpers ─────────────────────────────────────────────────────────────
type NotifFixture = {
  id: string;
  title: string;
  message: string;
  isRead: boolean;
  createdAt: string;
  type?: string;
  resourceId?: string | null;
  resourceType?: string | null;
  approvalRequestId?: string | null;
  messageCode?: string | null;
  messageParams?: Record<string, string | number> | null;
};

function mockNotifResponse(notifs: NotifFixture[]) {
  apiGetMock.mockImplementation((url: string) => {
    if (url === "/notifications?limit=10") {
      return Promise.resolve({ data: { data: notifs } });
    }
    if (url === "/notifications/unread-count") {
      return Promise.resolve({ data: { data: { count: notifs.filter(n => !n.isRead).length } } });
    }
    if (url === "/workspaces") {
      return Promise.resolve({ data: { data: [] } });
    }
    return Promise.resolve({ data: { data: [] } });
  });
}

async function renderAndOpenNotifPopover(notifs: NotifFixture[]) {
  mockNotifResponse(notifs);
  let result: ReturnType<typeof render>;
  await act(async () => {
    result = render(<Sidebar />, { wrapper: createWrapper() });
  });
  // click the bell button to open popover
  const bellButton = screen.getByRole("button", {
    name: /sidebar\.notifications/i,
  });
  await act(async () => {
    fireEvent.click(bellButton);
  });
  await waitFor(() => {
    // popover is open if notification list query data is loaded
  });
  return result!;
}

// ─── tests ───────────────────────────────────────────────────────────────
describe("Sidebar — notification UI (integration_action_required)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPush.mockReset();
  });

  afterEach(() => {
    vi.clearAllTimers();
  });

  it("shows Reconnect button for integration_action_required notification", async () => {
    await renderAndOpenNotifPopover([
      {
        id: "n1",
        title: "Integration needs reconnect",
        message: "Please reconnect",
        isRead: false,
        createdAt: new Date().toISOString(),
        type: "integration_action_required",
        resourceId: "int-abc",
        resourceType: "integration",
      },
    ]);

    await waitFor(() => {
      expect(
        screen.getByText("sidebar.notificationCta.reconnect"),
      ).toBeInTheDocument();
    });
  });

  it("does NOT show Reconnect button for execution_failed notification", async () => {
    await renderAndOpenNotifPopover([
      {
        id: "n2",
        title: "Workflow failed",
        message: "Execution failed",
        isRead: false,
        createdAt: new Date().toISOString(),
        type: "execution_failed",
        resourceId: "wf-1",
      },
    ]);

    await waitFor(() => {
      expect(screen.getByText("Workflow failed")).toBeInTheDocument();
    });
    expect(
      screen.queryByText("sidebar.notificationCta.reconnect"),
    ).not.toBeInTheDocument();
  });

  it("Reconnect button click calls router.push with correct /integrations/<id> path", async () => {
    await renderAndOpenNotifPopover([
      {
        id: "n3",
        title: "Integration needs reconnect",
        message: "Please reconnect",
        isRead: false,
        createdAt: new Date().toISOString(),
        type: "integration_action_required",
        resourceId: "int-abc-123",
        resourceType: "integration",
      },
    ]);

    await waitFor(() => {
      expect(
        screen.getByText("sidebar.notificationCta.reconnect"),
      ).toBeInTheDocument();
    });

    await act(async () => {
      fireEvent.click(screen.getByText("sidebar.notificationCta.reconnect"));
    });

    expect(mockPush).toHaveBeenCalledWith("/integrations/int-abc-123");
  });

  it("고객 요청 승인 알림을 누르면 그 요청을 연다", async () => {
    await renderAndOpenNotifPopover([
      {
        id: "n10",
        title: "Approval needed",
        message: "Return an order",
        isRead: true,
        createdAt: new Date().toISOString(),
        type: "sop_approval_requested",
        resourceId: "book-1",
        resourceType: "procedure_book",
        approvalRequestId: "request-1",
      },
    ]);
    await act(async () => {
      fireEvent.click(await screen.findByText("Approval needed"));
    });
    expect(mockPush).toHaveBeenCalledWith(
      "/procedure-books/book-1?tab=approvals&request=request-1",
    );
  });

  it("문구 코드가 있는 초대 알림은 저장된 문구 대신 사전 문구를 보인다", async () => {
    await renderAndOpenNotifPopover([
      {
        id: "n11",
        title: "Stored title",
        message: "Stored message",
        isRead: true,
        createdAt: new Date().toISOString(),
        type: "team_invite",
        resourceType: "workspace_invitation",
        resourceId: "inv-1",
        messageCode: "team-invite:with-inviter",
        messageParams: { inviterName: "Bob", workspaceName: "Acme" },
      },
    ]);
    expect(
      await screen.findByText("invitations.notification.title"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("invitations.notification.withInviter Bob Acme"),
    ).toBeInTheDocument();
    expect(screen.queryByText("Stored title")).not.toBeInTheDocument();
    expect(screen.queryByText("Stored message")).not.toBeInTheDocument();
  });

  it("filter chip 'integration-action-required' shows only that type", async () => {
    await renderAndOpenNotifPopover([
      {
        id: "n4",
        title: "Integration alert",
        message: "Action needed",
        isRead: false,
        createdAt: new Date().toISOString(),
        type: "integration_action_required",
        resourceId: "int-1",
      },
      {
        id: "n5",
        title: "Execution failed",
        message: "Workflow error",
        isRead: false,
        createdAt: new Date().toISOString(),
        type: "execution_failed",
        resourceId: "wf-1",
      },
    ]);

    await waitFor(() => {
      expect(screen.getByText("Integration alert")).toBeInTheDocument();
      expect(screen.getByText("Execution failed")).toBeInTheDocument();
    });

    // click the integration-action-required filter chip
    const chipButton = screen.getByRole("tab", {
      name: "sidebar.notificationFilter.integrationActionRequired",
    });
    await act(async () => {
      fireEvent.click(chipButton);
    });

    await waitFor(() => {
      expect(screen.getByText("Integration alert")).toBeInTheDocument();
      expect(screen.queryByText("Execution failed")).not.toBeInTheDocument();
    });
  });

  it("notifFilter resets to 'all' when popover closes via outside click (mouseDown)", async () => {
    // W5 — handleClickOutside 경로에서도 closeNotif 가 호출되어 필터가 리셋되는지
    // 회귀 가드. 토글 버튼 경로 (아래 테스트) 와 코드 경로가 다름:
    //  - 토글 버튼: toggleNotif (setNotifFilter 직접 호출)
    //  - 외부 클릭: useEffect handleClickOutside → closeNotif (setNotifFilter 직접 호출)
    await renderAndOpenNotifPopover([
      {
        id: "n8",
        title: "Integration alert",
        message: "Action needed",
        isRead: false,
        createdAt: new Date().toISOString(),
        type: "integration_action_required",
        resourceId: "int-1",
      },
      {
        id: "n9",
        title: "Execution failed",
        message: "Workflow error",
        isRead: false,
        createdAt: new Date().toISOString(),
        type: "execution_failed",
      },
    ]);

    await waitFor(() => {
      expect(screen.getByText("Integration alert")).toBeInTheDocument();
    });

    // 필터를 integration-action-required 로 변경.
    const chipButton = screen.getByRole("tab", {
      name: "sidebar.notificationFilter.integrationActionRequired",
    });
    await act(async () => {
      fireEvent.click(chipButton);
    });
    await waitFor(() => {
      expect(screen.queryByText("Execution failed")).not.toBeInTheDocument();
    });

    // popover 외부 클릭 시뮬레이션 — document.body 에 mousedown 이벤트 발사.
    // handleClickOutside 가 notifRef 밖이라고 판정해 closeNotif() 호출.
    await act(async () => {
      fireEvent.mouseDown(document.body);
    });

    // popover 가 닫혀 알림 항목이 사라졌는지 확인.
    await waitFor(() => {
      expect(screen.queryByText("Integration alert")).not.toBeInTheDocument();
    });

    // 다시 열어서 필터가 "all" 로 복귀했는지 (둘 다 보임) 확인.
    const bellButton = screen.getByRole("button", {
      name: /sidebar\.notifications/i,
    });
    await act(async () => {
      fireEvent.click(bellButton);
    });

    await waitFor(() => {
      expect(screen.getByText("Integration alert")).toBeInTheDocument();
      expect(screen.getByText("Execution failed")).toBeInTheDocument();
    });
  });

  it("notifFilter resets to 'all' after popover is closed and reopened", async () => {
    await renderAndOpenNotifPopover([
      {
        id: "n6",
        title: "Integration alert",
        message: "Action needed",
        isRead: false,
        createdAt: new Date().toISOString(),
        type: "integration_action_required",
        resourceId: "int-1",
      },
      {
        id: "n7",
        title: "Execution failed",
        message: "Workflow error",
        isRead: false,
        createdAt: new Date().toISOString(),
        type: "execution_failed",
      },
    ]);

    await waitFor(() => {
      expect(screen.getByText("Integration alert")).toBeInTheDocument();
    });

    // select integration-action-required filter
    const chipButton = screen.getByRole("tab", {
      name: "sidebar.notificationFilter.integrationActionRequired",
    });
    await act(async () => {
      fireEvent.click(chipButton);
    });

    await waitFor(() => {
      expect(screen.queryByText("Execution failed")).not.toBeInTheDocument();
    });

    // close the popover by clicking the bell button again
    const bellButton = screen.getByRole("button", {
      name: /sidebar\.notifications/i,
    });
    await act(async () => {
      fireEvent.click(bellButton);
    });

    // reopen the popover
    await act(async () => {
      fireEvent.click(bellButton);
    });

    // after reopen, both items should be visible (filter reset to "all")
    await waitFor(() => {
      expect(screen.getByText("Integration alert")).toBeInTheDocument();
      expect(screen.getByText("Execution failed")).toBeInTheDocument();
    });
  });
});

// 접힌 사이드바는 아이콘과 배지만 그린다. 이름이 `title` 에만 있으면 배지가 뜬 뒤 버튼 이름이
// 배지 숫자("1")로 바뀐다. 버튼 내용이 `title` 보다 먼저 이름이 되기 때문이다(CLE-T-W2GMJH).
describe("Sidebar — 알림 벨의 접근 가능한 이름", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    sidebarState.collapsed = false;
  });

  it.each([
    ["접힌", true],
    ["펼친", false],
  ])("%s 상태에서 배지가 떠도 이름에 알림이 남는다", async (_label, collapsed) => {
    sidebarState.collapsed = collapsed;
    mockNotifResponse([
      {
        id: "n1",
        title: "t",
        message: "m",
        isRead: false,
        createdAt: "2026-11-26T00:00:00Z",
      },
    ]);
    await act(async () => {
      render(<Sidebar />, { wrapper: createWrapper() });
    });

    const badge = await screen.findByText("1");
    expect(badge.closest("button")).toHaveAccessibleName(
      /sidebar\.notifications.*1/,
    );
  });
});

// 접힌 상태에서는 접기 버튼이 아이콘뿐이고 사용자 메뉴 버튼이 이니셜뿐이었다(CLE-T-2XVN62).
describe("Sidebar — 접기 · 사용자 메뉴 버튼의 접근 가능한 이름", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockNotifResponse([]);
  });

  afterEach(() => {
    sidebarState.collapsed = false;
  });

  async function renderSidebar(collapsed: boolean) {
    sidebarState.collapsed = collapsed;
    await act(async () => {
      render(<Sidebar />, { wrapper: createWrapper() });
    });
  }

  it.each([
    ["접힌", true, "sidebar.expand", "false"],
    ["펼친", false, "sidebar.collapse", "true"],
  ])(
    "%s 상태의 접기 버튼은 누르면 할 일을 이름으로 갖고 펼침 여부를 알린다",
    async (_label, collapsed, name, expanded) => {
      await renderSidebar(collapsed);
      expect(screen.getByRole("button", { name })).toHaveAttribute(
        "aria-expanded",
        expanded,
      );
    },
  );

  it.each([
    ["접힌", true],
    ["펼친", false],
  ])(
    "%s 상태의 사용자 메뉴 버튼은 메뉴임을 이름으로 알리고 열림 여부를 알린다",
    async (_label, collapsed) => {
      await renderSidebar(collapsed);
      const button = screen.getByRole("button", {
        name: "sidebar.aria.userMenu Test User",
      });
      expect(button).toHaveAttribute("aria-expanded", "false");

      fireEvent.click(button);
      expect(button).toHaveAttribute("aria-expanded", "true");
    },
  );
});
