import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  apiError,
  BOOK_ID,
  CHECK_WARNINGS_ONLY,
  CHECK_WARNINGS_TRUNCATED,
  CHECK_WITH_ISSUES,
  createWrapper,
  DANGLING_NEXT,
  DANGLING_NEXT_KO,
  makeBook,
  STORED_WARNING,
} from "./procedure-book-fixtures";
import { makeListItem, makeSummary } from "./scenario-fixtures";

vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "team-1" }),
  useRouter: () => ({ push: vi.fn() }),
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", async () =>
  (await import("./procedure-book-fixtures")).mockSonnerModule({ success: () => toastSuccess, error: () => toastError }),
);

const checkMock = vi.fn();
const usagesMock = vi.fn();
const approveMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("./procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(
    await importActual<typeof import("@/lib/api/procedure-books")>(),
    { check: () => checkMock, usages: () => usagesMock, approve: () => approveMock },
  );
});

const scenariosMock = vi.fn();
vi.mock("@/lib/api/sop-scenarios", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/sop-scenarios")>()),
  sopScenariosApi: { list: (...args: unknown[]) => scenariosMock(...args) },
}));

import { ApproveDialog } from "../approve-dialog";

type Props = Parameters<typeof ApproveDialog>[0];

async function renderDialog(overrides: Partial<Props> = {}) {
  const props: Props = {
    open: true,
    onOpenChange: vi.fn(),
    book: makeBook(),
    onApproved: vi.fn(),
    onCheckFailed: vi.fn(),
    onReload: vi.fn(),
    ...overrides,
  };
  await act(async () => {
    render(<ApproveDialog {...props} />, { wrapper: createWrapper() });
  });
  return props;
}

describe("ApproveDialog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLocaleStore.setState({ locale: "en" });
    checkMock.mockResolvedValue(CHECK_WARNINGS_ONLY);
    scenariosMock.mockResolvedValue({ items: [] });
    usagesMock.mockResolvedValue([
      { workflowId: "wf-1", workflowName: "주문 응대", nodes: [] },
      { workflowId: "wf-2", workflowName: "반품", nodes: [] },
    ]);
  });
  afterEach(cleanup);

  it("열면 저장된 초안을 검증해 남은 경고와 사용처 수를 보여 줘요", async () => {
    await renderDialog();

    expect(await screen.findByText("1 warnings remain")).toBeInTheDocument();
    expect(screen.getByText("어디에서도 쓰지 않는 안내 문서예요")).toBeInTheDocument();
    expect(screen.getByText("2 workflows use this procedure book")).toBeInTheDocument();
    expect(checkMock).toHaveBeenCalledWith(BOOK_ID);
    expect(screen.getByText(/Ongoing conversations use the new version/)).toBeInTheDocument();
  });

  it("경고가 일부만 실렸으면 전체 수를 세고 몇 건만 보이는지 화면 언어로 알려요", async () => {
    checkMock.mockResolvedValue(CHECK_WARNINGS_TRUNCATED);
    await renderDialog();

    expect(await screen.findByText("205 warnings remain")).toBeInTheDocument();
    expect(screen.getByTestId("truncated-issues")).toHaveTextContent("Showing only 1 of 205 warnings");
    act(() => useLocaleStore.setState({ locale: "ko" }));
    expect(screen.getByTestId("truncated-issues")).toHaveTextContent("경고 205건 가운데 1건만 보여요");
    expect(screen.getByRole("button", { name: "승인" })).toBeEnabled();
  });

  it("경고가 모두 실렸으면 일부만 보인다는 안내가 없어요", async () => {
    await renderDialog();
    await screen.findByText("1 warnings remain");
    expect(screen.queryByTestId("truncated-issues")).not.toBeInTheDocument();
  });

  it("경고가 하나도 실리지 않았어도 남은 경고가 없다고 하지 않아요", async () => {
    checkMock.mockResolvedValue({ ok: true, errorCount: 0, warningCount: 3, issues: [] });
    await renderDialog();

    expect(await screen.findByText("3 warnings remain")).toBeInTheDocument();
    expect(screen.queryByText("No warnings remain")).not.toBeInTheDocument();
  });

  // REQ-SOPSCENARIO-014: 결과는 참고로만 보이고 승인을 막지 않는다.
  describe("시나리오 결과", () => {
    const draftResult = (status: "passed" | "failed", draftRevision = 7) =>
      makeSummary({ status, target: { kind: "draft", draftRevision } });

    it("지금 초안으로 돌린 결과만 세고 실패가 있어도 승인할 수 있어요", async () => {
      scenariosMock.mockResolvedValue({
        items: [
          makeListItem({ id: "s-1", lastDraftResult: draftResult("passed") }),
          makeListItem({ id: "s-2", lastDraftResult: draftResult("failed") }),
          makeListItem({ id: "s-3", lastDraftResult: draftResult("passed", 6) }),
          makeListItem({ id: "s-4" }),
        ],
      });
      await renderDialog();

      const text = await screen.findByTestId("approve-scenarios");
      expect(text.textContent).toMatch(/2.*4|4.*2/);
      expect(text).toHaveTextContent("1 passed");
      expect(text).toHaveTextContent("1 failed");
      expect(scenariosMock).toHaveBeenCalledWith(BOOK_ID);
      expect(await screen.findByRole("button", { name: "Approve" })).toBeEnabled();
    });

    it("시나리오가 없으면 보이지 않아요", async () => {
      await renderDialog();
      await screen.findByText("1 warnings remain");
      expect(screen.queryByTestId("approve-scenarios")).not.toBeInTheDocument();
    });

    it("결과를 불러오지 못해도 승인할 수 있어요", async () => {
      scenariosMock.mockRejectedValue(apiError(500, {}));
      await renderDialog();
      await screen.findByText("1 warnings remain");
      expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
    });
  });

  it("남은 경고를 화면 언어에 맞는 문장으로 보여 줘요", async () => {
    const warning = { ...DANGLING_NEXT, severity: "warning" as const };
    checkMock.mockResolvedValue({ ok: true, errorCount: 0, warningCount: 2, issues: [warning, STORED_WARNING] });

    await renderDialog();
    expect(await screen.findByText(DANGLING_NEXT.message)).toBeInTheDocument();
    expect(screen.getByText(STORED_WARNING.message)).toBeInTheDocument();

    act(() => useLocaleStore.setState({ locale: "ko" }));
    expect(screen.getByText(DANGLING_NEXT_KO)).toBeInTheDocument();
    expect(screen.queryByText(DANGLING_NEXT.message)).not.toBeInTheDocument();
    expect(screen.getByText(STORED_WARNING.message)).toBeInTheDocument();
  });

  it("메모와 화면이 읽은 revision 을 보내고 새 버전이면 알린 뒤 닫아요", async () => {
    approveMock.mockResolvedValue({ version: { version: 3 }, created: true });
    const props = await renderDialog();
    await screen.findByText("1 warnings remain");

    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "반품 기한 변경" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });

    expect(approveMock).toHaveBeenCalledWith(BOOK_ID, {
      expectedRevision: 7,
      note: "반품 기한 변경",
    });
    expect(toastSuccess).toHaveBeenCalledWith("Approved (v3)");
    expect(props.onApproved).toHaveBeenCalled();
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("기본 임베딩 설정이 없으면 승인 버튼을 막고 모델 설정 링크를 보여요", async () => {
    await renderDialog({ book: makeBook({ embeddingConfigured: false }) });
    await screen.findByText("1 warnings remain");

    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Open model settings" })).toHaveAttribute(
      "href",
      "/w/team-1/models",
    );
  });

  it("검증에 오류가 있으면 승인을 막고 승인 검증 탭으로 보낼 수 있어요", async () => {
    checkMock.mockResolvedValue(CHECK_WITH_ISSUES);
    const props = await renderDialog();

    expect(await screen.findByText("1 errors block approval")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Open the approval check tab" }));
    expect(props.onCheckFailed).toHaveBeenCalledWith(CHECK_WITH_ISSUES);
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("다시 승인 필요 상태면 지금 설정으로 새 버전이 생긴다고 알려요", async () => {
    const book = makeBook({ hasUnapprovedChanges: false });
    book.latestVersion = { ...book.latestVersion!, needsReapproval: true };
    await renderDialog({ book });

    expect(
      await screen.findByText(/you can approve even without changes/),
    ).toBeInTheDocument();
  });

  it("422 면 검증 결과를 넘기고 대화상자를 닫아요", async () => {
    approveMock.mockRejectedValue(
      apiError(422, {
        error: { code: "PROCEDURE_BOOK_CHECK_FAILED", details: { check: CHECK_WITH_ISSUES } },
      }),
    );
    const props = await renderDialog();
    await screen.findByText("1 warnings remain");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });

    expect(props.onCheckFailed).toHaveBeenCalledWith(CHECK_WITH_ISSUES);
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
  });

  it("502 면 닫지 않고 메모를 그대로 둔 채 다시 시도하라고 알려요", async () => {
    approveMock.mockRejectedValue(
      apiError(502, { error: { code: "PROCEDURE_BOOK_EMBEDDING_FAILED" } }),
    );
    const props = await renderDialog();
    await screen.findByText("1 warnings remain");
    fireEvent.change(screen.getByLabelText("Note"), { target: { value: "메모" } });

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });

    expect(await screen.findByText(/Failed to compute embeddings/)).toBeInTheDocument();
    expect(screen.getByLabelText("Note")).toHaveValue("메모");
    expect(props.onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Approve" })).toBeEnabled();
  });

  it("404 MODEL_CONFIG_NOT_FOUND 면 기본 임베딩 설정 안내를 보이고 승인을 막아요", async () => {
    approveMock.mockRejectedValue(apiError(404, { error: { code: "MODEL_CONFIG_NOT_FOUND" } }));
    await renderDialog();
    await screen.findByText("1 warnings remain");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });

    expect(await screen.findByText(/no default embedding config/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
  });

  it("승인 요청 중에는 버튼을 막고 닫기 요청을 무시해요", async () => {
    let resolve: (value: unknown) => void = () => undefined;
    approveMock.mockReturnValue(new Promise((r) => (resolve = r)));
    const props = await renderDialog();
    await screen.findByText("1 warnings remain");

    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    });

    expect(screen.getByRole("button", { name: "Computing embeddings" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(props.onOpenChange).not.toHaveBeenCalled();

    await act(async () => resolve({ version: { version: 3 }, created: false }));
    await waitFor(() => expect(props.onOpenChange).toHaveBeenCalledWith(false));
    expect(toastSuccess).toHaveBeenCalledWith(
      "Nothing changed, so the existing approved version is kept (v3)",
    );
  });
});
