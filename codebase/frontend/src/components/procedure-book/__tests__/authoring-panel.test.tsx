import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ProcedureBookDefinition } from "@/lib/api/procedure-books";
import { SOP_AUTHORING_FILE_MAX_BYTES, type SopAuthoringRun } from "@/lib/api/sop-authoring";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { makeConcept, makeGuide, makeProcedure, makeRun, makeSummary } from "./authoring-fixtures";
import { apiError, BOOK_ID, CHECK_WITH_ISSUES, createWrapper, DANGLING_NEXT, makeBook } from "./procedure-book-fixtures";

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", async () =>
  (await import("./procedure-book-fixtures")).mockSonnerModule({ success: () => toastSuccess, error: () => toastError }),
);

const checkMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("./procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(await importActual<typeof import("@/lib/api/procedure-books")>(), {
    check: () => checkMock,
  });
});

const modelsMock = vi.fn();
vi.mock("@/lib/api/model-configs", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/model-configs")>()),
  modelConfigsApi: { list: (kind: string) => modelsMock(kind) },
}));

const api = vi.hoisted(() => ({ start: vi.fn(), list: vi.fn(), get: vi.fn(), cancel: vi.fn() }));
vi.mock("@/lib/api/sop-authoring", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/sop-authoring")>()),
  sopAuthoringApi: api,
}));

import { AuthoringPanel } from "../authoring-panel";
import { AUTHORING_POLL_MS } from "../use-sop-authoring";

type Props = Parameters<typeof AuthoringPanel>[0];

const definition = makeBook().draft.definition;
const RUNNING: Partial<SopAuthoringRun> = {
  status: "running",
  phase: "filling",
  phaseDone: 2,
  phaseTotal: 7,
  itemCount: null,
  finishedAt: null,
  proposal: null,
};
const NO_ISSUES = { ok: true, errorCount: 0, warningCount: 0, issues: [] };

/** 하고 나서 응답과 화면 갱신까지 기다린다. react-query 는 갱신을 다음 매크로태스크로 미룬다. */
async function settle(run: () => void) {
  await act(async () => run());
  for (let n = 0; n < 3; n += 1) await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

async function renderPanel(over: Partial<Props> = {}) {
  const props: Props = {
    open: true,
    onClose: vi.fn(),
    bookId: BOOK_ID,
    definition,
    draftUnsaved: false,
    onUpdate: vi.fn(),
    ...over,
  };
  let view!: ReturnType<typeof render>;
  await settle(() => {
    view = render(<AuthoringPanel {...props} />, { wrapper: createWrapper() });
  });
  const rerender = (next: Partial<Props>) => settle(() => view.rerender(<AuthoringPanel {...props} {...next} />));
  return { ...props, rerender };
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = (name: string | RegExp) => settle(() => fireEvent.click(button(name)));
const checkbox = (name: string) => screen.getByRole("checkbox", { name: `Select ${name}` });
const toggle = (name: string) => settle(() => fireEvent.click(checkbox(name)));
const card = (name: string) => checkbox(name).closest("li") as HTMLElement;
const typeText = (value: string) =>
  fireEvent.change(screen.getByLabelText("Policy text"), { target: { value } });
const pickFile = (file: File) =>
  settle(() => fireEvent.change(screen.getByTestId("authoring-file-input"), { target: { files: [file] } }));

/** 끝난 작성 실행을 목록에서 연다. */
async function openProposal(proposal: Partial<SopAuthoringRun["proposal"]> = {}, over: Partial<Props> = {}) {
  const base = makeRun();
  api.list.mockResolvedValue({ items: [makeSummary()] });
  api.get.mockResolvedValue({ ...base, proposal: { ...base.proposal, ...proposal } });
  const panel = await renderPanel(over);
  await click(/^Open refund-policy\.pdf/);
  await screen.findByText(/Input tokens/);
  return panel;
}

describe("AuthoringPanel", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useLocaleStore.setState({ locale: "en" });
    api.list.mockResolvedValue({ items: [] });
    modelsMock.mockResolvedValue([{ id: "model-2", name: "Large", isDefault: false }]);
    checkMock.mockResolvedValue(NO_ISSUES);
  });
  afterEach(() => {
    vi.useRealTimers();
    cleanup();
  });

  describe("열고 닫기", () => {
    it("열기 전에는 그리지 않고 서버도 읽지 않는다", async () => {
      await renderPanel({ open: false });
      expect(screen.queryByRole("dialog", { hidden: true })).not.toBeInTheDocument();
      expect(api.list).not.toHaveBeenCalled();
    });

    it("닫았다 열어도 넣던 글이 남고 목록을 다시 읽는다", async () => {
      const { rerender } = await renderPanel();
      typeText("환불은 7일 안에 접수한다.");
      await rerender({ open: false });
      await rerender({ open: true });
      expect(screen.getByLabelText("Policy text")).toHaveValue("환불은 7일 안에 접수한다.");
      expect(api.list).toHaveBeenCalledTimes(2);
    });

    it("닫힌 동안에는 진행 상태를 읽지 않는다", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      api.list.mockResolvedValue({ items: [makeSummary(RUNNING)] });
      api.get.mockResolvedValue(makeRun(RUNNING));
      const { rerender } = await renderPanel();
      await rerender({ open: false });
      const calls = api.get.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(AUTHORING_POLL_MS * 3));
      expect(api.get).toHaveBeenCalledTimes(calls);
    });

    it("이미 만들고 있는 작성 실행이 있으면 그 진행 상태부터 보이고 끝나면 제안으로 바뀐다", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      api.list.mockResolvedValueOnce({ items: [makeSummary(RUNNING)] }).mockResolvedValue({ items: [makeSummary()] });
      api.get.mockResolvedValueOnce(makeRun(RUNNING)).mockResolvedValue(makeRun());
      await renderPanel();
      expect(screen.getByText("Filling in the items (2/7)")).toBeInTheDocument();

      await act(() => vi.advanceTimersByTimeAsync(AUTHORING_POLL_MS));
      expect(checkbox("환불 접수")).toBeInTheDocument();
      const calls = api.get.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(AUTHORING_POLL_MS * 3));
      expect(api.get).toHaveBeenCalledTimes(calls);
    });
  });

  describe("문서 넣기", () => {
    it("글과 고른 모델로 요청하고 진행 상태를 보인다", async () => {
      api.start.mockResolvedValue(makeRun({ ...RUNNING, status: "queued", phase: null }));
      api.get.mockResolvedValue(makeRun({ ...RUNNING, status: "queued", phase: null }));
      await renderPanel();
      expect(button("Create suggestions")).toBeDisabled();
      typeText("  \n ");
      expect(button("Create suggestions")).toBeDisabled();

      typeText("환불은 7일 안에 접수한다.");
      await waitFor(() => expect(screen.getByRole("option", { name: /Large/ })).toBeInTheDocument());
      fireEvent.change(screen.getByLabelText("Model"), { target: { value: "model-2" } });
      await click("Create suggestions");

      expect(api.start).toHaveBeenCalledWith(BOOK_ID, {
        source: { text: "환불은 7일 안에 접수한다." },
        modelConfigId: "model-2",
      });
      expect(screen.getByText("Waiting in the queue")).toBeInTheDocument();
    });

    it("비용 · 원문을 저장하지 않는다는 것 · 넣지 말아야 할 문서를 안내한다", async () => {
      await renderPanel();
      expect(screen.getByText(/Model usage costs apply/)).toBeInTheDocument();
      expect(screen.getByText(/original document isn't stored/)).toBeInTheDocument();
      expect(screen.getByText(/customer information or secrets/)).toBeInTheDocument();
    });

    it("저장하지 않은 편집이 있을 때만 저장된 초안을 본다고 안내한다", async () => {
      const { rerender } = await renderPanel();
      expect(screen.queryByText(/Unsaved changes aren't read/)).not.toBeInTheDocument();
      await rerender({ draftUnsaved: true });
      expect(screen.getByText(/Unsaved changes aren't read/)).toBeInTheDocument();
    });

    it("고른 파일을 보내고 붙여 넣은 글은 함께 보내지 않는다", async () => {
      api.start.mockResolvedValue(makeRun(RUNNING));
      api.get.mockResolvedValue(makeRun(RUNNING));
      await renderPanel();
      typeText("보내지 않을 글");
      fireEvent.click(screen.getByLabelText("Upload a file"));
      expect(button("Create suggestions")).toBeDisabled();
      const file = new File(["환불"], "POLICY.MD");
      await pickFile(file);
      await click("Create suggestions");
      expect(api.start).toHaveBeenCalledWith(BOOK_ID, { source: { file } });
    });

    it("받을 수 없는 확장자와 크기는 보내기 전에 막는다", async () => {
      await renderPanel();
      fireEvent.click(screen.getByLabelText("Upload a file"));
      await pickFile(new File(["ok"], "policy.txt"));
      expect(button("Create suggestions")).toBeEnabled();

      await pickFile(new File(["x"], "policy.docx"));
      expect(screen.getByRole("alert")).toHaveTextContent("Only md, txt and pdf files can be uploaded");
      expect(button("Create suggestions")).toBeDisabled();

      const large = new File(["x"], "policy.pdf");
      Object.defineProperty(large, "size", { value: SOP_AUTHORING_FILE_MAX_BYTES + 1, configurable: true });
      await pickFile(large);
      expect(screen.getByRole("alert")).toHaveTextContent("The file is larger than 5 MB");

      Object.defineProperty(large, "size", { value: SOP_AUTHORING_FILE_MAX_BYTES });
      await pickFile(large);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(button("Create suggestions")).toBeEnabled();
    });

    it.each([
      [422, "SOP_AUTHORING_SOURCE_EMPTY", {}, /no text to read/],
      [422, "SOP_AUTHORING_SOURCE_TOO_LONG", { unit: "chars", limit: 12000 }, /longer than 12,000 characters/],
      [422, "SOP_AUTHORING_SOURCE_TOO_LONG", { unit: "pages", limit: 40 }, /more than 40 pages/],
      [422, "SOP_AUTHORING_FILE_UNREADABLE", { reason: "corrupt" }, /is damaged/],
      [422, "SOP_AUTHORING_FILE_UNREADABLE", { reason: "password" }, /password-protected/],
      [422, "SOP_AUTHORING_FILE_UNREADABLE", { reason: "encoding" }, /Save it as UTF-8/],
      [422, "SOP_AUTHORING_FILE_UNREADABLE", { reason: "timeout" }, /took too long/],
      [422, "SOP_AUTHORING_FILE_UNREADABLE", { reason: "memory" }, /too much memory/],
      [400, "INVALID_FILE_TYPE", {}, /Only md, txt and pdf/],
      [413, "PAYLOAD_TOO_LARGE", {}, /larger than 5 MB/],
      [413, undefined, undefined, /larger than 5 MB/],
      [400, "MODEL_CONFIG_DEFAULT_MISSING", {}, /no default chat model/],
      [404, "MODEL_CONFIG_NOT_FOUND", {}, /selected model configuration doesn't exist/],
      [404, "RESOURCE_NOT_FOUND", {}, /doesn't exist or was deleted/],
      [503, "SERVICE_UNAVAILABLE", {}, "The service is temporarily unavailable. Try again in a moment."],
      [403, "EDITOR_REQUIRED", {}, "Editor role or higher is required."],
      [429, "RATE_LIMITED", {}, "Too many requests. Please try again in a moment."],
      [500, "INTERNAL_ERROR", {}, "A server error occurred. Try again in a moment."],
      [502, undefined, undefined, /Failed to request suggestions/],
    ])("요청이 %i %s 로 실패하면 이유를 보이고 글을 남긴다 (%o)", async (status, code, details, message) => {
      api.start.mockRejectedValue(apiError(status, code ? { error: { code, message: "raw", details } } : "<html>"));
      await renderPanel();
      typeText("환불 규정");
      await click("Create suggestions");
      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(screen.queryByText("raw")).not.toBeInTheDocument();
      expect(screen.getByLabelText("Policy text")).toHaveValue("환불 규정");
    });

    it("이미 만들고 있으면 알리고 그 작성 실행을 보인다", async () => {
      api.start.mockRejectedValue(
        apiError(409, { error: { code: "SOP_AUTHORING_RUN_IN_PROGRESS", details: { runId: "run-9" } } }),
      );
      api.get.mockResolvedValue(makeRun({ ...RUNNING, id: "run-9" }));
      await renderPanel();
      typeText("환불 규정");
      await click("Create suggestions");
      expect(await screen.findByText("Filling in the items (2/7)")).toBeInTheDocument();
      expect(api.get).toHaveBeenCalledWith(BOOK_ID, "run-9");
      expect(toastError).toHaveBeenCalledWith(expect.stringContaining("already being created"));
    });
  });

  describe("진행과 끝", () => {
    it("취소하면 취소된 것과 다시 넣는 방법을 보인다", async () => {
      api.list.mockResolvedValue({ items: [makeSummary(RUNNING)] });
      api.get.mockResolvedValue(makeRun(RUNNING));
      api.cancel.mockResolvedValue(makeRun({ ...RUNNING, status: "cancelled" }));
      await renderPanel();
      await click("Cancel");
      expect(api.cancel).toHaveBeenCalledWith(BOOK_ID, "run-1");
      expect(await screen.findByText("Creating suggestions was cancelled")).toBeInTheDocument();
      await click("Add the document again");
      expect(screen.getByLabelText("Policy text")).toBeVisible();
    });

    it("취소를 요청한 뒤에는 멈출 때까지 다시 누를 수 없다", async () => {
      api.list.mockResolvedValue({ items: [makeSummary(RUNNING)] });
      api.get.mockResolvedValue(makeRun({ ...RUNNING, cancelRequested: true }));
      await renderPanel();
      expect(button("Cancelling")).toBeDisabled();
    });

    it("취소하지 못하면 알리고 계속 진행 상태를 보인다", async () => {
      api.list.mockResolvedValue({ items: [makeSummary(RUNNING)] });
      api.get.mockResolvedValue(makeRun(RUNNING));
      api.cancel.mockRejectedValue(apiError(503, {}));
      await renderPanel();
      await click("Cancel");
      await waitFor(() => expect(toastError).toHaveBeenCalledWith("Failed to cancel"));
      expect(button("Cancel")).toBeEnabled();
    });

    it.each([
      ["source_expired", /expired before it could be read/],
      ["model_error", /didn't return a usable answer/],
      ["timeout", /Stopped at the time limit/],
      ["interrupted", /interrupted or couldn't start/],
      ["internal_error", /Stopped by a server error/],
    ] as const)("%s 로 실패하면 이유와 다시 넣으라는 안내를 보인다", async (failureReason, message) => {
      api.list.mockResolvedValue({ items: [makeSummary(RUNNING)] });
      api.get.mockResolvedValue(makeRun({ ...RUNNING, status: "failed", failureReason }));
      await renderPanel();
      expect(screen.getByText("Couldn't create suggestions")).toBeInTheDocument();
      expect(screen.getByText(message)).toBeInTheDocument();
      expect(screen.getByText(/Add the text or file again/)).toBeInTheDocument();
    });

    it("진행 상태를 읽지 못하면 알리고 계속 읽다가 답이 오면 이어서 보인다", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      api.list.mockResolvedValue({ items: [makeSummary(RUNNING)] });
      api.get.mockRejectedValue(apiError(500, {}));
      await renderPanel();
      // 세 번 더 해 본다(1초 · 2초 · 4초 뒤).
      await act(() => vi.advanceTimersByTimeAsync(7_000));
      expect(screen.getByText("Failed to load authoring runs")).toBeInTheDocument();

      api.get.mockResolvedValue(makeRun(RUNNING));
      await act(() => vi.advanceTimersByTimeAsync(AUTHORING_POLL_MS));
      expect(screen.getByText("Filling in the items (2/7)")).toBeInTheDocument();

      // 보던 것이 있으면 한 번 읽지 못해도 그대로 둔다.
      api.get.mockRejectedValue(apiError(500, {}));
      await act(() => vi.advanceTimersByTimeAsync(AUTHORING_POLL_MS + 7_000));
      expect(screen.getByText("Filling in the items (2/7)")).toBeInTheDocument();
    });

    it("보던 작성 실행이 지워졌으면 알리고 더 읽지 않는다", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      api.list.mockResolvedValue({ items: [makeSummary(RUNNING)] });
      api.get.mockRejectedValue(apiError(404, { error: { code: "RESOURCE_NOT_FOUND" } }));
      await renderPanel();
      expect(await screen.findByText(/authoring run was deleted/)).toBeInTheDocument();
      const calls = api.get.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(AUTHORING_POLL_MS * 3));
      expect(api.get).toHaveBeenCalledTimes(calls);
    });
  });

  describe("지난 작성 실행", () => {
    it("끝난 것과 만드는 중인 것만 다시 열 수 있고 마지막이 실패했으면 이유를 보인다", async () => {
      api.list.mockResolvedValue({
        items: [
          makeSummary({ id: "run-3", status: "failed", failureReason: "timeout", sourceName: "long.pdf" }),
          makeSummary({ id: "run-2", status: "cancelled", sourceName: "stopped.md" }),
          makeSummary({ id: "run-1", sourceName: null, sourceKind: "text", itemCount: 4 }),
        ],
      });
      await renderPanel();
      expect(screen.getByText("The last authoring run didn't finish")).toBeInTheDocument();
      expect(screen.getByText(/Stopped at the time limit/)).toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: /^Open / })).toHaveLength(1);
      expect(button(/^Open Pasted text/)).toHaveTextContent("4 items");
    });

    it("마지막이 끝났으면 그 전의 실패는 알리지 않는다", async () => {
      api.list.mockResolvedValue({
        items: [makeSummary(), makeSummary({ id: "run-0", status: "failed", failureReason: "timeout" })],
      });
      await renderPanel();
      expect(button(/^Open refund-policy/)).toBeInTheDocument();
      expect(screen.queryByText("The last authoring run didn't finish")).not.toBeInTheDocument();
    });

    it("목록을 읽지 못해도 문서를 넣을 수 있다", async () => {
      api.list.mockRejectedValue(apiError(500, {}));
      await renderPanel();
      expect(await screen.findByText("Failed to load authoring runs")).toBeInTheDocument();
      expect(screen.getByLabelText("Policy text")).toBeVisible();
    });

    it("제안을 보고 돌아와도 넣던 글이 남는다", async () => {
      api.list.mockResolvedValue({ items: [makeSummary()] });
      api.get.mockResolvedValue(makeRun());
      await renderPanel();
      typeText("넣던 글");
      await click(/^Open refund-policy/);
      await screen.findByText(/Input tokens/);
      await click("Add a document");
      expect(screen.getByLabelText("Policy text")).toHaveValue("넣던 글");
    });
  });

  describe("제안", () => {
    it("항목마다 내용 · 근거 문장과 그 자리를 보인다", async () => {
      await openProposal({
        items: [
          makeProcedure({
            definition: {
              ...makeProcedure().definition,
              needs: { 주문번호: { type: { kind: "text" }, description: "환불할 주문" } },
              action: { toolId: "refund.create", type: "create", params: { orderId: "주문번호" }, idempotencyKey: [] },
            },
            existingConceptIds: ["inq.cancel", "gone"],
          }),
          makeConcept(),
          makeGuide(),
        ],
      }, {
        definition: {
          ...definition,
          ontology: {
            ...(definition.ontology as Record<string, unknown>),
            instances: [{ id: "inq.cancel", classId: "order", label: "취소 문의" }],
          },
        } as ProcedureBookDefinition,
      });
      const procedure = card("환불 접수");
      expect(procedure).toHaveTextContent("환불을 요청한 경우");
      expect(procedure).toHaveTextContent("주문번호 (text) · 환불할 주문");
      expect(procedure).toHaveTextContent("refund.create");
      expect(procedure).toHaveTextContent("orderId ← 주문번호");
      // 지금 초안에 없는 개념은 이을 수 없어 보이지 않는다.
      expect(procedure).toHaveTextContent("취소 문의, 환불 문의");
      expect(procedure).not.toHaveTextContent("gone");
      expect(procedure).toHaveTextContent("환불 기한");
      expect(within(procedure).getByText('"환불"')).toBeInTheDocument();
      expect(within(card("환불 기한")).getByText("page 3")).toBeInTheDocument();
    });

    it("approve 절차에는 확인해도 바로 실행하지 않는다고 알린다", async () => {
      const confirm = makeProcedure({
        key: "procedure-2",
        definition: { ...makeProcedure().definition, label: "배송 안내", automation: "confirm" },
      });
      await openProposal({ items: [makeProcedure(), confirm] });
      expect(card("환불 접수")).toHaveTextContent(/lower it to confirm/);
      expect(card("배송 안내")).not.toHaveTextContent(/lower it to confirm/);
    });

    it.each([
      ["SOP_AUTHORING_EVIDENCE_NOT_FOUND", {}, /evidence wasn't found/],
      ["SOP_AUTHORING_NUMBER_NOT_IN_EVIDENCE", { numbers: ["14", "30"] }, /aren't in the evidence: 14, 30/],
      ["SOP_AUTHORING_ITEM_NOT_FILLED", {}, /couldn't fill it in/],
      ["SOP_AUTHORING_ITEM_INVALID", {}, /doesn't match the procedure book format/],
    ] as const)("%s 항목은 고를 수 없고 이유를 보인다", async (code, params, message) => {
      await openProposal({
        items: [makeGuide({ problems: [{ code, params: { ...params } as { numbers?: string[] } }] })],
      });
      expect(checkbox("환불 기한")).toBeDisabled();
      expect(checkbox("환불 기한")).toHaveAccessibleDescription(message);
    });

    it("빠지거나 읽지 못한 것과 같은 이름을 알린다", async () => {
      await openProposal({
        items: [
          makeGuide({
            definition: { ...makeGuide().definition, title: "환불  정책" },
            truncated: true,
            droppedQuoteCount: 2,
          }),
        ],
        droppedItemCount: 5,
        unreadParts: [
          { section: "교환", page: 4 },
          { section: null, page: null },
        ],
      });
      expect(screen.getByText('Some parts couldn\'t be read: "교환" · page 4, a part without a heading')).toBeInTheDocument();
      expect(screen.getByText(/so 5 were left out/)).toBeInTheDocument();
      expect(screen.getByText(/already has an item with the same name/)).toBeInTheDocument();
      expect(screen.getByText(/later sentences were left out/)).toBeInTheDocument();
      expect(screen.getByText(/^2 quotes not found/)).toBeInTheDocument();
      // 절차가 없으면 절차에서 비워 둔 칸을 안내하지 않는다.
      expect(screen.queryByText(/are left blank/)).not.toBeInTheDocument();
    });

    it("필요한 도구와 쓰는 절차를 보이고 직접 만들라고 안내한다", async () => {
      await openProposal({
        neededTools: [{ name: "환불 내역 조회", purpose: "환불 상태를 확인한다", itemKeys: ["procedure-1"] }],
      });
      const section = screen.getByRole("region", { name: /Needed tools/ });
      expect(section).toHaveTextContent("환불 내역 조회");
      expect(section).toHaveTextContent("Used by: 환불 접수");
      expect(section).toHaveTextContent(/yourself on the Tools tab/);
    });

    it("제안할 항목이 없으면 알리고 더하기를 보이지 않는다", async () => {
      await openProposal({ items: [] });
      expect(screen.getByText("No items to suggest were found")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /before adding/ })).not.toBeInTheDocument();
    });
  });

  describe("초안에 더하기", () => {
    const existing = CHECK_WITH_ISSUES.issues[0];

    it("절차를 고르면 이어진 항목도 고르고, 검사해 새 문제만 보인 뒤 편집 중인 초안에 더한다", async () => {
      checkMock.mockImplementation((_id: string, target: ProcedureBookDefinition) =>
        Promise.resolve({
          ...NO_ISSUES,
          issues: target === definition ? [existing] : [existing, { ...DANGLING_NEXT, target: "환불 접수-2" }],
        }),
      );
      const { onUpdate, onClose } = await openProposal();
      expect(button("Check 0 before adding")).toBeDisabled();
      await toggle("환불 접수");
      expect(checkbox("환불 문의")).toBeChecked();
      expect(checkbox("환불 기한")).toBeChecked();
      expect(screen.queryByRole("button", { name: /to the draft/ })).not.toBeInTheDocument();

      await click("Check 3 before adding");
      expect(checkMock).toHaveBeenCalledTimes(2);
      expect(checkMock).toHaveBeenCalledWith(BOOK_ID, definition);
      const after = checkMock.mock.calls.map(([, target]) => target).find((target) => target !== definition);
      expect(after.procedures.map(({ label }: { label: string }) => label)).toEqual(["기본", "환불", "환불 접수"]);
      expect(await screen.findByText("1 new errors")).toBeInTheDocument();
      expect(screen.getByText("환불 접수-2")).toBeInTheDocument();
      expect(screen.queryByText("없는 도구를 가리켜요")).not.toBeInTheDocument();

      await click("Add 3 to the draft");
      expect(onUpdate).toHaveBeenCalledTimes(1);
      // 검사한 뒤 바뀐 초안에도 더하도록 함수로 넘긴다.
      const update = vi.mocked(onUpdate).mock.calls[0][0] as (current: ProcedureBookDefinition) => ProcedureBookDefinition;
      expect(update({ formatVersion: 1 } as ProcedureBookDefinition)).toMatchObject({
        procedures: [{ label: "환불 접수" }],
      });
      expect(toastSuccess).toHaveBeenCalledWith("Added 3 to the draft. Save to keep them");
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(checkbox("환불 접수")).not.toBeChecked();
    });

    it("새 문제가 없으면 없다고 보인다", async () => {
      checkMock.mockResolvedValue({ ...NO_ISSUES, issues: [existing] });
      await openProposal();
      await toggle("환불 기한");
      await click("Check 1 before adding");
      expect(await screen.findByText(/causes no new errors or warnings/)).toBeInTheDocument();
      expect(screen.queryByTestId("authoring-partial-check")).not.toBeInTheDocument();
    });

    it.each([
      ["지금 초안의 결과", "before"],
      ["더한 뒤의 결과", "after"],
    ])("%s가 일부만 실렸으면 견준 것이 다가 아니라고 화면 언어로 알린다", async (_name, cut) => {
      const whole = { ...NO_ISSUES, warningCount: 1, issues: [{ ...existing, severity: "warning" as const }] };
      checkMock.mockImplementation((_id: string, target: ProcedureBookDefinition) =>
        Promise.resolve((target === definition) === (cut === "before") ? { ...whole, warningCount: 205 } : whole),
      );
      await openProposal();
      await toggle("환불 기한");
      await click("Check 1 before adding");

      const notice = await screen.findByTestId("authoring-partial-check");
      expect(notice).toHaveTextContent(/Only some of the problems were compared/);
      expect(screen.queryByText(/causes no new errors or warnings/)).not.toBeInTheDocument();
      expect(button("Add 1 to the draft")).toBeEnabled();

      act(() => useLocaleStore.setState({ locale: "ko" }));
      expect(notice).toHaveTextContent(/문제를 일부만 견줬어요/);
      expect(screen.queryByText(/새로 생기는 오류나 경고가 없어요/)).not.toBeInTheDocument();
    });

    it("일부만 실렸어도 견줘서 찾은 새 문제는 보인다", async () => {
      checkMock.mockImplementation((_id: string, target: ProcedureBookDefinition) =>
        Promise.resolve({
          ok: false,
          errorCount: 205,
          warningCount: 0,
          issues: target === definition ? [existing] : [existing, DANGLING_NEXT],
        }),
      );
      await openProposal();
      await toggle("환불 기한");
      await click("Check 1 before adding");

      expect(await screen.findByText("1 new errors")).toBeInTheDocument();
      expect(screen.getByTestId("authoring-partial-check")).toBeInTheDocument();
    });

    it("고른 것이나 초안이 바뀌면 검사부터 다시 한다", async () => {
      const { rerender } = await openProposal();
      await toggle("환불 기한");
      await click("Check 1 before adding");
      await screen.findByRole("button", { name: "Add 1 to the draft" });
      await toggle("환불 문의");
      expect(button("Check 2 before adding")).toBeEnabled();

      await click("Check 2 before adding");
      await screen.findByRole("button", { name: "Add 2 to the draft" });
      await rerender({ definition: { ...definition } });
      expect(button("Check 2 before adding")).toBeEnabled();
    });

    it("검사하지 못해도 더할 수 있다", async () => {
      checkMock.mockRejectedValue(apiError(503, {}));
      const { onUpdate } = await openProposal();
      await toggle("환불 기한");
      await click("Check 1 before adding");
      expect(await screen.findByText(/The check failed/)).toBeInTheDocument();
      await click("Add 1 to the draft");
      expect(onUpdate).toHaveBeenCalledTimes(1);
    });
  });
});
