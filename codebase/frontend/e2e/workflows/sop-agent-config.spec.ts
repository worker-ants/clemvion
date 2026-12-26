import { expect, test, type Locator, type Page } from "@playwright/test";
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
 * 백엔드 전용 그래프 경고(CLE-WF-WARN 「편집기의 백엔드 전용 경고 표시」, NERV Task CLE-T-HXRXZH):
 * - 편집기를 열 때 그래프 경고 조회로 받은 SOP 경고를 캔버스 노드 배지와 설정 패널 연결 칸에 보인다.
 * - 패널에서 그 연결을 바꾸면 `변경 저장` 전이어도 연결 칸 경고를 숨긴다.
 * - 저장 응답의 `graphWarnings` 로 목록을 바꾼다. AI 에이전트 노드의 도구 예산 경고도 같은 길로 보인다(CLE-T-J89K3F).
 *
 * 지식 저장소 묶음(CLE-NODE-SOP-CONFIG 「설정 화면」, NERV Task CLE-T-DJKTQ3):
 * - 절차집의 최신 승인 버전에 지식 저장소에서 찾는 계약이 있을 때만 보인다.
 * - 저장소를 고르고 임계값을 0 으로 낮춰 저장하면 고른 값이 그대로 저장 요청에 실린다.
 *
 * 워크플로우 묶음(CLE-NODE-SOP-WF 「설정 화면」, NERV Task CLE-T-H04HYM):
 * - 최신 승인 버전에 나오는 이름표마다 칸이 하나씩 보이고, 워크플로우가 하나뿐이어도 저절로 채우지 않는다.
 * - 이름표마다 고른 워크플로우 ID 가 저장 요청에 실린다.
 *
 * mock 응답으로 구성하며 실제 backend 에 연결하지 않는다.
 */

const WORKFLOW_ID = "wf-sop-agent-config";
const TRIGGER_LABEL = "Manual Trigger";
const APPROVED_BOOK = "Cafe24 CS 표준";
const DRAFT_BOOK = "반품 초안";
const KNOWLEDGE_BOOK = "사용법 안내";
const WORKFLOW_BOOK = "교환 접수 응대";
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
      usesKnowledgeBase: false,
      workflowLabels: [],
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
  {
    id: "book-knowledge",
    workspaceId: WORKSPACE.id,
    name: KNOWLEDGE_BOOK,
    description: null,
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
    latestVersion: {
      version: 1,
      versionId: "book-knowledge-v1",
      approvedAt: "2026-12-04T00:00:00.000Z",
      approvedBy: { id: USER.id, name: USER.name },
      services: [],
      warningCount: 0,
      embeddingModel: null,
      needsReapproval: false,
      usesKnowledgeBase: true,
      workflowLabels: [],
    },
  },
  {
    id: "book-workflow",
    workspaceId: WORKSPACE.id,
    name: WORKFLOW_BOOK,
    description: null,
    createdAt: "2026-12-05T00:00:00.000Z",
    updatedAt: "2026-12-05T00:00:00.000Z",
    latestVersion: {
      version: 1,
      versionId: "book-workflow-v1",
      approvedAt: "2026-12-05T00:00:00.000Z",
      approvedBy: { id: USER.id, name: USER.name },
      services: [],
      warningCount: 0,
      embeddingModel: null,
      needsReapproval: false,
      usesKnowledgeBase: false,
      workflowLabels: ["교환 접수", "배송지 변경 가능 확인"],
    },
  },
];

const WORKFLOWS = [
  { id: "wf-address", name: "배송지 확인" },
  { id: "wf-exchange", name: "교환 접수 처리" },
];

const KNOWLEDGE_BASES = [
  { id: "kb-manual", name: "제품 설명서" },
  { id: "kb-policy", name: "운영 정책" },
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

const TRIGGER_NODE = {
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
};

const SOP_NODE_ID = "node-sop-1";
const SOP_NODE_LABEL = "주문 문의 응대";

/** 절차집과 Cafe24 연결을 이미 고르고 저장한 SOP 에이전트 노드. */
const SAVED_SOP_NODE = {
  id: SOP_NODE_ID,
  workflowId: WORKFLOW_ID,
  type: "sop_agent",
  category: "ai",
  label: SOP_NODE_LABEL,
  config: {
    procedureBookId: "book-approved",
    procedureBookName: APPROVED_BOOK,
    connections: { cafe24: CAFE24.id },
    llmConfigId: "",
    model: "",
    maxTransitionsPerTurn: 10,
    maxTurns: 30,
    toolTimeoutSec: 30,
  },
  positionX: 400,
  positionY: 200,
  isDisabled: false,
  containerId: null,
};

const PERMISSION_WARNING = {
  ruleId: "sop_agent:connection-permission",
  severity: "warning",
  nodeId: SOP_NODE_ID,
  message:
    "The cafe24 connection lacks permission for operations the procedure book uses: order_get. Operations without permission aren't called at run time. Add the permission to the integration and reconnect it.",
  params: { service: "cafe24", operations: "order_get" },
};
const PERMISSION_WARNING_KO =
  "cafe24 연결에 절차집이 쓰는 operation 의 권한이 없어요: order_get.";

/**
 * AI 에이전트 노드의 도구 예산 경고. 편집기는 규칙 ID 와 노드 ID 만 보고 배지에 싣는다. 이 화면에 있는 노드가 SOP 에이전트
 * 하나라 그 노드에 붙여 확인한다.
 */
const BUDGET_WARNING = {
  ruleId: "ai_agent:tool-payload-budget",
  severity: "warning",
  nodeId: SOP_NODE_ID,
  message: "Tool definitions exceed the payload budget.",
  params: {
    node: SOP_NODE_LABEL,
    bytes: 148590,
    budget: 262144,
    toolCount: 161,
    toolCountMax: 128,
  },
};
const BUDGET_WARNING_KO =
  "148590 bytes, 도구 161개로 기준(262144 bytes 또는 도구 128개)을 넘어요";

async function mockEditor(
  page: Page,
  options: { nodes?: unknown[]; graphWarnings?: unknown[] } = {},
) {
  const nodes = options.nodes ?? [TRIGGER_NODE];
  const graphWarnings = options.graphWarnings ?? [];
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
    route.fulfill(json(nodes)),
  );
  // 편집기를 열 때 한 번 부른다. 로컬 평가와 겹치는 규칙은 편집기가 걸러 낸다.
  await page.route(`**/api/workflows/${WORKFLOW_ID}/graph-warnings`, (route) =>
    route.fulfill(
      json({
        results: graphWarnings,
        hasError: false,
        hasWarning: graphWarnings.length > 0,
      }),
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
  await page.route(/\/api\/workflows(\?|$)/, (route) =>
    route.fulfill(paged(WORKFLOWS)),
  );
  await page.route(/\/api\/knowledge-bases(\?|$)/, (route) =>
    route.fulfill(paged(KNOWLEDGE_BASES)),
  );
  await page.route(/\/api\/model-configs(\?|$)/, (route) =>
    route.fulfill(paged([])),
  );
}

/**
 * 노드의 그래프 경고 배지에 마우스를 올려 툴팁 문구를 본다.
 *
 * 캔버스는 처음에 배율 1 로 그려진 뒤 화면 맞춤으로 옮겨진다. 그 전에 마우스를 올리면 배지가 자리를 떠나 툴팁이 열리지
 * 않으므로 툴팁이 보일 때까지 다시 올린다.
 */
async function expectBadgeTooltip(
  page: Page,
  badge: Locator,
  text: string,
): Promise<Locator> {
  const tooltip = page.getByRole("tooltip");
  await expect(async () => {
    await page.mouse.move(0, 0);
    await badge.hover();
    await expect(tooltip).toContainText(text, { timeout: 2_000 });
  }).toPass({ timeout: 15_000 });
  return tooltip;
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

test.describe("SOP 에이전트 노드의 백엔드 전용 그래프 경고", () => {
  test("편집기를 열면 저장된 설정의 권한 부족 경고를 캔버스 배지와 연결 칸에 보인다", async ({
    page,
  }) => {
    await mockAuth(page);
    await mockEditor(page, {
      nodes: [TRIGGER_NODE, SAVED_SOP_NODE],
      graphWarnings: [
        PERMISSION_WARNING,
        BUDGET_WARNING,
        // 캔버스가 스스로 판정하는 규칙은 조회 결과에서 받지 않는다.
        {
          ruleId: "graph:unescapable-cycle",
          severity: "warning",
          nodeId: SOP_NODE_ID,
          message: "Local rule from the query.",
        },
      ],
    });

    await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}`);
    const node = page
      .locator(".react-flow__node")
      .filter({ hasText: SOP_NODE_LABEL });
    await expect(node).toHaveCount(1, { timeout: PAGE_READY_TIMEOUT });

    // 캔버스 노드에 노란 그래프 경고 배지가 붙고 툴팁에 한국어 문구가 보인다.
    const badge = node.getByTestId("graph-warning-badge");
    await expect(badge).toHaveAttribute("data-severity", "warning");
    const tooltip = await expectBadgeTooltip(
      page,
      badge,
      PERMISSION_WARNING_KO,
    );
    await expect(tooltip).toContainText(BUDGET_WARNING_KO);
    await expect(tooltip).not.toContainText("순환");
    // 백엔드 경고는 저장을 막지 않는다. 바꾼 것이 없어 저장 버튼은 꺼져 있고 title 도 없다.
    await expect(
      page.getByRole("button", { name: "저장", exact: true }),
    ).not.toHaveAttribute("title", /.+/);

    // 설정 패널의 Cafe24 연결 칸 아래에 같은 경고가 보인다.
    await node.click();
    const cafe24Select = page.getByLabel("Cafe24 연결");
    await expect(cafe24Select).toHaveValue(CAFE24.id);
    const panelWarning = page.getByTestId("sop-connection-permission-cafe24");
    await expect(panelWarning).toContainText(PERMISSION_WARNING_KO);

    // 연결을 바꾸면 `변경 저장` 전이어도 숨기고, 되돌리면 다시 보인다.
    await cafe24Select.selectOption("");
    await expect(panelWarning).toHaveCount(0);
    await cafe24Select.selectOption(CAFE24.id);
    await expect(panelWarning).toBeVisible();
  });

  test("저장 응답의 graphWarnings 로 경고를 바꾸고, 설정을 바꾼 노드의 경고는 숨긴다", async ({
    page,
  }) => {
    await mockAuth(page);
    await mockEditor(page, { nodes: [TRIGGER_NODE, SAVED_SOP_NODE] });
    let saveCount = 0;
    await page.route(`**/api/workflows/${WORKFLOW_ID}/save`, (route) => {
      saveCount += 1;
      return route.fulfill(
        json({
          workflow: { id: WORKFLOW_ID, name: "SOP agent config e2e" },
          nodes: [],
          edges: [],
          // 첫 저장은 권한 부족을 판정하고 두 번째 저장은 경고가 없다.
          graphWarnings:
            saveCount === 1 ? [PERMISSION_WARNING, BUDGET_WARNING] : [],
        }),
      );
    });

    await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}`);
    const node = page
      .locator(".react-flow__node")
      .filter({ hasText: SOP_NODE_LABEL });
    await expect(node).toHaveCount(1, { timeout: PAGE_READY_TIMEOUT });
    const badge = node.getByTestId("graph-warning-badge");
    await expect(badge).toHaveCount(0);

    // 한도를 고쳐 적용하고 워크플로를 저장하면 응답의 경고가 배지로 보인다.
    await node.click();
    const maxTurns = page.getByRole("spinbutton", {
      name: "최대 턴",
      exact: true,
    });
    await maxTurns.fill("20");
    await page.getByRole("button", { name: "변경 저장" }).click();
    const saveButton = page.getByRole("button", { name: "저장", exact: true });
    await saveButton.click();
    await expect(badge).toHaveAttribute("data-severity", "warning");
    await expect(
      page.getByTestId("sop-connection-permission-cafe24"),
    ).toBeVisible();

    // 열린 설정 패널이 배지를 가린다. 노드가 없는 왼쪽 위를 눌러 패널을 닫고 배지의 툴팁을 본다.
    await page
      .locator(".react-flow__pane")
      .click({ position: { x: 200, y: 60 } });
    await expect(maxTurns).toHaveCount(0);
    await badge.hover();
    await expect(page.getByRole("tooltip")).toContainText(BUDGET_WARNING_KO);

    // 그 노드의 설정을 다시 바꿔 적용하면 저장하기 전에도 경고를 숨긴다.
    await node.click();
    await maxTurns.fill("25");
    await page.getByRole("button", { name: "변경 저장" }).click();
    await expect(badge).toHaveCount(0);
    await expect(
      page.getByTestId("sop-connection-permission-cafe24"),
    ).toHaveCount(0);

    // 다음 저장 응답에 경고가 없으면 목록이 비어 그대로 숨어 있다.
    await saveButton.click();
    await expect.poll(() => saveCount).toBe(2);
    await expect(badge).toHaveCount(0);
  });
});

test.describe("SOP 에이전트 노드의 지식 저장소 묶음", () => {
  test("지식 저장소에서 찾는 절차집을 고르면 저장소 칸이 보이고 고른 저장소와 임계값을 저장한다", async ({
    page,
  }) => {
    await mockAuth(page);
    await mockEditor(page, {
      nodes: [TRIGGER_NODE, SAVED_SOP_NODE],
      graphWarnings: [
        {
          ruleId: "sop_agent:knowledge-base-missing",
          severity: "warning",
          nodeId: SOP_NODE_ID,
          message: "Select a knowledge base for this node to search.",
        },
      ],
    });
    let savedConfig: Record<string, unknown> | undefined;
    await page.route(`**/api/workflows/${WORKFLOW_ID}/save`, (route) => {
      const body = route.request().postDataJSON() as {
        nodes: { id: string; config: Record<string, unknown> }[];
      };
      savedConfig = body.nodes.find((n) => n.id === SOP_NODE_ID)?.config;
      return route.fulfill(
        json({
          workflow: { id: WORKFLOW_ID, name: "SOP agent config e2e" },
          nodes: [],
          edges: [],
          graphWarnings: [],
        }),
      );
    });

    await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}`);
    const node = page
      .locator(".react-flow__node")
      .filter({ hasText: SOP_NODE_LABEL });
    await expect(node).toHaveCount(1, { timeout: PAGE_READY_TIMEOUT });
    const badge = node.getByTestId("graph-warning-badge");
    await expectBadgeTooltip(
      page,
      badge,
      "이 노드가 찾아볼 지식 저장소를 골라 주세요.",
    );

    // 지식 저장소를 쓰지 않는 절차집에서는 묶음이 보이지 않는다.
    await node.click();
    const bookSelect = page.getByRole("combobox", {
      name: "절차집",
      exact: true,
    });
    await expect(bookSelect).toHaveValue("book-approved");
    const kbSelect = page.getByRole("combobox", {
      name: "지식 저장소",
      exact: true,
    });
    await expect(kbSelect).toHaveCount(0);

    await bookSelect.selectOption({ label: KNOWLEDGE_BOOK });
    await expect(kbSelect).toHaveValue("");
    await kbSelect.selectOption({ label: "제품 설명서" });
    const threshold = page.getByRole("spinbutton", {
      name: "유사도 임계값",
      exact: true,
    });
    await expect(threshold).toHaveValue("0.7");
    await threshold.fill("0");

    await page.getByRole("button", { name: "변경 저장" }).click();
    await expect(badge).toHaveCount(0);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect.poll(() => savedConfig).toMatchObject({
      procedureBookId: "book-knowledge",
      knowledgeBaseId: "kb-manual",
      ragThreshold: 0,
    });
  });
});

test.describe("SOP 에이전트 노드의 워크플로우 묶음", () => {
  test("이름표마다 부를 워크플로우를 고르고 고른 ID 를 저장한다", async ({
    page,
  }) => {
    await mockAuth(page);
    await mockEditor(page, {
      nodes: [TRIGGER_NODE, SAVED_SOP_NODE],
      graphWarnings: [
        {
          ruleId: "sop_agent:workflow-missing",
          severity: "warning",
          nodeId: SOP_NODE_ID,
          message: 'Select a workflow for "교환 접수".',
          params: { workflow: "교환 접수" },
        },
      ],
    });
    let savedConfig: Record<string, unknown> | undefined;
    await page.route(`**/api/workflows/${WORKFLOW_ID}/save`, (route) => {
      const body = route.request().postDataJSON() as {
        nodes: { id: string; config: Record<string, unknown> }[];
      };
      savedConfig = body.nodes.find((n) => n.id === SOP_NODE_ID)?.config;
      return route.fulfill(
        json({
          workflow: { id: WORKFLOW_ID, name: "SOP agent config e2e" },
          nodes: [],
          edges: [],
          graphWarnings: [],
        }),
      );
    });

    await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}`);
    const node = page
      .locator(".react-flow__node")
      .filter({ hasText: SOP_NODE_LABEL });
    await expect(node).toHaveCount(1, { timeout: PAGE_READY_TIMEOUT });
    const badge = node.getByTestId("graph-warning-badge");
    await expectBadgeTooltip(
      page,
      badge,
      "「교환 접수」에 연결할 워크플로우를 골라 주세요.",
    );

    // 이름표가 없는 절차집에서는 묶음이 보이지 않는다.
    await node.click();
    const bookSelect = page.getByRole("combobox", {
      name: "절차집",
      exact: true,
    });
    await expect(bookSelect).toHaveValue("book-approved");
    const exchange = page.getByRole("combobox", {
      name: "교환 접수",
      exact: true,
    });
    const address = page.getByRole("combobox", {
      name: "배송지 변경 가능 확인",
      exact: true,
    });
    await expect(exchange).toHaveCount(0);

    await bookSelect.selectOption({ label: WORKFLOW_BOOK });
    await expect(exchange).toHaveValue("");
    await expect(address).toHaveValue("");
    await exchange.selectOption({ label: "교환 접수 처리" });
    await address.selectOption({ label: "배송지 확인" });

    await page.getByRole("button", { name: "변경 저장" }).click();
    await expect(badge).toHaveCount(0);
    await page.getByRole("button", { name: "저장", exact: true }).click();
    await expect
      .poll(() => savedConfig)
      .toMatchObject({
        procedureBookId: "book-workflow",
        workflows: {
          "교환 접수": "wf-exchange",
          "배송지 변경 가능 확인": "wf-address",
        },
      });
  });
});
