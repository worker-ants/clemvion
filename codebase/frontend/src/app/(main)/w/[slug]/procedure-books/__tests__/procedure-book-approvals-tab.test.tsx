import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Suspense } from "react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  BOOK_ID,
  CHECK_WARNINGS_ONLY,
  createWrapper,
  makeBook,
  setDetailUrl,
  setRole,
} from "@/components/procedure-book/__tests__/procedure-book-fixtures";
import {
  makeApprovalPage,
  makeApprovalRequest,
  REQUEST_ID,
} from "@/components/procedure-book/__tests__/approval-request-fixtures";
import { makeInbox } from "@/components/procedure-book/__tests__/inbox-fixtures";

vi.mock("next/navigation", async () =>
  (await import("@/components/procedure-book/__tests__/procedure-book-fixtures")).mockDetailNavigationModule(),
);

vi.mock("sonner", async () =>
  (await import("@/components/procedure-book/__tests__/procedure-book-fixtures")).mockSonnerModule(),
);

const getBookMock = vi.fn();
const checkMock = vi.fn();
const usagesMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("@/components/procedure-book/__tests__/procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(
    await importActual<typeof import("@/lib/api/procedure-books")>(),
    { get: () => getBookMock, check: () => checkMock, usages: () => usagesMock },
  );
});

const listMock = vi.fn();
const getMock = vi.fn();
vi.mock("@/lib/api/sop-approval-requests", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/sop-approval-requests")>()),
  sopApprovalRequestsApi: {
    list: (...args: unknown[]) => listMock(...args),
    get: (...args: unknown[]) => getMock(...args),
  },
}));

const inboxMock = vi.fn();
vi.mock("@/lib/api/sop-inbox", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/sop-inbox")>()),
  sopInboxApi: { list: (...args: unknown[]) => inboxMock(...args) },
}));

import ProcedureBookDetailPage from "../[id]/page";

const APPROVALS = "Customer request approvals";

async function renderPage() {
  const Wrapper = createWrapper();
  await act(async () => {
    render(
      <Wrapper>
        <Suspense fallback={null}>
          <ProcedureBookDetailPage params={Promise.resolve({ id: BOOK_ID })} />
        </Suspense>
      </Wrapper>,
    );
  });
  await screen.findByRole("tab", { name: APPROVALS });
}

const tab = (name: string | RegExp) => screen.getByRole("tab", { name });
const openTab = (name: string | RegExp) => fireEvent.mouseDown(tab(name));

describe("절차집 상세 「고객 요청 승인」 탭", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    setDetailUrl();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    getBookMock.mockResolvedValue(makeBook());
    checkMock.mockResolvedValue(CHECK_WARNINGS_ONLY);
    usagesMock.mockResolvedValue([]);
    // 남은 시간은 실제 시계로 계산한다. 만료 시각을 날짜로 박으면 그날이 지난 뒤로 시험이 실패한다.
    listMock.mockResolvedValue(
      makeApprovalPage([
        makeApprovalRequest({ expiresAt: new Date(Date.now() + 60 * 60_000).toISOString() }),
      ]),
    );
    getMock.mockResolvedValue(
      makeApprovalRequest({ status: "closed", closeReason: "customer_cancelled" }),
    );
    inboxMock.mockResolvedValue(makeInbox([]));
  });
  afterEach(cleanup);

  it("tab 쿼리가 없으면 첫 탭을 열고 탭을 바꾸면 주소가 따라간다", async () => {
    await renderPage();
    expect(tab("Procedures")).toHaveAttribute("aria-selected", "true");
    expect(listMock).not.toHaveBeenCalled();

    openTab(APPROVALS);
    expect(await screen.findByText("Request a return")).toBeInTheDocument();
    expect(window.location.search).toBe("?tab=approvals");

    openTab("Procedures");
    expect(tab("Procedures")).toHaveAttribute("aria-selected", "true");
    expect(window.location.search).toBe("");
  });

  it("?tab=approvals 로 열면 승인 대기 목록을 보인다", async () => {
    setDetailUrl("?tab=approvals");
    await renderPage();
    expect(tab(APPROVALS)).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("Request a return")).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledWith(BOOK_ID, { status: "pending", page: 1 });
  });

  it("알림이 가리킨 요청은 끝났어도 보이고 목록으로 돌아갈 수 있다", async () => {
    setDetailUrl(`?tab=approvals&request=${REQUEST_ID}`);
    await renderPage();
    expect(await screen.findByText("The customer cancelled the request")).toBeInTheDocument();
    expect(getMock).toHaveBeenCalledWith(BOOK_ID, REQUEST_ID);
    expect(listMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Show the list" }));
    expect(window.location.search).toBe("?tab=approvals");
    expect(await screen.findByText(/left$/)).toBeInTheDocument();
  });

  it("보던 중에 주소의 쿼리만 바뀌면 고치던 초안을 남긴 채 그 요청으로 옮긴다", async () => {
    await renderPage();
    openTab("Guides");
    const guides = screen.getByRole("tabpanel", { name: "Guides" });
    fireEvent.click(within(guides).getByRole("button", { name: /Add/ }));
    expect(screen.getByTestId("procedure-book-unsaved")).toBeInTheDocument();

    await act(async () => setDetailUrl(`?tab=approvals&request=${REQUEST_ID}`));
    expect(tab(APPROVALS)).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByText("The customer cancelled the request")).toBeInTheDocument();
    expect(screen.getByTestId("procedure-book-unsaved")).toBeInTheDocument();
  });

  it("처음 열 때 불러오는 다른 탭도 주소로 바로 열린다", async () => {
    setDetailUrl("?tab=inbox");
    await renderPage();
    expect(await screen.findByText("No customer messages to review")).toBeInTheDocument();
    expect(listMock).not.toHaveBeenCalled();
  });

  it("뷰어도 보지만 버튼은 없다", async () => {
    setRole("viewer");
    setDetailUrl("?tab=approvals");
    await renderPage();
    expect(await screen.findByText("Request a return")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Reject" })).not.toBeInTheDocument();
  });
});
