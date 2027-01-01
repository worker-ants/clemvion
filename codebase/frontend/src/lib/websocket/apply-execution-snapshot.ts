"use client";

import {
  selectAwaitingLastTurnRetry,
  useExecutionStore,
  type NodeExecutionStatus,
} from "../stores/execution-store";
import { continuesFailedRow } from "@/lib/conversation/continues-failed-row";
import { isMultiTurnInteractionType } from "@/lib/conversation/interaction-type-registry";
import { ExecutionData, NodeExecutionData } from "../api/executions";
import { getNodeDefinition } from "../node-definitions";
import { isConversationNodeType } from "../node-definitions/node-capabilities";
import {
  appendStoredMessages,
  type AppliedConversation,
} from "../conversation/append-stored-messages";
import { readStoredOutput } from "../conversation/conversation-utils";
import { isRetryingLastTurn } from "../executions/last-turn-retry";
import { extractNodeErrorCode } from "./execution-event-payload";

/**
 * 서버 실행 상태 중 종결 상태(completed · failed · cancelled, CLE-EXEC-STATE).
 * store 는 이 중 `cancelled` 를 `failed` 로 담는다(아래 `applyExecutionSnapshot`). 그래서
 * store 의 종결 판정은 이 집합이 아니라 `selectStoreExecutionFinished`(completed · failed)를 쓴다.
 */
const TERMINAL_SERVER_EXECUTION_STATUSES: ReadonlySet<ExecutionData["status"]> =
  new Set(["completed", "failed", "cancelled"]);

/** 서버 응답(REST `GET /executions/:id` · WS 스냅샷)의 실행 상태가 종결 상태인지. */
export function isTerminalServerExecutionStatus(
  status: ExecutionData["status"],
): boolean {
  return TERMINAL_SERVER_EXECUTION_STATUSES.has(status);
}

/**
 * Snapshot reconcile / REST polling 의 store hydration entry point.
 *
 * 본 helper 는 `handleSnapshot` 의 inline 로직을 추출한 standalone 함수로,
 * **WS event handler 와 REST polling effect 양쪽이 같은 함수를 호출**하여
 * single source of truth 를 유지한다 (Carousel buttons-disabled stuck 버그
 * 의 root cause — REST → store bridge 부재 — 해소).
 *
 * 동작:
 *  - `execution.nodeExecutions` 를 startedAt 으로 정렬 후 store 의
 *    `nodeStatuses` / `nodeResults` 갱신 (status downgrade 차단).
 *  - `execution.status` 분기:
 *    - 마지막 턴 재시도 중인 응답(`isRetryingLastTurn`)이면 어느 화면이든 재시도 대기로 두고
 *      끝낸다(`enterLastTurnRetry`). 실행이 끝난 것이 아니라서 실패로 마감하지 않는다.
 *    - 마지막 턴 재시도를 기다리는 store(`selectAwaitingLastTurnRetry`)면 먼저
 *      `followLastTurnRetry` 가 재시도 턴의 진행을 가른다(CLE-T-GKVH1B).
 *    - completed / failed / cancelled → 종료 setter 호출
 *    - running ↔ waiting_for_input 전이 reconcile
 *    - waiting_for_input → 5단계 fallback 으로 interactionType 추출 후
 *      `pauseForButtons` / `pauseForForm` / `pauseForConversation` 호출
 *  - 마지막 fallback (`inferInteractionTypeFromNodeType`) 은 carousel/chart/
 *    table/template → `'buttons'` 자동 추론. backend 의 `meta.interactionType`
 *    누락 또는 REST API 의 `node` relation 누락 시에도 정확한 hydration 보장.
 *  - AI 대화 대기면 화면의 대화를 두고 저장된 대화(`outputData.output.result.messages`,
 *    또는 legacy nested/flat)에서 아직 반영하지 않은 메시지만 뒤에 붙인다
 *    (`syncStoredConversation`, CLE-EXEC-HYDRATION 「저장된 대화의 새 턴」). 페이지에 다시
 *    들어와 대화가 비어 있으면 전부 붙이므로 WS 이벤트가 오기 전에도 대화가 그려진다.
 *  - 화면에 띄운 대기와 같은 노드의 응답이면 카드 · 선택지 · 폼을 그대로 둔다. 새 입력
 *    대기일 때만 첫 진입처럼 다시 띄운다(`isNewerConversationWait`, CLE-T-G4RZ2Y).
 *  - 재개 스냅샷(`resumed`)이면 더 늦게 시작한 다른 행일 때만 그 노드로 대기를 옮긴다(`isFirstTurnOfLaterRow`).
 *
 * Hook 외부에서 호출 가능 (Zustand 의 `useExecutionStore.getState()` 패턴).
 *
 * @param execution — REST `/executions/:id` 응답 또는 WS `execution.snapshot`
 *   event 의 `execution` 필드.
 * @param isCancelled — 호출자가 unmount 된 경우 작업 skip. WS handler 와 에디터의
 *   REST 폴링 대체 경로는 각자 effect 실행의 해제 표시(`disposed`)를 넘긴다.
 */
export function applyExecutionSnapshot(
  execution: ExecutionData | null | undefined,
  isCancelled?: () => boolean,
): void {
  if (!execution) return;
  if (isCancelled?.()) return;

  const store = useExecutionStore.getState();
  const {
    updateNodeStatus,
    addNodeResult,
    completeExecution,
    failExecution,
    cancelExecution,
    pauseForForm,
    pauseForButtons,
    pauseForConversation,
    resumeFromForm,
    resumeFromButtons,
    resumeFromConversation,
  } = store;

  if (execution.nodeExecutions) {
    const sorted = [...execution.nodeExecutions].sort((a, b) => {
      const aStarted = a.startedAt ?? "";
      const bStarted = b.startedAt ?? "";
      return aStarted < bStarted ? -1 : aStarted > bStarted ? 1 : 0;
    });
    for (const ne of sorted) {
      const nodeType = ne.node?.type ?? "unknown";
      const nodeLabel = ne.node?.label ?? ne.nodeId;
      const incomingStatus = isNodeWaitingForInput(ne)
        ? "waiting_for_input"
        : mapNodeStatus(ne.status);

      // status downgrade 차단 — node.completed 가 snapshot 보다 먼저 도착한
      // race 에서 stale snapshot 이 terminal → running 으로 되돌리지 않게.
      const currentStatus = useExecutionStore
        .getState()
        .nodeStatuses.get(ne.nodeId)?.status;
      const errorCode = extractNodeErrorCode(ne.error, ne.outputData);
      if (shouldUpdateStatus(currentStatus, incomingStatus)) {
        updateNodeStatus(ne.nodeId, {
          status: incomingStatus,
          duration: ne.durationMs ?? undefined,
          error: ne.error?.message,
          errorCode,
        });
      }

      addNodeResult({
        nodeExecutionId: ne.id,
        parentNodeExecutionId: ne.parentNodeExecutionId ?? undefined,
        nodeId: ne.nodeId,
        nodeLabel,
        nodeType,
        nodeCategory: getCategoryForType(nodeType),
        status: incomingStatus,
        duration: ne.durationMs ?? undefined,
        error: ne.error?.message,
        errorCode,
        outputData: ne.outputData,
        inputData: ne.inputData,
        startedAt: ne.startedAt,
      });
    }
  }

  const { status: prevStatus } = useExecutionStore.getState();

  // ── Inconsistent-snapshot reconciliation (양방향 defense) ────────────────
  // Backend 의 status 업데이트 트랜잭션 commit 과 snapshot publish 사이의 race
  // 로 인해 `execution.status='running'` 이지만 `nodeExecutions` 에
  // `waiting_for_input` row 가 존재하는 inconsistent snapshot 이 도착할 수 있다.
  // 이전 fix(31209d37) 의 단방향 defense 는 `prevStatus==='waiting_for_input'`
  // 일 때만 동작 — `prevStatus==='running'` 또는 `'pending'` 에서 첫 snapshot
  // 이 inconsistent 면 waiting UI 가 hydration 되지 않고 'Running' 으로 stuck.
  //
  // 양방향 reconcile: 노드의 진실을 우선해 effective execution.status 를
  // 'waiting_for_input' 으로 격상. terminal status (completed/failed/cancelled)
  // 는 절대 reconcile 하지 않는다 (terminal 진입 후엔 nodeExec 가 stale 이라
  // 트리거하면 안 됨).
  const reconcileToWaiting =
    !isTerminalServerExecutionStatus(execution.status) &&
    execution.status !== "waiting_for_input" &&
    execution.nodeExecutions?.some(isNodeWaitingForInput);
  const effectiveExecutionStatus = reconcileToWaiting
    ? ("waiting_for_input" as const)
    : execution.status;

  if (isRetryingLastTurn(execution)) {
    useExecutionStore.getState().enterLastTurnRetry();
    return;
  }
  if (
    selectAwaitingLastTurnRetry(useExecutionStore.getState()) &&
    followLastTurnRetry(execution, effectiveExecutionStatus) === "handled"
  ) {
    return;
  }

  if (execution.status === "completed") {
    completeExecution();
    return;
  }
  if (execution.status === "failed") {
    failExecution(
      execution.error?.message,
      extractNodeErrorCode(execution.error, undefined),
    );
    return;
  }
  if (execution.status === "cancelled") {
    cancelExecution();
    return;
  }
  if (execution.status === "running" && prevStatus === "waiting_for_input") {
    // Carousel disabled stuck (Phase 3) — backend `findById` 의 SELECT 가
    // Execution / NodeExecution 두 번 분리 호출 (executions.service.ts) 라
    // 그 사이에 엔진의 WAITING_FOR_INPUT 트랜잭션이 commit 하면
    // `execution.status='running'` 인데 `nodeExecutions` 에는
    // `waiting_for_input` row 가 존재하는 **inconsistent snapshot** 이 도착한다.
    // 그 경우 resume 분기를 타지 않는다. 타면 buttons/form/AI 의 waiting UI 가
    // wipe 되어 disabled stuck 회귀 (이 분기가 root cause). 아래 대기 분기가 같은
    // 대기면 화면을 그대로 두고 새 입력 대기면 띄운다. AI 재개 턴(`resumed` 봉투)도
    // 이 모양으로 온다(CLE-EXEC-HYDRATION 「대기 맞추기」).
    const waitingRow = execution.nodeExecutions?.find(isNodeWaitingForInput);
    if (!waitingRow) {
      // Execution already resumed before we joined — reconcile local state.
      const { waitingInteractionType: wit } = useExecutionStore.getState();
      if (isMultiTurnInteractionType(wit)) {
        resumeFromConversation();
      } else if (wit === "buttons") {
        resumeFromButtons();
      } else {
        resumeFromForm();
      }
      return;
    }
  }
  if (
    execution.status === "running" &&
    prevStatus === "idle" &&
    !reconcileToWaiting
  ) {
    // Page opened mid-execution: store still shows idle because the
    // execution.started event fired before we were listening. Promote
    // to running without clearing the just-populated timeline.
    // (reconcileToWaiting 시는 아래 메인 waiting 분기에서 hydration)
    useExecutionStore.setState({
      executionId: execution.id,
      status: "running",
      startedAt: execution.startedAt ?? new Date().toISOString(),
    });
    return;
  }
  if (effectiveExecutionStatus === "waiting_for_input") {
    const { waitingNodeId: currentWaiting } = useExecutionStore.getState();
    const waitingNode = execution.nodeExecutions?.find(isNodeWaitingForInput);
    if (
      currentWaiting &&
      waitingNode &&
      (isAiResumedWaitingEnvelope(waitingNode.outputData)
        ? !isFirstTurnOfLaterRow(waitingNode)
        : currentWaiting === waitingNode.nodeId &&
          !isNewerConversationWait(waitingNode))
    ) {
      // 화면의 대기를 그대로 두는 응답이다. 같은 노드의 새 입력 대기가 아니거나, 재개 스냅샷인데 더 늦게 시작한 다른
      // 행의 것이 아니다. 그 밖에는 아래에서 첫 진입처럼 띄운다. 재개 스냅샷은 턴을 처리하는 중이라 카드 · 선택지 ·
      // 폼은 두고 대화만 맞춘다.
      // form/buttons 의 waitingConfig 는 store 가 그대로 보존되므로 재설정
      // 불필요. 다만 AI 대화의 `conversationMessages` 는 별도 슬롯이라 여기서도
      // 저장된 대화와 맞춘다. 건너뛰면 페이지 재진입 · 재구독 뒤 빈 대화나 소켓이
      // 끊긴 사이 끝난 턴이 채워지지 않는다.
      syncStoredConversation(waitingNode);
      return;
    }
    if (waitingNode?.outputData) {
      const raw = waitingNode.outputData as Record<string, unknown>;

      const isStructured = isStructuredEnvelope(raw);

      const meta = isStructured
        ? (raw.meta as Record<string, unknown> | undefined)
        : undefined;

      // 추출 우선 순위: envelope.meta.interactionType (정식) → envelope.output
      // .interactionType (legacy nested) → top-level (legacy flat) → raw.type
      // ==='form' → nodeType 기반 fallback. 마지막 fallback 은 backend 가 meta
      // 를 빠뜨려도 카테고리 노드 타입으로 정확히 hydrate 되도록 보장.
      //
      // Defense-in-depth: REST `/executions/:id` 응답이 `nodeExecutions[].node`
      // 객체를 nest 하지 않거나 (TypeORM eager load 누락 / select fields 제한
      // 등) stale 한 경우를 대비해 row 자체의 nodeType / type 도 fallback 으로
      // 시도. 어떤 응답 shape 라도 nodeType 만 한 번 잡히면 추론 가능.
      const envelopeOutput = isStructured
        ? (raw.output as Record<string, unknown> | undefined)
        : undefined;
      const fallbackNodeType =
        waitingNode.node?.type ??
        (waitingNode as { nodeType?: string }).nodeType ??
        (waitingNode as { type?: string }).type;
      const interactionType =
        (meta?.interactionType as string | undefined) ??
        (envelopeOutput?.interactionType as string | undefined) ??
        (raw.interactionType as string | undefined) ??
        (raw.type === "form" ? "form" : undefined) ??
        inferInteractionTypeFromNodeType(fallbackNodeType);

      if (isMultiTurnInteractionType(interactionType)) {
        // D6 (2026-05-17) — multi-turn 대화 상태(`message` / `turnCount` /
        // `maxTurns` / `messages`)는 structured envelope 의 `output.result.*`
        // 에 있고, handler config (model, systemPrompt, mode, ...) 는
        // `config.*` 에 있다. SummaryView 의 단계 카운터는 `turnCount` /
        // `maxTurns` 를 읽으므로 두 위치를 병합해서 넘긴다 — 그렇지 않으면
        // `config.turnCount` 가 항상 undefined 라 카운터가 깨진다 (legacy
        // shape 의 `conversationConfig` 한 객체에 모여있던 필드들과 동등).
        // ai_form_render 는 동일 conversation snapshot 위에 form input
        // overlay 만 추가되는 형태라 같은 hydration 경로를 공유한다.
        const isProcessingTurn = isAiResumedWaitingEnvelope(raw);
        const persisted = readPersistedConvConfig(raw);
        // 턴을 처리하는 중이면 저장된 카드 · 선택지는 이미 답한 것일 수 있어 띄우지 않는다.
        const convConfig =
          persisted && isProcessingTurn ? withoutCards(persisted) : persisted;
        pauseForConversation(waitingNode.nodeId, convConfig ?? null);
        // 폼 재대기의 저장 유형은 `ai_conversation` 이다. 폼 정보가 있으면 폼 대기로 본다.
        const waitType = convConfig?.pendingFormToolCall
          ? "ai_form_render"
          : interactionType;
        if (waitType === "ai_form_render" || waitType === "sop_confirmation") {
          // pauseForConversation 이 store 의 waitingInteractionType 을
          // 'ai_conversation' 으로 set 하므로, form-render 케이스에서는
          // 정확한 값으로 override 한다. submitForm dispatch 분기 (use-
          // execution-events.handleExecutionResumed) 가 이 값으로 분기.
          // SOP 확인 카드 대기도 대기 유형을 그대로 남긴다.
          //
          // `use-execution-events.ts` 의 같은 조건과 헬퍼로 합치지 않는다. 이 파일은 IX 레지스트리
          // 가드(`interaction-type-exhaustiveness.test.ts` 의 REGISTRY_SITES)가 덮는 사이트인데
          // `sop_confirmation` 리터럴이 이 조건에만 있다. 헬퍼로 옮기면 가드가 값 누락으로 본다.
          // `ai_form_render` 는 위와 `pendingFormToolCallOf` 에도 있어서 여기서 빠져도 가드가 모른다.
          // 그 분기는 `apply-execution-snapshot.test.ts` 의 render_form 폼 대기 테스트가 본다.
          useExecutionStore.setState({ waitingInteractionType: waitType });
        }

        // 앞 노드가 넘긴 메시지로 시작한 첫 턴이거나 턴 도중에 연 화면이다. 서버는 아직 입력을 받지 않으므로 다음
        // 대기가 올 때까지 응답을 기다리는 것으로 둔다.
        if (isProcessingTurn) {
          useExecutionStore.getState().setWaitingAiResponse(true);
        }

        syncStoredConversation(waitingNode);
      } else if (interactionType === "buttons") {
        const btnConfig = isStructured
          ? (raw.config as Record<string, unknown> | undefined)
          : (raw.buttonConfig as Record<string, unknown> | undefined);
        pauseForButtons(waitingNode.nodeId, btnConfig ?? null);
      } else if (interactionType === "form") {
        const formConfig = isStructured
          ? (raw.config as Record<string, unknown> | undefined)
          : (raw.formConfig as Record<string, unknown> | undefined);
        pauseForForm(waitingNode.nodeId, formConfig ?? null);
      }
    }
  }
}

/**
 * 마지막 턴 재시도를 기다리는 store 에 응답을 반영한다(CLE-T-GKVH1B). 여기서 끝까지
 * 처리했으면 `"handled"`, 아래의 일반 분기로 넘길 응답이면 `"fallthrough"` 다. 재시도 ack 가 성공해도
 * 실행은 재시도 턴이 끝날 때까지 `failed` 이고 턴 끝에서 `running`(그래프를 이어 감) ·
 * `waiting_for_input`(park) 으로 간다(CLE-EXEC-STATE-RETRY 재진입 흐름).
 *
 * - `failed` 응답(종료 시각이 있는 것만 온다. 비어 있으면 앞에서 `enterLastTurnRetry` 로 끝난다): 이
 *   화면에서 보낸 재시도의 새 행이 아직 끝나지 않았으면(`isLastTurnRetryRunning`) 실행 상태를 그대로
 *   두고 기다린다(`"handled"`). ack 는 왔는데 워커가 아직 재진입하지 않아 종료 시각이 남아 있는 때다.
 *   다시 실패했거나 판단할 행이 없으면 일반 분기의 `failExecution` 이 실패로 마감하고 표시를 지운다
 *   (`"fallthrough"`).
 * - 입력 대기(`waiting_for_input`, 또는 `running` 인데 대기 행이 있는 응답): 재시도 턴이
 *   park 했다. 표시를 지우고 대기 노드의 상태를 대기로 바꾼 뒤 일반 대기 분기로 넘긴다
 *   (`"fallthrough"`). 노드 상태는 `failed` 에서 대기로 내려가므로 노드 행 루프의 낮추지 않는 규칙
 *   (`shouldUpdateStatus`)에 막힌다. WS `execution.waiting_for_input` 처리처럼 직접 바꾼다.
 * - `running`: 재시도 턴이 끝나고 그래프를 이어 간다. 실행 중으로 돌리고 응답 대기 표시를
 *   끈다(`"handled"`).
 * - 그 밖(`completed` · `cancelled`): 일반 분기가 종결로 마감하며 표시를 지운다(`"fallthrough"`).
 */
function followLastTurnRetry(
  execution: ExecutionData,
  effectiveStatus: ExecutionData["status"],
): "handled" | "fallthrough" {
  const store = useExecutionStore.getState();
  const pending = store.pendingLastTurnRetry;
  if (!pending) return "fallthrough";
  if (execution.status === "failed") {
    return pending.nodeExecutionId !== null &&
      isLastTurnRetryRunning(
        execution.nodeExecutions ?? [],
        pending.nodeExecutionId,
      )
      ? "handled"
      : "fallthrough";
  }
  if (effectiveStatus === "waiting_for_input") {
    const waitingNode = execution.nodeExecutions?.find(isNodeWaitingForInput);
    if (waitingNode) {
      store.updateNodeStatus(waitingNode.nodeId, {
        status: "waiting_for_input",
      });
    }
    store.clearLastTurnRetryPending();
    return "fallthrough";
  }
  if (execution.status === "running") {
    store.resumeFromLastTurnRetry();
    return "handled";
  }
  return "fallthrough";
}

/**
 * 노드 실행의 `startedAt`(ISO 8601)을 밀리초로 바꾼다. 없거나 파싱하지 못하면(`NaN`) 가장
 * 이른 값(`-Infinity`)으로 둔다. 시각을 알 수 없는 행은 "재시도한 행보다 늦게 시작한 행"이
 * 될 수 없고, 이전의 빈 문자열 비교와 같은 결과다. 새 입력 대기 판정(`isNewerConversationWait`)과
 * 저장된 대화의 반영 기준(`appliedConversationFor`)도 이 값으로 다른 노드 실행 행의 앞뒤를 가른다. 그쪽은
 * 견줄 기준이 되는 화면의 시각을 모르면 비교하지 않는다.
 */
function startedAtMs(startedAt: string | null | undefined): number {
  const ms = startedAt ? Date.parse(startedAt) : NaN;
  return Number.isNaN(ms) ? Number.NEGATIVE_INFINITY : ms;
}

/**
 * 재시도 턴이 아직 끝나지 않았는지. 재시도는 같은 노드에 새 노드 실행 행을 만들어 마지막
 * 턴을 다시 돌린다. 재시도한 행보다 늦게 시작한 같은 노드의 행 중 가장 늦은 행이 새 행이다.
 * 새 행이 `failed` · `cancelled` 가 아니면 아직 도는 중이거나 턴 끝 전이 직전이다.
 *
 * 재시도한 행이나 새 행을 찾지 못하면 `false` 다. 새 행은 ack 전에 만들어지므로 보통은
 * 보인다. 보이지 않는 응답에서 기다리면 끝나지 않는 폴링이 될 수 있어 실패로 마감한다.
 */
function isLastTurnRetryRunning(
  rows: NodeExecutionData[],
  retriedNodeExecutionId: string,
): boolean {
  const retried = rows.find((ne) => ne.id === retriedNodeExecutionId);
  if (!retried) return false;
  const retriedStartedAt = startedAtMs(retried.startedAt);
  let spawned: NodeExecutionData | undefined;
  for (const ne of rows) {
    if (ne.nodeId !== retried.nodeId || ne.id === retried.id) continue;
    const startedAt = startedAtMs(ne.startedAt);
    if (startedAt <= retriedStartedAt) continue;
    if (!spawned || startedAt > startedAtMs(spawned.startedAt)) spawned = ne;
  }
  return (
    spawned !== undefined &&
    spawned.status !== "failed" &&
    spawned.status !== "cancelled"
  );
}

/**
 * §7 인-에디터 실행 히스토리 — 과거 실행 한 건의 상세(`GET /executions/:id`)를
 * Run Results 드로어 + 캔버스 오버레이로 적재한다 (spec/3-workflow-editor/3-execution.md
 * §7.3 / §10.10). store 의 per-execution 상태를 비우고 `executionId`/`startedAt` 을
 * 세팅한 뒤(`startHistoryView`), 라이브 실행과 **동일한** `applyExecutionSnapshot`
 * 경로로 노드 상태·결과·terminal/waiting 상태를 hydrate 한다. 이로써:
 *  - 드로어 타임라인이 그 실행의 노드별 결과로 채워지고(§10.10),
 *  - 캔버스 노드가 그 실행의 상태 ring 오버레이를 표시하며(§7.3),
 *  - `executionId` 가 세팅돼 드로어의 Re-run(§10.14)이 "이 입력으로 다시 실행"
 *    (§7.3)을 그대로 제공한다.
 *
 * 입력은 반드시 `nodeExecutions` 를 포함한 **상세** 응답이어야 한다(목록 응답은
 * N+1 회피로 노드 본문을 제외하므로 — 14-execution-history.md §5 R-1).
 */
export function loadHistoricalExecution(execution: ExecutionData): void {
  useExecutionStore
    .getState()
    .startHistoryView(execution.id, execution.startedAt ?? null);
  applyExecutionSnapshot(execution);
}

/**
 * 저장된 대화에서 화면에 아직 반영하지 않은 메시지를 뒤에 붙인다(CLE-EXEC-HYDRATION 「저장된 대화의 새 턴」).
 * REST 응답과 `execution.snapshot` 이 함께 쓴다. 어디까지 붙일지는 `appliedConversationFor` 가, 붙이고 합치는
 * 일은 `appendStoredMessages` 가 맡는다. 새 메시지를 붙였고 노드가 다시 입력을 기다리면 그 턴의 응답이 끝난
 * 것이라 응답 대기 표시를 끈다. 재개 스냅샷(`resumed`)은 응답이 아직 오는 중이라 표시를 둔다.
 */
function syncStoredConversation(
  waitingNode: NodeExecutionData | undefined,
): void {
  if (!isAiConversationWaiting(waitingNode)) return;
  const {
    conversationMessages,
    conversationCoverage,
    setConversationMessages,
    setWaitingAiResponse,
  } = useExecutionStore.getState();
  const turnCount = persistedTurnCount(waitingNode.outputData);
  const applied = appliedConversationFor(waitingNode, turnCount);
  if (!applied) return;

  const next = appendStoredMessages(
    conversationMessages,
    applied,
    waitingNode.outputData,
  );
  if (next.items === conversationMessages) return;
  if (!next.appended) {
    // 이미 보이는 AI 메시지에 빠진 폼만 붙였다. 반영 위치는 그대로다.
    setConversationMessages(next.items, conversationCoverage);
    return;
  }
  setConversationMessages(next.items, {
    nodeExecutionId: waitingNode.id,
    startedAt: waitingNode.startedAt,
    turnCount,
    messages: next.messages,
    itemCount: next.itemCount,
  });
  if (!isAiResumedWaitingEnvelope(waitingNode.outputData)) {
    setWaitingAiResponse(false);
  }
}

/**
 * 이 대기 행의 저장된 대화를 화면의 어디에 이어 붙일지. 붙이면 안 되는 응답이면 `null` 이다.
 *
 * - 화면의 대화가 비어 있으면 모두 붙인다(`all`).
 * - 화면에 이 행의 에러 줄이 이미 있으면 붙이지 않는다. 행이 끝나기 전에 뜬 늦은 응답이다.
 * - 저장된 대화를 반영한 적이 없거나 대화를 채운 행을 모르면 새로 시작한 행(`newRow`)으로 본다. 앞의 것은 화면에
 *   보낸 메시지만 있을 때이고, 뒤의 것은 폼 · 버튼 노드의 대기 이벤트가 앞선 대화 스레드로 화면을 채운 뒤다.
 * - 마지막으로 반영한 행이면 적어 둔 메시지 뒤부터다(`after`). 저장된 턴 수가 더 작으면 늦게 온 옛 응답이라
 *   붙이지 않는다.
 * - 더 늦게 시작한 다른 행이면 새로 시작한 행(`newRow`)이다. 마지막 턴 재시도만 앞 행의 대화로 시작하므로 적어 둔
 *   메시지 뒤부터다(`after`). 재시도인지는 `continuesFailedRow` 가 가른다. 실패한 턴의 도구 호출은 새 행에 없으므로
 *   `retriesFailedTurn` 을 달아 마지막 고객 메시지까지만 겹쳐도 되게 한다.
 * - 더 늦게 시작하지 않았거나 견줄 시각이 없으면 붙이지 않는다. 옛 대화를 다시 붙이게 될 수 있다.
 */
function appliedConversationFor(
  row: NodeExecutionData,
  turnCount: number | undefined,
): AppliedConversation | null {
  const {
    conversationMessages,
    conversationCoverage: coverage,
    nodeResults,
  } = useExecutionStore.getState();
  if (conversationMessages.length === 0) return { kind: "all" };
  if (conversationMessages.some((item) => item.systemError?.rowId === row.id)) {
    return null;
  }
  if (!coverage) return { kind: "newRow", itemCount: 0 };

  const { messages, itemCount } = coverage;
  const newRow: AppliedConversation = { kind: "newRow", itemCount };
  const after: AppliedConversation = { kind: "after", messages, itemCount };
  if (!coverage.nodeExecutionId && messages.length === 0) return newRow;
  if (coverage.nodeExecutionId === row.id) {
    const isStale =
      turnCount !== undefined &&
      coverage.turnCount !== undefined &&
      turnCount < coverage.turnCount;
    return isStale ? null : after;
  }
  const appliedStartedAt = startedAtMs(coverage.startedAt);
  if (
    !Number.isFinite(appliedStartedAt) ||
    startedAtMs(row.startedAt) <= appliedStartedAt
  ) {
    return null;
  }
  const isLastTurnRetry =
    coverage.nodeExecutionId !== undefined &&
    continuesFailedRow(coverage.nodeExecutionId, row.nodeId, nodeResults);
  if (isLastTurnRetry) return { ...after, retriesFailedTurn: true };
  const appliedRow = nodeResults.find(
    (result) => result.nodeExecutionId === coverage.nodeExecutionId,
  );
  return { ...newRow, leftByCondition: endedByCondition(appliedRow?.outputData) };
}

/** AI 에이전트가 조건 포트로 나간 출력인지. 다음 노드로 고객 메시지를 넘겼을 수 있다(CLE-NODE-SOP-CARRY). */
function endedByCondition(outputData: unknown): boolean {
  return readStoredOutput(outputData).resultNode?.endReason === "condition";
}

/** 저장 출력의 턴 수(`output.result.turnCount`). 없으면 `undefined` 다. */
function persistedTurnCount(outputData: unknown): number | undefined {
  const turnCount = readPersistedConvConfig(
    outputData as Record<string, unknown>,
  )?.turnCount;
  return typeof turnCount === "number" ? turnCount : undefined;
}

/**
 * 저장된 메시지가 있는 AI 대화 대기 노드이고 store 도 AI 대화 대기 상태인지. ai_conversation
 * (chat) 와 ai_form_render (chat + form input overlay), sop_confirmation (chat + 확인 카드)
 * 모두 multi-turn timeline 을 가진다.
 */
function isAiConversationWaiting(
  waitingNode: NodeExecutionData | undefined,
): waitingNode is NodeExecutionData & {
  outputData: NonNullable<NodeExecutionData["outputData"]>;
} {
  if (!waitingNode?.outputData) return false;
  const { waitingInteractionType } = useExecutionStore.getState();
  return isMultiTurnInteractionType(waitingInteractionType);
}

/**
 * 스냅샷이 실어 온 AI 대화 대기가 화면에 떠 있는 대기(`conversationWait`)보다 새것인지. 새것이면 카드 · 선택지 ·
 * 폼을 첫 진입처럼 새로 띄운다(CLE-EXEC-HYDRATION 「같은 노드의 다음 입력 대기」).
 *
 * - 같은 노드 실행 행이면 저장된 턴 수가 더 커야 한다. 다른 행이면(반복 안의 다음 회차) 더 늦게 시작한 행이어야 한다.
 * - 재개 스냅샷(`resumed`)은 턴을 처리하는 중이라 새 대기가 아니다. 저장된 카드는 이미 답한 것일 수 있다.
 * - 견줄 값이 없으면 새것으로 보지 않는다. 같은 대기를 새것으로 보면 사용자가 고치던 카드 값이 지워진다.
 */
function isNewerConversationWait(waitingNode: NodeExecutionData): boolean {
  const { conversationWait: shown } = useExecutionStore.getState();
  if (!shown || !waitingNode.outputData) return false;
  if (isAiResumedWaitingEnvelope(waitingNode.outputData)) return false;
  if (shown.nodeExecutionId && shown.nodeExecutionId !== waitingNode.id) {
    const shownStartedAt = startedAtMs(shown.startedAt);
    return (
      Number.isFinite(shownStartedAt) &&
      startedAtMs(waitingNode.startedAt) > shownStartedAt
    );
  }
  const turnCount = persistedTurnCount(waitingNode.outputData);
  return (
    turnCount !== undefined &&
    shown.turnCount !== undefined &&
    turnCount > shown.turnCount
  );
}

/**
 * 재개 스냅샷(`resumed`)을 실은 행이 화면에 떠 있는 대기보다 늦게 시작한 다른 행인지. 앞 노드가 넘긴 메시지로 시작한
 * 첫 턴이다(CLE-NODE-SOP-CARRY 「첫 턴」). 그 노드는 입력 대기 없이 첫 턴을 돌아서 이 응답이 처음 보이는 모습이다.
 *
 * 더 늦게 시작하지 않은 행은 같은 행이거나 늦게 온 옛 응답이다. 화면의 대기가 언제 시작했는지 모르면 노드가 다른지만
 * 본다.
 */
function isFirstTurnOfLaterRow(row: NodeExecutionData): boolean {
  const { conversationWait, nodeResults, waitingNodeId } =
    useExecutionStore.getState();
  // 폼 · 버튼 대기에는 `conversationWait` 가 없다. 그 노드의 결과 행에서 시작 시각을 찾는다.
  const shown =
    conversationWait ??
    nodeResults.findLast((result) => result.nodeId === waitingNodeId);
  const shownStartedAt = startedAtMs(shown?.startedAt);
  return Number.isFinite(shownStartedAt)
    ? startedAtMs(row.startedAt) > shownStartedAt
    : row.nodeId !== waitingNodeId;
}

/** 대화 설정에서 고객이 답할 확인 카드와 선택지를 뺀다. 폼은 재개 스냅샷의 설정에 들어가지 않는다. */
function withoutCards(
  config: Record<string, unknown>,
): Record<string, unknown> {
  return { ...config, pendingConfirmations: null, pendingChoices: null };
}

/**
 * 저장 출력이 structured envelope(`{ config, output, status, meta: { interactionType } }`)인지.
 * 아니면 legacy flat(`{ type: 'form', formConfig, interactionType, ... }`)이다.
 */
function isStructuredEnvelope(raw: Record<string, unknown>): boolean {
  return typeof raw === "object" && "config" in raw && "output" in raw;
}

/** 저장 출력에서 `waitingConversationConfig` 로 쓸 대화 설정을 읽는다. */
function readPersistedConvConfig(
  raw: Record<string, unknown>,
): Record<string, unknown> | undefined {
  return isStructuredEnvelope(raw)
    ? buildConvConfigFromStructured(raw)
    : (raw.conversationConfig as Record<string, unknown> | undefined);
}

/**
 * 저장 출력의 `output.interaction` 에서 `render_form` 폼 정보를 꺼낸다. 대기 이벤트의
 * `conversationConfig.pendingFormToolCall` 과 같은 모양이다. 폼 대기가 아니거나(재개 스냅샷은 `form_submitted` ·
 * `message_received` 를 싣는다) 폼을 그릴 값이 모자라면 `undefined` 다.
 */
function pendingFormToolCallOf(
  interaction: unknown,
): { toolCallId: string; formConfig: Record<string, unknown> } | undefined {
  const { type, data } = (interaction ?? {}) as {
    type?: unknown;
    data?: { toolCallId?: unknown; formConfig?: unknown } | null;
  };
  if (type !== "ai_form_render") return undefined;
  const toolCallId = data?.toolCallId;
  const formConfig = data?.formConfig;
  if (typeof toolCallId !== "string" || !formConfig) return undefined;
  return {
    toolCallId,
    formConfig: formConfig as Record<string, unknown>,
  };
}

/**
 * Structured envelope (`{config, output:{result:{...}}, meta, status}`) 에서
 * SummaryView 가 기대하는 `conversationConfig` shape 으로 평탄화한다.
 * D6 (2026-05-17) 통일로 multi-turn 대화 상태(`message` / `turnCount` /
 * `maxTurns` / `messages`)는 `output.result.*`, handler 설정 (model, mode,
 * systemPrompt 등)은 `config.*` 에 분리되어 있어, snapshot reconcile 이
 * 두 위치를 병합해야 단계 카운터 등 UI 가 정상 동작한다. handler config
 * 가 base, output.result 가 override (같은 `maxTurns` 가 양쪽에 있을 때
 * runtime 의 실제 값을 우선).
 */
export function buildConvConfigFromStructured(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const handlerConfig =
    (raw.config as Record<string, unknown> | undefined) ?? {};
  const output = raw.output as Record<string, unknown> | undefined;
  const result = output?.result as Record<string, unknown> | undefined;
  const merged: Record<string, unknown> = { ...handlerConfig };
  if (result) {
    if (typeof result.message === "string") merged.message = result.message;
    if (typeof result.turnCount === "number") merged.turnCount = result.turnCount;
    if (typeof result.maxTurns === "number") merged.maxTurns = result.maxTurns;
    if (Array.isArray(result.messages)) merged.messages = result.messages;
  }
  const pendingFormToolCall = pendingFormToolCallOf(output?.interaction);
  if (pendingFormToolCall) merged.pendingFormToolCall = pendingFormToolCall;
  // SOP 에이전트 노드는 대기 저장 출력의 최상위 `conversationConfig` 에 확인 카드 · 선택지를 싣는다
  // (CLE-NODE-SOP-CARD 「확인 카드」). 대기 이벤트의 `nodeOutput.conversationConfig` 와 같은 키로 옮긴다.
  const persistedConv = raw.conversationConfig as Record<string, unknown> | undefined;
  if (persistedConv && typeof persistedConv === "object") {
    if ("pendingConfirmations" in persistedConv) {
      merged.pendingConfirmations = persistedConv.pendingConfirmations;
    }
    if ("pendingChoices" in persistedConv) {
      merged.pendingChoices = persistedConv.pendingChoices;
    }
  }
  return merged;
}

// ────────────────────────────────────────────────────────────────────────────
// Internal helpers (also used by use-execution-events.ts).
// ────────────────────────────────────────────────────────────────────────────

/**
 * NodeExecution 이 사용자 입력 대기 상태인지 — `status` 컬럼과 `outputData.status`
 * 봉투 신호를 **함께** 본다.
 *
 * Backend blocking 노드(carousel/form/AI)는 `executeNode` 가 핸들러 봉투
 * (`outputData.status='waiting_for_input'`)를 먼저 저장하고 `NodeExecution.status`
 * 컬럼은 `running` 으로 둔 뒤, 직후 `waitForXxx` 가 atomic 으로 `waiting_for_input`
 * 전이한다 (spec §전이 원자성). 그 사이 snapshot 이 읽히면 `ne.status==='running'`
 * 인데 `outputData.status==='waiting_for_input'` 인 intra-row inconsistent row 가
 * 도착한다 (backend `executions.service.findById` 가 1차 정규화하지만, WS snapshot·
 * read-replica·legacy 응답 경로에선 여전히 도착 가능). `ne.status` 한 필드만 신뢰하면
 * waiting UI 가 hydrate 되지 않거나(첫 진입), 먼저 도착한 WS waiting 이벤트의 상태가
 * resume 으로 오인돼 wipe 된다 (Carousel disabled stuck 회귀).
 *
 * terminal(completed/failed/skipped/cancelled) row 는 stale 봉투 문자열이
 * 재트리거하지 않도록 제외 — `running`/`pending` 일 때만 봉투 신호를 채택한다.
 *
 * AI 대화 노드(AI 에이전트 · 정보 추출기)의 재개 턴도 대기로 본다. 재개 claim 이 행을
 * `running` 으로 바꾸고 엔진은 LLM 호출 전에 재개 스냅샷(`outputData.status ===
 * 'resumed'`, `meta.interactionType === 'ai_conversation'`)을 저장한다. 이 행을 대기로
 * 보지 않으면 LLM 호출 동안 `resumeFromConversation()` 이 대화 화면을 비운다(NERV
 * `CLE-NODE-AGENT-OUTPUT` 「멀티턴 재개」, `CLE-EXEC-STATE`). form · buttons 의
 * `resumed` 는 곧 종결되는 마지막 출력이라 `interactionType` 으로 제외한다.
 *
 * **Backend 동기 변경 필요**: 이 함수의 판정 조건(`status` + `outputData.status`
 * 봉투 신호 채택 범위, terminal 제외 기준)을 변경할 때는 backend
 * `executions.service.ts: reconcilePreParkWaitingStatus` 도 **동일 조건으로**
 * 함께 변경해야 한다. 두 함수는 의도적 중복 방어 레이어이며
 * (backend read-side normalization + frontend defense-in-depth), 한쪽만 변경하면
 * 불일치 창이 다시 열린다.
 */
export function isNodeWaitingForInput(ne: NodeExecutionData): boolean {
  if (ne.status === "waiting_for_input") return true;
  if (ne.status === "running" || ne.status === "pending") {
    const status = (ne.outputData as { status?: unknown } | null)?.status;
    if (status === "waiting_for_input") return true;
    return isAiResumedWaitingEnvelope(ne.outputData);
  }
  return false;
}

/**
 * `outputData` 봉투가 AI 대화 재개 턴의 스냅샷인지 본다
 * (`status === "resumed"` + `meta.interactionType === "ai_conversation"`).
 * form · buttons 의 `resumed` 는 곧 종결되는 마지막 출력이라 `interactionType` 으로 제외한다.
 * backend `isAiResumedWaitingEnvelope`(`ai-conversation-helpers.ts`)와 같은 조건이고,
 * 두 쪽의 테스트가 같은 케이스 표를 쓴다.
 */
export function isAiResumedWaitingEnvelope(outputData: unknown): boolean {
  const envelope = outputData as {
    status?: unknown;
    meta?: { interactionType?: unknown } | null;
  } | null;
  return (
    envelope?.status === "resumed" &&
    envelope.meta?.interactionType === "ai_conversation"
  );
}

export function mapNodeStatus(
  status: NodeExecutionData["status"],
): NodeExecutionStatus {
  switch (status) {
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "skipped":
      return "skipped";
    case "cancelled":
      return "cancelled";
    case "waiting_for_input":
      return "waiting_for_input";
    default:
      return "pending";
  }
}

export function getCategoryForType(nodeType: string): string {
  return getNodeDefinition(nodeType)?.category ?? "unknown";
}

/**
 * snapshot reconcile 의 마지막 안전망 — backend 가 envelope `meta.interactionType`
 * 을 빠뜨려도 nodeType 으로 분기를 유추해 store 의 waitingInteractionType 을
 * 정확히 set 한다. 누락 시 page.tsx 의 `isWaitingButtons` 가 false 로 떨어져
 * Preview 탭의 버튼이 콜백 없이 disabled 로 그려지는 회귀가 발생한다.
 */
export function inferInteractionTypeFromNodeType(
  nodeType: string | undefined,
): "form" | "buttons" | "ai_conversation" | undefined {
  if (!nodeType) return undefined;
  if (nodeType === "form") return "form";
  if (
    nodeType === "carousel" ||
    nodeType === "chart" ||
    nodeType === "table" ||
    nodeType === "template"
  ) {
    return "buttons";
  }
  if (isConversationNodeType(nodeType)) return "ai_conversation";
  return undefined;
}

// Higher priority = more terminal. Prevents stale WS events from overwriting.
const STATUS_PRIORITY: Record<string, number> = {
  pending: 0,
  running: 1,
  waiting_for_input: 2,
  completed: 3,
  failed: 3,
  skipped: 3,
  cancelled: 3,
};

export function shouldUpdateStatus(
  current: NodeExecutionStatus | undefined,
  incoming: NodeExecutionStatus,
): boolean {
  if (!current) return true;
  return (STATUS_PRIORITY[incoming] ?? 0) >= (STATUS_PRIORITY[current] ?? 0);
}
