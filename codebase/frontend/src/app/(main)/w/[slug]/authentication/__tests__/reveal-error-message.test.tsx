/**
 * Authentication — 평문 보기(reveal) 실패 문구는 서버의 재확인 코드를 따른다
 * ([외부 호출 인증 설정 — 마스킹과 평문 보기](CLE-TRIG-AUTHCFG-REVEAL), NERV Task CLE-T-GJ974X).
 *
 * 틀린 비밀번호 · 비밀번호 없는 계정 · 실패 한도를 같은 «비밀번호를 확인해 주세요» 로 뭉뚱그리면 OAuth 전용 계정은
 * 무엇을 해야 할지 모른다. 코드별 문구를 보이고 모르는 오류만 일반 실패 문구로 둔다.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { useLocaleStore } from "@/lib/stores/locale-store";

const getMock = vi.fn();
const postMock = vi.fn();
vi.mock("@/lib/api/client", () => ({
  apiClient: {
    get: (...a: unknown[]) => getMock(...a),
    post: (...a: unknown[]) => postMock(...a),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock("@/components/auth/role-gate", () => ({ useHasRole: () => true }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import AuthenticationPage from "../page";

const existing = {
  id: "c1",
  name: "Prod Key",
  type: "bearer_token",
  isActive: true,
  config: { token: "wft_***5678" },
  ipWhitelist: [],
};

function apiError(status: number, code: string, message = "server message") {
  return Object.assign(new Error(message), {
    response: { status, data: { error: { code, message } } },
  });
}

function renderPage() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <AuthenticationPage />
    </QueryClientProvider>,
  );
}

async function submitReveal() {
  const user = userEvent.setup();
  await screen.findByText("Prod Key");
  fireEvent.click(screen.getByRole("button", { name: "Reveal" }));
  await user.type(
    await screen.findByPlaceholderText("Current password"),
    "hunter2!",
  );
  const confirm = screen
    .getAllByRole("button", { name: "Reveal" })
    .find((b) => b.textContent === "Reveal");
  if (!confirm) throw new Error("reveal 확인 버튼을 찾지 못함");
  fireEvent.click(confirm);
}

describe("AuthenticationPage — 평문 보기 실패 문구", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    getMock.mockResolvedValue({ data: { data: [existing] } });
  });

  afterEach(() => {
    cleanup();
    useLocaleStore.setState({ locale: "en" });
  });

  it.each([
    ["PASSWORD_INVALID", 401, "The password is incorrect."],
    [
      "PASSWORD_REQUIRED",
      401,
      "This account has no password. Set one first with password reset.",
    ],
    ["RATE_LIMITED", 429, "Too many requests. Please try again in a moment."],
  ])("%s 이면 그 코드의 문구를 보인다", async (code, status, expected) => {
    postMock.mockRejectedValue(apiError(status, code));
    renderPage();
    await submitReveal();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expected));
  });

  it("응답이 아닌 오류는 일반 실패 문구다", async () => {
    postMock.mockRejectedValue(new Error("Network Error"));
    renderPage();
    await submitReveal();
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Failed to reveal. Check your password.",
      ),
    );
  });
});
