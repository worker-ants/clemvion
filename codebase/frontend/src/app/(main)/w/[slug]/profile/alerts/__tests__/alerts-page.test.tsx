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

function mockRules(rules: unknown[]) {
  api.get.mockImplementation((url: string) => {
    if (url === "/alerts") return Promise.resolve({ data: { data: rules } });
    if (url === "/procedure-books")
      return Promise.resolve({
        data: {
          data: [{ id: "book-1", name: "Refund policy" }],
          pagination: { page: 1, limit: 100, totalItems: 1, totalPages: 1 },
        },
      });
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
      procedureBookId: "book-1",
    });

    fireEvent.change(typeSelect(), { target: { value: "llm_cost" } });
    await submit();
    expect(api.post).toHaveBeenLastCalledWith("/alerts", {
      type: "llm_cost",
      threshold: 10,
      window: "PT1H",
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
});
