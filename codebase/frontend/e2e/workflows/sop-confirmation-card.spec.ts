import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 실행 상세 화면에서 SOP 에이전트 노드의 확인 카드를 확정하고 다음 턴을 받는다
 * (CLE-EXEC-RUN-DRAWER 「SOP 에이전트 대기」 · 「SOP 확인 카드 응답」, CLE-NODE-SOP-CARD 「표면별 표시와 응답」,
 * NERV Task CLE-T-NVSCA6).
 *
 * - 저장된 대기 출력(`meta.interactionType: 'sop_confirmation'`, 최상위 `conversationConfig.pendingConfirmations`)
 *   으로 페이지를 열면 마지막 응답 아래에 카드가 보인다.
 * - 확정을 누르면 `execution.submit_form` 에 `decision` · `caseId` · `actionId` · `version` 을 실어 보내고,
 *   카드를 내린 뒤 버튼 문구를 사용자 메시지로 남긴다.
 * - 다음 턴의 `execution.ai_message` 와 `execution.waiting_for_input`(선택지만 있는 `ai_conversation`)을
 *   받으면 AI 응답과 선택지 버튼이 보이고, 선택지를 누르면 그 문구를 `execution.submit_message` 로 보낸다.
 * - 보낸 응답이 실패하면 카드가 고치던 값과 함께 다시 나온다. 실행이 더는 입력 대기가 아니면 나오지 않는다
 *   (CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과 폼이 실패했을 때」, NERV Task CLE-T-HTCA4X).
 *
 * mock 응답과 Socket.IO 프레임을 흉내 낸 WebSocket 으로 구성하며 실제 backend 에 연결하지 않는다.
 */

const WORKFLOW_ID = "wf-sop-card";
const EXECUTION_ID = "exec-sop-card";
const NODE_ID = "node-sop-card";
const NODE_LABEL = "SOP 상담";
const NODE_EXECUTION_ID = "7c3d4e5f-6a7b-4c8d-9e0f-1a2b3c4d5e6f";
const CHANNEL = `execution:${EXECUTION_ID}`;
const WS_NAMESPACE = "/ws";

const json = (data: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({ data }),
});

const CARD = {
  caseId: "c-1",
  actionId: "a-1",
  version: 2,
  procedureName: "주문 취소",
  actionKind: "update",
  level: "confirm",
  summary: "주문 O-1234 를 취소합니다.",
  values: [
    { name: "orderId", label: "주문 번호", value: "O-1234" },
    { name: "reason", label: "취소 사유", value: "단순 변심", aiGenerated: true, editable: true },
  ],
};

const TURN_1_MESSAGES = [
  { role: "user", content: "주문을 취소하고 싶어요" },
  { role: "assistant", content: "아래 내용으로 취소할까요?" },
];

const TURN_2_MESSAGES = [
  ...TURN_1_MESSAGES,
  { role: "user", content: "확정" },
  { role: "assistant", content: "주문을 취소했습니다. 환불 방법을 골라 주십시오." },
];

const CHOICES = [
  {
    caseId: "c-2",
    options: [
      { procedureId: "refund-card", label: "카드로 환불" },
      { procedureId: "refund-point", label: "적립금으로 환불" },
    ],
  },
];

function execution() {
  return {
    id: EXECUTION_ID,
    workflowId: WORKFLOW_ID,
    status: "waiting_for_input",
    error: null,
    inputData: {},
    outputData: null,
    startedAt: "2026-12-11T03:00:00.000Z",
    finishedAt: null,
    durationMs: null,
    triggerSource: "manual",
    triggerLabel: null,
    nodeExecutions: [
      {
        id: NODE_EXECUTION_ID,
        executionId: EXECUTION_ID,
        nodeId: NODE_ID,
        status: "waiting_for_input",
        startedAt: "2026-12-11T03:00:00.100Z",
        finishedAt: null,
        durationMs: null,
        inputData: {},
        outputData: {
          config: { maxTurns: 20 },
          output: {
            result: {
              message: "아래 내용으로 취소할까요?",
              messages: TURN_1_MESSAGES,
              turnCount: 1,
            },
          },
          meta: { interactionType: "sop_confirmation" },
          status: "waiting_for_input",
          conversationConfig: { pendingConfirmations: [CARD] },
        },
        error: null,
        retryCount: 0,
        parentNodeExecutionId: null,
        node: { id: NODE_ID, type: "sop_agent", label: NODE_LABEL },
      },
    ],
  };
}

async function mockPage(page: Page) {
  await page.route(`**/api/workflows/${WORKFLOW_ID}`, (route) =>
    route.fulfill(json({ id: WORKFLOW_ID, name: "SOP 확인 카드 e2e", workspaceId: WORKSPACE.id })),
  );
  await page.route("**/api/nodes/definitions", (route) =>
    route.fulfill(
      json({
        definitions: [
          {
            metadata: {
              type: "sop_agent",
              category: "ai",
              label: "SOP 에이전트",
              description: "",
              icon: "bot",
              color: "#8b5cf6",
            },
            ports: {
              inputs: [{ id: "in", label: "In", type: "data" }],
              outputs: [{ id: "completed", label: "Completed", type: "data" }],
            },
            configSchema: { type: "object", properties: {} },
            defaultConfig: {},
          },
        ],
        categories: [],
      }),
    ),
  );
  await page.route(`**/api/executions/${EXECUTION_ID}`, (route) =>
    route.fulfill(json(execution())),
  );
  await page.route(`**/api/executions/${EXECUTION_ID}/chain`, (route) =>
    route.fulfill(json([])),
  );
  await page.route(new RegExp(`/api/executions/workflow/${WORKFLOW_ID}(\\?|$)`), (route) =>
    route.fulfill(json([])),
  );
  await page.route(new RegExp(`/api/executions/${EXECUTION_ID}/sop-trace(\\?|$)`), (route) =>
    route.fulfill(json({ items: [], nextCursor: null, hasMore: false })),
  );
}

type ClientCommand = { event: string; payload: Record<string, unknown> };

/**
 * Socket.IO(Engine.IO v4) 서버를 흉내 낸다. 네임스페이스 연결과 구독을 받아 주고,
 * 클라이언트가 보낸 명령을 `commands` 에 쌓는다. 돌려준 `emit` 으로 서버 이벤트를 보낸다.
 */
async function mockRealtime(page: Page) {
  let socket: WebSocketRoute | null = null;
  const commands: ClientCommand[] = [];
  let resolveSubscribed: () => void = () => undefined;
  const subscribed = new Promise<void>((resolve) => {
    resolveSubscribed = resolve;
  });
  const prefix = `42${WS_NAMESPACE},`;
  await page.routeWebSocket(/\/socket\.io\//, (ws) => {
    socket = ws;
    ws.send(
      `0${JSON.stringify({ sid: "e2e-sid", upgrades: [], pingInterval: 25000, pingTimeout: 60000, maxPayload: 1000000 })}`,
    );
    ws.onMessage((message) => {
      const text = typeof message === "string" ? message : message.toString();
      if (text === "3") return;
      if (text.startsWith(`40${WS_NAMESPACE}`)) {
        ws.send(`40${WS_NAMESPACE},${JSON.stringify({ sid: "e2e-ns-sid" })}`);
        return;
      }
      if (!text.startsWith(prefix)) return;
      const [event, payload] = JSON.parse(text.slice(prefix.length)) as [
        string,
        Record<string, unknown>,
      ];
      if (event === "subscribe" && payload?.channel === CHANNEL) {
        ws.send(`${prefix}${JSON.stringify(["subscribed", { channel: CHANNEL, success: true }])}`);
        resolveSubscribed();
        return;
      }
      commands.push({ event, payload });
    });
  });
  return {
    subscribed,
    commands,
    emit(event: string, payload: unknown) {
      if (!socket) throw new Error("WebSocket 이 아직 열리지 않았다");
      socket.send(`${prefix}${JSON.stringify([event, payload])}`);
    },
  };
}

function visibleText(page: Page, text: string, exact = false) {
  return page.getByText(text, { exact }).filter({ visible: true }).first();
}

test.describe("실행 상세 — SOP 에이전트 확인 카드", () => {
  test("카드를 확정하면 submit_form 을 보내고 다음 턴의 응답과 선택지를 받는다", async ({ page }) => {
    await mockAuth(page);
    await mockPage(page);
    const realtime = await mockRealtime(page);

    await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}/executions/${EXECUTION_ID}`);

    // 대기 노드가 자동으로 골라지고 미리보기에 대화와 카드가 보인다.
    const card = page.getByTestId("sop-confirmation-card");
    await expect(card).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
    // 같은 대화가 실행 트리와 미리보기에 함께 보일 수 있어 보이는 첫 항목만 본다.
    await expect(visibleText(page, "아래 내용으로 취소할까요?")).toBeVisible();
    await expect(card).toContainText("주문 취소");
    await expect(card).toContainText("주문 O-1234 를 취소합니다.");
    await expect(card.getByRole("row", { name: /취소 사유/ })).toContainText("AI 작성");

    await realtime.subscribed;
    await card.getByRole("button", { name: "확정", exact: true }).click();

    await expect
      .poll(() => realtime.commands.find((c) => c.event === "execution.submit_form")?.payload)
      .toEqual({
        executionId: EXECUTION_ID,
        formData: { decision: "confirm", caseId: "c-1", actionId: "a-1", version: 2 },
      });
    realtime.emit("execution.form_submitted", { success: true, executionId: EXECUTION_ID });

    // 카드를 내리고 버튼 문구를 사용자 메시지로 남긴다.
    await expect(card).toHaveCount(0);
    // 사용자 말풍선은 머리글과 글이 한 요소 안에 있어 exact 로는 찾을 수 없다. 카드가 내려간 뒤라 부분 일치로 본다.
    await expect(visibleText(page, "확정")).toBeVisible();

    // 다음 턴: AI 응답과 선택지만 있는 ai_conversation 대기.
    realtime.emit("execution.ai_message", {
      executionId: EXECUTION_ID,
      nodeId: NODE_ID,
      nodeExecutionId: NODE_EXECUTION_ID,
      message: TURN_2_MESSAGES[3].content,
      turnCount: 2,
      messages: TURN_2_MESSAGES,
    });
    realtime.emit("execution.waiting_for_input", {
      executionId: EXECUTION_ID,
      waitingNodeId: NODE_ID,
      waitingNodeType: "sop_agent",
      waitingNodeLabel: NODE_LABEL,
      nodeExecutionId: NODE_EXECUTION_ID,
      interactionType: "ai_conversation",
      nodeOutput: {
        conversationConfig: {
          message: TURN_2_MESSAGES[3].content,
          messages: TURN_2_MESSAGES,
          turnCount: 2,
          maxTurns: 20,
          pendingChoices: CHOICES,
        },
      },
    });

    await expect(visibleText(page, "주문을 취소했습니다. 환불 방법을 골라 주십시오.")).toBeVisible();
    await expect(page.getByTestId("sop-confirmation-card")).toHaveCount(0);
    const choices = page.getByTestId("sop-choice");
    await expect(choices).toContainText("다음 중 하나를 골라 주세요.");

    await choices.getByRole("button", { name: "적립금으로 환불" }).click();
    await expect
      .poll(() => realtime.commands.find((c) => c.event === "execution.submit_message")?.payload)
      .toMatchObject({ executionId: EXECUTION_ID, message: "적립금으로 환불" });
  });

  // REQ-WSPACE-075. 서버의 거부는 codebase/backend/test/viewer-resume-guard.e2e-spec.ts 가 본다.
  test("뷰어에게는 카드 내용과 이유가 보이고 카드 버튼 · 메시지 입력 · 대화 종료가 꺼진다", async ({
    page,
  }) => {
    await mockAuth(page, { role: "viewer" });
    await mockPage(page);
    const realtime = await mockRealtime(page);

    await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}/executions/${EXECUTION_ID}`);
    const card = page.getByTestId("sop-confirmation-card");
    await expect(card).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
    await realtime.subscribed;

    await expect(card).toContainText("주문 O-1234 를 취소합니다.");
    await expect(
      visibleText(page, "편집자 이상만 응답하거나 다시 시도할 수 있어요."),
    ).toBeVisible();
    for (const name of ["확정", "취소", "수정"]) {
      await expect(card.getByRole("button", { name, exact: true })).toBeDisabled();
    }
    await expect(
      page.getByPlaceholder("편집자 이상만 메시지를 보낼 수 있어요"),
    ).toBeDisabled();
    await expect(page.getByTitle("대화 종료")).toBeDisabled();

    // 꺼진 버튼을 눌러도 명령이 나가지 않는다.
    await card.getByRole("button", { name: "확정", exact: true }).click({ force: true });
    expect(
      realtime.commands.filter((c) => c.event.startsWith("execution.")),
    ).toEqual([]);
  });

  test("고친 값을 보냈다가 서버가 거절하면 카드가 고치던 값과 함께 다시 나오고, 실행이 끝났으면 나오지 않는다", async ({
    page,
  }) => {
    await mockAuth(page);
    await mockPage(page);
    const realtime = await mockRealtime(page);

    await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}/executions/${EXECUTION_ID}`);
    const card = page.getByTestId("sop-confirmation-card");
    await expect(card).toBeVisible({ timeout: PAGE_READY_TIMEOUT });
    await realtime.subscribed;

    const reason = card.getByRole("textbox", { name: "취소 사유" });
    const send = card.getByRole("button", { name: "변경 내용 보내기" });
    const submitted = () =>
      realtime.commands.filter((c) => c.event === "execution.submit_form").length;

    await card.getByRole("button", { name: "수정", exact: true }).click();
    await reason.fill("배송 지연");
    await send.click();
    await expect.poll(submitted).toBe(1);
    await expect(card).toHaveCount(0);

    realtime.emit("execution.form_submitted", {
      success: false,
      executionId: EXECUTION_ID,
      errorCode: "EXECUTION_INTERNAL_ERROR",
    });
    await expect(reason).toHaveValue("배송 지연");
    await expect(
      visibleText(page, "요청을 처리하는 중 문제가 발생했어요. 잠시 후 다시 시도해 주세요."),
    ).toBeVisible();

    // 되살린 카드에서 바로 다시 보낸다. 이번에는 실행이 더는 입력을 기다리지 않는다.
    await send.click();
    await expect.poll(submitted).toBe(2);
    realtime.emit("execution.form_submitted", {
      success: false,
      executionId: EXECUTION_ID,
      errorCode: "INVALID_EXECUTION_STATE",
    });
    await expect(
      visibleText(
        page,
        "이 실행은 더 이상 입력을 기다리고 있지 않아요. 화면을 새로고침해 주세요.",
      ),
    ).toBeVisible();
    await expect(card).toHaveCount(0);
  });
});
