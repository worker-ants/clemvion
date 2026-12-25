import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Suspense } from "react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  apiError,
  BOOK_ID,
  CHECK_WARNINGS_ONLY,
  CHECK_WITH_ISSUES,
  createWrapper,
  makeBook,
  setRole,
} from "@/components/procedure-book/__tests__/procedure-book-fixtures";
import { makeListItem, makeScenario } from "@/components/procedure-book/__tests__/scenario-fixtures";

vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "team-1", id: BOOK_ID }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => `/w/team-1/procedure-books/${BOOK_ID}`,
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("sonner", async () =>
  (await import("@/components/procedure-book/__tests__/procedure-book-fixtures")).mockSonnerModule(),
);

const getMock = vi.fn();
const checkMock = vi.fn();
const usagesMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("@/components/procedure-book/__tests__/procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(await importActual<typeof import("@/lib/api/procedure-books")>(), {
    get: () => getMock,
    check: () => checkMock,
    usages: () => usagesMock,
    listVersions: () => async () => ({ items: [], page: 1, totalItems: 0, totalPages: 0 }),
  });
});

vi.mock("@/lib/api/model-configs", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/model-configs")>()),
  modelConfigsApi: { list: async () => [] },
}));

const api = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn(), startRun: vi.fn() }));
vi.mock("@/lib/api/sop-scenarios", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/sop-scenarios")>()),
  sopScenariosApi: api,
}));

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
  await screen.findByRole("tab", { name: "Scenarios" });
}

const openTab = (name: string | RegExp) => fireEvent.mouseDown(screen.getByRole("tab", { name }));

describe("절차집 상세 「시나리오」 탭", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    getMock.mockResolvedValue(makeBook());
    checkMock.mockResolvedValue(CHECK_WARNINGS_ONLY);
    usagesMock.mockResolvedValue([]);
    api.list.mockResolvedValue({ items: [makeListItem({ name: "Cancel order" })] });
    api.get.mockResolvedValue(makeScenario({ name: "Cancel order" }));
  });
  afterEach(cleanup);

  it("탭을 열 때 비로소 목록을 불러와요", async () => {
    await renderPage();
    expect(api.list).not.toHaveBeenCalled();
    openTab("Scenarios");
    expect(await screen.findByRole("button", { name: "Cancel order" })).toBeInTheDocument();
    expect(api.list).toHaveBeenCalledWith(BOOK_ID);
  });

  it("다른 탭을 다녀와도 적던 시나리오가 남아요", async () => {
    await renderPage();
    openTab("Scenarios");
    fireEvent.click(await screen.findByRole("button", { name: "Cancel order" }));
    fireEvent.change(await screen.findByLabelText("Message"), { target: { value: "half written" } });
    openTab("Tools");
    openTab("Scenarios");
    expect(screen.getByLabelText("Message")).toHaveValue("half written");
  });

  it("승인 검증 오류로 돌리지 못하면 승인 검증 탭으로 옮겨 오류를 보여 줘요", async () => {
    api.startRun.mockRejectedValue(
      apiError(422, {
        error: { code: "PROCEDURE_BOOK_CHECK_FAILED", message: "x", details: { check: CHECK_WITH_ISSUES } },
      }),
    );
    await renderPage();
    openTab("Scenarios");
    fireEvent.click(await screen.findByLabelText("Select Cancel order"));
    fireEvent.click(screen.getByRole("button", { name: "Run 1" }));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Run" })));

    expect(screen.getByRole("tab", { name: /Approval check/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("없는 도구를 가리켜요")).toBeInTheDocument();
  });
});
