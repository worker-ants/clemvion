import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/lib/api/client", () => ({
  apiClient: { get: vi.fn() },
}));
vi.mock("@/lib/workspace/use-workspace-slug", () => ({
  useWorkspaceSlug: () => "acme",
}));
vi.mock("../components/profile-info-card", () => ({
  ProfileInfoCard: () => null,
}));
vi.mock("../components/profile-preferences-card", () => ({
  ProfilePreferencesCard: () => null,
}));

import { apiClient } from "@/lib/api/client";
import { useAuthStore } from "@/lib/stores/auth-store";
import { useLocaleStore } from "@/lib/stores/locale-store";
import ProfilePage from "../page";

// 근거: NERV `CLE-ACCT-PROFILE` 「화면 구성」, REQ-PROFILE-005(NERV Task CLE-T-H5GAS8).
describe("ProfilePage 의 하위 화면 링크", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: "ko", setLocale: vi.fn() } as never);
    useAuthStore.setState({ syncProfile: vi.fn() } as never);
    vi.mocked(apiClient.get).mockResolvedValue({
      data: {
        data: { id: "u1", name: "홍길동", email: "a@b.c", locale: "ko" },
      },
    });
  });
  afterEach(cleanup);

  it.each([
    [/^알림 설정/, "/w/acme/profile/notifications"],
    [/^알림 규칙/, "/w/acme/profile/alerts"],
  ])("%s 링크는 %s 로 간다", async (name, href) => {
    render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <ProfilePage />
      </QueryClientProvider>,
    );
    expect(await screen.findByRole("link", { name })).toHaveAttribute(
      "href",
      href,
    );
  });
});
