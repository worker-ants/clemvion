"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { isMultiTurnInteractionType } from "@/lib/conversation/interaction-type-registry";
import { toast } from "sonner";
import { getWsClient } from "./ws-client";
import {
  selectShouldPoll,
  selectStoreExecutionCancelled,
  shouldUpdateStatus,
  useExecutionStore,
  type ConversationItem,
  type WaitingInteractionType,
} from "../stores/execution-store";
import { ensureFreshAccessToken, getAccessToken } from "../api/client";
import { ExecutionData } from "../api/executions";
import {
  applyExecutionSnapshot,
  getCategoryForType,
  inferInteractionTypeFromNodeType,
} from "./apply-execution-snapshot";
import {
  messagesToConversationItems,
  parseHistoryMessages,
  readStoredOutput,
  toolStatusMapFromItems,
  type RawMessage,
  type ConversationTurn,
} from "@/lib/conversation/conversation-utils";
import { timelineMessages } from "@/lib/conversation/append-stored-messages";
import { continuesFailedRow } from "@/lib/conversation/continues-failed-row";
import { currentShownTurn } from "@/lib/conversation/node-turns";
import { itemsOfWaitingThread } from "@/lib/conversation/waiting-thread-items";
import { tryParseJson } from "@/lib/utils/parse-json";
import {
  REALTIME_TIMEOUT_MS,
  nextRealtimePhase,
  type RealtimePhase,
  type RealtimeSignal,
} from "./realtime-phase";
import {
  asRecord,
  extractNodeErrorCode,
  extractNodeErrorPayload,
  isSnapshotFor,
  lastTurnRetryKey,
  makeSystemErrorItem,
  sanitizeUuid,
} from "./execution-event-payload";
import { createLastTurnRetryProbe } from "./last-turn-retry-probe";
import { assertNever } from "@/lib/utils/exhaustive";
import { sopTraceEventsFromPayload } from "@/lib/sop-trace/sop-trace-events";
import { useSopTraceStore } from "../stores/sop-trace-store";
import { useT } from "@/lib/i18n";

/** 연결 지연 안내와 멈춤 안내가 함께 쓰는 토스트 */
const CONNECTION_TOAST_ID = "ws-connection-warning";

interface UseExecutionEventsOptions {
  executionId: string | null;
}

interface UseExecutionEventsReturn {
  isConnected: boolean;
  /**
   * WS 로 이 실행의 실시간 데이터를 받지 못하는 중이라 REST 폴링으로 store 를
   * 채워야 하는지. 실시간 경로 상태(`RealtimePhase`)가 `fallback` 일 때 켜진다.
   * 구독이 실패했거나(`subscribed` 실패 ack · 연결 실패) 스냅샷과 이벤트가 10초 안에
   * 오지 않으면 켜지고, 스냅샷이나 이 실행의 이벤트가 오면 꺼진다. 폴링은 호출자가
   * `useExecutionPollingFallback` 으로 붙인다(에디터). 10초 지연 토스트(i18n 키
   * `executions.realtimeFallback`)와 켜지는 시점이 다르다. 구독 실패가 분명하면 이 값은
   * 바로 켜지고 토스트는 10초를 기다린다.
   */
  needsRestPolling: boolean;
  /**
   * 이 실행의 스냅샷이나 이벤트를 받고 있는지(`RealtimePhase` 가 `receiving`). 거짓이면 스냅샷이 오거나
   * REST 폴링이 켜져 store 를 채우기를 기다리는 중이다.
   */
  receivingRealtime: boolean;
}

/**
 * 노드 종료 이벤트의 에러를 대화 끝에 에러 줄(`system_error`)로 붙일지 정한다
 * ([실행 드로어](CLE-EXEC-RUN-DRAWER) 「멀티턴 에러 종료」). 세 조건을 다 만족해야 붙인다.
 *
 * - 대화 노드다. 대화 노드는 AI 에이전트 · 정보 추출기 · SOP 에이전트이고 판정에는
 *   {@link inferInteractionTypeFromNodeType} 를 쓴다. 정보 추출기의 재개 턴 LLM 실패는
 *   `node.completed` 로, SOP 에이전트의 재개 턴 실패는 `node.failed` 로 온다. 그래서 두 핸들러가
 *   모두 {@link showConversationError} 를 거쳐 이 판정을 부른다.
 * - 멀티턴이다. 단일 턴(AI 에이전트 · 정보 추출기)도 error 포트 출력(`output.output.error`)을
 *   싣지만 이 store 에 대화를 쌓지 않는다. store 에 남은 대화는 앞선 다른 노드의 것이고 되돌릴
 *   턴도 없다. 설정 에코의 `mode` 가 `single_turn` 인지로 가른다. SOP 에이전트의 설정 에코에는
 *   `mode` 가 없다.
 * - store 에 이미 대화가 있다. 실패 전에 턴이 하나도 없으면 붙일 대화가 없고, 일반 실패처럼
 *   오류 탭이 보여 준다. 그 대화가 앞 노드의 것이면 {@link showConversationError} 가 가른다.
 */
function isMultiTurnConversationContext(
  nodeType?: string,
  rawOutput?: unknown,
): boolean {
  if (inferInteractionTypeFromNodeType(nodeType) !== "ai_conversation") {
    return false;
  }
  const mode = asRecord(asRecord(rawOutput)?.config)?.mode;
  if (mode === "single_turn") return false;
  return useExecutionStore.getState().conversationMessages.length > 0;
}

/**
 * 화면의 대화가 이 노드 실행 행의 것인지. 마지막 턴 재시도의 새 행은 실패한 행의 대화를 이어 가므로 그 대화도
 * 자기 것이다. 화면의 대화가 어느 행의 것인지 모르면(`conversationCoverage`) 자기 것으로 본다.
 *
 * `execution.ai_message` 처리와 달리 지금 대기의 행(`conversationWait`)은 보지 않는다. 대화 스레드만 실은 대기는
 * 여러 노드의 메시지로 화면을 채우므로 대기의 행이 그 대화의 행이라고 할 수 없다. 저쪽은 고른 노드만 정하지만
 * 여기서 다른 행의 것으로 잘못 보면 에러 줄이 빠지거나 보이던 대화가 바뀐다.
 */
function ownsShownConversation(
  nodeId: string,
  nodeExecutionId: string | undefined,
): boolean {
  const { conversationCoverage, nodeResults } = useExecutionStore.getState();
  const shownRowId = conversationCoverage?.nodeExecutionId;
  if (!shownRowId || !nodeExecutionId || shownRowId === nodeExecutionId) {
    return true;
  }
  return continuesFailedRow(shownRowId, nodeId, nodeResults);
}

/**
 * 대화 노드가 에러로 끝났을 때 에러 줄(`system_error`)을 그 노드의 대화 끝에 붙인다. 호출자는 노드의 결과 행을 먼저
 * store 에 넣는다.
 *
 * 화면에 앞 노드의 대화가 떠 있을 수 있다. 앞 노드가 넘긴 메시지로 시작한 첫 턴이 안내(`execution.ai_message`) 없이
 * 끝난 경우다(CLE-NODE-SOP-CARRY 「첫 턴」). 그때는 `ai_message` 를 받았을 때처럼 이 노드의 대화로 바꾼 뒤 붙이고
 * 그 노드를 고른다. 출력에 대화가 없으면 붙이지 않는다. 턴을 시작하기 전의 실패라 오류 탭이 보여 준다.
 */
function showConversationError(payload: {
  nodeId: string;
  nodeExecutionId?: string;
  nodeType?: string;
  nodeLabel?: string;
  output?: unknown;
  startedAt?: string;
  finishedAt?: string;
  timestamp?: string;
}): void {
  const error = extractNodeErrorPayload(payload.output);
  if (
    !error ||
    !isMultiTurnConversationContext(payload.nodeType, payload.output)
  ) {
    return;
  }
  const { retryable, retryAfterSec } = error.details ?? {};
  const errorItem = makeSystemErrorItem({
    code: error.code,
    message: error.message,
    retryable: retryable === true,
    retryAfterSec:
      typeof retryAfterSec === "number" ? retryAfterSec : undefined,
    nodeId: payload.nodeId,
    nodeLabel: payload.nodeLabel ?? payload.nodeId,
    nodeExecutionId: lastTurnRetryKey(
      payload.nodeType,
      payload.nodeExecutionId,
    ),
    rowId: payload.nodeExecutionId,
    timestamp: payload.finishedAt ?? payload.timestamp,
  });

  const store = useExecutionStore.getState();
  if (ownsShownConversation(payload.nodeId, payload.nodeExecutionId)) {
    store.addConversationMessage(errorItem);
    return;
  }
  const messages = timelineMessages(
    readStoredOutput(payload.output).messages ?? [],
  );
  if (messages.length === 0) return;
  // 저장된 출력에서 만든 에러 줄에는 재시도 키가 없다. 위에서 만든 것을 쓴다.
  const own = parseHistoryMessages(payload.output).filter(
    (item) => item.type !== "system_error",
  );
  const row = store.findNodeResult(payload.nodeExecutionId, payload.nodeId);
  store.setConversationMessages([...own, errorItem], {
    nodeExecutionId: payload.nodeExecutionId,
    startedAt: row?.startedAt,
    messages,
  });
  store.selectResultNode(row?.nodeExecutionId ?? payload.nodeId);
}

export function useExecutionEvents({
  executionId,
}: UseExecutionEventsOptions): UseExecutionEventsReturn {
  const t = useT();
  const [isConnected, setIsConnected] = useState(false);
  // 이 실행의 실시간 경로 상태(`nextRealtimePhase`). 폴링 신호(`needsRestPolling`)와 지연
  // 토스트가 모두 이 값 하나에서 나온다. WS handshake(isConnected)로는 실시간 수신을 가릴 수
  // 없다. 싱글턴 소켓이 이미 연결돼 있으면 connect 가 다시 오지 않기 때문이다. 그래서 이
  // 실행의 스냅샷 · 이벤트가 왔는지로 가른다.
  const [realtimePhase, setRealtimePhase] = useState<RealtimePhase>("awaiting");
  // React 19 권장 패턴 — render-time prop-change reset (useEffect+setState 대신).
  // executionId 가 새 값으로 바뀌면 새 실행의 스냅샷을 기다리는 상태로 바로 되돌린다.
  // set-state-in-effect lint rule 충돌 회피.
  const [prevExecutionId, setPrevExecutionId] = useState(executionId);
  // 마지막으로 적용한 `conversationThread.nextSeq`. 동일 nextSeq 재emit
  // (WS reconnect) 만 skip 하고, message snapshot 으로 thread 가 덮어써진
  // 뒤 새 waiting tick 이 오면 nextSeq 가 advance 했다면 재적용해 source
  // 별 시각 분기 (spec §9.1) 를 복원한다 — store 의 item 수 비교 (기존
  // 가드) 는 message-derived 결과가 마침 같은 길이가 되면 항상 skip 돼
  // presentation_user 가 저장된 메시지에서 만든 항목으로 남는 회귀를 만들었다.
  // 저장된 메시지에는 노드 종류와 버튼 ID 가 없다.
  const lastAppliedThreadSeqRef = useRef<number | null>(null);
  if (prevExecutionId !== executionId) {
    setPrevExecutionId(executionId);
    setRealtimePhase("awaiting");
  }

  const {
    startExecution,
    updateNodeStatus,
    addNodeResult,
    completeExecution,
    failExecution,
    cancelExecution,
    pauseForForm,
    resumeFromForm,
    pauseForButtons,
    resumeFromButtons,
    pauseForConversation,
    resumeFromConversation,
    setConversationMessages,
    appendOptimisticUserMessage,
    upsertToolItem,
    updateToolItem,
    updateConversationConfig,
  } = useExecutionStore();

  const handleExecutionStarted = useCallback(
    (data: unknown) => {
      const payload = data as { executionId?: string };
      if (!payload.executionId) return;

      // Backward compat guard: older backends may emit execution.started
      // instead of execution.resumed when resuming from a form submission.
      // Avoid resetting nodeResults when we're just resuming.
      const current = useExecutionStore.getState();
      if (
        selectStoreExecutionCancelled(current) &&
        payload.executionId === current.executionId
      ) {
        return;
      }
      if (current.status === "waiting_for_input") {
        resumeFromForm();
        return;
      }

      startExecution(payload.executionId);
    },
    [startExecution, resumeFromForm],
  );

  const handleExecutionResumed = useCallback(() => {
    const current = useExecutionStore.getState();
    const { waitingInteractionType } = current;
    // Exhaustive switch on WaitingInteractionType — adding a new value to
    // execution-store without handling it here triggers a TS compile error
    // (assertNever sentinel). spec/conventions/interaction-type-registry.md §1.2.
    switch (waitingInteractionType) {
      case "ai_conversation":
        resumeFromConversation();
        return;
      case "sop_confirmation":
        // SOP 확인 카드 대기는 `ai_conversation` 의 하위 상태다. AI 노드의 재개 이벤트는 대화가
        // 끝났을 때만 오므로 대화 대기를 푼다(CLE-IX-TYPES 처리 분기 매트릭스 (a)).
        resumeFromConversation();
        return;
      case "buttons":
        resumeFromButtons();
        return;
      case "form":
        resumeFromForm();
        return;
      case "ai_form_render":
        // render_form blocking shares the form-submit dispatch path —
        // waitForAiConversation 의 form_submitted 분기가 다음 turn 을 enqueue.
        resumeFromForm();
        return;
      case null:
        // Reconnect race: snapshot hydration may not yet have set the type.
        // Default to form path which is the most permissive (re-emit safe).
        resumeFromForm();
        return;
      default:
        assertNever(
          waitingInteractionType,
          "WaitingInteractionType@handleExecutionResumed",
        );
    }
  }, [resumeFromForm, resumeFromButtons, resumeFromConversation]);

  const handleExecutionCompleted = useCallback(() => {
    completeExecution();
  }, [completeExecution]);

  const handleExecutionFailed = useCallback(
    (data: unknown) => {
      // `error` 는 EIA §6.4 object(`{code, message, nodeId, details?}`)다. 종전엔
      // `{ error?: string }` 으로 **캐스팅**만 해 뒀는데 캐스팅은 검증이 아니라서, 백엔드가
      // object 로 바꿨을 때 타입체커가 아무 말도 하지 않았다. 그대로 두면 아래 스토어를
      // 거쳐 `{item.error}` 가 JSX child 로 렌더돼 React 가 던진다
      // ("Objects are not valid as a React child") — 진행 중 tool 호출이 있는 상태에서
      // 실행이 실패하면 재현되는 흔한 경로다.
      //
      // 같은 파일 `node.failed` 핸들러가 이미 쓰는 관용구로 통일한다. 레거시 문자열
      // (배포 경계에서 재생되는 이벤트)도 계속 받는다.
      const payload = data as {
        error?: string | { code?: string | null; message?: string } | null;
      };
      const errorMessage =
        typeof payload.error === "string"
          ? payload.error
          : payload.error?.message;
      failExecution(
        errorMessage,
        extractNodeErrorCode(payload.error, undefined),
      );
    },
    [failExecution],
  );

  const handleWaitingForInput = useCallback(
    (data: unknown) => {
      const payload = data as {
        waitingNodeId?: string;
        waitingNodeType?: string;
        waitingNodeLabel?: string;
        nodeExecutionId?: string;
        // ISO 8601 — backend 가 NodeExecution.startedAt 을 동봉. NODE_STARTED
        // race miss 시에도 store 가 row 정렬 키를 잃지 않도록 한다.
        startedAt?: string;
        interactionType?: WaitingInteractionType;
        nodeOutput?: unknown;
        buttonConfig?: unknown;
        // spec/5-system/6-websocket-protocol.md §4.4.5 — backend 가 항상
        // 동봉하는 ConversationThread snapshot. spec/conventions/conversation
        // -thread.md §9.3 에 의해 conversation Preview 의 1차 데이터 소스.
        // emit messages (`convConfig.messages`) 는 LLM debug 패널 전용.
        conversationThread?: {
          /** v1 fixed: `"default"` */
          id?: string;
          /** == turns.length; used for idempotent re-application. */
          nextSeq?: number;
          turns?: ConversationTurn[];
          /** Cumulative char budget (cap fast-path); ignored by UI. */
          totalChars?: number;
        };
      };
      if (!payload.waitingNodeId) return;
      if (selectStoreExecutionCancelled(useExecutionStore.getState())) return;

      const nodeType = payload.waitingNodeType ?? "unknown";
      const nodeCategory = getCategoryForType(nodeType);

      // Update node status
      updateNodeStatus(payload.waitingNodeId, {
        status: "waiting_for_input",
      });
      // nodeOutput may be at top-level (form) or nested inside buttonConfig (buttons)
      const resolvedOutput =
        payload.nodeOutput ??
        (payload.buttonConfig as Record<string, unknown> | undefined)
          ?.nodeOutput ??
        null;
      addNodeResult({
        // Propagate the DB row id so this update maps to the same timeline
        // entry created by NODE_STARTED — otherwise a second phantom row
        // appears when execution resumes (carousel button flow etc.).
        nodeExecutionId: sanitizeUuid(payload.nodeExecutionId),
        nodeId: payload.waitingNodeId,
        // Backend now includes waitingNodeLabel; older payloads fall back to
        // the id and the store's addNodeResult preserves the label that
        // NODE_STARTED already filled in.
        nodeLabel: payload.waitingNodeLabel ?? payload.waitingNodeId,
        nodeType,
        nodeCategory,
        status: "waiting_for_input",
        // 워크플로 첫 노드는 `Run` 직후 도달해 ws subscribe 완료 전 NODE_STARTED
        // 를 놓칠 race window 가 있다. backend 가 동봉한 startedAt 으로 store
        // row 를 채워 selectSortedNodeResults 가 첫 노드를 timeline 마지막으로
        // 보내는 회귀를 차단한다.
        startedAt: payload.startedAt,
        outputData: resolvedOutput,
      });

      // Resolve interactionType from top-level or inside nodeOutput.
      //
      // Defense-in-depth (Carousel buttons-disabled bug fix):
      //  1. payload.interactionType — backend top-level emit (canonical)
      //  2. nodeOutput.interactionType — legacy nested (AI multi-turn 등)
      //  3. inferInteractionTypeFromNodeType(payload.waitingNodeType) — nodeType
      //     기반 fallback (carousel/chart/table/template → 'buttons',
      //     ai_agent/information_extractor/sop_agent → 'ai_conversation', form → 'form').
      //     backend 가 (1)/(2) 모두 빠뜨려도 안전하게 분기하도록 보장.
      const nodeOutputObj = resolvedOutput as Record<string, unknown> | null;
      const interactionType =
        payload.interactionType ??
        (nodeOutputObj?.interactionType as string | undefined) ??
        inferInteractionTypeFromNodeType(payload.waitingNodeType);

      // 진단용: 위 3 fallback 모두 실패한 경우 production 에서도 noticeable
      // 하게 warn — root cause 신속 격리. 사용자 환경에 부담 없는 log only.
      if (!interactionType) {
        console.warn(
          "[handleWaitingForInput] interactionType extraction failed — buttons may render disabled",
          {
            waitingNodeId: payload.waitingNodeId,
            waitingNodeType: payload.waitingNodeType,
            payloadInteractionType: payload.interactionType,
            nodeOutputInteractionType: nodeOutputObj?.interactionType,
          },
        );
      }

      if (isMultiTurnInteractionType(interactionType)) {
        // ai_form_render shares the conversation timeline hydration path —
        // the form's preview rides as the last `ai_assistant` turn's
        // `presentations[type:'form']` and AssistantPresentationsBlock
        // renders it inline. The interactionType differentiator only steers
        // which `execution.submit_*` command the user input box dispatches
        // (resumeFromForm vs resumeFromConversation).
        const convConfig = nodeOutputObj?.conversationConfig as
          | {
              message?: string;
              // RawMessage carries `source` (spec/5-system/6-websocket-protocol.md
              // §4.4.6). Single source of truth shared with messagesToConversationItems.
              messages?: RawMessage[];
              turnCount?: number;
              maxTurns?: number;
              /** ai_form_render only — backend 가 동봉. spec §6.1.d.ii. */
              pendingFormToolCall?: {
                toolCallId: string;
                formConfig: Record<string, unknown>;
              };
              /**
               * SOP 에이전트 노드만 싣는다. 확인 카드(`sop_confirmation` 대기)와 선택지. 모양은
               * `@/lib/conversation/sop-prompts` 가 읽을 때 다시 본다(CLE-NODE-SOP-CARD 「확인 카드」).
               */
              pendingConfirmations?: unknown;
              pendingChoices?: unknown;
            }
          | undefined;
        pauseForConversation(payload.waitingNodeId, convConfig ?? null);
        // Override the interactionType the store inferred from pauseFor* —
        // ai_form_render needs `submit_form` dispatch on resume. SOP 확인 카드 대기도
        // 대기 유형을 그대로 남긴다. 값을 바꾸면 `apply-execution-snapshot.ts` 의 같은 조건도 바꾼다
        // (합치지 않은 이유는 그쪽 주석에 있다).
        if (
          interactionType === "ai_form_render" ||
          interactionType === "sop_confirmation"
        ) {
          useExecutionStore.setState({
            waitingInteractionType: interactionType,
          });
        }

        // spec/conventions/conversation-thread.md §9.3 — conversation Preview
        // 의 1차 데이터 소스는 `conversationThread.turns` snapshot. backend 가
        // 항상 동봉 (§4.4.5). source/nodeLabel/data 메타가 살아있어 raw 텍스트
        // 파싱 없이 source 별 시각 분기가 자연스럽다. emit messages
        // (`convConfig.messages`) 는 LLM debug 패널 전용으로 격리 (§9.4).
        //
        // Fallback: thread snapshot 이 비어있거나 옛 backend 가 동봉하지 않는
        // 경우 (백워드 호환), emit messages → ConversationItem 변환을 1회 사용.
        //
        // **Idempotency**: `EXECUTION_WAITING_FOR_INPUT` 는 WS reconnect 와
        // multi-turn cycle 마다 재emit 된다. snapshot 은 authoritative 이지만
        // 동일 `nextSeq` 가 재도착했을 때 다시 적용하면 그 사이 store 에
        // 누적된 in-flight live turn (`addConversationMessage`) 을 잃는다.
        // `lastAppliedThreadSeqRef` 로 마지막 적용 `nextSeq` 만 추적해
        // 동일 revision 재emit 만 skip 한다. **주의**: 기존 가드는
        // `conversationMessages.length` 와 비교했으나, multi-turn 완료 직후
        // `handleAiMessage` 가 thread items 를 message snapshot 으로 덮어쓰면
        // length 가 nextSeq 와 마침 같아져 후속 thread snapshot 이 영구
        // skip — presentation_user / system turn 이 저장된 메시지에서 만든 항목으로
        // 덮인 채 남아 source 별 시각 분기 (spec §9.1) 가 사라지는 결과를 낳았다.
        //
        // 대화를 바꿀 때마다 어느 행의 메시지를 어디까지 반영했는지 함께 적는다. 소켓이 끊긴 사이 끝난 턴은
        // REST 응답이나 재연결 스냅샷에서 그 뒤만 붙인다(CLE-EXEC-HYDRATION 「저장된 대화의 새 턴」).
        // `conversationWait` 는 바로 위 `pauseForConversation` 이 이 대기로 새로 썼다.
        const {
          conversationWait,
          conversationCoverage,
          conversationMessages: prev,
          nodeResults,
        } = useExecutionStore.getState();
        const coverage = Array.isArray(convConfig?.messages)
          ? {
              ...conversationWait,
              messages: timelineMessages(convConfig.messages),
            }
          : null;
        const threadTurns = payload.conversationThread?.turns;
        if (threadTurns?.length) {
          const nextSeq =
            payload.conversationThread?.nextSeq ?? threadTurns.length;
          if (lastAppliedThreadSeqRef.current !== nextSeq) {
            const turnDebug = asRecord(nodeOutputObj?.meta)?.turnDebug;
            const items = itemsOfWaitingThread({
              waiting: {
                nodeId: payload.waitingNodeId,
                startedAt: conversationWait?.startedAt,
              },
              messages: convConfig?.messages,
              turnRecords: Array.isArray(turnDebug) ? turnDebug : undefined,
              turns: threadTurns,
              nodeResults,
              prev,
              prevRowId: conversationCoverage?.nodeExecutionId,
            });
            if (items.length > 0) {
              setConversationMessages(items, coverage);
              lastAppliedThreadSeqRef.current = nextSeq;
            }
          }
        } else if (convConfig?.messages) {
          // Legacy / fallback path — same behaviour as before this change.
          // Skip when the store already has messages (re-emit on reconnect
          // would otherwise duplicate).
          const { conversationMessages } = useExecutionStore.getState();
          if (conversationMessages.length === 0) {
            // 첫 AI 대기의 Turn 1 디버그. 백엔드는 `nodeOutput.meta.turnDebug`(배열)와 이름이 겹치지 않게
            // `initialTurnDebug` 로 싣는다(NERV Task CLE-T-3SMSHG).
            const turnDebug = (payload as Record<string, unknown>)
              .initialTurnDebug as
              | {
                  llmCalls?: {
                    llmCalls?: Array<{
                      requestPayload?: unknown;
                      responsePayload?: unknown;
                      durationMs?: number;
                      startedAt?: string;
                      finishedAt?: string;
                    }>;
                  };
                  metadata?: { model?: string };
                }
              | undefined;
            // Legacy quirk: backend nests llmCalls under another `llmCalls`
            // key here. Flatten to the turn records the converter expects.
            const turnRecords = turnDebug?.llmCalls?.llmCalls
              ? [
                  {
                    turnIndex: convConfig.turnCount ?? 1,
                    llmCalls: turnDebug.llmCalls.llmCalls,
                  },
                ]
              : undefined;
            const items = messagesToConversationItems(convConfig.messages, {
              turnRecords,
              metaModel: turnDebug?.metadata?.model,
            });
            if (items.length > 0) {
              setConversationMessages(items, coverage);
            }
          }
        }
      } else if (interactionType === "buttons") {
        const btnConfig = payload.buttonConfig ?? nodeOutputObj?.buttonConfig;
        pauseForButtons(payload.waitingNodeId, btnConfig ?? null);
      } else {
        // Form interaction (default for backward compat).
        // New shape: `{ config: formDeclaration, output: null, status: 'waiting_for_input' }`
        // Legacy:    `{ type: 'form', formConfig: {...}, status: 'waiting_for_input' }`
        const output = nodeOutputObj as {
          formConfig?: unknown;
          config?: unknown;
          output?: unknown;
        } | null;
        const isStructured =
          output != null &&
          typeof output === "object" &&
          "config" in output &&
          "output" in output;
        const formConfig = isStructured
          ? output.config
          : (output?.formConfig ?? null);
        pauseForForm(payload.waitingNodeId, formConfig ?? null);
      }
    },
    [
      pauseForForm,
      pauseForButtons,
      pauseForConversation,
      setConversationMessages,
      updateNodeStatus,
      addNodeResult,
    ],
  );

  // spec/5-system/6-websocket-protocol.md §4.4 execution.user_message —
  // 사용자 발화(q) 조기 노출. AI 응답(a) 생성 전에 optimistic user bubble 을
  // 즉시 append 한다. 권위 출처는 후속 execution.ai_message 스냅샷이며
  // (handleAiMessage 의 REPLACE), receivedAt 로 dedup (Conversation Thread §9.7).
  const handleUserMessage = useCallback(
    (data: unknown) => {
      const payload = data as {
        nodeExecutionId?: string;
        nodeId?: string;
        message?: string;
        receivedAt?: string;
      };
      if (payload.message == null || payload.message === "") return;
      appendOptimisticUserMessage({
        content: payload.message,
        // receivedAt 누락 (옛 backend 호환) 시 빈 문자열 dedup 키 — 그래도
        // 후속 ai_message REPLACE 가 권위 스냅샷으로 reconcile 한다.
        receivedAt: payload.receivedAt ?? "",
      });
    },
    [appendOptimisticUserMessage],
  );

  const handleAiMessage = useCallback(
    (data: unknown) => {
      const payload = data as {
        // Sub-Workflow nesting 에서 같은 nodeId 의 AI Agent 가 여러 row 일
        // 수 있으므로 nodeExecutionId 로 명시 라우팅 (backend 가 동봉).
        // 옛 payload 와의 호환을 위해 optional.
        nodeExecutionId?: string;
        nodeId?: string;
        message?: string;
        turnCount?: number;
        // RawMessage carries `source` (spec/5-system/6-websocket-protocol.md
        // §4.4.6). Shared with messagesToConversationItems converter.
        messages?: RawMessage[];
        metadata?: {
          model?: string;
          inputTokens?: number;
          outputTokens?: number;
          toolCalls?: number;
          ragChunks?: number;
        };
        // The legacy flat fields requestPayload / responsePayload were
        // removed from this payload — per-call traces now live inside
        // llmCalls[]. See spec/5-system/6-websocket-protocol.md §4.4.
        llmCalls?: Array<{
          requestPayload?: unknown;
          responsePayload?: unknown;
          durationMs?: number;
          startedAt?: string;
          finishedAt?: string;
        }>;
        durationMs?: number;
      };
      if (payload.message == null) return;
      // spec/5-system/6-websocket-protocol.md §4.4 — backend always emits
      // a messages snapshot. A payload without one is an invariant
      // violation; drop it (with a dev-only warning) so we don't fall back
      // to a stale shape that hides the real bug.
      if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
        if (process.env.NODE_ENV !== "production") {
          // Log only non-sensitive identifiers — payload.llmCalls would
          // otherwise dump raw LLM request/response bodies into the console.
          console.warn(
            "[ws] execution.ai_message without messages snapshot — ignoring",
            { nodeId: payload.nodeId, turnCount: payload.turnCount },
          );
        }
        return;
      }

      const turnRecords = payload.llmCalls?.length
        ? [{ turnIndex: payload.turnCount ?? 1, llmCalls: payload.llmCalls }]
        : undefined;
      // Preserve in-flight tool status from `tool_call_completed` events —
      // without this, the snapshot replacement would briefly drop the
      // success/error badge until backend's meta.turnDebug.toolCalls shape
      // is wired into AI_MESSAGE payloads (only `messages` + `llmCalls`
      // arrive today).
      const {
        conversationMessages: previousItems,
        conversationCoverage,
        conversationWait,
        findNodeResult,
        selectResultNode,
      } = useExecutionStore.getState();
      const toolStatusByCallId = toolStatusMapFromItems(previousItems);
      const items = messagesToConversationItems(payload.messages, {
        turnRecords,
        toolStatusByCallId,
        metaModel: payload.metadata?.model,
      });
      const row = findNodeResult(payload.nodeExecutionId, payload.nodeId ?? "");
      // 다른 실행 행의 대화로 바뀔 때만 그 행을 고른다. 입력 대기에 들어가면 `pauseForConversation` 이 고르지만
      // 대기 없이 끝나는 첫 턴은 그 길을 거치지 않는다. 같은 행의 다음 응답은 사용자가 고른 노드를 바꾸지 않는다.
      // 마지막 턴 재시도의 새 행은 다른 행이라 고른다. `conversationCoverage` 에 행이 없으면(대화 스레드만 실은
      // 대기 뒤) 지금 대기의 행과 견준다.
      const shownRowId =
        conversationCoverage?.nodeExecutionId ??
        conversationWait?.nodeExecutionId;
      if (row?.nodeExecutionId && payload.nodeExecutionId !== shownRowId) {
        selectResultNode(row.nodeExecutionId);
      }
      setConversationMessages(items, {
        nodeExecutionId: payload.nodeExecutionId,
        startedAt: row?.startedAt,
        turnCount: payload.turnCount,
        messages: timelineMessages(payload.messages),
      });
      updateConversationConfig(payload);
    },
    [setConversationMessages, updateConversationConfig],
  );

  const handleToolCallStarted = useCallback(
    (data: unknown) => {
      const payload = data as {
        nodeId?: string;
        toolCallId?: string;
        name?: string;
        arguments?: string;
        startedAt?: string;
      };
      if (!payload.toolCallId || !payload.name) return;
      upsertToolItem({
        type: "tool",
        content: payload.name,
        // 이벤트의 `turnIndex` 는 노드가 센 번호라 쓰지 않는다.
        turnIndex: currentShownTurn(
          useExecutionStore.getState().conversationMessages,
        ),
        toolCallId: payload.toolCallId,
        toolArgs: tryParseJson(payload.arguments),
        toolStatus: "pending",
        // spec/5-system/6-websocket-protocol.md §4.4 — backend 동봉 startedAt 을
        // 우선 사용해 라이브/영속(history) 발생 시각을 일치시킨다. 미동봉(legacy)
        // 시에만 client 수신 시각으로 폴백.
        timestamp: payload.startedAt ?? new Date().toISOString(),
      });
    },
    [upsertToolItem],
  );

  const handleToolCallCompleted = useCallback(
    (data: unknown) => {
      const payload = data as {
        toolCallId?: string;
        content?: string;
        status?: "success" | "error";
        error?: string;
        durationMs?: number;
        startedAt?: string;
        finishedAt?: string;
      };
      if (!payload.toolCallId) return;
      const patch: Partial<ConversationItem> = {
        toolStatus: payload.status ?? "success",
        toolResult: tryParseJson(payload.content),
      };
      if (payload.durationMs !== undefined) {
        patch.durationMs = payload.durationMs;
      }
      // backend startedAt 으로 발생 시각을 권위값으로 reconcile (started 이벤트
      // 유실 시에도 정확). §4.4 영속과 동일 값.
      if (payload.startedAt !== undefined) {
        patch.timestamp = payload.startedAt;
      }
      if (payload.error !== undefined) {
        patch.error = payload.error;
      }

      // Defensive: when `tool_call_completed` arrives before the matching
      // `tool_call_started` (re-ordered delivery, slow first emit), upsert
      // a fresh item so we never leave a dangling pending elsewhere — but
      // only when the store has no item with that toolCallId yet.
      const { conversationMessages } = useExecutionStore.getState();
      const existing = conversationMessages.find(
        (i) => i.toolCallId === payload.toolCallId,
      );
      if (!existing) {
        upsertToolItem({
          type: "tool",
          content: "(unknown tool)",
          turnIndex: currentShownTurn(conversationMessages),
          toolCallId: payload.toolCallId,
          toolStatus: payload.status ?? "success",
          toolResult: tryParseJson(payload.content),
          ...(payload.durationMs !== undefined
            ? { durationMs: payload.durationMs }
            : {}),
          ...(payload.error !== undefined ? { error: payload.error } : {}),
          timestamp: payload.startedAt ?? new Date().toISOString(),
        });
        return;
      }
      updateToolItem(payload.toolCallId, patch);
    },
    [updateToolItem, upsertToolItem],
  );

  const handleNodeStarted = useCallback(
    (data: unknown) => {
      const payload = data as {
        nodeExecutionId?: string;
        parentNodeExecutionId?: string;
        nodeId?: string;
        nodeType?: string;
        nodeLabel?: string;
        timestamp?: string;
        input?: unknown;
        startedAt?: string;
      };
      if (payload.nodeId) {
        // out-of-order guard 는 nodeStatuses 의 status 다운그레이드만 차단한다.
        // Loop body 의 후속 iter / 재시도는 같은 nodeId 의 새 NodeExecution
        // row (별개 nodeExecutionId) 이므로 store row add 는 guard 와 무관하게
        // 항상 진행되어야 한다. 그렇지 않으면 후속 iter row 의 startedAt 이
        // 누락되어 selectSortedNodeResults 가 timeline 끝으로 sink 시킨다 — Loop
        // 결과의 timeline 순서가 깨지는 회귀 (iter 1 → done → iter 2 → iter 3).
        const existing = useExecutionStore
          .getState()
          .nodeStatuses.get(payload.nodeId);
        if (shouldUpdateStatus(existing?.status, "running")) {
          updateNodeStatus(payload.nodeId, { status: "running" });
        }
        addNodeResult({
          nodeExecutionId: sanitizeUuid(payload.nodeExecutionId),
          parentNodeExecutionId: sanitizeUuid(payload.parentNodeExecutionId),
          nodeId: payload.nodeId,
          nodeLabel: payload.nodeLabel ?? payload.nodeId,
          nodeType: payload.nodeType ?? "unknown",
          nodeCategory: getCategoryForType(payload.nodeType ?? "unknown"),
          status: "running",
          outputData: null,
          inputData: payload.input,
          startedAt:
            payload.startedAt ?? payload.timestamp ?? new Date().toISOString(),
        });
      }
    },
    [updateNodeStatus, addNodeResult],
  );

  const handleNodeCompleted = useCallback(
    (data: unknown) => {
      const payload = data as {
        nodeExecutionId?: string;
        parentNodeExecutionId?: string;
        nodeId?: string;
        duration?: number;
        nodeType?: string;
        nodeLabel?: string;
        output?: Record<string, unknown>;
        /** 기본 출력으로 끝난 노드의 원래 에러 메시지. 그 밖의 완료 이벤트에는 없다. */
        error?: string;
        input?: unknown;
        interactionData?: unknown;
        startedAt?: string;
        finishedAt?: string;
        timestamp?: string;
      };
      if (payload.nodeId) {
        updateNodeStatus(payload.nodeId, {
          status: "completed",
          duration: payload.duration,
          error: payload.error,
        });

        // Preserve startedAt/inputData from the matching prior entry if
        // available. Match by nodeExecutionId when present so iterations
        // stay distinct.
        const existing = useExecutionStore
          .getState()
          .findNodeResult(payload.nodeExecutionId, payload.nodeId);

        addNodeResult({
          nodeExecutionId: sanitizeUuid(payload.nodeExecutionId),
          parentNodeExecutionId:
            sanitizeUuid(payload.parentNodeExecutionId) ??
            existing?.parentNodeExecutionId,
          nodeId: payload.nodeId,
          nodeLabel: payload.nodeLabel ?? payload.nodeId,
          nodeType: payload.nodeType ?? "unknown",
          nodeCategory: getCategoryForType(payload.nodeType ?? "unknown"),
          status: "completed",
          duration: payload.duration,
          error: payload.error,
          outputData: payload.output ?? null,
          inputData: payload.input ?? existing?.inputData,
          // backend 가 payload.startedAt 을 동봉. NODE_STARTED race miss 시
          // existing 매칭 실패해도 timeline 정렬에 정확한 startedAt 사용.
          startedAt: payload.startedAt ?? existing?.startedAt,
        });

        // 대화 노드가 `port: 'error'` 로 끝나면 구조화 에러를 싣는다([실행 드로어](CLE-EXEC-RUN-DRAWER)
        // 「멀티턴 에러 종료」). 정보 추출기의 재개 턴 LLM 실패는 error 포트 출력을 정상 턴 결과로
        // 내므로 `node.failed` 가 아니라 여기로 온다. 자리는 **`output.output.error`** 다. `output` 이
        // `NodeHandlerOutput` 래퍼이기 때문이다(§4.1-a · node-output.md Principle 0). 대화 끝에
        // system_error item 을 APPEND 해 사용자가 어디서 끊겼는지 알 수 있게 한다.
        showConversationError({ ...payload, nodeId: payload.nodeId });
      }
    },
    [updateNodeStatus, addNodeResult],
  );

  const handleNodeFailed = useCallback(
    (data: unknown) => {
      // spec/5-system/6-websocket-protocol.md **§4.1-a** (2026-08-24 실측 정정) —
      // top-level `error` 는 **문자열**(message only)이고, 구조화 객체는
      // `output.output.error` 에만 있다. `output` 은 emit 경로에 따라 실린다
      // (error-port 종결·AI turn 종결 2곳만; pre-flight throw·container 실패는 미동봉).
      //
      // ~~종전 주석은 *"`error` 가 output.error 전체 구조로 운반된다"* 였다.~~
      // **그 서술이 이 파일의 결함을 낳았다** — 문자열이 오면 `null` 로 떨어져
      // `system_error` 배너가 라이브 WS 경로에서 한 번도 뜨지 않았다.
      const payload = data as {
        nodeExecutionId?: string;
        parentNodeExecutionId?: string;
        nodeId?: string;
        error?:
          | string
          | {
              code: string;
              message: string;
              details?: Record<string, unknown>;
            };
        nodeType?: string;
        nodeLabel?: string;
        input?: unknown;
        // 엔진은 실패 시에도 `nodeExec.outputData` 를 영속하고 본 payload 에
        // 동봉한다 (spec/4-nodes/3-ai/1-ai-agent.md §7.9 — error 종결은
        // `output.error` + 부분 `output.result.*` 병존). 이를 버리면 대화형
        // 노드의 미리보기가 복원 매체를 잃는다 (conversation-thread §9.9 Inv-8).
        output?: unknown;
        startedAt?: string;
        finishedAt?: string;
        timestamp?: string;
      };
      if (payload.nodeId) {
        const errorMessage =
          typeof payload.error === "string"
            ? payload.error
            : payload.error?.message;
        const errorCode = extractNodeErrorCode(payload.error, payload.output);
        updateNodeStatus(payload.nodeId, {
          status: "failed",
          error: errorMessage,
          errorCode,
        });

        const existing = useExecutionStore
          .getState()
          .findNodeResult(payload.nodeExecutionId, payload.nodeId);

        addNodeResult({
          nodeExecutionId: sanitizeUuid(payload.nodeExecutionId),
          parentNodeExecutionId:
            sanitizeUuid(payload.parentNodeExecutionId) ??
            existing?.parentNodeExecutionId,
          nodeId: payload.nodeId,
          nodeLabel: payload.nodeLabel ?? payload.nodeId,
          nodeType: payload.nodeType ?? "unknown",
          nodeCategory: getCategoryForType(payload.nodeType ?? "unknown"),
          status: "failed",
          error: errorMessage,
          errorCode,
          outputData: payload.output ?? null,
          inputData: payload.input ?? existing?.inputData,
          startedAt: payload.startedAt ?? existing?.startedAt,
        });

        // 대화 노드(AI 에이전트 · 정보 추출기 · SOP 에이전트)가 에러로 끝나면 대화 끝에
        // system_error item 을 APPEND 한다([실행 드로어](CLE-EXEC-RUN-DRAWER) 「멀티턴 에러 종료」).
        // SOP 에이전트의 재개 턴 실패는 고정 안내(`execution.ai_message`) 뒤에 이 이벤트로 온다.
        // `payload.output` 을 **반드시 넘긴다** — top-level `error` 는 문자열이라
        // 구조화 객체는 여기에만 있다. 종전 `undefined` 가 이 배너를 죽여 놨다.
        showConversationError({ ...payload, nodeId: payload.nodeId });
      }
    },
    [updateNodeStatus, addNodeResult],
  );

  const handleNodeSkipped = useCallback(
    (data: unknown) => {
      const payload = data as {
        nodeExecutionId?: string;
        parentNodeExecutionId?: string;
        nodeId?: string;
        nodeType?: string;
        nodeLabel?: string;
        startedAt?: string;
      };
      if (payload.nodeId) {
        updateNodeStatus(payload.nodeId, { status: "skipped" });
        const existing = useExecutionStore
          .getState()
          .findNodeResult(payload.nodeExecutionId, payload.nodeId);
        addNodeResult({
          nodeExecutionId: sanitizeUuid(payload.nodeExecutionId),
          parentNodeExecutionId: sanitizeUuid(payload.parentNodeExecutionId),
          nodeId: payload.nodeId,
          nodeLabel: payload.nodeLabel ?? payload.nodeId,
          nodeType: payload.nodeType ?? "unknown",
          nodeCategory: getCategoryForType(payload.nodeType ?? "unknown"),
          status: "skipped",
          outputData: null,
          startedAt: payload.startedAt ?? existing?.startedAt,
        });
      }
    },
    [updateNodeStatus, addNodeResult],
  );

  // execution.node.cancelled — 노드 외부 I/O 가 abortSignal 로 중단됨 (AbortError).
  // failed 와 별도 terminal 상태로, 타임라인이 running 에 잔류하지 않도록 처리한다
  // (spec/5-system/6-websocket-protocol.md §4.4 / node-cancellation §5.1).
  const handleNodeCancelled = useCallback(
    (data: unknown) => {
      const payload = data as {
        nodeExecutionId?: string;
        parentNodeExecutionId?: string;
        nodeId?: string;
        nodeType?: string;
        nodeLabel?: string;
        error?: string | { code?: string; message?: string };
        input?: unknown;
        startedAt?: string;
      };
      if (payload.nodeId) {
        const errorMessage =
          typeof payload.error === "string"
            ? payload.error
            : payload.error?.message;
        const errorCode = extractNodeErrorCode(payload.error, undefined);
        updateNodeStatus(payload.nodeId, {
          status: "cancelled",
          error: errorMessage,
          errorCode,
        });
        const existing = useExecutionStore
          .getState()
          .findNodeResult(payload.nodeExecutionId, payload.nodeId);
        addNodeResult({
          nodeExecutionId: sanitizeUuid(payload.nodeExecutionId),
          parentNodeExecutionId:
            sanitizeUuid(payload.parentNodeExecutionId) ??
            existing?.parentNodeExecutionId,
          nodeId: payload.nodeId,
          nodeLabel: payload.nodeLabel ?? payload.nodeId,
          nodeType: payload.nodeType ?? "unknown",
          nodeCategory: getCategoryForType(payload.nodeType ?? "unknown"),
          status: "cancelled",
          error: errorMessage,
          errorCode,
          outputData: null,
          inputData: payload.input ?? existing?.inputData,
          startedAt: payload.startedAt ?? existing?.startedAt,
        });
      }
    },
    [updateNodeStatus, addNodeResult],
  );

  useEffect(() => {
    if (!executionId) return;

    // 이 effect 실행의 해제 표시. 실행마다 따로 두므로 앞 실행의 늦은 콜백(토큰 갱신 · 연결
    // 대기 · 재연결 · 스냅샷 · ack)은 새 실행이 시작된 뒤에도 이 값으로 걸러진다. 실행 사이에
    // 공유하는 ref 는 새 실행이 곧바로 false 로 되돌려서 앞 실행이 옛 채널을 구독할 수 있었다.
    let disposed = false;
    const isDisposed = () => disposed;
    // executionId 가 바뀐 turn 의 첫 effect 진입 시 thread snapshot 적용
    // history 를 리셋해야 다음 execution 의 첫 waiting tick 이 반드시 적용된다.
    // (render-time 에서 reset 하면 react-hooks/refs 룰 위반)
    lastAppliedThreadSeqRef.current = null;
    const client = getWsClient();

    // Carousel disabled stuck 버그 fix — connect 시점에 stale token 으로
    // backend 가 reject 해 영구 실패하던 race window 차단.
    //
    // 1) 즉시 사용 가능한 token 이 있으면 그것으로 connect 시도. 만약 stale
    //    이라면 ws-client.ts 의 connect_error 핸들러가 refresh + 재연결.
    // 2) token 자체가 없으면 (AuthProvider 가 session restore 중) pending
    //    refresh 를 await 후 재시도 (별도 비동기 path).
    const initialToken = getAccessToken();
    if (initialToken) {
      client.connect(initialToken);
    } else {
      void (async () => {
        const refreshed = await ensureFreshAccessToken();
        if (disposed || !refreshed) return;
        client.connect(refreshed);
      })();
    }

    // 실시간 경로 상태를 바꾼다. 함수형 갱신이라 같은 틱에 이어 온 신호(스냅샷 뒤의 늦은
    // 실패 ack 등)도 앞 신호가 반영된 상태에서 판정된다. 해제된 실행의 콜백은 버린다.
    const signal = (s: RealtimeSignal) => {
      if (disposed) return;
      setRealtimePhase((phase) => nextRealtimePhase(phase, s));
    };

    // Track connection state. 끊기면 수신 표시를 지워 재연결 뒤 새 스냅샷을 다시 기다린다.
    const onConnect = () => {
      if (!disposed) setIsConnected(true);
    };
    const onDisconnect = () => {
      if (disposed) return;
      setIsConnected(false);
      signal("disconnected");
    };

    // M-6 (06 concurrency) — 이중 등록 방어. 등록 직전 동일 (event, handler 참조)를
    // off 한 뒤 on 한다. 핸들러는 stable ref(effect deps)라 정확 매칭되므로, StrictMode
    // 이중 mount·cleanup 누락 경로에서도 리스너가 이벤트당 1개로 유지된다(부작용 없음
    // — 동일 참조만 제거). store 적용은 snapshot 모델로 멱등이라 2차 방어.
    const bind = (
      event: string,
      handler: (...args: unknown[]) => void,
    ): void => {
      client.off(event, handler);
      client.on(event, handler);
    };

    bind("connect", onConnect);
    bind("disconnect", onDisconnect);

    // SOP 절차 추적 묶음(`execution.sop_trace`). 턴 하나의 이벤트를 「절차 추적」 탭 store 에 덧붙이고
    // 겹친 이벤트 ID 는 store 가 버린다(CLE-NODE-SOP-OUTPUT 「절차 추적 탭」 「데이터」). 실행 store 는
    // 바꾸지 않는다. 싱글턴 소켓이라 다른 실행의 묶음도 올 수 있어 executionId 로 거른다. 훅 인스턴스마다
    // 다른 참조라 한 인스턴스의 cleanup 이 다른 인스턴스의 리스너를 떼지 않는다.
    const handleSopTrace = (data: unknown) => {
      if (disposed) return;
      if (asRecord(data)?.executionId !== executionId) return;
      const events = sopTraceEventsFromPayload(data);
      if (events.length > 0) {
        useSopTraceStore.getState().append(executionId, events);
      }
    };

    // 싱글턴 소켓이라 앞서 보던 실행의 종결 · 재개가 늦게 올 수 있다. 그대로 반영하면 지금 실행이 끝났거나
    // 취소된 것으로 보인다(CLE-T-DCD3PH). `execution.started` 는 새 실행을 여는 이벤트라 거르지 않는다.
    const forThisRun =
      (handler: (data: unknown) => void) =>
      (data: unknown): void => {
        const eventRunId = asRecord(data)?.executionId;
        if (eventRunId !== undefined && eventRunId !== executionId) return;
        handler(data);
      };

    // 이 실행의 이벤트 이름 → 상태 핸들러 표. 한 표로 (1) 상태 핸들러를 달고 (2) 같은
    // 이벤트에 실시간 수신 표시 핸들러를 달고 (3) cleanup 에서 함께 뗀다. 이벤트를 더할
    // 때 이 표만 고치면 상태 반영과 폴링 해제 신호가 같이 따라온다.
    const executionEventHandlers: ReadonlyArray<
      readonly [string, (...args: unknown[]) => void]
    > = [
      ["execution.started", handleExecutionStarted],
      ["execution.resumed", forThisRun(handleExecutionResumed)],
      ["execution.completed", forThisRun(handleExecutionCompleted)],
      ["execution.failed", forThisRun(handleExecutionFailed)],
      ["execution.cancelled", forThisRun(cancelExecution)],
      ["execution.waiting_for_input", handleWaitingForInput],
      ["execution.user_message", handleUserMessage],
      ["execution.ai_message", handleAiMessage],
      ["execution.tool_call_started", handleToolCallStarted],
      ["execution.tool_call_completed", handleToolCallCompleted],
      ["execution.node.started", handleNodeStarted],
      ["execution.node.completed", handleNodeCompleted],
      ["execution.node.failed", handleNodeFailed],
      ["execution.node.skipped", handleNodeSkipped],
      ["execution.node.cancelled", handleNodeCancelled],
      ["execution.sop_trace", handleSopTrace],
    ];

    // Bind execution events BEFORE subscribing
    for (const [name, handler] of executionEventHandlers) {
      bind(name, handler);
    }

    const channel = `execution:${executionId}`;

    // One-shot snapshot, delivered by the backend right after we subscribe
    // (and again on reconnect). Carries the full Execution + NodeExecution
    // graph — same shape as the old REST `GET /executions/:id` response —
    // so timeline/detail state can be rebuilt from WS alone.
    //
    // Carousel buttons-disabled stuck 버그 fix — handleSnapshot 의 inline
    // 로직을 `applyExecutionSnapshot` helper 로 추출. WS event handler 와
    // REST 폴링(실행 상세 page.tsx 의 effect, 에디터의
    // useExecutionPollingFallback) 이 같은 함수를 호출하여 single source of
    // truth 보장 + WS 가 실패해도 REST 가 store 를 hydrate.
    const handleSnapshot = (data: unknown) => {
      if (disposed) return;
      const payload = data as {
        executionId?: unknown;
        execution?: ExecutionData;
      } | null;
      // 다른 실행의 스냅샷(앞 실행 채널의 늦은 스냅샷 등)은 store 에 넣지 않고 실시간 수신으로도
      // 세지 않는다. 세면 이 실행의 폴링 대체가 켜지지 않는다.
      if (!isSnapshotFor(payload, executionId)) return;
      applyExecutionSnapshot(payload?.execution, isDisposed);
      // 구독 · 재구독마다 스냅샷이 온다. 끊긴 사이 놓친 SOP 추적 이벤트를 「절차 추적」 탭이 지금 가진
      // 마지막 ID 뒤로 다시 읽게 한다(CLE-SOP-EVAL-TRACE 「실시간 전달」).
      useSopTraceStore.getState().requestResync(executionId);
      // WS 로 스냅샷을 받았다 = 실시간 흐름이 살아 있다. 같은 상태로 되풀이 갱신해도 React 가
      // bail-out 한다. REST 폴링의 applyExecutionSnapshot 은 이 신호를 내지 않는다(대체 경로).
      signal("received");
    };

    bind("execution.snapshot", handleSnapshot);

    // 스냅샷 없이 이벤트만 와도 WS 는 살아 있다. 위 핸들러들 뒤에 붙여 기존
    // 핸들러 등록 순서를 바꾸지 않는다. 싱글턴 소켓이라 다른 실행의 이벤트도
    // 올 수 있어 executionId 로 거른다.
    const markOnExecutionEvent = (data: unknown) => {
      if (asRecord(data)?.executionId === executionId) {
        signal("received");
      }
    };
    for (const [name] of executionEventHandlers) {
      bind(name, markOnExecutionEvent);
    }

    // 실패로 끝난 화면이 다른 화면에서 시작한 마지막 턴 재시도를 알아채게 한다.
    const retryProbe = createLastTurnRetryProbe({ executionId, isDisposed });
    const retryProbeHandlers: ReadonlyArray<
      readonly [string, (data: unknown) => void]
    > = [
      ["execution.node.started", retryProbe.onNodeStarted],
      ["execution.completed", retryProbe.onExecutionEnded],
      ["execution.failed", retryProbe.onExecutionEnded],
      ["execution.cancelled", retryProbe.onExecutionEnded],
    ];
    for (const [name, handler] of retryProbeHandlers) {
      bind(name, handler);
    }

    // 구독 실패 ack(`{ success:false, error, code, channel }`)를 받으면 10초를 기다리지 않고
    // 폴링으로 넘긴다. 싱글턴 소켓이라 다른 채널의 실패 ack 도 오므로 channel 로 거른다
    // ([WebSocket 메시지 「구독 인가」](CLE-API-WS-MSG#44-구독-인가)). channel 이 없는 실패 ack 는
    // 실패 응답에 channel 을 싣기 전의 서버가 보낸 것이라 이 실행의 실패로 본다. 이 실행의
    // 데이터를 이미 받은 뒤에는 켜지 않는다(`nextRealtimePhase`).
    const onSubscribed = (data: unknown) => {
      const ack = asRecord(data);
      if (ack?.success !== false) return;
      if (typeof ack.channel === "string" && ack.channel !== channel) return;
      signal("failed");
    };
    bind("subscribed", onSubscribed);

    const trySubscribe = async () => {
      try {
        await client.waitForConnect();
        if (disposed) return;
        client.subscribe(channel);
      } catch (err) {
        // WS subscribe 실패 — REST polling 이 fallback 으로 store 를 hydrate
        // 하므로 사용자 워크플로 실행은 계속 진행 (Fix A: REST → store bridge).
        // 진단 가시성을 위해 warn log — 향후 회귀 시 root cause 신속 격리.
        console.warn(
          "[useExecutionEvents] WS subscribe failed — REST polling will hydrate store as fallback",
          err,
        );
        signal("failed");
      }
    };

    const onReconnect = () => {
      if (!disposed) {
        void trySubscribe();
      }
    };
    bind("connect", onReconnect);

    void trySubscribe();

    return () => {
      disposed = true;
      client.off("subscribed", onSubscribed);
      for (const [name, handler] of executionEventHandlers) {
        client.off(name, handler);
        client.off(name, markOnExecutionEvent);
      }
      for (const [name, handler] of retryProbeHandlers) {
        client.off(name, handler);
      }
      client.off("connect", onConnect);
      client.off("disconnect", onDisconnect);
      client.off("connect", onReconnect);
      client.off("execution.snapshot", handleSnapshot);
      client.unsubscribe(channel);
      // Do NOT disconnect - singleton stays alive
    };
  }, [
    executionId,
    handleExecutionStarted,
    handleExecutionResumed,
    handleExecutionCompleted,
    handleExecutionFailed,
    cancelExecution,
    handleWaitingForInput,
    handleUserMessage,
    handleAiMessage,
    handleToolCallStarted,
    handleToolCallCompleted,
    handleNodeStarted,
    handleNodeCompleted,
    handleNodeFailed,
    handleNodeSkipped,
    handleNodeCancelled,
    updateNodeStatus,
    addNodeResult,
    completeExecution,
    failExecution,
    pauseForForm,
    resumeFromForm,
    pauseForButtons,
    resumeFromButtons,
    pauseForConversation,
    resumeFromConversation,
    updateConversationConfig,
  ]);

  const awaitingRealtime = !!executionId && realtimePhase === "awaiting";
  const receivingRealtime = realtimePhase === "receiving";
  const pollingStopped = useExecutionStore(
    (s) => executionId !== null && s.pollingStoppedFor === executionId,
  );
  // 실행 상세 화면에서 끝난 실행을 열면 store 에 상태만 들어오고 실행 ID 는 비어 있다. 그래서 ID 가
  // 비어 있으면 지금 보는 실행의 상태로 본다.
  const nothingToReceive = useExecutionStore(
    (s) =>
      (s.executionId === null || s.executionId === executionId) &&
      !selectShouldPoll(s),
  );

  // 10초 무수신 → 폴링 대체. 기다리는 동안(`awaiting`)만 잰다. 실행이 바뀌거나 연결이 끊겨
  // 다시 기다리기 시작하면 처음부터 잰다. 구독 실패로 이미 폴링 중이면 잴 것이 없다.
  useEffect(() => {
    if (!awaitingRealtime) return;
    const timer = setTimeout(() => {
      setRealtimePhase((phase) => nextRealtimePhase(phase, "timedOut"));
    }, REALTIME_TIMEOUT_MS);
    return () => clearTimeout(timer);
  }, [awaitingRealtime, executionId]);

  // 지연 토스트 — 실시간 경로 상태의 결과(이 실행의 데이터를 받고 있는가)만 본다. 폴링 신호는
  // 바꾸지 않는다.
  //
  // 신호를 WS handshake(`isConnected`)가 아니라 실시간 수신으로 잡은 이유: 싱글턴 소켓이 페이지
  // 이동 사이에 재사용되면 이미 연결된 상태라 connect 가 다시 오지 않아 isConnected 가 계속
  // false 로 남고 토스트가 잘못 뜬다(Fix D 회귀). 서버가 구독 즉시 보내는 스냅샷이나 이 실행의
  // 이벤트가 오면 실시간 흐름이 보장된다. 놓친 이벤트는 스냅샷이 보상한다.
  //
  // 의도된 동작:
  //  - 정상: 1초 안에 스냅샷 도착 → 토스트 없음
  //  - 페이지 재방문: 싱글턴이 이미 연결됐어도 새 채널 구독 → 스냅샷 수신 → 토스트 없음
  //  - WS 영구 실패: 10초 뒤 토스트를 띄워 유지한다. 폴링은 위의 10초 타이머가 켠다(Fix A.
  //    에디터는 useExecutionPollingFallback, 실행 상세는 상시 폴링)
  //  - WS 일시 disconnect → 재연결: 수신 표시가 지워졌다가 새 스냅샷을 받으면 닫는다
  //  - 구독 실패 ack · 연결 실패: 폴링은 바로 켜지지만(`fallback`) 이 값은 수신 중이 아니므로
  //    토스트는 그대로 10초 뒤에 뜬다(만료 토큰 재연결처럼 곧 회복되는 실패에서 깜빡이지 않게)
  //  - 폴링도 회복할 수 없는 실패로 멈춤(에디터): 기다리지 않고 「갱신이 멈췄다」로 바꾼다. 같은
  //    id 라 지연 안내가 남지 않는다. 실행이 바뀌거나 실시간 수신이 돌아오면 바로 닫는다
  //  - 실행이 끝남: 더 받을 것이 없으므로 띄우지 않고 떠 있던 안내도 닫는다(마지막 턴 재시도를
  //    기다리는 실행은 뺀다)
  //
  // 10초는 느린 dev · cold-start 환경을 고려한 값이다(예전 5초).
  useEffect(() => {
    if (!executionId) return;
    if (receivingRealtime) {
      // m-5 (06 concurrency) — dismiss hysteresis. snapshot 이 잠깐 도착했다 다시
      // 끊기는 reconnect flap 에서 warning toast 를 즉시 dismiss→재표시로 깜빡이지
      // 않도록, 짧은 지연 후 dismiss 한다. 지연 내에 다시 미수신되면(effect 재실행)
      // cleanup 이 이 타이머를 취소해 warning 이 유지된다.
      const dismissTimer = setTimeout(() => {
        toast.dismiss(CONNECTION_TOAST_ID);
      }, 1000);
      return () => clearTimeout(dismissTimer);
    }
    if (nothingToReceive) {
      toast.dismiss(CONNECTION_TOAST_ID);
      return;
    }
    if (pollingStopped) {
      toast.warning(t("executions.realtimeStopped"), {
        duration: Infinity,
        id: CONNECTION_TOAST_ID,
      });
      return () => {
        toast.dismiss(CONNECTION_TOAST_ID);
      };
    }
    const warnTimer = setTimeout(() => {
      toast.warning(t("executions.realtimeFallback"), {
        duration: Infinity,
        id: CONNECTION_TOAST_ID,
      });
    }, REALTIME_TIMEOUT_MS);
    return () => clearTimeout(warnTimer);
  }, [executionId, receivingRealtime, nothingToReceive, pollingStopped, t]);

  return {
    isConnected,
    needsRestPolling: !!executionId && realtimePhase === "fallback",
    receivingRealtime: !!executionId && receivingRealtime,
  };
}
