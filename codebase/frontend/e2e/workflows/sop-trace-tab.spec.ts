import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 실행 상세 화면의 SOP 에이전트 노드 결과에서 「절차 추적」 탭을 연다
 * (CLE-NODE-SOP-OUTPUT 「절차 추적 탭」, CLE-EXEC-RUN-DRAWER 「결과 상세 탭」, NERV Task CLE-T-H5S85X).
 *
 * - 탭을 처음 열면 조회 API(`GET /executions/:id/sop-trace`)로 그 대화의 이벤트를 읽는다.
 * - 대화 중 WebSocket `execution.sop_trace` 로 온 다음 턴을 덧붙이고, 이미 받은 이벤트 ID 는 버린다.
 * - 재구독 스냅샷(`execution.snapshot`)을 받으면 마지막 ID 뒤로 다시 읽어 놓친 턴을 채운다.
 *
 * mock 응답과 Socket.IO 프레임을 흉내 낸 WebSocket 으로 구성하며 실제 backend 에 연결하지 않는다.
 */

const WORKFLOW_ID = "wf-sop-trace";
const EXECUTION_ID = "exec-sop-trace";
const NODE_ID = "node-sop-1";
const NODE_LABEL = "SOP 상담";
const NODE_EXECUTION_ID = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const SESSION_ID = "6b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e";
const CHANNEL = `execution:${EXECUTION_ID}`;
const WS_NAMESPACE = "/ws";

const json = (data: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({ data }),
});

function traceEvent(
  id: number,
  type: string,
  turnIndex: number,
  data: Record<string, unknown>,
  caseId: string | null = null,
) {
  return {
    id,
    type,
    executionId: EXECUTION_ID,
    nodeId: NODE_ID,
    nodeExecutionId: NODE_EXECUTION_ID,
    sessionId: SESSION_ID,
    turnIndex,
    caseId,
    bookId: "book-1",
    bookVersion: 3,
    at: new Date(Date.UTC(2026, 11, 11, 3, 0, id)).toISOString(),
    data,
  };
}

const TURN_1 = [
  traceEvent(1, "turn_start", 1, {
    input: { kind: "message", text: "주문을 취소하고 싶어요" },
    identity: null,
  }),
  traceEvent(2, "case", 1, { status: "active", concept: "주문 취소" }, "c-1"),
  traceEvent(3, "acquire", 1, { field: "orderId", ok: false, reason: "missing" }, "c-1"),
  traceEvent(4, "reply", 1, { text: "주문 번호를 알려 주세요" }),
  traceEvent(5, "turn_end", 1, { reason: "asked" }),
];

const TURN_2 = [
  traceEvent(6, "turn_start", 2, { input: { kind: "message", text: "O-1234 입니다" } }),
  traceEvent(7, "acquire", 2, { field: "orderId", ok: true, source: "user", value: "O-1234" }, "c-1"),
  traceEvent(8, "tool_call", 2, {
    contractId: "cafe24.order.cancel",
    operation: "cancelOrder",
    ok: true,
    durationMs: 210,
    dryRun: true,
  }, "c-1"),
  traceEvent(9, "reply", 2, { text: "주문을 취소했어요" }),
  traceEvent(10, "turn_end", 2, { reason: "replied" }),
];

const TURN_3 = [
  traceEvent(11, "turn_start", 3, { input: { kind: "message", text: "고마워요" } }),
  traceEvent(12, "reply", 3, { text: "도움이 되어 기뻐요" }),
  traceEvent(13, "turn_end", 3, { reason: "replied" }),
];

/** WebSocket `execution.sop_trace` 묶음. 공통 필드는 묶음 머리에 한 번 싣는다(CLE-SOP-EVAL-TRACE 「실시간 전달」). */
function sopTraceBatch(events: ReturnType<typeof traceEvent>[]) {
  return {
    executionId: EXECUTION_ID,
    nodeId: NODE_ID,
    nodeExecutionId: NODE_EXECUTION_ID,
    sessionId: SESSION_ID,
    events: events.map((e) => ({
      id: e.id,
      type: e.type,
      turnIndex: e.turnIndex,
      caseId: e.caseId,
      bookId: e.bookId,
      bookVersion: e.bookVersion,
      at: e.at,
      data: e.data,
    })),
    timestamp: new Date().toISOString(),
  };
}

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
          config: {},
          output: {
            result: {
              sessionId: SESSION_ID,
              endReason: null,
              definitionVersion: 3,
              turnCount: 1,
              message: "주문 번호를 알려 주세요",
              messages: [],
              cases: [{ caseId: "c-1", concept: "주문 취소", status: "asking" }],
              handoff: null,
              principal: null,
            },
          },
          meta: { interactionType: "ai_conversation" },
          status: "waiting_for_input",
        },
        error: null,
        retryCount: 0,
        parentNodeExecutionId: null,
        node: { id: NODE_ID, type: "sop_agent", label: NODE_LABEL },
      },
    ],
  };
}

async function mockPage(page: Page, traceRequests: URL[]) {
  await page.route(`**/api/workflows/${WORKFLOW_ID}`, (route) =>
    route.fulfill(json({ id: WORKFLOW_ID, name: "SOP 추적 e2e", workspaceId: WORKSPACE.id })),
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
  // 조회 API. afterId 가 없으면 지금까지의 턴 1, afterId 가 있으면 그 뒤의 이벤트를 준다.
  await page.route(new RegExp(`/api/executions/${EXECUTION_ID}/sop-trace(\\?|$)`), (route) => {
    const url = new URL(route.request().url());
    traceRequests.push(url);
    const afterId = Number(url.searchParams.get("afterId") ?? "0");
    const all = [...TURN_1, ...TURN_2, ...TURN_3];
    // 처음 읽기는 턴 1 까지만 있었던 것으로 본다. 보충 읽기는 그 뒤에 쌓인 이벤트를 모두 준다.
    const items = afterId === 0 ? TURN_1 : all.filter((e) => e.id > afterId);
    return route.fulfill(json({ items, nextCursor: null, hasMore: false }));
  });
}

/**
 * Socket.IO(Engine.IO v4) 서버를 흉내 낸다. 네임스페이스 연결을 받아 주고 구독 요청이 오면 확인을 보낸다.
 * 돌려준 `emit` 으로 서버 이벤트를 보낸다.
 */
async function mockRealtime(page: Page) {
  let socket: WebSocketRoute | null = null;
  let resolveSubscribed: () => void = () => undefined;
  const subscribed = new Promise<void>((resolve) => {
    resolveSubscribed = resolve;
  });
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
      const prefix = `42${WS_NAMESPACE},`;
      if (!text.startsWith(prefix)) return;
      const [event, payload] = JSON.parse(text.slice(prefix.length)) as [string, { channel?: string }];
      if (event === "subscribe" && payload?.channel === CHANNEL) {
        ws.send(`${prefix}${JSON.stringify(["subscribed", { channel: CHANNEL, success: true }])}`);
        resolveSubscribed();
      }
    });
  });
  return {
    subscribed,
    emit(event: string, payload: unknown) {
      if (!socket) throw new Error("WebSocket 이 아직 열리지 않았다");
      socket.send(`42${WS_NAMESPACE},${JSON.stringify([event, payload])}`);
    },
  };
}

test.describe("실행 상세 — SOP 에이전트 절차 추적 탭", () => {
  test("조회 API 로 연 뒤 대화 중 받은 턴을 겹침 없이 덧붙이고 재구독 때 놓친 턴을 채운다", async ({ page }) => {
    await mockAuth(page);
    const traceRequests: URL[] = [];
    await mockPage(page, traceRequests);
    const realtime = await mockRealtime(page);

    await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}/executions/${EXECUTION_ID}`);
    await page.getByRole("button", { name: new RegExp(`^${NODE_LABEL}`) }).click({
      timeout: PAGE_READY_TIMEOUT,
    });
    await page.getByRole("button", { name: "절차 추적", exact: true }).click();

    const tab = page.getByTestId("sop-trace-tab");
    await expect(tab.getByTestId("sop-trace-turn-1")).toContainText("주문을 취소하고 싶어요");
    await expect(tab.getByTestId("sop-trace-header")).toContainText("v3");
    await expect(tab.getByTestId("sop-trace-header")).toContainText("진행 중");
    expect(traceRequests[0]?.searchParams.get("sessionId")).toBe(SESSION_ID);
    expect(traceRequests[0]?.searchParams.has("afterId")).toBe(false);
    // 처음 읽기는 한 번이다. 재마운트나 StrictMode 로 중복되면 여기서 잡힌다.
    expect(traceRequests.filter((u) => !u.searchParams.has("afterId"))).toHaveLength(1);

    // 대화 중 다음 턴이 WebSocket 으로 온다. 이미 받은 5번이 섞여 와도 한 번만 보인다.
    await realtime.subscribed;
    realtime.emit("execution.sop_trace", sopTraceBatch([TURN_1[4], ...TURN_2]));

    const turn2 = tab.getByTestId("sop-trace-turn-2");
    await expect(turn2).toContainText("O-1234 입니다");
    await expect(turn2).toContainText("주문을 취소했어요");
    await expect(tab.getByTestId("sop-trace-turn-1")).toHaveCount(1);
    await expect(tab.getByText("주문을 취소하고 싶어요")).toHaveCount(1);
    // 마지막 턴은 펼쳐져 있어 도구 호출 묶음과 모의 응답 표시가 보인다.
    await expect(turn2.getByTestId("sop-trace-bundle-tools")).toContainText("cafe24.order.cancel");
    await expect(turn2.getByTestId("sop-trace-mocked")).toHaveText("모의 응답");

    // 재구독 스냅샷을 받으면 마지막으로 받은 10번 뒤를 다시 읽어 놓친 턴 3 을 채운다.
    realtime.emit("execution.snapshot", { executionId: EXECUTION_ID, execution: execution() });
    await expect(tab.getByTestId("sop-trace-turn-3")).toContainText("고마워요");
    await expect
      .poll(() => traceRequests.map((u) => u.searchParams.get("afterId")))
      .toContain("10");
    await expect(tab.getByTestId("sop-trace-turn-2")).toHaveCount(1);
  });
});
