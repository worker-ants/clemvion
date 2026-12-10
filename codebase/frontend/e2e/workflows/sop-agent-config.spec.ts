import { expect, test, type Page } from "@playwright/test";
import {
  mockAuth,
  PAGE_READY_TIMEOUT,
  USER,
  WORKSPACE,
} from "../helpers/mock-auth";

/**
 * e2e: 노드 팔레트에서 SOP 에이전트 노드를 더하고 설정 패널에서 절차집을 고른다
 * (CLE-NODE-SOP-CONFIG 「설정 화면」, NERV Task CLE-T-JYXQTF).
 *
 * - 절차집을 고르기 전에는 캔버스에 미설정 경고가 보인다(REQ-SOPNODE-009).
 * - 절차집을 고르면 경고가 사라지고 요약에 절차집 이름이 보인다.
 * - 연결 묶음에는 최신 승인 버전이 쓰는 서비스만 보이고, 쓸 수 있는 통합이 하나뿐이면 채운다.
 * - 승인된 버전이 없는 절차집은 연결 대신 승인 안내를 보인다.
 *
 * mock 응답으로 구성하며 실제 backend 에 연결하지 않는다.
 */

const WORKFLOW_ID = "wf-sop-agent-config";
const TRIGGER_LABEL = "Manual Trigger";
const APPROVED_BOOK = "Cafe24 CS 표준";
const DRAFT_BOOK = "반품 초안";
const CAFE24_INTEGRATION = "우리 쇼핑몰";

const json = (data: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({ data }),
});

const paged = (items: unknown[]) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({
    data: items,
    pagination: {
      page: 1,
      limit: 100,
      totalItems: items.length,
      totalPages: 1,
    },
  }),
});

const BOOKS = [
  {
    id: "book-approved",
    workspaceId: WORKSPACE.id,
    name: APPROVED_BOOK,
    description: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-02T00:00:00.000Z",
    latestVersion: {
      version: 3,
      versionId: "book-approved-v3",
      approvedAt: "2026-12-02T00:00:00.000Z",
      approvedBy: { id: USER.id, name: USER.name },
      services: ["cafe24"],
      warningCount: 0,
      embeddingModel: null,
      needsReapproval: false,
    },
  },
  {
    id: "book-draft",
    workspaceId: WORKSPACE.id,
    name: DRAFT_BOOK,
    description: null,
    createdAt: "2026-12-03T00:00:00.000Z",
    updatedAt: "2026-12-03T00:00:00.000Z",
    latestVersion: null,
  },
];

const CAFE24 = {
  id: "int-cafe24",
  workspaceId: WORKSPACE.id,
  name: CAFE24_INTEGRATION,
  serviceType: "cafe24",
  authType: "oauth2",
  status: "connected",
  // 조직 통합이라 작성자와 상관없이 이 워크플로에서 고를 수 있다.
  scope: "organization",
  credentials: { mall_id: "acme" },
  meta: {},
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const DEFINITIONS = [
  {
    metadata: {
      type: "manual_trigger",
      category: "trigger",
      label: TRIGGER_LABEL,
      description: "",
      icon: "play",
      color: "#22c55e",
    },
    ports: { inputs: [], outputs: [{ id: "out", label: "Out", type: "data" }] },
    configSchema: { type: "object", properties: {} },
    defaultConfig: {},
  },
  {
    // 백엔드 `nodes/ai/sop-agent/sop-agent.schema.ts` 의 메타데이터와 같은 요약 · 경고를 쓴다.
    metadata: {
      type: "sop_agent",
      category: "ai",
      label: "SOP Agent",
      description: "Handles requests by your approved procedures",
      icon: "ListChecks",
      color: "#10B981",
      summaryTemplate: {
        template: "{{procedureBookName|fallback:procedureBookId}} · {{model}}",
        warnWhen: "!procedureBookName",
      },
      warningRules: [
        {
          id: "sop_agent:no-procedure-book",
          when: "!procedureBookId",
          message: "Procedure book must be selected.",
        },
      ],
    },
    ports: {
      inputs: [{ id: "in", label: "Input", type: "data" }],
      outputs: [
        { id: "completed", label: "Completed", type: "system" },
        { id: "handoff", label: "Handoff", type: "system" },
        { id: "user_ended", label: "User Ended", type: "system" },
        { id: "max_turns", label: "Max Turns", type: "system" },
        { id: "error", label: "Error", type: "error" },
      ],
    },
    configSchema: { type: "object", properties: {} },
    defaultConfig: {
      procedureBookId: "",
      connections: {},
      llmConfigId: "",
      model: "",
      maxTransitionsPerTurn: 10,
      maxTurns: 30,
      toolTimeoutSec: 30,
    },
  },
];

const CATEGORIES = [
  { id: "trigger", label: "Trigger", icon: "zap", color: "#22c55e", order: 1 },
  { id: "ai", label: "AI", icon: "sparkles", color: "#10B981", order: 2 },
];

async function mockEditor(page: Page) {
  await page.route(`**/api/workflows/${WORKFLOW_ID}`, (route) =>
    route.fulfill(
      json({
        id: WORKFLOW_ID,
        name: "SOP agent config e2e",
        workspaceId: WORKSPACE.id,
        createdBy: USER.id,
      }),
    ),
  );
  await page.route(`**/api/workflows/${WORKFLOW_ID}/nodes`, (route) =>
    route.fulfill(
      json([
        {
          id: "node-trigger-1",
          workflowId: WORKFLOW_ID,
          type: "manual_trigger",
          category: "trigger",
          label: TRIGGER_LABEL,
          config: {},
          positionX: 100,
          positionY: 200,
          isDisabled: false,
          containerId: null,
        },
      ]),
    ),
  );
  await page.route(`**/api/workflows/${WORKFLOW_ID}/edges`, (route) =>
    route.fulfill(json([])),
  );
  await page.route("**/api/nodes/definitions", (route) =>
    route.fulfill(json({ definitions: DEFINITIONS, categories: CATEGORIES })),
  );
  await page.route(/\/api\/procedure-books(\?|$)/, (route) =>
    route.fulfill(paged(BOOKS)),
  );
  // 서비스 유형마다 따로 묻는다. Cafe24 통합만 하나 있다.
  await page.route(/\/api\/integrations(\?|$)/, (route) => {
    const serviceType = new URL(route.request().url()).searchParams.get(
      "serviceType",
    );
    return route.fulfill(paged(serviceType === "cafe24" ? [CAFE24] : []));
  });
  await page.route(/\/api\/model-configs(\?|$)/, (route) =>
    route.fulfill(paged([])),
  );
}

test.describe("SOP 에이전트 노드 설정 패널", () => {
  test("팔레트로 더한 노드에서 절차집을 고르면 경고가 사라지고 연결이 채워진다", async ({
    page,
  }) => {
    await mockAuth(page);
    await mockEditor(page);

    await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}`);
    await expect(page.getByText(TRIGGER_LABEL).first()).toBeVisible({
      timeout: PAGE_READY_TIMEOUT,
    });

    // 팔레트 항목 옆 도움말은 노드를 더하지 않고 노드 선택 질문을 보인다.
    await page.getByRole("button", { name: "SOP 에이전트 도움말" }).click();
    await expect(page.getByText("어느 노드로 시작할까요?")).toBeVisible();
    await page.keyboard.press("Escape");

    // 항목을 누르면 캔버스 가운데에 노드가 생기고 절차집 미설정 경고가 보인다.
    // 노드 경고는 머리의 경고 아이콘으로 보이고 문구는 아이콘 툴팁에 있다.
    await page
      .getByRole("button", { name: "SOP 에이전트", exact: true })
      .click();
    const node = page
      .locator(".react-flow__node")
      .filter({ hasText: "SOP 에이전트" });
    await expect(node).toHaveCount(1);
    const warningIcon = node.getByRole("img", { name: "warning", exact: true });
    await expect(warningIcon).toBeVisible();
    await warningIcon.hover();
    await expect(page.getByRole("tooltip")).toContainText(
      "절차집을 선택해야 합니다.",
    );

    await node.click();
    // 필수 표시(*)가 라벨 글자에 들어가므로 접근 가능한 이름으로 찾는다.
    const bookSelect = page.getByRole("combobox", {
      name: "절차집",
      exact: true,
    });
    await expect(bookSelect).toBeVisible();
    await expect(
      page.getByText("절차집을 고르면 필요한 연결이 보여요"),
    ).toBeVisible();
    await expect(
      bookSelect.locator("option", { hasText: APPROVED_BOOK }),
    ).toHaveCount(1);

    // 승인된 버전이 없는 절차집은 연결 대신 승인 안내를 보인다.
    await bookSelect.selectOption({ label: DRAFT_BOOK });
    await expect(page.getByText("아직 승인된 버전이 없어요")).toBeVisible();
    await expect(
      page.getByText("절차집을 승인하면 필요한 연결이 보여요"),
    ).toBeVisible();

    // 승인된 절차집을 고르면 Cafe24 연결 칸만 보이고 하나뿐인 통합이 채워진다.
    await bookSelect.selectOption({ label: APPROVED_BOOK });
    await expect(page.getByText(/최신 승인 버전 v3 · /)).toBeVisible();
    const cafe24Select = page.getByLabel("Cafe24 연결");
    await expect(cafe24Select).toHaveValue(CAFE24.id);
    await expect(page.getByLabel("HTTP 연결")).toHaveCount(0);
    await expect(page.getByLabel("MakeShop 연결")).toHaveCount(0);

    // 패널 설정을 저장하면 캔버스의 미설정 경고가 사라지고 요약에 절차집 이름이 보인다.
    await page.getByRole("button", { name: "변경 저장" }).click();
    await expect(warningIcon).toHaveCount(0);
    await expect(
      node.getByText(new RegExp(`^${APPROVED_BOOK} · `)),
    ).toBeVisible();
  });
});
