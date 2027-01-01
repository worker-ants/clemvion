import { expect, test, type Page } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 연결선을 빈 캔버스에 놓는 동작과 키보드 삭제의 실행 취소
 * (CLE-WF-EDGE-UI 「빈 영역에 놓기」 · 「역방향 연결과 다시 잇기」).
 *
 * 끌기를 마치면 브라우저가 click 을 이어서 보낸다. jsdom 은 이 click 을 만들지 않으므로 실제 브라우저에서 본다.
 * mock 응답으로 구성하며 실제 backend 에 연결하지 않는다.
 */

const WORKFLOW_ID = "wf-canvas-drop";

const json = (data: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({ data }),
});

const node = (id: string, label: string, x: number) => ({
  id,
  workflowId: WORKFLOW_ID,
  type: "template",
  category: "presentation",
  label,
  config: {},
  positionX: x,
  positionY: 0,
  isDisabled: false,
  containerId: null,
});

const edge = (source: string, target: string) => ({
  id: `${source}-${target}`,
  workflowId: WORKFLOW_ID,
  sourceNodeId: source,
  sourcePort: "out",
  targetNodeId: target,
  targetPort: "in",
  type: "data",
});

async function openEditor(page: Page) {
  await mockAuth(page);
  await page.route(`**/api/workflows/${WORKFLOW_ID}`, (route) =>
    route.fulfill(
      json({ id: WORKFLOW_ID, name: "Canvas e2e", workspaceId: WORKSPACE.id }),
    ),
  );
  await page.route(`**/api/workflows/${WORKFLOW_ID}/nodes`, (route) =>
    route.fulfill(
      json([node("a", "첫째", 0), node("b", "둘째", 400), node("c", "셋째", 800)]),
    ),
  );
  await page.route(`**/api/workflows/${WORKFLOW_ID}/edges`, (route) =>
    route.fulfill(json([edge("a", "b"), edge("b", "c")])),
  );
  await page.route("**/api/nodes/definitions", (route) =>
    route.fulfill(
      json({
        definitions: [
          {
            metadata: {
              type: "template",
              category: "presentation",
              label: "Template",
              description: "",
              icon: "play",
              color: "#22c55e",
            },
            ports: {
              inputs: [{ id: "in", label: "In", type: "data" }],
              outputs: [{ id: "out", label: "Out", type: "data" }],
            },
            configSchema: { type: "object", properties: {} },
            defaultConfig: {},
          },
        ],
        categories: [],
      }),
    ),
  );
  await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}`);
  await expect(nodeOf(page, "c")).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
  await expect(edges(page)).toHaveCount(2);
}

const nodeOf = (page: Page, id: string) =>
  page.locator(`.react-flow__node[data-id="${id}"]`);
const edges = (page: Page) => page.locator(".react-flow__edge");
/** 팔레트에도 같은 안내 문구의 입력칸이 있어서 캔버스 안에서만 찾는다. */
const nodeSearch = (page: Page) =>
  page.locator("div:has(> .react-flow)").getByRole("textbox");

/** 놓을 빈 자리. 노드 줄에서 한참 아래다. */
async function emptySpot(page: Page) {
  const box = (await nodeOf(page, "b").boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height + 150 };
}

async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 });
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

async function centerOf(page: Page, selector: string) {
  const box = (await page.locator(selector).boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test.describe("캔버스 연결선 놓기와 삭제", () => {
  test("출력 포트에서 끌어 빈 캔버스에 놓으면 노드 검색 창이 남고 고른 노드를 잇는다", async ({
    page,
  }) => {
    await openEditor(page);
    await drag(
      page,
      await centerOf(page, `.react-flow__node[data-id="c"] .react-flow__handle.source`),
      await emptySpot(page),
    );

    await expect(nodeSearch(page)).toBeVisible();
    await nodeSearch(page).press("Enter");
    await expect(page.locator(".react-flow__node")).toHaveCount(4);
    await expect(edges(page)).toHaveCount(3);
  });

  test("연결선 끝을 빈 캔버스에 놓으면 연결선만 지우고 노드 검색 창은 열지 않는다", async ({
    page,
  }) => {
    await openEditor(page);
    await drag(
      page,
      await centerOf(
        page,
        `.react-flow__edge[data-id="b-c"] .react-flow__edgeupdater-target`,
      ),
      await emptySpot(page),
    );

    await expect(edges(page)).toHaveCount(1);
    await expect(nodeSearch(page)).toBeHidden();
  });

  test("Delete 로 지운 노드와 연결선이 실행 취소 한 번에 함께 돌아온다", async ({
    page,
  }) => {
    await openEditor(page);
    await nodeOf(page, "b").click();
    await page.keyboard.press("Delete");
    await expect(page.locator(".react-flow__node")).toHaveCount(2);
    await expect(edges(page)).toHaveCount(0);

    await page.keyboard.press("ControlOrMeta+z");

    await expect(page.locator(".react-flow__node")).toHaveCount(3);
    await expect(edges(page)).toHaveCount(2);
  });
});
