import { expect, test, type Locator, type Page } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 저장이 거부되면 이유를 토스트로 보이고 「노드 보기」가 캔버스를 그 노드로 옮긴다
 * (CLE-WF-EDITOR 「저장이 거부되거나 실패할 때」, REQ-EDITOR-060 ~ 064).
 *
 * 이유 문구의 종류와 줄이는 규칙은 단위 테스트(`save-failure.test.ts`)가 본다. 여기서는 실제 토스트와 실제 캔버스가
 * 있어야 보이는 것만 본다. 저장 중에 다른 워크플로우를 연 뒤의 저장과 실패 알림(REQ-EDITOR-063 · 064)도 본다. mock 응답으로 구성하며 실제 backend 에 연결하지 않는다.
 */

const WORKFLOW_ID = "wf-save-failure";
const TRIGGER_ID = "node-trigger-1";
const FAR_NODE_ID = "node-far-1";
const FAR_NODE_LABEL = "주문 안내";

const json = (data: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify(status === 200 ? { data } : data),
});

const node = (
  id: string,
  type: string,
  category: string,
  label: string,
  position: { x: number; y: number },
) => ({
  id,
  workflowId: WORKFLOW_ID,
  type,
  category,
  label,
  config: {},
  positionX: position.x,
  positionY: position.y,
  isDisabled: false,
  containerId: null,
});

const definition = (type: string, category: string, label: string) => ({
  metadata: {
    type,
    category,
    label,
    description: "",
    icon: "play",
    color: "#22c55e",
  },
  ports: {
    inputs:
      category === "trigger" ? [] : [{ id: "in", label: "In", type: "data" }],
    outputs: [{ id: "out", label: "Out", type: "data" }],
  },
  configSchema: { type: "object", properties: {} },
  defaultConfig: {},
});

/** 두 노드를 아주 멀리 두어 처음 화면 맞춤이 최소 배율에 걸리고 둘 다 화면 밖에 남게 한다. */
async function mockEditor(
  page: Page,
  workflowId = WORKFLOW_ID,
  name = "Save failure e2e",
) {
  await page.route(`**/api/workflows/${workflowId}`, (route) =>
    route.fulfill(
      json({
        id: workflowId,
        name,
        workspaceId: WORKSPACE.id,
      }),
    ),
  );
  await page.route(`**/api/workflows/${workflowId}/nodes`, (route) =>
    route.fulfill(
      json([
        node(TRIGGER_ID, "manual_trigger", "trigger", "수동 트리거", {
          x: 0,
          y: 0,
        }),
        node(FAR_NODE_ID, "template", "presentation", FAR_NODE_LABEL, {
          x: 12_000,
          y: 8_000,
        }),
      ]),
    ),
  );
  await page.route(`**/api/workflows/${workflowId}/edges`, (route) =>
    route.fulfill(json([])),
  );
  await page.route("**/api/nodes/definitions", (route) =>
    route.fulfill(
      json({
        definitions: [
          definition("manual_trigger", "trigger", "Manual Trigger"),
          definition("template", "presentation", "Template"),
        ],
        categories: [],
      }),
    ),
  );
}

const rejection = {
  error: {
    code: "VALIDATION_ERROR",
    message: "Input validation failed",
    details: [
      {
        field: "nodes[1].config.integrationId",
        message: "Integration not found",
        code: "INVALID_FIELD",
      },
      {
        field: "nodes[1].containerId",
        message: "Container node not found in this canvas",
        code: "INVALID_FIELD",
      },
    ],
  },
};

const toast = (page: Page) =>
  page
    .locator("[data-sonner-toast]")
    .filter({ hasText: "저장하지 못했어요" });

test.describe("저장 실패 토스트", () => {
  test("거부된 이유를 보이고 「노드 보기」로 그 노드에 가며 다음 저장이 성공하면 닫힌다", async ({
    page,
  }) => {
    await mockAuth(page);
    await mockEditor(page);
    let saves = 0;
    await page.route(`**/api/workflows/${WORKFLOW_ID}/save`, (route) => {
      saves += 1;
      return route.fulfill(saves === 1 ? json(rejection, 400) : json({}));
    });

    await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}`);
    const saveButton = page.getByRole("button", { name: "저장", exact: true });
    await expect(saveButton).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
    const farNode = page.locator(`.react-flow__node[data-id="${FAR_NODE_ID}"]`);
    await expect(farNode).toBeAttached();
    await expect(farNode).not.toBeInViewport();

    await saveButton.click();
    await expect(toast(page)).toContainText(
      "주문 안내: 쓸 수 없는 통합이에요. 통합을 다시 골라 주세요. (integrationId)",
    );
    await expect(toast(page)).toContainText(
      "주문 안내: 이 노드가 들어 있던 컨테이너 노드가 캔버스에 없어요.",
    );

    await toast(page).getByRole("button", { name: "노드 보기" }).click();
    await expect(farNode).toBeInViewport({ ratio: 1 });
    await expect(farNode).toHaveClass(/\bselected\b/);
    // 설정 패널이 열려 좁아진 캔버스의 가운데에 온다(패널에 가리지 않는다).
    const centerX = async (locator: Locator) => {
      const box = await locator.boundingBox();
      return box ? box.x + box.width / 2 : Number.NaN;
    };
    const canvas = page.locator(".react-flow");
    await expect
      .poll(async () =>
        Math.abs((await centerX(farNode)) - (await centerX(canvas))),
      )
      .toBeLessThan(5);
    // 설정 패널이 그 노드로 열리고, 옮긴 뒤에도 이유는 남아 있다.
    await expect(page.locator(`input[value="${FAR_NODE_LABEL}"]`)).toBeVisible();
    await expect(toast(page)).toBeVisible();

    // 저절로 닫히지 않는 토스트가 저장 버튼을 가리면 여기서 눌리지 않는다.
    await saveButton.click();
    await expect.poll(() => saves).toBe(2);
    await expect(toast(page)).toHaveCount(0);
  });

  test("실행 직전 저장이 실패하면 실행하지 않고 이유를 보인다", async ({
    page,
  }) => {
    await mockAuth(page);
    await mockEditor(page);
    await page.route(`**/api/workflows/${WORKFLOW_ID}/save`, (route) =>
      route.abort(),
    );
    let executions = 0;
    await page.route(`**/api/workflows/${WORKFLOW_ID}/execute`, (route) => {
      executions += 1;
      return route.fulfill(json({ executionId: "exec-1" }));
    });

    await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}`);
    const runButton = page.getByRole("button", { name: "실행", exact: true });
    await expect(runButton).toBeEnabled({ timeout: PAGE_READY_TIMEOUT });
    await runButton.click();

    await expect(toast(page)).toContainText(
      "서버에 연결하지 못했어요. 인터넷 연결을 확인하고 다시 저장해 주세요.",
    );
    await expect(
      toast(page).getByRole("button", { name: "노드 보기" }),
    ).toHaveCount(0);
    expect(executions).toBe(0);
  });

  test("저장하는 사이 다른 워크플로우를 열면 그 워크플로우를 바로 저장할 수 있고 앞 저장의 실패는 이름으로 알린다", async ({
    page,
  }) => {
    const OTHER_ID = "wf-save-other";
    await mockAuth(page);
    await mockEditor(page, WORKFLOW_ID, "주문 처리");
    await mockEditor(page, OTHER_ID, "재고 확인");
    await page.route(/\/api\/workflows(\?|$)/, (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          data: [
            {
              id: OTHER_ID,
              name: "재고 확인",
              description: null,
              isActive: true,
              tags: [],
              folderId: null,
              settings: {},
              workspaceId: WORKSPACE.id,
              createdAt: "2026-01-01T00:00:00.000Z",
              updatedAt: "2026-01-01T00:00:00.000Z",
              ownership: "mine",
            },
          ],
          pagination: { page: 1, limit: 10, totalItems: 1, totalPages: 1 },
        }),
      }),
    );
    // 앞 워크플로우의 저장은 아래에서 놓아 줄 때까지 답하지 않는다.
    let failFirst = () => {};
    const held = new Promise<void>((resolve) => {
      failFirst = resolve;
    });
    await page.route(`**/api/workflows/${WORKFLOW_ID}/save`, async (route) => {
      await held;
      await route.fulfill(json(rejection, 400));
    });
    let otherSaves = 0;
    await page.route(`**/api/workflows/${OTHER_ID}/save`, (route) => {
      otherSaves += 1;
      return route.fulfill(json({}));
    });

    await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}`);
    const saveButton = page.getByRole("button", { name: "저장", exact: true });
    await expect(saveButton).toBeEnabled({ timeout: PAGE_READY_TIMEOUT });
    await saveButton.click();
    await expect(page.getByText("저장 중...")).toBeVisible();

    // 새로 고침 없이 목록을 거쳐 옮긴다. 새로 고치면 스토어가 비어서 이 상황이 생기지 않는다.
    await page.getByRole("button", { name: "뒤로" }).click();
    await page.getByText("재고 확인").click({ timeout: PAGE_READY_TIMEOUT });
    await page.waitForURL(`**/workflows/${OTHER_ID}`);
    await expect(page.locator('input[value="재고 확인"]')).toBeVisible({
      timeout: PAGE_READY_TIMEOUT,
    });
    await expect(page.getByText("저장 중...")).toHaveCount(0);
    await saveButton.click();
    await expect.poll(() => otherSaves).toBe(1);

    failFirst();
    const named = page
      .locator("[data-sonner-toast]")
      .filter({ hasText: "「주문 처리」 워크플로우를 저장하지 못했어요" });
    await expect(named).toContainText("주문 안내: 쓸 수 없는 통합이에요.");
    await expect(named.getByRole("button", { name: "노드 보기" })).toHaveCount(0);
    await expect(named.getByRole("button", { name: "닫기" })).toBeVisible();
  });
});
