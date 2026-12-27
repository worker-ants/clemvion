import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { apiError, BOOK_ID, createWrapper } from "./procedure-book-fixtures";
import {
  makeReceivedTemplate,
  makeSharedTemplate,
  makeSharedTemplateDetail,
  neverAnswers,
  REFRESHED_KEYS,
  setWorkspaces,
  spyOnRefresh,
  TEMPLATE_ID,
} from "./shared-template-fixtures";

vi.mock("next/navigation", () => ({ useParams: () => ({ slug: "team-1" }) }));

const toastSuccess = vi.fn();
vi.mock("sonner", async () =>
  (await import("./procedure-book-fixtures")).mockSonnerModule({ success: () => toastSuccess }),
);

const shared = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  updateTargets: vi.fn(),
  withdraw: vi.fn(),
}));
vi.mock("@/lib/api/shared-procedure-book-templates", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/shared-procedure-book-templates")>()),
  sharedProcedureBookTemplatesApi: shared,
}));

import { PublishedTemplatesDialog } from "../published-templates-dialog";

async function renderDialog() {
  const onOpenChange = vi.fn();
  await act(async () => {
    render(<PublishedTemplatesDialog open onOpenChange={onOpenChange} />, { wrapper: createWrapper() });
  });
  return { onOpenChange };
}

async function openTargets() {
  fireEvent.click(await screen.findByRole("button", { name: 'Change sharing of "본사 CS 표준"' }));
  return screen.findByRole("dialog", { name: "Change sharing" });
}

async function openWithdraw() {
  fireEvent.click(await screen.findByRole("button", { name: 'Withdraw "본사 CS 표준"' }));
  return screen.findByRole("dialog", { name: 'Withdraw "본사 CS 표준"?' });
}

describe("PublishedTemplatesDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setWorkspaces("admin");
    shared.list.mockResolvedValue([makeSharedTemplate()]);
    shared.get.mockResolvedValue(makeSharedTemplateDetail());
    shared.updateTargets.mockResolvedValue(makeSharedTemplateDetail());
    shared.withdraw.mockResolvedValue(undefined);
  });
  afterEach(cleanup);

  it("이 워크스페이스가 게시한 것만 게시 버전 · 공유 대상 수 · 원본 링크와 함께 보여요", async () => {
    shared.list.mockResolvedValue([
      makeSharedTemplate(),
      makeSharedTemplate({ id: "t-2", name: "원본 없는 템플릿", procedureBookId: null, shareCount: 0 }),
      makeReceivedTemplate({ id: "t-3", name: "받은 템플릿" }),
    ]);
    await renderDialog();

    const row = (await screen.findByText("본사 CS 표준")).closest("li")!;
    expect(within(row).getByText("Published version 3")).toBeInTheDocument();
    expect(within(row).getByText(/Shared with 2 workspaces/)).toBeInTheDocument();
    expect(within(row).getByRole("link")).toHaveAttribute(
      "href",
      `/w/team-1/procedure-books/${BOOK_ID}`,
    );

    const orphan = screen.getByText("원본 없는 템플릿").closest("li")!;
    expect(within(orphan).getByText(/source procedure book was deleted/)).toBeInTheDocument();
    expect(within(orphan).queryByRole("link")).not.toBeInTheDocument();
    expect(within(orphan).getByRole("button", { name: /^Withdraw/ })).toBeInTheDocument();

    expect(screen.queryByText("받은 템플릿")).not.toBeInTheDocument();
  });

  it("공유 대상을 바꾸면 더할 것과 뺄 것만 보내요", async () => {
    await renderDialog();
    const dialog = await openTargets();

    const unknown = await within(dialog).findByRole("checkbox", { name: /A workspace you're not in/ });
    expect(within(dialog).getByRole("button", { name: "Save" })).toBeDisabled();
    fireEvent.click(unknown);
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "3호점" }));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    });

    expect(shared.updateTargets).toHaveBeenCalledWith(TEMPLATE_ID, {
      addWorkspaceIds: ["ws-new"],
      removeWorkspaceIds: ["ws-unknown-1"],
    });
    expect(toastSuccess).toHaveBeenCalledWith("Sharing updated");
    await waitFor(() => expect(shared.list).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("dialog", { name: "Change sharing" })).not.toBeInTheDocument();
  });

  it("공유 대상을 바꾸지 못하면 고른 것을 남기고 까닭을 알려요", async () => {
    shared.updateTargets.mockRejectedValue(
      apiError(422, {
        error: {
          code: "PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_NOT_ALLOWED",
          details: { workspaceIds: ["ws-new"] },
        },
      }),
    );
    await renderDialog();
    const dialog = await openTargets();
    fireEvent.click(await within(dialog).findByRole("checkbox", { name: "3호점" }));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    });

    expect(within(dialog).getByRole("alert")).toHaveTextContent("3호점");
    expect(within(dialog).getByRole("checkbox", { name: "3호점" })).toBeChecked();
  });

  it("거두기 전에 되돌릴 수 없고 이미 만든 것은 그대로라고 알려요", async () => {
    await renderDialog();
    const dialog = await openWithdraw();

    expect(dialog).toHaveTextContent("This can't be undone");
    expect(dialog).toHaveTextContent("already created from this template stay as they are");
    expect(dialog).toHaveTextContent("Content already copied into those procedure books can't be removed");
    expect(shared.withdraw).not.toHaveBeenCalled();

    shared.list.mockResolvedValue([]);
    const refreshed = spyOnRefresh();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Withdraw" }));
    });
    expect(refreshed()).toEqual(REFRESHED_KEYS);

    expect(shared.withdraw).toHaveBeenCalledWith(TEMPLATE_ID);
    expect(await screen.findByText("No published templates")).toBeInTheDocument();
  });

  it("거두지 못하면 까닭을 알리고 확인 창을 닫지 않아요", async () => {
    shared.withdraw.mockRejectedValue(apiError(403, { error: { code: "ADMIN_REQUIRED" } }));
    await renderDialog();
    const dialog = await openWithdraw();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Withdraw" }));
    });

    expect(within(dialog).getByRole("alert")).toHaveTextContent(/admin/i);
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it("거두는 동안에는 확인 창을 닫을 수 없어요", async () => {
    shared.withdraw.mockImplementation(neverAnswers);
    const { onOpenChange } = await renderDialog();
    const dialog = await openWithdraw();
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Withdraw" }));
    });

    expect(within(dialog).getByRole("button", { name: "Withdraw" })).toBeDisabled();
    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(dialog).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("공유 대상을 저장하는 동안에는 창을 닫을 수 없어요", async () => {
    shared.updateTargets.mockImplementation(neverAnswers);
    const { onOpenChange } = await renderDialog();
    const dialog = await openTargets();
    fireEvent.click(await within(dialog).findByRole("checkbox", { name: "3호점" }));
    await act(async () => {
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    });

    expect(within(dialog).getByRole("button", { name: "Cancel" })).toBeDisabled();
    expect(within(dialog).getByRole("checkbox", { name: "3호점" })).toBeDisabled();
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(dialog).toBeInTheDocument();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("목록을 불러오지 못하면 알리고 다시 불러올 수 있어요", async () => {
    shared.list.mockRejectedValueOnce(apiError(500, { error: { code: "INTERNAL_ERROR" } }));
    await renderDialog();

    expect(await screen.findByRole("alert")).toHaveTextContent("Failed to load published templates");
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(await screen.findByText("본사 CS 표준")).toBeInTheDocument();
  });
});
