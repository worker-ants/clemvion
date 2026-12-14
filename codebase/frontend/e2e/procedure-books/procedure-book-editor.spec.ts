import { readFile } from "node:fs/promises";
import { expect, test, type Page, type Route } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, USER, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 절차집 정의를 폼으로 고쳐 저장하면 승인 검증 오류가 사라지고, 다른 곳에서 먼저 저장했으면
 * 저장 충돌 대화상자로 알린다. 대화상자에서 내 변경을 YAML 로 내려받을 수 있고, 저장이 실패하면 고친
 * 내용을 그대로 둔다 (CLE-SOP-BOOK-UI 「상세」 · 「ID 필드 드롭다운」).
 *
 * 백엔드 응답은 상태를 가진 mock 이다. PATCH 는 expectedRevision 이 지금 revision 과 같을 때만 초안을
 * 바꾸고 revision 을 올린다. `failPatch` 가 켜져 있으면 500 을 낸다. 검증은 실행 도구가 없는 계약을
 * 가리키면 오류 하나를 낸다.
 */

const BOOK_ID = "22222222-2222-4222-8222-222222222222";
const NOW = "2026-12-11T00:00:00.000Z";
const AUTHOR = { id: USER.id, name: USER.name };

type Definition = {
  formatVersion: number;
  ontology: Record<string, unknown[]>;
  procedures: Record<string, unknown>[];
  tools: Record<string, unknown>[];
  guides: Record<string, unknown>[];
};

/** 실행 도구가 지워진 계약(`refund.make`)을 가리키는 초안. 승인 검증이 오류로 알린다. */
function brokenDefinition(): Definition {
  return {
    formatVersion: 1,
    ontology: { classes: [{ id: "order", label: "주문" }], instances: [], relations: [], edges: [] },
    procedures: [
      { id: "refund", label: "환불 접수", entry: true, action: { toolId: "refund.make", type: "create" } },
    ],
    tools: [{ id: "refund.create", type: "create", binding: { service: "cafe24" } }],
    guides: [],
  };
}

interface State {
  revision: number;
  definition: Definition;
  patchBodies: { definition: Definition; expectedRevision: number }[];
  /** 켜져 있으면 PATCH 가 500 으로 실패한다. */
  failPatch?: boolean;
}

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });

function detail(state: State) {
  return {
    id: BOOK_ID,
    name: "CS 표준",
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

function check(definition: Definition) {
  const tools = new Set(definition.tools.map((tool) => tool.id));
  const issues = definition.procedures.flatMap((procedure) => {
    const action = procedure.action as { toolId?: string } | undefined;
    return action?.toolId && !tools.has(action.toolId)
      ? [
          {
            severity: "error",
            code: "unknown-tool",
            kind: "procedure",
            target: procedure.id,
            path: "action.toolId",
            message: "없는 계약을 가리켜요",
          },
        ]
      : [];
  });
  return { ok: issues.length === 0, errorCount: issues.length, warningCount: 0, issues };
}

async function mockProcedureBook(page: Page, state: State) {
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
      if (state.failPatch) return json(route, 500, { error: { code: "INTERNAL_ERROR", message: "boom" } });
      if (body.expectedRevision !== state.revision) {
        return json(route, 409, {
          error: {
            code: "PROCEDURE_BOOK_REVISION_CONFLICT",
            message: "conflict",
            details: { currentRevision: state.revision },
          },
        });
      }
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

async function openBook(page: Page, state: State) {
  await mockAuth(page);
  await mockProcedureBook(page, state);
  await page.goto(`/w/${WORKSPACE.slug}/procedure-books/${BOOK_ID}`);
  await expect(page.getByRole("heading", { name: "CS 표준" })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
}

const refundField = (page: Page, path: string) =>
  page.locator(`#procedure-book-procedure-refund [data-field-path="${path}"]`);

test.describe("절차집 폼 편집 · 저장", () => {
  test("검증 오류가 가리키는 칸을 드롭다운으로 고쳐 저장하면 오류가 사라져요", async ({ page }) => {
    const state: State = { revision: 1, definition: brokenDefinition(), patchBodies: [] };
    await openBook(page, state);
    await expect(page.getByTestId("check-tab-counts")).toHaveText("오류 1 · 경고 0");

    // 승인 검증 항목을 누르면 절차 탭의 그 칸으로 옮겨 간다. 지워진 계약은 「목록에 없음」으로 남아 있다.
    await page.getByRole("tab", { name: /승인 검증/ }).click();
    await page.getByRole("button", { name: /없는 계약을 가리켜요/ }).click();
    await expect(page.getByRole("tab", { name: "절차" })).toHaveAttribute("aria-selected", "true");
    await expect(refundField(page, "action.toolId")).toBeFocused();
    const contract = refundField(page, "action.toolId").getByRole("combobox");
    await expect(contract.locator("option:checked")).toHaveText("refund.make (목록에 없음)");

    await contract.selectOption("refund.create");
    await expect(page.getByTestId("procedure-book-unsaved")).toBeVisible();
    await page.getByTestId("procedure-book-save").click();

    await expect(page.getByTestId("check-tab-counts")).toHaveText("오류 0 · 경고 0");
    await expect(page.getByTestId("procedure-book-unsaved")).toBeHidden();
    expect(state.patchBodies).toHaveLength(1);
    expect(state.patchBodies[0].expectedRevision).toBe(1);
    expect(state.patchBodies[0].definition.procedures[0].action).toEqual({ toolId: "refund.create", type: "create" });
  });

  test("다른 곳에서 먼저 저장했으면 충돌 대화상자로 알리고 다시 불러오면 최신 초안을 보여요", async ({ page }) => {
    const state: State = { revision: 1, definition: brokenDefinition(), patchBodies: [] };
    await openBook(page, state);

    await refundField(page, "label").getByRole("textbox").fill("환불 요청");
    // 그사이 다른 사람이 초안을 저장했다.
    state.revision = 2;
    state.definition = { ...brokenDefinition(), procedures: [{ ...brokenDefinition().procedures[0], label: "환불" }] };
    await page.getByTestId("procedure-book-save").click();

    const dialog = page.getByRole("dialog", { name: "다른 곳에서 초안을 먼저 저장했어요" });
    await expect(dialog).toBeVisible();
    expect(state.patchBodies.map((body) => body.expectedRevision)).toEqual([1]);
    await dialog.getByRole("button", { name: "다시 불러오기" }).click();

    await expect(dialog).toBeHidden();
    await expect(refundField(page, "label").getByRole("textbox")).toHaveValue("환불");
    await expect(page.getByTestId("procedure-book-unsaved")).toBeHidden();
  });

  test("충돌 대화상자에서 내 변경을 YAML 로 내려받으면 고친 내용이 파일에 담기고 편집은 그대로예요", async ({ page }) => {
    const state: State = { revision: 1, definition: brokenDefinition(), patchBodies: [] };
    await openBook(page, state);

    await refundField(page, "label").getByRole("textbox").fill("환불 요청");
    state.revision = 2;
    await page.getByTestId("procedure-book-save").click();

    const dialog = page.getByRole("dialog", { name: "다른 곳에서 초안을 먼저 저장했어요" });
    await expect(dialog).toBeVisible();
    const downloading = page.waitForEvent("download");
    await dialog.getByRole("button", { name: "내 변경 내려받기" }).click();
    const download = await downloading;

    expect(download.suggestedFilename()).toBe("CS 표준-unsaved.yaml");
    const yaml = await readFile(await download.path(), "utf8");
    // 따옴표는 YAML 직렬화 방식에 따라 붙는다. 값이 담겼는지만 본다.
    expect(yaml).toMatch(/^\s*label: "?환불 요청"?$/m);
    expect(yaml).toMatch(/^\s*toolId: "?refund\.make"?$/m);
    await expect(page.getByText("CS 표준-unsaved.yaml 파일로 내려받았어요")).toBeVisible();

    // 내려받아도 대화상자와 고친 내용은 그대로다. 다시 불러오기를 고를지는 사용자가 정한다.
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("procedure-book-unsaved")).toBeVisible();
    expect(state.patchBodies).toHaveLength(1);
  });

  test("저장이 서버 오류로 실패하면 알리고 고친 내용을 남겨 다시 저장할 수 있어요", async ({ page }) => {
    const state: State = { revision: 1, definition: brokenDefinition(), patchBodies: [], failPatch: true };
    await openBook(page, state);

    await refundField(page, "label").getByRole("textbox").fill("환불 요청");
    await page.getByTestId("procedure-book-save").click();

    await expect(page.getByText("초안을 저장하지 못했어요")).toBeVisible();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(refundField(page, "label").getByRole("textbox")).toHaveValue("환불 요청");
    await expect(page.getByTestId("procedure-book-unsaved")).toBeVisible();
    expect(state.revision).toBe(1);

    state.failPatch = false;
    await page.getByTestId("procedure-book-save").click();
    await expect(page.getByTestId("procedure-book-unsaved")).toBeHidden();
    expect(state.patchBodies.map((body) => body.expectedRevision)).toEqual([1, 1]);
    expect(state.definition.procedures[0].label).toBe("환불 요청");
  });
});
