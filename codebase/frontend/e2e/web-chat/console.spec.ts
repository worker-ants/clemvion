import { expect, test, type Page } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT } from "../helpers/mock-auth";

/**
 * e2e: /web-chat 운영 콘솔 (spec/7-channel-web-chat/5-admin-console.md, NAV-WC-01..06).
 *
 * 웹채팅 인스턴스 = interaction 켜진 webhook 트리거. 응답 shape: backend
 * PaginatedResponseDto = `{ data: [...], pagination: {...} }`.
 *
 * 라이브 미리보기 iframe 은 동봉 위젯 + EIA 풀스택 의존이라 mock e2e 범위 밖 — 검증하지 않는다.
 */

const DIALOG_TIMEOUT = 10_000;

const WEBCHAT_INSTANCE = {
  id: "t-1",
  name: "고객지원 봇",
  type: "webhook",
  isActive: true,
  workflowId: "wf-1",
  workflowName: "FAQ Bot",
  endpointPath: "endpoint-uuid-abc",
  config: { interaction: { enabled: true, tokenStrategy: "per_execution" } },
};
// interaction 꺼진 webhook — 인스턴스 목록에서 제외돼야 한다.
const PLAIN_WEBHOOK = {
  id: "t-2",
  name: "Plain webhook",
  type: "webhook",
  isActive: true,
  workflowId: "wf-2",
  workflowName: "Other",
  endpointPath: "ep-2",
  config: {},
};

function triggersBody(items: unknown[]) {
  return { data: items, pagination: { page: 1, limit: 100, totalItems: items.length, totalPages: 1 } };
}

/**
 * 트리거 목록/생성 mock. POST 는 stateful — 생성 시 새 webhook+interaction 트리거를 목록에 추가해
 * 이어지는 GET 재조회(invalidate)에서 노출되게 한다(생성 happy-path 검증용).
 */
async function mockConsole(page: Page, initial: Record<string, unknown>[]) {
  const triggers = [...initial];
  await page.route(/\/api\/triggers(\?|$)/, async (route) => {
    const method = route.request().method();
    if (method === "GET") {
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(triggersBody(triggers)) });
    } else if (method === "POST") {
      const body = route.request().postDataJSON() as { name?: string; workflowId?: string };
      triggers.push({
        id: "t-new",
        name: body?.name ?? "새 웹채팅",
        type: "webhook",
        isActive: true,
        workflowId: body?.workflowId ?? "wf-1",
        workflowName: "FAQ Bot",
        endpointPath: "endpoint-new",
        config: { interaction: { enabled: true, tokenStrategy: "per_execution" } },
      });
      await route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify({ data: { id: "t-new", endpointPath: "endpoint-new" } }),
      });
    } else {
      await route.continue();
    }
  });
  await page.route(/\/api\/workflows(\?|$)/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: [{ id: "wf-1", name: "FAQ Bot" }] }) }),
  );
}

/** 시크릿 평문 — e2e 응답 mock 값이다. 실제 시크릿이 아니다. */
const E2E_PLAINTEXT = "wci_e2e_plaintext_0001";
/** 평문을 보이는 시간(identity-verification-card IDENTITY_SECRET_REVEAL_MS 와 같은 값). */
const REVEAL_MS = 30_000;

/**
 * 고객 식별 검증 영역 mock — 트리거 목록 · 시크릿 발급 · 조직 Cafe24 통합 목록 · PATCH.
 * 발급하면 목록 응답의 `identity` 에 마스킹 값과 발급 시각을 채워 재조회에 반영한다.
 * 보낸 PATCH 본문은 반환하는 배열에 쌓는다.
 */
async function mockIdentityConsole(page: Page, identity?: Record<string, unknown>) {
  const instance = {
    ...WEBCHAT_INSTANCE,
    config: {
      interaction: {
        enabled: true,
        tokenStrategy: "per_execution",
        appearance: { headerTitle: "저장된 제목" },
        ...(identity ? { identity } : {}),
      },
    },
  };
  const patches: unknown[] = [];
  await page.route(/\/api\/triggers(\?|$)/, (route) =>
    route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(triggersBody([instance])) }),
  );
  await page.route(/\/api\/triggers\/t-1$/, async (route) => {
    if (route.request().method() !== "PATCH") return route.continue();
    patches.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ data: { id: "t-1" } }) });
  });
  await page.route(/\/api\/triggers\/t-1\/identity\/rotate-secret$/, async (route) => {
    const issuedAt = "2026-12-04T00:00:00.000Z";
    instance.config.interaction = {
      ...instance.config.interaction,
      identity: { mode: "off", maskedSecret: "***0001", issuedAt, previousExpiresAt: null },
    };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: { secret: E2E_PLAINTEXT, maskedSecret: "***0001", issuedAt, previousExpiresAt: null },
      }),
    });
  });
  await page.route(/\/api\/integrations(\?|$)/, (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        data: [{ id: "int-1", name: "본점 쇼핑몰", serviceType: "cafe24", scope: "organization" }],
        pagination: { page: 1, limit: 100, totalItems: 1, totalPages: 1 },
      }),
    }),
  );
  return patches;
}

test.describe("Web Chat console", () => {
  test("interaction 켜진 webhook 만 인스턴스로 노출 + 설치 스니펫 렌더", async ({ page }) => {
    await mockAuth(page);
    await mockConsole(page, [WEBCHAT_INSTANCE, PLAIN_WEBHOOK]);

    await page.goto("/web-chat");

    // interaction 켜진 것만 목록에 (Plain webhook 제외).
    // 인스턴스명은 사이드바 목록 버튼과 상세 패널 h2 양쪽에 렌더되므로(2-column 레이아웃)
    // 목록 항목(button role)으로 좁혀 strict-mode 충돌을 피한다.
    await expect(page.getByRole("button", { name: /고객지원 봇/ })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
    await expect(page.getByText("Plain webhook")).toHaveCount(0);

    // 첫 인스턴스 자동 선택 → 설치 스니펫(testid)에 endpointPath + ClemvionChat boot 포함
    const snippet = page.getByTestId("web-chat-install-snippet");
    await expect(snippet).toContainText("endpoint-uuid-abc");
    await expect(snippet).toContainText("ClemvionChat('boot'");
  });

  test("빈 상태에서 '웹채팅 만들기' → 생성 → 목록·스니펫 갱신 (editor+)", async ({ page }) => {
    await mockAuth(page);
    await mockConsole(page, []);

    await page.goto("/web-chat");

    // 빈 상태 안내
    await expect(page.getByText(/아직 웹채팅이 없|No web chats yet/i)).toBeVisible({ timeout: PAGE_READY_TIMEOUT });

    // 만들기 다이얼로그 진입 (owner 역할)
    await page.getByRole("button", { name: /웹채팅 만들기|New web chat/i }).first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: DIALOG_TIMEOUT });

    // 워크플로우 선택 + 이름 입력 → 제출
    await dialog.locator("#wc-create-workflow").selectOption("wf-1");
    await dialog.locator("#wc-create-name").fill("신규 봇");
    await dialog.getByRole("button", { name: /^만들기$|^Create$/i }).click();

    // 제출 성공 → dialog 닫힘 (CreateWebChatDialog 가 mutate 성공 시 onOpenChange(false))
    await expect(dialog).not.toBeVisible({ timeout: DIALOG_TIMEOUT });

    // 생성 후 목록에 신규 인스턴스 노출(목록 버튼) + 자동 선택 → 신규 endpointPath 스니펫 렌더
    await expect(page.getByRole("button", { name: /신규 봇/ })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
    await expect(page.getByTestId("web-chat-install-snippet")).toContainText("endpoint-new");
  });

  test("viewer 는 '웹채팅 만들기' 버튼이 보이지 않는다 (RoleGate)", async ({ page }) => {
    await mockAuth(page, { role: "viewer" });
    await mockConsole(page, [WEBCHAT_INSTANCE]);

    await page.goto("/web-chat");

    // 인스턴스는 보이되(viewer 도 조회 가능) — 목록 버튼으로 좁혀 상세 h2 와의 중복 매칭 회피
    await expect(page.getByRole("button", { name: /고객지원 봇/ })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
    // 생성 버튼은 editor+ 전용 → viewer 에게 비노출
    await expect(page.getByRole("button", { name: /웹채팅 만들기|New web chat/i })).toHaveCount(0);
  });

  test("관리자가 시크릿을 발급하면 평문이 한 번 보이고 30초 뒤 가려진다", async ({ page }) => {
    await page.clock.install();
    await mockAuth(page, { role: "admin" });
    await mockIdentityConsole(page);

    await page.goto("/web-chat");
    await expect(page.getByRole("button", { name: /고객지원 봇/ })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });

    await page.getByRole("button", { name: /^시크릿 발급$|^Issue secret$/ }).click();

    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible({ timeout: DIALOG_TIMEOUT });
    await expect(dialog.getByTestId("identity-secret-plaintext")).toHaveText(E2E_PLAINTEXT);
    await expect(dialog.getByRole("button", { name: /^복사$|^Copy$/ })).toBeVisible();
    // 발급 뒤 재조회한 상태(마스킹 값)가 영역에 반영된다.
    await expect(page.getByTestId("identity-secret-status")).toContainText("***0001");

    await page.clock.fastForward(REVEAL_MS);

    await expect(dialog.getByTestId("identity-secret-plaintext")).toHaveCount(0);
    await expect(dialog.getByText(/다시 볼 수 없으니|can't be shown again/)).toBeVisible();
    await expect(page.locator("body")).not.toContainText(E2E_PLAINTEXT);
  });

  test("편집자가 모드와 회원 ID 출처를 저장하면 한 PATCH 에 외형과 함께 실린다", async ({ page }) => {
    await mockAuth(page, { role: "editor" });
    const patches = await mockIdentityConsole(page, {
      mode: "off",
      maskedSecret: "***0001",
      issuedAt: "2026-12-01T00:00:00.000Z",
      previousExpiresAt: null,
    });

    await page.goto("/web-chat");
    await expect(page.getByRole("button", { name: /고객지원 봇/ })).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
    // 편집자에게는 발급 · 교체 버튼이 없다.
    await expect(page.getByRole("button", { name: /^시크릿 교체$|^Rotate secret$/ })).toHaveCount(0);

    await page.getByRole("radio", { name: /^선택|^Optional/ }).check();
    await page.getByLabel(/^회원 ID 출처$|^Member ID source$/).selectOption("int-1");
    await page.getByRole("button", { name: /^식별 설정 저장$|^Save identity settings$/ }).click();

    await expect.poll(() => patches.length, { timeout: DIALOG_TIMEOUT }).toBe(1);
    expect(patches[0]).toEqual({
      interaction: {
        enabled: true,
        tokenStrategy: "per_execution",
        appearance: { headerTitle: "저장된 제목" },
        identity: { mode: "optional", memberSource: { service: "cafe24", integrationId: "int-1" } },
      },
    });
  });
});
