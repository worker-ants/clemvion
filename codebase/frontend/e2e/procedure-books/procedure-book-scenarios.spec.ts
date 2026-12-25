import { expect, test, type Page, type Route } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, USER, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 시나리오를 적어 저장하고 돌려 기대와 다른 턴을 본 뒤 그 결과를 기대로 채워 다시 돌린다
 * (CLE-SOP-SCENARIO 「화면」).
 *
 * 백엔드 응답은 상태를 가진 mock 이다. 여기서는 화면의 배선만 본다. 판정 · 상한 · 권한 · 정리의 서버 규칙은
 * backend 테스트(`test/sop-scenario.e2e-spec.ts` · `test/sop-scenario-store.e2e-spec.ts`)가 본다.
 */

const BOOK_ID = "55555555-5555-4555-8555-555555555555";
const SCENARIO_ID = "66666666-6666-4666-8666-666666666666";
const NOW = "2026-12-25T03:00:00.000Z";
const AUTHOR = { id: USER.id, name: USER.name };
const DRAFT = { kind: "draft", draftRevision: 3 };

const DEFINITION = {
  formatVersion: 1,
  ontology: {
    classes: [{ id: "topic", label: "문의", anchorable: true }],
    instances: [{ id: "order-cancel", classId: "topic", label: "주문 취소" }],
    relations: [],
    edges: [],
  },
  procedures: [
    {
      id: "cancel",
      label: "취소 접수",
      entry: true,
      needs: { 주문번호: { type: { kind: "string" } } },
      action: { toolId: "orders.cancel", type: "update" },
    },
  ],
  tools: [
    { id: "orders.list", type: "read", access: "owner", input: {}, output: {}, rows: { 주문번호: { kind: "string" } } },
    { id: "orders.cancel", type: "update", access: "owner", input: {}, output: { 접수번호: { kind: "string" } } },
  ],
  guides: [],
};

interface Turn {
  input: Record<string, unknown>;
  expect?: { turnEnd?: string };
}
interface Scenario {
  name: string;
  revision: number;
  definition: { turns: Turn[]; tools: Record<string, unknown[]> };
}
interface Run {
  id: string;
  polls: number;
  scenario: Scenario;
}
interface State {
  scenario: Scenario | null;
  runs: Run[];
  runRequests: unknown[];
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

const detail = {
  id: BOOK_ID,
  name: "CS 표준",
  description: null,
  templateKey: null,
  latestVersion: null,
  hasUnapprovedChanges: true,
  createdAt: NOW,
  updatedAt: NOW,
  updatedBy: AUTHOR,
  draft: { revision: 3, definition: DEFINITION },
  embeddingConfigured: true,
};

/** 서버가 확인 카드까지 간다. 기대는 턴 결과 하나만 본다. */
const failuresOf = ({ expect: expected }: Turn) =>
  expected?.turnEnd && expected.turnEnd !== "awaiting_confirm"
    ? [{ path: "turnEnd", expected: expected.turnEnd, actual: "awaiting_confirm" }]
    : [];
const verdictOf = ({ scenario }: Run) =>
  scenario.definition.turns.some((turn) => failuresOf(turn).length > 0)
    ? "failed"
    : scenario.definition.turns.some((turn) => turn.expect)
      ? "passed"
      : "unjudged";
/** 두 번째로 읽을 때 끝난다. */
const finished = (run: Run) => run.polls >= 2;

const summary = (run: Run) => ({
  id: `result-${run.id}`,
  runId: run.id,
  status: verdictOf(run),
  stopReason: null,
  target: DRAFT,
  scenarioRevision: run.scenario.revision,
  model: "stub-model",
  requestedAt: NOW,
});
const runView = (run: Run) => ({
  id: run.id,
  status: finished(run) ? "completed" : "running",
  failureReason: null,
  target: DRAFT,
  modelConfigId: "model-1",
  model: "stub-model",
  inputTokens: finished(run) ? 1200 : 0,
  outputTokens: finished(run) ? 340 : 0,
  cancelRequested: false,
  createdAt: NOW,
  startedAt: NOW,
  finishedAt: finished(run) ? NOW : null,
  results: [
    {
      resultId: `result-${run.id}`,
      scenarioId: SCENARIO_ID,
      scenarioName: run.scenario.name,
      status: finished(run) ? verdictOf(run) : "running",
      stopReason: null,
      turnCount: run.scenario.definition.turns.length,
      finishedTurns: finished(run) ? run.scenario.definition.turns.length : 0,
    },
  ],
});
const resultView = (run: Run) => ({
  ...summary(run),
  scenarioId: SCENARIO_ID,
  scenarioName: run.scenario.name,
  definition: run.scenario.definition,
  turns: run.scenario.definition.turns.map((turn) => ({
    input: turn.input,
    reply: { text: "주문 1001 을 취소할까요?", cards: [], choices: [] },
    actual: {
      turnEnd: "awaiting_confirm",
      conceptNone: false,
      stateChanges: [],
      cases: [
        {
          concept: "order-cancel",
          procedure: "cancel",
          status: "awaiting_confirm",
          asks: [],
          options: [],
          collected: { 주문번호: { value: "1001", source: "api" } },
          handoff: null,
          pendingAction: { toolContractId: "orders.cancel" },
        },
      ],
    },
    judged: turn.expect !== undefined,
    failures: failuresOf(turn),
    toolCalls: [
      {
        contractId: "orders.list",
        effect: "read",
        args: {},
        valueIndex: 0,
        result: "succeeded",
        output: { rows: [{ 주문번호: "1001" }] },
      },
    ],
    usage: { input: 1200, output: 340 },
    stop: null,
    truncated: [],
  })),
});
const scenarioView = (state: State) => {
  const { scenario } = state;
  if (!scenario) return null;
  return {
    id: SCENARIO_ID,
    ...scenario,
    createdBy: AUTHOR,
    updatedBy: AUTHOR,
    createdAt: NOW,
    updatedAt: NOW,
    results: state.runs.filter(finished).map(summary).reverse(),
  };
};

async function mockBackend(page: Page, state: State) {
  await page.route(/\/api\/model-configs(\?|$)/, (route) => json(route, 200, { data: [] }));
  await page.route(new RegExp(`/api/procedure-books/${BOOK_ID}(/[^?]*)?(\\?.*)?$`), async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(`/api/procedure-books/${BOOK_ID}`, "");
    const call = `${request.method()} ${path}`;
    if (call === "GET ") return json(route, 200, { data: detail });
    if (call === "POST /check") {
      return json(route, 200, { data: { ok: true, errorCount: 0, warningCount: 0, issues: [] } });
    }
    if (call === "GET /scenarios") {
      const last = state.runs.filter(finished).at(-1);
      const active = state.runs.find((run) => !finished(run));
      const items = state.scenario
        ? [
            {
              id: SCENARIO_ID,
              name: state.scenario.name,
              revision: state.scenario.revision,
              turnCount: state.scenario.definition.turns.length,
              updatedBy: AUTHOR,
              updatedAt: NOW,
              activeRunId: active?.id ?? null,
              lastDraftResult: last ? summary(last) : null,
              lastVersionResult: null,
            },
          ]
        : [];
      return json(route, 200, { data: { items } });
    }
    if (call === "POST /scenarios") {
      state.scenario = { ...(request.postDataJSON() as Omit<Scenario, "revision">), revision: 1 };
      return json(route, 201, { data: scenarioView(state) });
    }
    if (path === `/scenarios/${SCENARIO_ID}` && state.scenario) {
      if (request.method() === "PATCH") {
        const { name, definition } = { ...state.scenario, ...(request.postDataJSON() as Partial<Scenario>) };
        state.scenario = { name, definition, revision: state.scenario.revision + 1 };
      }
      return json(route, 200, { data: scenarioView(state) });
    }
    if (call === "POST /scenario-runs" && state.scenario) {
      state.runRequests.push(request.postDataJSON());
      const run: Run = { id: `run-${state.runs.length + 1}`, polls: 0, scenario: state.scenario };
      state.runs.push(run);
      return json(route, 202, { data: runView(run) });
    }
    const run = state.runs.find(({ id }) => path === `/scenario-runs/${id}` || path === `/scenario-results/result-${id}`);
    if (run && path.startsWith("/scenario-runs/")) {
      run.polls += 1;
      return json(route, 200, { data: runView(run) });
    }
    if (run) return json(route, 200, { data: resultView(run) });
    return json(route, 404, { error: { code: "NOT_FOUND", message: call } });
  });
}

test.describe("절차집 시나리오", () => {
  test("시나리오를 저장해 돌리고 기대와 다른 턴을 본 뒤 그 결과를 기대로 채워 다시 돌려요", async ({ page }) => {
    const state: State = { scenario: null, runs: [], runRequests: [] };
    await mockAuth(page);
    await mockBackend(page, state);
    await page.goto(`/w/${WORKSPACE.slug}/procedure-books/${BOOK_ID}`);
    await expect(page.getByRole("heading", { name: "CS 표준" })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });

    await page.getByRole("tab", { name: "시나리오" }).click();
    // 다른 탭도 숨긴 채로 남아 있어 이 탭 안에서만 찾는다.
    const panel = page.getByRole("tabpanel", { name: "시나리오" });
    await expect(panel.getByText("시나리오가 없어요")).toBeVisible();
    await panel.getByRole("button", { name: "시나리오 추가" }).first().click();

    await panel.getByLabel("이름", { exact: true }).fill("배송 전 취소");
    await panel.getByLabel("메시지", { exact: true }).fill("주문 취소해 주세요");
    await panel.getByLabel("도구 고르기").selectOption("orders.list");
    await panel.getByLabel("주문번호", { exact: true }).fill("1001");
    // 기대는 접혀 있다. 틀린 턴 결과를 골라 실패를 만든다.
    await panel.getByText("기대 적지 않음").click();
    await panel.getByLabel("턴 결과").selectOption("asking");
    await panel.getByRole("button", { name: "저장", exact: true }).click();
    await expect(page.getByText("시나리오를 저장했어요")).toBeVisible();
    expect(state.scenario?.definition).toMatchObject({
      customer: { verified: false },
      tools: { "orders.list": [{ kind: "rows", rows: [{ 주문번호: "1001" }] }] },
      turns: [{ input: { kind: "message", text: "주문 취소해 주세요" }, expect: { turnEnd: "asking" } }],
    });

    await panel.getByRole("button", { name: "이 시나리오 돌리기" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("시나리오 1개 · 턴 1개")).toBeVisible();
    await expect(dialog.getByText(/모델 사용 비용이 들어요/)).toBeVisible();
    // 창을 열기만 해서는 돌지 않는다.
    expect(state.runRequests).toEqual([]);
    await dialog.getByRole("button", { name: "돌리기", exact: true }).click();
    expect(state.runRequests).toEqual([
      { target: { kind: "draft", expectedRevision: 3 }, scenarioIds: [SCENARIO_ID] },
    ]);

    await expect(panel.getByText("입력 토큰 1,200 · 출력 토큰 340")).toBeVisible();
    await expect(panel.getByText("기대와 다른 항목")).toBeVisible();
    await expect(panel.getByText("주문 1001 을 취소할까요?")).toBeVisible();

    // 채우기만 해서는 저장하지 않는다.
    await panel.getByRole("button", { name: "이 결과를 기대로" }).click();
    await expect(panel.getByLabel("턴 결과")).toHaveValue("awaiting_confirm");
    expect(state.scenario?.revision).toBe(1);
    await panel.getByRole("button", { name: "저장", exact: true }).click();
    await expect(panel.getByText("이 결과 뒤에 시나리오가 바뀌었어요")).toBeVisible();

    await panel.getByRole("button", { name: "이 시나리오 돌리기" }).click();
    await dialog.getByRole("button", { name: "돌리기", exact: true }).click();
    await expect(panel.getByText("기대와 같아요")).toBeVisible();
    await expect(panel.getByText("기대와 다른 항목")).toBeHidden();

    await panel.getByRole("button", { name: "시나리오 목록" }).click();
    await expect(panel.getByRole("checkbox", { name: "배송 전 취소 고르기" })).toBeVisible();
    await expect(panel.getByText("통과", { exact: true }).first()).toBeVisible();
  });
});
