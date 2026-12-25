import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type { SopInbox } from "@/lib/api/sop-inbox";
import { apiError, BOOK_ID, createWrapper, setRole } from "./procedure-book-fixtures";
import { makeInbox, makeInboxGroup, makeInboxItem } from "./inbox-fixtures";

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
const changeStatusMock = vi.fn();
const embedMock = vi.fn();
const reclassifyMock = vi.fn();
vi.mock("@/lib/api/sop-inbox", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/sop-inbox")>()),
  sopInboxApi: {
    list: (...args: unknown[]) => listMock(...args),
    changeStatus: (...args: unknown[]) => changeStatusMock(...args),
    embed: (...args: unknown[]) => embedMock(...args),
    reclassify: (...args: unknown[]) => reclassifyMock(...args),
  },
}));

import { SopInboxPanel } from "../inbox-panel";

async function renderPanel(
  inbox: SopInbox,
  props: Partial<Parameters<typeof SopInboxPanel>[0]> = {},
) {
  listMock.mockResolvedValue(inbox);
  const onAdd = vi.fn();
  await act(async () => {
    render(
      <SopInboxPanel
        bookId={BOOK_ID}
        hasUnapprovedChanges={false}
        canAddConcept
        onAdd={onAdd}
        {...props}
      />,
      { wrapper: createWrapper() },
    );
  });
  await waitFor(() => expect(screen.queryByRole("status")).not.toBeInTheDocument());
  return { onAdd };
}

const groupCard = (id: number) => screen.getByTestId(`inbox-group-${id}`);
const expand = (id: number) =>
  fireEvent.click(within(groupCard(id)).getByRole("button", { expanded: false }));
const row = (id: number) => screen.getByTestId(`inbox-item-${id}`);

beforeEach(() => {
  vi.resetAllMocks();
  useLocaleStore.setState({ locale: "en" });
  setRole("editor");
});
afterEach(cleanup);

describe("SopInboxPanel 목록", () => {
  it("처음에는 최근 30일의 열린 항목을 물어요", async () => {
    await renderPanel(makeInbox([]));
    expect(listMock).toHaveBeenCalledWith(BOOK_ID, { period: "30d", status: "open" });
    expect(screen.getByText("No customer messages to review")).toBeInTheDocument();
  });

  it("개념 공백과 절차 공백을 나눠 보여 줘요", async () => {
    await renderPanel(
      makeInbox([
        makeInboxGroup([makeInboxItem(1, { text: "invoice please" })]),
        makeInboxGroup([makeInboxItem(2, { text: "partial refund" })], {
          kind: "procedure",
          concept: { id: "refund", label: "Refund" },
        }),
      ]),
    );
    expect(screen.getByRole("tab", { name: /Concept gaps.*1/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("invoice please")).toBeInTheDocument();
    expect(screen.queryByText("partial refund")).not.toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole("tab", { name: /Procedure gaps.*1/ }));
    expect(await screen.findByText("partial refund")).toBeInTheDocument();
    expect(screen.getByText("Refund")).toBeInTheDocument();
  });

  it("기준 개념을 읽지 못한 절차 공백은 알 수 없다고 보여 줘요", async () => {
    await renderPanel(makeInbox([makeInboxGroup([makeInboxItem(1)], { kind: "procedure" })]));
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Procedure gaps/ }));
    expect(await screen.findByText("Unknown concept")).toBeInTheDocument();
  });

  it("묶음에 대표 글과 항목 수를 보이고 펼치면 항목마다 실행 상세로 가는 링크를 보여 줘요", async () => {
    await renderPanel(
      makeInbox([makeInboxGroup([makeInboxItem(1, { text: "first" }), makeInboxItem(2, { text: "second" })])]),
    );
    expect(within(groupCard(1)).getByText("first")).toBeInTheDocument();
    expect(within(groupCard(1)).getByText("2 messages")).toBeInTheDocument();
    expect(screen.queryByText("second")).not.toBeInTheDocument();

    expand(1);
    expect(within(row(2)).getByText("second")).toBeInTheDocument();
    expect(within(row(2)).getByRole("link", { name: "Open run" })).toHaveAttribute(
      "href",
      "/w/team-1/workflows/wf-1/executions/exec-2",
    );
  });

  it("잘린 글과 없는 원문을 표시해요", async () => {
    await renderPanel(
      makeInbox([
        makeInboxGroup([
          makeInboxItem(1, {
            text: "long text",
            textState: "cut",
            result: { outcome: "none", reason: null, version: 2, concept: null, procedure: null, at: "2026-12-02T00:00:00.000Z" },
          }),
        ]),
        makeInboxGroup([makeInboxItem(5, { text: null, textState: "missing" })]),
      ]),
    );
    expand(1);
    expect(within(row(1)).getByText("End cut off")).toBeInTheDocument();
    expect(within(row(1)).getByText("Classified with the cut text")).toBeInTheDocument();
    expect(within(groupCard(5)).getByText("Original text not available")).toBeInTheDocument();
    expect(within(groupCard(5)).queryByRole("button", { name: /Reclassify/ })).not.toBeInTheDocument();
  });

  it("후보 절차가 여럿이라 풀린 항목을 절차 하나를 찾은 항목과 구분해요", async () => {
    const result = { reason: null, version: 2, concept: { id: "refund", label: "Refund" }, at: "2026-12-02T00:00:00.000Z" };
    await renderPanel(
      makeInbox([
        makeInboxGroup([
          makeInboxItem(1, { status: "resolved", result: { ...result, outcome: "undecided", procedure: null } }),
          makeInboxItem(2, {
            status: "resolved",
            result: { ...result, outcome: "procedure_found", procedure: { id: "p", label: "Full refund" } },
          }),
        ]),
      ]),
    );
    expand(1);
    expect(within(row(1)).getByText(/Several candidate procedures/)).toBeInTheDocument();
    expect(within(row(2)).getByText(/Procedure found/)).toBeInTheDocument();
    expect(within(row(2)).getByText(/Full refund/)).toBeInTheDocument();
  });

  it("최신 300건만 실었으면 알려 줘요", async () => {
    await renderPanel(makeInbox([makeInboxGroup([makeInboxItem(1)])], { limited: true }));
    expect(screen.getByText(/Only the latest 300 messages/)).toBeInTheDocument();
  });

  it("상태와 기간을 바꾸면 그 조건으로 다시 물어요", async () => {
    await renderPanel(makeInbox([]));
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "dismissed" } });
    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith(BOOK_ID, { period: "30d", status: "dismissed" }),
    );
    fireEvent.change(screen.getByLabelText("Period"), { target: { value: "90d" } });
    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith(BOOK_ID, { period: "90d", status: "dismissed" }),
    );
  });

  it("직접 고른 기간은 적용을 눌러야 물어요", async () => {
    await renderPanel(makeInbox([]));
    const calls = listMock.mock.calls.length;
    fireEvent.change(screen.getByLabelText("Period"), { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("Start date"), { target: { value: "2026-09-01" } });
    fireEvent.change(screen.getByLabelText("End date"), { target: { value: "2026-09-30" } });
    expect(listMock).toHaveBeenCalledTimes(calls);

    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith(BOOK_ID, {
        period: "custom",
        startDate: "2026-09-01",
        endDate: "2026-09-30",
        status: "open",
      }),
    );

    // 상태를 바꿔도 적용한 기간을 그대로 묻는다
    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "all" } });
    await waitFor(() =>
      expect(listMock).toHaveBeenLastCalledWith(BOOK_ID, {
        period: "custom",
        startDate: "2026-09-01",
        endDate: "2026-09-30",
        status: "all",
      }),
    );
  });

  it("기간이 틀려 거절되면 기간을 고치라고 안내해요", async () => {
    listMock.mockRejectedValue(apiError(400, { error: { code: "VALIDATION_ERROR", message: "x" } }));
    await act(async () => {
      render(
        <SopInboxPanel bookId={BOOK_ID} hasUnapprovedChanges={false} canAddConcept onAdd={vi.fn()} />,
        { wrapper: createWrapper() },
      );
    });
    expect(await screen.findByRole("alert")).toHaveTextContent(/up to 90 days/);
  });
});

describe("SopInboxPanel 뷰어", () => {
  it("뷰어에게는 버튼을 보이지 않고 임베딩을 요청하지 않아요", async () => {
    setRole("viewer");
    await renderPanel(
      makeInbox([makeInboxGroup([makeInboxItem(1)])], { similarity: { state: "pending", missing: 1 } }),
    );
    expand(1);
    for (const name of [/Add concept/, /Reclassify/, /Exclude/]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(within(row(1)).queryByRole("combobox")).not.toBeInTheDocument();
    expect(embedMock).not.toHaveBeenCalled();
    expect(screen.getByText(/only identical messages are grouped/)).toBeInTheDocument();
  });
});

describe("SopInboxPanel 임베딩", () => {
  const pending = (count: number) =>
    makeInbox([makeInboxGroup(Array.from({ length: count }, (_, i) => makeInboxItem(i + 1)))], {
      similarity: { state: "pending", missing: count },
    });

  it("편집자가 열면 100건씩 이어서 요청하고 목록을 다시 불러와요", async () => {
    embedMock.mockResolvedValue({ state: "done", embedded: 100 });
    listMock.mockResolvedValueOnce(pending(150));
    await renderPanel(makeInbox([makeInboxGroup([makeInboxItem(1)])]));

    await waitFor(() => expect(embedMock).toHaveBeenCalledTimes(2));
    expect(embedMock.mock.calls.map(([, ids]) => (ids as number[]).length)).toEqual([100, 50]);
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
  });

  it("없던 임베딩을 모두 만들면 남은 항목을 보내지 않아요", async () => {
    embedMock.mockResolvedValue({ state: "done", embedded: 50 });
    listMock.mockResolvedValueOnce({ ...pending(150), similarity: { state: "pending", missing: 50 } });
    await renderPanel(makeInbox([makeInboxGroup([makeInboxItem(1)])]));

    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
    expect(embedMock).toHaveBeenCalledTimes(1);
    expect(embedMock.mock.calls[0][1]).toHaveLength(100);
  });

  it("실패하면 멈추고 다시 요청하지 않아요", async () => {
    embedMock.mockResolvedValue({ state: "failed", embedded: 0 });
    await renderPanel(pending(150));

    expect(await screen.findByText(/Could not group similar messages/)).toBeInTheDocument();
    expect(embedMock).toHaveBeenCalledTimes(1);

    fireEvent.change(screen.getByLabelText("Status"), { target: { value: "all" } });
    await waitFor(() => expect(listMock).toHaveBeenLastCalledWith(BOOK_ID, { period: "30d", status: "all" }));
    expect(embedMock).toHaveBeenCalledTimes(1);
  });

  it("끝까지 요청했는데 남은 항목이 있어도 같은 목록으로 되풀이하지 않아요", async () => {
    embedMock.mockResolvedValue({ state: "done", embedded: 0 });
    await renderPanel(pending(2));
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
    await act(async () => {});
    expect(embedMock).toHaveBeenCalledTimes(1);
  });

  it("임베딩 설정을 쓸 수 없으면 요청하지 않고 다시 승인하라고 안내해요", async () => {
    await renderPanel(
      makeInbox([makeInboxGroup([makeInboxItem(1)])], { similarity: { state: "unavailable", missing: null } }),
    );
    expect(screen.getByText(/Approve the procedure book again/)).toBeInTheDocument();
    expect(embedMock).not.toHaveBeenCalled();
  });
});

describe("SopInboxPanel 개념 · 절차 추가", () => {
  it("새 항목만 검토 중으로 바꾸고 묶음의 글을 넘겨요", async () => {
    changeStatusMock.mockResolvedValue({ changed: [1], skipped: [] });
    const { onAdd } = await renderPanel(
      makeInbox([
        makeInboxGroup([
          makeInboxItem(1, { text: "first" }),
          makeInboxItem(2, { text: "second", status: "reviewing" }),
        ]),
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Add concept" }));

    await waitFor(() => expect(onAdd).toHaveBeenCalledWith("concept", ["second", "first"]));
    expect(changeStatusMock).toHaveBeenCalledWith(BOOK_ID, {
      items: [{ id: 1, from: "new" }],
      status: "reviewing",
    });
  });

  it("새 항목이 없으면 상태를 바꾸지 않고 바로 더해요", async () => {
    const { onAdd } = await renderPanel(
      makeInbox([
        makeInboxGroup([makeInboxItem(1, { status: "reviewing" })], {
          kind: "procedure",
          concept: { id: "refund", label: "Refund" },
        }),
      ]),
    );
    fireEvent.mouseDown(screen.getByRole("tab", { name: /Procedure gaps/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Add procedure" }));
    expect(onAdd).toHaveBeenCalledWith("procedure", ["message 1"]);
    expect(changeStatusMock).not.toHaveBeenCalled();
  });

  it("상태를 바꾸지 못하면 초안에 더하지 않아요", async () => {
    changeStatusMock.mockRejectedValue(apiError(500, {}));
    const { onAdd } = await renderPanel(makeInbox([makeInboxGroup([makeInboxItem(1)])]));
    fireEvent.click(screen.getByRole("button", { name: "Add concept" }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(onAdd).not.toHaveBeenCalled();
  });

  it("클래스가 없어 개념을 만들 수 없으면 버튼을 끄고 이유를 알려 줘요", async () => {
    await renderPanel(makeInbox([makeInboxGroup([makeInboxItem(1)])]), { canAddConcept: false });
    expect(screen.getByRole("button", { name: "Add concept" })).toBeDisabled();
    expect(screen.getByText("Add a class first")).toBeInTheDocument();
  });
});

describe("SopInboxPanel 상태 변경", () => {
  it("묶음을 제외하면 열린 항목에만 사유를 붙여 보내요", async () => {
    changeStatusMock.mockResolvedValue({ changed: [1, 2], skipped: [] });
    await renderPanel(
      makeInbox([
        makeInboxGroup([
          makeInboxItem(1),
          makeInboxItem(2, { status: "reviewing" }),
          makeInboxItem(3, { status: "resolved" }),
        ]),
      ]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Exclude" }));
    const dialog = await screen.findByRole("dialog");
    const submit = within(dialog).getByRole("button", { name: "Exclude" });
    expect(submit).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "   " } });
    expect(submit).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: " spam " } });
    fireEvent.click(submit);

    await waitFor(() =>
      expect(changeStatusMock).toHaveBeenCalledWith(BOOK_ID, {
        items: [
          { id: 2, from: "reviewing" },
          { id: 1, from: "new" },
        ],
        status: "dismissed",
        dismissReason: "spam",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(listMock).toHaveBeenCalledTimes(2);
  });

  it("항목마다 상태를 바꾸고 다른 사람이 먼저 바꾼 항목은 알려 줘요", async () => {
    changeStatusMock.mockResolvedValue({ changed: [], skipped: [{ id: 1, reason: "status_changed" }] });
    await renderPanel(
      makeInbox([makeInboxGroup([makeInboxItem(1, { status: "dismissed", dismissReason: "spam" })])]),
    );
    expand(1);
    expect(within(row(1)).getByText(/spam/)).toBeInTheDocument();
    fireEvent.change(within(row(1)).getByRole("combobox"), { target: { value: "reviewing" } });

    await waitFor(() =>
      expect(changeStatusMock).toHaveBeenCalledWith(BOOK_ID, {
        items: [{ id: 1, from: "dismissed" }],
        status: "reviewing",
      }),
    );
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/1 .*already changed/)));
  });

  it("사람은 해결로 바꿀 수 없고 제외를 고르면 사유를 물어요", async () => {
    await renderPanel(makeInbox([makeInboxGroup([makeInboxItem(1)])]));
    expand(1);
    const select = within(row(1)).getByRole("combobox");
    expect(within(select).queryByRole("option", { name: "Resolved" })).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: "dismissed" } });
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(changeStatusMock).not.toHaveBeenCalled();
  });
});

describe("SopInboxPanel 다시 분류", () => {
  it("버튼에 승인 버전과 건수를 적고 오래된 20건만 보내요", async () => {
    reclassifyMock.mockResolvedValue({ version: 2, items: [] });
    await renderPanel(
      makeInbox([makeInboxGroup(Array.from({ length: 23 }, (_, i) => makeInboxItem(i + 1)))]),
    );
    expect(screen.getByText(/3 will remain/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reclassify 20 with v2" }));
    await waitFor(() => expect(reclassifyMock).toHaveBeenCalledTimes(1));
    expect(reclassifyMock.mock.calls[0][1]).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it("끝나면 결과를 나눠 알리고 목록을 다시 불러와요", async () => {
    const base = { concept: null, procedure: null };
    reclassifyMock.mockResolvedValue({
      version: 2,
      items: [
        { ...base, id: 1, outcome: "procedure_found", reason: null, status: "resolved" },
        { ...base, id: 2, outcome: "none", reason: null, status: "new" },
        { ...base, id: 3, outcome: "failed", reason: "time_limit", status: "new" },
        { ...base, id: 4, outcome: "skipped", reason: "in_progress", status: "new" },
      ],
    });
    await renderPanel(makeInbox([makeInboxGroup([1, 2, 3, 4].map((id) => makeInboxItem(id)))]));
    fireEvent.click(screen.getByRole("button", { name: "Reclassify 4 with v2" }));

    await waitFor(() => expect(toastSuccess).toHaveBeenCalledTimes(1));
    const [title, options] = toastSuccess.mock.calls[0] as [string, { description: string }];
    expect(title).toMatch(/v2/);
    expect(options.description).toBe("Resolved 1 · Still open 1 · Failed 1 (time limit reached) · Skipped 1 (being classified by another request)");
    await waitFor(() => expect(listMock).toHaveBeenCalledTimes(2));
  });

  it("하나도 판정하지 못했으면 성공으로 알리지 않아요", async () => {
    reclassifyMock.mockResolvedValue({
      version: 2,
      items: [
        { id: 1, outcome: "failed", reason: "model_unavailable", status: "new", concept: null, procedure: null },
      ],
    });
    await renderPanel(makeInbox([makeInboxGroup([makeInboxItem(1)])]));
    fireEvent.click(screen.getByRole("button", { name: "Reclassify 1 with v2" }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("No messages were reclassified", {
        description: "Failed 1 (no model available)",
      }),
    );
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("승인 안 된 변경이 있으면 쓰이지 않는다고 알려 줘요", async () => {
    await renderPanel(makeInbox([makeInboxGroup([makeInboxItem(1)])]), { hasUnapprovedChanges: true });
    expect(screen.getByText(/Unapproved changes are not used/)).toBeInTheDocument();
  });

  it("요청이 실패하면 알리고 버튼을 다시 누를 수 있어요", async () => {
    reclassifyMock.mockRejectedValue(apiError(500, {}));
    await renderPanel(makeInbox([makeInboxGroup([makeInboxItem(1)])]));
    const button = screen.getByRole("button", { name: "Reclassify 1 with v2" });
    fireEvent.click(button);
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    await waitFor(() => expect(button).toBeEnabled());
  });
});
