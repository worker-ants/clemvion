import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Suspense } from "react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type { SopInboxStatusChangeResult } from "@/lib/api/sop-inbox";
import {
  BOOK_ID,
  CHECK_WARNINGS_ONLY,
  createWrapper,
  makeBook,
  setDetailUrl,
  setRole,
} from "@/components/procedure-book/__tests__/procedure-book-fixtures";
import {
  makeInbox,
  makeInboxGroup,
  makeInboxItem,
} from "@/components/procedure-book/__tests__/inbox-fixtures";

vi.mock("next/navigation", async () =>
  (await import("@/components/procedure-book/__tests__/procedure-book-fixtures")).mockDetailNavigationModule(),
);

vi.mock("sonner", async () =>
  (await import("@/components/procedure-book/__tests__/procedure-book-fixtures")).mockSonnerModule(),
);

const getMock = vi.fn();
const checkMock = vi.fn();
const usagesMock = vi.fn();
const updateMock = vi.fn();
const approveMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("@/components/procedure-book/__tests__/procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(
    await importActual<typeof import("@/lib/api/procedure-books")>(),
    {
      get: () => getMock,
      check: () => checkMock,
      usages: () => usagesMock,
      update: () => updateMock,
      approve: () => approveMock,
    },
  );
});

const listMock = vi.fn();
const changeStatusMock = vi.fn();
vi.mock("@/lib/api/sop-inbox", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/sop-inbox")>()),
  sopInboxApi: {
    list: (...args: unknown[]) => listMock(...args),
    changeStatus: (...args: unknown[]) => changeStatusMock(...args),
  },
}));

vi.mock("@/lib/api/workspaces", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api/workspaces")>();
  return {
    ...actual,
    workspacesApi: {
      ...actual.workspacesApi,
      getSettings: () => Promise.resolve({ interactionAllowedOrigins: [], timezone: "Asia/Seoul" }),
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
      </Wrapper>,
    );
  });
  await screen.findByRole("tab", { name: "Inbox" });
}

const openTab = (name: string) => fireEvent.mouseDown(screen.getByRole("tab", { name }));
const instanceCard = (id: string) => document.getElementById(`procedure-book-instance-${id}`);
const reference = () => screen.queryByRole("region", { name: "Customer messages for reference" });

const CONCEPT_GROUP = makeInboxGroup([
  makeInboxItem(1, { text: "invoice please", status: "reviewing" }),
  makeInboxItem(2, { text: "send me the invoice", status: "reviewing" }),
]);

describe("절차집 상세 「보강함」 탭", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    setDetailUrl();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    getMock.mockResolvedValue(makeBook());
    checkMock.mockResolvedValue(CHECK_WARNINGS_ONLY);
    usagesMock.mockResolvedValue([]);
    listMock.mockResolvedValue(makeInbox([CONCEPT_GROUP]));
  });
  afterEach(cleanup);

  it("탭을 열 때 비로소 목록을 불러와요", async () => {
    await renderPage();
    expect(listMock).not.toHaveBeenCalled();
    openTab("Inbox");
    expect(await screen.findByText("invoice please")).toBeInTheDocument();
    expect(listMock).toHaveBeenCalledTimes(1);
  });

  it("개념을 더하면 초안에 빈 개념을 넣고 그 탭에서 고객 글을 참고로 보여 줘요", async () => {
    await renderPage();
    openTab("Inbox");
    fireEvent.click(await screen.findByRole("button", { name: "Add concept" }));

    expect(screen.getByRole("tab", { name: "Ontology" })).toHaveAttribute("aria-selected", "true");
    const card = instanceCard("new-instance");
    expect(card).not.toBeNull();
    // 고객 글을 정의에 넣지 않는다
    expect(card!.textContent).not.toContain("invoice");
    expect(within(reference()!).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "send me the invoice",
      "invoice please",
    ]);
    // 저장 버튼을 눌러야 저장한다
    expect(updateMock).not.toHaveBeenCalled();
    expect(screen.getByTestId("procedure-book-unsaved")).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(card));

    fireEvent.click(within(reference()!).getByRole("button", { name: "Close reference messages" }));
    expect(reference()).not.toBeInTheDocument();
  });

  it("절차를 더하면 절차 탭의 새 카드로 옮겨요", async () => {
    listMock.mockResolvedValue(
      makeInbox([
        makeInboxGroup([makeInboxItem(3, { text: "partial refund", status: "reviewing" })], {
          kind: "procedure",
          concept: { id: "refund", label: "Refund" },
        }),
      ]),
    );
    await renderPage();
    openTab("Inbox");
    fireEvent.mouseDown(await screen.findByRole("tab", { name: /Procedure gaps/ }));
    // 절차 탭의 「추가」 버튼도 이름이 같아 묶음 카드 안에서 찾는다
    const group = await screen.findByTestId("inbox-group-3");
    fireEvent.click(within(group).getByRole("button", { name: "Add procedure" }));

    expect(screen.getByRole("tab", { name: "Procedures" })).toHaveAttribute("aria-selected", "true");
    expect(document.getElementById("procedure-book-procedure-new-procedure")).not.toBeNull();
    expect(within(reference()!).getByText("partial refund")).toBeInTheDocument();
  });

  it("상태를 바꾸는 동안 다른 묶음에서 먼저 더한 개념과 ID 가 겹치지 않아요", async () => {
    const resolvers: ((result: SopInboxStatusChangeResult) => void)[] = [];
    changeStatusMock.mockImplementation(
      () => new Promise<SopInboxStatusChangeResult>((resolve) => resolvers.push(resolve)),
    );
    listMock.mockResolvedValue(
      makeInbox([makeInboxGroup([makeInboxItem(1)]), makeInboxGroup([makeInboxItem(2)])]),
    );
    await renderPage();
    openTab("Inbox");
    for (const button of await screen.findAllByRole("button", { name: "Add concept" })) {
      fireEvent.click(button);
    }
    await waitFor(() => expect(resolvers).toHaveLength(2));
    for (const resolve of resolvers) {
      await act(async () => resolve({ changed: [], skipped: [] }));
    }

    await waitFor(() => expect(instanceCard("new-instance-2")).not.toBeNull());
    expect(document.querySelectorAll("#procedure-book-instance-new-instance")).toHaveLength(1);
  });

  it("상태를 바꾸는 동안 묶음이 목록에서 빠져도 더한 개념의 카드로 옮겨요", async () => {
    const resolvers: ((result: SopInboxStatusChangeResult) => void)[] = [];
    changeStatusMock.mockImplementation(
      () => new Promise<SopInboxStatusChangeResult>((resolve) => resolvers.push(resolve)),
    );
    listMock.mockResolvedValue(
      makeInbox([
        makeInboxGroup([makeInboxItem(1, { text: "invoice please" })]),
        makeInboxGroup([makeInboxItem(2, { text: "gift wrapping" })]),
      ]),
    );
    await renderPage();
    openTab("Inbox");
    for (const button of await screen.findAllByRole("button", { name: "Add concept" })) {
      fireEvent.click(button);
    }
    await waitFor(() => expect(resolvers).toHaveLength(2));

    // 첫 요청이 끝나 다시 불러온 목록에는 두 묶음이 모두 없다
    listMock.mockResolvedValue(makeInbox([]));
    await act(async () => resolvers[0]({ changed: [1], skipped: [] }));
    await waitFor(() => expect(screen.queryByTestId("inbox-group-2")).not.toBeInTheDocument());
    await act(async () => resolvers[1]({ changed: [2], skipped: [] }));

    expect(instanceCard("new-instance-2")).not.toBeNull();
    expect(screen.getByRole("tab", { name: "Ontology" })).toHaveAttribute("aria-selected", "true");
    expect(within(reference()!).getByText("gift wrapping")).toBeInTheDocument();
  });

  it("다른 탭에 다녀와도 고른 조건이 그대로예요", async () => {
    await renderPage();
    openTab("Inbox");
    await screen.findByText("invoice please");
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "all" } });
    await screen.findByText("invoice please");

    openTab("Used by");
    openTab("Inbox");
    expect(screen.getByLabelText("Status")).toHaveValue("all");
  });

  it("승인하지 않은 초안의 변경이 있으면 다시 분류에 쓰이지 않는다고 알려 줘요", async () => {
    getMock.mockResolvedValue(makeBook({ hasUnapprovedChanges: false }));
    await renderPage();
    openTab("Inbox");
    fireEvent.click(await screen.findByRole("button", { name: "Add concept" }));
    openTab("Inbox");
    // 저장하지 않은 편집도 승인하지 않은 변경이다
    expect(screen.getByText(/Unapproved changes are not used/)).toBeInTheDocument();
  });

  it("승인하면 보강함을 다시 불러와 새 버전을 보여 줘요", async () => {
    approveMock.mockResolvedValue({ created: true, version: { version: 3 } });
    await renderPage();
    openTab("Inbox");
    await screen.findByRole("button", { name: "Reclassify 2 with v2" });
    listMock.mockResolvedValue(makeInbox([CONCEPT_GROUP], { latestVersion: 3 }));

    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: "Approve" });
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(submit);

    expect(await screen.findByRole("button", { name: "Reclassify 2 with v3" })).toBeInTheDocument();
  });

  it("뷰어도 목록을 보지만 버튼은 보이지 않아요", async () => {
    setRole("viewer");
    await renderPage();
    openTab("Inbox");
    expect(await screen.findByText("invoice please")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add concept" })).not.toBeInTheDocument();
  });
});
