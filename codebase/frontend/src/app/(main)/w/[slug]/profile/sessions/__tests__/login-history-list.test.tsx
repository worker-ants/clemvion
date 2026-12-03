import type { ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AxiosError, AxiosHeaders } from "axios";
import { ko } from "@/lib/i18n/dict/ko";

vi.mock("@/lib/i18n", async () => {
  const { ko } = await import("@/lib/i18n/dict/ko");
  const tFromKo = (key: string): string => {
    const parts = key.split(".");
    let cur: unknown = ko;
    for (const p of parts) {
      if (!cur || typeof cur !== "object") return key;
      cur = (cur as Record<string, unknown>)[p];
    }
    return typeof cur === "string" ? cur : key;
  };
  return { useT: () => tFromKo, useLocale: () => "ko" as const };
});

vi.mock("@/lib/api/sessions", () => ({
  sessionsApi: { getLoginHistory: vi.fn() },
}));

import {
  sessionsApi,
  type LoginHistoryItemDto,
  type LoginHistoryPageDto,
} from "@/lib/api/sessions";
import { LoginHistoryList } from "../components/login-history-list";

const sessions = ko.profile.sessions;
const getLoginHistory = vi.mocked(sessionsApi.getLoginHistory);

function item(id: string): LoginHistoryItemDto {
  return {
    id,
    event: "login_success",
    ipAddress: `ip-${id}`,
    deviceLabel: null,
    failureReason: null,
    createdAt: "2026-05-01T00:00:00.000Z",
  };
}

function page(ids: string[], nextCursor: string | null): LoginHistoryPageDto {
  return { items: ids.map(item), nextCursor };
}

function apiError(status: number, code: string): AxiosError {
  const config = { headers: new AxiosHeaders() };
  return new AxiosError("request failed", String(status), config, undefined, {
    status,
    statusText: "",
    headers: {},
    config,
    data: { error: { code, message: "x" } },
  });
}

function renderList() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return render(<LoginHistoryList />, { wrapper });
}

/** 첫 페이지를 그린 뒤 「더 보기」를 누른다. 두 번째 요청이 `secondPage` 결과다. */
async function loadMoreWith(secondPage: () => Promise<LoginHistoryPageDto>) {
  getLoginHistory
    .mockResolvedValueOnce(page(["a1"], "cursor-1"))
    .mockImplementationOnce(secondPage);
  renderList();
  fireEvent.click(
    await screen.findByRole("button", { name: sessions.loadMore }),
  );
}

describe("LoginHistoryList 커서 오류", () => {
  beforeEach(() => {
    getLoginHistory.mockReset();
  });

  it("INVALID_CURSOR 면 목록을 첫 페이지부터 다시 받는다", async () => {
    await loadMoreWith(() => Promise.reject(apiError(400, "INVALID_CURSOR")));
    getLoginHistory.mockResolvedValueOnce(page(["b1"], null));

    expect(await screen.findByText("ip-b1")).toBeTruthy();
    expect(getLoginHistory.mock.calls.map(([q]) => q?.cursor)).toEqual([
      undefined,
      "cursor-1",
      undefined,
    ]);
    expect(screen.queryByText(sessions.historyLoadFailed)).toBeNull();
  });

  it("다른 오류는 다시 받지 않고 실패 문구를 보인다", async () => {
    await loadMoreWith(() => Promise.reject(apiError(500, "INTERNAL_ERROR")));

    expect(await screen.findByText(sessions.historyLoadFailed)).toBeTruthy();
    await waitFor(() => expect(getLoginHistory).toHaveBeenCalledTimes(2));
    expect(getLoginHistory).toHaveBeenCalledTimes(2);
  });
});
