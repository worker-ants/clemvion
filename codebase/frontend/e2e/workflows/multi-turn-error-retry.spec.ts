import { expect, test, type Page, type WebSocketRoute } from "@playwright/test";
import { mockAuth, PAGE_READY_TIMEOUT, WORKSPACE } from "../helpers/mock-auth";

/**
 * e2e: 실행 상세 화면에서 대화 노드의 재개 턴이 에러로 끝날 때 대화 끝의 에러 줄과 [다시 시도]
 * (CLE-EXEC-RUN-DRAWER 「멀티턴 에러 종료」, CLE-EXEC-STATE-TURNFAIL, NERV Task CLE-T-WJ0JP8).
 *
 * - SOP 에이전트: 고정 안내(`execution.ai_message`) 뒤 `execution.node.failed` 가 재시도할 수 있는 에러로 오면
 *   에러 줄과 [다시 시도] 가 보인다. 누르면 그 노드 실행으로 `execution.retry_last_turn` 을 보낸다.
 * - 정보 추출기: 재개 턴의 LLM 호출 실패는 `execution.node.completed`(에러 포트)로 온다. 재시도할 수 있는
 *   에러여도 에러 줄만 보이고 [다시 시도] 는 없다(정보 추출기는 마지막 턴 재시도를 받지 않는다).
 *
 * mock 응답과 Socket.IO 프레임을 흉내 낸 WebSocket 으로 구성하며 실제 backend · LLM 에 연결하지 않는다.
 */

const WORKFLOW_ID = "wf-turn-error";
const EXECUTION_ID = "exec-turn-error";
const NODE_ID = "node-turn-error";
const NODE_EXECUTION_ID = "5b6c7d8e-9f0a-4b1c-8d2e-3f4a5b6c7d8e";
const CHANNEL = `execution:${EXECUTION_ID}`;
const WS_NAMESPACE = "/ws";
const ERROR_MESSAGE = "Upstream model timed out.";

const json = (data: unknown) => ({
  status: 200,
  contentType: "application/json",
  body: JSON.stringify({ data }),
});

const TURN_1_MESSAGES = [
  { role: "user", content: "주문 상태를 알려 주세요" },
  { role: "assistant", content: "주문 번호를 알려 주세요." },
];

const FIXED_REPLY = "잠시 문제가 생겨 답하지 못했습니다. 다시 시도해 주세요.";

const TURN_2_MESSAGES = [
  ...TURN_1_MESSAGES,
  { role: "user", content: "O-1234 입니다" },
  { role: "assistant", content: FIXED_REPLY },
];

type NodeCase = {
  nodeType: "sop_agent" | "information_extractor";
  label: string;
  typeLabel: string;
  config: Record<string, unknown>;
};

const SOP: NodeCase = {
  nodeType: "sop_agent",
  label: "SOP 상담",
  typeLabel: "SOP 에이전트",
  config: { procedureBookId: "book-1", maxTurns: 20 },
};

const EXTRACTOR: NodeCase = {
  nodeType: "information_extractor",
  label: "주문 정보 추출",
  typeLabel: "정보 추출기",
  config: { mode: "multi_turn", maxTurns: 20 },
};

function waitingOutput(node: NodeCase) {
  return {
    config: node.config,
    output: {
      result: {
        message: TURN_1_MESSAGES[1].content,
        messages: TURN_1_MESSAGES,
        turnCount: 1,
      },
    },
    meta: { interactionType: "ai_conversation" },
    status: "waiting_for_input",
    conversationConfig: {
      message: TURN_1_MESSAGES[1].content,
      messages: TURN_1_MESSAGES,
      turnCount: 1,
      maxTurns: 20,
    },
  };
}

/** 재개 턴이 재시도할 수 있는 LLM 에러로 끝난 에러 포트 출력. */
function errorOutput(node: NodeCase, messages: { role: string; content: string }[]) {
  return {
    config: node.config,
    output: {
      result: { messages, endReason: "error", turnCount: 2 },
      error: {
        code: "LLM_CALL_FAILED",
        message: ERROR_MESSAGE,
        details: { retryable: true },
      },
    },
    meta: { interactionType: "ai_conversation" },
    port: "error",
    status: "ended",
  };
}

type Phase = "waiting" | "ended";

function execution(node: NodeCase, phase: Phase, endedOutput: unknown) {
  const waiting = phase === "waiting";
  // SOP 에이전트는 노드가 실패해 실행도 실패한다. 정보 추출기는 에러 포트로 끝나 노드가 완료된다.
  const endedStatus = node.nodeType === "sop_agent" ? "failed" : "completed";
  return {
    id: EXECUTION_ID,
    workflowId: WORKFLOW_ID,
    status: waiting ? "waiting_for_input" : endedStatus,
    error:
      !waiting && endedStatus === "failed"
        ? { code: "LLM_CALL_FAILED", message: ERROR_MESSAGE, nodeId: NODE_ID }
        : null,
    inputData: {},
    outputData: null,
    startedAt: "2026-12-18T03:00:00.000Z",
    finishedAt: waiting ? null : "2026-12-18T03:00:09.000Z",
    durationMs: waiting ? null : 9000,
    triggerSource: "manual",
    triggerLabel: null,
    nodeExecutions: [
      {
        id: NODE_EXECUTION_ID,
        executionId: EXECUTION_ID,
        nodeId: NODE_ID,
        status: waiting ? "waiting_for_input" : endedStatus,
        startedAt: "2026-12-18T03:00:00.100Z",
        finishedAt: waiting ? null : "2026-12-18T03:00:09.000Z",
        durationMs: waiting ? null : 8900,
        inputData: {},
        outputData: waiting ? waitingOutput(node) : endedOutput,
        error:
          !waiting && endedStatus === "failed"
            ? { code: "LLM_CALL_FAILED", message: ERROR_MESSAGE }
            : null,
        retryCount: 0,
        parentNodeExecutionId: null,
        node: { id: NODE_ID, type: node.nodeType, label: node.label },
      },
    ],
  };
}

/** 실행 상세 화면의 REST 응답을 흉내 낸다. 돌려준 `end` 를 부르면 이후 응답이 종결 상태가 된다. */
async function mockPage(page: Page, node: NodeCase) {
  let phase: Phase = "waiting";
  let endedOutput: unknown = null;
  await page.route(`**/api/workflows/${WORKFLOW_ID}`, (route) =>
    route.fulfill(json({ id: WORKFLOW_ID, name: "재개 턴 에러 e2e", workspaceId: WORKSPACE.id })),
  );
  await page.route("**/api/nodes/definitions", (route) =>
    route.fulfill(
      json({
        definitions: [SOP, EXTRACTOR].map((n) => ({
          metadata: {
            type: n.nodeType,
            category: "ai",
            label: n.typeLabel,
            description: "",
            icon: "bot",
            color: "#8b5cf6",
            // 대화 노드의 에러 줄과 [다시 시도] 는 이 두 값으로 정한다(CLE-NODE-ARCH 「노드 정의 속성」).
            supportsConversation: true,
            supportsLastTurnRetry: n.nodeType === "sop_agent",
          },
          ports: {
            inputs: [{ id: "in", label: "In", type: "data" }],
            outputs: [{ id: "error", label: "Error", type: "data" }],
          },
          configSchema: { type: "object", properties: {} },
          defaultConfig: {},
        })),
        categories: [],
      }),
    ),
  );
  await page.route(`**/api/executions/${EXECUTION_ID}`, (route) =>
    route.fulfill(json(execution(node, phase, endedOutput))),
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
  return {
    end(output: unknown) {
      endedOutput = output;
      phase = "ended";
    },
  };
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

/** 에러 줄의 [다시 시도] 버튼. 재시도 대기 시간이 없는 에러라 이름에 카운트다운이 붙지 않는다. */
function retryButton(page: Page) {
  return page.getByRole("button", { name: "다시 시도", exact: true }).filter({ visible: true });
}

/** 대기 중인 대화 노드의 실행 상세 화면을 열고 실시간 구독까지 기다린다. */
async function openWaitingConversation(page: Page, node: NodeCase) {
  await mockAuth(page);
  const rest = await mockPage(page, node);
  const realtime = await mockRealtime(page);
  await page.goto(`/w/${WORKSPACE.slug}/workflows/${WORKFLOW_ID}/executions/${EXECUTION_ID}`);
  // 대기 노드가 자동으로 골라지고 미리보기에 대화가 보인다.
  await expect(visibleText(page, TURN_1_MESSAGES[1].content)).toBeVisible({
    timeout: PAGE_READY_TIMEOUT,
  });
  await realtime.subscribed;
  return { rest, realtime };
}

test.describe("실행 상세 — 대화 노드 재개 턴의 에러 종료", () => {
  test("SOP 에이전트가 재시도할 수 있는 에러로 끝나면 에러 줄과 [다시 시도] 가 보이고, 누르면 retry_last_turn 을 보낸다", async ({
    page,
  }) => {
    const { rest, realtime } = await openWaitingConversation(page, SOP);
    const output = errorOutput(SOP, TURN_2_MESSAGES);

    // SOP 에이전트의 재개 턴 실패: 고정 안내 → 노드 실패 → 실행 실패.
    realtime.emit("execution.ai_message", {
      executionId: EXECUTION_ID,
      nodeId: NODE_ID,
      nodeExecutionId: NODE_EXECUTION_ID,
      message: FIXED_REPLY,
      turnCount: 2,
      messages: TURN_2_MESSAGES,
    });
    rest.end(output);
    realtime.emit("execution.node.failed", {
      executionId: EXECUTION_ID,
      nodeId: NODE_ID,
      nodeType: SOP.nodeType,
      nodeLabel: SOP.label,
      nodeExecutionId: NODE_EXECUTION_ID,
      error: ERROR_MESSAGE,
      output,
      finishedAt: "2026-12-18T03:00:09.000Z",
    });
    realtime.emit("execution.failed", {
      executionId: EXECUTION_ID,
      error: { code: "LLM_CALL_FAILED", message: ERROR_MESSAGE, nodeId: NODE_ID },
    });

    await expect(visibleText(page, FIXED_REPLY)).toBeVisible();
    await expect(visibleText(page, `${SOP.label} · LLM_CALL_FAILED`, true)).toBeVisible();
    // 에러 줄 자체도 클릭할 수 있는 행(role=button)이라 이름에 안쪽 버튼 글자가 섞인다. 버튼만 정확한 이름으로 찾는다.
    const retry = retryButton(page);
    await expect(retry).toHaveCount(1);

    await retry.click();
    await expect
      .poll(() => realtime.commands.find((c) => c.event === "execution.retry_last_turn")?.payload)
      .toEqual({ executionId: EXECUTION_ID, nodeExecutionId: NODE_EXECUTION_ID });
    realtime.emit("execution.retry_last_turn.ack", { success: true });
  });

  test("정보 추출기의 재개 턴 LLM 실패는 에러 줄만 보이고 [다시 시도] 는 없다", async ({ page }) => {
    const { rest, realtime } = await openWaitingConversation(page, EXTRACTOR);
    const messages = [...TURN_1_MESSAGES, { role: "user", content: "O-1234 입니다" }];
    const output = errorOutput(EXTRACTOR, messages);

    // 정보 추출기는 LLM 호출 실패를 턴 결과로 돌려줘 노드가 에러 포트로 완료된다.
    rest.end(output);
    realtime.emit("execution.node.completed", {
      executionId: EXECUTION_ID,
      nodeId: NODE_ID,
      nodeType: EXTRACTOR.nodeType,
      nodeLabel: EXTRACTOR.label,
      nodeExecutionId: NODE_EXECUTION_ID,
      output,
      finishedAt: "2026-12-18T03:00:09.000Z",
    });

    await expect(visibleText(page, `${EXTRACTOR.label} · LLM_CALL_FAILED`, true)).toBeVisible();
    await expect(retryButton(page)).toHaveCount(0);
    expect(realtime.commands.some((c) => c.event === "execution.retry_last_turn")).toBe(false);
  });
});
