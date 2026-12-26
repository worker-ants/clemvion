import { expect, test, type Route } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, USER, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 절차집 목록 → 새 절차집 → 템플릿으로 만들기 → 상세 (CLE-SOP-BOOK-UI 「목록」 · 「템플릿」).
 *
 * 기본 템플릿 목록(`GET /api/procedure-book-templates`) · 공유 템플릿 목록(`GET /api/shared-procedure-book-templates`)과
 * 만들기(`POST /api/procedure-books`) 응답은 mock 이다. 공유 템플릿이 없어서 하나뿐인 기본 템플릿이 미리 골라진다.
 * 만들기 요청에 고른 템플릿 키가 실리고, 만든 절차집은 승인 전 초안으로 열린다.
 */

const BOOK_ID = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-12-12T00:00:00.000Z";
const AUTHOR = { id: USER.id, name: USER.name };
const TEMPLATE = { key: "cafe24-cs-standard", name: "Cafe24 쇼핑몰 CS 표준 절차집", services: ["cafe24"] };

const TEMPLATE_DEFINITION = {
  formatVersion: 1,
  ontology: { classes: [{ id: "order", label: "주문", anchorable: true }], instances: [], relations: [], edges: [] },
  procedures: [
    { id: "model.order.cancel", label: "주문 취소 요청", entry: true, action: { toolId: "orders.cancel", type: "create" }, next: [] },
  ],
  tools: [{ id: "orders.cancel", type: "create", access: "write", binding: { service: "cafe24" } }],
  guides: [],
};

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

function detail() {
  return {
    id: BOOK_ID,
    name: "우리 쇼핑몰 CS",
    description: null,
    templateKey: TEMPLATE.key,
    sharedTemplate: null,
    latestVersion: null,
    hasUnapprovedChanges: true,
    createdAt: NOW,
    updatedAt: NOW,
    updatedBy: AUTHOR,
    draft: { revision: 1, definition: TEMPLATE_DEFINITION },
    embeddingConfigured: true,
  };
}

test.describe("템플릿으로 절차집 만들기", () => {
  test("템플릿을 고르면 그 키로 만들고 승인 전 초안이 열려요", async ({ page }) => {
    const createBodies: unknown[] = [];
    let templateRequests = 0;
    await mockAuth(page);
    await page.route(/\/api\/procedure-book-templates(\?|$)/, (route) => {
      templateRequests += 1;
      return json(route, 200, { data: { items: [TEMPLATE] } });
    });
    await page.route(/\/api\/shared-procedure-book-templates(\?|$)/, (route) =>
      json(route, 200, { data: { items: [] } }),
    );
    await page.route(/\/api\/procedure-books(\?|$)/, (route) => {
      if (route.request().method() === "POST") {
        createBodies.push(route.request().postDataJSON());
        return json(route, 201, { data: { ...detail(), check: { ok: true, errorCount: 0, warningCount: 0, issues: [] } } });
      }
      return json(route, 200, { data: [], pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 } });
    });
    await page.route(new RegExp(`/api/procedure-books/${BOOK_ID}(/[^?]*)?(\\?.*)?$`), (route) => {
      const path = new URL(route.request().url()).pathname.replace(`/api/procedure-books/${BOOK_ID}`, "");
      if (route.request().method() === "GET" && path === "") return json(route, 200, { data: detail() });
      if (route.request().method() === "POST" && path === "/check") {
        return json(route, 200, { data: { ok: true, errorCount: 0, warningCount: 0, issues: [] } });
      }
      if (path === "/usages") return json(route, 200, { data: { items: [] } });
      if (path === "/versions") {
        return json(route, 200, { data: [], pagination: { page: 1, limit: 20, totalItems: 0, totalPages: 0 } });
      }
      return json(route, 404, { error: { code: "NOT_FOUND", message: path } });
    });

    await page.goto(`/w/${WORKSPACE.slug}/procedure-books`);
    await page.getByRole("button", { name: "새 절차집" }).click({ timeout: PAGE_READY_TIMEOUT });
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel("이름").fill("우리 쇼핑몰 CS");
    expect(templateRequests).toBe(0);

    await dialog.getByRole("radio", { name: /^템플릿/ }).check();
    const option = dialog.getByRole("radio", { name: /Cafe24 쇼핑몰 CS 표준 절차집/ });
    await expect(option).toBeChecked();
    await expect(dialog.getByText("쓰는 서비스: cafe24")).toBeVisible();
    await expect(dialog.getByText(/mall\.read_order · mall\.write_order · mall\.read_product/)).toBeVisible();

    await dialog.getByRole("button", { name: "만들기" }).click();
    await expect(dialog).toBeHidden();
    expect(createBodies).toEqual([{ name: "우리 쇼핑몰 CS", templateKey: TEMPLATE.key }]);

    await expect(page).toHaveURL(new RegExp(`/procedure-books/${BOOK_ID}$`));
    await expect(page.getByRole("heading", { name: "우리 쇼핑몰 CS" })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
    await expect(page.getByText("승인 전").first()).toBeVisible();
    await expect(
      page.locator('#procedure-book-procedure-model\\.order\\.cancel [data-field-path="label"]').getByRole("textbox"),
    ).toHaveValue("주문 취소 요청");
  });
});
