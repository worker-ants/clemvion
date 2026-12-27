import { expect, test, type Page, type Route } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, USER, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 절차집 상세의 「그래프」 탭(CLE-SOP-BOOK-UI-GRAPH, REQ-SOPBOOK-041~046).
 *
 * 절차와 개념 체계를 그래프로 그리고, 노드를 고르면 옆 패널의 폼으로 고친다. 노드를 끌어 이어 간선을
 * 더하고, 간선 · 노드를 지우고, 노드를 더한다. 고친 내용은 폼 탭과 같은 편집 상태라 저장하면 PATCH 로 간다.
 * 백엔드 응답은 상태를 가진 mock 이다.
 */

const BOOK_ID = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-12-14T00:00:00.000Z";
const AUTHOR = { id: USER.id, name: USER.name };

type Definition = {
  formatVersion: number;
  ontology: Record<string, Record<string, unknown>[]>;
  procedures: Record<string, unknown>[];
  tools: Record<string, unknown>[];
  guides: Record<string, unknown>[];
};

/**
 * base → exchange(다음 절차), refund 는 base 를 상속해 exchange 를 물려받고, exchange 는 정의에 없는 lost 로 간다.
 * cancel 은 아무 데도 잇지 않은 진입 절차다. refund 는 관계 간선 handles 로 클래스 order 를 가리킨다.
 */
function graphDefinition(): Definition {
  return {
    formatVersion: 1,
    ontology: {
      classes: [{ id: "order", label: "주문" }],
      instances: [{ id: "vip", classId: "order", label: "VIP 주문" }],
      relations: [{ name: "handles" }],
      edges: [{ from: "refund", name: "handles", to: "order" }],
    },
    procedures: [
      { id: "base", label: "공통", next: ["exchange"] },
      { id: "refund", label: "환불 접수", entry: true, extends: "base" },
      { id: "exchange", label: "교환", next: ["lost"] },
      { id: "cancel", label: "취소", entry: true },
    ],
    tools: [],
    guides: [],
  };
}

interface State {
  revision: number;
  definition: Definition;
  patchBodies: { definition: Definition; expectedRevision: number }[];
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

function detail(state: State) {
  return {
    id: BOOK_ID,
    name: "그래프 절차집",
    description: null,
    templateKey: null,
    latestVersion: null,
    hasUnapprovedChanges: true,
    createdAt: NOW,
    updatedAt: NOW,
    updatedBy: AUTHOR,
    draft: { revision: state.revision, definition: state.definition },
    embeddingConfigured: true,
  };
}

const EMPTY_CHECK = { ok: true, errorCount: 0, warningCount: 0, issues: [] };

async function mockProcedureBook(page: Page, state: State) {
  await page.route(new RegExp(`/api/procedure-books/${BOOK_ID}(/[^?]*)?(\\?.*)?$`), async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(`/api/procedure-books/${BOOK_ID}`, "");
    const method = request.method();
    if (method === "GET" && path === "") return json(route, 200, { data: detail(state) });
    if (method === "POST" && path === "/check") return json(route, 200, { data: EMPTY_CHECK });
    if (method === "PATCH" && path === "") {
      const body = request.postDataJSON() as State["patchBodies"][number];
      state.patchBodies.push(body);
      state.revision += 1;
      state.definition = body.definition;
      return json(route, 200, { data: { ...detail(state), check: EMPTY_CHECK } });
    }
    if (method === "GET" && path === "/usages") return json(route, 200, { data: { items: [] } });
    if (method === "GET" && path === "/versions") {
      return json(route, 200, { data: [], pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 } });
    }
    return json(route, 404, { error: { code: "NOT_FOUND", message: `${method} ${path}` } });
  });
}

async function openGraph(page: Page, state: State, role?: string) {
  await mockAuth(page, role ? { role } : {});
  await mockProcedureBook(page, state);
  await page.goto(`/w/${WORKSPACE.slug}/procedure-books/${BOOK_ID}`);
  await expect(page.getByRole("heading", { name: "그래프 절차집" })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
  await page.getByRole("tab", { name: "그래프" }).click();
  await expect(page.getByTestId("definition-graph")).toBeVisible();
}

const graphNode = (page: Page, key: string) => page.locator(`.react-flow__node[data-id="${key}"]`);
const graphEdge = (page: Page, key: string) => page.locator(`.react-flow__edge[data-id="${key}"]`);
const panel = (page: Page) => page.getByTestId("graph-panel");

/**
 * 그래프를 화면 가운데로 옮긴다. `page.mouse` 는 화면 좌표를 쓰고 스크롤하지 않는다. 저장하지 않은 변경 안내처럼 그래프 위에
 * 줄이 더해지면 노드가 화면 밖으로 밀리므로 좌표를 읽기 전에 부른다.
 */
async function showGraph(page: Page) {
  await page.locator(".react-flow").evaluate((canvas) => canvas.scrollIntoView({ block: "center" }));
}

/** 간선 경로의 가운데 점을 누른다. 곡선이라 상자 가운데가 선 위에 있지 않다. */
async function clickEdge(page: Page, key: string) {
  await showGraph(page);
  const point = await graphEdge(page, key)
    .locator("path.react-flow__edge-path")
    .evaluate((path: SVGPathElement) => {
      const middle = path.getPointAtLength(path.getTotalLength() / 2);
      const matrix = path.getScreenCTM();
      if (!matrix) throw new Error("no screen matrix");
      return {
        x: middle.x * matrix.a + middle.y * matrix.c + matrix.e,
        y: middle.x * matrix.b + middle.y * matrix.d + matrix.f,
      };
    });
  await page.mouse.click(point.x, point.y);
}

/** 노드를 세로로 끌어 옮긴다. */
async function dragNode(page: Page, key: string, dy: number) {
  await showGraph(page);
  const box = await graphNode(page, key).boundingBox();
  if (!box) throw new Error("node not on screen");
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy, { steps: 12 });
  await page.mouse.up();
}

/** 노드의 시작 연결점에서 다른 노드의 몸통까지 끌어 놓는다. */
async function dragConnect(page: Page, from: string, to: string) {
  await showGraph(page);
  const handle = graphNode(page, from).locator(".react-flow__handle.source");
  const start = await handle.boundingBox();
  const end = await graphNode(page, to).boundingBox();
  if (!start || !end) throw new Error("node not on screen");
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  await page.mouse.move(end.x + end.width / 2, end.y + end.height / 2, { steps: 12 });
  await page.mouse.up();
}

test.describe("절차집 그래프 탭", () => {
  test("절차와 개념 체계를 그리고 고른 노드를 옆 패널 폼으로 고치면 폼 탭과 저장에 같이 반영돼요", async ({ page }) => {
    const state: State = { revision: 1, definition: graphDefinition(), patchBodies: [] };
    await openGraph(page, state);

    // 노드 넷 종류와 간선 다섯 개(물려받은 다음 절차 포함)를 그린다.
    for (const key of ["procedure:0", "procedure:3", "class:0", "instance:0", "missing:lost"]) {
      await expect(graphNode(page, key)).toBeVisible();
    }
    await expect(graphNode(page, "missing:lost")).toContainText("없는 항목");
    for (const key of ["next:0:0", "inherited:1:0", "extends:1", "next:2:0", "relation:0"]) {
      await expect(graphEdge(page, key)).toHaveCount(1);
    }
    await expect(page.getByTestId("graph-legend")).toContainText("물려받은 다음 절차");
    // React Flow 의 `@layer xyflow` 규칙이 Tailwind preflight 를 이긴다(globals.css 의 레이어 순서).
    // 순서가 뒤집히면 preflight 의 `margin: 0` 이 이겨 범례 패널이 가장자리에 붙는다.
    await expect(page.locator(".react-flow__panel.bottom.right")).toHaveCSS("margin-top", "15px");

    // refund 를 고르면 요약에 상속 사슬과 물려받은 다음 절차가 보인다.
    await graphNode(page, "procedure:1").click();
    await expect(panel(page)).toContainText("상속 사슬");
    await expect(panel(page)).toContainText("base 에 적은 목록");

    // 옆 패널 폼에서 고치면 그래프와 「절차」 탭에 같이 보인다.
    const label = panel(page).locator('[data-testid="graph-panel-form"] [data-field-path="label"]').getByRole("textbox");
    await label.fill("환불 요청");
    await expect(graphNode(page, "procedure:1")).toContainText("환불 요청");
    await expect(page.getByTestId("procedure-book-unsaved")).toBeVisible();
    await page.getByRole("tab", { name: "절차", exact: true }).click();
    await expect(
      page.locator('#procedure-book-procedure-refund [data-field-path="label"]').getByRole("textbox"),
    ).toHaveValue("환불 요청");

    await page.getByTestId("procedure-book-save").click();
    await expect(page.getByTestId("procedure-book-unsaved")).toBeHidden();
    expect(state.patchBodies).toHaveLength(1);
    expect(state.patchBodies[0].definition.procedures[1].label).toBe("환불 요청");
  });

  test("노드를 끌어 이어 다음 절차를 더하고 간선을 지우면 정의가 그대로 바뀌어요", async ({ page }) => {
    const state: State = { revision: 1, definition: graphDefinition(), patchBodies: [] };
    await openGraph(page, state);

    // 물려받은 간선은 지울 수 없고 목록을 적은 조상을 안내한다. 자동 배치에서는 refund · exchange · base 가 한 줄이라
    // refund → exchange 가 refund → base(상속)와 겹친다. exchange 를 위로 끌어 두 선을 떼어 놓고 누른다.
    await dragNode(page, "procedure:2", -180);
    await clickEdge(page, "inherited:1:0");
    await expect(panel(page)).toContainText("base 에게 물려받은 다음 절차예요");
    await expect(panel(page).getByRole("button", { name: "간선 지우기" })).toHaveCount(0);

    // cancel 의 연결점을 base 몸통에 놓으면 간선 종류를 고르는 메뉴가 열린다.
    await dragConnect(page, "procedure:3", "procedure:0");
    const menu = page.getByTestId("graph-connect-menu");
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem", { name: /^상속/ })).toBeEnabled();
    await menu.getByRole("menuitem", { name: /^다음 절차/ }).click();
    await expect(menu).toBeHidden();
    await expect(graphEdge(page, "next:3:0")).toHaveCount(1);

    // 이미 이어진 쌍을 다시 끌면 그 종류는 고를 수 없고 다른 종류는 고를 수 있다.
    await dragConnect(page, "procedure:3", "procedure:0");
    const existing = menu.getByRole("menuitem", { name: /^다음 절차/ });
    await expect(existing).toBeDisabled();
    await expect(existing).toContainText("이미 있어요");
    await expect(menu.getByRole("menuitem", { name: /^상속/ })).toBeEnabled();
    await menu.getByRole("button", { name: "취소" }).click();
    await expect(menu).toBeHidden();

    // exchange → lost 간선을 고르고 지우면 없는 항목 노드도 사라진다.
    await clickEdge(page, "next:2:0");
    await expect(panel(page)).toContainText("next[0]");
    await panel(page).getByRole("button", { name: "간선 지우기" }).click();
    await expect(graphEdge(page, "next:2:0")).toHaveCount(0);
    await expect(graphNode(page, "missing:lost")).toHaveCount(0);

    await page.getByTestId("procedure-book-save").click();
    await expect(page.getByTestId("procedure-book-unsaved")).toBeHidden();
    const saved = state.patchBodies[0].definition.procedures;
    expect(saved[3].next).toEqual(["base"]);
    expect(saved[2].next).toBeUndefined();
  });

  test("노드를 더하면 그 노드를 고르고 노드를 지우면 가리키는 필드 수를 알리고 확인을 받아요", async ({ page }) => {
    const state: State = { revision: 1, definition: graphDefinition(), patchBodies: [] };
    await openGraph(page, state);

    await page.getByRole("button", { name: "노드 더하기" }).click();
    await page.getByRole("menuitem", { name: "절차" }).click();
    await expect(graphNode(page, "procedure:4")).toBeVisible();
    await expect(graphNode(page, "procedure:4").getByTestId("graph-node-procedure:4")).toHaveClass(/ring-2/);
    await expect(
      panel(page).locator('[data-testid="graph-panel-form"] [data-field-path="id"]').getByRole("textbox"),
    ).toHaveValue("new-procedure");

    // base 를 지우면 refund.extends 하나가 가리키던 값으로 남는다.
    await graphNode(page, "procedure:0").click();
    await page.keyboard.press("Delete");
    await expect(page.getByText("노드를 지울까요?")).toBeVisible();
    await expect(page.getByText(/필드 1개는 그대로 남고/)).toBeVisible();
    await page.getByTestId("confirm-modal-confirm-btn").click();
    await expect(graphNode(page, "missing:base")).toBeVisible();
    // 8 = 클래스 1 + 인스턴스 1 + 절차 4(base 를 지우고 방금 더한 절차가 들어옴) + 없는 항목 2(lost · base).
    await expect(page.locator(".react-flow__node")).toHaveCount(8);

    await page.getByTestId("procedure-book-save").click();
    await expect(page.getByTestId("procedure-book-unsaved")).toBeHidden();
    const saved = state.patchBodies[0].definition.procedures;
    expect(saved.map((procedure) => procedure.id)).not.toContain("base");
    expect(saved.find((procedure) => procedure.id === "refund")?.extends).toBe("base");
  });

  test("「탭에서 열기」는 그 항목을 폼 탭에서 열어요", async ({ page }) => {
    const state: State = { revision: 1, definition: graphDefinition(), patchBodies: [] };
    await openGraph(page, state);

    await graphNode(page, "procedure:2").click();
    await panel(page).getByRole("button", { name: "탭에서 열기" }).click();
    await expect(page.getByRole("tab", { name: "절차", exact: true })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#procedure-book-procedure-exchange")).toBeFocused();
  });

  test("뷰어는 그래프를 읽기 전용으로 봐요", async ({ page }) => {
    const state: State = { revision: 1, definition: graphDefinition(), patchBodies: [] };
    await openGraph(page, state, "viewer");

    await expect(page.getByRole("button", { name: "노드 더하기" })).toHaveCount(0);
    await expect(page.locator(".react-flow__handle.connectable")).toHaveCount(0);
    await graphNode(page, "procedure:1").click();
    await expect(panel(page)).toContainText("읽기 전용");
    await expect(panel(page).getByRole("textbox")).toHaveCount(0);
    await expect(panel(page).getByRole("button", { name: "노드 지우기" })).toHaveCount(0);
  });
});
