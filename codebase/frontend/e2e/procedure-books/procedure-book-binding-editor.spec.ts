import { expect, test, type Page, type Route } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, USER, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 도구 탭의 바인딩 편집기로 operation 을 고르고 입력 · 소유자 확인을 매핑해 저장하면 승인 검증의 바인딩
 * 오류가 사라진다 (CLE-SOP-BOOK-UI 「바인딩 편집기」).
 *
 * operation 목록은 노드 정의 API 의 Cafe24 부가 정보에서 온다. 백엔드 응답은 상태를 가진 mock 이고, 검증은
 * 저장한 바인딩이 기대 바인딩과 같아질 때까지 고정된 오류를 돌려준다(편집기 배선만 본다. 서버 규칙은 backend 테스트가 본다).
 */

const BOOK_ID = "33333333-3333-4333-8333-333333333333";
const NOW = "2026-12-12T00:00:00.000Z";
const AUTHOR = { id: USER.id, name: USER.name };
const RETURN_TOOL = "returns.request";

type Tool = Record<string, unknown> & { id: string; binding?: Record<string, unknown> };
type Definition = {
  formatVersion: number;
  ontology: Record<string, unknown[]>;
  procedures: Record<string, unknown>[];
  tools: Tool[];
  guides: Record<string, unknown>[];
};

function initialDefinition(): Definition {
  return {
    formatVersion: 1,
    ontology: { classes: [{ id: "order", label: "주문", properties: ["member_id"] }], instances: [], relations: [], edges: [] },
    procedures: [{ id: "return", label: "반품 접수", entry: true, action: { toolId: RETURN_TOOL, type: "create" } }],
    tools: [
      {
        id: RETURN_TOOL,
        type: "create",
        access: "owner",
        owner: { class: "order", via: "member_id" },
        input: { 주문번호: { kind: "string" }, 품목코드: { kind: "string" } },
        output: {},
        binding: { service: "cafe24" },
      },
      {
        id: "orders.get",
        type: "read",
        access: "owner",
        owner: { class: "order", via: "member_id" },
        input: { 주문번호: { kind: "string" } },
        output: { 상태: { kind: "string" } },
        binding: {
          service: "cafe24",
          operation: "order_get",
          params: { order_id: "$input.주문번호" },
          output: { 상태: "order.order_status" },
          owner: { path: "order.member_id" },
        },
      },
    ],
    guides: [],
  };
}

const OPERATION_FIELDS = {
  returnrequests_create: [
    { name: "order_id", type: "string", location: "body", required: true },
    { name: "items", type: "array", location: "body", required: true },
    { name: "reason", type: "string", location: "body", required: false },
  ],
  order_get: [{ name: "order_id", type: "string", location: "path", required: true }],
} as const;

/** 노드 정의 API 응답. 바인딩 편집기는 Cafe24 노드의 operation 부가 정보만 읽는다. */
const NODE_DEFINITIONS = {
  definitions: [
    {
      metadata: { type: "cafe24", category: "integration", label: "Cafe24", description: "", icon: "ShoppingBag", color: "#F97316" },
      ports: { inputs: [], outputs: [] },
      configSchema: { type: "object", properties: {} },
      defaultConfig: {},
      extras: {
        operationsByResource: {
          order: [
            {
              status: "supported",
              id: "returnrequests_create",
              labelKey: "cafe24.e2e.returnrequests_create",
              description: "반품 요청 만들기",
              scope: "write",
              effect: "write",
              paginated: false,
              requiredFields: ["order_id", "items"],
              fields: OPERATION_FIELDS.returnrequests_create,
            },
            {
              status: "supported",
              id: "order_get",
              labelKey: "cafe24.e2e.order_get",
              description: "주문 조회",
              scope: "read",
              effect: "read",
              paginated: false,
              requiredFields: ["order_id"],
              fields: OPERATION_FIELDS.order_get,
              responseFields: ["order", "order.order_status", "order.member_id"],
            },
          ],
        },
        plannedByResource: {},
      },
    },
  ],
  categories: [],
};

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
    name: "반품 절차",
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

/** 편집을 마친 반품 계약의 바인딩. 이 값으로 저장되면 검증 오류가 없다. */
const EXPECTED_BINDING = {
  service: "cafe24",
  operation: "returnrequests_create",
  params: { order_id: "$input.주문번호", items: [{ order_item_code: "$input.품목코드", quantity: 1 }] },
  owner: { check: "orders.get", params: { 주문번호: "$input.주문번호" } },
};

/**
 * 서버 바인딩 검사의 응답을 흉내 낸다. 규칙은 다시 구현하지 않고(규칙은 backend `procedure-book-check-bindings.spec.ts` 가
 * 본다), 저장된 바인딩이 EXPECTED_BINDING 과 같아질 때까지 고정된 오류 목록을 돌려준다. 이 e2e 는 편집기가 그 바인딩을
 * 만들고 오류가 칸 아래에 붙었다가 사라지는 배선만 본다.
 */
function check(definition: Definition) {
  const tool = definition.tools.find((item) => item.id === RETURN_TOOL);
  if (JSON.stringify(sortKeys(tool?.binding)) === JSON.stringify(sortKeys(EXPECTED_BINDING))) {
    return { ok: true, errorCount: 0, warningCount: 0, issues: [] };
  }
  const issue = (path: string, message: string) => ({ severity: "error", code: "binding-test", kind: "tool", target: RETURN_TOOL, path, message });
  const issues = [
    issue("binding.operation", "operation 이 없습니다"),
    issue("binding.owner", "상태를 바꾸는 소유자 확인 계약은 owner.check 로 사전 조회해야 합니다"),
  ];
  return { ok: false, errorCount: issues.length, warningCount: 0, issues };
}

/** 키 순서와 상관없이 비교하려고 객체 키를 정렬한다. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => [key, sortKeys(item)]),
    );
  }
  return value;
}

async function mockBackend(page: Page, state: State) {
  await page.route("**/api/nodes/definitions", (route) => json(route, 200, { data: NODE_DEFINITIONS }));
  await page.route(new RegExp(`/api/procedure-books/${BOOK_ID}(/[^?]*)?(\\?.*)?$`), async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(`/api/procedure-books/${BOOK_ID}`, "");
    const method = request.method();
    if (method === "GET" && path === "") return json(route, 200, { data: detail(state) });
    if (method === "POST" && path === "/check") {
      const body = request.postDataJSON() as { definition?: Definition } | null;
      return json(route, 200, { data: check(body?.definition ?? state.definition) });
    }
    if (method === "PATCH" && path === "") {
      const body = request.postDataJSON() as State["patchBodies"][number];
      state.patchBodies.push(body);
      state.revision += 1;
      state.definition = body.definition;
      return json(route, 200, { data: { ...detail(state), check: check(state.definition) } });
    }
    if (method === "GET" && path === "/usages") return json(route, 200, { data: { items: [] } });
    if (method === "GET" && path === "/versions") {
      return json(route, 200, { data: [], pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 } });
    }
    return json(route, 404, { error: { code: "NOT_FOUND", message: `${method} ${path}` } });
  });
}

const returnTool = (page: Page) => page.locator(`[id="procedure-book-tool-${encodeURIComponent(RETURN_TOOL)}"]`);
const field = (page: Page, path: string) => returnTool(page).locator(`[data-field-path="${path}"]`);

test.describe("절차집 바인딩 편집기", () => {
  test("operation 을 고르고 입력 · 소유자 확인을 매핑해 저장하면 바인딩 오류가 사라져요", async ({ page }) => {
    const state: State = { revision: 1, definition: initialDefinition(), patchBodies: [] };
    await mockAuth(page);
    await mockBackend(page, state);
    await page.goto(`/w/${WORKSPACE.slug}/procedure-books/${BOOK_ID}`);
    await expect(page.getByRole("heading", { name: "반품 절차" })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
    await expect(page.getByTestId("check-tab-counts")).toHaveText("오류 2 · 경고 0");

    // 승인 검증 항목을 누르면 도구 탭의 operation 칸으로 옮겨 가고 오류가 그 칸 아래에도 보인다.
    await page.getByRole("tab", { name: /승인 검증/ }).click();
    await page.getByRole("button", { name: /operation 이 없습니다/ }).click();
    await expect(page.getByRole("tab", { name: "도구" })).toHaveAttribute("aria-selected", "true");
    await expect(field(page, "binding.operation")).toBeFocused();
    await expect(field(page, "binding.operation")).toContainText("operation 이 없습니다");

    // 검색어로 줄여 반품 요청 operation 을 고른다. 부수효과가 있다고 표시하고 매핑 표를 만든다.
    await field(page, "binding.operation").getByRole("searchbox").fill("반품");
    await field(page, "binding.operation").getByRole("combobox").selectOption("returnrequests_create");
    await expect(field(page, "binding.operation")).toContainText("부수효과 있음");
    await expect(field(page, "binding.params.order_id")).toContainText("필수");

    await returnTool(page).getByLabel("order_id 에 넣을 값").selectOption({ label: "계약 입력 · 주문번호" });
    await field(page, "binding.params.items")
      .getByRole("textbox")
      .fill('[{ "order_item_code": "$input.품목코드", "quantity": 1 }]');

    // 쓰기 계약은 사전 조회로만 소유자를 확인한다. 고른 조회 계약의 입력을 같은 이름의 계약 입력으로 채운다.
    await expect(field(page, "binding.owner")).toContainText("owner.check 로 사전 조회해야 합니다");
    const methods = field(page, "binding.owner").getByLabel("확인 방법");
    await expect(methods.locator("option")).toHaveText(["(고르지 않음)", "사전 조회"]);
    await methods.selectOption({ label: "사전 조회" });
    await field(page, "binding.owner.check").getByRole("combobox").selectOption("orders.get");

    await page.getByTestId("procedure-book-save").click();
    await expect(page.getByTestId("check-tab-counts")).toHaveText("오류 0 · 경고 0");
    await expect(page.getByTestId("procedure-book-unsaved")).toBeHidden();

    expect(state.patchBodies).toHaveLength(1);
    const saved = state.patchBodies[0].definition.tools.find((tool) => tool.id === RETURN_TOOL);
    expect(saved?.binding).toEqual(EXPECTED_BINDING);
  });
});
