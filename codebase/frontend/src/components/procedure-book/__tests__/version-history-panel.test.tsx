import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  apiError,
  BOOK_ID,
  CHECK_WARNINGS_ONLY,
  createWrapper,
  makeBook,
  setRole,
} from "./procedure-book-fixtures";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    success: (...args: unknown[]) => toastSuccess(...args),
    error: (...args: unknown[]) => toastError(...args),
  },
}));

const downloadMock = vi.fn();
vi.mock("@/lib/utils/download-blob", () => ({
  downloadBlob: (...args: unknown[]) => downloadMock(...args),
}));

const listVersionsMock = vi.fn();
const getVersionMock = vi.fn();
const restoreMock = vi.fn();
const exportMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api/procedure-books")>();
  return {
    ...actual,
    procedureBooksApi: {
      ...actual.procedureBooksApi,
      listVersions: (...args: unknown[]) => listVersionsMock(...args),
      getVersion: (...args: unknown[]) => getVersionMock(...args),
      restoreVersion: (...args: unknown[]) => restoreMock(...args),
      exportYaml: (...args: unknown[]) => exportMock(...args),
    },
  };
});

import { ProcedureBookVersionHistoryPanel } from "../version-history-panel";

const VERSION_2 = {
  version: 2,
  versionId: "v-2",
  approvedAt: "2026-12-01T00:00:00.000Z",
  approvedBy: { id: "u-1", name: "Kim" },
  note: "반품 기한 변경",
  services: ["cafe24"],
  warningCount: 1,
  embeddingModel: "text-embedding-3-small",
};

async function renderPanel() {
  const props = { book: makeBook(), onRestored: vi.fn(), onReload: vi.fn() };
  await act(async () => {
    render(<ProcedureBookVersionHistoryPanel {...props} />, { wrapper: createWrapper() });
  });
  return props;
}

describe("ProcedureBookVersionHistoryPanel", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    listVersionsMock.mockResolvedValue({ items: [VERSION_2], page: 1, totalItems: 1, totalPages: 1 });
  });
  afterEach(cleanup);

  it("승인한 버전을 승인자 · 메모 · 남은 경고 수 · 임베딩 모델과 함께 보여 줘요", async () => {
    await renderPanel();

    const row = await screen.findByTestId("version-row-2");
    expect(within(row).getByText("v2")).toBeInTheDocument();
    expect(within(row).getByText("Kim")).toBeInTheDocument();
    expect(within(row).getByText("반품 기한 변경")).toBeInTheDocument();
    expect(within(row).getByText("text-embedding-3-small")).toBeInTheDocument();
    expect(listVersionsMock).toHaveBeenCalledWith(BOOK_ID, { page: 1, limit: 20 });
  });

  it("버전을 고르면 그 정의와 승인할 때 남은 경고를 읽기 전용으로 보여 줘요", async () => {
    getVersionMock.mockResolvedValue({
      ...VERSION_2,
      definition: makeBook().draft.definition,
      warnings: CHECK_WARNINGS_ONLY.issues,
    });
    await renderPanel();

    await act(async () => {
      fireEvent.click(await screen.findByText("v2"));
    });

    const view = screen.getByTestId("version-view");
    expect(within(view).getByText("v2 definition (read-only)")).toBeInTheDocument();
    expect((await within(view).findAllByText("환불")).length).toBeGreaterThan(0);
    expect(getVersionMock).toHaveBeenCalledWith(BOOK_ID, 2);
  });

  it("저장된 경고가 일부만 실렸으면 전체 수를 세고 그 사실을 화면 언어로 알려요", async () => {
    getVersionMock.mockResolvedValue({
      ...VERSION_2,
      warningCount: 205,
      definition: makeBook().draft.definition,
      warnings: CHECK_WARNINGS_ONLY.issues,
    });
    await renderPanel();
    await act(async () => {
      fireEvent.click(await screen.findByText("v2"));
    });

    const view = screen.getByTestId("version-view");
    const tab = await within(view).findByRole("tab", { name: "Warnings 205" });
    const notice = within(view).getByTestId("truncated-issues");
    expect(notice).toHaveTextContent("Showing only 1 of 205 warnings");
    expect(notice).toHaveTextContent("Items without a mark may also have problems");
    fireEvent.mouseDown(tab);
    expect(await within(view).findByText("205 warnings")).toBeInTheDocument();
    expect(within(view).getAllByTestId("truncated-issues")).toHaveLength(1);

    act(() => useLocaleStore.setState({ locale: "ko" }));
    expect(notice).toHaveTextContent("경고 205건 가운데 1건만 보여요");
    expect(notice).toHaveTextContent("표시가 없는 항목에도 문제가 있을 수 있어요");
  });

  it("저장된 경고가 모두 실렸으면 일부만 보인다는 안내가 없어요", async () => {
    getVersionMock.mockResolvedValue({
      ...VERSION_2,
      definition: makeBook().draft.definition,
      warnings: CHECK_WARNINGS_ONLY.issues,
    });
    await renderPanel();
    await act(async () => {
      fireEvent.click(await screen.findByText("v2"));
    });

    expect(await screen.findByRole("tab", { name: "Warnings 1" })).toBeInTheDocument();
    expect(screen.queryByTestId("truncated-issues")).not.toBeInTheDocument();
  });

  it("초안으로 불러오기는 확인을 받은 뒤 화면이 읽은 revision 으로 보내요", async () => {
    const result = { ...makeBook(), check: CHECK_WARNINGS_ONLY };
    restoreMock.mockResolvedValue(result);
    const props = await renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Load into draft" }));
    expect(screen.getByText(/with the v2 definition/)).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByTestId("confirm-modal-confirm-btn"));
    });

    expect(restoreMock).toHaveBeenCalledWith(BOOK_ID, 2, { expectedRevision: 7 });
    expect(toastSuccess).toHaveBeenCalledWith("Loaded the v2 definition into the draft");
    expect(props.onRestored).toHaveBeenCalledWith(result);
  });

  it("불러오기에서 revision 이 어긋나면 다시 불러오기를 제안해요", async () => {
    restoreMock.mockRejectedValue(
      apiError(409, { error: { code: "PROCEDURE_BOOK_REVISION_CONFLICT" } }),
    );
    await renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: "Load into draft" }));
    await act(async () => {
      fireEvent.click(screen.getByTestId("confirm-modal-confirm-btn"));
    });

    expect(toastError).toHaveBeenCalledWith(
      expect.stringContaining("changed"),
      expect.objectContaining({ action: expect.objectContaining({ label: "Reload" }) }),
    );
  });

  it("뷰어에게는 불러오기를 숨기고 내보내기는 열어 둬요", async () => {
    setRole("viewer");
    exportMock.mockResolvedValue(new Blob(["x"]));
    await renderPanel();

    await screen.findByTestId("version-row-2");
    expect(screen.queryByRole("button", { name: "Load into draft" })).not.toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Export" }));
    });

    expect(exportMock).toHaveBeenCalledWith(BOOK_ID, 2);
    expect(downloadMock).toHaveBeenCalledWith(expect.any(Blob), "CS 표준-v2.yaml");
  });

  it("승인한 버전이 없으면 비어 있다고 알려요", async () => {
    listVersionsMock.mockResolvedValue({ items: [], page: 1, totalItems: 0, totalPages: 0 });
    await renderPanel();

    expect(await screen.findByText("No approved versions yet")).toBeInTheDocument();
  });
});
