import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  render,
  screen,
  act,
  cleanup,
  fireEvent,
  waitFor,
} from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { useLocaleStore } from "@/lib/stores/locale-store";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  patch: vi.fn(),
  delete: vi.fn(),
}));
vi.mock("@/lib/api/client", () => ({ apiClient: api }));

const role = vi.hoisted(() => ({ admin: true }));
vi.mock("@/components/auth/role-gate", () => ({
  useHasRole: () => role.admin,
}));

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import AlertsPage from "../page";

const rule = (over: Record<string, unknown>) => ({
  id: "r",
  workspaceId: "ws-1",
  workflowId: null,
  procedureBookId: null,
  type: "failure_rate",
  threshold: "10.0000",
  window: "PT1H",
  channel: "in_app",
  enabled: true,
  lastTriggeredAt: null,
  createdAt: "2026-12-25T00:00:00.000Z",
  ...over,
});

/** `/procedure-books` 는 한 번에 100개까지만 돌려준다. `books` 가 더 많으면 나눠 준다. */
function mockRules(
  rules: unknown[],
  books = [{ id: "book-1", name: "Refund policy" }],
) {
  api.get.mockImplementation((url: string, config?: { params?: { page?: number } }) => {
    if (url === "/alerts") return Promise.resolve({ data: { data: rules } });
    if (url === "/procedure-books") {
      const page = config?.params?.page ?? 1;
      return Promise.resolve({
        data: {
          data: books.slice((page - 1) * 100, page * 100),
          pagination: {
            page,
            limit: 100,
            totalItems: books.length,
            totalPages: Math.ceil(books.length / 100),
          },
        },
      });
    }
    return Promise.reject(new Error(`unexpected ${url}`));
  });
}

async function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  await act(async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <AlertsPage />
      </QueryClientProvider>,
    );
  });
}

const typeSelect = () => screen.getByRole("combobox", { name: "Type" });
const bookSelect = () => screen.queryByRole("combobox", { name: "Target" });
const thresholdInput = () =>
  screen.getByPlaceholderText<HTMLInputElement>("Threshold");
const threshold = () => thresholdInput().value;

async function submit() {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
  });
}

describe("AlertsPage", () => {
  beforeEach(() => {
    Object.values(api).forEach((fn) => fn.mockReset());
    vi.mocked(toast.error).mockReset();
    api.post.mockResolvedValue({ data: { data: rule({}) } });
    role.admin = true;
    useLocaleStore.setState({ locale: "en" });
    mockRules([]);
  });
  afterEach(cleanup);

  it("유형을 바꾸면 임계치 기본값이 함께 바뀌고 SOP 유형에서만 절차집을 고른다", async () => {
    await renderPage();
    expect(threshold()).toBe("10");
    expect(bookSelect()).toBeNull();

    fireEvent.change(typeSelect(), { target: { value: "sop_violation" } });
    expect(threshold()).toBe("0");
    expect(bookSelect()).not.toBeNull();

    fireEvent.change(typeSelect(), {
      target: { value: "sop_tool_failure_rate" },
    });
    expect(threshold()).toBe("10");
    expect(bookSelect()).not.toBeNull();

    fireEvent.change(typeSelect(), { target: { value: "duration" } });
    expect(threshold()).toBe("10");
    expect(bookSelect()).toBeNull();
  });

  it("절차집을 비우면 워크스페이스 전체 규칙으로 만든다", async () => {
    await renderPage();
    fireEvent.change(typeSelect(), { target: { value: "sop_violation" } });
    // 기본값 0 그대로 만들면 생성 뒤 복원이 빠져도 드러나지 않는다
    fireEvent.change(thresholdInput(), { target: { value: "3" } });
    await submit();
    expect(api.post).toHaveBeenCalledWith("/alerts", {
      type: "sop_violation",
      threshold: 3,
      window: "PT1H",
      channel: "in_app",
    });
    // 만든 뒤에도 고른 유형의 기본값으로 돌아간다
    await waitFor(() => expect(threshold()).toBe("0"));
  });

  it("고른 절차집을 보내고 다른 유형으로 바꾸면 보내지 않는다", async () => {
    await renderPage();
    fireEvent.change(typeSelect(), { target: { value: "sop_violation" } });
    await screen.findByRole("option", { name: "Refund policy" });
    fireEvent.change(bookSelect()!, { target: { value: "book-1" } });
    await submit();
    expect(api.post).toHaveBeenLastCalledWith("/alerts", {
      type: "sop_violation",
      threshold: 0,
      window: "PT1H",
      channel: "in_app",
      procedureBookId: "book-1",
    });

    fireEvent.change(typeSelect(), { target: { value: "llm_cost" } });
    await submit();
    expect(api.post).toHaveBeenLastCalledWith("/alerts", {
      type: "llm_cost",
      threshold: 10,
      window: "PT1H",
      channel: "in_app",
    });
  });

  it("목록의 대상 열에 절차집 이름 · 특정 워크플로우 · 워크스페이스 전체를 보인다", async () => {
    role.admin = false;
    mockRules([
      rule({ id: "a", type: "sop_violation", procedureBookId: "book-1" }),
      rule({ id: "b", type: "duration", workflowId: "wf-1" }),
      rule({ id: "c", type: "sop_tool_failure_rate" }),
    ]);
    await renderPage();
    expect(
      await screen.findByRole("row", {
        name: /SOP violations.*Refund policy/,
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("row", { name: /elapsed.*Specific workflow/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("row", {
        name: /SOP tool call failure rate.*Entire workspace/,
      }),
    ).toBeInTheDocument();
    // 관리자가 아니면 만들기 폼이 없다
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  // 근거: NERV `CLE-OBS-NOTIFY-RULES` 「화면」(NERV Task CLE-T-H5GAS8).
  it("채널을 고르지 않으면 인앱, 고르면 이메일로 만든다", async () => {
    await renderPage();
    const channel = screen.getByRole<HTMLSelectElement>("combobox", {
      name: "Channel",
    });
    expect(
      Array.from(channel.options, (o) => [o.value, o.textContent]),
    ).toEqual([
      ["in_app", "In-app"],
      ["email", "In-app + email"],
    ]);
    await submit();
    expect(api.post).toHaveBeenLastCalledWith(
      "/alerts",
      expect.objectContaining({ channel: "in_app" }),
    );

    fireEvent.change(channel, { target: { value: "email" } });
    await submit();
    expect(api.post).toHaveBeenLastCalledWith(
      "/alerts",
      expect.objectContaining({ channel: "email" }),
    );
  });

  it("목록에 규칙마다 채널을 보인다", async () => {
    mockRules([
      rule({ id: "a", type: "failure_rate" }),
      rule({ id: "b", type: "duration", channel: "email" }),
    ]);
    await renderPage();
    expect(
      await screen.findByRole("row", { name: /Failure rate.*PT1H In-app enabled/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("row", { name: /elapsed.*PT1H In-app \+ email enabled/ }),
    ).toBeInTheDocument();
  });

  it("LLM 비용의 이름에 기간이 없고 평가 기간의 합계라는 안내를 보인다", async () => {
    await renderPage();
    expect(
      screen.getByRole("option", { name: "LLM cost (USD)" }),
    ).toBeInTheDocument();
    const hint = /total LLM cost over the evaluation window/i;
    expect(screen.queryByText(hint)).toBeNull();
    fireEvent.change(typeSelect(), { target: { value: "llm_cost" } });
    expect(screen.getByText(hint)).toBeInTheDocument();
  });

  it("삭제는 확인 대화상자에서 한 번 더 눌러야 지운다", async () => {
    api.delete.mockResolvedValue({});
    mockRules([rule({ id: "a" })]);
    await renderPage();
    const remove = await screen.findByRole("button", { name: "Delete" });

    fireEvent.click(remove);
    expect(screen.getByText("Delete this alert rule?")).toBeInTheDocument();
    expect(api.delete).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Delete this alert rule?")).toBeNull();
    expect(api.delete).not.toHaveBeenCalled();

    fireEvent.click(remove);
    await act(async () => {
      fireEvent.click(screen.getByTestId("confirm-modal-confirm-btn"));
    });
    expect(api.delete).toHaveBeenCalledTimes(1);
    expect(api.delete).toHaveBeenCalledWith("/alerts/a");
    await waitFor(() =>
      expect(screen.queryByText("Delete this alert rule?")).toBeNull(),
    );
  });

  it("삭제나 활성 토글이 실패하면 알린다", async () => {
    api.delete.mockRejectedValue(new Error("boom"));
    api.patch.mockRejectedValue(new Error("boom"));
    mockRules([rule({ id: "a" })]);
    await renderPage();

    await act(async () => {
      fireEvent.click(await screen.findByRole("button", { name: "enabled" }));
    });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Failed to update alert rule"),
    );

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await act(async () => {
      fireEvent.click(screen.getByTestId("confirm-modal-confirm-btn"));
    });
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Failed to delete alert rule"),
    );
  });

  it("절차집이 100개를 넘어도 모두 고를 수 있고 목록에 이름이 나온다", async () => {
    const books = Array.from({ length: 205 }, (_, i) => ({
      id: `book-${i + 1}`,
      name: `Book ${i + 1}`,
    }));
    mockRules(
      [rule({ id: "a", type: "sop_violation", procedureBookId: "book-205" })],
      books,
    );
    await renderPage();
    expect(
      await screen.findByRole("row", { name: /SOP violations.*Book 205/ }),
    ).toBeInTheDocument();
    fireEvent.change(typeSelect(), { target: { value: "sop_violation" } });
    // 「모든 절차집」 하나를 더한다
    expect(bookSelect()!.querySelectorAll("option")).toHaveLength(206);
  });
});
