import { expect, test, type Page } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 워크플로우를 열면 모든 노드가 보이도록 화면을 맞춘다(CLE-WF-EDITOR-CANVAS 「뷰포트」).
 *
 * 느린 브라우저의 순서를 만든다. 캔버스 초기화가 화면 맞춤을 예약하고, 다음 프레임이 오고, 노드 크기를 재는
 * `ResizeObserver` 가 마지막에 답한다. 그 프레임에 노드 하나만 스스로 크기를 알리면 첫 노드에만 맞춰져 나머지가
 * 화면 밖에 남는다. mock 응답으로 구성하며 실제 backend 에 연결하지 않는다.
 */

const WORKFLOW_ID = "wf-initial-fit";
const NODE_IDS = ["node-trigger-1", "node-template-1", "node-template-2"];
/** 캔버스 초기화(타이머 1ms)보다 넉넉히 늦다. */
const FRAME_DELAY_MS = 50;
/** 늦춘 프레임보다 넉넉히 늦고 테스트가 길어지지 않을 만큼 짧다. */
const RESIZE_DELAY_MS = 300;
/** 확대 배율이 소수라 다 보이는 노드도 비율이 1 에 조금 못 미친다. */
const FULLY_VISIBLE = 0.99;

const json = (data: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({ data }),
});

const node = (id: string, index: number) => ({
  id,
  workflowId: WORKFLOW_ID,
  type: index === 0 ? "manual_trigger" : "template",
  category: index === 0 ? "trigger" : "presentation",
  label: index === 0 ? "수동 트리거" : `안내 ${index}`,
  config: {},
  positionX: index * 500,
  positionY: index * 120,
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

async function mockEditor(page: Page) {
  await page.route(`**/api/workflows/${WORKFLOW_ID}`, (route) =>
    route.fulfill(
      json({ id: WORKFLOW_ID, name: "Initial fit e2e", workspaceId: WORKSPACE.id }),
    ),
  );
  await page.route(`**/api/workflows/${WORKFLOW_ID}/nodes`, (route) =>
    route.fulfill(json(NODE_IDS.map(node))),
  );
  await page.route(`**/api/workflows/${WORKFLOW_ID}/edges`, (route) =>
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

test("노드 크기를 재는 일이 늦어도 처음 화면에 모든 노드가 들어온다", async ({
  page,
}) => {
  await page.addInitScript(({ frame, resize }) => {
    const requestFrame = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) =>
      document.querySelector(".react-flow__node")
        ? requestFrame(() => {
            setTimeout(() => callback(performance.now()), frame);
          })
        : requestFrame(callback);
    const Original = window.ResizeObserver;
    window.ResizeObserver = class extends Original {
      constructor(callback: ResizeObserverCallback) {
        super((entries, observer) => {
          const forNodes = entries.some((entry) =>
            entry.target.classList.contains("react-flow__node"),
          );
          if (forNodes) setTimeout(() => callback(entries, observer), resize);
          else callback(entries, observer);
        });
      }
    };
  }, { frame: FRAME_DELAY_MS, resize: RESIZE_DELAY_MS });
  await mockAuth(page);
  await mockEditor(page);

  await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}`);
  await expect(page.locator(".react-flow__node")).toHaveCount(NODE_IDS.length, {
    timeout: PAGE_READY_TIMEOUT,
  });

  for (const id of NODE_IDS) {
    await expect(
      page.locator(`.react-flow__node[data-id="${id}"]`),
    ).toBeInViewport({ ratio: FULLY_VISIBLE });
  }
});
