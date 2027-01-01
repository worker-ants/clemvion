import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import {
  act,
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  useWorkspaceStore,
  type WorkspaceRole,
} from "@/lib/stores/workspace-store";
import type { AuthConfigOption } from "../auth-config-select";

const apiGetMock = vi.fn();
const apiPatchMock = vi.fn();
const apiPostMock = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...args: unknown[]) => apiGetMock(...args),
    post: (...args: unknown[]) => apiPostMock(...args),
    patch: (...args: unknown[]) => apiPatchMock(...args),
    delete: vi.fn(),
  },
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

import { en } from "@/lib/i18n/dict/en";
import { TriggerDetailDrawer } from "../trigger-detail-drawer";

/**
 * "Edit" 버튼은 Overview·Webhook·EIA 카드에 각각 존재한다(라벨 모두 "Edit").
 * 타이틀 텍스트로 카드 헤더(타이틀의 부모 = CardHeader)를 찾아 그 안의 Edit
 * 버튼만 집어, DOM 구조 가정을 이 헬퍼 한 곳으로 격리한다.
 */
function cardEditButton(cardTitle: string): HTMLElement {
  const header = screen.getByText(cardTitle).parentElement;
  if (!header) throw new Error(`card header not found for: ${cardTitle}`);
  return within(header).getByRole("button", { name: "Edit" });
}

type TriggerData = Record<string, unknown> & { id: string; type: string };

const WEBHOOK_TRIGGER: TriggerData = {
  id: "t-1",
  name: "order-hook",
  type: "webhook",
  isActive: true,
  workflowId: "wf-1",
  workflowName: "Order flow",
  endpointPath: "order-abc",
  authConfigId: null,
};

const SCHEDULE_TRIGGER: TriggerData = {
  id: "t-2",
  name: "nightly",
  type: "schedule",
  isActive: false,
  workflowId: "wf-2",
  workflowName: "Nightly job",
  cronExpression: "0 0 * * *",
  timezone: "UTC",
};

const MANUAL_TRIGGER: TriggerData = {
  id: "t-3",
  name: "manual-run",
  type: "manual",
  isActive: true,
  workflowId: "wf-3",
  workflowName: "Manual flow",
};

const NOTIFYING_TRIGGER: TriggerData = {
  ...WEBHOOK_TRIGGER,
  config: {
    notification: {
      url: "https://receiver.example/hook",
      events: ["execution.completed"],
    },
  },
};

const CHATCHANNEL_TRIGGER: TriggerData = {
  id: "t-4",
  name: "tg-bot",
  type: "webhook",
  isActive: true,
  workflowId: "wf-4",
  workflowName: "Bot flow",
  endpointPath: "tg-abc",
  authConfigId: null,
  config: {
    chatChannel: {
      provider: "telegram",
      hasBotToken: true,
      rateLimitPerMinute: 60,
    },
  },
};

/**
 * Routes apiClient.get by URL: trigger detail + auth-configs are the only
 * endpoints the drawer reads. A `/history` call would mean the removed Recent
 * Calls card regressed (case 5).
 */
function mockApi(trigger: TriggerData | null, authConfigs: AuthConfigOption[]) {
  apiGetMock.mockImplementation((url: string) => {
    if (typeof url === "string" && url.startsWith("/auth-configs")) {
      return Promise.resolve({ data: { data: authConfigs } });
    }
    if (trigger && url === `/triggers/${trigger.id}`) {
      return Promise.resolve({ data: { data: trigger } });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

function renderDrawer(
  override?: Partial<Parameters<typeof TriggerDetailDrawer>[0]>,
) {
  const triggerId = override?.triggerId ?? "t-1";
  const props = {
    triggerId,
    open: true,
    onClose: vi.fn(),
    ...override,
  } as const;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <TriggerDetailDrawer {...props} />
    </QueryClientProvider>,
  );
  return props;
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

describe("TriggerDetailDrawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    useLocaleStore.setState({ locale: "en" });
    useWorkspaceStore.getState().reset();
    setRole("editor");
  });

  // 전역 store 변조가 다른 테스트 파일로 누수되지 않도록 teardown 에서 리셋.
  afterEach(() => {
    cleanup();
    useWorkspaceStore.getState().reset();
    useLocaleStore.setState({ locale: "ko" });
  });

  // Case 1 — query gated by `!!triggerId && open`.
  it("triggerId=null 이면 API 를 호출하지 않는다", () => {
    mockApi(WEBHOOK_TRIGGER, []);
    renderDrawer({ triggerId: null });
    expect(apiGetMock).not.toHaveBeenCalled();
  });

  it("open=false 이면 API 를 호출하지 않는다", () => {
    mockApi(WEBHOOK_TRIGGER, []);
    renderDrawer({ open: false });
    expect(apiGetMock).not.toHaveBeenCalled();
  });

  // Case 2 — trigger 미발견(조회 실패) 시 notFound 메시지.
  it("trigger 조회 실패 시 notFound 메시지를 렌더링한다", async () => {
    apiGetMock.mockImplementation((url: string) => {
      if (typeof url === "string" && url.startsWith("/auth-configs")) {
        return Promise.resolve({ data: { data: [] } });
      }
      return Promise.reject(new Error("not found"));
    });
    renderDrawer({ triggerId: "missing" });
    expect(
      await screen.findByText("Trigger not found."),
    ).toBeInTheDocument();
  });

  // Case 3 — webhook: Webhook + External Interaction 렌더, Schedule 미렌더.
  it("type=webhook 이면 Webhook·External Interaction 카드를 렌더하고 Schedule 카드는 미렌더한다", async () => {
    mockApi(WEBHOOK_TRIGGER, []);
    renderDrawer();
    expect(
      await screen.findByText("Webhook Configuration"),
    ).toBeInTheDocument();
    expect(screen.getByText("External Interaction")).toBeInTheDocument();
    expect(
      screen.queryByText("Schedule Configuration"),
    ).not.toBeInTheDocument();
  });

  // Case 4 — schedule: Schedule 카드만, Webhook 미렌더.
  it("type=schedule 이면 Schedule 카드만 렌더하고 Webhook 카드는 미렌더한다", async () => {
    mockApi(SCHEDULE_TRIGGER, []);
    renderDrawer({ triggerId: "t-2" });
    expect(
      await screen.findByText("Schedule Configuration"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Webhook Configuration"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("External Interaction")).not.toBeInTheDocument();
  });

  // Case 4b — manual: webhook 전용 카드(Webhook / EIA / Chat Channel) 와
  // Schedule 카드 모두 미렌더. Overview 만 노출된다.
  it("type=manual 이면 Webhook·External Interaction·Chat Channel·Schedule 카드를 모두 미렌더한다", async () => {
    mockApi(MANUAL_TRIGGER, []);
    renderDrawer({ triggerId: "t-3" });
    expect(await screen.findByText("Overview")).toBeInTheDocument();
    expect(
      screen.queryByText("Webhook Configuration"),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("External Interaction")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Chat Channel (Telegram, etc.)"),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Schedule Configuration"),
    ).not.toBeInTheDocument();
  });

  // Case 4c — viewer 역할에서는 어떤 카드의 Edit 버튼도 노출되지 않는다
  // (useHasRole("editor") gate). 읽기는 가능하되 편집 진입점 숨김.
  it("viewer 역할이면 카드 Edit 버튼이 노출되지 않는다", async () => {
    setRole("viewer");
    mockApi(WEBHOOK_TRIGGER, []);
    renderDrawer();
    await screen.findByText("Webhook Configuration");
    expect(
      screen.queryByRole("button", { name: "Edit" }),
    ).not.toBeInTheDocument();
  });

  // Case 5 — Recent Calls 제거 회귀 가드: /history 호출 없음.
  it("Recent Calls 카드가 제거되어 /history 를 호출하지 않는다", async () => {
    mockApi(WEBHOOK_TRIGGER, []);
    renderDrawer();
    await screen.findByText("Webhook Configuration");
    const historyCalls = apiGetMock.mock.calls.filter(
      (call) => typeof call[0] === "string" && call[0].includes("/history"),
    );
    expect(historyCalls).toHaveLength(0);
  });

  // Case 6 — AuthConfig selector (inline authType 필드 폐지, R-14).
  it("연결된 AuthConfig 가 read 모드에서 이름·type chip 으로 표시된다", async () => {
    const linked: AuthConfigOption = {
      id: "ac-1",
      name: "Partner HMAC",
      type: "hmac",
    };
    mockApi({ ...WEBHOOK_TRIGGER, authConfigId: "ac-1" }, [linked]);
    renderDrawer();
    expect(
      await screen.findByText(/Partner HMAC · HMAC/),
    ).toBeInTheDocument();
  });

  it("authConfigId 가 없으면 '인증 없음' 배지를 표시한다", async () => {
    mockApi({ ...WEBHOOK_TRIGGER, authConfigId: null }, []);
    renderDrawer();
    await screen.findByText("Webhook Configuration");
    expect(screen.getByText("No authentication")).toBeInTheDocument();
  });

  it("Webhook 편집 모드에서 AuthConfig selector (드롭다운 + 새 인증 설정 링크) 가 노출된다", async () => {
    const linked: AuthConfigOption = {
      id: "ac-1",
      name: "Partner HMAC",
      type: "hmac",
    };
    mockApi({ ...WEBHOOK_TRIGGER, authConfigId: null }, [linked]);
    renderDrawer();
    await screen.findByText("Webhook Configuration");

    fireEvent.click(cardEditButton("Webhook Configuration"));

    await waitFor(() => {
      // 드롭다운 option: "인증 없음" + 등록된 AuthConfig.
      expect(
        screen.getByRole("option", { name: "No authentication" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("option", { name: /Partner HMAC · HMAC/ }),
      ).toBeInTheDocument();
    });
    expect(
      screen.getByText("+ Create a new auth config"),
    ).toBeInTheDocument();
  });

  // Case 7 — Enabled 배지 i18n.
  it("isActive=true 이면 Active 배지를 렌더한다", async () => {
    mockApi({ ...WEBHOOK_TRIGGER, isActive: true }, []);
    renderDrawer();
    expect(await screen.findByText("Active")).toBeInTheDocument();
  });

  it("isActive=false 이면 Inactive 배지를 렌더한다", async () => {
    mockApi(SCHEDULE_TRIGGER, []);
    renderDrawer({ triggerId: "t-2" });
    expect(await screen.findByText("Inactive")).toBeInTheDocument();
  });

  // W3 — ExternalInteractionCard.handleSave 의 useMutation 전환 검증.
  // (저장 → PATCH 발행 → 성공 시 read 모드 복귀 / 실패 시 edit 모드 유지)
  it("External Interaction 저장 성공 시 PATCH 를 발행하고 read 모드로 복귀한다", async () => {
    mockApi(WEBHOOK_TRIGGER, []);
    apiPatchMock.mockResolvedValueOnce({ data: {} });
    renderDrawer();
    await screen.findByText("External Interaction");

    fireEvent.click(cardEditButton("External Interaction"));
    const eiaHeader = screen.getByText("External Interaction").parentElement!;
    fireEvent.click(within(eiaHeader).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(apiPatchMock).toHaveBeenCalledWith(
        "/triggers/t-1",
        expect.objectContaining({
          interaction: expect.objectContaining({
            enabled: expect.any(Boolean),
            tokenStrategy: expect.any(String),
          }),
        }),
      );
    });
    expect(toastSuccess).toHaveBeenCalled();
    // read 모드 복귀 → Save 버튼 사라지고 Edit 재노출.
    await waitFor(() => {
      expect(
        within(
          screen.getByText("External Interaction").parentElement!,
        ).queryByRole("button", { name: "Save" }),
      ).not.toBeInTheDocument();
    });
  });

  // 근거: [트리거 관리 「상세 드로어」](CLE-TRIG-MANAGE-UI#상세-드로어) 외부 인터랙션 카드 —
  // 저장 응답에 실린 첫 알림 서명 시크릿 평문을 한 번 보여 준다. 서버는 다시 보여 주지 않는다.
  it("External Interaction 저장 응답에 첫 알림 서명 시크릿이 있으면 한 번 보여 준다", async () => {
    mockApi(WEBHOOK_TRIGGER, []);
    apiPatchMock.mockResolvedValueOnce({
      data: {
        data: {
          id: "t-1",
          secrets: { notificationSigningSecret: "wsk_issued_once" },
        },
      },
    });
    renderDrawer();
    await screen.findByText("External Interaction");

    fireEvent.click(cardEditButton("External Interaction"));
    const eiaHeader = screen.getByText("External Interaction").parentElement!;
    fireEvent.click(within(eiaHeader).getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText("New notification signing secret (shown once)"),
    ).toBeInTheDocument();
    // 가려 둔 채로 보여 준다 — «표시» 를 눌러야 평문이 보인다.
    expect(screen.queryByText("wsk_issued_once")).not.toBeInTheDocument();
  });

  // 근거: [트리거 관리 「상세 드로어」](CLE-TRIG-MANAGE-UI#상세-드로어) · CLE-T-EQDYC1 — 인터랙션을
  // per_trigger 로 처음 켠 저장 응답에 실린 트리거 단위 토큰 평문도 한 번 보여 준다.
  it("External Interaction 저장 응답에 트리거 단위 토큰이 있으면 한 번 보여 준다", async () => {
    mockApi(WEBHOOK_TRIGGER, []);
    apiPatchMock.mockResolvedValueOnce({
      data: {
        data: { id: "t-1", secrets: { interactionToken: "itk_issued_once" } },
      },
    });
    renderDrawer();
    await screen.findByText("External Interaction");

    fireEvent.click(cardEditButton("External Interaction"));
    const eiaHeader = screen.getByText("External Interaction").parentElement!;
    fireEvent.click(within(eiaHeader).getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText("New per-trigger token (shown once)"),
    ).toBeInTheDocument();
    expect(screen.queryByText("itk_issued_once")).not.toBeInTheDocument();
    expect(
      screen.queryByText("New notification signing secret (shown once)"),
    ).not.toBeInTheDocument();
  });

  it("External Interaction 저장 응답에 두 비밀이 함께 있으면 상자를 둘 다 보여 준다", async () => {
    mockApi(WEBHOOK_TRIGGER, []);
    apiPatchMock.mockResolvedValueOnce({
      data: {
        data: {
          id: "t-1",
          secrets: {
            notificationSigningSecret: "wsk_issued_once",
            interactionToken: "itk_issued_once",
          },
        },
      },
    });
    renderDrawer();
    await screen.findByText("External Interaction");

    fireEvent.click(cardEditButton("External Interaction"));
    const eiaHeader = screen.getByText("External Interaction").parentElement!;
    fireEvent.click(within(eiaHeader).getByRole("button", { name: "Save" }));

    expect(
      await screen.findByText("New notification signing secret (shown once)"),
    ).toBeInTheDocument();
    expect(
      screen.getByText("New per-trigger token (shown once)"),
    ).toBeInTheDocument();
  });

  it.each([
    ["telegram", true],
    ["slack", false],
    ["discord", false],
  ])(
    "재발급 창의 Telegram 토큰 형식 안내: %s → %s",
    async (provider, shown) => {
      mockApi(
        {
          ...CHATCHANNEL_TRIGGER,
          config: { chatChannel: { provider, hasBotToken: true } },
        },
        [],
      );
      renderDrawer({ triggerId: "t-4" });
      fireEvent.click(
        await screen.findByRole("button", {
          name: en.triggers.chatChannel.rotateBotToken,
        }),
      );
      expect(
        screen.getByText(en.triggers.chatChannel.rotateBotTokenConfirm),
      ).toBeInTheDocument();
      expect(
        screen.queryAllByText(en.triggers.chatChannel.botTokenFormatHelp),
      ).toHaveLength(shown ? 1 : 0);
    },
  );

  // 한 번만 보여 주는 평문은 한 상태에 모여 있다(CLE-T-EQDYC1). 상자마다 60초 타이머가 따로 돌고
  // 한 상자가 사라져도 다른 종류의 상자는 남는다.
  it("먼저 띄운 상자가 60초 뒤 사라져도 나중에 받은 회전 결과 상자는 남는다", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const confirmSpy = vi.spyOn(window, "confirm").mockReturnValue(true);
    try {
      mockApi(NOTIFYING_TRIGGER, []);
      apiPatchMock.mockResolvedValueOnce({
        data: {
          data: {
            id: "t-1",
            secrets: { notificationSigningSecret: "wsk_issued_once" },
          },
        },
      });
      apiPostMock.mockResolvedValueOnce({
        data: {
          data: { secret: "wsk_rotated", rotatedAt: "2026-10-17T00:00:00Z" },
        },
      });
      renderDrawer();
      await screen.findByText("External Interaction");

      fireEvent.click(cardEditButton("External Interaction"));
      const eiaHeader = screen.getByText("External Interaction").parentElement!;
      fireEvent.click(within(eiaHeader).getByRole("button", { name: "Save" }));
      await screen.findByText("New notification signing secret (shown once)");

      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      fireEvent.click(await screen.findByRole("button", { name: "Rotate secret" }));
      expect(
        await screen.findByText("New secret (shown once)"),
      ).toBeInTheDocument();
      expect(apiPostMock).toHaveBeenCalledWith(
        "/triggers/t-1/notification/rotate-secret",
        {},
      );
      expect(
        screen.getByText("New notification signing secret (shown once)"),
      ).toBeInTheDocument();

      act(() => {
        vi.advanceTimersByTime(30_000);
      });
      expect(
        screen.queryByText("New notification signing secret (shown once)"),
      ).not.toBeInTheDocument();
      expect(screen.getByText("New secret (shown once)")).toBeInTheDocument();
    } finally {
      confirmSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it("External Interaction 저장 응답에 시크릿이 없으면 상자를 띄우지 않는다", async () => {
    mockApi(WEBHOOK_TRIGGER, []);
    apiPatchMock.mockResolvedValueOnce({ data: { data: { id: "t-1" } } });
    renderDrawer();
    await screen.findByText("External Interaction");

    fireEvent.click(cardEditButton("External Interaction"));
    const eiaHeader = screen.getByText("External Interaction").parentElement!;
    fireEvent.click(within(eiaHeader).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalled());
    expect(
      screen.queryByText("New notification signing secret (shown once)"),
    ).not.toBeInTheDocument();
  });

  it("External Interaction 저장 실패 시 error toast 를 띄우고 edit 모드를 유지한다", async () => {
    mockApi(WEBHOOK_TRIGGER, []);
    apiPatchMock.mockRejectedValueOnce(new Error("boom"));
    renderDrawer();
    await screen.findByText("External Interaction");

    fireEvent.click(cardEditButton("External Interaction"));
    const eiaHeader = screen.getByText("External Interaction").parentElement!;
    fireEvent.click(within(eiaHeader).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(toastError).toHaveBeenCalled();
    });
    // edit 모드 유지 → Save 버튼이 그대로 노출.
    expect(
      within(
        screen.getByText("External Interaction").parentElement!,
      ).getByRole("button", { name: "Save" }),
    ).toBeInTheDocument();
  });

  // 보안(EIA-NX-09) — notification URL https-only 클라이언트 가드: http:// 입력 시
  // PATCH 를 발행하지 않고 error toast 만 띄운다. (url-validation 유닛 + UI 바인딩 통합 검증)
  it("notification URL 이 https:// 가 아니면 저장이 차단되고 PATCH 가 발행되지 않는다", async () => {
    mockApi(WEBHOOK_TRIGGER, []);
    renderDrawer();
    await screen.findByText("External Interaction");

    fireEvent.click(cardEditButton("External Interaction"));
    fireEvent.change(screen.getByLabelText("Destination URL"), {
      target: { value: "http://insecure.example.com/webhook" },
    });
    const eiaHeader = screen.getByText("External Interaction").parentElement!;
    fireEvent.click(within(eiaHeader).getByRole("button", { name: "Save" }));

    expect(toastError).toHaveBeenCalledWith(
      "The destination URL must be a valid https:// URL.",
    );
    expect(apiPatchMock).not.toHaveBeenCalled();
  });

  // 서버는 userinfo 가 있는 알림 URL 을 400 으로 거부한다(NERV Task CLE-T-RCQGCC). 저장 전에 전용 안내로 막는다.
  it("notification URL 에 자격 증명(userinfo)이 있으면 전용 안내로 저장을 막고 PATCH 하지 않는다", async () => {
    mockApi(WEBHOOK_TRIGGER, []);
    renderDrawer();
    await screen.findByText("External Interaction");

    fireEvent.click(cardEditButton("External Interaction"));
    fireEvent.change(screen.getByLabelText("Destination URL"), {
      target: { value: "https://user:pass@hooks.example.com/webhook" },
    });
    const eiaHeader = screen.getByText("External Interaction").parentElement!;
    fireEvent.click(within(eiaHeader).getByRole("button", { name: "Save" }));

    expect(toastError).toHaveBeenCalledWith(
      "The destination URL must not include a username or password (user:password@).",
    );
    expect(apiPatchMock).not.toHaveBeenCalled();
  });

  // EIA cancel — 변경한 입력값이 cancel 후 원래 값으로 리셋된다.
  it("External Interaction 편집 취소 시 변경한 URL 이 원래 값으로 리셋된다", async () => {
    mockApi(WEBHOOK_TRIGGER, []);
    renderDrawer();
    await screen.findByText("External Interaction");

    fireEvent.click(cardEditButton("External Interaction"));
    const input = screen.getByLabelText("Destination URL") as HTMLInputElement;
    fireEvent.change(input, {
      target: { value: "https://changed.example.com" },
    });
    const eiaHeader = screen.getByText("External Interaction").parentElement!;
    fireEvent.click(within(eiaHeader).getByRole("button", { name: "Cancel" }));

    // 다시 편집 진입 → 원래 빈 값으로 복원.
    fireEvent.click(cardEditButton("External Interaction"));
    expect(
      (screen.getByLabelText("Destination URL") as HTMLInputElement).value,
    ).toBe("");
  });

  // ChatChannel — languageHints 가 잘못된 JSON 이면 PATCH 없이 i18n 전용 error toast.
  it("Chat Channel languageHints 가 잘못된 JSON 이면 전용 error toast 를 띄우고 PATCH 하지 않는다", async () => {
    mockApi(CHATCHANNEL_TRIGGER, []);
    renderDrawer({ triggerId: "t-4" });
    await screen.findByText("Chat Channel (Telegram, etc.)");

    fireEvent.click(cardEditButton("Chat Channel (Telegram, etc.)"));
    fireEvent.change(screen.getByLabelText(/languageHints/), {
      target: { value: "{ not valid json" },
    });
    const ccHeader = screen.getByText(
      "Chat Channel (Telegram, etc.)",
    ).parentElement!;
    fireEvent.click(within(ccHeader).getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(toastError).toHaveBeenCalledWith(
        "languageHints must be a valid JSON object.",
      );
    });
    expect(apiPatchMock).not.toHaveBeenCalled();
  });
});
