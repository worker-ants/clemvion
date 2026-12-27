import { expect, test, type Page, type Route } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, USER, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 보강함에서 개념을 더해 새 카드로 옮기고 승인한 버전으로 다시 분류해 열린 항목을 비운다
 * (CLE-SOP-INBOX 「화면」).
 *
 * 백엔드 응답은 상태를 가진 mock 이다. 여기서는 화면의 배선과 스크롤만 본다. 분류 · 묶음 · 상태 전이의 서버
 * 규칙은 backend 테스트(`test/sop-inbox.e2e-spec.ts`)가 본다.
 */

const BOOK_ID = "44444444-4444-4444-8444-444444444444";
const NOW = "2026-12-20T03:00:00.000Z";
const AUTHOR = { id: USER.id, name: USER.name };

type Definition = {
  formatVersion: number;
  ontology: { classes: unknown[]; instances: { id: string }[]; relations: unknown[]; edges: unknown[] };
  procedures: unknown[];
  tools: unknown[];
  guides: unknown[];
};

interface Item {
  id: number;
  text: string;
  status: "new" | "reviewing" | "resolved" | "dismissed";
  embedded: boolean;
}

interface State {
  revision: number;
  latestVersion: number;
  definition: Definition;
  items: Item[];
  embedRequests: number[][];
}

function initialState(): State {
  return {
    revision: 1,
    latestVersion: 1,
    definition: {
      formatVersion: 1,
      ontology: {
        classes: [{ id: "topic", label: "문의", anchorable: true }],
        // 새 카드가 화면 밖에 생기도록 개념을 여러 개 둔다.
        instances: Array.from({ length: 12 }, (_, i) => ({
          id: `topic-${i + 1}`,
          classId: "topic",
          label: `문의 ${i + 1}`,
        })),
        relations: [],
        edges: [],
      },
      procedures: [{ id: "refund", label: "환불", entry: true }],
      tools: [],
      guides: [],
    },
    items: [
      { id: 1, text: "세금계산서 발급해 주세요", status: "new", embedded: false },
      { id: 2, text: "세금계산서를 받고 싶어요", status: "new", embedded: false },
    ],
    embedRequests: [],
  };
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

function detail(state: State) {
  return {
    id: BOOK_ID,
    name: "CS 표준",
    description: null,
    templateKey: null,
    latestVersion: { version: state.latestVersion, approvedAt: NOW },
    hasUnapprovedChanges: state.revision > state.latestVersion,
    createdAt: NOW,
    updatedAt: NOW,
    updatedBy: AUTHOR,
    draft: { revision: state.revision, definition: state.definition },
    embeddingConfigured: true,
  };
}

function inbox(state: State, status: string) {
  const open = (item: Item) => item.status === "new" || item.status === "reviewing";
  const items = state.items.filter((item) =>
    status === "all" ? true : status === "open" ? open(item) : item.status === status,
  );
  const missing = items.filter((item) => !item.embedded).length;
  const views = items
    .map((item) => ({
      id: item.id,
      at: `2026-12-2${item.id}T03:00:00.000Z`,
      text: item.text,
      textState: "full",
      status: item.status,
      dismissReason: null,
      changedBy: null,
      changedAt: null,
      bookVersion: 1,
      workflowId: "wf-1",
      executionId: `exec-${item.id}`,
      result:
        item.status === "resolved"
          ? {
              outcome: "procedure_found",
              version: state.latestVersion,
              at: NOW,
              concept: null,
              procedure: { id: "refund", label: "환불" },
            }
          : null,
      lastFailureReason: null,
    }))
    .reverse();
  // 임베딩이 없으면 글이 같은 항목만 묶이므로 따로 온다.
  const groups = missing > 0 ? views.map((view) => [view]) : views.length > 0 ? [views] : [];
  return {
    latestVersion: state.latestVersion,
    limited: false,
    similarity: { state: missing > 0 ? "pending" : "ready", missing },
    groups: groups.map((group) => ({ kind: "concept", concept: null, items: group })),
  };
}

async function mockBackend(page: Page, state: State) {
  // 필터 아래의 기준 시간대가 읽는다.
  await page.route(`**/api/workspaces/${WORKSPACE.id}/settings`, (route) =>
    json(route, 200, { data: { interactionAllowedOrigins: [], timezone: "Asia/Seoul" } }),
  );
  await page.route(new RegExp(`/api/procedure-books/${BOOK_ID}(/[^?]*)?(\\?.*)?$`), async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(`/api/procedure-books/${BOOK_ID}`, "");
    const call = `${request.method()} ${path}`;
    const clean = { ok: true, errorCount: 0, warningCount: 0, issues: [] };
    switch (call) {
      case "GET ":
        return json(route, 200, { data: detail(state) });
      case "POST /check":
        return json(route, 200, { data: clean });
      case "PATCH ":
        state.definition = (request.postDataJSON() as { definition: Definition }).definition;
        state.revision += 1;
        return json(route, 200, { data: { ...detail(state), check: clean } });
      case "GET /usages":
        return json(route, 200, { data: { items: [] } });
      case "GET /inbox":
        return json(route, 200, { data: inbox(state, url.searchParams.get("status") ?? "open") });
      case "POST /inbox/embed": {
        const { ids } = request.postDataJSON() as { ids: number[] };
        state.embedRequests.push(ids);
        const targets = state.items.filter((item) => ids.includes(item.id) && !item.embedded);
        for (const item of targets) item.embedded = true;
        return json(route, 200, { data: { state: "done", embedded: targets.length } });
      }
      case "PATCH /inbox": {
        const body = request.postDataJSON() as {
          items: { id: number; from: string }[];
          status: "new" | "reviewing" | "dismissed";
        };
        for (const item of state.items) {
          if (body.items.some(({ id, from }) => id === item.id && from === item.status)) {
            item.status = body.status;
          }
        }
        return json(route, 200, { data: { changed: body.items.map(({ id }) => id), skipped: [] } });
      }
      case "POST /inbox/reclassify": {
        const { ids } = request.postDataJSON() as { ids: number[] };
        for (const item of state.items) if (ids.includes(item.id)) item.status = "resolved";
        return json(route, 200, {
          data: {
            version: state.latestVersion,
            items: ids.map((id) => ({
              id,
              outcome: "procedure_found",
              reason: null,
              status: "resolved",
              concept: null,
              procedure: { id: "refund", label: "환불" },
            })),
          },
        });
      }
      default:
        return json(route, 404, { error: { code: "NOT_FOUND", message: call } });
    }
  });
}

test.describe("절차집 보강함", () => {
  test("받지 못한 메시지로 개념을 더하고 승인한 버전으로 다시 분류해 열린 항목을 비워요", async ({ page }) => {
    const state = initialState();
    await mockAuth(page);
    await mockBackend(page, state);
    await page.goto(`/w/${WORKSPACE.slug}/procedure-books/${BOOK_ID}`);
    await expect(page.getByRole("heading", { name: "CS 표준" })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });

    // 탭을 열면 임베딩을 계산하고, 끝나면 비슷한 메시지가 한 묶음이 된다.
    await page.getByRole("tab", { name: "보강함" }).click();
    const group = page.getByTestId("inbox-group-1");
    await expect(group.getByText("2건", { exact: true })).toBeVisible();
    expect(state.embedRequests).toEqual([[2, 1]]);

    await group.getByRole("button", { name: "개념 추가" }).click();
    const card = page.locator("#procedure-book-instance-new-instance");
    const reference = page.getByRole("region", { name: "참고할 고객 메시지" });
    await expect(card).toBeFocused();
    // 새 카드는 목록 끝에 있다. 그 카드로 내려가도 고객 메시지가 함께 보여야 한다.
    await expect(card).toBeInViewport();
    await expect(reference.getByText("세금계산서 발급해 주세요")).toBeInViewport();
    expect(state.items.map((item) => item.status)).toEqual(["reviewing", "reviewing"]);

    // 저장 버튼을 눌러야 저장한다.
    expect(state.revision).toBe(1);
    await page.getByTestId("procedure-book-save").click();
    await expect(page.getByTestId("procedure-book-unsaved")).toBeHidden();
    expect(state.definition.ontology.instances.at(-1)).toMatchObject({ id: "new-instance", label: "" });

    await page.getByRole("tab", { name: "보강함" }).click();
    await expect(page.getByText(/승인하지 않은 변경은 다시 분류에 쓰이지 않아요/)).toBeVisible();
    await group.getByRole("button", { name: "v1 으로 2건 다시 분류" }).click();
    await expect(page.getByText("살펴볼 고객 메시지가 없어요")).toBeVisible();

    await page.getByLabel("상태", { exact: true }).selectOption("resolved");
    await group.getByRole("button", { expanded: false }).click();
    await expect(page.getByTestId("inbox-item-1").getByText("절차 찾음 · 환불 · v1")).toBeVisible();
  });
});
