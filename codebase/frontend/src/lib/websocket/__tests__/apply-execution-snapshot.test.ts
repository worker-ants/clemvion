import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  applyExecutionSnapshot,
  buildConvConfigFromStructured,
  isNodeWaitingForInput,
  isAiResumedWaitingEnvelope,
  isTerminalServerExecutionStatus,
  loadHistoricalExecution,
  mapNodeStatus,
} from "../apply-execution-snapshot";
import {
  captureSentPromptReply,
  selectAwaitingLastTurnRetry,
  shouldUpdateStatus,
  useExecutionStore,
  type ConversationItem,
  type SentPromptReply,
} from "../../stores/execution-store";
import {
  messagesToConversationItems,
  type RawMessage,
} from "@/lib/conversation/conversation-utils";
import { usedDefaultOutput } from "@/lib/executions/used-default-output";
import { makeSystemErrorItem } from "../execution-event-payload";
import type { ExecutionData } from "../../api/executions";

vi.mock("../../node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return {
    getNodeDefinition: (type: string) => {
      const defs: Record<string, { category: string } | undefined> = {
        carousel: { category: "presentation" },
        form: { category: "presentation" },
        ai_agent: { category: "ai" },
        manual_trigger: { category: "trigger" },
      };
      return {
        category: "unknown",
        ...defs[type],
        ...NODE_CAPABILITIES[type],
      };
    },
  };
});

/**
 * 실행 응답. 서버는 실행을 끝낼 때 종료 시각을 늘 적으므로 끝난 상태에는 기본으로 채운다. `failed` 인데
 * 비어 있으면 마지막 턴 재시도가 도는 중이다(`isRetryingLastTurn`).
 */
function createExec(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  const ended = ["completed", "failed", "cancelled"].includes(
    String(overrides.status),
  );
  return {
    id: "exec-1",
    workflowId: "wf-1",
    status: "running",
    error: null,
    nodeExecutions: [],
    inputData: {},
    outputData: null,
    startedAt: "2026-04-01T00:00:00Z",
    finishedAt: ended ? "2026-04-01T00:01:00Z" : null,
    durationMs: null,
    ...overrides,
  };
}

describe("applyExecutionSnapshot — REST → store bridge (Carousel disabled stuck fix)", () => {
  beforeEach(() => {
    useExecutionStore.setState({
      executionId: "exec-1",
      cancelledExecutionId: null,
      status: "running",
      nodeStatuses: new Map(),
      nodeResults: [],
      startedAt: "2026-04-01T00:00:00Z",
      waitingNodeId: null,
      waitingFormConfig: null,
      waitingButtonConfig: null,
      waitingConversationConfig: null,
      waitingInteractionType: null,
      selectedResultNodeId: null,
      conversationMessages: [],
      selectedConversationItemIndex: null,
    });
  });

  it("WS 미연결 시 REST 만으로 carousel buttons 분기 hydrate (가장 흔한 시나리오)", () => {
    // Backend 가 nodeExecutions[].node 를 nest 하지 않고 row 자체에 nodeType
    // 만 있는 경우. WS 가 죽었어도 page.tsx 의 useEffect 에서 직접 호출되는
    // applyExecutionSnapshot 이 store 에 hydrate 해야 한다.
    const btnConfig = {
      buttons: [
        { id: "btn_logic", type: "port", label: "Logic 노드 테스트" },
        { id: "btn_ai", type: "port", label: "AI 노드 테스트" },
      ],
    };
    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            nodeType: "carousel", // node 객체 누락 시 row 의 nodeType 만으로 추론
            status: "waiting_for_input",
            durationMs: null,
            error: null,
            startedAt: "2026-04-01T00:00:00Z",
            finishedAt: null,
            outputData: {
              config: btnConfig,
              output: null,
              status: "waiting_for_input",
            },
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().waitingInteractionType).toBe("buttons");
    expect(useExecutionStore.getState().waitingButtonConfig).toEqual(btnConfig);
    expect(useExecutionStore.getState().waitingNodeId).toBe("carousel-node");
  });

  it("isCancelled callback 이 true 반환 시 store 갱신 skip", () => {
    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            nodeType: "carousel",
            status: "waiting_for_input",
            startedAt: "2026-04-01T00:00:00Z",
            outputData: {
              config: { buttons: [] },
              output: null,
            },
          },
        ],
      }),
      () => true, // cancelled
    );

    expect(useExecutionStore.getState().waitingInteractionType).toBeNull();
    expect(useExecutionStore.getState().waitingNodeId).toBeNull();
  });

  it("undefined / null execution 은 no-op", () => {
    applyExecutionSnapshot(undefined);
    applyExecutionSnapshot(null);
    expect(useExecutionStore.getState().waitingInteractionType).toBeNull();
  });

  it("execution.status === 'completed' 시 completeExecution 호출", () => {
    applyExecutionSnapshot(createExec({ status: "completed" }));
    expect(useExecutionStore.getState().status).toBe("completed");
  });

  it("execution.status === 'failed' + error 메시지 → failExecution", () => {
    applyExecutionSnapshot(
      createExec({
        status: "failed",
        error: { message: "Test failure" },
      }),
    );
    expect(useExecutionStore.getState().status).toBe("failed");
  });

  // Carousel disabled stuck (Phase 3) — backend `findById` 가 Execution +
  // NodeExecution 을 별도 SELECT 로 읽어 race window 에서 inconsistent
  // snapshot (`Execution.status='running'` + `NodeExecution.status=
  // 'waiting_for_input'`) 이 도착할 수 있다. 그 경우 local state (이전 WS
  // waiting_for_input 이벤트로 set) 가 실제 backend 와 일치하므로 resume
  // 분기를 skip 해야 한다 — 그렇지 않으면 buttons UI 가 wipe 되어 disabled
  // stuck 회귀.
  it("inconsistent snapshot (status=running + NodeExecution=waiting_for_input) 시 waiting state 보존", () => {
    // 1) 먼저 WS waiting_for_input 이 set 한 것과 동일한 store 상태 시뮬레이션.
    useExecutionStore.setState({
      status: "waiting_for_input",
      waitingNodeId: "carousel-node",
      waitingInteractionType: "buttons",
      waitingButtonConfig: { buttons: [{ id: "btn", type: "port" }] },
    });

    // 2) Inconsistent snapshot 이 뒤늦게 도착 (race: snapshot's findById ran
    //    before engine's WAITING transaction committed for Execution row).
    applyExecutionSnapshot(
      createExec({
        status: "running", // ← stale (실제 backend 는 waiting_for_input)
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            nodeType: "carousel",
            status: "waiting_for_input", // ← inconsistency: 한쪽은 running, 한쪽은 waiting
            startedAt: "2026-04-01T00:00:00Z",
            outputData: { config: {}, output: null, status: "waiting_for_input" },
          },
        ],
      }),
    );

    // 3) Local waiting state 가 보존돼야 한다 — wipe 시 Carousel 버튼 disabled
    //    stuck 회귀 (이 테스트가 그 회귀를 차단).
    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
    expect(useExecutionStore.getState().waitingNodeId).toBe("carousel-node");
    expect(useExecutionStore.getState().waitingInteractionType).toBe("buttons");
  });

  it("legitimate resume (모든 노드 완료, prevStatus=waiting) 은 resumeFromButtons 로 진입", () => {
    // WS 단절 중 backend 에서 button 클릭이 이미 처리돼 resume 한 상태.
    // snapshot 도착 시 모든 노드 completed/running 이고 waiting NodeExecution
    // 이 없으므로 정상적으로 resume 처리되어야 한다.
    useExecutionStore.setState({
      status: "waiting_for_input",
      waitingNodeId: "carousel-node",
      waitingInteractionType: "buttons",
    });

    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            nodeType: "carousel",
            status: "completed", // ← 진짜 완료된 상태
            startedAt: "2026-04-01T00:00:00Z",
            durationMs: 100,
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().status).toBe("running");
    expect(useExecutionStore.getState().waitingNodeId).toBeNull();
    expect(useExecutionStore.getState().waitingInteractionType).toBeNull();
  });

  it("동일 nodeId 의 다중 iteration row 는 모두 nodeResults 에 보존", () => {
    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [
          {
            id: "ne-iter-1",
            executionId: "exec-1",
            nodeId: "loop-body",
            nodeType: "test_node",
            status: "completed",
            startedAt: "2026-04-01T00:00:00Z",
            durationMs: 10,
          },
          {
            id: "ne-iter-2",
            executionId: "exec-1",
            nodeId: "loop-body",
            nodeType: "test_node",
            status: "completed",
            startedAt: "2026-04-01T00:00:01Z",
            durationMs: 12,
          },
        ],
      }),
    );

    const results = useExecutionStore.getState().nodeResults;
    expect(results).toHaveLength(2);
    expect(results.map((r) => r.nodeExecutionId)).toEqual([
      "ne-iter-1",
      "ne-iter-2",
    ]);
  });

  // Inconsistent snapshot 양방향 reconciliation (Phase 1).
  // 이전 31209d37 의 단방향 defense 는 prevStatus='waiting_for_input' 일 때만
  // resume 차단. prevStatus='running' / 'pending' 에서 첫 snapshot 이
  // inconsistent (exec.running + node.waiting) 로 도착하면 waiting UI 가
  // hydration 되지 않아 'Running' 으로 stuck — 본 테스트가 reconciliation
  // 으로 정상 hydration 됨을 검증.
  it("inconsistent snapshot (prevStatus=running) 은 reconcile 로 waiting 진입", () => {
    useExecutionStore.setState({
      executionId: "exec-1",
      status: "running",
      waitingNodeId: null,
      waitingInteractionType: null,
      waitingButtonConfig: null,
    });

    applyExecutionSnapshot(
      createExec({
        status: "running", // stale: 실제 backend 는 waiting
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            nodeType: "carousel",
            status: "waiting_for_input",
            startedAt: "2026-04-01T00:00:00Z",
            outputData: {
              config: { items: [{ title: "Slide 1" }] },
              output: {},
              status: "waiting_for_input",
              meta: { interactionType: "buttons" },
            },
          },
        ],
      }),
    );

    // reconcile 결과 — store.status 가 waiting 으로 격상되고 waiting hydration 됨.
    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
    expect(useExecutionStore.getState().waitingNodeId).toBe("carousel-node");
    expect(useExecutionStore.getState().waitingInteractionType).toBe("buttons");
  });

  it("inconsistent snapshot (prevStatus=idle, 첫 진입) 도 reconcile 로 waiting 진입", () => {
    useExecutionStore.setState({
      executionId: null,
      status: "idle",
      waitingNodeId: null,
      waitingInteractionType: null,
      waitingButtonConfig: null,
    });

    applyExecutionSnapshot(
      createExec({
        status: "running", // stale
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            nodeType: "carousel",
            status: "waiting_for_input",
            startedAt: "2026-04-01T00:00:00Z",
            outputData: {
              config: {},
              output: {},
              status: "waiting_for_input",
              meta: { interactionType: "buttons" },
            },
          },
        ],
      }),
    );

    // 'running + idle' 분기로 빠지지 않고 메인 waiting 분기에서 hydration.
    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
    expect(useExecutionStore.getState().waitingNodeId).toBe("carousel-node");
    expect(useExecutionStore.getState().waitingInteractionType).toBe("buttons");
  });

  // ── Intra-row inconsistency (status 컬럼 vs outputData.status) ──────────────
  // Backend blocking 노드는 봉투(outputData.status='waiting_for_input')를 먼저
  // 저장하고 NodeExecution.status 컬럼은 'running' 으로 둔 뒤 waitForXxx 가 atomic
  // 전이한다. 그 사이 snapshot 은 같은 row 가 status='running' + outputData.status=
  // 'waiting_for_input'. ne.status 한 필드만 보던 기존 reconciliation 은 이 형태를
  // 놓쳐 waiting UI 를 wipe/누락했다 (turn-park 아키텍처 변경 후 재발한 회귀).
  it("intra-row inconsistent (ne.status=running + outputData.status=waiting) — prevStatus=waiting 시 waiting state 보존 (wipe 차단)", () => {
    useExecutionStore.setState({
      status: "waiting_for_input",
      waitingNodeId: "carousel-node",
      waitingInteractionType: "buttons",
      waitingButtonConfig: { buttons: [{ id: "btn", type: "port" }] },
    });

    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            nodeType: "carousel",
            status: "running", // ← 컬럼은 running (pre-park window)
            startedAt: "2026-04-01T00:00:00Z",
            outputData: {
              config: {},
              output: {},
              status: "waiting_for_input", // ← 봉투만 waiting
              meta: { interactionType: "buttons" },
            },
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
    expect(useExecutionStore.getState().waitingNodeId).toBe("carousel-node");
    expect(useExecutionStore.getState().waitingInteractionType).toBe("buttons");
    // INFO#5: per-node status 단언 — 타임라인 배지도 waiting 으로 반영.
    expect(
      useExecutionStore.getState().nodeStatuses.get("carousel-node")?.status,
    ).toBe("waiting_for_input");
  });

  // AI 대화 재개 턴 — LLM 호출 동안 실행 · 노드 행이 모두 running 이고 노드 봉투는
  // 재개 스냅샷(status 'resumed')이다. 2초 폴링이 이 스냅샷을 받아도 대화 화면을
  // 비우지 않아야 한다(resumeFromConversation 회귀, NERV CLE-NODE-AGENT-OUTPUT).
  it("AI 재개 턴(ne.status=running + outputData.status=resumed) — prevStatus=waiting 시 대화 상태 보존 (wipe 차단)", () => {
    const greeting = {
      type: "assistant" as const,
      content: "무엇을 도와드릴까요?",
      turnIndex: 1,
    };
    useExecutionStore.setState({
      status: "waiting_for_input",
      waitingNodeId: "ai-agent-node",
      waitingInteractionType: "ai_conversation",
      waitingConversationConfig: { mode: "multi_turn" },
    });
    useExecutionStore.getState().setConversationMessages([greeting], {
      nodeExecutionId: "ne-ai-1",
      startedAt: "2026-04-01T00:00:00Z",
      messages: [{ role: "assistant", content: "무엇을 도와드릴까요?" }],
    });

    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [
          {
            id: "ne-ai-1",
            executionId: "exec-1",
            nodeId: "ai-agent-node",
            nodeType: "ai_agent",
            status: "running",
            startedAt: "2026-04-01T00:00:00Z",
            outputData: {
              config: { mode: "multi_turn" },
              output: {
                result: {
                  messages: [
                    { role: "assistant", content: "무엇을 도와드릴까요?" },
                    { role: "user", content: "환불 문의입니다" },
                  ],
                },
                interaction: {
                  type: "message_received",
                  data: { content: "환불 문의입니다", role: "user" },
                  receivedAt: "2026-04-01T00:00:01.000Z",
                },
              },
              status: "resumed",
              meta: { interactionType: "ai_conversation", durationMs: 0 },
            },
          },
        ],
      }) as unknown as ExecutionData,
    );

    const state = useExecutionStore.getState();
    expect(state.status).toBe("waiting_for_input");
    expect(state.waitingNodeId).toBe("ai-agent-node");
    expect(state.waitingInteractionType).toBe("ai_conversation");
    expect(state.waitingConversationConfig).not.toBeNull();
    // 보이던 항목은 그대로 두고 다른 탭 등에서 보낸 메시지만 뒤에 붙인다.
    expect(state.conversationMessages[0]).toBe(greeting);
    expect(state.conversationMessages.map((m) => m.content)).toEqual([
      "무엇을 도와드릴까요?",
      "환불 문의입니다",
    ]);
  });

  it("intra-row inconsistent (ne.status=running + outputData.status=waiting) — prevStatus=running 첫 진입도 reconcile 로 waiting 진입", () => {
    useExecutionStore.setState({
      executionId: "exec-1",
      status: "running",
      waitingNodeId: null,
      waitingInteractionType: null,
      waitingButtonConfig: null,
    });

    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            nodeType: "carousel",
            status: "running",
            startedAt: "2026-04-01T00:00:00Z",
            outputData: {
              config: { items: [{ title: "Slide 1" }] },
              output: {},
              status: "waiting_for_input",
              meta: { interactionType: "buttons" },
            },
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
    expect(useExecutionStore.getState().waitingNodeId).toBe("carousel-node");
    expect(useExecutionStore.getState().waitingInteractionType).toBe("buttons");
    // 노드 타임라인 배지도 waiting 으로 반영 (per-node status 매핑).
    expect(
      useExecutionStore.getState().nodeStatuses.get("carousel-node")?.status,
    ).toBe("waiting_for_input");
  });

  it("terminal(completed) row 의 stale outputData.status=waiting 는 waiting 으로 오인하지 않음", () => {
    useExecutionStore.setState({ status: "running" });

    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            nodeType: "carousel",
            status: "completed", // 버튼 클릭 후 종결
            startedAt: "2026-04-01T00:00:00Z",
            durationMs: 100,
            outputData: { status: "waiting_for_input" }, // 봉투 잔존 문자열
          },
        ],
      }),
    );

    // reconcile 되지 않아야 — 종결 노드를 waiting 으로 되살리면 안 됨.
    expect(useExecutionStore.getState().status).toBe("running");
    expect(useExecutionStore.getState().waitingNodeId).toBeNull();
    expect(
      useExecutionStore.getState().nodeStatuses.get("carousel-node")?.status,
    ).toBe("completed");
  });

  it("terminal status (completed) 는 reconcile 안 함 — node 가 stale 이라도", () => {
    useExecutionStore.setState({ status: "running" });

    applyExecutionSnapshot(
      createExec({
        status: "completed", // terminal
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            nodeType: "carousel",
            // 비정상 stale (terminal 후엔 waiting 일 수 없음)
            status: "waiting_for_input",
            startedAt: "2026-04-01T00:00:00Z",
          },
        ],
      }),
    );

    // terminal 은 reconcile 무시 — completeExecution 진입.
    expect(useExecutionStore.getState().status).toBe("completed");
    expect(useExecutionStore.getState().waitingNodeId).toBeNull();
  });

  // INFO#1: PENDING 상태 노드의 봉투 신호 채택 경로.
  it("intra-row inconsistent (ne.status=pending + outputData.status=waiting) — reconcile 로 waiting 진입", () => {
    useExecutionStore.setState({
      executionId: "exec-1",
      status: "running",
      waitingNodeId: null,
      waitingInteractionType: null,
      waitingButtonConfig: null,
    });

    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [
          {
            id: "ne-1",
            executionId: "exec-1",
            nodeId: "carousel-node",
            nodeType: "carousel",
            status: "pending", // ← pending 상태에서도 봉투 채택
            startedAt: "2026-04-01T00:00:00Z",
            outputData: {
              config: { items: [] },
              output: {},
              status: "waiting_for_input",
              meta: { interactionType: "buttons" },
            },
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
    expect(useExecutionStore.getState().waitingNodeId).toBe("carousel-node");
    expect(useExecutionStore.getState().waitingInteractionType).toBe("buttons");
    // INFO#5: per-node status 단언 — 타임라인 배지도 waiting 으로 반영.
    expect(
      useExecutionStore.getState().nodeStatuses.get("carousel-node")?.status,
    ).toBe("waiting_for_input");
  });

  // INFO#3: form nodeType intra-row 정규화.
  it("intra-row inconsistent (form 노드, ne.status=running) — reconcile 로 waiting 진입", () => {
    useExecutionStore.setState({
      status: "running",
      waitingNodeId: null,
      waitingInteractionType: null,
    });

    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [
          {
            id: "ne-form",
            executionId: "exec-1",
            nodeId: "form-node",
            nodeType: "form",
            status: "running",
            startedAt: "2026-04-01T00:00:00Z",
            outputData: {
              config: { fields: [{ name: "email", type: "text" }] },
              output: {},
              status: "waiting_for_input",
              meta: { interactionType: "form" },
            },
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
    expect(useExecutionStore.getState().waitingNodeId).toBe("form-node");
    expect(useExecutionStore.getState().waitingInteractionType).toBe("form");
  });

  // INFO#3: ai_agent nodeType intra-row 정규화.
  it("intra-row inconsistent (ai_agent 노드, ne.status=running) — reconcile 로 waiting 진입", () => {
    useExecutionStore.setState({
      status: "running",
      waitingNodeId: null,
      waitingInteractionType: null,
    });

    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [
          {
            id: "ne-ai",
            executionId: "exec-1",
            nodeId: "ai-node",
            nodeType: "ai_agent",
            status: "running",
            startedAt: "2026-04-01T00:00:00Z",
            outputData: {
              config: { mode: "multi_turn" },
              output: {},
              status: "waiting_for_input",
              meta: { interactionType: "ai_conversation" },
            },
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
    expect(useExecutionStore.getState().waitingNodeId).toBe("ai-node");
    expect(useExecutionStore.getState().waitingInteractionType).toBe("ai_conversation");
  });

  // INFO#4: 복수 nodeExecutions 혼합 케이스 — 하나는 completed, 하나는 intra-row inconsistent.
  it("혼합 nodeExecutions — completed 노드 + intra-row inconsistent 노드 공존 시 inconsistent 만 waiting 처리", () => {
    useExecutionStore.setState({
      status: "running",
      waitingNodeId: null,
      waitingInteractionType: null,
      nodeStatuses: new Map(),
    });

    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [
          {
            id: "ne-done",
            executionId: "exec-1",
            nodeId: "trigger-node",
            nodeType: "manual_trigger",
            status: "completed",
            startedAt: "2026-04-01T00:00:00Z",
            durationMs: 5,
          },
          {
            id: "ne-waiting",
            executionId: "exec-1",
            nodeId: "carousel-node",
            nodeType: "carousel",
            status: "running", // ← intra-row inconsistent
            startedAt: "2026-04-01T00:00:01Z",
            outputData: {
              config: { items: [] },
              output: {},
              status: "waiting_for_input",
              meta: { interactionType: "buttons" },
            },
          },
        ],
      }),
    );

    // carousel 은 waiting 으로 격상, trigger 는 completed 유지.
    expect(useExecutionStore.getState().status).toBe("waiting_for_input");
    expect(useExecutionStore.getState().waitingNodeId).toBe("carousel-node");
    expect(
      useExecutionStore.getState().nodeStatuses.get("trigger-node")?.status,
    ).toBe("completed");
    expect(
      useExecutionStore.getState().nodeStatuses.get("carousel-node")?.status,
    ).toBe("waiting_for_input");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// isNodeWaitingForInput — 직접 unit 테스트 (INFO#2).
// applyExecutionSnapshot 의 내부 호출 경로와 독립적으로 경계값을 검증한다.
// ─────────────────────────────────────────────────────────────────────────────
describe("isNodeWaitingForInput — 직접 unit", () => {
  it("status=waiting_for_input → true", () => {
    expect(
      isNodeWaitingForInput({ status: "waiting_for_input" } as never),
    ).toBe(true);
  });

  it("status=running + outputData.status=waiting_for_input → true (봉투 채택)", () => {
    expect(
      isNodeWaitingForInput({
        status: "running",
        outputData: { status: "waiting_for_input" },
      } as never),
    ).toBe(true);
  });

  it("status=pending + outputData.status=waiting_for_input → true (봉투 채택)", () => {
    expect(
      isNodeWaitingForInput({
        status: "pending",
        outputData: { status: "waiting_for_input" },
      } as never),
    ).toBe(true);
  });

  it("status=completed + outputData.status=waiting_for_input → false (terminal 제외)", () => {
    expect(
      isNodeWaitingForInput({
        status: "completed",
        outputData: { status: "waiting_for_input" },
      } as never),
    ).toBe(false);
  });

  it("status=failed + outputData.status=waiting_for_input → false (terminal 제외)", () => {
    expect(
      isNodeWaitingForInput({
        status: "failed",
        outputData: { status: "waiting_for_input" },
      } as never),
    ).toBe(false);
  });

  it("status=skipped → false", () => {
    expect(isNodeWaitingForInput({ status: "skipped" } as never)).toBe(false);
  });

  it("status=running + outputData null → false", () => {
    expect(
      isNodeWaitingForInput({ status: "running", outputData: null } as never),
    ).toBe(false);
  });

  it("status=running + outputData.status=undefined → false", () => {
    expect(
      isNodeWaitingForInput({
        status: "running",
        outputData: { status: undefined },
      } as never),
    ).toBe(false);
  });

  it("status=running + outputData.status=completed → false (봉투가 다른 값)", () => {
    expect(
      isNodeWaitingForInput({
        status: "running",
        outputData: { status: "completed" },
      } as never),
    ).toBe(false);
  });

  // AI 대화 재개 턴 — LLM 호출 동안 행은 running, 봉투는 재개 스냅샷이다.
  // backend reconcilePreParkWaitingStatus 와 같은 조건이어야 한다.
  it.each(["running", "pending"])(
    "status=%s + outputData.status=resumed + meta.interactionType=ai_conversation → true (AI 재개 턴)",
    (status) => {
      expect(
        isNodeWaitingForInput({
          status,
          outputData: {
            status: "resumed",
            meta: { interactionType: "ai_conversation" },
          },
        } as never),
      ).toBe(true);
    },
  );

  it.each([
    ["form 의 resumed", "running", { status: "resumed", meta: { interactionType: "form" } }],
    ["interactionType 없는 resumed", "running", { status: "resumed", meta: {} }],
    ["meta 가 null 인 resumed", "running", { status: "resumed", meta: null }],
    [
      "종결 행의 AI 재개 스냅샷",
      "completed",
      { status: "resumed", meta: { interactionType: "ai_conversation" } },
    ],
  ])("%s → false", (_label, status, outputData) => {
    expect(isNodeWaitingForInput({ status, outputData } as never)).toBe(false);
  });
});

// backend `isAiResumedWaitingEnvelope`(ai-conversation-helpers.spec.ts)와 같은 케이스 표.
describe("isAiResumedWaitingEnvelope — backend 와 같은 케이스 표", () => {
  it("ai_conversation 재개 스냅샷은 대기다", () => {
    expect(
      isAiResumedWaitingEnvelope({
        status: "resumed",
        meta: { interactionType: "ai_conversation" },
      }),
    ).toBe(true);
  });

  it.each([
    ["form 의 resumed", { status: "resumed", meta: { interactionType: "form" } }],
    ["interactionType 없음", { status: "resumed", meta: {} }],
    ["meta null", { status: "resumed", meta: null }],
    ["null 봉투", null],
    [
      "resumed 아님",
      { status: "completed", meta: { interactionType: "ai_conversation" } },
    ],
  ])("대기가 아니다: %s", (_label, envelope) => {
    expect(isAiResumedWaitingEnvelope(envelope)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ai_conversation 분기 — 페이지 재진입 시 store.conversationMessages 가 reset
// 된 상태에서 REST 폴링만으로도 대화 timeline 이 채워져야 한다. WS 경로
// (`use-execution-events.ts:handleWaitingForInput`) 와 동등한 hydration.
// 데이터는 backend AI Agent handler 가 `NodeExecution.outputData.output.result
// .messages` 에 영속화 (3가지 shape 모두 지원: structured / legacy nested /
// legacy flat).
// ─────────────────────────────────────────────────────────────────────────────
describe("applyExecutionSnapshot — ai_conversation REST 스냅샷 hydration", () => {
  beforeEach(() => {
    useExecutionStore.setState({
      executionId: "exec-1",
      cancelledExecutionId: null,
      status: "running",
      nodeStatuses: new Map(),
      nodeResults: [],
      startedAt: "2026-04-01T00:00:00Z",
      waitingNodeId: null,
      waitingFormConfig: null,
      waitingButtonConfig: null,
      waitingConversationConfig: null,
      waitingInteractionType: null,
      selectedResultNodeId: null,
      conversationMessages: [],
      conversationCoverage: null,
      selectedConversationItemIndex: null,
    });
  });

  function aiNodeExec(
    outputData: Record<string, unknown>,
    overrides: Partial<Record<string, unknown>> = {},
  ): Record<string, unknown> {
    return {
      id: "ne-ai-1",
      executionId: "exec-1",
      nodeId: "ai-agent-node",
      nodeType: "ai_agent",
      status: "waiting_for_input",
      startedAt: "2026-04-01T00:00:00Z",
      outputData,
      ...overrides,
    };
  }

  it("빈 store + structured envelope `{config, output:{result:{messages}}, meta}` → conversationMessages 시드 + waitingConversationConfig 매핑", () => {
    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          aiNodeExec({
            config: { mode: "multi_turn", model: "test-model", maxTurns: 10 },
            output: {
              result: {
                messages: [
                  { role: "user", content: "안녕" },
                  { role: "assistant", content: "안녕하세요! 무엇을 도와드릴까요?" },
                  { role: "user", content: "오늘 날씨 알려줘" },
                  { role: "assistant", content: "현재 위치 기준으로 맑음입니다." },
                ],
                message: "현재 위치 기준으로 맑음입니다.",
                turnCount: 2,
                maxTurns: 10,
              },
            },
            status: "waiting_for_input",
            meta: { interactionType: "ai_conversation" },
          }),
        ],
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.waitingInteractionType).toBe("ai_conversation");
    expect(state.waitingNodeId).toBe("ai-agent-node");
    // handler config (mode/model/maxTurns) 와 output.result (turnCount/message)
    // 가 병합돼야 SummaryView 의 "단계 N / M" 카운터가 정상 동작한다.
    expect(state.waitingConversationConfig).toMatchObject({
      mode: "multi_turn",
      model: "test-model",
      maxTurns: 10,
      turnCount: 2,
      message: "현재 위치 기준으로 맑음입니다.",
    });
    expect(state.conversationMessages).toHaveLength(4);
    expect(state.conversationMessages[0]).toMatchObject({
      type: "user",
      content: "안녕",
      turnIndex: 1,
    });
    expect(state.conversationMessages[3]).toMatchObject({
      type: "assistant",
      content: "현재 위치 기준으로 맑음입니다.",
      turnIndex: 2,
    });
  });

  it("재진입 시나리오 — 같은 waiting 노드 + 빈 conversationMessages → 영속 outputData 에서 재시드 (early return 이 안전망 차단하지 않아야 함)", () => {
    // SPA 페이지 이동 후 재진입: store 의 waitingNodeId 는 Zustand singleton
    // 으로 보존되지만 conversationMessages 는 어떤 race / clear 사유로 비어
    // 있을 수 있다. snapshot 의 영속 outputData (DB) 에는 모든 messages 가
    // 들어있으므로 안전망이 재시드해야 timeline 이 부활한다.
    useExecutionStore.setState({
      status: "waiting_for_input",
      waitingNodeId: "ai-agent-node",
      waitingInteractionType: "ai_conversation",
      waitingConversationConfig: { mode: "multi_turn", model: "test-model" },
      conversationMessages: [], // ← 비어있는 상태
    });

    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          aiNodeExec({
            config: { mode: "multi_turn", model: "test-model", maxTurns: 10 },
            output: {
              result: {
                messages: [
                  { role: "user", content: "재진입 전 메시지 1" },
                  { role: "assistant", content: "재진입 전 응답 1" },
                  { role: "user", content: "재진입 전 메시지 2" },
                  { role: "assistant", content: "재진입 전 응답 2" },
                ],
                message: "재진입 전 응답 2",
                turnCount: 2,
                maxTurns: 10,
              },
            },
            status: "waiting_for_input",
            meta: { interactionType: "ai_conversation" },
          }),
        ],
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.conversationMessages).toHaveLength(4);
    expect(state.conversationMessages[0]?.content).toBe("재진입 전 메시지 1");
    expect(state.conversationMessages[3]?.content).toBe("재진입 전 응답 2");
  });

  it("재진입 시나리오 — 같은 waiting 노드 + store 에 메시지 보존 → 덮어쓰지 않음", () => {
    // 정상 SPA 재진입: store 가 메시지를 유지한 채 재구독한다. 저장된 대화에 새
    // 메시지가 없으므로 아무것도 붙이지 않는다(선택 인덱스 등 UI state 도 그대로다).
    useExecutionStore.setState({
      status: "waiting_for_input",
      waitingNodeId: "ai-agent-node",
      waitingInteractionType: "ai_conversation",
      conversationMessages: [
        { type: "user", content: "기존 메시지 A", turnIndex: 1 },
        { type: "assistant", content: "기존 응답 A", turnIndex: 1 },
      ],
      conversationCoverage: {
        nodeExecutionId: "ne-ai-1",
        startedAt: "2026-04-01T00:00:00Z",
        turnCount: 1,
        messages: [
          { role: "user", content: "snapshot 메시지" },
          { role: "assistant", content: "snapshot 응답" },
        ],
        itemCount: 2,
      },
      selectedConversationItemIndex: 1,
    });

    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          aiNodeExec({
            config: { mode: "multi_turn" },
            output: {
              result: {
                messages: [
                  { role: "user", content: "snapshot 메시지" },
                  { role: "assistant", content: "snapshot 응답" },
                ],
                message: "snapshot 응답",
                turnCount: 1,
                maxTurns: 10,
              },
            },
            status: "waiting_for_input",
            meta: { interactionType: "ai_conversation" },
          }),
        ],
      }),
    );

    const state = useExecutionStore.getState();
    // 기존 메시지 보존 + 선택 인덱스 보존
    expect(state.conversationMessages).toHaveLength(2);
    expect(state.conversationMessages[0]?.content).toBe("기존 메시지 A");
    expect(state.selectedConversationItemIndex).toBe(1);
  });

  it("재진입 시나리오 — form 노드는 early return 후 conversationMessages 재시드 안 함 (AI 분기 한정 안전망)", () => {
    // ai_conversation 이외의 interactionType (form/buttons) 은 외부에서
    // conversationMessages 가 의도적으로 비어있을 수 있으므로 안전망이
    // 작동하지 않아야 한다.
    useExecutionStore.setState({
      status: "waiting_for_input",
      waitingNodeId: "form-node",
      waitingInteractionType: "form",
      conversationMessages: [],
    });

    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          {
            id: "ne-form",
            executionId: "exec-1",
            nodeId: "form-node",
            nodeType: "form",
            status: "waiting_for_input",
            startedAt: "2026-04-01T00:00:00Z",
            // 비현실적이지만 가드 검증을 위해 messages 가 들어있는 outputData
            // 를 흘려보내도 ai_conversation 가드가 작동해 시드 차단.
            outputData: {
              config: { fields: [] },
              output: { result: { messages: [{ role: "user", content: "x" }] } },
              status: "waiting_for_input",
            },
          },
        ],
      }),
    );

    expect(useExecutionStore.getState().conversationMessages).toHaveLength(0);
  });

  it("legacy nested shape `{config, output:{messages}}` (result wrapper 없음) → 시드", () => {
    // Stage-5 이전 ai_agent / 다른 ai 노드가 남긴 envelope. parseHistoryMessages
    // 가 wrapper.messages 도 처리하므로 동일 경로로 hydrate 되어야 한다.
    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          aiNodeExec({
            config: { mode: "multi_turn" },
            output: {
              messages: [
                { role: "user", content: "Q-legacy-nested" },
                { role: "assistant", content: "A-legacy-nested" },
              ],
              message: "A-legacy-nested",
              turnCount: 1,
              maxTurns: 10,
            },
            status: "waiting_for_input",
            meta: { interactionType: "ai_conversation" },
          }),
        ],
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.conversationMessages).toHaveLength(2);
    expect(state.conversationMessages[0]?.content).toBe("Q-legacy-nested");
    expect(state.conversationMessages[1]?.content).toBe("A-legacy-nested");
  });

  it("legacy flat shape `{messages, ...}` (envelope wrapper 없음) → 시드", () => {
    // 매우 오래된 영속 데이터. structured envelope 도입 전 outputData 가
    // raw 평면 객체로 저장된 케이스. parseHistoryMessages 가 raw.messages
    // 를 그대로 읽고, interactionType 은 nodeType 으로 fallback 추론.
    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          aiNodeExec({
            messages: [
              { role: "user", content: "Q-flat" },
              { role: "assistant", content: "A-flat" },
            ],
            message: "A-flat",
            turnCount: 1,
            maxTurns: 10,
            status: "waiting_for_input",
          }),
        ],
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.waitingInteractionType).toBe("ai_conversation");
    expect(state.conversationMessages).toHaveLength(2);
    expect(state.conversationMessages[0]?.content).toBe("Q-flat");
    expect(state.conversationMessages[1]?.content).toBe("A-flat");
  });

  it("information_extractor 노드 타입도 ai_conversation 분기로 hydrate", () => {
    // inferInteractionTypeFromNodeType 가 information_extractor → ai_conversation
    // 으로 추론하므로 같은 경로로 시드되어야 한다.
    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          aiNodeExec(
            {
              config: { mode: "multi_turn" },
              output: {
                result: {
                  messages: [
                    { role: "user", content: "추출 대상" },
                    { role: "assistant", content: "추출 결과" },
                  ],
                  message: "추출 결과",
                  turnCount: 1,
                  maxTurns: 10,
                },
              },
              status: "waiting_for_input",
              // meta.interactionType 누락 → nodeType 으로 fallback 추론
            },
            { nodeType: "information_extractor", nodeId: "ie-node" },
          ),
        ],
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.waitingInteractionType).toBe("ai_conversation");
    expect(state.waitingNodeId).toBe("ie-node");
    expect(state.conversationMessages).toHaveLength(2);
  });

  it("store 가 이미 메시지를 갖고 있으면 덮어쓰지 않음 (WS 가 먼저 채운 timeline 보호)", () => {
    const messages = [
      { role: "user", content: "질문" },
      { role: "assistant", content: "응답" },
    ];
    const row = aiNodeExec({
      config: { mode: "multi_turn" },
      output: {
        result: { messages, message: "응답", turnCount: 1, maxTurns: 10 },
      },
      status: "waiting_for_input",
      meta: { interactionType: "ai_conversation" },
    }) as { id: string; startedAt: string };
    useExecutionStore.getState().setConversationMessages(
      [
        { type: "user", content: "질문", turnIndex: 1 },
        // 저장된 메시지에는 없는 값이 라이브 항목에 있다.
        { type: "assistant", content: "응답", turnIndex: 1, durationMs: 1200 },
      ],
      { nodeExecutionId: row.id, startedAt: row.startedAt, turnCount: 1, messages },
    );
    const before = useExecutionStore.getState().conversationMessages;

    applyExecutionSnapshot(
      createExec({ status: "waiting_for_input", nodeExecutions: [row] }),
    );

    expect(useExecutionStore.getState().conversationMessages).toBe(before);
  });

  it("meta.turnDebug → assistant 메시지에 model / usage / durationMs attach", () => {
    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          aiNodeExec({
            config: { mode: "multi_turn", model: "test-model" },
            output: {
              result: {
                messages: [
                  { role: "user", content: "Q" },
                  { role: "assistant", content: "A" },
                ],
                message: "A",
                turnCount: 1,
                maxTurns: 10,
              },
            },
            status: "waiting_for_input",
            meta: {
              interactionType: "ai_conversation",
              turnDebug: [
                {
                  turnIndex: 1,
                  llmCalls: [
                    {
                      requestPayload: { model: "test-model", messages: [] },
                      responsePayload: {
                        model: "test-model-resolved",
                        usage: { inputTokens: 10, outputTokens: 5 },
                      },
                      durationMs: 420,
                    },
                  ],
                },
              ],
            },
          }),
        ],
      }),
    );

    const assistant = useExecutionStore.getState().conversationMessages[1];
    expect(assistant?.type).toBe("assistant");
    expect(assistant?.metadata?.model).toBe("test-model-resolved");
    expect(assistant?.metadata?.inputTokens).toBe(10);
    expect(assistant?.metadata?.outputTokens).toBe(5);
    expect(assistant?.durationMs).toBe(420);
  });

  it("turnDebug 복수 turn — 각 assistant 메시지가 같은 turnIndex 의 llmCalls 와 매핑", () => {
    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          aiNodeExec({
            config: { mode: "multi_turn", model: "test-model" },
            output: {
              result: {
                messages: [
                  { role: "user", content: "Q1" },
                  { role: "assistant", content: "A1" },
                  { role: "user", content: "Q2" },
                  { role: "assistant", content: "A2" },
                ],
                message: "A2",
                turnCount: 2,
                maxTurns: 10,
              },
            },
            status: "waiting_for_input",
            meta: {
              interactionType: "ai_conversation",
              turnDebug: [
                {
                  turnIndex: 1,
                  llmCalls: [
                    {
                      responsePayload: { model: "test-model", usage: { inputTokens: 5, outputTokens: 3 } },
                      durationMs: 100,
                    },
                  ],
                },
                {
                  turnIndex: 2,
                  llmCalls: [
                    {
                      responsePayload: { model: "test-model", usage: { inputTokens: 8, outputTokens: 4 } },
                      durationMs: 200,
                    },
                  ],
                },
              ],
            },
          }),
        ],
      }),
    );

    const items = useExecutionStore.getState().conversationMessages;
    expect(items).toHaveLength(4);
    const turn1Assistant = items[1];
    const turn2Assistant = items[3];
    expect(turn1Assistant?.durationMs).toBe(100);
    expect(turn1Assistant?.metadata?.outputTokens).toBe(3);
    expect(turn2Assistant?.durationMs).toBe(200);
    expect(turn2Assistant?.metadata?.outputTokens).toBe(4);
  });

  it("inconsistent snapshot (status=running + ai_agent waiting) — reconcile 후 hydration", () => {
    // Phase 1 reconcile (status=running + 노드는 waiting) 분기에서도 ai_conversation
    // 메시지가 정상 시드되어야 한다. ai_agent 노드의 inconsistent snapshot 케이스.
    useExecutionStore.setState({
      status: "running",
      waitingNodeId: null,
      waitingInteractionType: null,
    });

    applyExecutionSnapshot(
      createExec({
        status: "running", // stale — 실제 backend 는 waiting
        nodeExecutions: [
          aiNodeExec({
            config: { mode: "multi_turn" },
            output: {
              result: {
                messages: [
                  { role: "user", content: "재진입 메시지" },
                  { role: "assistant", content: "응답" },
                ],
                message: "응답",
                turnCount: 1,
                maxTurns: 10,
              },
            },
            status: "waiting_for_input",
            meta: { interactionType: "ai_conversation" },
          }),
        ],
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.status).toBe("waiting_for_input");
    expect(state.waitingInteractionType).toBe("ai_conversation");
    expect(state.conversationMessages).toHaveLength(2);
  });

  it("messages 가 비어있을 때 — store 의 selectedConversationItemIndex 가 영향받지 않음", () => {
    // setConversationMessages 는 호출 시 selectedConversationItemIndex 를 reset
    // 할 수 있다 (배열 길이로 clamp). 빈 messages 면 setConversationMessages 가
    // 아예 호출되지 않아야 한다 — 그렇지 않으면 user 의 메시지 선택이 wipe.
    useExecutionStore.setState({
      conversationMessages: [
        { type: "user", content: "기존", turnIndex: 1 },
        { type: "assistant", content: "기존 응답", turnIndex: 1 },
      ],
      selectedConversationItemIndex: 1,
    });

    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          aiNodeExec({
            config: { mode: "multi_turn" },
            output: {
              result: {
                messages: [],
                message: "",
                turnCount: 0,
                maxTurns: 10,
              },
            },
            status: "waiting_for_input",
            meta: { interactionType: "ai_conversation" },
          }),
        ],
      }),
    );

    const state = useExecutionStore.getState();
    // store 는 이미 메시지가 있어 덮어쓰지 않음. 그리고 빈 messages 인 경우엔
    // 어차피 setConversationMessages 가 호출되지 않으므로 selectedIndex 보존.
    expect(state.conversationMessages).toHaveLength(2);
    expect(state.selectedConversationItemIndex).toBe(1);
  });
});

// §7 인-에디터 실행 히스토리 — 과거 실행 적재 orchestration
describe("loadHistoricalExecution (§7 / §10.10)", () => {
  beforeEach(() => {
    useExecutionStore.getState().reset();
  });

  it("startHistoryView → applyExecutionSnapshot 으로 store 를 과거 실행으로 hydrate", () => {
    const execution = createExec({
      id: "hist-1",
      status: "completed",
      startedAt: "2026-06-15T10:00:00.000Z",
      finishedAt: "2026-06-15T10:00:03.000Z",
      durationMs: 3200,
      nodeExecutions: [
        {
          id: "ne-1",
          executionId: "hist-1",
          nodeId: "node-a",
          status: "completed",
          startedAt: "2026-06-15T10:00:00.500Z",
          finishedAt: "2026-06-15T10:00:01.000Z",
          durationMs: 500,
          inputData: { in: 1 },
          outputData: { out: 2 },
          error: null,
          retryCount: 0,
          parentNodeExecutionId: null,
          node: { id: "node-a", type: "ai_agent", label: "Agent A" },
        },
      ],
    }) as unknown as ExecutionData;

    loadHistoricalExecution(execution);

    const state = useExecutionStore.getState();
    // executionId 세팅 → 드로어 Re-run·상세 조회 동작 가능 (terminal 이라
    // applyExecutionSnapshot 단독으로는 세팅 안 됨 — startHistoryView 가 채움).
    expect(state.executionId).toBe("hist-1");
    // 과거 실행의 실제 시작 시각 보존 (now 아님).
    expect(state.startedAt).toBe("2026-06-15T10:00:00.000Z");
    expect(state.status).toBe("completed");
    // 호출 순서 검증: startHistoryView 가 nodeResults 를 비우므로, 만약
    // applyExecutionSnapshot 이 startHistoryView 보다 먼저 실행됐다면 결과가
    // 지워져 length 0 이 된다. length 1 = startHistoryView → applyExecutionSnapshot
    // 순서가 지켜졌다는 증거 (순서 역전 시 이 단언이 실패).
    expect(state.nodeResults).toHaveLength(1);
    expect(state.nodeResults[0]).toMatchObject({
      nodeId: "node-a",
      nodeExecutionId: "ne-1",
      outputData: { out: 2 },
    });
    expect(state.nodeStatuses.get("node-a")?.status).toBe("completed");
  });
});

// 실시간 이벤트를 놓친 화면(재연결 · 폴링)과 지난 실행을 여는 화면은 노드 행의 `error` 로 기본 출력을 가린다.
describe("기본 출력으로 끝난 노드의 에러", () => {
  const defaultOutputExec = () =>
    createExec({
      status: "completed",
      nodeExecutions: [
        {
          id: "ne-1",
          executionId: "exec-1",
          nodeId: "node-a",
          status: "completed",
          startedAt: "2026-04-01T00:00:00.500Z",
          finishedAt: "2026-04-01T00:00:01.000Z",
          durationMs: 500,
          inputData: null,
          outputData: { fallback: true },
          error: { message: "upstream timed out" },
          retryCount: 0,
          parentNodeExecutionId: null,
          node: { id: "node-a", type: "http_request", label: "주문 조회" },
        },
      ],
    }) as unknown as ExecutionData;

  beforeEach(() => {
    useExecutionStore.getState().reset();
  });

  it.each([
    [
      "스냅샷 · 폴링",
      () => {
        useExecutionStore.getState().startExecution("exec-1");
        applyExecutionSnapshot(defaultOutputExec());
      },
    ],
    ["실행 이력", () => loadHistoricalExecution(defaultOutputExec())],
  ])("%s 경로가 노드 상태와 결과에 함께 싣는다", (_name, load) => {
    load();

    const { nodeStatuses, nodeResults } = useExecutionStore.getState();
    const expected = { status: "completed", error: "upstream timed out" };
    expect(nodeStatuses.get("node-a")).toMatchObject(expected);
    expect(nodeResults).toMatchObject([{ nodeId: "node-a", ...expected }]);
    expect(usedDefaultOutput(nodeResults[0])).toBe(true);
  });
});

describe("isTerminalServerExecutionStatus", () => {
  it.each(["completed", "failed", "cancelled"] as const)(
    "%s 는 종결 상태다",
    (status) => {
      expect(isTerminalServerExecutionStatus(status)).toBe(true);
    },
  );

  it.each(["pending", "running", "waiting_for_input"] as const)(
    "%s 는 종결 상태가 아니다",
    (status) => {
      expect(isTerminalServerExecutionStatus(status)).toBe(false);
    },
  );
});

// CLE-T-GKVH1B — 마지막 턴 재시도 ack 가 성공하면 실행은 재시도 턴이 끝날 때까지 `failed` 다
// (CLE-EXEC-STATE-RETRY 재진입 흐름). 그동안 받은 `failed` 응답이 「아직 재시도 중」인지
// 「다시 실패」인지 새 노드 실행 행으로 가르고, 턴이 끝난 뒤의 `running` · `waiting_for_input`
// 응답은 store 에 반영한다.
describe("applyExecutionSnapshot — 마지막 턴 재시도를 따라간다", () => {
  const AI_NODE = "ai-agent-node";
  const RETRIED = "ne-retried";
  const SPAWNED = "ne-spawned";

  const failedOutput = {
    config: { mode: "multi_turn" },
    output: {
      result: {
        messages: [
          { role: "user", content: "안녕" },
          { role: "assistant", content: "안녕하세요" },
          { role: "user", content: "날씨 알려줘" },
        ],
      },
      error: {
        code: "LLM_RATE_LIMITED",
        message: "LLM 429",
        details: { retryable: true },
      },
    },
    status: "failed",
    meta: { interactionType: "ai_conversation" },
  };

  function retriedRow(overrides: Record<string, unknown> = {}) {
    return {
      id: RETRIED,
      executionId: "exec-1",
      nodeId: AI_NODE,
      nodeType: "ai_agent",
      status: "failed",
      startedAt: "2026-04-01T00:00:01Z",
      error: { message: "LLM 429" },
      outputData: failedOutput,
      ...overrides,
    };
  }

  function spawnedRow(
    status: string,
    outputData: unknown = null,
    overrides: Record<string, unknown> = {},
  ) {
    return {
      id: SPAWNED,
      executionId: "exec-1",
      nodeId: AI_NODE,
      nodeType: "ai_agent",
      status,
      startedAt: "2026-04-01T00:00:10Z",
      outputData,
      ...overrides,
    };
  }

  const waitingOutput = {
    config: { mode: "multi_turn", maxTurns: 10 },
    output: {
      result: {
        messages: [
          { role: "user", content: "안녕" },
          { role: "assistant", content: "안녕하세요" },
          { role: "user", content: "날씨 알려줘" },
          { role: "assistant", content: "맑음입니다" },
        ],
        turnCount: 2,
      },
    },
    status: "waiting_for_input",
    meta: { interactionType: "ai_conversation" },
  };

  /** WS 로 대화와 실패를 받은 뒤 [다시 시도] 를 눌러 ack 가 성공한 store. */
  function arrangeRetryAccepted() {
    const store = useExecutionStore.getState();
    store.reset();
    store.startExecution("exec-1");
    store.addNodeResult({
      nodeExecutionId: RETRIED,
      nodeId: AI_NODE,
      nodeLabel: "AI Agent",
      nodeType: "ai_agent",
      nodeCategory: "ai",
      status: "failed",
      outputData: failedOutput,
      startedAt: "2026-04-01T00:00:01Z",
    });
    store.updateNodeStatus(AI_NODE, { status: "failed", error: "LLM 429" });
    store.setConversationMessages([
      { type: "user", content: "안녕", turnIndex: 1 },
      { type: "assistant", content: "안녕하세요", turnIndex: 1 },
      { type: "user", content: "날씨 알려줘", turnIndex: 2 },
    ], null);
    store.failExecution("LLM 429");
    store.setWaitingAiResponse(true);
    store.markLastTurnRetryPending(RETRIED);
  }

  beforeEach(() => {
    arrangeRetryAccepted();
  });

  it("재시도 턴이 도는 동안(실행 failed · 새 행 running)은 failed 를 다시 적용하지 않고 기다린다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "failed",
        error: null,
        nodeExecutions: [retriedRow(), spawnedRow("running")],
      }) as unknown as ExecutionData,
    );
    const state = useExecutionStore.getState();
    expect(state.status).toBe("failed");
    expect(state.pendingLastTurnRetry).toEqual({ nodeExecutionId: RETRIED });
    expect(state.isWaitingAiResponse).toBe(true);
    // 새 행은 타임라인에 들어간다.
    expect(state.nodeResults.map((r) => r.nodeExecutionId)).toEqual([
      RETRIED,
      SPAWNED,
    ]);
  });

  it("시각 표기가 달라도 시각 순서로 새 행을 가린다(밀리초가 붙은 표기)", () => {
    applyExecutionSnapshot(
      createExec({
        status: "failed",
        error: null,
        nodeExecutions: [
          retriedRow({ startedAt: "2026-04-01T00:00:01Z" }),
          // 문자열로 비교하면 "…01.500Z" < "…01Z" 라 앞서 보이지만 시각으로는 0.5초 뒤다.
          spawnedRow("running", null, { startedAt: "2026-04-01T00:00:01.500Z" }),
        ],
      }) as unknown as ExecutionData,
    );
    // 새 행이 아직 도는 중이라 기다린다.
    expect(useExecutionStore.getState().pendingLastTurnRetry).toEqual({
      nodeExecutionId: RETRIED,
    });
  });

  it("새 행의 시작 시각을 파싱하지 못하면 새 행으로 보지 않고 실패로 마감한다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "failed",
        nodeExecutions: [
          retriedRow(),
          spawnedRow("running", null, { startedAt: "not-a-date" }),
        ],
      }) as unknown as ExecutionData,
    );
    const state = useExecutionStore.getState();
    expect(state.status).toBe("failed");
    expect(state.pendingLastTurnRetry).toBeNull();
  });

  it("새 행이 끝났어도 실행이 아직 failed 면(턴 끝 전이 직전) 계속 기다린다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "failed",
        nodeExecutions: [retriedRow(), spawnedRow("completed", waitingOutput)],
      }) as unknown as ExecutionData,
    );
    const state = useExecutionStore.getState();
    expect(state.pendingLastTurnRetry).toEqual({ nodeExecutionId: RETRIED });
    expect(state.isWaitingAiResponse).toBe(true);
  });

  it("재시도 턴이 park 하면(waiting_for_input) 입력 대기로 넘어가고 노드 상태도 대기로 바꾼다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          retriedRow(),
          spawnedRow("waiting_for_input", waitingOutput),
        ],
      }) as unknown as ExecutionData,
    );
    const state = useExecutionStore.getState();
    expect(state.status).toBe("waiting_for_input");
    expect(state.waitingNodeId).toBe(AI_NODE);
    expect(state.waitingInteractionType).toBe("ai_conversation");
    // WS 의 `execution.waiting_for_input` 처리와 같이 failed 노드 상태를 대기로 바꾼다.
    expect(state.nodeStatuses.get(AI_NODE)?.status).toBe("waiting_for_input");
    expect(state.pendingLastTurnRetry).toBeNull();
    expect(state.isWaitingAiResponse).toBe(false);
  });

  it("재시도 턴이 그래프를 이어 가면(running) 실행 중으로 돌리고 응답 대기 표시를 끈다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [retriedRow(), spawnedRow("completed", waitingOutput)],
      }) as unknown as ExecutionData,
    );
    const state = useExecutionStore.getState();
    expect(state.status).toBe("running");
    expect(state.pendingLastTurnRetry).toBeNull();
    expect(state.isWaitingAiResponse).toBe(false);
    expect(state.nodeStatuses.get(AI_NODE)?.status).toBe("completed");
  });

  it("재시도 턴이 다시 실패하면 실패로 마감하고 기다림을 끝낸다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "failed",
        error: { message: "LLM 500" },
        nodeExecutions: [
          retriedRow(),
          spawnedRow("failed", failedOutput, { error: { message: "LLM 500" } }),
        ],
      }) as unknown as ExecutionData,
    );
    const state = useExecutionStore.getState();
    expect(state.status).toBe("failed");
    expect(state.pendingLastTurnRetry).toBeNull();
    expect(state.isWaitingAiResponse).toBe(false);
    expect(state.nodeStatuses.get("__execution__")?.error).toBe("LLM 500");
  });

  it("completed 응답이면 완료로 마감한다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "completed",
        nodeExecutions: [retriedRow(), spawnedRow("completed", waitingOutput)],
      }) as unknown as ExecutionData,
    );
    const state = useExecutionStore.getState();
    expect(state.status).toBe("completed");
    expect(state.pendingLastTurnRetry).toBeNull();
  });

  it("cancelled 응답이면 실패로 마감한다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "cancelled",
        nodeExecutions: [retriedRow(), spawnedRow("cancelled")],
      }) as unknown as ExecutionData,
    );
    const state = useExecutionStore.getState();
    expect(state.status).toBe("failed");
    expect(state.pendingLastTurnRetry).toBeNull();
  });

  it("재시도한 행을 응답에서 찾지 못하면 기다리지 않고 실패로 마감한다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "failed",
        error: { message: "LLM 429" },
        nodeExecutions: [spawnedRow("running")],
      }) as unknown as ExecutionData,
    );
    expect(useExecutionStore.getState().pendingLastTurnRetry).toBeNull();
  });

  it("새 행이 아직 보이지 않으면 기다리지 않고 실패로 마감한다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "failed",
        error: { message: "LLM 429" },
        nodeExecutions: [retriedRow()],
      }) as unknown as ExecutionData,
    );
    const state = useExecutionStore.getState();
    expect(state.pendingLastTurnRetry).toBeNull();
    expect(state.isWaitingAiResponse).toBe(false);
  });

  it("같은 노드의 앞선 반복 행은 새 행으로 보지 않는다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "failed",
        error: { message: "LLM 429" },
        nodeExecutions: [
          spawnedRow("running", null, {
            id: "ne-earlier",
            startedAt: "2026-04-01T00:00:00Z",
          }),
          retriedRow(),
        ],
      }) as unknown as ExecutionData,
    );
    expect(useExecutionStore.getState().pendingLastTurnRetry).toBeNull();
  });

  it("서버가 재시도 중이라고 알리면(종료 시각이 빈 failed) 새 행을 가리지 못해도 기다린다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "failed",
        finishedAt: null,
        nodeExecutions: [retriedRow()],
      }) as unknown as ExecutionData,
    );
    const state = useExecutionStore.getState();
    // 이 화면에서 보낸 재시도의 행 ID 와 응답 대기 표시를 그대로 둔다.
    expect(state.pendingLastTurnRetry).toEqual({ nodeExecutionId: RETRIED });
    expect(state.isWaitingAiResponse).toBe(true);
  });

  it("재시도를 보내지 않은 failed store 는 running 응답을 반영하지 않는다(실행 상세 화면의 기존 동작)", () => {
    useExecutionStore.setState({ pendingLastTurnRetry: null });
    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [retriedRow(), spawnedRow("running")],
      }) as unknown as ExecutionData,
    );
    expect(useExecutionStore.getState().status).toBe("failed");
  });
});

// CLE-T-5P1ADY · CLE-T-RSXC52 — 실행 이벤트를 받지 못한 사이 끝난 턴은 저장된 대화에서 붙인다. 에디터 REST
// 폴링 · 재연결 스냅샷 · 실행 상세 화면이 같은 규칙을 쓴다(CLE-EXEC-HYDRATION 「저장된 대화의 새 턴」).
describe("applyExecutionSnapshot — 저장된 대화의 새 턴", () => {
  const AI_NODE_ID = "ai-agent-node";

  const settledTurn1 = [
    { type: "user" as const, content: "안녕", turnIndex: 1 },
    { type: "assistant" as const, content: "안녕하세요", turnIndex: 1 },
  ];
  const optimisticTurn2 = {
    type: "user" as const,
    content: "날씨 알려줘",
    turnIndex: 2,
    timestamp: "2026-04-01T00:00:05Z",
    optimisticPending: true,
  };

  function persistedMessages(turns: number): RawMessage[] {
    const all = [
      { role: "user", content: "안녕" },
      { role: "assistant", content: "안녕하세요" },
      { role: "user", content: "날씨 알려줘" },
      { role: "assistant", content: "맑아요" },
    ];
    return all.slice(0, turns * 2);
  }

  function aiRow(
    messages: RawMessage[],
    phase: "parked" | "resumed",
  ): Record<string, unknown> {
    return {
      id: "ne-ai-1",
      executionId: "exec-1",
      nodeId: AI_NODE_ID,
      nodeType: "ai_agent",
      status: phase === "parked" ? "waiting_for_input" : "running",
      startedAt: "2026-04-01T00:00:00Z",
      outputData: {
        config: { mode: "multi_turn" },
        output: { result: { messages, turnCount: messages.length / 2, maxTurns: 10 } },
        status: phase === "parked" ? "waiting_for_input" : "resumed",
        meta: { interactionType: "ai_conversation" },
      },
    };
  }

  function waitingSnapshot(
    rowMessages: RawMessage[],
    phase: "parked" | "resumed" = "parked",
  ): ExecutionData {
    return createExec({
      status: phase === "parked" ? "waiting_for_input" : "running",
      nodeExecutions: [aiRow(rowMessages, phase)],
    }) as unknown as ExecutionData;
  }

  beforeEach(() => {
    useExecutionStore.getState().reset();
    useExecutionStore.setState({
      executionId: "exec-1",
      status: "waiting_for_input",
      startedAt: "2026-04-01T00:00:00Z",
      waitingNodeId: AI_NODE_ID,
      waitingInteractionType: "ai_conversation",
      waitingConversationConfig: { mode: "multi_turn" },
    });
    useExecutionStore.getState().setConversationMessages(settledTurn1, {
      nodeExecutionId: "ne-ai-1",
      startedAt: "2026-04-01T00:00:00Z",
      turnCount: 1,
      messages: persistedMessages(1),
    });
    useExecutionStore.getState().addConversationMessage(optimisticTurn2);
    useExecutionStore.getState().setWaitingAiResponse(true);
  });

  it("저장된 대화가 화면보다 앞서 있으면 새 메시지를 붙이고 응답 대기 표시를 끈다", () => {
    applyExecutionSnapshot(waitingSnapshot(persistedMessages(2)));

    const state = useExecutionStore.getState();
    expect(state.conversationMessages.map((m) => m.content)).toEqual([
      "안녕",
      "안녕하세요",
      "날씨 알려줘",
      "맑아요",
    ]);
    expect(state.conversationMessages.some((m) => m.optimisticPending)).toBe(false);
    expect(state.isWaitingAiResponse).toBe(false);
    expect(state.waitingNodeId).toBe(AI_NODE_ID);
  });

  it("저장된 대화가 앞서 있지 않으면 화면의 대화와 응답 대기 표시를 그대로 둔다", () => {
    applyExecutionSnapshot(waitingSnapshot(persistedMessages(1)));

    const state = useExecutionStore.getState();
    expect(state.conversationMessages).toHaveLength(3);
    expect(state.conversationMessages[2]).toMatchObject({ optimisticPending: true });
    expect(state.isWaitingAiResponse).toBe(true);
  });

  it("턴을 처리하는 중(resumed 봉투)이면 보낸 메시지를 반영하고 응답 대기 표시는 둔다", () => {
    const rowMessages = [
      ...persistedMessages(1),
      { role: "user", content: "날씨 알려줘" },
    ];
    applyExecutionSnapshot(waitingSnapshot(rowMessages, "resumed"));

    const state = useExecutionStore.getState();
    expect(state.conversationMessages.map((m) => m.content)).toEqual([
      "안녕",
      "안녕하세요",
      "날씨 알려줘",
    ]);
    // 보낸 메시지의 `execution.user_message` 가 뒤늦게 와도 같은 항목으로 맞춘다.
    expect(state.conversationMessages[2]).toMatchObject({ optimisticPending: true });
    useExecutionStore.getState().appendOptimisticUserMessage({
      content: "날씨 알려줘",
      receivedAt: "2026-04-01T00:00:06Z",
    });
    expect(useExecutionStore.getState().conversationMessages).toHaveLength(3);
    expect(state.isWaitingAiResponse).toBe(true);
  });

  it("빠진 폼만 붙인 뒤에도 보낸 메시지를 아직 반영하지 않은 것으로 둔다", () => {
    const withForm = aiRow(persistedMessages(1), "parked");
    const outputData = withForm.outputData as {
      output: { result: Record<string, unknown> };
    };
    outputData.output.result.presentations = [
      { type: "form", toolCallId: "call_1", payload: { fields: [] } },
    ];
    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [withForm],
      }) as unknown as ExecutionData,
    );
    const attached = useExecutionStore.getState();
    expect(attached.conversationMessages[1].presentations).toHaveLength(1);
    expect(attached.conversationMessages).toHaveLength(3);
    expect(attached.conversationMessages[2]).toMatchObject({
      content: "날씨 알려줘",
      optimisticPending: true,
    });
    expect(attached.isWaitingAiResponse).toBe(true);

    applyExecutionSnapshot(waitingSnapshot(persistedMessages(2)));

    expect(
      useExecutionStore.getState().conversationMessages.map((m) => m.content),
    ).toEqual(["안녕", "안녕하세요", "날씨 알려줘", "맑아요"]);
  });

  it("화면의 대기가 언제 시작했는지 모르면 턴을 처리하는 다른 노드로 대기 표시를 옮긴다", () => {
    useExecutionStore.setState({ waitingNodeId: "other-node" });
    const row = {
      ...aiRow(
        [...persistedMessages(1), { role: "user", content: "날씨 알려줘" }],
        "resumed",
      ),
      status: "waiting_for_input",
    };

    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [row],
      }) as unknown as ExecutionData,
    );

    const state = useExecutionStore.getState();
    expect(state.waitingNodeId).toBe(AI_NODE_ID);
    expect(state.isWaitingAiResponse).toBe(true);
    expect(state.conversationCoverage?.messages).toHaveLength(3);
  });

  it("store 가 실행 중으로 넘어간 뒤 같은 노드가 다시 대기해도 새 메시지를 붙인다", () => {
    // 폴링이 턴 사이의 running 응답을 받아 `resumeFromConversation` 으로 대기 표시를 지운 뒤다.
    useExecutionStore.getState().resumeFromConversation();
    expect(useExecutionStore.getState().conversationMessages).toHaveLength(3);

    applyExecutionSnapshot(waitingSnapshot(persistedMessages(2)));

    const state = useExecutionStore.getState();
    expect(state.status).toBe("waiting_for_input");
    expect(state.waitingNodeId).toBe(AI_NODE_ID);
    expect(state.conversationMessages).toHaveLength(4);
    expect(state.conversationMessages[3]?.content).toBe("맑아요");
  });

  it("form 대기에는 대화 갱신을 하지 않는다", () => {
    useExecutionStore.setState({ waitingInteractionType: "form" });
    const before = useExecutionStore.getState().conversationMessages;
    const snapshot = createExec({
      status: "waiting_for_input",
      nodeExecutions: [
        {
          ...aiRow(persistedMessages(2), "parked"),
          outputData: {
            config: {},
            output: { result: { messages: persistedMessages(2) } },
            status: "waiting_for_input",
            meta: { interactionType: "form" },
          },
        },
      ],
    }) as unknown as ExecutionData;

    applyExecutionSnapshot(snapshot);

    expect(useExecutionStore.getState().conversationMessages).toBe(before);
  });

  // 카드 응답을 보내면 화면 언어의 버튼 이름을 사용자 메시지로 넣는다. 실패를 알기 전에 재개 스냅샷이 오면
  // 새 메시지를 붙이면서 그 항목의 객체가 바뀔 수 있다.
  describe("보낸 카드 응답의 실패가 재개 스냅샷보다 늦게 올 때", () => {
    const CARDS = [{ caseId: "case-1", actionId: "act-1", version: 1, values: [] }];
    const cardItem = {
      type: "user" as const,
      content: "Confirm",
      turnIndex: 2,
      timestamp: "2026-04-01T00:00:05Z",
      optimisticPending: true,
      viaCard: true,
    };
    let reply: SentPromptReply;

    beforeEach(() => {
      useExecutionStore.setState({
        waitingInteractionType: "sop_confirmation",
        waitingConversationConfig: { pendingConfirmations: CARDS },
        conversationMessages: settledTurn1,
      });
      const sent = captureSentPromptReply(useExecutionStore.getState(), cardItem, {});
      if (!sent) throw new Error("떠 있는 카드가 없다");
      reply = sent;
      const store = useExecutionStore.getState();
      store.addConversationMessage(cardItem);
      store.resumeFromSopConfirmation();
    });

    const contents = () =>
      useExecutionStore.getState().conversationMessages.map((m) => m.content);
    const cards = () =>
      (
        useExecutionStore.getState().waitingConversationConfig as Record<
          string,
          unknown
        >
      ).pendingConfirmations;

    it("아직 처리되지 않은 카드 응답은 턴 번호를 다시 매긴 뒤에도 뺀다", () => {
      const { epoch } = useExecutionStore.getState().promptRender;
      // 다른 탭에서 보낸 메시지를 서버가 먼저 처리한다.
      useExecutionStore.getState().appendOptimisticUserMessage({
        content: "다른 탭",
        receivedAt: "2026-04-01T00:00:06Z",
      });
      applyExecutionSnapshot(
        waitingSnapshot(
          [...persistedMessages(1), { role: "user", content: "다른 탭" }],
          "resumed",
        ),
      );
      expect(contents()).toEqual(["안녕", "안녕하세요", "다른 탭", "Confirm"]);
      expect(useExecutionStore.getState().conversationMessages[3].turnIndex).toBe(3);
      expect(useExecutionStore.getState().promptRender.epoch).toBe(epoch);

      useExecutionStore.getState().settleFailedPromptReply(reply, true);

      expect(contents()).toEqual(["안녕", "안녕하세요", "다른 탭"]);
      expect(useExecutionStore.getState().conversationCoverage?.itemCount).toBe(3);
      expect(cards()).toBe(CARDS);
    });

    it("저장된 메시지와 짝지은 카드 응답은 서버가 처리한 것이라 빼지 않는다", () => {
      applyExecutionSnapshot(
        waitingSnapshot(
          [...persistedMessages(1), { role: "user", content: "확인" }],
          "resumed",
        ),
      );
      const before = useExecutionStore.getState();
      expect(contents()).toEqual(["안녕", "안녕하세요", "확인"]);
      expect(before.conversationCoverage?.itemCount).toBe(3);

      before.settleFailedPromptReply(reply, true);

      const after = useExecutionStore.getState();
      expect(after.conversationMessages).toEqual(before.conversationMessages);
      expect(after.conversationCoverage).toEqual(before.conversationCoverage);
      expect(cards()).toBe(CARDS);
    });
  });

  describe("어느 노드 실행 행의 응답인지", () => {
    const LATER = "2026-04-01T00:01:00Z";
    const contents = () =>
      useExecutionStore.getState().conversationMessages.map((m) => m.content);

    /** 같은 노드 또는 다른 노드가 새로 시작한 행의 대기 응답 */
    function otherRow(
      overrides: Record<string, unknown>,
      messages: RawMessage[],
    ): ExecutionData {
      return createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          { ...aiRow(messages, "parked"), id: "ne-ai-2", ...overrides },
        ],
      }) as unknown as ExecutionData;
    }
    /** 두 번째 메시지(`optimisticTurn2`)를 보낸 턴이 실패해 화면에 에러 줄이 붙은 상태로 만든다. */
    function failTurn2(): void {
      const store = useExecutionStore.getState();
      store.addNodeResult({
        nodeExecutionId: "ne-ai-1",
        nodeId: AI_NODE_ID,
        nodeLabel: "AI Agent",
        nodeType: "ai_agent",
        nodeCategory: "ai",
        status: "failed",
        outputData: null,
        startedAt: "2026-04-01T00:00:00Z",
      });
      store.addConversationMessage(
        makeSystemErrorItem({
          code: "LLM_CALL_FAILED",
          message: "시간 초과",
          retryable: true,
          nodeId: AI_NODE_ID,
          nodeLabel: "AI Agent",
          nodeExecutionId: "ne-ai-1",
          rowId: "ne-ai-1",
        }),
      );
    }
    const nextNodeMessages: RawMessage[] = [
      { role: "user", content: "안녕", source: "injected" },
      { role: "assistant", content: "안녕하세요", source: "injected" },
      { role: "user", content: "주문 조회" },
      { role: "assistant", content: "조회했습니다" },
    ];

    it("저장된 턴 수가 반영한 것보다 작은 늦은 응답은 붙이지 않는다", () => {
      // 메모리 압축으로 첫 턴이 빠진 대화를 반영했다. 압축하기 전의 응답은 첫 턴부터 있어 겹치는 자리가 없다.
      const compacted: RawMessage[] = [
        ...persistedMessages(2).slice(2),
        { role: "user", content: "내일은" },
        { role: "assistant", content: "비가 와요" },
      ];
      useExecutionStore
        .getState()
        .setConversationMessages(messagesToConversationItems(compacted), {
          nodeExecutionId: "ne-ai-1",
          startedAt: "2026-04-01T00:00:00Z",
          turnCount: 3,
          messages: compacted,
        });
      const before = useExecutionStore.getState().conversationMessages;

      applyExecutionSnapshot(waitingSnapshot(persistedMessages(2)));

      expect(useExecutionStore.getState().conversationMessages).toBe(before);
    });

    it("같은 응답을 다시 받아도 메시지가 늘지 않는다", () => {
      applyExecutionSnapshot(waitingSnapshot(persistedMessages(2)));
      const before = useExecutionStore.getState().conversationMessages;

      applyExecutionSnapshot(waitingSnapshot(persistedMessages(2)));

      expect(useExecutionStore.getState().conversationMessages).toBe(before);
    });

    it("더 늦게 시작한 다른 노드의 대화는 앞 노드에서 주입한 메시지를 빼고 뒤에 붙인다", () => {
      useExecutionStore.getState().setConversationMessages(settledTurn1, {
        nodeExecutionId: "ne-ai-1",
        startedAt: "2026-04-01T00:00:00Z",
        turnCount: 1,
        messages: persistedMessages(1),
      });

      const next = otherRow({ nodeId: "ai-2", startedAt: LATER }, nextNodeMessages);
      applyExecutionSnapshot(next);
      expect(contents()).toEqual([
        "안녕",
        "안녕하세요",
        "주문 조회",
        "조회했습니다",
      ]);

      // 이제 이 행이 기준이다. 주입한 메시지를 새 메시지로 다시 보지 않는다.
      applyExecutionSnapshot(next);
      expect(contents()).toHaveLength(4);
    });

    it.each([
      ["먼저 시작한", "2026-03-31T23:59:00Z"],
      ["같은 시각에 시작한", "2026-04-01T00:00:00Z"],
      ["시작 시각을 모르는", undefined],
    ])("%s 다른 행의 대화는 붙이지 않는다", (_label, startedAt) => {
      const before = useExecutionStore.getState().conversationMessages;

      applyExecutionSnapshot(
        otherRow({ nodeId: "ai-2", startedAt }, nextNodeMessages),
      );

      expect(useExecutionStore.getState().conversationMessages).toBe(before);
    });

    it("화면에 반영한 행의 시작 시각을 모르면 다른 행의 대화를 붙이지 않는다", () => {
      useExecutionStore.getState().setConversationMessages(settledTurn1, {
        nodeExecutionId: "ne-ai-1",
        messages: persistedMessages(1),
      });

      applyExecutionSnapshot(
        otherRow({ nodeId: "ai-2", startedAt: LATER }, nextNodeMessages),
      );

      expect(contents()).toEqual(["안녕", "안녕하세요"]);
    });

    it("대화를 채운 행을 모르면 저장된 메시지를 주입한 것만 빼고 붙인다", () => {
      // 폼 · 버튼 노드의 대기 이벤트가 앞선 대화 스레드로 화면을 채운 뒤다. 어느 AI 노드의 메시지도 아니다.
      useExecutionStore.setState({ conversationCoverage: null });
      useExecutionStore.getState().setConversationMessages(settledTurn1, null);

      applyExecutionSnapshot(
        otherRow({ nodeId: "ai-2", startedAt: LATER }, nextNodeMessages),
      );

      expect(contents()).toEqual([
        "안녕",
        "안녕하세요",
        "주문 조회",
        "조회했습니다",
      ]);
    });

    it("반영한 것이 없고 화면에만 더한 항목이 있으면 그 항목과 합쳐 붙인다", () => {
      // 첫 메시지를 보낸 직후 소켓이 끊겨 대화 이벤트를 한 번도 받지 못했다.
      useExecutionStore.setState({
        conversationCoverage: null,
        conversationMessages: [{ ...optimisticTurn2, turnIndex: 1 }],
      });

      // 화면이 비어 있지 않으므로 새 행으로 본다. 앞 노드에서 주입한 메시지는 붙이지 않는다.
      applyExecutionSnapshot(
        waitingSnapshot([
          { role: "user", content: "앞 노드 질문", source: "injected" },
          { role: "assistant", content: "앞 노드 답변", source: "injected" },
          ...persistedMessages(2).slice(2),
        ]),
      );

      expect(contents()).toEqual(["날씨 알려줘", "맑아요"]);
      expect(useExecutionStore.getState().conversationCoverage).toMatchObject({
        nodeExecutionId: "ne-ai-1",
        itemCount: 2,
      });
    });

    it("마지막 턴 재시도의 새 행은 실패한 행에 반영한 메시지 뒤부터 붙인다", () => {
      const store = useExecutionStore.getState();
      store.addNodeResult({
        nodeExecutionId: "ne-ai-1",
        nodeId: AI_NODE_ID,
        nodeLabel: "AI Agent",
        nodeType: "ai_agent",
        nodeCategory: "ai",
        status: "failed",
        outputData: null,
        startedAt: "2026-04-01T00:00:00Z",
      });

      applyExecutionSnapshot(otherRow({ startedAt: LATER }, persistedMessages(2)));

      expect(contents()).toEqual(["안녕", "안녕하세요", "날씨 알려줘", "맑아요"]);
    });

    it("실패한 행이어도 다른 노드의 새 행이면 재시도로 보지 않는다", () => {
      const store = useExecutionStore.getState();
      store.setConversationMessages(settledTurn1, {
        nodeExecutionId: "ne-ai-1",
        startedAt: "2026-04-01T00:00:00Z",
        turnCount: 1,
        messages: persistedMessages(1),
      });
      store.addNodeResult({
        nodeExecutionId: "ne-ai-1",
        nodeId: AI_NODE_ID,
        nodeLabel: "AI Agent",
        nodeType: "ai_agent",
        nodeCategory: "ai",
        status: "failed",
        outputData: null,
        startedAt: "2026-04-01T00:00:00Z",
      });

      // 새 노드의 첫 대화가 우연히 앞 노드와 같은 글로 시작한다.
      applyExecutionSnapshot(
        otherRow({ nodeId: "ai-2", startedAt: LATER }, persistedMessages(1)),
      );

      expect(contents()).toEqual(["안녕", "안녕하세요", "안녕", "안녕하세요"]);
    });

    it.each([
      {
        next: "마지막 턴을 재시도한 행",
        nodeId: AI_NODE_ID,
        messages: persistedMessages(2),
        // 재시도한 행은 실패한 행의 대화를 이어 가므로 에러 줄만 앞 행의 것이다.
        expected: [
          ["안녕", false],
          ["안녕하세요", false],
          ["날씨 알려줘", false],
          ["시간 초과", true],
          ["맑아요", false],
        ],
      },
      {
        next: "다음 노드의 행",
        nodeId: "ai-2",
        messages: nextNodeMessages,
        expected: [
          ["안녕", true],
          ["안녕하세요", true],
          ["주문 조회", false],
          ["조회했습니다", false],
          ["날씨 알려줘", false],
          ["시간 초과", true],
        ],
      },
    ])("실패한 행 다음에 받은 턴이 $next의 것이면 에러 줄에 앞 행의 것이라고 표시한다", ({ nodeId, messages, expected }) => {
      failTurn2();

      applyExecutionSnapshot(otherRow({ nodeId, startedAt: LATER }, messages));

      expect(
        useExecutionStore
          .getState()
          .conversationMessages.map((m) => [m.content, m.isFromOtherRow === true]),
      ).toEqual(expected);
    });

    // 두 번째 행의 턴이 끝나기 전에 뜬 응답이 그 행의 에러보다 늦게 왔다.
    it.each([
      { applied: "같은 노드의 실패한 앞 행이면", arrange: failTurn2 },
      {
        applied: "모르는 행이면",
        arrange: () =>
          useExecutionStore.getState().setConversationMessages(settledTurn1, null),
      },
    ])(
      "반영한 것이 $applied 에러로 끝난 행의 늦은 재개 응답을 붙이지 않고 에러 줄에 표시하지 않는다",
      ({ arrange }) => {
        arrange();
        useExecutionStore.getState().addConversationMessage(
          makeSystemErrorItem({
            code: "LLM_CALL_FAILED",
            message: "다시 시간 초과",
            retryable: true,
            nodeId: AI_NODE_ID,
            nodeLabel: "AI Agent",
            nodeExecutionId: "ne-ai-2",
            rowId: "ne-ai-2",
          }),
        );
        const before = useExecutionStore.getState().conversationMessages;

        const resumed = aiRow(persistedMessages(2).slice(0, 3), "resumed");
        applyExecutionSnapshot(
          createExec({
            status: "running",
            nodeExecutions: [{ ...resumed, id: "ne-ai-2", startedAt: LATER }],
          }) as unknown as ExecutionData,
        );

        const after = useExecutionStore.getState().conversationMessages;
        expect(after).toEqual(before);
        expect(after.at(-1)).toMatchObject({ content: "다시 시간 초과" });
        expect(after.at(-1)?.isFromOtherRow).toBeUndefined();
      },
    );

    it("붙일 턴이 없으면 실패한 행의 에러 줄에 표시하지 않는다", () => {
      failTurn2();
      const before = useExecutionStore.getState().conversationMessages;

      applyExecutionSnapshot(otherRow({ startedAt: LATER }, persistedMessages(1)));

      expect(useExecutionStore.getState().conversationMessages).toEqual(before);
    });
  });
});

// CLE-T-2AZ9KB — 재시도를 보내지 않은 화면(새로고침 · 다른 사용자 · 실행 이력)도 응답만 보고 마지막 턴
// 재시도 중임을 안다. 서버는 재시도 턴이 도는 동안 상태를 `failed` 로 두고 종료 시각만 비운다.
describe("applyExecutionSnapshot — 다른 화면에서 시작한 마지막 턴 재시도", () => {
  const retrying = (overrides: Record<string, unknown> = {}) =>
    createExec({
      status: "failed",
      finishedAt: null,
      error: { message: "LLM 429" },
      ...overrides,
    }) as unknown as ExecutionData;

  beforeEach(() => {
    useExecutionStore.getState().reset();
  });

  it("실행 이력에서 열면 재시도 대기로 본다", () => {
    loadHistoricalExecution(retrying());
    const state = useExecutionStore.getState();
    expect(state.executionId).toBe("exec-1");
    expect(state.status).toBe("failed");
    expect(selectAwaitingLastTurnRetry(state)).toBe(true);
    expect(state.pendingLastTurnRetry).toEqual({ nodeExecutionId: null });
  });

  it("실패로 끝난 화면에 재연결 스냅샷이 오면 재시도 대기로 바꾼다", () => {
    useExecutionStore.getState().startExecution("exec-1");
    useExecutionStore.getState().failExecution("LLM 429");
    applyExecutionSnapshot(retrying());
    expect(selectAwaitingLastTurnRetry(useExecutionStore.getState())).toBe(true);
  });

  it("입력을 기다리던 화면이 실패를 놓쳤으면 대기 화면을 걷고 재시도 대기로 바꾼다", () => {
    useExecutionStore.getState().startExecution("exec-1");
    useExecutionStore.getState().pauseForConversation("ai-1", {});
    applyExecutionSnapshot(retrying());
    const state = useExecutionStore.getState();
    expect(state.waitingNodeId).toBeNull();
    expect(state.waitingInteractionType).toBeNull();
    expect(selectAwaitingLastTurnRetry(state)).toBe(true);
  });

  it("재시도 턴이 도는 동안에는 기다리던 도구 항목을 닫지 않는다", () => {
    useExecutionStore.getState().startExecution("exec-1");
    useExecutionStore.getState().addConversationMessage(pendingToolItem());
    applyExecutionSnapshot(retrying());
    expect(useExecutionStore.getState().conversationMessages).toMatchObject([
      { toolCallId: "t1", toolStatus: "pending" },
    ]);
  });

  it("재시도 턴이 다시 실패하면(종료 시각이 찬 failed) 기다림을 끝낸다", () => {
    loadHistoricalExecution(retrying());
    applyExecutionSnapshot(
      createExec({
        status: "failed",
        error: { message: "LLM 500" },
      }) as unknown as ExecutionData,
    );
    const state = useExecutionStore.getState();
    expect(selectAwaitingLastTurnRetry(state)).toBe(false);
    expect(state.nodeStatuses.get("__execution__")?.error).toBe("LLM 500");
  });

  it("재시도 턴이 끝나 실행이 이어지면 실행 중으로 돌린다", () => {
    loadHistoricalExecution(retrying());
    applyExecutionSnapshot(createExec() as unknown as ExecutionData);
    const state = useExecutionStore.getState();
    expect(state.status).toBe("running");
    expect(state.pendingLastTurnRetry).toBeNull();
  });
});

function pendingToolItem(): ConversationItem {
  return {
    type: "tool",
    toolCallId: "t1",
    content: "",
    toolStatus: "pending",
    turnIndex: 0,
  };
}

describe("applyExecutionSnapshot — 실패한 실행", () => {
  it.each([
    ["에러 메시지", { message: "worker crash" }, "worker crash"],
    ["기본 문구", null, "Execution failed before the tool completed"],
  ])(
    "응답을 기다리던 도구 항목까지 에러로 닫는다(%s)",
    (_label, error, expected) => {
      useExecutionStore.getState().reset();
      useExecutionStore.getState().startExecution("exec-1");
      useExecutionStore.getState().addConversationMessage(pendingToolItem());

      applyExecutionSnapshot(
        createExec({ status: "failed", error }) as unknown as ExecutionData,
      );

      const state = useExecutionStore.getState();
      expect(state.status).toBe("failed");
      expect(state.conversationMessages).toMatchObject([
        { toolCallId: "t1", toolStatus: "error", error: expected },
      ]);
    },
  );
});

describe("applyExecutionSnapshot — 취소된 실행", () => {
  it("응답을 기다리던 도구 항목까지 에러로 닫는다", () => {
    useExecutionStore.getState().reset();
    useExecutionStore.getState().startExecution("exec-1");
    useExecutionStore.getState().addConversationMessage(pendingToolItem());

    applyExecutionSnapshot(createExec({ status: "cancelled" }) as unknown as ExecutionData);

    const state = useExecutionStore.getState();
    expect(state.status).toBe("failed");
    expect(state.nodeStatuses.get("__execution__")?.error).toBe("Execution cancelled");
    expect(state.conversationMessages).toMatchObject([
      { toolCallId: "t1", toolStatus: "error", error: "Execution cancelled" },
    ]);
  });
});

// CLE-EXEC-RUN-DRAWER 「결과 상세 탭」 · 「라이프사이클 · 노드 취소」 — REST 로 받은 cancelled 노드는
// WS `execution.node.cancelled` 로 받은 노드와 같은 종료 상태여야 한다(NERV Task CLE-T-99QHNG).
describe("cancelled 노드 — REST 스냅샷 매핑", () => {
  beforeEach(() => {
    useExecutionStore.setState({
      executionId: "exec-1",
      cancelledExecutionId: null,
      status: "running",
      nodeStatuses: new Map(),
      nodeResults: [],
      startedAt: "2026-04-01T00:00:00Z",
      waitingNodeId: null,
      waitingFormConfig: null,
      waitingButtonConfig: null,
      waitingConversationConfig: null,
      waitingInteractionType: null,
      selectedResultNodeId: null,
      conversationMessages: [],
      selectedConversationItemIndex: null,
    });
  });

  function cancelledRow(overrides: Record<string, unknown> = {}) {
    return {
      id: "ne-cancel",
      executionId: "exec-1",
      nodeId: "sub-node",
      nodeType: "sub_workflow",
      status: "cancelled",
      durationMs: 30,
      error: null,
      startedAt: "2026-04-01T00:00:01Z",
      finishedAt: "2026-04-01T00:00:02Z",
      outputData: null,
      ...overrides,
    };
  }

  it("mapNodeStatus 는 cancelled 를 그대로 둔다(pending 으로 바꾸지 않는다)", () => {
    expect(mapNodeStatus("cancelled")).toBe("cancelled");
  });

  it("cancelled 는 종료 상태라 늦게 온 running · waiting 이 덮지 못하고, cancelled 는 running 을 덮는다", () => {
    expect(shouldUpdateStatus("cancelled", "running")).toBe(false);
    expect(shouldUpdateStatus("cancelled", "waiting_for_input")).toBe(false);
    expect(shouldUpdateStatus("cancelled", "pending")).toBe(false);
    expect(shouldUpdateStatus("running", "cancelled")).toBe(true);
    expect(shouldUpdateStatus("waiting_for_input", "cancelled")).toBe(true);
  });

  it("REST 의 cancelled 행은 store 의 노드 상태와 결과 행에 cancelled 로 들어간다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "cancelled",
        nodeExecutions: [cancelledRow()],
      }) as unknown as ExecutionData,
    );

    const state = useExecutionStore.getState();
    expect(state.nodeStatuses.get("sub-node")?.status).toBe("cancelled");
    const row = state.nodeResults.find((r) => r.nodeExecutionId === "ne-cancel");
    expect(row?.status).toBe("cancelled");
  });

  it("WS node.cancelled 를 먼저 받은 노드를 늦게 온 running 스냅샷이 되돌리지 않는다", () => {
    useExecutionStore.setState({
      nodeStatuses: new Map([["sub-node", { status: "cancelled" }]]),
    });

    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [cancelledRow({ status: "running", finishedAt: null })],
      }) as unknown as ExecutionData,
    );

    expect(
      useExecutionStore.getState().nodeStatuses.get("sub-node")?.status,
    ).toBe("cancelled");
  });
});

// CLE-IX-TYPES 처리 분기 매트릭스 `sop_confirmation` (c) — SOP 에이전트 노드의 확인 카드 대기도
// `ai_conversation` 의 모든 hydration 경로를 탄다. 카드 · 선택지는 대기 저장 출력의 최상위
// `conversationConfig` 에 있다(백엔드 `withSopConversationPrompts`).
describe("applyExecutionSnapshot — SOP 확인 카드 대기 hydration", () => {
  const CARD = {
    caseId: "case-1",
    actionId: "act-1",
    version: 2,
    procedureName: "주문 취소",
    actionKind: "delete",
    level: "confirm",
    summary: "주문 #1001 을 취소합니다.",
    values: [],
  };
  const CHOICE = {
    caseId: "case-2",
    options: [{ procedureId: "p-refund", label: "환불" }],
  };

  beforeEach(() => {
    useExecutionStore.setState({
      executionId: "exec-1",
      cancelledExecutionId: null,
      status: "running",
      nodeStatuses: new Map(),
      nodeResults: [],
      startedAt: "2026-04-01T00:00:00Z",
      waitingNodeId: null,
      waitingFormConfig: null,
      waitingButtonConfig: null,
      waitingConversationConfig: null,
      waitingInteractionType: null,
      selectedResultNodeId: null,
      conversationMessages: [],
      selectedConversationItemIndex: null,
    });
  });

  function sopNodeExec(outputData: Record<string, unknown>): Record<string, unknown> {
    return {
      id: "ne-sop-1",
      executionId: "exec-1",
      nodeId: "sop-node",
      nodeType: "sop_agent",
      status: "waiting_for_input",
      startedAt: "2026-04-01T00:00:00Z",
      outputData,
    };
  }

  it("meta.interactionType=sop_confirmation → 확인 카드 대기로 들어가고 카드 · 선택지 · 대화를 채운다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          sopNodeExec({
            config: { maxTurns: 20 },
            output: {
              result: {
                messages: [
                  { role: "user", content: "주문 취소해 주세요" },
                  { role: "assistant", content: "아래 내용으로 취소할까요?" },
                ],
                turnCount: 1,
              },
            },
            status: "waiting_for_input",
            meta: { interactionType: "sop_confirmation" },
            conversationConfig: {
              pendingConfirmations: [CARD],
              pendingChoices: [CHOICE],
            },
          }) as never,
        ],
      }) as unknown as ExecutionData,
    );

    const state = useExecutionStore.getState();
    expect(state.status).toBe("waiting_for_input");
    expect(state.waitingNodeId).toBe("sop-node");
    expect(state.waitingInteractionType).toBe("sop_confirmation");
    expect(state.waitingConversationConfig).toMatchObject({
      maxTurns: 20,
      turnCount: 1,
      pendingConfirmations: [CARD],
      pendingChoices: [CHOICE],
    });
    expect(state.conversationMessages.map((m) => m.type)).toEqual([
      "user",
      "assistant",
    ]);
  });

  it("선택지만 있는 대기(ai_conversation)도 선택지를 store 에 싣는다", () => {
    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          sopNodeExec({
            config: {},
            output: { result: { messages: [] } },
            status: "waiting_for_input",
            meta: { interactionType: "ai_conversation" },
            conversationConfig: { pendingChoices: [CHOICE] },
          }) as never,
        ],
      }) as unknown as ExecutionData,
    );

    const state = useExecutionStore.getState();
    expect(state.waitingInteractionType).toBe("ai_conversation");
    expect(state.waitingConversationConfig).toMatchObject({
      pendingChoices: [CHOICE],
    });
    expect(
      (state.waitingConversationConfig as Record<string, unknown>)
        .pendingConfirmations,
    ).toBeUndefined();
  });

  it("확인 카드 대기 중 실행이 이미 재개됐으면 대화 대기를 푼다", () => {
    useExecutionStore.setState({
      status: "waiting_for_input",
      waitingNodeId: "sop-node",
      waitingInteractionType: "sop_confirmation",
      waitingConversationConfig: { pendingConfirmations: [CARD] },
    });

    applyExecutionSnapshot(
      createExec({
        status: "running",
        nodeExecutions: [
          {
            id: "ne-sop-1",
            executionId: "exec-1",
            nodeId: "sop-node",
            nodeType: "sop_agent",
            status: "completed",
            startedAt: "2026-04-01T00:00:00Z",
            durationMs: 100,
          },
        ],
      }) as unknown as ExecutionData,
    );

    const state = useExecutionStore.getState();
    expect(state.status).toBe("running");
    expect(state.waitingNodeId).toBeNull();
    expect(state.waitingInteractionType).toBeNull();
    expect(state.waitingConversationConfig).toBeNull();
  });

  it("같은 노드에 다시 들어오면 store 가 비어 있을 때 저장된 대화로 다시 채운다", () => {
    useExecutionStore.setState({
      status: "waiting_for_input",
      waitingNodeId: "sop-node",
      waitingInteractionType: "sop_confirmation",
      waitingConversationConfig: { pendingConfirmations: [CARD] },
      conversationMessages: [],
    });

    applyExecutionSnapshot(
      createExec({
        status: "waiting_for_input",
        nodeExecutions: [
          sopNodeExec({
            config: {},
            output: {
              result: {
                messages: [
                  { role: "user", content: "주문 취소해 주세요" },
                  { role: "assistant", content: "아래 내용으로 취소할까요?" },
                ],
              },
            },
            status: "waiting_for_input",
            meta: { interactionType: "sop_confirmation" },
            conversationConfig: { pendingConfirmations: [CARD] },
          }) as never,
        ],
      }) as unknown as ExecutionData,
    );

    expect(useExecutionStore.getState().conversationMessages).toHaveLength(2);
  });
});

// NERV Task CLE-T-G4RZ2Y — 저장 출력은 폼 정보를 `output.interaction` 에 싣고 재대기의 저장 유형은
// `ai_conversation` 이다. 대기 이벤트를 받지 못한 화면은 이 값으로 폼을 복원한다(CLE-EXEC-HYDRATION).
describe("applyExecutionSnapshot — render_form 폼 대기 hydration", () => {
  const FORM_CALL = {
    toolCallId: "call_form_1",
    formConfig: { title: "연락처", fields: [{ name: "contact", type: "text" }] },
  };

  beforeEach(() => {
    useExecutionStore.getState().reset();
  });

  function formWaitingExec(
    envelope: Record<string, unknown> = {},
    interactionType = "ai_conversation",
  ): ExecutionData {
    return createExec({
      status: "waiting_for_input",
      nodeExecutions: [
        {
          id: "ne-ai-1",
          executionId: "exec-1",
          nodeId: "ai-node",
          nodeType: "ai_agent",
          status: "waiting_for_input",
          startedAt: "2026-04-01T00:00:00Z",
          outputData: {
            config: { mode: "multi_turn", maxTurns: 10 },
            output: {
              result: {
                messages: [
                  { role: "user", content: "상담 신청할게요" },
                  { role: "assistant", content: "연락처를 알려 주세요" },
                ],
                turnCount: 1,
              },
              interaction: {
                type: "ai_form_render",
                data: FORM_CALL,
                receivedAt: "2026-04-01T00:00:03Z",
              },
            },
            status: "waiting_for_input",
            meta: { interactionType },
            ...envelope,
          },
        },
      ],
    }) as unknown as ExecutionData;
  }

  it.each([["ai_conversation"], ["ai_form_render"]])(
    "저장 유형이 %s 여도 화면을 새로 열면 폼 대기로 들어가고 폼 정보를 채운다",
    (interactionType) => {
      applyExecutionSnapshot(formWaitingExec({}, interactionType));

      const state = useExecutionStore.getState();
      expect(state.status).toBe("waiting_for_input");
      expect(state.waitingNodeId).toBe("ai-node");
      expect(state.waitingInteractionType).toBe("ai_form_render");
      expect(state.waitingConversationConfig).toMatchObject({
        turnCount: 1,
        maxTurns: 10,
        pendingFormToolCall: FORM_CALL,
      });
    },
  );

  it("내역 보기로 불러와도 폼 대기를 복원한다", () => {
    loadHistoricalExecution(formWaitingExec());

    const state = useExecutionStore.getState();
    expect(state.waitingInteractionType).toBe("ai_form_render");
    expect(state.waitingConversationConfig).toMatchObject({
      pendingFormToolCall: FORM_CALL,
    });
  });

  it("폼을 낸 뒤 처리 중인 턴(재개 스냅샷)에는 폼을 띄우지 않는다", () => {
    applyExecutionSnapshot(
      formWaitingExec({
        output: {
          result: { messages: [], turnCount: 1 },
          interaction: {
            type: "form_submitted",
            data: { contact: "010" },
            receivedAt: "2026-04-01T00:00:09Z",
          },
        },
        status: "resumed",
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.waitingInteractionType).toBe("ai_conversation");
    expect(state.waitingConversationConfig).not.toHaveProperty(
      "pendingFormToolCall",
    );
  });

  it("폼 요청이 아닌 유형이면 data 에 폼 정보가 있어도 폼을 띄우지 않는다", () => {
    applyExecutionSnapshot(
      formWaitingExec({
        output: {
          result: { messages: [], turnCount: 1 },
          interaction: { type: "form_submitted", data: FORM_CALL },
        },
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.waitingInteractionType).toBe("ai_conversation");
    expect(state.waitingConversationConfig).not.toHaveProperty(
      "pendingFormToolCall",
    );
  });

  it.each([
    ["data 없음", undefined],
    ["toolCallId 없음", { formConfig: {} }],
    ["formConfig 없음", { toolCallId: "call_form_1" }],
  ])("폼 정보가 모자라면(%s) 대화 입력으로 둔다", (_label, data) => {
    applyExecutionSnapshot(
      formWaitingExec({
        output: {
          result: { messages: [], turnCount: 1 },
          interaction: { type: "ai_form_render", data },
        },
      }),
    );

    const state = useExecutionStore.getState();
    expect(state.waitingInteractionType).toBe("ai_conversation");
    expect(state.waitingConversationConfig).not.toHaveProperty(
      "pendingFormToolCall",
    );
  });
});

// NERV Task CLE-T-G4RZ2Y — 입력에 답한 뒤 같은 노드가 다음 입력을 기다리면 실행 · 노드 상태는 그대로
// `waiting_for_input` 이다. 스냅샷만 받는 화면은 저장된 대기가 화면의 대기보다 새것인지로 가른다
// (CLE-EXEC-RUN-SYNC 「입력 대기」).
describe("applyExecutionSnapshot — 같은 노드의 다음 입력 대기", () => {
  const NODE_ID = "ai-node";
  const card = (actionId: string) => ({
    caseId: "case-1",
    actionId,
    version: 1,
    values: [],
  });
  const CHOICE = {
    caseId: "case-2",
    options: [{ procedureId: "p-refund", label: "환불" }],
  };
  const FORM_CALL = { toolCallId: "call_form_2", formConfig: { fields: [] } };

  interface Wait {
    turnCount?: number;
    cards?: unknown[];
    choices?: unknown[];
    form?: typeof FORM_CALL;
    rowId?: string;
    startedAt?: string;
    phase?: "parked" | "resumed";
  }

  function row({
    turnCount,
    cards,
    choices,
    form,
    rowId = "ne-1",
    startedAt = "2026-04-01T00:00:00Z",
    phase = "parked",
  }: Wait): Record<string, unknown> {
    const turns = turnCount ?? 1;
    return {
      id: rowId,
      executionId: "exec-1",
      nodeId: NODE_ID,
      nodeType: "sop_agent",
      status: "waiting_for_input",
      startedAt,
      outputData: {
        config: { maxTurns: 20 },
        output: {
          result: {
            messages: Array.from({ length: turns }, (_, i) => [
              { role: "user", content: `질문 ${i + 1}` },
              { role: "assistant", content: `답 ${i + 1}` },
            ]).flat(),
            ...(turnCount !== undefined ? { turnCount } : {}),
          },
          ...(form
            ? { interaction: { type: "ai_form_render", data: form } }
            : {}),
        },
        status: phase === "parked" ? "waiting_for_input" : "resumed",
        meta: {
          interactionType:
            cards && phase === "parked" ? "sop_confirmation" : "ai_conversation",
        },
        ...(cards || choices
          ? {
              conversationConfig: {
                ...(cards ? { pendingConfirmations: cards } : {}),
                ...(choices ? { pendingChoices: choices } : {}),
              },
            }
          : {}),
      },
    };
  }

  function snapshot(
    wait: Wait,
    status: "waiting_for_input" | "running" = "waiting_for_input",
  ): ExecutionData {
    return createExec({
      status,
      nodeExecutions: [row(wait)],
    }) as unknown as ExecutionData;
  }

  const state = () => useExecutionStore.getState();
  const config = () =>
    state().waitingConversationConfig as Record<string, unknown>;

  beforeEach(() => {
    state().reset();
    applyExecutionSnapshot(snapshot({ turnCount: 1, cards: [card("act-1")] }));
    expect(config().pendingConfirmations).toEqual([card("act-1")]);
  });

  /** 카드에 답한 직후의 store. 화면이 카드를 내리고 AI 응답을 기다린다. */
  function replyToCard(): void {
    state().setWaitingAiResponse(true);
    state().resumeFromSopConfirmation();
    expect(config().pendingConfirmations).toBeNull();
  }

  it("다음 턴의 확인 카드를 처음 모습으로 띄우고 응답 대기 표시를 끈다", () => {
    replyToCard();
    const { epoch } = state().promptRender;

    applyExecutionSnapshot(snapshot({ turnCount: 2, cards: [card("act-2")] }));

    expect(config().pendingConfirmations).toEqual([card("act-2")]);
    expect(config().turnCount).toBe(2);
    expect(state().waitingInteractionType).toBe("sop_confirmation");
    expect(state().isWaitingAiResponse).toBe(false);
    expect(state().promptRender.epoch).toBeGreaterThan(epoch);
    expect(state().promptRender.restoredInputs).toBeNull();
  });

  it("다음 턴이 선택지만 남기면 선택지를 띄우고 옛 카드는 없앤다", () => {
    applyExecutionSnapshot(snapshot({ turnCount: 2, choices: [CHOICE] }));

    expect(config().pendingChoices).toEqual([CHOICE]);
    expect(config().pendingConfirmations).toBeUndefined();
    expect(state().waitingInteractionType).toBe("ai_conversation");
  });

  it("다음 턴이 render_form 폼을 띄우면 폼 대기로 바꾼다", () => {
    replyToCard();

    applyExecutionSnapshot(snapshot({ turnCount: 2, form: FORM_CALL }));

    expect(state().waitingInteractionType).toBe("ai_form_render");
    expect(config().pendingFormToolCall).toEqual(FORM_CALL);
  });

  it("반복 안에서 같은 노드가 새 노드 실행으로 다시 기다리면 턴 수가 같아도 새 대기다", () => {
    replyToCard();

    applyExecutionSnapshot(
      snapshot({
        turnCount: 1,
        cards: [card("act-9")],
        rowId: "ne-2",
        startedAt: "2026-04-01T00:01:00Z",
      })
    );

    expect(config().pendingConfirmations).toEqual([card("act-9")]);
  });

  it("같은 대기를 다시 받으면 고치던 카드와 그릴 때의 값을 건드리지 않는다", () => {
    const before = state().promptRender;
    const configBefore = config();

    applyExecutionSnapshot(snapshot({ turnCount: 1, cards: [card("act-1")] }));

    expect(state().promptRender).toBe(before);
    expect(config()).toBe(configBefore);
  });

  it("보낸 응답을 서버가 이어 받기 전의 같은 대기로는 내린 카드를 되살리지 않는다", () => {
    replyToCard();

    applyExecutionSnapshot(snapshot({ turnCount: 1, cards: [card("act-1")] }));

    expect(config().pendingConfirmations).toBeNull();
    expect(state().isWaitingAiResponse).toBe(true);
  });

  it("다음 턴을 처리하는 중인 응답(재개 스냅샷)으로는 카드를 띄우지 않는다", () => {
    replyToCard();

    for (const status of ["running", "waiting_for_input"] as const) {
      applyExecutionSnapshot(
        snapshot(
          { turnCount: 1, cards: [card("act-1")], phase: "resumed" },
          status,
        )
      );
      expect(config().pendingConfirmations).toBeNull();
      expect(state().isWaitingAiResponse).toBe(true);
    }
  });

  it("놓친 대기 뒤의 턴을 처리하는 중이면 저장 턴 수가 더 커도 이미 답한 카드를 띄우지 않는다", () => {
    replyToCard();

    for (const status of ["running", "waiting_for_input"] as const) {
      applyExecutionSnapshot(
        snapshot(
          { turnCount: 2, cards: [card("act-2")], phase: "resumed" },
          status,
        )
      );
      expect(config().pendingConfirmations).toBeNull();
      expect(state().isWaitingAiResponse).toBe(true);
    }
  });

  it("더 늦게 시작한 다른 노드 실행도 턴을 처리하는 중이면 카드를 띄우지 않는다", () => {
    replyToCard();

    for (const status of ["running", "waiting_for_input"] as const) {
      applyExecutionSnapshot(
        snapshot(
          {
            turnCount: 1,
            cards: [card("act-9")],
            rowId: "ne-2",
            startedAt: "2026-04-01T00:01:00Z",
            phase: "resumed",
          },
          status,
        )
      );
      expect(config().pendingConfirmations).toBeNull();
      expect(state().isWaitingAiResponse).toBe(true);
    }
  });

  // 앞 노드가 넘긴 고객 메시지로 첫 턴을 돌리는 노드는 입력 대기 없이 재개 스냅샷부터 남긴다(CLE-NODE-SOP-CARRY).
  // 턴 도중에 연 화면도 이 응답을 먼저 받는다.
  it("입력 대기를 띄운 적 없는 화면이 턴을 처리하는 중인 응답을 받으면 입력을 받지 않고 다음 대기에서 연다", () => {
    for (const status of ["idle", "running"] as const) {
      state().reset();
      useExecutionStore.setState({ executionId: "exec-1", status });

      applyExecutionSnapshot(
        snapshot({ turnCount: 0, phase: "resumed" }, "running"),
      );
      expect(state().waitingNodeId).toBe(NODE_ID);
      expect(state().isWaitingAiResponse).toBe(true);

      applyExecutionSnapshot(snapshot({ turnCount: 1, cards: [card("act-1")] }));
      expect(config().pendingConfirmations).toEqual([card("act-1")]);
      expect(state().isWaitingAiResponse).toBe(false);
    }
  });

  it("입력 대기 없이 돌던 첫 턴이 실패하면 응답을 기다리는 표시를 끈다", () => {
    state().reset();
    useExecutionStore.setState({ executionId: "exec-1", status: "running" });
    applyExecutionSnapshot(
      snapshot({ turnCount: 0, phase: "resumed" }, "running"),
    );
    expect(state().isWaitingAiResponse).toBe(true);

    applyExecutionSnapshot({
      ...snapshot({ turnCount: 0, phase: "resumed" }, "running"),
      status: "failed",
      error: { message: "boom" },
    });
    expect(state().status).toBe("failed");
    expect(state().isWaitingAiResponse).toBe(false);
  });

  it("시작 시각이 같은 다른 노드 실행은 새 대기로 보지 않는다", () => {
    applyExecutionSnapshot(snapshot({ turnCount: 2, cards: [card("act-9")], rowId: "ne-2" }));

    expect(config().pendingConfirmations).toEqual([card("act-1")]);
  });

  it.each([
    ["화면의 대기", "", "2026-04-01T00:01:00Z"],
    ["응답의 행", "2026-04-01T00:00:00Z", ""],
  ])(
    "%s의 시작 시각을 모르면 다른 노드 실행을 새 대기로 보지 않는다",
    (_side, shownStartedAt, incomingStartedAt) => {
      state().reset();
      applyExecutionSnapshot(
        snapshot({
          turnCount: 1,
          cards: [card("act-1")],
          startedAt: shownStartedAt,
        }),
      );

      applyExecutionSnapshot(
        snapshot({
          turnCount: 2,
          cards: [card("act-9")],
          rowId: "ne-2",
          startedAt: incomingStartedAt,
        })
      );

      expect(config().pendingConfirmations).toEqual([card("act-1")]);
    },
  );

  it("이미 받은 대기보다 앞선 턴의 늦은 응답은 무시한다", () => {
    state().pauseForConversation(NODE_ID, {
      turnCount: 3,
      pendingConfirmations: [card("act-3")],
    });

    applyExecutionSnapshot(snapshot({ turnCount: 2, cards: [card("act-2")] }));

    expect(config().pendingConfirmations).toEqual([card("act-3")]);
  });

  it("이미 받은 대기보다 먼저 시작한 노드 실행의 늦은 응답은 무시한다", () => {
    applyExecutionSnapshot(
      snapshot({
        turnCount: 5,
        cards: [card("act-0")],
        rowId: "ne-0",
        startedAt: "2026-03-31T23:59:00Z",
      })
    );

    expect(config().pendingConfirmations).toEqual([card("act-1")]);
  });

  it("ai_message 는 받았지만 대기 이벤트를 놓쳤으면 다음 턴의 카드를 띄운다", () => {
    replyToCard();
    // `handleAiMessage` 가 이 액션으로 새 턴 수를 설정에 합친다.
    state().updateConversationConfig({ turnCount: 2, message: "답 2" });

    applyExecutionSnapshot(snapshot({ turnCount: 2, cards: [card("act-2")] }));

    expect(config().pendingConfirmations).toEqual([card("act-2")]);
  });

  it("턴 수를 알 수 없는 응답이면 화면의 대기를 그대로 둔다", () => {
    applyExecutionSnapshot(snapshot({ cards: [card("act-2")] }));

    expect(config().pendingConfirmations).toEqual([card("act-1")]);
  });

  it("실행이 아직 running 인데 새 대기 행이 함께 온 응답도 새 카드와 그 턴의 대화를 띄운다", () => {
    replyToCard();

    applyExecutionSnapshot(
      snapshot({ turnCount: 2, cards: [card("act-2")] }, "running"),
    );

    expect(config().pendingConfirmations).toEqual([card("act-2")]);
    expect(state().waitingInteractionType).toBe("sop_confirmation");
    expect(state().isWaitingAiResponse).toBe(false);
    expect(state().conversationMessages.at(-1)?.content).toBe("답 2");
  });

  it("실행이 아직 running 인데 같은 대기 행이 함께 오면 고치던 카드를 건드리지 않는다", () => {
    const before = state().promptRender;
    const configBefore = config();

    applyExecutionSnapshot(
      snapshot({ turnCount: 1, cards: [card("act-1")] }, "running"),
    );

    expect(state().status).toBe("waiting_for_input");
    expect(state().promptRender).toBe(before);
    expect(config()).toBe(configBefore);
  });

  it("확인 카드에 답한 턴이 끝나면 화면 언어로 넣은 답을 저장된 글과 하나로 맞춘다", () => {
    replyToCard();
    state().addConversationMessage({
      type: "user",
      content: "Confirm",
      turnIndex: 2,
      timestamp: "2026-04-01T00:00:05Z",
      optimisticPending: true,
      viaCard: true,
    });

    applyExecutionSnapshot(snapshot({ turnCount: 2, cards: [card("act-2")] }));

    expect(state().conversationMessages.map((m) => m.content)).toEqual([
      "질문 1",
      "답 1",
      "질문 2",
      "답 2",
    ]);
    expect(state().conversationMessages[2].timestamp).toBe("2026-04-01T00:00:05Z");
  });

  it("턴을 처리하는 중에 화면을 열었으면 그 턴이 끝난 뒤의 카드를 띄운다", () => {
    state().reset();
    applyExecutionSnapshot(
      snapshot({ turnCount: 1, phase: "resumed" }, "running"),
    );
    expect(state().waitingNodeId).toBe(NODE_ID);

    applyExecutionSnapshot(snapshot({ turnCount: 2, cards: [card("act-2")] }));

    expect(config().pendingConfirmations).toEqual([card("act-2")]);
    expect(state().waitingInteractionType).toBe("sop_confirmation");
  });

  it("새 대기를 띄울 때 그 턴의 대화도 붙인다", () => {
    replyToCard();

    applyExecutionSnapshot(snapshot({ turnCount: 2, cards: [card("act-2")] }));

    expect(state().conversationMessages.map((m) => m.content)).toEqual([
      "질문 1",
      "답 1",
      "질문 2",
      "답 2",
    ]);
  });
});

describe("buildConvConfigFromStructured — SOP 확인 카드 · 선택지 병합", () => {
  const CARDS = [{ caseId: "c1", actionId: "a1", version: 1 }];
  const CHOICES = [{ caseId: "c2", options: [] }];

  it("result 가 없어도 저장 출력의 conversationConfig 카드 · 선택지를 옮긴다", () => {
    const merged = buildConvConfigFromStructured({
      config: { model: "m" },
      conversationConfig: {
        pendingConfirmations: CARDS,
        pendingChoices: CHOICES,
        other: "x",
      },
    });
    expect(merged).toEqual({
      model: "m",
      pendingConfirmations: CARDS,
      pendingChoices: CHOICES,
    });
  });

  it("값이 null 이어도 키가 있으면 그대로 옮겨 handler config 값을 덮는다", () => {
    const merged = buildConvConfigFromStructured({
      config: { pendingConfirmations: CARDS },
      conversationConfig: { pendingConfirmations: null },
    });
    expect(merged.pendingConfirmations).toBeNull();
    expect("pendingChoices" in merged).toBe(false);
  });

  it("conversationConfig 가 객체가 아니면 무시한다", () => {
    for (const bad of ["text", 3, null]) {
      const merged = buildConvConfigFromStructured({
        config: { model: "m" },
        conversationConfig: bad,
      });
      expect(merged).toEqual({ model: "m" });
    }
  });

  it("output.result 의 대화 상태와 카드가 함께 병합된다", () => {
    const merged = buildConvConfigFromStructured({
      config: { model: "m", maxTurns: 5 },
      output: { result: { turnCount: 2, maxTurns: 9 } },
      conversationConfig: { pendingChoices: CHOICES },
    });
    expect(merged).toEqual({
      model: "m",
      turnCount: 2,
      maxTurns: 9,
      pendingChoices: CHOICES,
    });
  });
});

// 앞 노드가 범위 밖 메시지를 넘기면 다음 노드는 입력 대기 없이 재개 스냅샷부터 남기고 첫 턴을 돈다(CLE-NODE-SOP-CARRY
// 「첫 턴」). 봉투의 모양과 순서는 `sop-agent-handover.e2e-spec.ts` 가 확인한 것과 같다.
describe("applyExecutionSnapshot — 앞 노드가 넘긴 메시지로 시작한 첫 턴", () => {
  const FIRST = "sop-first";
  const SECOND = "sop-second";
  const T0 = "2026-04-01T00:00:00Z";
  const T1 = "2026-04-01T00:01:00Z";
  const user = (content: string): RawMessage => ({ role: "user", content });
  const ai = (content: string): RawMessage => ({ role: "assistant", content });
  /** 앞 노드가 답한 턴 하나 */
  const TURN1 = [user("신발을 샀어요"), ai("무엇을 도와드릴까요?")];
  const SENT = "돈을 돌려받고 싶어요";
  const CARRIED = `신발을 샀어요\n${SENT}`;

  type Phase = "parked" | "resumed" | "ended";
  function row(
    nodeId: string,
    phase: Phase,
    messages: RawMessage[],
    overrides: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      id: `ne-${nodeId}`,
      executionId: "exec-1",
      nodeId,
      nodeType: "sop_agent",
      status: { parked: "waiting_for_input", resumed: "running", ended: "completed" }[phase],
      startedAt: nodeId === FIRST ? T0 : T1,
      outputData: {
        config: { maxTurns: 20 },
        output: {
          result: {
            messages,
            turnCount: messages.filter((m) => m.role === "assistant").length,
          },
        },
        status: { parked: "waiting_for_input", resumed: "resumed", ended: "ended" }[phase],
        meta: { interactionType: "ai_conversation" },
      },
      ...overrides,
    };
  }
  const poll = (
    status: "running" | "waiting_for_input",
    ...nodeExecutions: Record<string, unknown>[]
  ) =>
    applyExecutionSnapshot(
      createExec({ status, nodeExecutions }) as unknown as ExecutionData,
    );
  const firstEnded = row(FIRST, "ended", [...TURN1, user(SENT)]);

  const state = () => useExecutionStore.getState();
  const contents = () => state().conversationMessages.map((m) => m.content);
  const screenBefore = TURN1.map((m) => m.content);

  /** 화면에서 메시지를 보낸 직후. 소켓이 끊겨 있어 이벤트가 오지 않는다. */
  function send(content = SENT): void {
    state().addConversationMessage({
      type: "user",
      content,
      turnIndex: 2,
      timestamp: "2026-04-01T00:00:50Z",
      optimisticPending: true,
    });
    state().setWaitingAiResponse(true);
  }

  beforeEach(() => {
    state().reset();
    poll("waiting_for_input", row(FIRST, "parked", TURN1));
    expect(state().waitingNodeId).toBe(FIRST);
    expect(contents()).toEqual(screenBefore);
  });

  describe("고객 메시지는 한 번만 보인다", () => {
    it.each([
      ["합친 글", CARRIED],
      ["마지막 메시지 하나", SENT],
    ])("%s을 넘겨받은 첫 턴의 응답이 와도 되풀이하지 않는다", (_label, carried) => {
      send();
      poll("running", row(FIRST, "resumed", [...TURN1, user(SENT)]));
      poll("running", firstEnded, row(SECOND, "resumed", [user(carried)]));
      expect(contents()).toEqual([...screenBefore, SENT]);

      poll(
        "waiting_for_input",
        firstEnded,
        row(SECOND, "parked", [user(carried), ai("환불을 도와드릴게요")]),
      );
      expect(contents()).toEqual([...screenBefore, SENT, "환불을 도와드릴게요"]);
    });

    it("앞 노드의 재개 스냅샷을 보지 못했어도 되풀이하지 않는다", () => {
      send();
      poll("running", firstEnded, row(SECOND, "resumed", [user(CARRIED)]));
      expect(contents()).toEqual([...screenBefore, SENT]);

      poll(
        "waiting_for_input",
        firstEnded,
        row(SECOND, "parked", [user(CARRIED), ai("환불을 도와드릴게요")]),
      );
      expect(contents()).toEqual([...screenBefore, SENT, "환불을 도와드릴게요"]);
    });

    it("첫 턴이 끝난 뒤에야 응답을 받아도 되풀이하지 않는다", () => {
      send();
      poll(
        "waiting_for_input",
        firstEnded,
        row(SECOND, "parked", [user(CARRIED), ai("환불을 도와드릴게요")]),
      );
      expect(contents()).toEqual([...screenBefore, SENT, "환불을 도와드릴게요"]);
    });

    it("다음 노드의 다음 턴은 넘겨받은 글과 같은 말이어도 새 메시지로 붙인다", () => {
      send();
      const answered = [user(CARRIED), ai("환불을 도와드릴게요")];
      poll("waiting_for_input", firstEnded, row(SECOND, "parked", answered));
      poll(
        "waiting_for_input",
        firstEnded,
        row(SECOND, "parked", [...answered, user(SENT), ai("접수했어요")]),
      );
      expect(contents()).toEqual([
        ...screenBefore,
        SENT,
        "환불을 도와드릴게요",
        SENT,
        "접수했어요",
      ]);
    });

    it("앞 노드가 답한 뒤 고객이 같은 말을 다시 보냈으면 그대로 붙인다", () => {
      poll(
        "waiting_for_input",
        row(FIRST, "ended", TURN1),
        row(SECOND, "parked", [user("신발을 샀어요"), ai("네")]),
      );
      expect(contents()).toEqual([...screenBefore, "신발을 샀어요", "네"]);
    });
  });

  describe("대기 표시는 첫 턴을 도는 노드로 옮긴다", () => {
    it.each(["running", "waiting_for_input"] as const)(
      "앞 노드의 대기를 띄운 화면이 다음 노드의 재개 스냅샷을 받으면 그 노드에서 응답을 기다린다(실행 %s)",
      (status) => {
        // 다른 곳에서 보낸 메시지라 이 화면은 응답을 기다리는 줄 모른다.
        poll(status, firstEnded, row(SECOND, "resumed", [user(CARRIED)]));

        expect(state().waitingNodeId).toBe(SECOND);
        expect(state().selectedResultNodeId).toBe(`ne-${SECOND}`);
        expect(state().isWaitingAiResponse).toBe(true);

        poll(
          "waiting_for_input",
          firstEnded,
          row(SECOND, "parked", [user(CARRIED), ai("환불을 도와드릴게요")]),
        );
        expect(state().waitingNodeId).toBe(SECOND);
        expect(state().isWaitingAiResponse).toBe(false);
      },
    );

    it("폼 노드의 대기를 띄운 화면도 폼을 내리고 다음 노드로 옮긴다", () => {
      state().reset();
      poll("waiting_for_input", {
        id: "ne-form",
        nodeId: "form",
        nodeType: "form",
        status: "waiting_for_input",
        startedAt: T0,
        outputData: {
          config: { fields: [] },
          output: {},
          status: "waiting_for_input",
          meta: { interactionType: "form" },
        },
      });
      expect(state().waitingInteractionType).toBe("form");

      poll("running", row(SECOND, "resumed", [user(SENT)]));
      expect(state().waitingNodeId).toBe(SECOND);
      expect(state().waitingInteractionType).toBe("ai_conversation");
      expect(state().waitingFormConfig).toBeNull();
      expect(state().isWaitingAiResponse).toBe(true);
    });

    // 폼 · 버튼 대기에는 `conversationWait` 가 없어 대기 노드의 결과 행에서 시작 시각을 찾는다.
    it("폼 대기를 띄운 화면은 더 먼저 시작한 AI 행의 늦은 재개 스냅샷으로 옮기지 않는다", () => {
      state().reset();
      poll("waiting_for_input", {
        id: "ne-form",
        nodeId: "form",
        nodeType: "form",
        status: "waiting_for_input",
        startedAt: T1,
        outputData: {
          config: { fields: [] },
          output: {},
          status: "waiting_for_input",
          meta: { interactionType: "form" },
        },
      });

      poll("running", row(FIRST, "resumed", [...TURN1, user(SENT)]));
      expect(state().waitingNodeId).toBe("form");
      expect(state().waitingInteractionType).toBe("form");
      expect(state().isWaitingAiResponse).toBe(false);
    });

    it("반복 안에서 같은 노드가 새 행으로 첫 턴을 돌면 그 행으로 옮긴다", () => {
      poll(
        "running",
        firstEnded,
        row(FIRST, "resumed", [user(CARRIED)], { id: "ne-again", startedAt: T1 }),
      );
      expect(state().selectedResultNodeId).toBe("ne-again");
      expect(state().isWaitingAiResponse).toBe(true);
    });

    it("먼저 시작한 노드의 늦은 재개 스냅샷으로는 되돌리지 않는다", () => {
      poll(
        "waiting_for_input",
        firstEnded,
        row(SECOND, "parked", [user(CARRIED), ai("환불을 도와드릴게요")]),
      );
      for (const status of ["running", "waiting_for_input"] as const) {
        poll(status, row(FIRST, "resumed", [...TURN1, user(SENT)]));
        expect(state().waitingNodeId).toBe(SECOND);
        expect(state().isWaitingAiResponse).toBe(false);
      }
    });
  });
});
