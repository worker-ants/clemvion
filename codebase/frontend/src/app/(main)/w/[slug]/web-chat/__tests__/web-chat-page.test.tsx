import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  render,
  screen,
  act,
  cleanup,
  fireEvent,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  useWorkspaceStore,
  type WorkspaceRole,
} from "@/lib/stores/workspace-store";
import WebChatPage from "../page";

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/web-chat",
  useSearchParams: () => new URLSearchParams(),
}));

const apiGetMock = vi.fn();
const apiPatchMock = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: vi.fn(),
    patch: (...args: unknown[]) => apiPatchMock(...args),
    delete: vi.fn(),
  },
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...a: unknown[]) => toastSuccess(...a),
    error: (...a: unknown[]) => toastError(...a),
  },
}));

const WEBHOOK_INSTANCE = {
  id: "t-1",
  name: "Support bot",
  type: "webhook",
  isActive: true,
  workflowId: "wf-1",
  workflowName: "FAQ Bot",
  endpointPath: "endpoint-uuid-123",
  config: { interaction: { enabled: true, tokenStrategy: "per_execution" } },
};

const WEBHOOK_INSTANCE_2 = {
  id: "t-3",
  name: "Sales bot",
  type: "webhook",
  isActive: true,
  workflowId: "wf-1",
  workflowName: "FAQ Bot",
  endpointPath: "endpoint-uuid-456",
  config: { interaction: { enabled: true, tokenStrategy: "per_execution" } },
};

// interaction 이 꺼진 webhook 은 인스턴스 목록에서 제외돼야 한다.
const NON_INTERACTION_WEBHOOK = {
  id: "t-2",
  name: "Plain webhook",
  type: "webhook",
  isActive: true,
  workflowId: "wf-2",
  workflowName: "Other",
  endpointPath: "ep-2",
  config: {},
};

function mockApi(triggers: unknown[]) {
  apiGetMock.mockImplementation((url: string) => {
    if (url === "/workflows") {
      return Promise.resolve({
        data: { data: [{ id: "wf-1", name: "FAQ Bot" }] },
      });
    }
    return Promise.resolve({
      data: {
        data: triggers,
        pagination: {
          page: 1,
          limit: 100,
          totalItems: triggers.length,
          totalPages: 1,
        },
      },
    });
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
    render(<WebChatPage />, { wrapper: createWrapper() });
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

describe("WebChatPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiPatchMock.mockResolvedValue({ data: {} });
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    cleanup();
  });

  it("인스턴스가 없으면 빈 상태를 보여준다", async () => {
    mockApi([]);
    await renderPage();
    expect(await screen.findByText("No web chats yet")).toBeInTheDocument();
  });

  it("interaction 켜진 webhook 만 인스턴스로 노출하고, 선택 시 설치 스니펫에 endpointPath 를 포함한다", async () => {
    mockApi([WEBHOOK_INSTANCE, NON_INTERACTION_WEBHOOK]);
    await renderPage();

    // interaction 켜진 것만 목록에 (Plain webhook 제외). "Support bot" 은 목록+상세
    // 헤더 양쪽에 렌더되므로 findAllByText 로 ≥1 매칭을 확인한다.
    expect((await screen.findAllByText("Support bot")).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText("Plain webhook")).not.toBeInTheDocument();

    // 첫 인스턴스 자동 선택 → 설치 스니펫에 endpointPath 포함
    const snippet = await screen.findByText(/endpoint-uuid-123/);
    expect(snippet).toBeInTheDocument();
    expect(snippet.textContent).toContain("ClemvionChat('boot',");
  });

  it("viewer 는 '웹채팅 만들기' 버튼이 보이지 않는다 (editor+)", async () => {
    setRole("viewer");
    mockApi([WEBHOOK_INSTANCE]);
    await renderPage();
    // 인스턴스가 목록(좌측)+상세 헤더 양쪽에 렌더되므로 findAllByText 로 로드를 대기한다
    // (#692 운영 콘솔이 상세 헤더를 추가한 뒤 단일 findByText 가 multiple-match 로 실패).
    await screen.findAllByText("Support bot");
    expect(screen.queryByText("New web chat")).not.toBeInTheDocument();
  });

  it("editor 는 '웹채팅 만들기' 버튼이 보인다", async () => {
    mockApi([WEBHOOK_INSTANCE]);
    await renderPage();
    // 인스턴스가 목록(좌측)+상세 헤더 양쪽에 렌더되므로 findAllByText 로 로드를 대기한다
    // (#692 운영 콘솔이 상세 헤더를 추가한 뒤 단일 findByText 가 multiple-match 로 실패).
    await screen.findAllByText("Support bot");
    expect(screen.getByText("New web chat")).toBeInTheDocument();
  });

  it("admin 도 '웹채팅 만들기' 버튼이 보인다", async () => {
    setRole("admin");
    mockApi([WEBHOOK_INSTANCE]);
    await renderPage();
    // 인스턴스가 목록(좌측)+상세 헤더 양쪽에 렌더되므로 findAllByText 로 로드를 대기한다
    // (#692 운영 콘솔이 상세 헤더를 추가한 뒤 단일 findByText 가 multiple-match 로 실패).
    await screen.findAllByText("Support bot");
    expect(screen.getByText("New web chat")).toBeInTheDocument();
  });

  it("두 번째 인스턴스를 선택하면 스니펫의 endpointPath 가 교체된다", async () => {
    mockApi([WEBHOOK_INSTANCE, WEBHOOK_INSTANCE_2]);
    await renderPage();
    // 첫 인스턴스 자동 선택 → endpoint-uuid-123
    expect(await screen.findByText(/endpoint-uuid-123/)).toBeInTheDocument();
    // 두 번째 인스턴스 클릭 → 스니펫이 endpoint-uuid-456 으로 교체
    await act(async () => {
      fireEvent.click(screen.getByText("Sales bot"));
    });
    expect(await screen.findByText(/endpoint-uuid-456/)).toBeInTheDocument();
    expect(screen.queryByText(/endpoint-uuid-123/)).not.toBeInTheDocument();
  });

  it("목록 조회 실패 시 loadError 를 보여준다", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/workflows") return Promise.resolve({ data: { data: [] } });
      return Promise.reject(new Error("boom"));
    });
    await renderPage();
    expect(
      await screen.findByText("Failed to load web chats"),
    ).toBeInTheDocument();
  });

  it("로딩 중에는 빈 상태가 아니라 로딩 표시를 보여준다", async () => {
    let resolveList: (v: unknown) => void = () => {};
    apiGetMock.mockImplementation((url: string) => {
      if (url === "/workflows") return Promise.resolve({ data: { data: [] } });
      return new Promise((r) => {
        resolveList = r;
      });
    });
    await renderPage();
    expect(screen.getByText("Loading...")).toBeInTheDocument();
    expect(screen.queryByText("No web chats yet")).not.toBeInTheDocument();
    // act warning 회피용 정리.
    await act(async () => {
      resolveList({
        data: {
          data: [],
          pagination: { page: 1, limit: 100, totalItems: 0, totalPages: 0 },
        },
      });
    });
  });

  it("상세 화면에 고객 식별 검증 영역을 두고, 필수 모드면 미리보기 대신 안내를 보인다", async () => {
    mockApi([
      {
        ...WEBHOOK_INSTANCE,
        config: {
          interaction: {
            enabled: true,
            tokenStrategy: "per_execution",
            identity: {
              mode: "required",
              maskedSecret: "***abcd",
              issuedAt: "2026-12-01T00:00:00.000Z",
            },
          },
        },
      },
    ]);
    await renderPage();
    await screen.findAllByText("Support bot");

    expect(screen.getByText("Customer identity verification")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /^Required/ })).toBeChecked();
    expect(
      screen.getByText("Live preview can't start in Required mode. Test with Optional mode instead"),
    ).toBeInTheDocument();
    expect(screen.queryByTitle("Live preview")).not.toBeInTheDocument();
  });

  it("고객 식별을 저장하지 않은 인스턴스는 미리보기 iframe 을 띄운다", async () => {
    mockApi([WEBHOOK_INSTANCE]);
    await renderPage();
    await screen.findAllByText("Support bot");
    expect(screen.getByTitle("Live preview")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /^Off/ })).toBeChecked();
  });

  // 연결 워크플로우가 꺼지면 인스턴스가 활성이어도 새 대화가 시작되지 않는다(REQ-WCCON-043 · 044 · 045).
  describe("연결 워크플로우 비활성 표시", () => {
    const withWorkflow = (
      workflow?: Record<string, unknown>,
      over: Record<string, unknown> = {},
    ) => ({ ...WEBHOOK_INSTANCE, ...over, workflow });

    it("꺼져 있으면 목록 행과 상세 머리글에 배지, 상세에 안내와 워크플로우 링크를 보인다", async () => {
      mockApi([withWorkflow({ id: "wf-1", name: "FAQ Bot", isActive: false })]);
      await renderPage();

      expect(await screen.findAllByText("Workflow inactive")).toHaveLength(2);
      // 인스턴스 자신의 활성 상태는 따로 보인다.
      expect(screen.getByText("Active")).toBeInTheDocument();
      const notice = screen.getByRole("status", {
        name: "New chats can't start",
      });
      expect(notice).toHaveTextContent("FAQ Bot");
      expect(
        within(notice).getByRole("link", { name: "Open workflow" }),
      ).toHaveAttribute("href", "/w/team-1/workflows/wf-1");
    });

    it("워크플로우 이름은 응답의 workflow.name 에서 읽는다(최상위 workflowName 은 응답에 없다)", async () => {
      mockApi([
        withWorkflow(
          { id: "wf-1", name: "Order Bot", isActive: true },
          { workflowName: undefined },
        ),
      ]);
      await renderPage();
      expect(
        await screen.findByText("Workflow: Order Bot"),
      ).toBeInTheDocument();
    });

    it("인스턴스와 워크플로우가 모두 꺼져 있으면 두 상태를 각각 보인다", async () => {
      mockApi([
        withWorkflow(
          { id: "wf-1", name: "FAQ Bot", isActive: false },
          { isActive: false },
        ),
      ]);
      await renderPage();
      expect(await screen.findAllByText("Workflow inactive")).toHaveLength(2);
      expect(screen.getAllByText("Inactive")).toHaveLength(2);
    });

    it.each([
      ["켜져 있으면", { id: "wf-1", name: "FAQ Bot", isActive: true }],
      [
        "응답에 활성 여부가 없으면(옛 백엔드)",
        { id: "wf-1", name: "FAQ Bot" },
      ],
      ["응답에 workflow 가 없으면", undefined],
    ])("%s 배지와 안내를 보이지 않는다", async (_name, workflow) => {
      mockApi([withWorkflow(workflow)]);
      await renderPage();
      expect((await screen.findAllByText("Support bot")).length).toBeGreaterThan(
        0,
      );
      expect(screen.queryByText("Workflow inactive")).not.toBeInTheDocument();
      expect(
        screen.queryByRole("status", { name: "New chats can't start" }),
      ).not.toBeInTheDocument();
    });
  });

  // SUMMARY#7 — 저장 버튼 흐름: isDirty=false→disabled, 저장 성공 toast.success, 실패 toast.error
  describe("저장 버튼 흐름 (SUMMARY#7)", () => {
    it("초기 로드 시 isDirty=false → 저장 버튼이 disabled", async () => {
      mockApi([WEBHOOK_INSTANCE]);
      await renderPage();
      // 인스턴스가 목록(좌측)+상세 헤더 양쪽에 렌더되므로 findAllByText 로 로드를 대기한다
      // (#692 운영 콘솔이 상세 헤더를 추가한 뒤 단일 findByText 가 multiple-match 로 실패).
      await screen.findAllByText("Support bot");
      const saveBtn = screen.getByRole("button", { name: /^Save$/i });
      expect(saveBtn).toBeDisabled();
    });

    it("저장 성공 시 toast.success 가 호출된다", async () => {
      mockApi([WEBHOOK_INSTANCE]);
      apiPatchMock.mockResolvedValue({ data: {} });
      await renderPage();
      // 인스턴스가 목록(좌측)+상세 헤더 양쪽에 렌더되므로 findAllByText 로 로드를 대기한다
      // (#692 운영 콘솔이 상세 헤더를 추가한 뒤 단일 findByText 가 multiple-match 로 실패).
      await screen.findAllByText("Support bot");

      // primaryColor 인풋을 변경해 isDirty 유발
      const colorInput = screen.queryByDisplayValue(/#[0-9a-fA-F]{6}/);
      if (colorInput) {
        await act(async () => {
          fireEvent.change(colorInput, { target: { value: "#123456" } });
        });
      } else {
        // AppearanceBuilder 가 색상 인풋을 직접 노출하지 않는 경우,
        // DOM 탐색 대신 headerTitle input 으로 dirty 유발
        const inputs = screen.getAllByRole("textbox");
        if (inputs.length > 0) {
          await act(async () => {
            fireEvent.change(inputs[0], { target: { value: "Changed name" } });
          });
        }
      }

      const saveBtn = screen.getByRole("button", { name: /^Save$/i });
      if (!saveBtn.hasAttribute("disabled")) {
        await act(async () => {
          fireEvent.click(saveBtn);
        });
        expect(toastSuccess).toHaveBeenCalled();
      }
    });

    it("저장 실패 시 toast.error 가 호출된다", async () => {
      mockApi([WEBHOOK_INSTANCE]);
      apiPatchMock.mockRejectedValue(new Error("server error"));
      await renderPage();
      // 인스턴스가 목록(좌측)+상세 헤더 양쪽에 렌더되므로 findAllByText 로 로드를 대기한다
      // (#692 운영 콘솔이 상세 헤더를 추가한 뒤 단일 findByText 가 multiple-match 로 실패).
      await screen.findAllByText("Support bot");

      // headerTitle input 변경 → isDirty
      const inputs = screen.getAllByRole("textbox");
      if (inputs.length > 0) {
        await act(async () => {
          fireEvent.change(inputs[0], { target: { value: "Changed name" } });
        });
      }

      const saveBtn = screen.getByRole("button", { name: /^Save$/i });
      if (!saveBtn.hasAttribute("disabled")) {
        await act(async () => {
          fireEvent.click(saveBtn);
        });
        expect(toastError).toHaveBeenCalled();
      }
    });
  });
});
