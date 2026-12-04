// 웹채팅 콘솔 「고객 식별 검증」 영역 (CLE-WEBCHAT-IDENTITY-SECRET 「콘솔 화면」, CLE-WEBCHAT-CONSOLE REQ-WCCON-038)

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { useWorkspaceStore, type WorkspaceRole } from "@/lib/stores/workspace-store";
import {
  IdentityVerificationCard,
  IDENTITY_SECRET_REVEAL_MS,
} from "../identity-verification-card";
import { DEFAULT_DRAFT } from "../use-appearance-draft";
import type { WebChatInstance } from "../use-web-chat";

vi.mock("next/navigation", () => ({
  useParams: () => ({}),
  useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
  usePathname: () => "/web-chat",
  useSearchParams: () => new URLSearchParams(),
}));

const getMock = vi.fn();
const postMock = vi.fn();
const patchMock = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
    post: (...args: unknown[]) => postMock(...args),
    patch: (...args: unknown[]) => patchMock(...args),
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

const PLAINTEXT = "wci_plaintext_value_1234";

const BASE: WebChatInstance = {
  id: "t-1",
  name: "Support bot",
  workflowId: "wf-1",
  workflowName: "FAQ Bot",
  endpointPath: "endpoint-uuid-123",
  isActive: true,
  tokenStrategy: "per_trigger",
  appearance: { primaryColor: "#123456", headerTitle: "Saved title" },
};

const WITH_SECRET: WebChatInstance = {
  ...BASE,
  identity: {
    mode: "off",
    maskedSecret: "***abcd",
    issuedAt: "2026-12-01T00:00:00.000Z",
    previousExpiresAt: null,
  },
};

const ORG_STORE = {
  id: "int-1",
  name: "Main store",
  serviceType: "cafe24",
  scope: "organization",
};

function mockIntegrations(list: unknown[] = [ORG_STORE]) {
  getMock.mockImplementation((url: string) => {
    if (url === "/integrations") {
      return Promise.resolve({
        data: {
          data: list,
          pagination: { page: 1, limit: 100, totalItems: list.length, totalPages: 1 },
        },
      });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

function rotatedResponse(secret = PLAINTEXT) {
  return {
    data: {
      data: {
        secret,
        maskedSecret: `***${secret.slice(-4)}`,
        issuedAt: "2026-12-04T00:00:00.000Z",
        previousExpiresAt: null,
      },
    },
  };
}

function setRole(role: WorkspaceRole) {
  useWorkspaceStore.setState({
    workspaces: [{ id: "ws-1", name: "Test", type: "team", slug: "team-1", role }],
    currentWorkspaceId: "ws-1",
    loaded: true,
  });
}

async function renderCard(instance: WebChatInstance) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <IdentityVerificationCard instance={instance} draft={DEFAULT_DRAFT} />
      </QueryClientProvider>,
    );
  });
  // 출처 목록 조회가 끝날 때까지 기다린다.
  await waitFor(() => expect(memberSourceSelect()).not.toHaveAttribute("aria-busy", "true"));
}

const saveButton = () => screen.queryByRole("button", { name: "Save identity settings" });
const memberSourceSelect = () => screen.getByLabelText("Member ID source") as HTMLSelectElement;

beforeEach(() => {
  vi.clearAllMocks();
  useLocaleStore.setState({ locale: "en" });
  setRole("editor");
  mockIntegrations();
  patchMock.mockResolvedValue({ data: {} });
  cleanup();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("권한별 화면", () => {
  it("viewer 는 모드 · 출처를 바꾸지 못하고 저장 · 발급 버튼이 없다. 설치 안내는 본다", async () => {
    setRole("viewer");
    await renderCard(WITH_SECRET);

    for (const name of [/^Off/, /^Optional/, /^Required/]) {
      expect(screen.getByRole("radio", { name })).toBeDisabled();
    }
    expect(memberSourceSelect()).toBeDisabled();
    expect(saveButton()).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rotate secret" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Issue secret" })).not.toBeInTheDocument();
    expect(screen.getByText("Only admins can issue or rotate the secret")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show setup guide" })).toBeInTheDocument();
  });

  it("editor 는 모드 · 출처를 바꾸고 저장할 수 있지만 발급 · 교체 버튼은 없다", async () => {
    await renderCard(WITH_SECRET);

    expect(screen.getByRole("radio", { name: /^Optional/ })).toBeEnabled();
    expect(memberSourceSelect()).toBeEnabled();
    expect(saveButton()).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Rotate secret" })).not.toBeInTheDocument();
    expect(screen.getByText("Only admins can issue or rotate the secret")).toBeInTheDocument();
  });

  it("admin 은 시크릿이 없으면 발급, 있으면 교체 버튼을 본다", async () => {
    setRole("admin");
    await renderCard(BASE);
    expect(screen.getByRole("button", { name: "Issue secret" })).toBeInTheDocument();
    expect(screen.queryByText("Only admins can issue or rotate the secret")).not.toBeInTheDocument();
    cleanup();

    await renderCard(WITH_SECRET);
    expect(screen.getByRole("button", { name: "Rotate secret" })).toBeInTheDocument();
  });

  it("owner 도 발급 버튼을 본다(관리자 이상)", async () => {
    setRole("owner");
    await renderCard(BASE);
    expect(screen.getByRole("button", { name: "Issue secret" })).toBeInTheDocument();
  });
});

describe("모드", () => {
  it("시크릿이 없으면 선택 · 필수가 꺼지고 「시크릿을 먼저 발급하세요」를 보인다", async () => {
    await renderCard(BASE);
    expect(screen.getByRole("radio", { name: /^Off/ })).toBeEnabled();
    expect(screen.getByRole("radio", { name: /^Off/ })).toBeChecked();
    expect(screen.getByRole("radio", { name: /^Optional/ })).toBeDisabled();
    expect(screen.getByRole("radio", { name: /^Required/ })).toBeDisabled();
    expect(screen.getByText("Issue a secret first")).toBeInTheDocument();
  });

  it("저장된 모드를 선택해 보여 준다", async () => {
    await renderCard({ ...WITH_SECRET, identity: { ...WITH_SECRET.identity, mode: "required" } });
    expect(screen.getByRole("radio", { name: /^Required/ })).toBeChecked();
    expect(screen.queryByText("Issue a secret first")).not.toBeInTheDocument();
  });
});

describe("시크릿 상태", () => {
  it("없으면 「아직 발급하지 않았어요」", async () => {
    await renderCard(BASE);
    expect(screen.getByTestId("identity-secret-status")).toHaveTextContent("Not issued yet");
  });

  it("있으면 마스킹 값과 발급 시각을 보인다", async () => {
    await renderCard(WITH_SECRET);
    const status = screen.getByTestId("identity-secret-status");
    expect(status).toHaveTextContent("***abcd");
    expect(status).toHaveTextContent(/Issued /);
    expect(status).not.toHaveTextContent(/also accepted until/);
  });

  it("유예가 남았으면 이전 시크릿을 받는 시각을 더한다", async () => {
    const future = new Date(Date.now() + 3 * 3600_000).toISOString();
    await renderCard({
      ...WITH_SECRET,
      identity: { ...WITH_SECRET.identity, previousExpiresAt: future },
    });
    expect(screen.getByTestId("identity-secret-status")).toHaveTextContent(
      /The previous secret is also accepted until/,
    );
  });

  it("유예가 지났으면 이전 시크릿 안내를 보이지 않는다", async () => {
    const past = new Date(Date.now() - 3600_000).toISOString();
    await renderCard({
      ...WITH_SECRET,
      identity: { ...WITH_SECRET.identity, previousExpiresAt: past },
    });
    expect(screen.getByTestId("identity-secret-status")).not.toHaveTextContent(
      /also accepted until/,
    );
  });
});

describe("회원 ID 출처 목록", () => {
  it("조직 Cafe24 통합과 「없음」을 보이고 개인 · 다른 서비스 통합은 빼고 조회한다", async () => {
    mockIntegrations([
      ORG_STORE,
      { id: "int-2", name: "Personal store", serviceType: "cafe24", scope: "personal" },
      { id: "int-3", name: "Slack", serviceType: "slack", scope: "organization" },
    ]);
    await renderCard(WITH_SECRET);

    const options = Array.from(memberSourceSelect().options).map((o) => [o.value, o.text]);
    expect(options).toEqual([
      ["", "None"],
      ["int-1", "Main store"],
    ]);
    expect(getMock).toHaveBeenCalledWith("/integrations", {
      params: expect.objectContaining({ scope: "organization", serviceType: ["cafe24"] }),
    });
  });

  it("저장된 출처가 목록에 없으면 「찾을 수 없는 통합」으로 보인다", async () => {
    await renderCard({
      ...WITH_SECRET,
      identity: {
        ...WITH_SECRET.identity,
        memberSource: { service: "cafe24", integrationId: "int-gone" },
      },
    });
    expect(memberSourceSelect().value).toBe("int-gone");
    expect(screen.getByRole("option", { name: "Integration not found (int-gone)" })).toBeInTheDocument();
  });

  it("목록을 불러오지 못하면 안내를 보인다", async () => {
    getMock.mockRejectedValue(new Error("boom"));
    await act(async () => {
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <IdentityVerificationCard instance={WITH_SECRET} draft={DEFAULT_DRAFT} />
        </QueryClientProvider>,
      );
    });
    expect(await screen.findByText("Failed to load Cafe24 integrations")).toBeInTheDocument();
  });
});

describe("저장", () => {
  it("바꾼 것이 없으면 저장 버튼이 꺼져 있다", async () => {
    await renderCard(WITH_SECRET);
    expect(saveButton()).toBeDisabled();
  });

  it("모드와 출처를 한 PATCH 로 보내고 저장된 appearance · tokenStrategy 를 보존한다", async () => {
    await renderCard(WITH_SECRET);

    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: /^Optional/ }));
      fireEvent.change(memberSourceSelect(), { target: { value: "int-1" } });
    });
    expect(screen.getByText("You have unsaved changes")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(saveButton()!);
    });

    expect(patchMock).toHaveBeenCalledTimes(1);
    expect(patchMock).toHaveBeenCalledWith("/triggers/t-1", {
      interaction: {
        enabled: true,
        tokenStrategy: "per_trigger",
        appearance: { primaryColor: "#123456", headerTitle: "Saved title" },
        identity: {
          mode: "optional",
          memberSource: { service: "cafe24", integrationId: "int-1" },
        },
      },
    });
    expect(toastSuccess).toHaveBeenCalledWith("Customer identity settings saved");
  });

  it("「없음」을 고르면 memberSource: null 로 저장한다", async () => {
    await renderCard({
      ...WITH_SECRET,
      identity: {
        ...WITH_SECRET.identity,
        memberSource: { service: "cafe24", integrationId: "int-1" },
      },
    });

    await act(async () => {
      fireEvent.change(memberSourceSelect(), { target: { value: "" } });
    });
    await act(async () => {
      fireEvent.click(saveButton()!);
    });

    const body = patchMock.mock.calls[0][1] as {
      interaction: { identity: Record<string, unknown> };
    };
    expect(body.interaction.identity).toEqual({ mode: "off", memberSource: null });
  });

  it("모드만 바꾸면 memberSource 를 싣지 않는다(서버가 저장된 출처를 둔다)", async () => {
    await renderCard({
      ...WITH_SECRET,
      identity: {
        ...WITH_SECRET.identity,
        memberSource: { service: "cafe24", integrationId: "int-gone" },
      },
    });

    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: /^Required/ }));
    });
    await act(async () => {
      fireEvent.click(saveButton()!);
    });

    const body = patchMock.mock.calls[0][1] as {
      interaction: { identity: Record<string, unknown> };
    };
    expect(body.interaction.identity).toEqual({ mode: "required" });
  });

  it("시크릿이 없어도 「끔」 모드로 출처는 저장할 수 있다", async () => {
    await renderCard(BASE);
    await act(async () => {
      fireEvent.change(memberSourceSelect(), { target: { value: "int-1" } });
    });
    await act(async () => {
      fireEvent.click(saveButton()!);
    });
    expect(patchMock).toHaveBeenCalledWith("/triggers/t-1", {
      interaction: {
        enabled: true,
        tokenStrategy: "per_trigger",
        appearance: { primaryColor: "#123456", headerTitle: "Saved title" },
        identity: { mode: "off", memberSource: { service: "cafe24", integrationId: "int-1" } },
      },
    });
  });

  it("저장에 실패하면 오류 토스트를 보인다", async () => {
    patchMock.mockRejectedValue(new Error("400"));
    await renderCard(WITH_SECRET);
    await act(async () => {
      fireEvent.click(screen.getByRole("radio", { name: /^Optional/ }));
    });
    await act(async () => {
      fireEvent.click(saveButton()!);
    });
    expect(toastError).toHaveBeenCalledWith("Failed to save customer identity settings");
  });
});

describe("시크릿 발급 · 교체", () => {
  beforeEach(() => {
    setRole("admin");
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
      configurable: true,
    });
  });

  it("첫 발급은 확인 창 없이 빈 본문으로 부르고 평문을 복사 버튼과 함께 보인다", async () => {
    postMock.mockResolvedValue(rotatedResponse());
    await renderCard(BASE);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Issue secret" }));
    });

    expect(postMock).toHaveBeenCalledWith("/triggers/t-1/identity/rotate-secret", {});
    expect(await screen.findByTestId("identity-secret-plaintext")).toHaveTextContent(PLAINTEXT);
    expect(toastSuccess).toHaveBeenCalledWith("Secret issued");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    });
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(PLAINTEXT);
  });

  it("교체는 확인 창을 거치고 「이전 시크릿을 바로 폐기」를 본문에 싣는다", async () => {
    postMock.mockResolvedValue(rotatedResponse());
    await renderCard(WITH_SECRET);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rotate secret" }));
    });
    expect(await screen.findByText("Rotate the secret?")).toBeInTheDocument();
    expect(postMock).not.toHaveBeenCalled();

    await act(async () => {
      fireEvent.click(screen.getByRole("checkbox", { name: /Revoke the previous secret now/ }));
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rotate" }));
    });

    expect(postMock).toHaveBeenCalledWith("/triggers/t-1/identity/rotate-secret", {
      revokePrevious: true,
    });
    expect(await screen.findByTestId("identity-secret-plaintext")).toHaveTextContent(PLAINTEXT);
    expect(toastSuccess).toHaveBeenCalledWith("Secret rotated");
  });

  it("폐기를 고르지 않으면 revokePrevious: false 로 보낸다", async () => {
    postMock.mockResolvedValue(rotatedResponse());
    await renderCard(WITH_SECRET);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rotate secret" }));
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "Rotate" }));
    });
    expect(postMock).toHaveBeenCalledWith("/triggers/t-1/identity/rotate-secret", {
      revokePrevious: false,
    });
  });

  it("유예 중에 교체하면 그 전 시크릿이 바로 지워진다고 알린다", async () => {
    const future = new Date(Date.now() + 3600_000).toISOString();
    await renderCard({
      ...WITH_SECRET,
      identity: { ...WITH_SECRET.identity, previousExpiresAt: future },
    });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Rotate secret" }));
    });
    expect(
      await screen.findByText(
        "The older secret that is still accepted will be deleted right away when you rotate",
      ),
    ).toBeInTheDocument();
  });

  it("평문은 30초 뒤 가리고 다시 볼 수 없다고 알린다", async () => {
    expect(IDENTITY_SECRET_REVEAL_MS).toBe(30_000);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    postMock.mockResolvedValue(rotatedResponse());
    await renderCard(BASE);

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Issue secret" }));
    });
    await screen.findByTestId("identity-secret-plaintext");

    await act(async () => {
      vi.advanceTimersByTime(29_000);
    });
    expect(screen.getByTestId("identity-secret-plaintext")).toHaveTextContent(PLAINTEXT);

    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    expect(screen.queryByTestId("identity-secret-plaintext")).not.toBeInTheDocument();
    expect(
      screen.getByText("The secret is hidden and can't be shown again. Rotate it if you lost it"),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Copy" })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(PLAINTEXT);
  });

  it("평문 창을 닫으면 평문이 화면에서 사라진다", async () => {
    postMock.mockResolvedValue(rotatedResponse());
    await renderCard(BASE);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Issue secret" }));
    });
    await screen.findByTestId("identity-secret-plaintext");

    await act(async () => {
      // 닫기 버튼은 본문 버튼과 오른쪽 위 X 가 함께 있어 본문 버튼을 고른다.
      fireEvent.click(screen.getAllByRole("button", { name: "Close" })[0]);
    });
    await waitFor(() =>
      expect(screen.queryByTestId("identity-secret-plaintext")).not.toBeInTheDocument(),
    );
    expect(document.body.textContent).not.toContain(PLAINTEXT);
  });

  it("발급에 실패하면 오류 토스트를 보이고 평문 창을 열지 않는다", async () => {
    postMock.mockRejectedValue(new Error("403"));
    await renderCard(BASE);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Issue secret" }));
    });
    expect(toastError).toHaveBeenCalledWith("Failed to issue the secret");
    expect(screen.queryByTestId("identity-secret-plaintext")).not.toBeInTheDocument();
  });
});

describe("설치 안내", () => {
  it("펼치면 호스트 서버 예시 · identity 를 넣은 설치 스크립트 · Cafe24 안내를 보이고 평문은 넣지 않는다", async () => {
    setRole("viewer");
    await renderCard(WITH_SECRET);
    expect(screen.queryByText("Host server examples")).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Show setup guide" }));
    });

    expect(screen.getByText("Host server examples")).toBeInTheDocument();
    expect(screen.getByTestId("identity-server-example")).toHaveTextContent("createHmac('sha256'");
    const boot = screen.getByTestId("identity-boot-snippet");
    expect(boot).toHaveTextContent("endpoint-uuid-123");
    expect(boot).toHaveTextContent('"identity"');
    expect(screen.getByText("Cafe24 stores")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain("wci_");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Hide setup guide" }));
    });
    expect(screen.queryByTestId("identity-boot-snippet")).not.toBeInTheDocument();
  });
});
