import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Suspense, type ReactNode } from "react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  apiError,
  BOOK_ID,
  CHECK_WITH_ISSUES,
  createWrapper,
  makeBook,
  setRole,
} from "@/components/procedure-book/__tests__/procedure-book-fixtures";

const pushMock = vi.fn();
vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "team-1", id: BOOK_ID }),
  useRouter: () => ({ push: pushMock, replace: vi.fn() }),
  usePathname: () => `/w/team-1/procedure-books/${BOOK_ID}`,
  useSearchParams: () => new URLSearchParams(),
}));

const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: (...args: unknown[]) => toastError(...args) },
}));

const getMock = vi.fn();
const checkMock = vi.fn();
const usagesMock = vi.fn();
const removeMock = vi.fn();
const listVersionsMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api/procedure-books")>();
  return {
    ...actual,
    procedureBooksApi: {
      ...actual.procedureBooksApi,
      get: (...args: unknown[]) => getMock(...args),
      check: (...args: unknown[]) => checkMock(...args),
      usages: (...args: unknown[]) => usagesMock(...args),
      remove: (...args: unknown[]) => removeMock(...args),
      listVersions: (...args: unknown[]) => listVersionsMock(...args),
    },
  };
});

import ProcedureBookDetailPage from "../[id]/page";

async function renderPage() {
  const Wrapper = createWrapper();
  await act(async () => {
    render(
      <Wrapper>
        <Suspense fallback={null}>
          <ProcedureBookDetailPage params={Promise.resolve({ id: BOOK_ID })} />
        </Suspense>
      </Wrapper> as ReactNode,
    );
  });
}

describe("ProcedureBookDetailPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    getMock.mockResolvedValue(makeBook());
    checkMock.mockResolvedValue(CHECK_WITH_ISSUES);
    usagesMock.mockResolvedValue([
      {
        workflowId: "wf-1",
        workflowName: "주문 응대",
        nodes: [{ nodeId: "n-1", nodeName: "SOP 에이전트" }],
      },
    ]);
    listVersionsMock.mockResolvedValue({ items: [], page: 1, totalItems: 0, totalPages: 0 });
  });
  afterEach(cleanup);

  it("이름 · 최신 승인 버전 · 상태를 보이고 저장된 초안을 검증해 탭에 오류 · 경고 수를 붙여요", async () => {
    await renderPage();

    expect(await screen.findByRole("heading", { name: "CS 표준" })).toBeInTheDocument();
    expect(screen.getByText("v2")).toBeInTheDocument();
    expect(screen.getByText("Unapproved changes")).toBeInTheDocument();
    expect(await screen.findByTestId("check-tab-counts")).toHaveTextContent("1 errors · 1 warnings");
    expect(checkMock).toHaveBeenCalledWith(BOOK_ID);
  });

  it("탭 안의 항목 옆에 검증 문제 수를 보여 줘요", async () => {
    await renderPage();
    await screen.findByTestId("check-tab-counts");

    const refund = document.getElementById("procedure-book-procedure-refund")!;
    expect(within(refund).getByText("1 errors · 0 warnings")).toBeInTheDocument();
  });

  it("검증 항목을 누르면 그 탭으로 옮겨 해당 필드에 초점을 둬요", async () => {
    await renderPage();
    await screen.findByTestId("check-tab-counts");

    fireEvent.mouseDown(screen.getByRole("tab", { name: /Approval check/ }));
    fireEvent.click(await screen.findByText("없는 도구를 가리켜요"));

    await waitFor(() => {
      expect(document.activeElement?.getAttribute("data-field-path")).toBe("action");
    });
    const refund = document.getElementById("procedure-book-procedure-refund")!;
    expect(refund.contains(document.activeElement)).toBe(true);
  });

  it("뷰어에게는 쓰기 버튼을 숨기고 검증을 돌리지 않아요", async () => {
    setRole("viewer");
    await renderPage();
    await screen.findByRole("heading", { name: "CS 표준" });

    for (const name of ["Check", "Approve", "Import", "Delete"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
    expect(checkMock).not.toHaveBeenCalled();
  });

  it("다시 승인 필요면 그 이유를 머리말 아래에 풀어 보여요", async () => {
    const book = makeBook();
    book.latestVersion = { ...book.latestVersion!, needsReapproval: true };
    getMock.mockResolvedValue(book);
    await renderPage();

    expect(await screen.findByTestId("needs-reapproval-notice")).toHaveTextContent(
      /default embedding config changed/,
    );
  });

  it("사용처 탭은 워크플로우와 노드를 보이고 편집기로 가는 링크를 둬요", async () => {
    await renderPage();
    await screen.findByRole("heading", { name: "CS 표준" });

    fireEvent.mouseDown(screen.getByRole("tab", { name: "Used by" }));

    const link = await screen.findByRole("link", { name: /주문 응대/ });
    expect(link.getAttribute("href")).toContain("wf-1");
    expect(screen.getByText("SOP 에이전트")).toBeInTheDocument();
  });

  it("사용 중이라 지우지 못하면 알리고 사용처 탭으로 옮겨요", async () => {
    removeMock.mockRejectedValue(
      apiError(409, {
        error: {
          code: "PROCEDURE_BOOK_IN_USE",
          details: { usages: [{ workflowId: "wf-9", workflowName: "반품 응대", nodes: [] }] },
        },
      }),
    );
    await renderPage();
    await screen.findByRole("heading", { name: "CS 표준" });

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await act(async () => {
      fireEvent.click(screen.getByTestId("confirm-modal-confirm-btn"));
    });

    expect(toastError).toHaveBeenCalledWith(expect.stringContaining("1"));
    expect(await screen.findByRole("link", { name: /반품 응대/ })).toBeInTheDocument();
    expect(pushMock).not.toHaveBeenCalled();
  });

  it("지우면 목록으로 돌아가요", async () => {
    removeMock.mockResolvedValue(undefined);
    await renderPage();
    await screen.findByRole("heading", { name: "CS 표준" });

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await act(async () => {
      fireEvent.click(screen.getByTestId("confirm-modal-confirm-btn"));
    });

    expect(removeMock).toHaveBeenCalledWith(BOOK_ID);
    expect(pushMock).toHaveBeenCalledWith("/w/team-1/procedure-books");
  });

  it("없는 절차집이면 찾을 수 없다고 알려요", async () => {
    getMock.mockRejectedValue(apiError(404, { error: { code: "NOT_FOUND" } }));
    await renderPage();

    expect(await screen.findByRole("alert")).toHaveTextContent("doesn't exist");
  });
});
