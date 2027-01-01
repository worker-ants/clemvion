import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  createWrapper,
  makeBook,
  setRole,
} from "@/components/procedure-book/__tests__/procedure-book-fixtures";

let currentSearchParams = new URLSearchParams();
const replaceMock = vi.fn();
vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "team-1" }),
  useRouter: () => ({ push: vi.fn(), replace: replaceMock }),
  usePathname: () => "/w/team-1/procedure-books",
  useSearchParams: () => currentSearchParams,
}));

const listMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/api/procedure-books")>();
  return {
    ...actual,
    procedureBooksApi: { ...actual.procedureBooksApi, list: (...args: unknown[]) => listMock(...args) },
  };
});

const sharedListMock = vi.fn();
vi.mock("@/lib/api/shared-procedure-book-templates", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/shared-procedure-book-templates")>()),
  sharedProcedureBookTemplatesApi: { list: () => sharedListMock() },
}));

import ProcedureBooksPage from "../page";

async function renderPage() {
  await act(async () => {
    render(<ProcedureBooksPage />, { wrapper: createWrapper() });
  });
}

describe("ProcedureBooksPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    currentSearchParams = new URLSearchParams();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    listMock.mockResolvedValue({ items: [makeBook()], page: 1, totalItems: 1, totalPages: 1 });
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("수정 시각 내림차순으로 첫 페이지를 불러와 이름 · 최신 버전 · 상태 · 수정 정보를 보여 줘요", async () => {
    await renderPage();

    expect(listMock).toHaveBeenCalledWith({ page: 1, limit: 20, sort: "updated_at", order: "desc" });
    const link = await screen.findByRole("link", { name: "CS 표준" });
    expect(link).toHaveAttribute("href", "/w/team-1/procedure-books/11111111-1111-4111-8111-111111111111");
    const row = link.closest("tr")!;
    expect(within(row).getByText("v2")).toBeInTheDocument();
    expect(within(row).getByText("Unapproved changes")).toBeInTheDocument();
    expect(within(row).getByText(/Kim/)).toBeInTheDocument();
  });

  it("승인한 적 없는 절차집은 버전 대신 승인 전이라고 보이고 다시 승인 필요 표시를 따로 보여요", async () => {
    const draftOnly = makeBook({ id: "b-2", name: "초안만", latestVersion: null });
    const stale = makeBook({ id: "b-3", name: "다시 승인", hasUnapprovedChanges: false });
    stale.latestVersion = { ...stale.latestVersion!, needsReapproval: true };
    listMock.mockResolvedValue({ items: [draftOnly, stale], page: 1, totalItems: 2, totalPages: 1 });
    await renderPage();

    const draftRow = (await screen.findByRole("link", { name: "초안만" })).closest("tr")!;
    expect(within(draftRow).getByText("Not approved")).toBeInTheDocument();
    const staleRow = screen.getByRole("link", { name: "다시 승인" }).closest("tr")!;
    expect(within(staleRow).getByText("Needs re-approval")).toBeInTheDocument();
    expect(within(staleRow).queryByText("Unapproved changes")).not.toBeInTheDocument();
  });

  it("이름 검색은 입력을 멈춘 뒤 보내요", async () => {
    vi.useFakeTimers();
    await renderPage();

    fireEvent.change(screen.getByLabelText("Search procedure books by name"), { target: { value: "CS" } });
    expect(listMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      vi.advanceTimersByTime(300);
    });

    expect(listMock).toHaveBeenLastCalledWith({
      page: 1,
      limit: 20,
      sort: "updated_at",
      order: "desc",
      search: "CS",
    });
  });

  it("공백만 입력하면 주소를 바꾸지 않고, 검색어를 입력하면 첫 페이지로 한 번 돌려요", async () => {
    vi.useFakeTimers();
    currentSearchParams = new URLSearchParams("page=2");
    listMock.mockResolvedValue({ items: [makeBook()], page: 2, totalItems: 21, totalPages: 2 });
    await renderPage();
    const search = screen.getByLabelText("Search procedure books by name");
    const advance = () =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(1000);
      });

    await advance();
    fireEvent.change(search, { target: { value: "  " } });
    await advance();
    expect(replaceMock).not.toHaveBeenCalled();

    fireEvent.change(search, { target: { value: " CS " } });
    await advance();
    expect(replaceMock).toHaveBeenCalledTimes(1);
    expect(listMock).toHaveBeenLastCalledWith(expect.objectContaining({ search: "CS" }));
  });

  it("정렬을 바꾸면 그 기준으로 다시 불러와요", async () => {
    await renderPage();

    await act(async () => {
      fireEvent.change(screen.getByLabelText("Sort"), { target: { value: "nameAsc" } });
    });

    expect(listMock).toHaveBeenLastCalledWith({ page: 1, limit: 20, sort: "name", order: "asc" });
  });

  it("공유 템플릿으로 만든 절차집에 템플릿 이름과 게시 버전을 붙이고 더 큰 게시 버전이 있을 때만 알려요", async () => {
    const origin = { name: "본사 CS 표준", publishVersion: 2 };
    listMock.mockResolvedValue({
      items: [
        makeBook({ id: "b-1", name: "뒤처짐", sharedTemplate: { ...origin, currentPublishVersion: 3 } }),
        makeBook({ id: "b-2", name: "최신", sharedTemplate: { ...origin, currentPublishVersion: 2 } }),
        makeBook({ id: "b-3", name: "끊김", sharedTemplate: { ...origin, currentPublishVersion: null } }),
        makeBook({ id: "b-4", name: "직접 만듦" }),
      ],
      page: 1,
      totalItems: 4,
      totalPages: 1,
    });
    await renderPage();

    const rowOf = async (name: string) => (await screen.findByRole("link", { name })).closest("tr")!;
    const label = "Template: 본사 CS 표준 (published version 2)";
    expect(within(await rowOf("뒤처짐")).getByText(label)).toBeInTheDocument();
    expect(within(await rowOf("뒤처짐")).getByText("New version available")).toBeInTheDocument();
    for (const name of ["최신", "끊김"]) {
      expect(within(await rowOf(name)).getByText(label)).toBeInTheDocument();
      expect(within(await rowOf(name)).queryByText("New version available")).not.toBeInTheDocument();
    }
    expect(within(await rowOf("직접 만듦")).queryByText(/^Template:/)).not.toBeInTheDocument();
  });

  it("게시한 템플릿은 관리자 이상만 열 수 있어요", async () => {
    await renderPage();
    await screen.findByRole("link", { name: "CS 표준" });
    expect(screen.queryByRole("button", { name: "Published templates" })).not.toBeInTheDocument();

    cleanup();
    setRole("admin");
    sharedListMock.mockResolvedValue([]);
    await renderPage();
    expect(sharedListMock).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Published templates" }));
    expect(await screen.findByRole("dialog", { name: "Published templates" })).toBeInTheDocument();
    expect(await screen.findByText("No published templates")).toBeInTheDocument();
  });

  it("뷰어에게는 새 절차집 버튼을 숨겨요", async () => {
    setRole("viewer");
    await renderPage();
    await screen.findByRole("link", { name: "CS 표준" });

    expect(screen.queryByRole("button", { name: /New procedure book/ })).not.toBeInTheDocument();
  });

  it("절차집이 없으면 만들기를 안내해요", async () => {
    listMock.mockResolvedValue({ items: [], page: 1, totalItems: 0, totalPages: 0 });
    await renderPage();

    expect(await screen.findByText("No procedure books yet")).toBeInTheDocument();
  });
});

// 범위를 벗어난 `?page=` 는 마지막 페이지로 옮기고 0건이면 그대로 둔다(CLE-T-4D54B5).
describe("ProcedureBooksPage — 범위를 벗어난 ?page=", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    currentSearchParams = new URLSearchParams("page=99&keep=1");
    cleanup();
  });

  it.each([
    ["3페이지까지 있으면 3페이지로 옮긴다", 45, 3, [["/w/team-1/procedure-books?page=3&keep=1"]]],
    ["0건이면 주소를 그대로 둔다", 0, 0, []],
  ])("%s", async (_label, totalItems, totalPages, calls) => {
    listMock.mockResolvedValue({ items: [], page: 99, totalItems, totalPages });
    await renderPage();
    await screen.findByText("No procedure books yet");
    expect(replaceMock.mock.calls).toEqual(calls);
  });
});
