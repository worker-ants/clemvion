import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type { SopApprovalRequest } from "@/lib/api/sop-approval-requests";
import { apiError, BOOK_ID, createWrapper, setRole } from "./procedure-book-fixtures";
import {
  makeApprovalPage,
  makeApprovalRequest,
  makeCheck,
  REQUEST_ID,
} from "./approval-request-fixtures";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", async () =>
  (await import("./procedure-book-fixtures")).mockSonnerModule({
    success: () => toastSuccess,
    error: () => toastError,
  }),
);

vi.mock("@/lib/workspace/use-workspace-slug", () => ({ useWorkspaceSlug: () => "team-1" }));

const listMock = vi.fn();
const getMock = vi.fn();
const decideMock = vi.fn();
vi.mock("@/lib/api/sop-approval-requests", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/sop-approval-requests")>()),
  sopApprovalRequestsApi: {
    list: (...args: unknown[]) => listMock(...args),
    get: (...args: unknown[]) => getMock(...args),
    decide: (...args: unknown[]) => decideMock(...args),
  },
}));

import { SopApprovalRequestsPanel } from "../approval-requests-panel";

const NOW = new Date("2026-12-27T00:30:00.000Z");
const DECIDED = {
  decidedBy: { id: "u-1", name: "Kim" },
  decidedAt: "2026-12-27T00:20:00.000Z",
} as const;

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** 요청의 응답과 react-query 가 타이머로 미루는 알림까지 비운다. */
const flush = () => advance(10);

async function renderPanel(props: Partial<Parameters<typeof SopApprovalRequestsPanel>[0]> = {}) {
  const onShowList = vi.fn();
  const element = (next: typeof props) => (
    <SopApprovalRequestsPanel
      bookId={BOOK_ID}
      active
      approvalRequestId={null}
      onShowList={onShowList}
      {...props}
      {...next}
    />
  );
  const view = render(element({}), { wrapper: createWrapper() });
  await flush();
  return { onShowList, rerender: (next: typeof props) => view.rerender(element(next)) };
}

async function renderItem(request: SopApprovalRequest) {
  listMock.mockResolvedValue(makeApprovalPage([request]));
  await renderPanel();
  return card(request.id);
}

const card = (id = REQUEST_ID) => screen.getByTestId(`approval-request-${id}`);
const click = (name: string, scope: HTMLElement = card()) =>
  fireEvent.click(within(scope).getByRole("button", { name }));
const dialog = () => screen.getByRole("dialog");
const submit = async (name: string) => {
  click(name, dialog());
  await flush();
};
const type = (label: string | RegExp, value: string) =>
  fireEvent.change(within(dialog()).getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ now: NOW });
  useLocaleStore.setState({ locale: "en" });
  setRole("editor");
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("SopApprovalRequestsPanel 목록", () => {
  it("처음에는 승인 대기만 물어보고 없으면 빈 상태를 보인다", async () => {
    listMock.mockResolvedValue(makeApprovalPage([]));
    await renderPanel();
    expect(listMock).toHaveBeenCalledWith(BOOK_ID, { status: "pending", page: 1 });
    expect(screen.getByText("No requests are waiting for approval")).toBeInTheDocument();
  });

  it("불러오는 동안과 실패했을 때를 알린다", async () => {
    let fail: (error: unknown) => void = () => {};
    listMock.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    await renderPanel();
    expect(screen.getByRole("status")).toHaveTextContent("Loading approval requests");
    fail(apiError(503, {}));
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't load approval requests");
  });

  it("상태를 바꾸면 첫 페이지부터 다시 묻는다", async () => {
    listMock.mockImplementation(async (_bookId, { page }) =>
      makeApprovalPage([makeApprovalRequest()], { page, totalItems: 41, totalPages: 3 }),
    );
    await renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "2" }));
    await flush();
    expect(listMock).toHaveBeenLastCalledWith(BOOK_ID, { status: "pending", page: 2 });

    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), { target: { value: "all" } });
    await flush();
    expect(listMock).toHaveBeenLastCalledWith(BOOK_ID, { status: "all", page: 1 });
  });

  it("보던 페이지가 없어지면 마지막 페이지로 옮긴다", async () => {
    listMock.mockImplementation(async (_bookId, { page }) =>
      page === 1
        ? makeApprovalPage([makeApprovalRequest()], { totalItems: 21, totalPages: 2 })
        : makeApprovalPage([], { page, totalItems: 20, totalPages: 1 }),
    );
    await renderPanel();
    fireEvent.click(screen.getByRole("button", { name: "2" }));
    await flush();
    await flush();
    expect(listMock).toHaveBeenLastCalledWith(BOOK_ID, { status: "pending", page: 1 });
    expect(card()).toBeInTheDocument();
  });
});

describe("SopApprovalRequestsPanel 항목", () => {
  it("절차 · action · 시각 · 남은 시간과 실행 상세 링크를 보인다", async () => {
    const item = await renderItem(makeApprovalRequest());
    expect(within(item).getByText("Return an order")).toBeInTheDocument();
    expect(within(item).getByText("Request a return")).toBeInTheDocument();
    expect(within(item).getByText("23h 30m left")).toBeInTheDocument();
    expect(within(item).getByText(/^Requested /)).toBeInTheDocument();
    expect(within(item).getByRole("link", { name: "Open run" })).toHaveAttribute(
      "href",
      "/w/team-1/workflows/wf-1/executions/ex-1",
    );
    expect(within(item).queryByText("Test")).not.toBeInTheDocument();
  });

  it("남은 시간은 시간이 지나면 줄어든다", async () => {
    const item = await renderItem(makeApprovalRequest());
    await advance(60_000);
    expect(within(item).getByText("23h 29m left")).toBeInTheDocument();
  });

  it("입력값마다 이름 · 값 · 출처를 보이고 내부용 값을 표시한다", async () => {
    const item = await renderItem(makeApprovalRequest());
    const rows = within(item).getAllByRole("row").slice(1);
    expect(rows[0]).toHaveTextContent("Order number");
    expect(rows[0]).toHaveTextContent("ORDER-1");
    expect(rows[0]).toHaveTextContent("Customer");
    expect(rows[0]).not.toHaveTextContent("Internal");
    expect(rows[1]).toHaveTextContent("Customer grade");
    expect(rows[1]).toHaveTextContent("Internal");
    expect(within(rows[1]).getAllByRole("cell")[0]).toHaveTextContent("—");
  });

  it("검증에서 맞지 않은 것이 있으면 경고와 이유를 보이고 결정은 막지 않는다", async () => {
    const item = await renderItem(
      makeApprovalRequest({
        action: {
          checks: [
            makeCheck({ verdict: "false", reason: "asked for an exchange" }),
            makeCheck({ kind: "semantic", target: "orderNo", verdict: "undecidable", reason: "" }),
          ],
        },
      }),
    );
    expect(within(item).getByText("Check this before you approve")).toBeInTheDocument();
    expect(within(item).getByText("This doesn't match what the customer said")).toBeInTheDocument();
    expect(within(item).getByText("Reason: asked for an exchange")).toBeInTheDocument();
    // 값은 화면에 보이는 이름으로 부른다
    expect(within(item).getByText(/whether the value of "Order number" meets/)).toBeInTheDocument();
    expect(within(item).getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("dry-run 요청에는 「테스트」 표시를 붙인다", async () => {
    const item = await renderItem(makeApprovalRequest({ dryRun: true }));
    expect(within(item).getByText("Test")).toBeInTheDocument();
  });

  it("결정했지만 아직 반영하지 않았으면 처리 중으로 보이고 반영할 때까지 다시 불러온다", async () => {
    const request = makeApprovalRequest({ status: "approved", memo: "called the customer", ...DECIDED });
    const item = await renderItem(request);
    expect(within(item).getByText("Processing")).toBeInTheDocument();
    expect(within(item).getByText(/^Approved by Kim/)).toBeInTheDocument();
    expect(within(item).getByText("called the customer")).toBeInTheDocument();
    expect(within(item).queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();

    const applied = { ...request, appliedAt: "2026-12-27T00:30:02.000Z", result: "executed" as const };
    listMock.mockResolvedValue(makeApprovalPage([applied]));
    await advance(3_100);
    expect(within(card()).queryByText("Processing")).not.toBeInTheDocument();
    expect(within(card()).getByText("Completed")).toBeInTheDocument();
    const calls = listMock.mock.calls.length;
    await advance(10_000);
    expect(listMock).toHaveBeenCalledTimes(calls);
  });

  it("다시 불러오다 실패해도 이어서 시도하고 절차집이 지워졌으면 멈춘다", async () => {
    await renderItem(makeApprovalRequest({ status: "approved", ...DECIDED }));
    listMock.mockRejectedValue(apiError(503, {}));
    await advance(3_100);
    expect(card()).toBeInTheDocument();
    await advance(3_100);
    expect(listMock).toHaveBeenCalledTimes(3);

    listMock.mockRejectedValue(apiError(404, { error: { code: "RESOURCE_NOT_FOUND" } }));
    await advance(3_100);
    await advance(10_000);
    expect(listMock).toHaveBeenCalledTimes(4);
  });

  it("승인을 기다리는 요청만 있으면 되풀이해서 불러오지 않는다", async () => {
    await renderItem(makeApprovalRequest());
    await advance(10_000);
    expect(listMock).toHaveBeenCalledTimes(1);
  });

  it("처리 결과를 확인하지 못했으면 외부 서비스를 확인하라고 안내한다", async () => {
    const item = await renderItem(
      makeApprovalRequest({
        status: "approved",
        result: "unknown",
        appliedAt: "2026-12-27T00:21:00.000Z",
        ...DECIDED,
      }),
    );
    expect(within(item).getByText("Couldn't confirm the result")).toBeInTheDocument();
    expect(
      within(item).getByText("Check in the external service whether it was processed."),
    ).toBeInTheDocument();
  });

  it("종료한 요청은 까닭을, 거절한 요청은 고객에게 전한 안내를 보인다", async () => {
    const closed = makeApprovalRequest({ status: "closed", closeReason: "customer_cancelled" });
    const rejected = makeApprovalRequest({
      id: "33333333-3333-4333-8333-333333333333",
      status: "rejected",
      customerMessage: "The return window has passed",
      result: "not_run",
      appliedAt: "2026-12-27T00:21:00.000Z",
      ...DECIDED,
      decidedBy: null,
    });
    listMock.mockResolvedValue(makeApprovalPage([closed, rejected]));
    await renderPanel();
    expect(within(card(closed.id)).getByText("The customer cancelled the request")).toBeInTheDocument();
    const item = card(rejected.id);
    expect(within(item).getByText(/^Rejected by Unknown user/)).toBeInTheDocument();
    expect(within(item).getByText("The return window has passed")).toBeInTheDocument();
    expect(within(item).getByText("Message sent to the customer")).toBeInTheDocument();
  });
});

describe("SopApprovalRequestsPanel 권한", () => {
  it.each([
    ["viewer", "editor", false],
    ["editor", "editor", true],
    ["editor", "admin", false],
    ["admin", "admin", true],
    ["owner", "admin", true],
  ] as const)("%s 는 %s 이상이 결정하는 요청의 버튼이 %s 다", async (role, approverRole, visible) => {
    setRole(role);
    const item = await renderItem(makeApprovalRequest({ approverRole }));
    expect(within(item).queryAllByRole("button", { name: /^(Approve|Reject)$/ })).toHaveLength(
      visible ? 2 : 0,
    );
    expect(within(item).queryAllByText("Only an admin can decide on this request")).toHaveLength(
      !visible && approverRole === "admin" ? 1 : 0,
    );
  });
});

describe("SopApprovalRequestsPanel 결정", () => {
  const approved = makeApprovalRequest({ status: "approved", ...DECIDED });

  it("승인 창은 외부 서비스에 실제로 반영된다고 알리고 메모를 붙여 보낸다", async () => {
    await renderItem(makeApprovalRequest());
    click("Approve");
    expect(dialog()).toHaveTextContent("Approving makes a real change in the external service");
    expect(dialog()).toHaveTextContent("Return an order");
    expect(dialog()).toHaveTextContent("Request a return");
    expect(within(dialog()).queryByLabelText("Message to the customer")).not.toBeInTheDocument();

    decideMock.mockResolvedValue(approved);
    listMock.mockResolvedValue(makeApprovalPage([]));
    getMock.mockResolvedValue(approved);
    type("Note", "  checked  ");
    await submit("Approve");
    expect(decideMock).toHaveBeenCalledWith(BOOK_ID, REQUEST_ID, { decision: "approve", memo: "checked" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(toastSuccess).toHaveBeenCalledWith("Approved");
  });

  it("결정한 요청은 승인 대기 목록에서 빠져도 방금 결정한 요청에 남아 결과까지 보인다", async () => {
    await renderItem(makeApprovalRequest());
    decideMock.mockResolvedValue(approved);
    listMock.mockResolvedValue(makeApprovalPage([]));
    getMock.mockResolvedValue(approved);
    click("Approve");
    await submit("Approve");

    const recent = screen.getByRole("region", { name: "Just decided" });
    expect(within(recent).getByText("Processing")).toBeInTheDocument();
    getMock.mockResolvedValue({ ...approved, result: "executed", appliedAt: "2026-12-27T00:31:00.000Z" });
    await advance(3_100);
    expect(within(recent).getByText("Completed")).toBeInTheDocument();

    // 전체를 보면 목록에 있으므로 두 번 보이지 않는다
    listMock.mockResolvedValue(makeApprovalPage([approved]));
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), { target: { value: "all" } });
    await flush();
    expect(screen.queryByRole("region", { name: "Just decided" })).not.toBeInTheDocument();
    expect(screen.getAllByTestId(`approval-request-${REQUEST_ID}`)).toHaveLength(1);
  });

  it("dry-run 요청의 승인 창은 외부 서비스에 반영되지 않는다고 알린다", async () => {
    await renderItem(makeApprovalRequest({ dryRun: true }));
    click("Approve");
    expect(dialog()).toHaveTextContent("nothing changes in the external service");
    expect(dialog()).not.toHaveTextContent("Approving makes a real change");
  });

  it("거절 창은 담당자 메모와 고객 안내를 따로 받고 비운 칸은 보내지 않는다", async () => {
    await renderItem(makeApprovalRequest());
    click("Reject");
    const memo = within(dialog()).getByLabelText("Note");
    const message = within(dialog()).getByLabelText("Message to the customer");
    expect(memo).toHaveAccessibleDescription(/Only staff can see this/);
    expect(message).toHaveAccessibleDescription(/exactly as you write it/);
    expect(memo).toHaveAttribute("maxlength", "500");
    expect(message).toHaveAttribute("maxlength", "500");

    decideMock.mockResolvedValue(makeApprovalRequest({ status: "rejected", ...DECIDED }));
    getMock.mockResolvedValue(makeApprovalRequest({ status: "rejected", ...DECIDED }));
    type("Note", "   ");
    type("Message to the customer", "Please contact us");
    await submit("Reject");
    expect(decideMock).toHaveBeenCalledWith(BOOK_ID, REQUEST_ID, {
      decision: "reject",
      customerMessage: "Please contact us",
    });
    expect(toastSuccess).toHaveBeenCalledWith("Rejected");
  });

  it("다른 담당자가 먼저 결정했으면 창을 닫고 알린 뒤 결정한 내용을 다시 불러와 보인다", async () => {
    await renderItem(makeApprovalRequest());
    decideMock.mockRejectedValue(
      apiError(409, { error: { code: "SOP_APPROVAL_NOT_PENDING", details: { status: "rejected" } } }),
    );
    listMock.mockResolvedValue(makeApprovalPage([]));
    getMock.mockResolvedValue(makeApprovalRequest({ status: "rejected", ...DECIDED }));
    click("Approve");
    await submit("Approve");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/already been decided/));
    expect(within(card()).getByText(/^Rejected by Kim/)).toBeInTheDocument();
  });

  it("다시 보낼 수 있는 실패면 적은 글을 남긴 채 창에 까닭을 보인다", async () => {
    await renderItem(makeApprovalRequest());
    decideMock.mockRejectedValue(apiError(503, {}));
    click("Reject");
    type("Message to the customer", "Please contact us");
    await submit("Reject");
    expect(within(dialog()).getByRole("alert")).toHaveTextContent(/Couldn't confirm that the decision/);
    expect(within(dialog()).getByLabelText("Message to the customer")).toHaveValue("Please contact us");
    // 저장됐을 수도 있으므로 목록을 다시 불러온다
    expect(listMock).toHaveBeenCalledTimes(2);
  });

  it("보내는 동안에는 다시 보내거나 닫지 못한다", async () => {
    await renderItem(makeApprovalRequest());
    decideMock.mockReturnValue(new Promise(() => {}));
    click("Approve");
    await submit("Approve");
    expect(within(dialog()).getByRole("button", { name: "Approve" })).toBeDisabled();
    fireEvent.keyDown(dialog(), { key: "Escape" });
    expect(dialog()).toBeInTheDocument();
    expect(decideMock).toHaveBeenCalledTimes(1);
  });
});

describe("SopApprovalRequestsPanel 요청 하나", () => {
  it("상태와 관계없이 그 요청만 보이고 목록으로 돌아갈 수 있다", async () => {
    getMock.mockResolvedValue(makeApprovalRequest({ status: "closed", closeReason: "session_ended" }));
    const { onShowList } = await renderPanel({ approvalRequestId: REQUEST_ID });
    expect(getMock).toHaveBeenCalledWith(BOOK_ID, REQUEST_ID);
    expect(listMock).not.toHaveBeenCalled();
    expect(within(card()).getByText("Closed")).toBeInTheDocument();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show the list" }));
    expect(onShowList).toHaveBeenCalledTimes(1);
  });

  it("없는 요청이면 찾을 수 없다고 알린다", async () => {
    getMock.mockResolvedValue(null);
    await renderPanel({ approvalRequestId: REQUEST_ID });
    expect(screen.getByText("Approval request not found")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show the list" })).toBeInTheDocument();
  });

  it("여기서 결정하면 저장한 항목으로 바뀐다", async () => {
    getMock.mockResolvedValue(makeApprovalRequest());
    await renderPanel({ approvalRequestId: REQUEST_ID });
    const approved = makeApprovalRequest({ status: "approved", ...DECIDED });
    decideMock.mockResolvedValue(approved);
    getMock.mockResolvedValue(approved);
    click("Approve");
    await submit("Approve");
    expect(within(card()).getByText("Processing")).toBeInTheDocument();
    expect(screen.getAllByTestId(`approval-request-${REQUEST_ID}`)).toHaveLength(1);
  });
});

describe("SopApprovalRequestsPanel 탭을 감췄을 때", () => {
  it("감춘 동안에는 묻지 않고 다시 열면 새로 불러온다", async () => {
    listMock.mockResolvedValue(
      makeApprovalPage([makeApprovalRequest({ status: "approved", ...DECIDED })]),
    );
    const { rerender } = await renderPanel();
    rerender({ active: false });
    const calls = listMock.mock.calls.length;
    await advance(10_000);
    expect(listMock).toHaveBeenCalledTimes(calls);
    rerender({ active: true });
    await flush();
    expect(listMock).toHaveBeenCalledTimes(calls + 1);
  });
});
