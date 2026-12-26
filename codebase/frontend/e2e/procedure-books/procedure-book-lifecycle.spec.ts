import { expect, test, type Page, type Route } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, USER, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 절차집 목록 → 상세 → YAML 가져오기 → 승인 검증 → 승인 → 버전 이력 (CLE-SOP-BOOK-UI).
 *
 * 백엔드 응답은 상태를 가진 mock 으로 흉내 낸다. 가져오기가 초안 revision 을 올리고, 승인이 버전을 만들어
 * 상세 · 버전 이력 응답이 바뀐다. 응답 shape 은 backend `{ data }` · `{ data, pagination }` 래핑을 따른다.
 */

const BOOK_ID = "11111111-1111-4111-8111-111111111111";
const NOW = "2026-12-11T00:00:00.000Z";
const AUTHOR = { id: USER.id, name: USER.name };

const IMPORTED_DEFINITION = {
  formatVersion: 1,
  ontology: { classes: [{ id: "order", label: "주문", anchorable: true }], instances: [], relations: [], edges: [] },
  procedures: [
    { id: "refund", label: "환불 접수", entry: true, action: { toolId: "refund.create", type: "create" }, next: [] },
  ],
  tools: [{ id: "refund.create", type: "create", access: "write", binding: { service: "cafe24" } }],
  guides: [{ id: "policy", title: "환불 정책", body: "7일 안에 환불해요" }],
};

const WARNING = {
  severity: "warning",
  code: "guide-unused",
  kind: "guide",
  target: "policy",
  message: "어디에서도 쓰지 않는 안내 문서예요",
};

interface State {
  revision: number;
  definition: Record<string, unknown>;
  version: Record<string, unknown> | null;
  approveBodies: unknown[];
  importBodies: unknown[];
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

function detail(state: State) {
  return {
    id: BOOK_ID,
    name: "CS 표준",
    description: "주문 · 배송 문의",
    templateKey: null,
    latestVersion: state.version
      ? {
          version: 1,
          versionId: "ver-1",
          approvedAt: NOW,
          approvedBy: AUTHOR,
          services: ["cafe24"],
          warningCount: 1,
          embeddingModel: "text-embedding-3-small",
          needsReapproval: false,
          usesKnowledgeBase: false,
          workflowLabels: [],
        }
      : null,
    hasUnapprovedChanges: state.version === null,
    createdAt: NOW,
    updatedAt: NOW,
    updatedBy: AUTHOR,
    draft: { revision: state.revision, definition: state.definition },
    embeddingConfigured: true,
  };
}

function check(state: State) {
  const issues = state.revision > 1 ? [WARNING] : [];
  return { ok: true, errorCount: 0, warningCount: issues.length, issues };
}

async function mockProcedureBooks(page: Page, state: State) {
  await page.route(/\/api\/procedure-books(\?|$)/, (route) =>
    json(route, 200, {
      data: [detail(state)],
      pagination: { page: 1, limit: 20, totalItems: 1, totalPages: 1 },
    }),
  );
  await page.route(new RegExp(`/api/procedure-books/${BOOK_ID}(/[^?]*)?(\\?.*)?$`), async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(`/api/procedure-books/${BOOK_ID}`, "");
    const method = request.method();
    if (method === "GET" && path === "") return json(route, 200, { data: detail(state) });
    if (method === "POST" && path === "/check") return json(route, 200, { data: check(state) });
    if (method === "GET" && path === "/usages") {
      return json(route, 200, {
        data: {
          items: [
            { workflowId: "wf-1", workflowName: "주문 응대", nodes: [{ nodeId: "n-1", nodeName: "SOP 에이전트" }] },
          ],
        },
      });
    }
    if (method === "POST" && path === "/import") {
      state.importBodies.push(request.postDataJSON());
      state.revision += 1;
      state.definition = IMPORTED_DEFINITION;
      return json(route, 200, { data: { ...detail(state), check: check(state) } });
    }
    if (method === "POST" && path === "/approve") {
      state.approveBodies.push(request.postDataJSON());
      state.version = {
        version: 1,
        versionId: "ver-1",
        approvedAt: NOW,
        approvedBy: AUTHOR,
        note: "첫 승인",
        services: ["cafe24"],
        warningCount: 1,
        embeddingModel: "text-embedding-3-small",
        definition: state.definition,
        warnings: [WARNING],
      };
      return json(route, 201, { data: state.version });
    }
    if (method === "GET" && path === "/versions") {
      const items = state.version ? [state.version] : [];
      return json(route, 200, {
        data: items,
        pagination: { page: 1, limit: 20, totalItems: items.length, totalPages: items.length ? 1 : 0 },
      });
    }
    if (method === "GET" && path === "/versions/1" && state.version) {
      return json(route, 200, { data: state.version });
    }
    return json(route, 404, { error: { code: "NOT_FOUND", message: `${method} ${path}` } });
  });
}

test.describe("절차집 가져오기 → 검증 → 승인 → 버전 이력", () => {
  test("YAML 을 가져와 검증하고 승인하면 버전 이력에 남아요", async ({ page }) => {
    const state: State = {
      revision: 1,
      definition: { formatVersion: 1, ontology: { classes: [], instances: [], relations: [], edges: [] }, procedures: [], tools: [], guides: [] },
      version: null,
      approveBodies: [],
      importBodies: [],
    };
    await mockAuth(page);
    await mockProcedureBooks(page, state);

    await page.goto(`/w/${WORKSPACE.slug}/procedure-books`);
    await page.getByRole("link", { name: "CS 표준" }).click({ timeout: PAGE_READY_TIMEOUT });
    await expect(page.getByRole("heading", { name: "CS 표준" })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
    await expect(page.getByText("승인 전").first()).toBeVisible();

    // 가져오기: 초안을 통째로 바꾸고 새 revision 의 검증 결과를 싣는다.
    await page.getByRole("button", { name: "가져오기" }).click();
    const importDialog = page.getByRole("dialog");
    await importDialog.getByTestId("yaml-file-input").setInputFiles({
      name: "book.yaml",
      mimeType: "application/yaml",
      buffer: Buffer.from("procedures: []\n"),
    });
    await importDialog.getByRole("button", { name: "가져오기" }).click();
    await expect(importDialog).toBeHidden();
    expect(state.importBodies).toEqual([
      { files: [{ name: "book.yaml", content: "procedures: []\n" }], expectedRevision: 1 },
    ]);
    // 편집자는 편집 폼을 보므로 이름은 입력 칸의 값으로 보인다.
    await expect(
      page.locator('#procedure-book-procedure-refund [data-field-path="label"]').getByRole("textbox"),
    ).toHaveValue("환불 접수");
    await expect(page.getByTestId("check-tab-counts")).toHaveText("오류 0 · 경고 1");

    // 승인 검증 탭: 경고 항목을 누르면 안내 문서 탭의 그 항목으로 옮겨 간다.
    await page.getByRole("tab", { name: /승인 검증/ }).click();
    await page.getByRole("button", { name: /어디에서도 쓰지 않는 안내 문서예요/ }).click();
    await expect(page.getByRole("tab", { name: "안내 문서" })).toHaveAttribute("aria-selected", "true");
    await expect(page.locator("#procedure-book-guide-policy")).toBeFocused();

    // 승인: 남은 경고와 사용처를 확인하고 메모와 함께 승인한다.
    await page.getByRole("button", { name: "승인", exact: true }).click();
    const approveDialog = page.getByRole("dialog");
    await expect(approveDialog.getByText("남은 경고 1개")).toBeVisible();
    await expect(approveDialog.getByText("이 절차집을 쓰는 워크플로우 1개")).toBeVisible();
    await approveDialog.getByLabel("메모").fill("첫 승인");
    await approveDialog.getByRole("button", { name: "승인", exact: true }).click();
    await expect(approveDialog).toBeHidden();
    expect(state.approveBodies).toEqual([{ expectedRevision: 2, note: "첫 승인" }]);
    await expect(page.getByText("v1", { exact: true }).first()).toBeVisible();

    // 버전 이력: 승인한 버전과 메모, 그 버전의 정의를 읽기 전용으로 본다.
    await page.getByRole("tab", { name: "버전 이력" }).click();
    const row = page.getByTestId("version-row-1");
    await expect(row).toContainText("첫 승인");
    await expect(row).toContainText("text-embedding-3-small");
    await row.getByRole("button", { name: "v1" }).click();
    await expect(page.getByTestId("version-view")).toContainText("환불 접수");
  });
});
