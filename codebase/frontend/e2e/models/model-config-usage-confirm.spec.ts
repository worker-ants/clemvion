import { expect, test, type Page } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: SOP 절차집이 쓰는 임베딩 설정을 지우거나 바꿔 저장하기 전의 확인 창
 * (CLE-AI-MODELS 「SOP 절차집이 쓰는 설정」 REQ-MODELS-039, NERV Task CLE-T-N7Y6YN).
 *
 * 저장 확인 창은 모달인 수정 폼 위에 겹쳐 뜬다. 겹친 창의 버튼을 실제로 누를 수 있는지와 Escape 가 위쪽 창만
 * 닫는지는 jsdom 으로 확인할 수 없어 브라우저에서 본다.
 *
 * mock 응답으로 구성하며 실제 backend 에 연결하지 않는다.
 */

const CONFIG = {
  id: "11111111-1111-4111-8111-111111111111",
  kind: "embedding",
  provider: "local",
  name: "사내 임베딩 서버",
  apiKey: null,
  baseUrl: "http://embed-a:8080/v1",
  defaultModel: "bge-m3",
  dimension: 1024,
  isDefault: true,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
};

const json = (data: unknown, status = 200) => ({
  status,
  contentType: "application/json",
  body: JSON.stringify({ data }),
});

async function openEmbeddingTab(page: Page, opts: { usages: "some" | "fail" }) {
  const writes: { method: string; body: unknown }[] = [];
  await mockAuth(page);
  await page.route(/\/api\/model-configs(\?|$)/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: [CONFIG],
        pagination: { page: 1, limit: 20, totalItems: 1, totalPages: 1 },
      }),
    }),
  );
  await page.route(/\/api\/model-configs\/[^/]+\/models/, (route) =>
    route.fulfill(json([])),
  );
  await page.route(/\/api\/model-configs\/[^/]+\/usages$/, (route) =>
    opts.usages === "fail"
      ? route.fulfill({
          status: 500,
          contentType: "application/json",
          body: "{}",
        })
      : route.fulfill(
          json({
            items: [
              {
                procedureBookId: "book-1",
                procedureBookName: "교환 · 반품 응대 절차",
                version: 3,
              },
              {
                procedureBookId: "book-2",
                procedureBookName: "환불 문의 처리 절차",
                version: 12,
              },
            ],
          }),
        ),
  );
  await page.route(/\/api\/model-configs\/[^/]+$/, (route) => {
    const method = route.request().method();
    writes.push({ method, body: route.request().postDataJSON() });
    return method === "DELETE"
      ? route.fulfill({ status: 204 })
      : route.fulfill(json(CONFIG));
  });
  await page.goto(`/w/${WORKSPACE.slug}/models?tab=embedding`);
  await expect(page.getByText(CONFIG.name)).toBeVisible({
    timeout: PAGE_READY_TIMEOUT,
  });
  return writes;
}

test.describe("절차집이 쓰는 임베딩 설정의 확인 창", () => {
  test("삭제하기 전에 절차집과 복구 방법을 보이고 확인하면 지운다", async ({
    page,
  }) => {
    const writes = await openEmbeddingTab(page, { usages: "some" });

    await page.getByRole("button", { name: "삭제" }).click();
    await expect(page.getByText("교환 · 반품 응대 절차")).toBeVisible();
    await expect(page.getByText("v12")).toBeVisible();
    await expect(page.getByText("복구 방법")).toBeVisible();
    expect(writes).toEqual([]);

    const confirmButton = page.getByTestId("confirm-modal-confirm-btn");
    await confirmButton.click();
    await expect(confirmButton).toBeHidden();
    expect(writes.map((w) => w.method)).toEqual(["DELETE"]);
  });

  test("Base URL 을 바꿔 저장하면 폼 위에 확인 창이 겹쳐 뜨고 취소하면 폼으로 돌아간다", async ({
    page,
  }) => {
    const writes = await openEmbeddingTab(page, { usages: "some" });

    await page.getByRole("button", { name: "수정" }).click();
    const form = page.getByRole("dialog").filter({ hasText: "모델 수정" });
    const baseUrl = form.locator(`input[value="${CONFIG.baseUrl}"]`);
    await baseUrl.fill("http://embed-b:8080/v1");
    await page.getByRole("button", { name: "수정", exact: true }).click();

    const confirm = page.getByRole("dialog", {
      name: "저장하기 전에 확인하세요",
    });
    await expect(confirm.getByText("환불 문의 처리 절차")).toBeVisible();
    await expect(
      confirm.getByText(/같은 모델이 응답하면 영향이 없어요/),
    ).toBeVisible();

    // Escape 는 위쪽 확인 창만 닫는다. 폼과 입력한 값은 남는다.
    await page.keyboard.press("Escape");
    await expect(confirm).toBeHidden();
    await expect(
      page.locator('input[value="http://embed-b:8080/v1"]'),
    ).toBeVisible();
    expect(writes).toEqual([]);

    await page.getByRole("button", { name: "수정", exact: true }).click();
    await confirm.getByRole("button", { name: "그대로 저장" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      method: "PATCH",
      body: { baseUrl: "http://embed-b:8080/v1", defaultModel: "bge-m3" },
    });
  });

  test("절차집 목록을 받지 못하면 그 사실을 알리고 삭제는 할 수 있다", async ({
    page,
  }) => {
    const writes = await openEmbeddingTab(page, { usages: "fail" });

    await page.getByRole("button", { name: "삭제" }).click();
    await expect(
      page.getByText(/이 설정을 쓰는 절차집이 있는지 확인하지 못했어요/),
    ).toBeVisible();

    const confirmButton = page.getByTestId("confirm-modal-confirm-btn");
    await confirmButton.click();
    await expect(confirmButton).toBeHidden();
    expect(writes.map((w) => w.method)).toEqual(["DELETE"]);
  });
});
