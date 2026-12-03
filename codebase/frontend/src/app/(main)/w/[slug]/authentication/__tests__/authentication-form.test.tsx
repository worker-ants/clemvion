/**
 * Authentication 설정 생성 폼 — §A.2 신규 입력(IP Whitelist · API Key Header 이름)의
 * POST 페이로드 매핑 검증. apiClient/role-gate 를 mock 으로 격리한다.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useLocaleStore } from "@/lib/stores/locale-store";

const getMock = vi.fn();
const postMock = vi.fn();
const patchMock = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...a: unknown[]) => getMock(...a),
    post: (...a: unknown[]) => postMock(...a),
    patch: (...a: unknown[]) => patchMock(...a),
    delete: vi.fn(),
  },
}));

// 기본 admin=true. 일부 테스트가 비-admin 가드를 검증하려고 토글한다.
const roleState = vi.hoisted(() => ({ isAdmin: true }));
vi.mock("@/components/auth/role-gate", () => ({
  useHasRole: () => roleState.isAdmin,
}));

const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: (m: string) => toastError(m) },
}));

import AuthenticationPage from "../page";

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <AuthenticationPage />
    </QueryClientProvider>,
  );
}

async function openDialogAsApiKey() {
  fireEvent.click(screen.getByRole("button", { name: /Add Config/i }));
  await userEvent.type(screen.getByLabelText("Name"), "Test Key");
  await userEvent.selectOptions(screen.getByLabelText("Type"), "api_key");
  // Wait for the api_key-conditional header field to render before proceeding.
  await waitFor(() =>
    expect(screen.getByLabelText("Header name")).toBeInTheDocument(),
  );
}

describe("AuthenticationPage — create form §A.2 fields", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    useLocaleStore.setState({ locale: "en" });
    getMock.mockResolvedValue({ data: { data: [] } });
    postMock.mockResolvedValue({
      data: { data: { id: "c1", type: "api_key", config: {} } },
    });
  });

  afterEach(() => {
    cleanup();
    // 전역 Zustand locale store 를 기본값으로 되돌려 타 테스트 파일 오염 방지.
    useLocaleStore.setState({ locale: "en" });
  });

  it("sends a custom api_key header name and parses the IP whitelist into an array", async () => {
    renderPage();
    await openDialogAsApiKey();

    const headerInput = screen.getByLabelText("Header name");
    await userEvent.clear(headerInput);
    await userEvent.type(headerInput, "X-Custom-Key");

    // Blank/whitespace lines must be dropped from the parsed array.
    fireEvent.change(screen.getByLabelText(/IP whitelist/i), {
      target: { value: "10.0.0.0/8\n   \n203.0.113.42\n" },
    });

    fireEvent.click(screen.getByRole("button", { name: /^Create$/ }));

    await waitFor(() => expect(postMock).toHaveBeenCalled());
    expect(postMock).toHaveBeenCalledWith("/auth-configs", {
      name: "Test Key",
      type: "api_key",
      config: { headerName: "X-Custom-Key" },
      ipWhitelist: ["10.0.0.0/8", "203.0.113.42"],
    });
  });

  it("defaults the header to X-API-Key and omits ipWhitelist when left empty", async () => {
    renderPage();
    await openDialogAsApiKey();

    fireEvent.click(screen.getByRole("button", { name: /^Create$/ }));

    await waitFor(() => expect(postMock).toHaveBeenCalled());
    const body = postMock.mock.calls.at(-1)?.[1] as Record<string, unknown>;
    expect(body.config).toEqual({ headerName: "X-API-Key" });
    expect(body).not.toHaveProperty("ipWhitelist");
  });

  it("blocks submission and shows an error when the IP whitelist has an invalid entry", async () => {
    renderPage();
    await openDialogAsApiKey();

    fireEvent.change(screen.getByLabelText(/IP whitelist/i), {
      target: { value: "10.0.0.0/8\nnot-an-ip" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Create$/ }));

    await waitFor(() => expect(toastError).toHaveBeenCalled());
    // The error names the offending entry (regression guard for the i18n message).
    expect(toastError).toHaveBeenCalledWith(
      expect.stringContaining("not-an-ip"),
    );
    // Validation runs before the request — nothing is sent to the backend.
    expect(postMock).not.toHaveBeenCalled();
  });

  it("shows the one-time plaintext secret after a successful create", async () => {
    // 발급 응답에 평문 key 가 담긴 경로 — generatedKey 표시 분기를 검증.
    postMock.mockResolvedValueOnce({
      data: {
        data: { id: "c1", type: "api_key", config: { key: "wfk_live_abc123" } },
      },
    });
    renderPage();
    await openDialogAsApiKey();

    fireEvent.click(screen.getByRole("button", { name: /^Create$/ }));
    await waitFor(() => expect(postMock).toHaveBeenCalled());

    // 평문 키 + "다시 보이지 않는다" 안내가 1회 노출된다.
    expect(await screen.findByText("wfk_live_abc123")).toBeInTheDocument();
    expect(
      screen.getByText(/Save this key now/i),
    ).toBeInTheDocument();

    // Done 클릭 시 다이얼로그가 닫혀 평문이 사라진다.
    fireEvent.click(screen.getByRole("button", { name: /^Done$/ }));
    await waitFor(() =>
      expect(screen.queryByText("wfk_live_abc123")).not.toBeInTheDocument(),
    );
  });
});

describe("AuthenticationPage — edit form §A.2", () => {
  const existing = {
    id: "c1",
    name: "Prod Key",
    type: "api_key",
    isActive: true,
    // 마스킹된 목록 응답: headerName 평문, key 는 `***last4`.
    config: { headerName: "X-Old", key: "wfk_***1234" },
    ipWhitelist: ["10.0.0.0/8"],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    useLocaleStore.setState({ locale: "en" });
    getMock.mockResolvedValue({ data: { data: [existing] } });
    patchMock.mockResolvedValue({ data: { data: {} } });
  });

  afterEach(() => {
    cleanup();
    useLocaleStore.setState({ locale: "en" });
    roleState.isAdmin = true;
  });

  // spec/5-system/1-auth.md §3.2: Auth Config CRUD = Admin+ (Editor/Viewer = R).
  // 모든 변경 액션 버튼(Add·Toggle·Reveal·Edit·Regenerate·Delete)은 비-admin 에 숨긴다.
  const MUTATION_BUTTON_NAMES = [
    /^Add Config$/,
    /^Deactivate$/, // isActive=true 행의 토글 라벨
    /^Reveal$/,
    /^Edit$/,
    /^Regenerate$/,
    /^Delete$/,
  ];

  it("hides every Auth Config mutation button for non-admins (backend @Roles('admin') parity)", async () => {
    roleState.isAdmin = false;
    renderPage();
    // Row still renders — viewing the config/usage is read-only and allowed for all roles.
    await waitFor(() => expect(screen.getByText("Prod Key")).toBeInTheDocument());
    for (const name of MUTATION_BUTTON_NAMES) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
  });

  it("shows every Auth Config mutation button for admins", async () => {
    roleState.isAdmin = true;
    renderPage();
    await waitFor(() => expect(screen.getByText("Prod Key")).toBeInTheDocument());
    for (const name of MUTATION_BUTTON_NAMES) {
      expect(screen.getByRole("button", { name })).toBeInTheDocument();
    }
  });

  async function openEditDialog() {
    await waitFor(() =>
      expect(screen.getByRole("button", { name: /^Edit$/ })).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Edit$/ }));
    await waitFor(() =>
      expect(screen.getByText("Edit Auth Config")).toBeInTheDocument(),
    );
  }

  it("pre-populates the form from the masked config (header + IP whitelist)", async () => {
    renderPage();
    await openEditDialog();

    expect(screen.getByLabelText("Header name")).toHaveValue("X-Old");
    expect(screen.getByLabelText(/IP whitelist/i)).toHaveValue("10.0.0.0/8");
    // Type is locked in edit mode.
    expect(screen.getByLabelText("Type")).toBeDisabled();
  });

  it("PATCHes only name + non-secret config + ipWhitelist (no secret, no type)", async () => {
    renderPage();
    await openEditDialog();

    const headerInput = screen.getByLabelText("Header name");
    await userEvent.clear(headerInput);
    await userEvent.type(headerInput, "X-New");
    fireEvent.change(screen.getByLabelText(/IP whitelist/i), {
      target: { value: "192.168.0.0/16" },
    });

    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    expect(patchMock).toHaveBeenCalledWith("/auth-configs/c1", {
      name: "Prod Key",
      config: { headerName: "X-New" },
      ipWhitelist: ["192.168.0.0/16"],
    });
  });

  it("sends an empty ipWhitelist array to clear all entries", async () => {
    renderPage();
    await openEditDialog();

    fireEvent.change(screen.getByLabelText(/IP whitelist/i), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    const body = patchMock.mock.calls.at(-1)?.[1] as Record<string, unknown>;
    expect(body.ipWhitelist).toEqual([]);
  });
});

describe("AuthenticationPage — regenerate by type · unreadable rows", () => {
  const rows = [
    {
      id: "basic",
      name: "Basic Row",
      type: "basic_auth",
      isActive: true,
      config: { username: "u", password: "***" },
    },
    {
      id: "lost",
      name: "Lost Row",
      type: "hmac",
      isActive: true,
      config: { __unreadable: true },
    },
    {
      id: "ok",
      name: "Ok Row",
      type: "api_key",
      isActive: true,
      config: { headerName: "X-API-Key", key: "***1234" },
    },
    {
      id: "lost-basic",
      name: "Lost Basic",
      type: "basic_auth",
      isActive: true,
      config: { __unreadable: true },
    },
    {
      id: "lost-key",
      name: "Lost Key",
      type: "api_key",
      isActive: true,
      config: { __unreadable: true },
    },
    {
      id: "lost-token",
      name: "Lost Token",
      type: "bearer_token",
      isActive: true,
      config: { __unreadable: true },
    },
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    useLocaleStore.setState({ locale: "en" });
    roleState.isAdmin = true;
    getMock.mockResolvedValue({ data: { data: rows } });
  });

  afterEach(() => {
    cleanup();
    useLocaleStore.setState({ locale: "en" });
  });

  function rowOf(name: string): HTMLElement {
    const row = screen.getByText(name).closest("tr");
    expect(row).not.toBeNull();
    return row as HTMLElement;
  }

  it("hides Regenerate on basic_auth rows only", async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Basic Row")).toBeInTheDocument(),
    );
    expect(
      within(rowOf("Basic Row")).queryByRole("button", {
        name: /^Regenerate$/,
      }),
    ).not.toBeInTheDocument();
    expect(
      within(rowOf("Lost Row")).getByRole("button", { name: /^Regenerate$/ }),
    ).toBeInTheDocument();
    expect(
      within(rowOf("Ok Row")).getByRole("button", { name: /^Regenerate$/ }),
    ).toBeInTheDocument();
  });

  it("marks only the unreadable row", async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Lost Row")).toBeInTheDocument(),
    );
    expect(
      within(rowOf("Lost Row")).getByText("Unreadable"),
    ).toBeInTheDocument();
    expect(
      within(rowOf("Ok Row")).queryByText("Unreadable"),
    ).not.toBeInTheDocument();
    expect(
      within(rowOf("Basic Row")).queryByText("Unreadable"),
    ).not.toBeInTheDocument();
  });

  it("explains the rebuild in the regenerate dialog of an unreadable row only", async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Lost Row")).toBeInTheDocument(),
    );

    fireEvent.click(
      within(rowOf("Lost Row")).getByRole("button", { name: /^Regenerate$/ }),
    );
    expect(
      await screen.findByText(/stored values can't be read/i),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^Cancel$/ }));

    fireEvent.click(
      within(rowOf("Ok Row")).getByRole("button", { name: /^Regenerate$/ }),
    );
    expect(await screen.findByText("Regenerate Key")).toBeInTheDocument();
    expect(
      screen.queryByText(/stored values can't be read/i),
    ).not.toBeInTheDocument();
  });

  // REQ-AUTHCFG-031: 서버가 병합하지 않는 config 를 싣지 않는다. 실으면 폼이 채운 빈 username 이
  // 입력 검증에 걸려 이름 · IP 편집도 400 이 된다.
  it("edits an unreadable row without sending config", async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Lost Row")).toBeInTheDocument(),
    );
    fireEvent.click(
      within(rowOf("Lost Row")).getByRole("button", { name: /^Edit$/ }),
    );
    await waitFor(() =>
      expect(screen.getByText("Edit Auth Config")).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText(/IP whitelist/i), {
      target: { value: "10.0.0.1" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    expect(patchMock).toHaveBeenCalledWith("/auth-configs/lost", {
      name: "Lost Row",
      ipWhitelist: ["10.0.0.1"],
    });
  });

  // 읽지 못한 Basic Auth 행은 편집 폼의 사용자 이름이 비어 있다. 화면이 그 값을 검증하면 이름 · IP 를 저장할 수 없다.
  it("saves name and IP of an unreadable basic_auth row", async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Lost Basic")).toBeInTheDocument(),
    );
    fireEvent.click(
      within(rowOf("Lost Basic")).getByRole("button", { name: /^Edit$/ }),
    );
    await waitFor(() =>
      expect(screen.getByText("Edit Auth Config")).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Renamed Basic" },
    });
    fireEvent.change(screen.getByLabelText(/IP whitelist/i), {
      target: { value: "10.0.0.2" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

    await waitFor(() => expect(patchMock).toHaveBeenCalled());
    expect(toastError).not.toHaveBeenCalled();
    expect(patchMock).toHaveBeenCalledWith("/auth-configs/lost-basic", {
      name: "Renamed Basic",
      ipWhitelist: ["10.0.0.2"],
    });
  });

  // REQ-AUTHCFG-035: 쌍점이 든 사용자 이름은 서버가 400 으로 거부한다. 화면이 먼저 막는다.
  it("blocks saving a basic_auth username with a colon", async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Basic Row")).toBeInTheDocument(),
    );
    fireEvent.click(
      within(rowOf("Basic Row")).getByRole("button", { name: /^Edit$/ }),
    );
    await waitFor(() =>
      expect(screen.getByText("Edit Auth Config")).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText("Username"), {
      target: { value: "a:b" },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Save$/ }));

    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith(
        "Usernames can't contain a colon (:)",
      ),
    );
    expect(patchMock).not.toHaveBeenCalled();
  });

  // 재생성은 유형마다 기본값으로 돌아가는 메타가 다르다(API Key 는 헤더 이름, HMAC 은 헤더 이름 · 알고리즘,
  // Bearer Token 은 없음). 안내도 유형에 맞춘다.
  it.each([
    ["Lost Row", /header name and algorithm return to their defaults/i],
    ["Lost Key", /new key, and the header name returns to its default/i],
    ["Lost Token", /rebuilt with a new token\.$/i],
  ])("explains the rebuild of %s for its type", async (row, text) => {
    renderPage();
    await waitFor(() => expect(screen.getByText(row)).toBeInTheDocument());
    fireEvent.click(
      within(rowOf(row)).getByRole("button", { name: /^Regenerate$/ }),
    );
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it("does not mention a header or algorithm when rebuilding a bearer token", async () => {
    renderPage();
    await waitFor(() =>
      expect(screen.getByText("Lost Token")).toBeInTheDocument(),
    );
    fireEvent.click(
      within(rowOf("Lost Token")).getByRole("button", { name: /^Regenerate$/ }),
    );
    await screen.findByText(/stored values can't be read/i);
    expect(screen.queryByText(/header name|algorithm/i)).not.toBeInTheDocument();
  });
});
