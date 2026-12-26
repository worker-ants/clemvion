import { expect, test, type Page, type Route } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, USER, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 규정 파일로 초안을 제안받아 고른 항목을 편집 중인 초안에 더하고 저장한다(CLE-SOP-AUTHOR 「화면」).
 *
 * 백엔드 응답은 상태를 가진 mock 이다. 여기서는 화면의 배선만 본다. 제안 만들기 · 상한 · 권한 · 동시 요청의 서버 규칙은
 * backend 테스트(`test/sop-authoring.e2e-spec.ts` · `test/sop-authoring-store.e2e-spec.ts`)가 본다.
 */

const BOOK_ID = "77777777-7777-4777-8777-777777777777";
const RUN_ID = "88888888-8888-4888-8888-888888888888";
const NOW = "2026-12-26T03:00:00.000Z";

type Entry = Record<string, unknown>;
interface Definition {
  formatVersion: number;
  ontology: Record<string, Entry[]>;
  procedures: Entry[];
  tools: Entry[];
  guides: Entry[];
}

const draft = (label = "환불 접수"): Definition => ({
  formatVersion: 1,
  ontology: { classes: [], instances: [], relations: [], edges: [] },
  procedures: [{ id: "refund", label, entry: true }],
  tools: [{ id: "refund.create", type: "create", access: "owner", input: {}, output: {} }],
  guides: [],
});

const evidence = [{ text: "교환은 7일 안에 접수한다.", section: "교환", page: 2 }];
const item = (key: string, kind: string, definition: Entry, over: Entry = {}) => ({
  key,
  kind,
  definition,
  conceptKeys: [],
  guideKeys: [],
  existingConceptIds: [],
  evidence,
  droppedQuoteCount: 0,
  truncated: false,
  problems: [],
  ...over,
});

const PROPOSAL = {
  items: [
    // 초안에 있는 절차와 ID 가 같다.
    item(
      "procedure-1",
      "procedure",
      {
        id: "refund",
        label: "교환 접수",
        entry: true,
        semanticCondition: "교환을 요청한 경우",
        needs: {},
        automation: "approve",
        action: { toolId: "refund.create", type: "create", params: {}, idempotencyKey: [] },
        guides: { inject: [] },
      },
      { guideKeys: ["guide-1"] },
    ),
    item("guide-1", "guide", {
      id: "kb.exchange",
      title: "교환 기한",
      body: "교환은 7일 안에 접수한다.",
      acl: { roles: [] },
    }),
    item(
      "guide-2",
      "guide",
      { id: "kb.fee", title: "교환 배송비", body: "배송비는 5000원이다.", acl: { roles: [] } },
      { problems: [{ code: "SOP_AUTHORING_NUMBER_NOT_IN_EVIDENCE", params: { numbers: ["5000"] } }] },
    ),
  ],
  neededTools: [{ name: "교환 상태 조회", purpose: "교환이 어디까지 왔는지 본다", itemKeys: ["procedure-1"] }],
  droppedItemCount: 0,
  unreadParts: [],
};

interface State {
  revision: number;
  definition: Definition;
  /** 작성 실행을 읽은 횟수. 요청하기 전이면 null 이다. */
  polls: number | null;
  /** 이만큼 읽으면 끝난다. */
  pollsToFinish: number;
  uploads: string[];
  patches: { definition: Definition; expectedRevision: number }[];
}

const newState = (over: Partial<State> = {}): State => ({
  revision: 1,
  definition: draft(),
  polls: null,
  pollsToFinish: 2,
  uploads: [],
  patches: [],
  ...over,
});

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

const detail = (state: State) => ({
  id: BOOK_ID,
  name: "CS 표준",
  description: null,
  templateKey: null,
  latestVersion: null,
  hasUnapprovedChanges: true,
  createdAt: NOW,
  updatedAt: NOW,
  updatedBy: { id: USER.id, name: USER.name },
  draft: { revision: state.revision, definition: state.definition },
  embeddingConfigured: true,
});

function runView(state: State) {
  const done = (state.polls ?? 0) >= state.pollsToFinish;
  return {
    id: RUN_ID,
    status: done ? "completed" : "running",
    failureReason: null,
    sourceKind: "md",
    sourceName: "exchange-policy.md",
    sourceChars: 40,
    itemCount: done ? PROPOSAL.items.length : null,
    createdAt: NOW,
    finishedAt: done ? NOW : null,
    cancelRequested: false,
    draftRevision: 1,
    phase: "filling",
    phaseDone: 1,
    phaseTotal: 3,
    modelConfigId: "model-1",
    model: "stub-model",
    inputTokens: 1200,
    outputTokens: 340,
    startedAt: NOW,
    proposal: done ? PROPOSAL : null,
  };
}

/** 절차마다 경고 하나를 내는 검증. 처음부터 있던 절차의 경고는 새 경고로 보이지 않아야 한다. */
function check(definition: Definition) {
  const issues = [
    { target: "refund", kind: "procedure", code: "no-guide", message: "처음부터 있던 경고" },
    ...definition.procedures
      .filter(({ id }) => id !== "refund")
      .map(({ id }) => ({ target: id, kind: "procedure", code: "no-guide", message: "더한 절차의 경고" })),
  ].map((issue) => ({ severity: "warning", ...issue }));
  return { ok: true, errorCount: 0, warningCount: issues.length, issues };
}

async function openBook(page: Page, state: State) {
  await mockAuth(page);
  await page.route(/\/api\/model-configs(\?|$)/, (route) => json(route, 200, { data: [] }));
  await page.route(new RegExp(`/api/procedure-books/${BOOK_ID}(/[^?]*)?(\\?.*)?$`), async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(`/api/procedure-books/${BOOK_ID}`, "");
    switch (`${request.method()} ${path}`) {
      case "GET ":
        return json(route, 200, { data: detail(state) });
      case "POST /check": {
        const body = request.postDataJSON() as { definition?: Definition } | null;
        return json(route, 200, { data: check(body?.definition ?? state.definition) });
      }
      case "PATCH ": {
        const body = request.postDataJSON() as State["patches"][number];
        state.patches.push(body);
        if (body.expectedRevision !== state.revision) {
          return json(route, 409, {
            error: {
              code: "PROCEDURE_BOOK_REVISION_CONFLICT",
              message: "conflict",
              details: { currentRevision: state.revision },
            },
          });
        }
        state.revision += 1;
        state.definition = body.definition;
        return json(route, 200, { data: { ...detail(state), check: check(state.definition) } });
      }
      case "GET /authoring-runs":
        return json(route, 200, { data: { items: state.polls === null ? [] : [runView(state)] } });
      case "POST /authoring-runs":
        state.uploads.push(request.postData() ?? "");
        state.polls = 0;
        return json(route, 202, { data: runView(state) });
      case `GET /authoring-runs/${RUN_ID}`:
        state.polls = (state.polls ?? 0) + 1;
        return json(route, 200, { data: runView(state) });
      default:
        return json(route, 404, { error: { code: "NOT_FOUND", message: path } });
    }
  });
  await page.goto(`/w/${WORKSPACE.slug}/procedure-books/${BOOK_ID}`);
  await expect(page.getByRole("heading", { name: "CS 표준" })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
}

const labelOf = (page: Page, id: string) =>
  page.locator(`#procedure-book-procedure-${id} [data-field-path="label"]`).getByRole("textbox");
const panelOf = (page: Page) => page.getByRole("dialog", { name: "문서에서 초안 만들기" });
const openPanel = async (page: Page) => {
  await page.getByRole("button", { name: "문서에서 초안 만들기" }).click();
  await expect(panelOf(page)).toBeVisible();
};

test.describe("문서에서 초안 만들기", () => {
  test("파일로 제안받아 고른 항목을 더하고 저장해도 하던 편집이 남아요", async ({ page }) => {
    const state = newState();
    await openBook(page, state);
    await labelOf(page, "refund").fill("환불 요청");

    await openPanel(page);
    const panel = panelOf(page);
    await expect(panel.getByText(/저장하지 않은 변경은 읽지 않아요/)).toBeVisible();
    await panel.getByLabel("파일 올리기").check();
    await panel.getByTestId("authoring-file-input").setInputFiles({
      name: "exchange-policy.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# 교환\n\n교환은 7일 안에 접수한다.\n"),
    });
    await panel.getByRole("button", { name: "제안 만들기" }).click();
    await expect(panel.getByText("항목의 칸을 채우고 있어요 (1/3)")).toBeVisible();
    expect(state.uploads[0]).toContain('filename="exchange-policy.md"');

    const procedure = panel.getByRole("checkbox", { name: "교환 접수 고르기" });
    await procedure.check();
    await expect(panel.getByRole("checkbox", { name: "교환 기한 고르기" })).toBeChecked();
    // 근거에 없는 수가 든 항목은 고를 수 없다.
    await expect(panel.getByRole("checkbox", { name: "교환 배송비 고르기" })).toBeDisabled();
    await expect(panel.getByText(/근거 문장에 없는 수가 있어 고를 수 없어요: 5000/)).toBeVisible();
    await expect(panel.getByRole("region", { name: /필요한 도구/ })).toContainText("교환 상태 조회");

    await panel.getByRole("button", { name: "2개 더하기 전 검사" }).click();
    await expect(panel.getByText("새로 생기는 경고 1개")).toBeVisible();
    await expect(panel.getByText("처음부터 있던 경고")).toBeHidden();
    await panel.getByRole("button", { name: "2개 초안에 더하기" }).click();

    await expect(panel).toBeHidden();
    await expect(page.getByText("2개를 초안에 더했어요. 저장해야 남아요")).toBeVisible();
    expect(state.patches).toHaveLength(0);
    // 겹치는 ID 는 새 ID 가 되고 있던 절차의 편집은 그대로다.
    await expect(labelOf(page, "refund")).toHaveValue("환불 요청");
    await expect(labelOf(page, "refund-2")).toHaveValue("교환 접수");

    await page.getByTestId("procedure-book-save").click();
    await expect(page.getByTestId("procedure-book-unsaved")).toBeHidden();
    expect(state.patches).toHaveLength(1);
    expect(state.patches[0].expectedRevision).toBe(1);
    expect(state.definition.procedures).toMatchObject([
      { id: "refund", label: "환불 요청" },
      { id: "refund-2", label: "교환 접수", automation: "approve", guides: { inject: ["kb.exchange"] } },
    ]);
    expect(state.definition.guides).toMatchObject([{ id: "kb.exchange", title: "교환 기한" }]);
  });

  test("만드는 동안 새로 고쳐도 다시 열면 진행 상태를 이어 봐요", async ({ page }) => {
    const state = newState({ pollsToFinish: Number.POSITIVE_INFINITY });
    await openBook(page, state);
    await openPanel(page);
    await panelOf(page).getByLabel("규정 글").fill("교환은 7일 안에 접수한다.");
    await panelOf(page).getByRole("button", { name: "제안 만들기" }).click();
    await expect(panelOf(page).getByText(/항목의 칸을 채우고 있어요/)).toBeVisible();

    await page.reload();
    await expect(page.getByRole("heading", { name: "CS 표준" })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
    await openPanel(page);
    await expect(panelOf(page).getByText(/항목의 칸을 채우고 있어요/)).toBeVisible();
    state.pollsToFinish = 0;
    await expect(panelOf(page).getByRole("checkbox", { name: "교환 접수 고르기" })).toBeVisible();
    expect(state.uploads).toHaveLength(1);
  });

  test("더한 뒤 다른 곳에서 먼저 저장했으면 충돌로 알리고, 다시 불러온 초안에 같은 제안을 더할 수 있어요", async ({
    page,
  }) => {
    const state = newState({ polls: 9 });
    await openBook(page, state);
    const addExchange = async () => {
      await panelOf(page).getByRole("checkbox", { name: "교환 접수 고르기" }).check();
      await panelOf(page).getByRole("button", { name: "2개 더하기 전 검사" }).click();
      await panelOf(page).getByRole("button", { name: "2개 초안에 더하기" }).click();
      await expect(panelOf(page)).toBeHidden();
    };
    await openPanel(page);
    await panelOf(page).getByRole("button", { name: /^exchange-policy\.md .*열기$/ }).click();
    await addExchange();

    // 그사이 다른 사람이 초안을 저장했다.
    state.revision = 2;
    state.definition = draft("환불");
    await page.getByTestId("procedure-book-save").click();
    const conflict = page.getByRole("dialog", { name: "다른 곳에서 초안을 먼저 저장했어요" });
    await expect(conflict).toBeVisible();
    // 대화상자가 열린 동안 뒤 화면은 접근성 트리에서 가려진다. 편집이 남았는지는 가려진 입력란까지 찾아 본다.
    await expect(
      page.locator('#procedure-book-procedure-refund-2 [data-field-path="label"]').getByRole("textbox", { includeHidden: true }),
    ).toHaveValue("교환 접수");
    await conflict.getByRole("button", { name: "다시 불러오기" }).click();
    await expect(labelOf(page, "refund")).toHaveValue("환불");
    await expect(labelOf(page, "refund-2")).toBeHidden();

    await openPanel(page);
    await addExchange();
    await page.getByTestId("procedure-book-save").click();
    await expect(page.getByTestId("procedure-book-unsaved")).toBeHidden();
    expect(state.patches.map(({ expectedRevision }) => expectedRevision)).toEqual([1, 2]);
    expect(state.definition.procedures).toMatchObject([
      { id: "refund", label: "환불" },
      { id: "refund-2", label: "교환 접수" },
    ]);
  });
});
