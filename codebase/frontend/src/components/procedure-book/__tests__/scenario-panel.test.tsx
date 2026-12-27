import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type { SopScenarioToolValue, SopScenarioTurn } from "@/lib/api/sop-scenarios";
import {
  apiError,
  BOOK_ID,
  CHECK_WITH_ISSUES,
  createWrapper,
  makeBook,
  setRole,
} from "./procedure-book-fixtures";
import {
  makeDefinition,
  makeListItem,
  makeResult,
  makeRun,
  makeScenario,
  makeSummary,
  SCENARIO_BOOK,
} from "./scenario-fixtures";

vi.mock("next/navigation", () => ({
  useParams: () => ({ slug: "team-1" }),
  useRouter: () => ({ push: vi.fn() }),
}));

const toastSuccess = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", async () =>
  (await import("./procedure-book-fixtures")).mockSonnerModule({ success: () => toastSuccess, error: () => toastError }),
);

const versionsMock = vi.fn();
vi.mock("@/lib/api/procedure-books", async (importActual) => {
  const fixtures = await import("./procedure-book-fixtures");
  return fixtures.mockProcedureBooksModule(await importActual<typeof import("@/lib/api/procedure-books")>(), {
    listVersions: () => versionsMock,
  });
});

const modelsMock = vi.fn();
vi.mock("@/lib/api/model-configs", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/model-configs")>()),
  modelConfigsApi: { list: (kind: string) => modelsMock(kind) },
}));

const api = vi.hoisted(() => ({
  list: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  remove: vi.fn(),
  startRun: vi.fn(),
  getRun: vi.fn(),
  cancelRun: vi.fn(),
  getResult: vi.fn(),
}));
vi.mock("@/lib/api/sop-scenarios", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/sop-scenarios")>()),
  sopScenariosApi: api,
}));

import { SopScenarioPanel } from "../scenario-panel";

type Props = Parameters<typeof SopScenarioPanel>[0];

const book = makeBook({ draft: { revision: 7, definition: SCENARIO_BOOK } });

async function renderPanel(overrides: Partial<Props> = {}) {
  const props: Props = { book, draftUnsaved: false, onCheckFailed: vi.fn(), onReload: vi.fn(), ...overrides };
  await act(async () => {
    render(<SopScenarioPanel {...props} />, { wrapper: createWrapper() });
  });
  return props;
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const click = async (name: string | RegExp) => {
  await act(async () => fireEvent.click(button(name)));
};
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

/** 저장된 시나리오를 열고 편집 칸이 나올 때까지 기다린다. */
async function openScenario(name = "Cancel") {
  fireEvent.click(await screen.findByRole("button", { name }));
  await screen.findByLabelText("Name");
}

describe("SopScenarioPanel", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useLocaleStore.setState({ locale: "en" });
    setRole("editor");
    api.list.mockResolvedValue({ items: [makeListItem()] });
    api.get.mockResolvedValue(makeScenario());
    api.getResult.mockResolvedValue(makeResult());
    versionsMock.mockResolvedValue({ items: [], page: 1, totalItems: 0, totalPages: 0 });
    modelsMock.mockResolvedValue([]);
  });
  afterEach(cleanup);

  describe("목록", () => {
    it("턴 수와 마지막으로 요청한 결과의 대상을 보인다", async () => {
      api.list.mockResolvedValue({
        items: [
          makeListItem({
            lastDraftResult: makeSummary({ status: "failed", requestedAt: "2026-12-25T01:00:00.000Z" }),
            lastVersionResult: makeSummary({
              target: { kind: "version", version: 2 },
              requestedAt: "2026-12-25T02:00:00.000Z",
            }),
          }),
          makeListItem({ id: "scenario-2", name: "Exchange" }),
        ],
      });
      await renderPanel();

      const [first, second] = await screen.findAllByRole("listitem");
      expect(first).toHaveTextContent("2 turns");
      expect(first).toHaveTextContent("Passed");
      expect(first).toHaveTextContent("v2");
      expect(first).not.toHaveTextContent("Failed");
      expect(second).toHaveTextContent("Not run yet");
    });

    it("시나리오가 없으면 추가 버튼과 함께 알린다", async () => {
      api.list.mockResolvedValue({ items: [] });
      await renderPanel();
      expect(await screen.findByText("No scenarios")).toBeInTheDocument();
      expect(button("Add scenario")).toBeEnabled();
    });

    it("상한까지 만들었으면 더 추가하지 못한다", async () => {
      api.list.mockResolvedValue({
        items: Array.from({ length: 50 }, (_, i) => makeListItem({ id: `s-${i}`, name: `S${i}` })),
      });
      await renderPanel();
      expect(await screen.findByText("A procedure book can have up to 50 scenarios")).toBeInTheDocument();
      expect(button("Add scenario")).toBeDisabled();
    });

    it("불러오지 못하면 알린다", async () => {
      api.list.mockRejectedValue(apiError(500, {}));
      await renderPanel();
      expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load scenarios");
    });
  });

  describe("편집", () => {
    it("새 시나리오를 적어 저장하고 저장된 시나리오로 옮긴다", async () => {
      api.list.mockResolvedValue({ items: [] });
      api.create.mockResolvedValue(makeScenario({ name: "New one" }));
      await renderPanel();
      fireEvent.click(await screen.findByRole("button", { name: "Add scenario" }));
      expect(screen.queryByRole("button", { name: "Run this scenario" })).not.toBeInTheDocument();
      type("Name", "New one");
      type("Message", "cancel my order");
      await click("Save");

      expect(api.create).toHaveBeenCalledWith(BOOK_ID, {
        name: "New one",
        definition: expect.objectContaining({
          customer: { verified: false },
          tools: {},
          turns: [{ input: { kind: "message", text: "cancel my order" } }],
        }),
      });
      expect(await screen.findByRole("button", { name: "Run this scenario" })).toBeInTheDocument();
      expect(button("Save")).toBeDisabled();
    });

    it("빈 칸이 있으면 저장하지 않고 그 칸에 알린다", async () => {
      api.list.mockResolvedValue({ items: [] });
      await renderPanel();
      fireEvent.click(await screen.findByRole("button", { name: "Add scenario" }));
      type("Name", "New one");
      expect(screen.queryByText("Enter a message")).not.toBeInTheDocument();
      await click("Save");
      expect(screen.getByText("Enter a message")).toBeInTheDocument();
      expect(api.create).not.toHaveBeenCalled();
    });

    it("읽은 revision 과 함께 고친 내용을 보낸다", async () => {
      const renamed = makeScenario({ revision: 5, name: "Renamed" });
      api.get.mockResolvedValueOnce(makeScenario({ revision: 4 })).mockResolvedValue(renamed);
      api.update.mockResolvedValue(renamed);
      await renderPanel();
      await openScenario();
      type("Name", "Renamed");
      await click("Save");
      expect(api.update).toHaveBeenCalledWith(BOOK_ID, "scenario-1", {
        name: "Renamed",
        definition: makeDefinition(),
        expectedRevision: 4,
      });
      expect(await screen.findByRole("heading", { name: "Renamed" })).toBeInTheDocument();
      expect(button("Save")).toBeDisabled();
    });

    it("턴의 종류를 바꾸고 차례를 옮겨 저장한다", async () => {
      api.update.mockResolvedValue(makeScenario({ revision: 2 }));
      await renderPanel();
      await openScenario();
      fireEvent.click(button("Add turn"));
      const second = within(screen.getByRole("region", { name: "Turn 2" }));
      fireEvent.change(second.getByLabelText("Customer action"), { target: { value: "choose" } });
      fireEvent.change(second.getByLabelText("Procedure to pick"), { target: { value: "cancel" } });
      fireEvent.click(button("Move turn 2 up"));
      await click("Save");
      const { turns } = api.update.mock.calls[0][2].definition as { turns: SopScenarioTurn[] };
      expect(turns.map(({ input }) => input)).toEqual([
        { kind: "choose", procedureId: "cancel" },
        { kind: "message", text: "cancel my order" },
      ]);
    });

    it("도구를 고르면 출력 규격으로 빈 틀을 넣는다", async () => {
      api.update.mockResolvedValue(makeScenario({ revision: 2 }));
      await renderPanel();
      await openScenario();
      fireEvent.change(screen.getByLabelText("Choose a tool"), { target: { value: "cancel-order" } });
      const tool = within(screen.getByRole("region", { name: "cancel-order" }));
      fireEvent.change(tool.getByLabelText("receipt"), { target: { value: "R-1" } });
      await click("Save");
      const { tools } = api.update.mock.calls[0][2].definition;
      expect(tools).toEqual({ "cancel-order": [{ kind: "output", output: { receipt: "R-1", refunded: false } }] });
    });

    it("도구 값을 실패로 저장한 뒤 성공으로 되돌리면 적던 값을 저장한다", async () => {
      const success = { kind: "output" as const, output: { receipt: "R-1", refunded: true } };
      const failure = { kind: "failure" as const, errorClass: "not_found" as const };
      const saved = (revision: number, value: typeof success | typeof failure) =>
        makeScenario({ revision, definition: makeDefinition({ tools: { "cancel-order": [value] } }) });
      api.get.mockResolvedValueOnce(saved(1, success)).mockResolvedValue(saved(2, failure));
      api.update.mockResolvedValueOnce(saved(2, failure)).mockResolvedValue(saved(3, success));
      await renderPanel();
      await openScenario();
      const savedTools = (call: number) => api.update.mock.calls[call][2].definition.tools;
      fireEvent.change(screen.getByLabelText("Result"), { target: { value: "failure" } });
      await click("Save");
      expect(savedTools(0)).toEqual({ "cancel-order": [failure] });
      expect(button("Save")).toBeDisabled();

      fireEvent.change(screen.getByLabelText("Result"), { target: { value: "output" } });
      await click("Save");
      expect(savedTools(1)).toEqual({ "cancel-order": [success] });
      expect(api.update.mock.calls[1][2].expectedRevision).toBe(2);
    });

    it("기대에 적은 항목만 저장하고 받은 값의 형식을 맞춘다", async () => {
      api.update.mockResolvedValue(makeScenario({ revision: 2 }));
      await renderPanel();
      await openScenario();
      fireEvent.change(screen.getByLabelText("Turn result"), { target: { value: "asking" } });
      fireEvent.click(button("Add request"));
      const request = within(screen.getByRole("region", { name: "Request 1" }));
      fireEvent.change(request.getByLabelText("Concept"), { target: { value: " null" } });
      fireEvent.change(request.getByLabelText("Procedure"), { target: { value: "cancel" } });
      const addCollected = request.getByLabelText("Add collected value");
      fireEvent.change(addCollected, { target: { value: "orderNo" } });
      fireEvent.change(request.getByLabelText("Add collected value"), { target: { value: "agreed" } });
      fireEvent.change(request.getByLabelText("Value of orderNo"), { target: { value: "A-1" } });
      fireEvent.change(request.getByLabelText("Value of agreed"), { target: { value: "false" } });
      fireEvent.change(request.getByLabelText("Source of agreed"), { target: { value: "user" } });
      await click("Save");
      const { turns } = api.update.mock.calls[0][2].definition;
      expect(turns[0].expect).toEqual({
        turnEnd: "asking",
        cases: [
          {
            concept: null,
            procedure: "cancel",
            collected: { orderNo: { value: "A-1" }, agreed: { value: false, source: "user" } },
          },
        ],
      });
    });

    it("더했다가 지운 기대는 저장하지 않는다", async () => {
      api.update.mockResolvedValue(makeScenario({ revision: 2 }));
      await renderPanel();
      await openScenario();
      fireEvent.click(button("Add request"));
      fireEvent.click(button("Delete request 1"));
      expect(button("Save")).toBeDisabled();
      type("Name", "Mine");
      await click("Save");
      expect(api.update.mock.calls[0][2].definition).toEqual(makeDefinition());
      expect(api.update.mock.calls[0][2].definition.turns[0]).not.toHaveProperty("expect");
    });

    it("다른 사람이 먼저 고쳤으면 알리고 다시 불러온다", async () => {
      api.update.mockRejectedValue(
        apiError(409, { error: { code: "SOP_SCENARIO_REVISION_CONFLICT", message: "x", details: { currentRevision: 2 } } }),
      );
      await renderPanel();
      await openScenario();
      type("Name", "Mine");
      await click("Save");
      expect(await screen.findByText(/Someone else edited this scenario first/)).toBeInTheDocument();
      expect(screen.getByLabelText("Name")).toHaveValue("Mine");

      api.get.mockResolvedValue(makeScenario({ revision: 2, name: "Theirs" }));
      await click("Reload");
      await waitFor(() => expect(screen.getByLabelText("Name")).toHaveValue("Theirs"));
      expect(screen.queryByText(/Someone else edited this scenario first/)).not.toBeInTheDocument();
    });

    it("다시 불러오면 버린 도구 값의 내용이 다른 사람의 값에 나타나지 않는다", async () => {
      const failure = { kind: "failure" as const, errorClass: "unavailable" as const };
      const withTool = (value: SopScenarioToolValue) => makeDefinition({ tools: { "cancel-order": [value] } });
      api.get.mockResolvedValue(
        makeScenario({ definition: withTool({ kind: "output", output: { receipt: "R-1", refunded: true } }) }),
      );
      api.update.mockRejectedValueOnce(
        apiError(409, { error: { code: "SOP_SCENARIO_REVISION_CONFLICT", message: "x", details: { currentRevision: 2 } } }),
      );
      await renderPanel();
      await openScenario();
      fireEvent.change(screen.getByLabelText("Result"), { target: { value: "failure" } });
      await click("Save");
      await screen.findByText(/Someone else edited this scenario first/);
      api.get.mockResolvedValue(makeScenario({ revision: 2, definition: withTool(failure) }));
      await click("Reload");
      await waitFor(() => expect(screen.getByLabelText("Failure type")).toHaveValue("unavailable"));
      fireEvent.change(screen.getByLabelText("Result"), { target: { value: "output" } });
      expect(screen.getByLabelText("receipt")).toHaveValue("");
    });

    it("서버가 형식을 거절하면 어느 칸인지 보인다", async () => {
      api.update.mockRejectedValue(
        apiError(400, {
          error: {
            code: "VALIDATION_ERROR",
            message: "x",
            details: [{ field: "definition.tools", message: "y", code: "INVALID_FIELD" }],
          },
        }),
      );
      await renderPanel();
      await openScenario();
      type("Name", "Mine");
      await click("Save");
      expect(await screen.findByText(/its format is invalid\. definition\.tools/)).toBeInTheDocument();
    });

    it.each([
      [422, "SOP_SCENARIO_LIMIT_EXCEEDED", "A procedure book can have up to 50 scenarios"],
      [404, "RESOURCE_NOT_FOUND", "This scenario doesn't exist or was deleted"],
      [400, "VALIDATION_ERROR", "The scenario wasn't saved because its format is invalid."],
      [403, "EDITOR_REQUIRED", "Couldn't save the scenario"],
      [503, "SERVICE_UNAVAILABLE", "Couldn't save the scenario"],
      [418, "SOMETHING_NEW", "Couldn't save the scenario"],
    ])("저장이 %i %s 로 실패하면 이 화면의 문구로 알린다", async (status, code, message) => {
      api.update.mockRejectedValue(apiError(status, { error: { code, message: "server text" } }));
      await renderPanel();
      await openScenario();
      type("Name", "Mine");
      await click("Save");
      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(screen.queryByText(/server text/)).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Reload" })).not.toBeInTheDocument();
    });

    it("회원 ID 가 200자를 넘으면 저장하지 않고 그 칸에 알린다", async () => {
      await renderPanel();
      await openScenario();
      fireEvent.click(screen.getByLabelText("Verified customer"));
      type("Member ID", "a".repeat(201));
      await click("Save");
      expect(screen.getByText("Member IDs can be up to 200 characters")).toBeInTheDocument();
      // 확인된 고객을 꺼도 값은 함께 저장되므로 고칠 칸을 계속 보인다.
      fireEvent.click(screen.getByLabelText("Verified customer"));
      expect(screen.getByLabelText("Member ID")).toHaveAttribute("aria-invalid", "true");
      await click("Save");
      expect(api.update).not.toHaveBeenCalled();
      type("Member ID", "a".repeat(200));
      expect(screen.queryByLabelText("Member ID")).not.toBeInTheDocument();
    });

    it("저장하지 않은 변경이 있으면 목록으로 가기 전에 묻는다", async () => {
      await renderPanel();
      await openScenario();
      type("Name", "Mine");
      await click("Scenarios");
      expect(screen.getByText("Discard unsaved changes")).toBeInTheDocument();
      await click("Cancel");
      expect(screen.getByLabelText("Name")).toHaveValue("Mine");
      await click("Scenarios");
      await click("Discard");
      expect(await screen.findByLabelText("Select Cancel")).toBeInTheDocument();
    });

    it("고친 것이 없으면 묻지 않고 목록으로 간다", async () => {
      await renderPanel();
      await openScenario();
      await click("Scenarios");
      expect(await screen.findByLabelText("Select Cancel")).toBeInTheDocument();
      expect(screen.queryByText("Discard unsaved changes")).not.toBeInTheDocument();
    });

    it("확인을 받고 지운다", async () => {
      api.remove.mockResolvedValue(undefined);
      await renderPanel();
      await openScenario();
      await click("Delete scenario");
      expect(api.remove).not.toHaveBeenCalled();
      await click("Delete");
      expect(api.remove).toHaveBeenCalledWith(BOOK_ID, "scenario-1");
      expect(await screen.findByLabelText("Select Cancel")).toBeInTheDocument();
    });
  });

  describe("결과", () => {
    const withResult = (over: Parameters<typeof makeSummary>[0] = {}) =>
      api.get.mockResolvedValue(makeScenario({ results: [makeSummary({ status: "failed", ...over })] }));

    it("턴마다 회신과 기대와 다른 항목을 화면 말로 보인다", async () => {
      withResult();
      await renderPanel();
      await openScenario();
      expect(await screen.findByText("Which order?")).toBeInTheDocument();
      const failures = screen.getByRole("list", { name: "Differs from expected" });
      expect(failures).toHaveTextContent("Turn result");
      expect(failures).toHaveTextContent("Waiting for confirmation");
      expect(failures).toHaveTextContent("Asking the customer");
      expect(screen.queryByText(/after this result/)).not.toBeInTheDocument();
    });

    it("결과 뒤 초안과 시나리오가 바뀌었으면 표시한다", async () => {
      withResult({ target: { kind: "draft", draftRevision: 6 }, scenarioRevision: 0 });
      await renderPanel();
      await openScenario();
      expect(await screen.findByText("The draft changed after this result")).toBeInTheDocument();
      expect(screen.getByText("The scenario changed after this result")).toBeInTheDocument();
    });

    it("도구 값이 없어 멈춘 턴에 계약과 이유를 보인다", async () => {
      withResult({ stopReason: "tool_value_missing" });
      const [turn] = makeResult().turns;
      api.getResult.mockResolvedValue(
        makeResult({
          stopReason: "tool_value_missing",
          turns: [
            { ...turn, reply: null, actual: null, judged: false, failures: [], stop: { reason: "tool_value_missing", contractId: "find-orders" } },
          ],
        }),
      );
      await renderPanel();
      await openScenario();
      const notice = await screen.findByText("This tool has no value to return");
      expect(notice.parentElement).toHaveTextContent("find-orders");
      expect(screen.queryByRole("button", { name: "Use this result as expected" })).not.toBeInTheDocument();
    });

    it("다른 항목이 너무 커서 빠진 턴을 통과로 보이지 않는다", async () => {
      withResult();
      const [turn] = makeResult().turns;
      api.getResult.mockResolvedValue(makeResult({ turns: [{ ...turn, failures: null, truncated: ["failures"] }] }));
      await renderPanel();
      await openScenario();
      const notice = await screen.findByText("Some items differ from expected, but they were too long to save");
      expect(within(notice.closest("li")!).getByText("Failed")).toBeInTheDocument();
      expect(screen.queryByText("Matches expected")).not.toBeInTheDocument();
    });

    it("가려서 출처를 알 수 없는 값은 가린 표시만 보인다", async () => {
      withResult();
      const [turn] = makeResult().turns;
      const [item] = turn.actual!.cases;
      const collected = { orderToken: { value: "***", source: null }, orderNo: { value: "A-1", source: "user" } };
      api.getResult.mockResolvedValue(
        makeResult({ turns: [{ ...turn, actual: { ...turn.actual!, cases: [{ ...item, collected }] } }] }),
      );
      await renderPanel();
      await openScenario();
      const values = await screen.findByText(/orderToken/);
      expect(values.textContent!.split("\n")).toEqual(["orderToken = ***", expect.stringMatching(/^orderNo = A-1 \(.+\)$/)]);
    });

    // REQ-SOPSCENARIO-007: 버튼은 편집 중인 기대만 채우고 저장은 편집자가 한다.
    it("「이 결과를 기대로」는 저장 요청 없이 편집 중인 기대만 채운다", async () => {
      withResult();
      await renderPanel();
      await openScenario();
      fireEvent.click(await screen.findByRole("button", { name: "Use this result as expected" }));
      expect(screen.getByLabelText("Turn result")).toHaveValue("asking");
      expect(button("Save")).toBeEnabled();
      expect(api.update).not.toHaveBeenCalled();
      expect(api.create).not.toHaveBeenCalled();
    });

    it("저장하는 동안에는 결과를 채울 수 없고 저장이 끝나면 다시 채울 수 있다", async () => {
      withResult();
      let finish!: (saved: unknown) => void;
      api.update.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      await renderPanel();
      await openScenario();
      const fill = await screen.findByRole("button", { name: "Use this result as expected" });
      type("Name", "Mine");
      await click("Save");
      expect(fill).toBeDisabled();
      expect(fill).toHaveAttribute("title", "You can use it once saving finishes");

      const saved = makeScenario({ revision: 2, name: "Mine", results: [makeSummary({ status: "failed" })] });
      api.get.mockResolvedValue(saved);
      await act(async () => finish(saved));
      await waitFor(() => expect(fill).toBeEnabled());
      fireEvent.click(fill);
      expect(screen.getByLabelText("Turn result")).toHaveValue("asking");
    });

    it("도구 호출이 너무 커서 빠진 턴은 나머지 결과와 줄였다는 안내를 보인다", async () => {
      withResult();
      const [turn] = makeResult().turns;
      api.getResult.mockResolvedValue(makeResult({ turns: [{ ...turn, toolCalls: null, truncated: ["toolCalls"] }] }));
      await renderPanel();
      await openScenario();
      const item = (await screen.findByText("Which order?")).closest("li")!;
      expect(item).toHaveTextContent("Some content was too long and was shortened when saved");
      expect(item).not.toHaveTextContent("tool calls");
      expect(within(item).getByRole("list", { name: "Differs from expected" })).toBeInTheDocument();
    });

    it("그 뒤 고친 턴에는 결과를 채울 수 없다", async () => {
      withResult();
      await renderPanel();
      await openScenario();
      const fill = await screen.findByRole("button", { name: "Use this result as expected" });
      expect(fill).toBeEnabled();
      type("Message", "something else");
      expect(fill).toBeDisabled();
    });
  });

  describe("실행", () => {
    const openDialog = async () => {
      fireEvent.click(await screen.findByLabelText("Select Cancel"));
      await click("Run 1");
      return screen.getByRole("dialog");
    };

    it("저장된 초안의 revision 으로 고른 시나리오를 돌리고 진행 상태를 보인다", async () => {
      api.startRun.mockResolvedValue(makeRun());
      api.getRun.mockResolvedValue(makeRun());
      await renderPanel();
      const dialog = await openDialog();
      expect(dialog).toHaveTextContent("1 scenarios · 2 turns");
      expect(dialog).toHaveTextContent("isn't included in the token total");
      await click("Run");
      expect(api.startRun).toHaveBeenCalledWith(BOOK_ID, {
        target: { kind: "draft", expectedRevision: 7 },
        scenarioIds: ["scenario-1"],
      });
      const progress = await screen.findByRole("region", { name: "Scenario run" });
      expect(progress).toHaveTextContent("0 of 1 finished");
      expect(progress).toHaveTextContent("Turns 1/2");
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("승인 버전을 고르면 그 버전으로 돌리고 임베딩 비용 안내를 뺀다", async () => {
      versionsMock.mockResolvedValue({ items: [{ version: 2 }], page: 1, totalItems: 1, totalPages: 1 });
      api.startRun.mockResolvedValue(makeRun());
      api.getRun.mockResolvedValue(makeRun());
      await renderPanel();
      const dialog = await openDialog();
      await screen.findByRole("option", { name: "Approved version v2" });
      fireEvent.change(screen.getByLabelText("Target"), { target: { value: "2" } });
      expect(dialog).not.toHaveTextContent("isn't included in the token total");
      await click("Run");
      expect(api.startRun.mock.calls[0][1].target).toEqual({ kind: "version", version: 2 });
    });

    it("고른 모델을 요청에 싣고 기본 모델로 되돌리면 싣지 않는다", async () => {
      modelsMock.mockResolvedValue([
        { id: "model-1", name: "Main", defaultModel: "stub-large", isDefault: true },
        { id: "model-2", name: "Small", defaultModel: "stub-small", isDefault: false },
      ]);
      api.startRun.mockRejectedValue(apiError(503, {}));
      await renderPanel();
      await openDialog();
      await screen.findByRole("option", { name: "Small (stub-small)" });
      expect(modelsMock).toHaveBeenCalledWith("chat");
      const lastRequest = () => api.startRun.mock.lastCall![1];
      await click("Run");
      expect(lastRequest()).not.toHaveProperty("modelConfigId");
      type("Model", "model-2");
      await click("Run");
      expect(lastRequest()).toEqual({
        target: { kind: "draft", expectedRevision: 7 },
        scenarioIds: ["scenario-1"],
        modelConfigId: "model-2",
      });
      type("Model", "");
      await click("Run");
      expect(api.startRun).toHaveBeenCalledTimes(3);
      expect(lastRequest()).not.toHaveProperty("modelConfigId");
    });

    it.each([
      [404, "MODEL_CONFIG_NOT_FOUND", "The chosen model or the default embedding model isn't configured"],
      [400, "MODEL_CONFIG_DEFAULT_MISSING", "There's no default chat model"],
      [404, "RESOURCE_NOT_FOUND", "A scenario or approved version was deleted"],
      [400, "VALIDATION_ERROR", "One of the scenarios can't be run"],
      [503, "SERVICE_UNAVAILABLE", "Couldn't run the scenarios. Try again in a moment"],
      [403, "EDITOR_REQUIRED", "Couldn't run the scenarios. Try again in a moment"],
      [418, "SOMETHING_NEW", "Couldn't run the scenarios. Try again in a moment"],
    ])("%i %s 면 이유를 알리고 다시 요청할 수 있게 둔다", async (status, code, message) => {
      api.startRun.mockRejectedValue(apiError(status, { error: { code, message: "x" } }));
      await renderPanel();
      const dialog = await openDialog();
      await click("Run");
      expect(dialog).toHaveTextContent(message);
      expect(within(dialog).queryByRole("button", { name: "Reload" })).not.toBeInTheDocument();
      expect(button("Run")).toBeEnabled();
    });

    it("저장하지 않은 초안과 시나리오가 있으면 저장된 내용으로 돈다고 알린다", async () => {
      await renderPanel({ draftUnsaved: true });
      await openScenario();
      type("Name", "Mine");
      await click("Run this scenario");
      const dialog = screen.getByRole("dialog");
      expect(dialog).toHaveTextContent("Unsaved draft changes aren't included");
      expect(dialog).toHaveTextContent("Unsaved scenario changes aren't included");
    });

    it("한 번에 돌릴 턴 수를 넘으면 요청하지 못한다", async () => {
      api.list.mockResolvedValue({ items: [makeListItem({ turnCount: 101 })] });
      await renderPanel();
      const dialog = await openDialog();
      expect(dialog).toHaveTextContent("You can run up to 100 turns at a time");
      expect(button("Run")).toBeDisabled();
    });

    it("초안에 승인 검증 오류가 있으면 검증 결과로 넘긴다", async () => {
      api.startRun.mockRejectedValue(
        apiError(422, { error: { code: "PROCEDURE_BOOK_CHECK_FAILED", message: "x", details: { check: CHECK_WITH_ISSUES } } }),
      );
      const { onCheckFailed } = await renderPanel();
      await openDialog();
      await click("Run");
      expect(onCheckFailed).toHaveBeenCalledWith(CHECK_WITH_ISSUES);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    });

    it("초안이 바뀌었으면 다시 읽게 한다", async () => {
      api.startRun.mockRejectedValue(
        apiError(409, { error: { code: "PROCEDURE_BOOK_REVISION_CONFLICT", message: "x" } }),
      );
      const { onReload } = await renderPanel();
      const dialog = await openDialog();
      await click("Run");
      expect(dialog).toHaveTextContent("Another request changed the draft first");
      expect(button("Run")).toBeDisabled();
      fireEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
      expect(onReload).toHaveBeenCalledTimes(1);
    });

    const inProgress = (procedureBookId: string) =>
      apiError(409, {
        error: { code: "SOP_SCENARIO_RUN_IN_PROGRESS", message: "x", details: { runId: "run-9", procedureBookId } },
      });

    it("이 절차집에서 이미 돌고 있으면 그 실행을 이어 보인다", async () => {
      api.startRun.mockRejectedValue(inProgress(BOOK_ID));
      api.getRun.mockResolvedValue(makeRun({ id: "run-9" }));
      await renderPanel();
      await openDialog();
      await click("Run");
      expect(await screen.findByRole("region", { name: "Scenario run" })).toBeInTheDocument();
      expect(api.getRun).toHaveBeenCalledWith(BOOK_ID, "run-9");
    });

    it("다른 절차집에서 돌고 있으면 알리기만 한다", async () => {
      api.startRun.mockRejectedValue(inProgress("22222222-2222-4222-8222-222222222222"));
      await renderPanel();
      const dialog = await openDialog();
      await click("Run");
      expect(dialog).toHaveTextContent("Scenarios of another procedure book are running");
      expect(api.getRun).not.toHaveBeenCalled();
    });

    it("새로 연 화면도 돌고 있는 실행을 이어 보이고 취소한다", async () => {
      api.list.mockResolvedValue({ items: [makeListItem({ activeRunId: "run-1" })] });
      api.getRun.mockResolvedValue(makeRun());
      api.cancelRun.mockResolvedValue(makeRun({ cancelRequested: true }));
      await renderPanel();
      const progress = await screen.findByRole("region", { name: "Scenario run" });
      await act(async () => fireEvent.click(within(progress).getByRole("button", { name: "Cancel" })));
      expect(api.cancelRun).toHaveBeenCalledWith(BOOK_ID, "run-1");
      expect(await within(progress).findByRole("button", { name: "Cancelling" })).toBeDisabled();
    });

    describe("3초마다 읽기", () => {
      beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
      afterEach(() => vi.useRealTimers());
      const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));

      it("끝날 때까지 읽고 끝나면 새 결과로 옮긴다", async () => {
        const older = makeSummary({ id: "old", requestedAt: "2026-12-24T01:00:00.000Z" });
        const oldest = makeSummary({ id: "oldest", requestedAt: "2026-12-23T01:00:00.000Z" });
        const finished = makeRun({ status: "completed" });
        api.list.mockResolvedValue({ items: [makeListItem({ activeRunId: "run-1" })] });
        api.get.mockResolvedValue(makeScenario({ results: [older, oldest] }));
        api.getRun.mockResolvedValue(makeRun());
        await renderPanel();
        fireEvent.click(await screen.findByRole("button", { name: "View the result of Cancel" }));
        fireEvent.change(await screen.findByLabelText("Result to view"), { target: { value: "oldest" } });
        expect(screen.getByLabelText("Result to view")).toHaveValue("oldest");
        const before = api.getRun.mock.calls.length;
        await wait(3_000);
        expect(api.getRun.mock.calls.length).toBe(before + 1);

        api.getRun.mockResolvedValue(finished);
        api.get.mockResolvedValue(makeScenario({ results: [makeSummary({ id: "new" }), older, oldest] }));
        await wait(3_000);
        expect(screen.getByLabelText("Result to view")).toHaveValue("new");
        const after = api.getRun.mock.calls.length;
        await wait(9_000);
        expect(api.getRun.mock.calls.length).toBe(after);
      });

      it("돌던 실행이 지워졌으면 알리고 더 읽지 않는다", async () => {
        api.list.mockResolvedValue({ items: [makeListItem({ activeRunId: "run-1" })] });
        api.getRun.mockRejectedValue(apiError(404, { error: { code: "RESOURCE_NOT_FOUND", message: "x" } }));
        await renderPanel();
        expect(await screen.findByText("The scenario run was deleted")).toBeInTheDocument();
        await wait(9_000);
        expect(api.getRun).toHaveBeenCalledTimes(1);
      });
    });

    it("끝난 실행의 토큰 합계를 보이고 닫으면 다시 나오지 않는다", async () => {
      api.list.mockResolvedValue({ items: [makeListItem({ activeRunId: "run-1" })] });
      api.getRun.mockResolvedValue(makeRun({ status: "completed", inputTokens: 1200, outputTokens: 340 }));
      await renderPanel();
      expect(await screen.findByText("1,200 input tokens · 340 output tokens")).toBeInTheDocument();
      await click("Close");
      expect(screen.queryByRole("region", { name: "Scenario run" })).not.toBeInTheDocument();
    });
  });

  // REQ-SOPSCENARIO-013: 뷰어는 시나리오와 결과를 읽기만 한다.
  describe("뷰어", () => {
    beforeEach(() => setRole("viewer"));

    it("만들기 · 저장 · 실행 · 취소 버튼을 보이지 않는다", async () => {
      api.list.mockResolvedValue({ items: [makeListItem({ activeRunId: "run-1" })] });
      api.getRun.mockResolvedValue(makeRun());
      api.get.mockResolvedValue(
        makeScenario({
          definition: makeDefinition({ tools: { "cancel-order": [{ kind: "output", output: { receipt: "R-1" } }] } }),
          results: [makeSummary()],
        }),
      );
      await renderPanel();
      const progress = await screen.findByRole("region", { name: "Scenario run" });
      expect(within(progress).queryByRole("button", { name: "Cancel" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /Add scenario|^Run/ })).not.toBeInTheDocument();
      expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();

      fireEvent.click(screen.getAllByRole("button", { name: "Cancel" }).at(-1)!);
      expect(await screen.findByLabelText("Name")).toBeDisabled();
      expect(await screen.findByText("Which order?")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: /^(Save|Run|Add|Delete|Move|Use)/ })).not.toBeInTheDocument();
    });
  });
});
