import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Suspense, type ReactNode } from "react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import {
  apiError,
  BOOK_ID,
  CHECK_TRUNCATED,
  CHECK_WARNINGS_TRUNCATED,
  CHECK_WITH_ISSUES,
  createWrapper,
  makeBook,
  setDetailUrl,
  setRole,
} from "@/components/procedure-book/__tests__/procedure-book-fixtures";
import {
  makeApprovalPage,
  makeApprovalRequest,
} from "@/components/procedure-book/__tests__/approval-request-fixtures";
import { makeRun, makeSummary } from "@/components/procedure-book/__tests__/authoring-fixtures";
import {
  makeReceivedTemplate,
  makeReview,
  makeSharedTemplate,
} from "@/components/procedure-book/__tests__/shared-template-fixtures";

const pushMock = vi.fn();
vi.mock("next/navigation", async () =>
  (await import("@/components/procedure-book/__tests__/procedure-book-fixtures")).mockDetailNavigationModule({ push: () => pushMock }),
);

const toastError = vi.fn();
vi.mock("sonner", async () =>
  (await import("@/components/procedure-book/__tests__/procedure-book-fixtures")).mockSonnerModule({ error: () => toastError }),
);

const getMock = vi.fn();
const checkMock = vi.fn();
const usagesMock = vi.fn();
const removeMock = vi.fn();
const listVersionsMock = vi.fn();
const importMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("@/components/procedure-book/__tests__/procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(
    await importActual<typeof import("@/lib/api/procedure-books")>(),
    { get: () => getMock, check: () => checkMock, usages: () => usagesMock, remove: () => removeMock, listVersions: () => listVersionsMock, importYaml: () => importMock },
  );
});

// 그래프 탭의 캔버스는 jsdom 에서 그리지 못한다. 이 파일은 화면이 그래프 탭에 무엇을 넘기는지만 보므로
// 받은 검증 항목의 대상을 글자로 보이는 스텁으로 바꾼다. 그래프 탭 자체의 동작은 definition-graph-tab.test.tsx 에 있다.
vi.mock("@/components/procedure-book/definition-graph-tab", () => ({
  DefinitionGraphTab: ({ issues }: { issues: { target: string }[] }) => (
    <div data-testid="graph-tab-issues">{issues.map((issue) => issue.target).join(",")}</div>
  ),
}));

const approvalsMock = vi.fn();
vi.mock("@/lib/api/sop-approval-requests", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/sop-approval-requests")>()),
  sopApprovalRequestsApi: { list: (...args: unknown[]) => approvalsMock(...args) },
}));

const authoring = vi.hoisted(() => ({ list: vi.fn(), get: vi.fn() }));
vi.mock("@/lib/api/sop-authoring", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/sop-authoring")>()),
  sopAuthoringApi: authoring,
}));
vi.mock("@/lib/api/model-configs", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/model-configs")>()),
  modelConfigsApi: { list: async () => [] },
}));

const sharedTemplates = vi.hoisted(() => ({ list: vi.fn(), publishReview: vi.fn() }));
vi.mock("@/lib/api/shared-procedure-book-templates", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/shared-procedure-book-templates")>()),
  sharedProcedureBookTemplatesApi: sharedTemplates,
}));

import ProcedureBookDetailPage from "../[id]/page";

async function openGraphTab() {
  fireEvent.mouseDown(screen.getByRole("tab", { name: /Graph/ }));
  return screen.findByTestId("graph-tab-issues");
}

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
    setDetailUrl();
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
    sharedTemplates.list.mockResolvedValue([]);
    sharedTemplates.publishReview.mockResolvedValue(makeReview());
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

  describe("검증 결과가 일부만 실렸을 때", () => {
    const notice = () => screen.queryByTestId("truncated-issues");

    it("탭에는 전체 수를 붙이고 결과와 항목 옆 표시를 보이는 탭에서만 알려요", async () => {
      checkMock.mockResolvedValue(CHECK_TRUNCATED);
      await renderPage();

      expect(await screen.findByTestId("check-tab-counts")).toHaveTextContent("2 errors · 3 warnings");
      expect(notice()).toHaveTextContent("Showing only 2 of 5 problems");
      expect(notice()).toHaveTextContent("Items without a mark may also have problems");

      for (const name of [/Graph/, /Ontology/, /Tools/, /Guides/, /Approval check/]) {
        fireEvent.mouseDown(screen.getByRole("tab", { name }));
        await waitFor(() => expect(screen.getByRole("tab", { name })).toHaveAttribute("aria-selected", "true"));
        expect(notice()).toBeInTheDocument();
      }
      fireEvent.mouseDown(screen.getByRole("tab", { name: "Used by" }));
      await waitFor(() => expect(notice()).not.toBeInTheDocument());
    });

    it("한국어 화면에서는 한국어로 알려요", async () => {
      useLocaleStore.setState({ locale: "ko" });
      checkMock.mockResolvedValue(CHECK_TRUNCATED);
      await renderPage();
      await screen.findByTestId("check-tab-counts");

      expect(notice()).toHaveTextContent("문제 5건 가운데 2건만 보여요");
      expect(notice()).toHaveTextContent("표시가 없는 항목에도 문제가 있을 수 있어요");
    });

    it("모두 실렸으면 알리지 않아요", async () => {
      await renderPage();
      await screen.findByTestId("check-tab-counts");
      expect(notice()).not.toBeInTheDocument();
    });

    it("가져온 초안의 검증 결과가 일부만 실렸어도 알려요", async () => {
      importMock.mockResolvedValue({ ...makeBook(), check: CHECK_WARNINGS_TRUNCATED });
      await renderPage();
      await screen.findByTestId("check-tab-counts");
      expect(notice()).not.toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: "Import" }));
      const dialog = await screen.findByRole("dialog");
      fireEvent.change(within(dialog).getByTestId("yaml-file-input"), {
        target: { files: [new File(["procedures: []\n"], "book.yaml", { type: "application/yaml" })] },
      });
      await act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: "Import" }));
      });

      await waitFor(() => expect(notice()).toHaveTextContent("Showing only 1 of 205 problems"));
      expect(importMock).toHaveBeenCalledTimes(1);
    });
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

    // 편집자는 편집 폼을 보므로 경로 그대로의 칸(`action.toolId`)에 초점을 둔다.
    await waitFor(() => {
      expect(document.activeElement?.getAttribute("data-field-path")).toBe("action.toolId");
    });
    const refund = document.getElementById("procedure-book-procedure-refund")!;
    expect(refund.contains(document.activeElement)).toBe(true);
  });

  it("뷰어에게는 쓰기 버튼을 숨기고 검증을 돌리지 않아요", async () => {
    setRole("viewer");
    await renderPage();
    await screen.findByRole("heading", { name: "CS 표준" });

    for (const name of ["Check", "Approve", "Import", "Draft from a document", "Delete"]) {
      expect(screen.queryByRole("button", { name })).not.toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
    expect(checkMock).not.toHaveBeenCalled();
  });

  it("그래프 탭에 저장된 초안의 검증 항목을 넘겨요", async () => {
    await renderPage();
    await screen.findByTestId("check-tab-counts");

    expect(await openGraphTab()).toHaveTextContent("refund,policy");
  });

  it("저장하지 않은 변경을 검증했으면 그래프 탭에 그 결과를 넘겨요", async () => {
    // 인자가 둘이면 편집 중인 정의를 검증하는 요청이다.
    const localCheck = { ...CHECK_WITH_ISSUES, issues: [{ ...CHECK_WITH_ISSUES.issues[0], target: "base" }] };
    checkMock.mockImplementation(async (_id: string, definition?: unknown) =>
      definition === undefined ? CHECK_WITH_ISSUES : localCheck,
    );
    await renderPage();
    await screen.findByTestId("check-tab-counts");

    const refund = document.getElementById("procedure-book-procedure-refund")!;
    const label = refund.querySelector<HTMLElement>('[data-field-path="label"]')!;
    fireEvent.change(within(label).getByRole("textbox"), { target: { value: "환불 접수" } });
    fireEvent.click(screen.getByRole("button", { name: "Check" }));
    await waitFor(() => expect(checkMock).toHaveBeenCalledTimes(2));

    expect(await openGraphTab()).toHaveTextContent(/^base$/);
  });

  it("뷰어는 검증을 돌리지 않으므로 그래프 탭에 검증 항목을 넘기지 않아요", async () => {
    setRole("viewer");
    await renderPage();
    await screen.findByRole("heading", { name: "CS 표준" });

    expect(await openGraphTab()).toBeEmptyDOMElement();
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

  it("끝나지 않은 고객 요청이 있어 지우지 못하면 건수를 알리고 고객 요청 승인 탭으로 옮겨요", async () => {
    approvalsMock.mockResolvedValue(makeApprovalPage([makeApprovalRequest()]));
    removeMock.mockRejectedValue(
      apiError(409, {
        error: {
          code: "PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN",
          details: { openApprovalRequests: 3 },
        },
      }),
    );
    await renderPage();
    await screen.findByRole("heading", { name: "CS 표준" });

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    await act(async () => {
      fireEvent.click(screen.getByTestId("confirm-modal-confirm-btn"));
    });

    expect(toastError).toHaveBeenCalledWith(expect.stringMatching(/^3 customer requests are waiting/));
    expect(screen.getByRole("tab", { name: "Customer request approvals" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await screen.findByText("Request a return")).toBeInTheDocument();
    expect(pushMock).not.toHaveBeenCalled();
  });

  // 규칙을 직접 지우는 권한은 관리자에게만 있지만 절차집은 편집자도 지운다(CLE-SOP-BOOK 「삭제」).
  it("삭제 확인 창에서 알림 규칙과 시나리오도 지워진다고 알려요", async () => {
    await renderPage();
    await screen.findByRole("heading", { name: "CS 표준" });
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(
      screen.getByText(
        /Its scenarios and their results, suggestions made from documents, customer request approval records, and alert rules that watch only this procedure book are deleted too/,
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/A template published from this procedure book isn't deleted/)).toBeInTheDocument();
    expect(removeMock).not.toHaveBeenCalled();
  });

  it("머리 버튼을 저장 · 검증 · 승인 · 문서에서 초안 만들기 · 가져오기 · 내보내기 · 게시 · 삭제 순서로 놓아요", async () => {
    setRole("admin");
    await renderPage();
    const publish = await screen.findByRole("button", { name: "Publish as template" });

    const names = within(publish.closest("header")!)
      .getAllByRole("button")
      .map((button) => button.textContent);
    expect(names).toEqual([
      "Save",
      "Check",
      "Approve",
      "Draft from a document",
      "Import",
      "Export",
      "Publish as template",
      "Delete",
    ]);
  });

  it("편집자에게는 게시 버튼을 숨기고 공유 템플릿 목록도 부르지 않아요", async () => {
    await renderPage();
    await screen.findByRole("heading", { name: "CS 표준" });

    expect(screen.queryByRole("button", { name: /Publish/ })).not.toBeInTheDocument();
    expect(sharedTemplates.list).not.toHaveBeenCalled();
  });

  it("승인 버전이 없으면 게시 버튼을 막고 이유를 보여요", async () => {
    setRole("admin");
    getMock.mockResolvedValue(makeBook({ latestVersion: null }));
    await renderPage();

    const button = await screen.findByRole("button", { name: "Publish as template" });
    expect(button).toBeDisabled();
    expect(button).toHaveAccessibleDescription("You need an approved version to publish as a template");
    expect(screen.getByText("You need an approved version to publish as a template")).toBeVisible();
  });

  it("이 워크스페이스가 이 절차집을 게시했을 때만 새 버전 게시로 보이고 누르면 게시 창을 열어요", async () => {
    setRole("admin");
    // 공유받은 템플릿과 다른 절차집으로 게시한 템플릿은 세지 않는다.
    sharedTemplates.list.mockResolvedValue([
      makeReceivedTemplate({ id: "t-a", procedureBookId: BOOK_ID }),
      makeSharedTemplate({ id: "t-b", procedureBookId: "other-book" }),
    ]);
    await renderPage();
    const first = await screen.findByRole("button", { name: "Publish as template" });
    expect(first).not.toHaveAccessibleDescription();
    fireEvent.click(first);
    expect(await screen.findByRole("dialog", { name: "Publish as template" })).toBeInTheDocument();
    expect(await screen.findByLabelText("Template name")).toHaveValue("CS 표준");

    cleanup();
    sharedTemplates.list.mockResolvedValue([makeSharedTemplate()]);
    await renderPage();
    expect(await screen.findByRole("button", { name: "Publish new version" })).toBeEnabled();
  });

  it("공유 템플릿으로 만든 절차집이면 머리에 템플릿과 새 버전을 알려요", async () => {
    getMock.mockResolvedValue(
      makeBook({ sharedTemplate: { name: "본사 CS 표준", publishVersion: 1, currentPublishVersion: 4 } }),
    );
    await renderPage();

    expect(await screen.findByText("Template: 본사 CS 표준 (published version 1)")).toBeInTheDocument();
    expect(screen.getByText("New version available")).toHaveAttribute(
      "title",
      expect.stringContaining("Published version 4"),
    );
  });

  it("문서에서 만든 제안을 편집 중인 초안에 더하고 저장하지 않은 편집을 남겨요", async () => {
    authoring.list.mockResolvedValue({ items: [makeSummary()] });
    authoring.get.mockResolvedValue(makeRun());
    checkMock.mockResolvedValue({ ok: true, errorCount: 0, warningCount: 0, issues: [] });
    await renderPage();
    await screen.findByRole("heading", { name: "CS 표준" });
    const labelOf = (id: string) =>
      within(
        document
          .getElementById(`procedure-book-procedure-${id}`)!
          .querySelector<HTMLElement>('[data-field-path="label"]')!,
      ).getByRole("textbox");
    fireEvent.change(labelOf("base"), { target: { value: "편집한 이름" } });

    fireEvent.click(screen.getByRole("button", { name: "Draft from a document" }));
    expect(await screen.findByText(/Unsaved changes aren't read/)).toBeInTheDocument();
    fireEvent.click(await screen.findByRole("button", { name: /^Open refund-policy/ }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select 환불 접수" }));
    fireEvent.click(screen.getByRole("button", { name: "Check 3 before adding" }));
    fireEvent.click(await screen.findByRole("button", { name: "Add 3 to the draft" }));

    // 절차집에 `refund` 가 있어 새 ID 로 들어간다.
    await waitFor(() => expect(labelOf("refund-2")).toHaveValue("환불 접수"));
    expect(labelOf("refund")).toHaveValue("환불");
    expect(labelOf("base")).toHaveValue("편집한 이름");
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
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
