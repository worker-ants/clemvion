"use client";

import { create } from "zustand";
import type { ConversationCoverage } from "../conversation/append-stored-messages";
import type { SopCardDrafts } from "../conversation/sop-prompts";
import { isSameJson } from "../utils/same-json";

export type ExecutionStatus =
  | "idle"
  | "running"
  | "completed"
  | "failed"
  | "waiting_for_input";

export type NodeExecutionStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "skipped"
  | "waiting_for_input";

export interface NodeStatusInfo {
  status: NodeExecutionStatus;
  duration?: number;
  error?: string;
  /** `error` 의 코드. {@link NodeResult.errorCode} 와 같은 값이다. */
  errorCode?: string;
}

export interface NodeResult {
  /**
   * Unique key per execution row in the backend (NodeExecution.id). When a
   * body node runs N times inside a Loop/ForEach/Map, each iteration gets
   * its own NodeExecution row and therefore its own NodeResult — keyed by
   * this id so iterations don't collapse into a single timeline entry.
   *
   * Optional for backwards compatibility with events that don't carry it
   * (e.g. legacy WS payloads, REST polling fallbacks). When absent, the
   * store falls back to keying by `nodeId` and overwrites in place.
   */
  nodeExecutionId?: string;
  nodeId: string;
  nodeLabel: string;
  nodeType: string;
  nodeCategory: string;
  status: NodeExecutionStatus;
  duration?: number;
  /** 백엔드가 보낸 영문 에러 메시지. 화면에는 `translateNodeError` 를 거쳐 보인다. */
  error?: string;
  /**
   * `error` 의 코드(`extractNodeErrorCode`). 화면이 한국어 문구를 고르는 키다. `error` 를 쓰는 경로는
   * 이 값도 함께 쓴다. 빠뜨리면 그 경로로 온 에러만 영문으로 보인다.
   */
  errorCode?: string;
  outputData: unknown;
  inputData?: unknown;
  /** ISO timestamp when this node started executing (for chronological sorting) */
  startedAt?: string;
  /**
   * Internal cache of `Date.parse(startedAt)` computed once on ingest — **not
   * for display** (display must go through `@/lib/utils/date`, see AGENTS.md);
   * used only as the numeric comparison key by `selectSortedNodeResults` so
   * the timeline sort never re-parses the ISO string per comparison.
   * `undefined` when `startedAt` is absent.
   */
  startedAtEpoch?: number;
  /**
   * When present, this node ran inside an inline Sub-Workflow invocation and
   * the value is the `nodeExecutionId` of the invoking Sub-Workflow (`workflow`
   * node) row. Used by the run-results timeline to group children under a
   * Sub-Workflow card.
   */
  parentNodeExecutionId?: string;
}

/**
 * 입력 대기 이벤트의 `interactionType` 다섯 값(CLE-IX-TYPES 「엔진 다섯 값과 외부 세 값」).
 * `ai_form_render` 는 AI Agent multi-turn 이 `render_form` 도구를 호출해
 * 사용자 form 제출을 대기 중일 때 emit 된다 — `submit_form` 명령으로
 * 응답해야 한다 (spec/4-nodes/3-ai/1-ai-agent.md §6.1.d.ii).
 * `sop_confirmation` 은 SOP 에이전트 노드가 확인 카드(`conversationConfig.pendingConfirmations`)를
 * 보이고 기다리는 `ai_conversation` 의 하위 상태다. 카드 응답도 `submit_form` 이다
 * (CLE-NODE-SOP-CARD 「확인 카드」).
 */
export type WaitingInteractionType =
  | "form"
  | "buttons"
  | "ai_conversation"
  | "ai_form_render"
  | "sop_confirmation";

export interface ToolCallInfo {
  /** 도구 행의 `toolCallId` 와 짝. 옛 기록에는 없을 수 있다 */
  id?: string;
  name: string;
  arguments?: string;
}

import type {
  PresentationPayload,
  SystemErrorTurnData,
} from "@/lib/conversation/conversation-utils";
import { nextCustomerTurn } from "@/lib/conversation/node-turns";
import type { RagSource } from "@/lib/conversation/rag-types";

/**
 * Discriminator for a conversation timeline item. Mirrors
 * `ConversationTurnSource` (spec/conventions/conversation-thread.md §1.1) but
 * folded into the existing 3 `user`/`assistant`/`tool` ConversationItem shapes
 * for AI-Agent-owned items, plus two extra kinds for thread context that
 * isn't an AI turn:
 *
 * - `"presentation"` — a `presentation_user` turn (Form/Carousel/Template
 *   click / form submit / link continue). Rendered as a grey system card
 *   (spec §9.1) with structured metadata from `presentation` field, not a
 *   chat bubble.
 * - `"system"` — a `system` turn (workflow-level manual push; v1 has no
 *   automatic push but the UI shape is reserved so we don't need a follow-up
 *   migration when v2 ships).
 *
 * @todo Remove the "reserved" qualifier on `"system"` once v2 ships automatic
 *   push for it (see spec conversation-thread §1.1 "예약, v1 자동 누적 없음").
 */
export interface ConversationItem {
  type:
    | "user"
    | "assistant"
    | "tool"
    | "presentation"
    | "system"
    | "system_error"
    | "rag";
  content: string;
  /**
   * Structured payload for `type: "system_error"` items — the inline error
   * marker that appears in the conversation thread when an AI Agent multi-turn
   * node ends with `output.error` set.
   *
   * SoT: spec/conventions/conversation-thread.md §1.2 `data?` 행 비고 +
   * §9.1 매핑표. `code` / `message` / `retryable` / `retryAfterSec` 는
   * `output.error.{code, message, details.retryable, details.retryAfterSec}`
   * 의 1:1 snapshot.
   */
  systemError?: SystemErrorTurnData;
  /**
   * Structured payload for `type: "rag"` items — 그 턴에 KB 도구(`kb_*`) 호출이
   * 가져온 청크를 턴 단위로 모아 timeline 위 독립 행으로 표시한다. 같은 호출이
   * 🔧 `tool` 행으로도 보이므로 보여 주는 단위(호출 하나 / 턴의 청크 모음)를
   * 시각으로 구분한다 ([대화 미리보기](CLE-EXEC-PREVIEW) 「세 가지 구분 신호」).
   *
   * SoT: [대화 스레드](CLE-IX-THREAD) 「`rag` 데이터」. `turnIndex` 는 top-level
   * 필드를 재사용한다 (payload 중복 금지).
   */
  rag?: { sources: RagSource[] };
  /**
   * Structured metadata for `type: "presentation"` items, snapshotted from
   * `ConversationTurn.{nodeLabel, nodeType, data}` and the originating
   * `interaction.type`. Lets the renderer compose the chip header and body
   * without parsing `content` (spec/conventions/conversation-thread.md §9.1).
   *
   * 저장된 메시지나 `execution.ai_message` 의 주입된 메시지로 만든 항목은 글에서 읽은 값만 있다. `nodeType` 이
   * 없고, 폼 제출이면 `data` 도 없어 본문에 `content` 를 보인다. 무엇을 했는지 글에서 알 수 없으면
   * `interactionType` 도 없다(CLE-EXEC-PREVIEW-RENDER 「주입된 메시지의 표시」).
   */
  presentation?: {
    nodeLabel: string;
    nodeType?: string;
    interactionType?: "button_click" | "form_submitted" | "button_continue";
    data?: Record<string, unknown>;
  };
  /** Tool calls made by the assistant in this message (function calling) */
  assistantToolCalls?: ToolCallInfo[];
  /**
   * `type === 'assistant'` 한정 — AI Agent 가 `render_*` 도구
   * (spec/4-nodes/3-ai/1-ai-agent.md §4.1) 로 emit 한 페이로드. chat UI 가
   * `content` (텍스트 응답) 아래에 inline 으로 렌더한다.
   */
  presentations?: PresentationPayload[];
  toolArgs?: unknown;
  toolResult?: unknown;
  /**
   * `pending` is used live while the provider is executing; turns into
   * `success` / `error` once the result is known. History rebuilds from
   * `meta.turnDebug[].toolCalls` so completed runs only ever see
   * success/error.
   */
  toolStatus?: "pending" | "success" | "error";
  /** Matches assistant.toolCalls[].id and the tool message's toolCallId.
   * Used by live event handlers to upsert/patch the right item. */
  toolCallId?: string;
  /** Human-readable error message when toolStatus is 'error'. */
  error?: string;
  turnIndex: number;
  /**
   * `true` when this item was produced by `ConversationThread` injection
   * (an upstream node's turn prepended to messages) rather than processed
   * live by the current AI node. Mirrors the WebSocket payload's
   * `messages[].source === 'injected'` (spec/5-system/6-websocket-protocol.md
   * §4.4.6).
   *
   * Optional because older persisted data may omit the marker — treat
   * undefined the same as `false` (i.e. live). Used to skip injected user
   * messages when computing turn indices and when matching stored messages
   * to on-screen ones (`appendStoredMessages`). 화면은 이 값을 표시하지 않는다. 앞 노드의 버튼 클릭 · 폼 제출은
   * 항목 종류(`presentation`)로 구분해 보인다.
   */
  isInjected?: boolean;
  /**
   * 지금 대기하는 노드 실행(`NodeExecution`) 행이 만들지 않은 항목이다. 자기 행의 항목에는 필드를 두지 않는다. 다는
   * 때와 쓰는 곳은 CLE-EXEC-PREVIEW-STORE 「다른 노드 실행의 항목」에 있다. 말풍선의 모양은 같다.
   */
  isFromOtherRow?: true;
  /**
   * `true` for a client-side optimistic `user` bubble that `sendMessage`
   * (use-execution-interaction-commands) appends the instant the user hits
   * send — before the authoritative `execution.user_message` echo arrives.
   *
   * The echo handler (`appendOptimisticUserMessage`) reconciles this item —
   * stamping its server `receivedAt` and clearing this flag — instead of
   * appending a *second* bubble. Without it the local bubble (client
   * timestamp) and the WS echo (server `receivedAt`) coexist as two identical
   * user messages throughout the "AI 응답 대기" window, collapsing back to one
   * only when the turn-end `ai_message` snapshot REPLACE arrives — the
   * reported "한 메시지가 둘로 보이다 합쳐짐" bug.
   *
   * Absent on authoritative `ai_message` snapshots (`messagesToConversationItems`
   * never sets it), so it self-clears on REPLACE. 저장된 대화를 붙일 때는 `appendStoredMessages` 가 저장된 메시지와
   * 짝지은 항목의 표시를 지운다. 재개 스냅샷의 마지막 사용자 메시지에는 다른 화면에서 보낸 것이어도 이 표시를
   * 붙인다. 그 메시지의 echo 가 뒤늦게 와도 같은 항목으로 맞추려는 것이다. An echo with no matching
   * local optimistic bubble (channel inbound / observer client) still appends
   * normally (spec/conventions/conversation-thread.md §9.7,
   * spec/5-system/6-websocket-protocol.md §4.4).
   */
  optimisticPending?: boolean;
  /**
   * SOP 확인 카드에 답해 넣은 사용자 메시지. 글이 화면 언어의 버튼 이름이라 서버에 저장된 글과 다를 수 있다.
   * 저장된 대화를 붙일 때 글 대신 순서로 짝을 찾는다(`appendStoredMessages`). 짝을 찾으면 지운다. 응답이
   * 실패했을 때 아직 처리되지 않은 항목인지도 이 표시로 가른다(`settleFailedPromptReply`).
   */
  viaCard?: boolean;
  /** Timestamp when the message was sent/received */
  timestamp?: string;
  /** Duration in ms (for assistant: LLM latency, for tool: provider exec time) */
  durationMs?: number;
  /** Raw request payload sent to LLM (assistant items only) */
  requestPayload?: unknown;
  /** Raw response payload from LLM (assistant items only) */
  responsePayload?: unknown;
  metadata?: {
    model?: string;
    inputTokens?: number;
    outputTokens?: number;
    ragChunks?: number;
  };
}

/** 마지막 턴 재시도를 기다리는 중일 때의 표시(`ExecutionState.pendingLastTurnRetry`). */
export interface PendingLastTurnRetry {
  /**
   * 재시도한(실패한) 노드 실행 행 ID. 응답에서 같은 노드의 새 행을 찾는 기준이다. 이 화면에서 재시도를
   * 보내지 않고 서버 응답으로 재시도 중임을 알았으면(`enterLastTurnRetry`) `null` 이다.
   */
  nodeExecutionId: string | null;
}

/**
 * 다시 띄운 카드 · 폼에 채울 값(CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과 폼이 실패했을 때」).
 */
export interface PromptInputs {
  /** 보낼 때 수정 칸을 열어 둔 SOP 확인 카드의 글 */
  sopCardDrafts?: SopCardDrafts;
  /** 제출한 폼 값(`render_form` · 그래프 Form 노드). 파일 필드는 폼이 비운다 */
  formValues?: Record<string, unknown>;
  /** 서버가 거절한 그래프 Form 필드의 문구(필드 이름 → 문구). 필드를 고치면 폼이 지운다 */
  fieldErrors?: Record<string, string>;
}

/** 입력 대기의 카드 · 폼을 언제 새로 그리고 무엇을 채울지. */
export interface PromptRender {
  /**
   * 카드 · 폼을 새로 그릴 때마다 1 오른다. 새 입력 대기가 왔을 때, 실패한 응답의 카드 · 폼을 다시 띄울 때,
   * 실행을 바꾸거나 비울 때다. 화면은 React key 에 넣고 실패 처리는 보낸 뒤 화면이 바뀌었는지 볼 때 쓴다.
   */
  epoch: number;
  /** 이번 `epoch` 의 카드 · 폼에 채울 값. 처음 모습으로 그릴 때는 `null` 이다 */
  restoredInputs: PromptInputs | null;
}

/** 보낸 카드 응답 · 폼 제출. 실패하면 이 값으로 되돌린다. `captureSentPromptReply` 가 만든다. */
export interface SentPromptReply {
  epoch: number;
  waitingNodeId: string | null;
  /** `waitingConversationConfig` 에서 내리기 전의 카드(`pendingConfirmations`) · 폼(`pendingFormToolCall`) */
  prompts: Record<string, unknown>;
  /** 보낼 때 `conversationMessages` 에 넣은 항목 */
  optimisticItem: ConversationItem;
  inputs: PromptInputs;
}

/**
 * 보낸 그래프 Form 노드의 폼 제출. 실패하면 이 값으로 되돌린다. `captureSentGraphForm` 이 만든다. 제출하면
 * `resumeFromForm` 이 입력 대기를 모두 비우므로 `SentPromptReply` 와 달리 폼 설정과 대기 노드까지 담는다.
 */
export interface SentGraphForm {
  executionId: string | null;
  epoch: number;
  waitingNodeId: string;
  /** 폼을 띄운 노드 실행 행. 반복에서 같은 노드가 다시 띄운 폼과 가른다 */
  nodeExecutionId: string | undefined;
  formConfig: unknown;
  /** 보낼 때 `conversationMessages` 에 넣은 항목 */
  optimisticItem: ConversationItem;
  formValues: Record<string, unknown>;
}

/**
 * 화면에 떠 있는 카드 · 선택지 · 폼이 어느 입력 대기의 것인지. `pauseForConversation` 이 새로 쓴다. 카드나
 * `render_form` 폼에 응답한 직후에는 비우지 않는다(`resumeFromSopConfirmation` · `resumeFromAiRenderForm` 은 같은
 * 대화의 다음 대기를 가르려고 남긴다). 대기가 풀릴 때(`CLEAR_INPUT_AFFORDANCE` 를 쓰는 액션)와 폼 · 버튼 대기로
 * 바뀔 때(`pauseForForm` · `pauseForButtons`) 비운다. 스냅샷이 실어 온 대기가 이보다 새것인지 가를 때 쓴다(`apply-execution-snapshot.ts`
 * `isNewerConversationWait`). `waitingConversationConfig.turnCount` 로 대신하지 않는다. 그 값은 `execution.ai_message`
 * 가 새 대기보다 먼저 올린다(`updateConversationConfig`).
 */
export interface ConversationWait {
  nodeExecutionId: string | undefined;
  startedAt: string | undefined;
  turnCount: number | undefined;
}

/** `setConversationMessages` 에 넘기는 반영 위치. `itemCount` 가 없으면 넘긴 목록 전체다. */
export type ConversationCoverageInput = Omit<ConversationCoverage, "itemCount"> &
  Partial<Pick<ConversationCoverage, "itemCount">>;

interface ExecutionState {
  executionId: string | null;
  status: ExecutionStatus;
  /**
   * 값이 바뀌면 새 Map 이다. 값을 제자리에서 고치지 않는다. REST 폴링 대체 경로
   * (`execution-polling-policy.ts` 의 `decidePollResponse`)가 요청을 보낸 뒤 다른
   * 경로가 store 를 바꿨는지를 이 참조로 가른다. 계약 테스트: `execution-store.test.ts`
   * 「nodeStatuses · nodeResults 가 바뀌면 새 참조」.
   */
  nodeStatuses: Map<string, NodeStatusInfo>;
  /**
   * Arrival-ordered (NOT sorted). The chronological timeline order is derived
   * on read via `selectSortedNodeResults`. Keeping arrival order stable means
   * array indices never shift, so the derived index Maps below stay valid
   * without rebuilds on every event.
   *
   * `nodeStatuses` 와 같이 값이 바뀌면 새 배열이고 행도 제자리에서 고치지 않는다(폴링 응답
   * 폐기 판정이 이 참조에 기댄다).
   */
  nodeResults: NodeResult[];
  /**
   * Derived lookup indices kept in sync with `nodeResults` on every mutation
   * (append/update/clear). They live on state to mirror the existing
   * `nodeStatuses` Map pattern but are not meant to be React-subscribed —
   * consumers read them through `findNodeResult`. SoT for the predicate
   * semantics: use-execution-events.ts 4 `.find()` sites + addNodeResult
   * fallback.
   */
  /** nodeExecutionId → index into `nodeResults`. */
  nodeResultIndexByExecId: Map<string, number>;
  /** nodeId → index of the most recently appended row for that nodeId
   *  (replaces addNodeResult's reverse "most recent row" scan). */
  lastIndexByNodeId: Map<string, number>;
  /** nodeId → index of the FIRST row appended WITHOUT a nodeExecutionId
   *  (preserves the `.find()` first-match semantics of the 4 event sites'
   *  `!r.nodeExecutionId && r.nodeId === nodeId` predicate). A row dropped
   *  from here once it acquires a nodeExecutionId via update. */
  firstNoExecIdIndexByNodeId: Map<string, number>;
  startedAt: string | null;

  /** Form node waiting state */
  waitingNodeId: string | null;
  waitingFormConfig: unknown;

  /** Interaction type discriminator */
  waitingInteractionType: WaitingInteractionType | null;
  /** Button config when waiting for button interaction */
  waitingButtonConfig: unknown;

  /** AI conversation state */
  waitingConversationConfig: unknown;
  conversationWait: ConversationWait | null;
  conversationMessages: ConversationItem[];
  /**
   * 저장된 대화를 `conversationMessages` 에 어디까지 반영했는지. 대화를 통째로 바꾸거나 저장된 메시지를 붙이는
   * `setConversationMessages` 만 새로 적는다. 소켓이 끊긴 사이 끝난 턴을 붙일 때 쓴다
   * (`apply-execution-snapshot.ts` `syncStoredConversation`). `null` 이면 반영한 것이 없다.
   *
   * `itemCount` 는 `conversationMessages` 의 앞에서부터 센 수다. 항목을 빼거나 중간에 끼우는 액션은 `itemCount` 도
   * 맞춘다. 항목을 뺄 때는 `removeConversationItemAt` 을 쓴다. 뒤에 더하거나 제자리에서 고치는 액션은 맞출 것이 없다.
   */
  conversationCoverage: ConversationCoverage | null;
  isWaitingAiResponse: boolean;
  promptRender: PromptRender;
  /**
   * 마지막 턴 재시도 턴이 끝나기를 기다리는 중이라는 표시. 이 화면에서 보낸
   * `execution.retry_last_turn` 의 ack 가 성공하거나(`markLastTurnRetryPending`) 서버 응답에서
   * 재시도 중임을 알면(`enterLastTurnRetry`) 남긴다. 실행은 재시도 턴이 끝날 때까지 `failed` 라서
   * (CLE-EXEC-STATE-RETRY 재진입 흐름) REST 폴링 대체 경로는 이 값을 보고 멈춘 폴링을 다시
   * 켜고 `applyExecutionSnapshot` 은 그동안의 `failed` 응답을 다시 적용하지 않는다.
   *
   * 실패한 실행에서만 남는다. `CLEAR_INPUT_AFFORDANCE` 를 쓰는
   * 액션(실패 · 완료 · 재개 · 새 실행 · reset)과 입력 대기로 넘어가는 `pauseFor*` 가 지운다.
   * 재시도 턴이 입력 대기로 park 했으면 재시도는 끝난 것이다.
   */
  pendingLastTurnRetry: PendingLastTurnRetry | null;
  /**
   * 취소된 실행의 ID(`cancelExecution`). `status` 는 취소도 `failed` 로 담아서 이 값으로 가른다.
   * 실패한 실행은 마지막 턴 재시도로 다시 입력 대기에 들어갈 수 있지만 취소된 실행은 그럴 수 없다.
   * 읽을 때는 {@link selectStoreExecutionCancelled} 를 쓴다.
   */
  cancelledExecutionId: string | null;
  /**
   * REST 폴링 대체 경로가 다시 보내도 소용없는 실패로 멈춘 실행의 ID. 연결 안내 토스트가 이 값을 보고 「갱신이 멈췄다」로
   * 바뀐다. 폴링이 정리되면(실시간 수신 · 실행 변경 · 종료) 비운다.
   */
  pollingStoppedFor: string | null;

  /** Selected node in result timeline */
  selectedResultNodeId: string | null;
  /** Selected conversation item index (within the conversation) */
  selectedConversationItemIndex: number | null;

  /**
   * Run Results 드로어 본문의 펼침/접힘 상태 (spec/3-workflow-editor/3-execution.md
   * §10.12 — Ctrl+Shift+R 토글 대상). 드로어 자체는 `status !== 'idle'` 일 때만
   * 렌더되며, 이 플래그는 그 안에서 본문(타임라인/상세)을 보이거나 헤더 바만 남길지
   * 제어한다. 실행 라이프사이클과 무관한 UI 상태라 `reset`/`startExecution` 의 CLEAR
   * 묶음 대상이 아니다 — 워크플로를 이동/재실행해도 직전 펼침 상태를 유지한다(의도).
   *
   * 단, `panelHeight`/`timelineWidth`(드로어 컴포넌트의 로컬 state + localStorage 지속)
   * 와 달리 **세션 한정 메모리 상태**다 — 새로고침 시 기본값 `true` 로 돌아간다. 토글은
   * 한 편집 세션 안의 일시적 선호이므로 persist 비대상으로 둔다(영속 필요 시 별도 결정).
   */
  drawerExpanded: boolean;

  startExecution: (executionId: string) => void;
  /**
   * §7 인-에디터 실행 히스토리 — 과거 실행을 캔버스 오버레이 + Run Results
   * 드로어로 적재하기 위한 reset. `startExecution` 과 동일하게 per-execution
   * 상태(노드 결과/상태 맵·대화 스냅샷·입력 affordance)를 비우되, ① `status`
   * 는 호출자가 `applyExecutionSnapshot` 으로 실제 terminal/waiting 상태를
   * 채울 때까지의 transient 값(`'running'`)이고, ② `startedAt` 은 (지금이
   * 아니라) 과거 실행의 실제 시작 시각을 보존한다. `executionId` 를 세팅하므로
   * 드로어의 Re-run(§10.14 = §7.3 "이 입력으로 다시 실행")·상세 조회가 동작한다.
   */
  startHistoryView: (executionId: string, startedAt: string | null) => void;
  updateNodeStatus: (nodeId: string, info: NodeStatusInfo) => void;
  addNodeResult: (result: NodeResult) => void;
  /**
   * 서버 응답의 노드 실행 행을 한 번에 반영한다(시작 시각 순). 행마다 노드 상태(`shouldUpdateStatus` 를 따른다)와
   * 노드 결과를 쓰는 것과 결과가 같다. 배열과 색인은 많아야 한 번만 복사하므로 드는 비용이 행 수에 비례한다.
   *
   * 바뀐 것이 없으면 `nodeStatuses` · `nodeResults` 의 참조를 그대로 둔다. 폴링마다 같은 응답을 받아도 화면을
   * 다시 그리지 않는다.
   */
  applyNodeRows: (rows: NodeResult[]) => void;
  /**
   * O(1) replacement for the 4 `useExecutionStore.getState().nodeResults.find(...)`
   * sites in use-execution-events.ts. Predicate is identical: when
   * `nodeExecutionId` is present, match the row with that exec id; otherwise
   * return the FIRST row appended without a nodeExecutionId for `nodeId`
   * (matching the old `.find(r => !r.nodeExecutionId && r.nodeId === nodeId)`).
   */
  findNodeResult: (
    nodeExecutionId: string | undefined,
    nodeId: string,
  ) => NodeResult | undefined;
  /**
   * O(1) — nodeId 의 **가장 최근(마지막 도착)** 실행 결과. `lastIndexByNodeId` 인덱스를
   * 사용한다(nodeResults 역방향 선형 스캔 대체). Loop/ForEach 로 여러 번 실행된 노드는
   * 마지막 iteration 결과를 돌려준다. §5 엣지 데이터 미리보기 등 "최신 출력" 소비처가 공유.
   */
  findLatestResultByNodeId: (nodeId: string) => NodeResult | undefined;
  completeExecution: () => void;
  /**
   * 실행을 실패로 마감한다. `errorCode` 는 실행 에러(`Execution.error.code`)의 코드다. 받으면 같은 문구로
   * 실패한 노드에도 채운다({@link fillInterruptedNodeErrorCode}).
   */
  failExecution: (error?: string, errorCode?: string) => void;
  /**
   * 취소된 실행을 닫는다. 응답을 기다리던 도구 항목도 에러로 바꾼다. 취소 이벤트 · 스냅샷과 REST 응답 · 중지 버튼의
   * 응답이 함께 쓴다.
   */
  cancelExecution: () => void;
  pauseForForm: (nodeId: string, formConfig: unknown) => void;
  resumeFromForm: () => void;
  pauseForButtons: (nodeId: string, buttonConfig: unknown) => void;
  resumeFromButtons: () => void;
  pauseForConversation: (nodeId: string, config: unknown) => void;
  resumeFromConversation: () => void;
  /**
   * AI Agent `render_form` 활성 form 제출 후의 별도 resume action.
   *
   * spec/conventions/conversation-thread.md §9.7.1 + §9.9 Inv-7 — 일반
   * `resumeFromForm` 가 `CLEAR_INPUT_AFFORDANCE` 로 affordance 전체를
   * 클리어해 multi-turn 컨텍스트까지 날려버려 timeline 깜빡임 회귀가 났다.
   * 본 action 은 `waitingConversationConfig.pendingFormToolCall` 만
   * nested null patch 로 클리어하고 `waitingNodeId` /
   * `waitingInteractionType: 'ai_form_render'` / 그 외 conversation config /
   * `isWaitingAiResponse: true` 는 모두 보존한다.
   */
  resumeFromAiRenderForm: () => void;
  /**
   * SOP 확인 카드 응답 뒤의 resume action(CLE-IX-TYPES 처리 분기 매트릭스 `sop_confirmation` (f)).
   * `resumeFromAiRenderForm` 과 같이 `waitingConversationConfig.pendingConfirmations` 만 null 로
   * 비우고 선택지(`pendingChoices`) · 대기 노드 · 대기 유형 · `status` · `isWaitingAiResponse` 는 보존한다.
   * 카드 응답은 대화 한복판의 입력 한 건이고 서버는 그 결과로 다음 대기를 다시 보낸다.
   */
  resumeFromSopConfirmation: () => void;
  /**
   * 보낸 카드 응답 · 폼 제출이 실패했을 때 부른다(CLE-EXEC-PREVIEW-STORE 「보낸 카드 응답과 폼이 실패했을 때」).
   *
   * 화면이 보낸 직후 그대로일 때만 응답 대기 표시를 끈다. 같은 실행이 같은 노드에서 기다리고 그 사이 새 입력
   * 대기가 오지 않았어야 한다. 아니면 아무것도 바꾸지 않는다. `restorable` 이면 카드 · 폼을 보낸 값과 함께 다시
   * 띄우고 보낼 때 넣은 대화 항목을 뺀다. 토스트는 호출자가 띄운다. 다시 띄웠으면 `true` 다.
   */
  settleFailedPromptReply: (
    reply: SentPromptReply,
    restorable: boolean,
  ) => boolean;
  /**
   * 그래프 Form 노드의 폼 제출이 실패했을 때 부른다(CLE-EXEC-PREVIEW-STORE 「그래프 Form 노드의 폼」).
   *
   * `restorable` 이고 화면이 제출한 직후 그대로면 폼을 제출한 값과 함께 다시 띄우고 보낼 때 넣은 대화 항목을
   * 뺀다. 폴링이 같은 노드 실행 행의 폼을 먼저 다시 띄웠으면 그 폼에 값을 채운다. 폼 노드의 행이 끝났거나 다른
   * 입력 대기 · 다른 실행으로 넘어갔으면 아무것도 바꾸지 않는다. `restorable` 이 아니면 그 사이 새 입력 대기가
   * 오지 않았을 때 응답 대기 표시만 끈다. 토스트는 호출자가 띄운다. 다시 띄웠으면 `true` 다.
   */
  settleFailedGraphForm: (
    sent: SentGraphForm,
    restorable: boolean,
    fieldErrors?: Record<string, string>,
  ) => boolean;
  addConversationMessage: (item: ConversationItem) => void;
  /**
   * Replace the entire conversation message list. Used when an authoritative
   * snapshot arrives (e.g. `execution.ai_message` payload's `messages` array)
   * so live + history representations stay in sync — including tool items
   * that aren't surfaced via `addConversationMessage`.
   *
   * `coverage` 는 이 목록이 어느 노드 실행 행의 메시지를 어디까지 반영한 것인지다. `itemCount` 를 주지 않으면
   * 목록 전체를 반영한 것으로 적는다. 어느 행의 메시지인지 모르면(폼 · 버튼 노드의 대화 스레드 등) `null` 을 넘긴다.
   * 그러면 적어 둔 행과 메시지는 그대로 두고 항목 수만 맞춘다. 반영 위치를 빠뜨리지 않도록 생략할 수 없다.
   */
  setConversationMessages: (
    items: ConversationItem[],
    coverage: ConversationCoverageInput | null,
  ) => void;
  /**
   * Append a tool ConversationItem if no item with the same `toolCallId`
   * exists; otherwise no-op. Used by `tool_call_started` to render the
   * pending state without duplicating across reconnects/snapshots.
   * When `item.toolCallId` is undefined, falls back to a plain append
   * without dedup — the caller must accept potential duplicates.
   */
  upsertToolItem: (item: ConversationItem) => void;
  /**
   * Append an optimistic `user` ConversationItem for the `execution.user_message`
   * live signal (spec/5-system/6-websocket-protocol.md §4.4 / Conversation Thread
   * §9.7), surfacing the user utterance(q) before the AI response(a) is generated.
   * Dedups by `receivedAt` (stored on `timestamp`) so WS re-emit / re-subscribe
   * doesn't double-append. The authoritative `ai_message` snapshot
   * (`setConversationMessages` REPLACE) reconciles this bubble afterward.
   *
   * Reconcile branch: if a client-side `optimisticPending` bubble (appended by
   * `sendMessage` the instant the user hits send) exists with matching `content`,
   * this action stamps the server `receivedAt` and clears the flag **instead of
   * appending a second bubble**. Without this branch the local bubble and the WS
   * echo coexist as duplicates until `ai_message` REPLACE collapses them —
   * the "한 메시지가 둘로 보이다 합쳐짐" regression fixed in this commit.
   */
  appendOptimisticUserMessage: (args: {
    content: string;
    receivedAt: string;
  }) => void;
  /**
   * Patch the tool ConversationItem matching `toolCallId`. No-op if no
   * matching item is found (the snapshot path will recreate it later).
   */
  updateToolItem: (toolCallId: string, patch: Partial<ConversationItem>) => void;
  updateConversationConfig: (config: unknown) => void;
  setWaitingAiResponse: (value: boolean) => void;
  /**
   * 마지막 턴 재시도 ack 가 성공했을 때 부른다(`pendingLastTurnRetry`). store 가 `failed`
   * 가 아니면 아무것도 하지 않는다. 재시도 턴이 이미 상태를 바꾼 뒤 늦게 온 ack 다.
   */
  markLastTurnRetryPending: (nodeExecutionId: string) => void;
  /**
   * 서버 응답이 마지막 턴 재시도 중이라고 알릴 때 부른다(`isRetryingLastTurn`). 재시도를 보내지 않은
   * 화면(새로고침 · 다른 사용자 · 실행 이력)이 재시도 중임을 아는 길이다. 이미 기다리는 중이면 재시도한
   * 행 ID 와 응답 대기 표시를 그대로 둔다. 실행이 끝난 것이 아니라서 `failExecution` 과 달리 에러를
   * 적지 않고 기다리던 도구 항목도 닫지 않는다.
   */
  enterLastTurnRetry: () => void;
  /** 마지막 턴 재시도 대기 표시만 지운다(`pendingLastTurnRetry`). 재시도 턴이 입력 대기로 park 했을 때 쓴다. */
  clearLastTurnRetryPending: () => void;
  setPollingStoppedFor: (executionId: string | null) => void;
  /**
   * 재시도 턴이 끝나 그래프를 이어 갈 때 쓴다. 실행 상태를 `running` 으로 돌리고 다른
   * `resumeFrom*` 처럼 `CLEAR_INPUT_AFFORDANCE` 로 재시도 대기 표시와 응답 대기 표시를 함께 끈다.
   */
  resumeFromLastTurnRetry: () => void;
  selectResultNode: (nodeId: string | null) => void;
  selectConversationItem: (index: number | null) => void;
  /** §10.12 — 드로어 본문 펼침 상태 설정/토글 (Ctrl+Shift+R + 헤더 셰브론 공유). */
  setDrawerExpanded: (value: boolean) => void;
  toggleDrawerExpanded: () => void;
  reset: () => void;
}

/** Sort node results chronologically by startedAt timestamp */
/**
 * Find the most recently started result for a given nodeId and return the id
 * used by the timeline (per-iteration `nodeExecutionId` when present, else
 * the logical `nodeId`). Used when the engine signals a pause so the
 * currently selected row in the timeline matches the waiting node — without
 * this, highlight + preview go out of sync whenever the body chain has more
 * than one iteration.
 */
function latestResultIdForNode(
  results: NodeResult[],
  nodeId: string,
): string {
  return latestResultForNode(results, nodeId)?.nodeExecutionId ?? nodeId;
}

function latestResultForNode(
  results: NodeResult[],
  nodeId: string,
): NodeResult | undefined {
  const candidates = results.filter((r) => r.nodeId === nodeId);
  if (candidates.length === 0) return undefined;
  return candidates.reduce((best, r) =>
    (r.startedAt ?? "") > (best.startedAt ?? "") ? r : best,
  );
}

/**
 * Numeric sort key for a result: the cached `startedAtEpoch` when present,
 * else a one-off `Date.parse(startedAt)` (defends rows produced outside
 * `addNodeResult`, e.g. a raw `setState` in tests). Returns `NaN` when there
 * is no `startedAt` at all — callers treat `NaN` as "sinks to the end".
 */
function resultEpoch(r: NodeResult): number {
  if (typeof r.startedAtEpoch === "number") return r.startedAtEpoch;
  return r.startedAt ? Date.parse(r.startedAt) : Number.NaN;
}

/**
 * Memoized chronological projection of an arrival-ordered `nodeResults` array.
 * Same `results` reference → same sorted array reference (WeakMap), so the
 * several components that read the timeline share one sort per frame instead
 * of re-sorting per render or per WS event.
 *
 * Ordering semantics preserved from the old `sortByStartedAt`:
 *  - ascending by `startedAt` epoch,
 *  - rows without a `startedAt` sink to the end (defensive),
 *  - ties keep arrival order (Array.prototype.sort is stable).
 */
const sortedCache = new WeakMap<readonly NodeResult[], NodeResult[]>();
export function selectSortedNodeResults(results: NodeResult[]): NodeResult[] {
  const cached = sortedCache.get(results);
  if (cached) return cached;
  // Decorate with arrival index so the comparator can keep ties stable even on
  // engines where sort stability might be in doubt, and so the NaN (no
  // startedAt) bucket preserves arrival order at the tail.
  const sorted = results
    .map((r, i) => ({ r, i, e: resultEpoch(r) }))
    .sort((a, b) => {
      const aNaN = Number.isNaN(a.e);
      const bNaN = Number.isNaN(b.e);
      if (aNaN && bNaN) return a.i - b.i;
      if (aNaN) return 1;
      if (bNaN) return -1;
      if (a.e !== b.e) return a.e - b.e;
      return a.i - b.i;
    })
    .map((x) => x.r);
  sortedCache.set(results, sorted);
  return sorted;
}

/**
 * Index of a client-side optimistic `user` bubble (`optimisticPending`) whose
 * content matches an incoming `execution.user_message` echo — so the echo can
 * reconcile (stamp the authoritative `receivedAt`, clear the flag) instead of
 * appending a duplicate bubble. Returns -1 when none matches (channel inbound /
 * observer client has no local optimistic bubble → echo should append).
 *
 * Pure helper extracted from `appendOptimisticUserMessage` for readability and
 * direct unit testing. Matches on the pending flag + content; since a client
 * sends one message at a time, at most one such bubble normally exists. The
 * content-based match means consecutive *identical* sends absorb the first
 * pending bubble (extreme edge case; the turn-end `ai_message` REPLACE is the
 * final reconciler). SoT: spec/conventions/conversation-thread.md §9.7
 * `user_message` 행.
 */
export function findReconcilableOptimisticIdx(
  messages: ConversationItem[],
  content: string,
): number {
  return messages.findIndex(
    (i) =>
      i.type === "user" &&
      i.optimisticPending === true &&
      i.content === content,
  );
}

/**
 * Lifecycle 별 store reset 정책 — SoT:
 * spec/conventions/conversation-thread.md §9.7.1 + §9.9 Inv-6.
 *
 * `CLEAR_WAITING` 단일 묶음을 두 개로 분리:
 * - `CLEAR_INPUT_AFFORDANCE`: 입력 대기 UI 상태만 (waitingNodeId 등)
 * - `CLEAR_CONVERSATION_SNAPSHOT`: conversationMessages 와 그 반영 위치(conversationCoverage)만
 *
 * `completeExecution` / `failExecution` / `resumeFrom*` 은 INPUT_AFFORDANCE
 * 만 적용해 대화를 보존한다 (Inv-6). 실행을 바꾸거나 비우는 `startExecution` · `startHistoryView` ·
 * `reset` 은 두 묶음을 모두 적용한다.
 *
 * 2026-05-23 사용자 보고 — Gemini 429 quota 시 multi-turn 대화 전체 소실
 * 회귀 차단.
 */
const CLEAR_INPUT_AFFORDANCE = {
  waitingNodeId: null,
  waitingFormConfig: null,
  waitingInteractionType: null as WaitingInteractionType | null,
  waitingButtonConfig: null,
  waitingConversationConfig: null,
  conversationWait: null as ConversationWait | null,
  isWaitingAiResponse: false,
  selectedConversationItemIndex: null,
  // 재시도 턴 대기도 응답 대기 표시(`isWaitingAiResponse`)와 같이 지운다(CLE-T-GKVH1B).
  pendingLastTurnRetry: null as PendingLastTurnRetry | null,
};

function replaceConversationMessages(
  state: Pick<ExecutionState, "selectedConversationItemIndex">,
  items: ConversationItem[],
): Pick<ExecutionState, "conversationMessages" | "selectedConversationItemIndex"> {
  const idx = state.selectedConversationItemIndex;
  // Preserve the user's selection when the new array is at least as long;
  // otherwise drop it so the inspector falls back to the node-level view.
  const nextIndex = idx != null && idx >= 0 && idx < items.length ? idx : null;
  return {
    conversationMessages: items,
    selectedConversationItemIndex: nextIndex,
  };
}

/**
 * 대화에서 항목 하나를 빼고 반영 위치의 항목 수(`conversationCoverage.itemCount`)를 맞춘다. 이미 반영한 자리의
 * 항목을 빼면 뒤의 항목이 한 칸 당겨진다. 자리가 `-1` 이면 아무것도 바꾸지 않는다.
 */
function removeConversationItemAt(
  state: Pick<
    ExecutionState,
    "conversationMessages" | "conversationCoverage" | "selectedConversationItemIndex"
  >,
  index: number,
): Partial<ExecutionState> {
  if (index === -1) return {};
  const { conversationCoverage: coverage } = state;
  return {
    ...replaceConversationMessages(
      state,
      state.conversationMessages.filter((_, i) => i !== index),
    ),
    conversationCoverage:
      coverage && index < coverage.itemCount
        ? { ...coverage, itemCount: coverage.itemCount - 1 }
        : coverage,
  };
}

/**
 * 보낸 카드 응답 · 폼 제출로 넣은 항목의 자리. 없으면 `-1` 이다.
 *
 * 저장된 대화를 붙이면서 턴 번호를 다시 매기면(`appendStoredMessages`) 카드 응답 항목이 새 객체가 된다. 그래서
 * 같은 객체가 없으면 보낸 시각이 같은 카드 응답(`viaCard`)을 찾는다. 저장된 메시지와 짝지은 항목은 `viaCard` 가
 * 지워져 있다. 서버가 이미 처리한 메시지라 찾지 않는다.
 */
function sentReplyIndex(
  items: readonly ConversationItem[],
  optimisticItem: ConversationItem,
): number {
  const sameObject = items.indexOf(optimisticItem);
  if (sameObject !== -1) return sameObject;
  return items.findIndex(
    (item) =>
      item.type === "user" &&
      item.viaCard === true &&
      item.timestamp === optimisticItem.timestamp,
  );
}

/** `pauseForConversation` 이 띄우는 대기의 표시. 호출자는 그 노드의 결과 행을 먼저 store 에 넣는다. */
function conversationWaitOf(
  results: NodeResult[],
  nodeId: string,
  config: unknown,
): ConversationWait {
  const row = latestResultForNode(results, nodeId);
  const turnCount = (config as { turnCount?: unknown } | null)?.turnCount;
  return {
    nodeExecutionId: row?.nodeExecutionId,
    startedAt: row?.startedAt,
    turnCount: typeof turnCount === "number" ? turnCount : undefined,
  };
}

/** 그래프 Form 노드 `nodeId` 의 폼이 지금 화면에 떠 있는지. 제출하면 `resumeFromForm` 이 내린다. */
function isFormShownFor(
  state: Pick<ExecutionState, "waitingNodeId" | "waitingInteractionType">,
  nodeId: string,
): boolean {
  return state.waitingNodeId === nodeId && state.waitingInteractionType === "form";
}

/** 노드 실행 행이 끝났는지. 끝난 Form 노드의 폼은 다시 띄우지 않는다. */
export function isFinishedResult(
  row: { status: string } | null | undefined,
): boolean {
  return (
    row?.status === "completed" ||
    row?.status === "failed" ||
    row?.status === "cancelled" ||
    row?.status === "skipped"
  );
}

/**
 * 화면에서 고른 행이 지금 대기하는 행인지. 대기는 노드 ID 로 오므로 같은 노드의 끝난 앞 행(반복의 앞 회차 · 재시도하기 전의
 * 행)은 뺀다. 그런 행에는 실시간 대화가 아니라 저장된 결과를 그린다.
 *
 * `selectedId` 는 행 ID 이거나 노드 ID 다. 대기하는 노드를 노드 ID 로 골랐으면 행이 아직 화면에 없어도 대기로 본다.
 */
export function isWaitingRowSelected(
  selectedId: string | null,
  selectedRow: { nodeId: string; status: string } | null,
  waitingNodeId: string | null,
): boolean {
  if (!waitingNodeId) return false;
  if (selectedId === waitingNodeId) return true;
  return (
    selectedRow?.nodeId === waitingNodeId && !isFinishedResult(selectedRow)
  );
}

/** 카드 · 폼을 처음 모습으로 새로 그리게 한다. */
function freshPromptRender(
  state: Pick<ExecutionState, "promptRender">,
): PromptRender {
  return { epoch: state.promptRender.epoch + 1, restoredInputs: null };
}

/** 결과를 기다리던 도구 항목을 에러로 닫는다. 닫을 항목이 없으면 받은 배열을 그대로 돌려준다. */
function closePendingToolItems(
  items: ConversationItem[],
  reason: string,
): ConversationItem[] {
  const isPending = (i: ConversationItem) =>
    i.type === "tool" && i.toolStatus === "pending";
  if (!items.some(isPending)) return items;
  return items.map((i) =>
    isPending(i) ? { ...i, toolStatus: "error" as const, error: reason } : i,
  );
}

/**
 * 들어온 노드 결과가 마지막 턴 재시도의 새 행이 끝났다는 뜻인지. 새 행은 재시도한 행과 같은
 * 노드의 다른 노드 실행 행이다. 그 행이 `failed` · `cancelled` 로 들어오면 재시도는 끝났다.
 *
 * 워커가 재진입을 거절하면(CLE-T-T9HZX7) 실행 이벤트 없이 새 행의 `node.failed` 만 온다.
 * 실행은 처음부터 `failed` 라 `failExecution` 이 다시 불리지 않으므로 여기서 재시도 대기와
 * 응답 대기 표시를 끝낸다. 재진입한 턴이 다시 실패할 때도 같은 이벤트가 먼저 오는데, 뒤따르는
 * `execution.failed` 가 같은 값을 다시 쓸 뿐이다.
 *
 * 재시도한 행을 모르면(`enterLastTurnRetry`) 가리지 않는다. 서버가 재시도 중이라고 답한 뒤라 워커는 이미
 * 재진입했고, 그 턴이 끝나면 실행 이벤트가 오거나 응답에 종료 시각이 찬다.
 */
function isLastTurnRetryClosedBy(
  pending: PendingLastTurnRetry | null,
  rows: Pick<ExecutionState, "nodeResults" | "nodeResultIndexByExecId">,
  result: NodeResult,
): boolean {
  const retriedId = pending?.nodeExecutionId;
  if (!retriedId || !result.nodeExecutionId) return false;
  if (result.status !== "failed" && result.status !== "cancelled") return false;
  if (result.nodeExecutionId === retriedId) return false;
  const idx = rows.nodeResultIndexByExecId.get(retriedId);
  const retried = idx === undefined ? undefined : rows.nodeResults[idx];
  return (
    retried?.nodeExecutionId === retriedId &&
    retried.nodeId === result.nodeId
  );
}

/** 노드 실행 행과 그 색인. 함께 바뀐다. */
type NodeRows = Pick<
  ExecutionState,
  | "nodeResults"
  | "nodeResultIndexByExecId"
  | "lastIndexByNodeId"
  | "firstNoExecIdIndexByNodeId"
>;

/** 고쳐 쓸 사본. store 의 값은 제자리에서 고치지 않으므로 쓰기 전에 만든다. */
function copyNodeRows(rows: NodeRows): NodeRows {
  return {
    nodeResults: rows.nodeResults.slice(),
    nodeResultIndexByExecId: new Map(rows.nodeResultIndexByExecId),
    lastIndexByNodeId: new Map(rows.lastIndexByNodeId),
    firstNoExecIdIndexByNodeId: new Map(rows.firstNoExecIdIndexByNodeId),
  };
}

/**
 * Index of the row an incoming result updates, or `undefined` when it must be appended.
 *
 * Prefer the per-execution-row id (backend NodeExecution.id) so iterations
 * of the same body node remain distinct entries.
 *
 * When the incoming event does NOT carry a nodeExecutionId (legacy
 * payloads, REST polling reconciliation, mid-flight waiting events),
 * fall back to updating the **most recent row for that nodeId** so we
 * don't strand the existing iteration entry and create a phantom
 * duplicate. The old strict "only rows without nodeExecutionId" match
 * caused the Carousel-after-button-click ghost row.
 *
 * Lookups are O(1) via the derived index Maps. The candidate row is validated
 * because a raw `setState({ nodeResults })` (test seeding, or any path that
 * bypasses these helpers) can leave the indices stale. A mismatch is treated as
 * a miss, falling back to append — never crashing or clobbering an unrelated row.
 */
function findRowIndex(rows: NodeRows, result: NodeResult): number | undefined {
  const index = result.nodeExecutionId
    ? rows.nodeResultIndexByExecId.get(result.nodeExecutionId)
    : rows.lastIndexByNodeId.get(result.nodeId);
  if (index === undefined) return undefined;
  const row = rows.nodeResults[index];
  const matches = result.nodeExecutionId
    ? row?.nodeExecutionId === result.nodeExecutionId
    : row?.nodeId === result.nodeId;
  return matches ? index : undefined;
}

/** 이미 있는 행에 새로 들어온 값을 합친 행 */
function mergeRow(prev: NodeResult, result: NodeResult): NodeResult {
  // Preserve the previously-known label when the incoming event only
  // carries the node id (the legacy waiting_for_input payload uses the
  // id as a placeholder when the backend didn't include a label).
  const incomingLabelIsPlaceholder =
    result.nodeLabel === result.nodeId && !!prev.nodeLabel;
  const startedAt = result.startedAt ?? prev.startedAt;
  return {
    ...prev,
    ...result,
    nodeLabel: incomingLabelIsPlaceholder ? prev.nodeLabel : result.nodeLabel,
    // Preserve the original per-execution id once known so later events
    // without it don't erase it.
    nodeExecutionId: result.nodeExecutionId ?? prev.nodeExecutionId,
    // Same for parentNodeExecutionId — some mid-flight events
    // (waiting_for_input) don't carry it, and losing it would
    // collapse the Sub-Workflow card back to a flat row.
    parentNodeExecutionId:
      result.parentNodeExecutionId ?? prev.parentNodeExecutionId,
    startedAt,
    inputData: result.inputData ?? prev.inputData,
    // Recompute the cached epoch from the merged startedAt (once).
    startedAtEpoch: startedAt ? Date.parse(startedAt) : undefined,
  };
}

/**
 * 사본의 행 하나를 바꾼다.
 *
 * If the row just acquired a nodeExecutionId (was appended without one), migrate it
 * out of firstNoExecIdIndexByNodeId into the exec-id index so subsequent exec-id
 * lookups resolve and no-exec-id fallback no longer matches a now-identified row.
 * lastIndexByNodeId is unaffected: an update keeps the row at its existing index,
 * and the nodeId is unchanged.
 */
function replaceRow(draft: NodeRows, index: number, merged: NodeResult): void {
  const prev = draft.nodeResults[index];
  draft.nodeResults[index] = merged;
  if (!merged.nodeExecutionId) return;
  draft.nodeResultIndexByExecId.set(merged.nodeExecutionId, index);
  if (
    !prev.nodeExecutionId &&
    draft.firstNoExecIdIndexByNodeId.get(prev.nodeId) === index
  ) {
    draft.firstNoExecIdIndexByNodeId.delete(prev.nodeId);
  }
}

/** 사본에 새 행을 도착 순서대로 덧붙인다. */
function appendRow(draft: NodeRows, result: NodeResult): void {
  const index = draft.nodeResults.length;
  draft.nodeResults.push({
    ...result,
    startedAtEpoch: result.startedAt ? Date.parse(result.startedAt) : undefined,
  });
  draft.lastIndexByNodeId.set(result.nodeId, index);
  if (result.nodeExecutionId) {
    draft.nodeResultIndexByExecId.set(result.nodeExecutionId, index);
  } else if (!draft.firstNoExecIdIndexByNodeId.has(result.nodeId)) {
    // First no-exec-id row for this nodeId — preserves `.find()` first
    // match semantics used by the 4 event sites.
    draft.firstNoExecIdIndexByNodeId.set(result.nodeId, index);
  }
}

/** 합친 행이 원래 행과 같은지. `mergeRow` 의 결과에는 원래 행의 키가 모두 있다. */
function isSameRow(prev: NodeResult, merged: NodeResult): boolean {
  return (Object.keys(merged) as (keyof NodeResult)[]).every((key) =>
    isSameJson(prev[key], merged[key]),
  );
}

function isSameNodeStatus(
  a: NodeStatusInfo | undefined,
  b: NodeStatusInfo | undefined,
): boolean {
  return (
    a?.status === b?.status &&
    a?.duration === b?.duration &&
    a?.error === b?.error &&
    a?.errorCode === b?.errorCode
  );
}

/** 반복 노드의 상태는 앞 회차부터 차례로 쓰여서 끝에 원래 값으로 돌아올 수 있다. */
function isSameStatusMap(
  a: Map<string, NodeStatusInfo>,
  b: Map<string, NodeStatusInfo>,
): boolean {
  return (
    a.size === b.size &&
    [...b].every(([nodeId, info]) => isSameNodeStatus(a.get(nodeId), info))
  );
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

/** 끝난 노드 상태인지. 끝난 상태는 {@link STATUS_PRIORITY} 에서 모두 가장 높다. */
export function isFinishedNodeStatus(status: NodeExecutionStatus): boolean {
  return STATUS_PRIORITY[status] === STATUS_PRIORITY.completed;
}

/**
 * 화면을 대기 · 실행 중으로 바꾸는 액션의 상태 갱신을 감싼다. 취소는 되돌릴 수 없는 종결이라 store 가 담은 실행이
 * 취소됐으면 아무것도 바꾸지 않는다({@link selectStoreExecutionCancelled}). 이런 액션을 더할 때도 이 함수로 감싼다.
 */
function unlessCancelled(
  patch: (state: ExecutionState) => Partial<ExecutionState>,
): (state: ExecutionState) => ExecutionState | Partial<ExecutionState> {
  return (state) =>
    selectStoreExecutionCancelled(state) ? state : patch(state);
}

const resumeRunning = unlessCancelled(() => ({
  status: "running",
  ...CLEAR_INPUT_AFFORDANCE,
}));

const CLEAR_CONVERSATION_SNAPSHOT = {
  conversationMessages: [] as ConversationItem[],
  conversationCoverage: null as ConversationCoverage | null,
};

/**
 * 에러 포트에 연결선이 없어 실행을 멈췄다는 코드(`Execution.error.code`). 실행 정책의 코드이고 노드가 낸
 * 코드가 아니라서 노드에 채우지 않는다. 메시지는 노드 메시지와 같다.
 */
const ERROR_PORT_FALLBACK_CODE = "ERROR_PORT_FALLBACK";

/**
 * 실행이 실패로 끝날 때 코드 없이 실패한 노드에 실행 에러의 코드를 채운다.
 *
 * 서버가 실행을 끊으면(시간 한도 · 안전 종료) 돌던 노드의 `execution.node.failed` 에는 메시지만 있고 코드가
 * 없다. 코드는 뒤이어 오는 `execution.failed` 에 같은 메시지와 함께 온다. 저장된 노드 행에는 코드가 있어서,
 * 채우지 않으면 같은 노드가 실행 중에는 영문으로, 새로고침한 뒤에는 한국어로 보인다.
 *
 * 메시지가 실행 에러와 같고 코드가 없는 `failed` 행만 채운다. 같은 메시지로 실패한 노드가 여럿이면 모두 채운다.
 * 받은 인자는 바꾸지 않고, 바뀐 컬렉션만 새 값으로 돌려준다. 바뀐 행이 없으면 받은 참조를 그대로 돌려준다.
 */
function fillInterruptedNodeErrorCode(
  nodeResults: NodeResult[],
  nodeStatuses: Map<string, NodeStatusInfo>,
  error: string,
  errorCode: string | undefined,
): { nodeResults: NodeResult[]; nodeStatuses: Map<string, NodeStatusInfo> } {
  if (!errorCode || errorCode === ERROR_PORT_FALLBACK_CODE) {
    return { nodeResults, nodeStatuses };
  }
  const lacksCode = (entry: {
    status?: string;
    error?: string;
    errorCode?: string;
  }) => entry.status === "failed" && entry.error === error && !entry.errorCode;

  let nextStatuses = nodeStatuses;
  for (const [nodeId, info] of nodeStatuses) {
    if (!lacksCode(info)) continue;
    if (nextStatuses === nodeStatuses) nextStatuses = new Map(nodeStatuses);
    nextStatuses.set(nodeId, { ...info, errorCode });
  }
  return {
    nodeResults: nodeResults.some(lacksCode)
      ? nodeResults.map((row) => (lacksCode(row) ? { ...row, errorCode } : row))
      : nodeResults,
    nodeStatuses: nextStatuses,
  };
}

/** 취소된 실행과 그때 끝나지 않은 도구 항목에 남기는 문구 */
const EXECUTION_CANCELLED_MESSAGE = "Execution cancelled";

/** 실행을 실패로 끝내는 상태 갱신. 취소({@link ExecutionState.cancelExecution})도 이 갱신에 취소 표시만 더한다. */
function failedPatch(
  state: ExecutionState,
  error?: string,
  errorCode?: string,
): Partial<ExecutionState> {
  const conversationMessages = closePendingToolItems(
    state.conversationMessages,
    error ?? "Execution failed before the tool completed",
  );
  if (error && state.executionId) {
    const filled = fillInterruptedNodeErrorCode(
      state.nodeResults,
      state.nodeStatuses,
      error,
      errorCode,
    );
    const nodeResults = filled.nodeResults;
    const updated = new Map(filled.nodeStatuses);
    updated.set("__execution__", {
      status: "failed",
      error,
      errorCode,
    });
    return {
      status: "failed" as ExecutionStatus,
      nodeStatuses: updated,
      nodeResults,
      conversationMessages,
      ...CLEAR_INPUT_AFFORDANCE,
    };
  }
  return {
    status: "failed" as ExecutionStatus,
    conversationMessages,
    ...CLEAR_INPUT_AFFORDANCE,
  };
}

export const useExecutionStore = create<ExecutionState>((set, get) => ({
  executionId: null,
  status: "idle",
  nodeStatuses: new Map(),
  nodeResults: [],
  nodeResultIndexByExecId: new Map(),
  lastIndexByNodeId: new Map(),
  firstNoExecIdIndexByNodeId: new Map(),
  startedAt: null,
  waitingNodeId: null,
  waitingFormConfig: null,
  waitingInteractionType: null,
  waitingButtonConfig: null,
  waitingConversationConfig: null,
  conversationWait: null,
  conversationMessages: [],
  conversationCoverage: null,
  isWaitingAiResponse: false,
  promptRender: { epoch: 0, restoredInputs: null },
  pendingLastTurnRetry: null,
  cancelledExecutionId: null,
  pollingStoppedFor: null,
  selectedResultNodeId: null,
  selectedConversationItemIndex: null,
  // UI 선호값 — 드로어는 기본 펼친 상태로 시작 (옛 RunResultsDrawer 로컬 useState(true) 와 동일).
  drawerExpanded: true,

  startExecution: (executionId: string) =>
    set((state) => ({
      executionId,
      status: "running",
      nodeStatuses: new Map(),
      nodeResults: [],
      nodeResultIndexByExecId: new Map(),
      lastIndexByNodeId: new Map(),
      firstNoExecIdIndexByNodeId: new Map(),
      startedAt: new Date().toISOString(),
      cancelledExecutionId: null,
      selectedResultNodeId: null,
      promptRender: freshPromptRender(state),
      // §9.7.1 — 새 실행은 두 묶음을 모두 비운다
      ...CLEAR_INPUT_AFFORDANCE,
      ...CLEAR_CONVERSATION_SNAPSHOT,
    })),

  // §7 — 과거 실행 적재용 reset. startExecution 과 동일한 per-execution 클리어를
  // 수행하되 startedAt 은 과거 실행의 실제 시작 시각을 보존하고, status 는
  // applyExecutionSnapshot 이 실제 terminal/waiting 으로 덮어쓰기 전의 transient.
  // `drawerExpanded`(UI 선호)는 의도적으로 유지 — 히스토리 로드가 드로어 펼침
  // 상태를 강제로 바꾸지 않는다(사용자가 접어둔 상태면 접힌 채로 적재).
  startHistoryView: (executionId: string, startedAt: string | null) =>
    set((state) => ({
      executionId,
      status: "running",
      nodeStatuses: new Map(),
      nodeResults: [],
      nodeResultIndexByExecId: new Map(),
      lastIndexByNodeId: new Map(),
      firstNoExecIdIndexByNodeId: new Map(),
      startedAt,
      cancelledExecutionId: null,
      selectedResultNodeId: null,
      promptRender: freshPromptRender(state),
      ...CLEAR_INPUT_AFFORDANCE,
      ...CLEAR_CONVERSATION_SNAPSHOT,
    })),

  updateNodeStatus: (nodeId: string, info: NodeStatusInfo) =>
    set((state) => {
      const updated = new Map(state.nodeStatuses);
      updated.set(nodeId, info);
      return { nodeStatuses: updated };
    }),

  addNodeResult: (result: NodeResult) =>
    set((state) => {
      const draft = copyNodeRows(state);
      const index = findRowIndex(draft, result);
      if (index === undefined) appendRow(draft, result);
      else replaceRow(draft, index, mergeRow(draft.nodeResults[index], result));
      return {
        ...draft,
        // 마지막 턴 재시도의 새 행이 실패로 끝났으면 재시도 대기를 함께 끝낸다(CLE-T-T9HZX7).
        ...(isLastTurnRetryClosedBy(state.pendingLastTurnRetry, state, result)
          ? CLEAR_INPUT_AFFORDANCE
          : {}),
      };
    }),

  applyNodeRows: (rows: NodeResult[]) =>
    set((state) => {
      let nodeStatuses = state.nodeStatuses;
      let draft: NodeRows = state;
      let retryClosed = false;
      const writableDraft = () =>
        draft === state ? (draft = copyNodeRows(state)) : draft;

      for (const row of rows) {
        const current = nodeStatuses.get(row.nodeId);
        if (shouldUpdateStatus(current?.status, row.status)) {
          const { status, duration, error, errorCode } = row;
          const info: NodeStatusInfo = { status, duration, error, errorCode };
          if (!isSameNodeStatus(current, info)) {
            if (nodeStatuses === state.nodeStatuses) {
              nodeStatuses = new Map(nodeStatuses);
            }
            nodeStatuses.set(row.nodeId, info);
          }
        }

        retryClosed ||= isLastTurnRetryClosedBy(
          state.pendingLastTurnRetry,
          draft,
          row,
        );
        const index = findRowIndex(draft, row);
        if (index === undefined) {
          appendRow(writableDraft(), row);
          continue;
        }
        const prev = draft.nodeResults[index];
        const merged = mergeRow(prev, row);
        if (!isSameRow(prev, merged)) replaceRow(writableDraft(), index, merged);
      }

      const statusesChanged =
        nodeStatuses !== state.nodeStatuses &&
        !isSameStatusMap(state.nodeStatuses, nodeStatuses);
      if (!statusesChanged && draft === state && !retryClosed) return state;
      return {
        ...(statusesChanged ? { nodeStatuses } : {}),
        ...(draft === state ? {} : draft),
        ...(retryClosed ? CLEAR_INPUT_AFFORDANCE : {}),
      };
    }),

  findNodeResult: (nodeExecutionId, nodeId) => {
    const state = get();
    // Truthiness (not `!== undefined`) to match the 4 event sites' original
    // predicate `payload.nodeExecutionId ? ... : !r.nodeExecutionId && ...` —
    // an empty-string id falls through to the no-exec-id branch.
    if (nodeExecutionId) {
      const idx = state.nodeResultIndexByExecId.get(nodeExecutionId);
      const row = idx !== undefined ? state.nodeResults[idx] : undefined;
      // Validate against stale indices (raw setState seeding) before returning.
      return row?.nodeExecutionId === nodeExecutionId ? row : undefined;
    }
    const idx = state.firstNoExecIdIndexByNodeId.get(nodeId);
    const row = idx !== undefined ? state.nodeResults[idx] : undefined;
    return row && !row.nodeExecutionId && row.nodeId === nodeId
      ? row
      : undefined;
  },

  findLatestResultByNodeId: (nodeId) => {
    const state = get();
    const idx = state.lastIndexByNodeId.get(nodeId);
    const row = idx !== undefined ? state.nodeResults[idx] : undefined;
    // 인덱스가 stale(raw setState seeding 등)일 수 있어 nodeId 재확인.
    return row?.nodeId === nodeId ? row : undefined;
  },

  // §9.7.1 — completeExecution 은 입력 affordance 만 클리어, conversation 은 보존
  completeExecution: () =>
    set({ status: "completed", ...CLEAR_INPUT_AFFORDANCE }),

  // §9.7.1 + §9.9 Inv-6 — failExecution 은 입력 affordance 만 클리어, conversation 은 보존
  // (2026-05-23 사용자 보고 — Gemini 429 quota 시 대화 전체 소실 회귀 차단). 끝난 실행에서는 도구 결과가
  // 더 오지 않으므로 기다리던 도구 항목은 에러로 닫는다. 실패를 이벤트 · 스냅샷 · 폴링 중 어디로 알아도 같다.
  failExecution: (error?: string, errorCode?: string) =>
    set((state) => failedPatch(state, error, errorCode)),

  cancelExecution: () =>
    set((state) => ({
      ...failedPatch(state, EXECUTION_CANCELLED_MESSAGE),
      cancelledExecutionId: state.executionId,
    })),

  pauseForForm: (nodeId: string, formConfig: unknown) =>
    set(
      unlessCancelled((state) => ({
        status: "waiting_for_input",
        waitingNodeId: nodeId,
        waitingFormConfig: formConfig,
        waitingInteractionType: "form",
        waitingButtonConfig: null,
        waitingConversationConfig: null,
        conversationWait: null,
        // 이미 떠 있는 폼을 다시 알리는 이벤트면 새로 그리지 않는다. 새로 그리면 적던 값과 되살린 값이 사라진다.
        promptRender: isFormShownFor(state, nodeId)
          ? state.promptRender
          : freshPromptRender(state),
        pendingLastTurnRetry: null,
        // Prefer the per-iteration id so the timeline highlights the exact row
        // that's waiting — falling back to nodeId for events that don't carry
        // a NodeExecution id.
        selectedResultNodeId: latestResultIdForNode(state.nodeResults, nodeId),
      })),
    ),

  resumeFromForm: () => set(resumeRunning),

  // spec/conventions/conversation-thread.md §9.7.1 + §9.9 Inv-7 — AI Agent
  // render_form 활성 form 제출 직후 호출. multi-turn 컨텍스트 (waitingNodeId /
  // waitingInteractionType: 'ai_form_render' / 그 외 conversation config /
  // isWaitingAiResponse: true) 는 모두 보존하고, conversationConfig 안의
  // `pendingFormToolCall` 만 nested null patch 로 클리어한다. 옛 `resumeFromForm`
  // 호출이 `CLEAR_INPUT_AFFORDANCE` 로 affordance 전체를 날려 ConversationInspector
  // 가 live → completed 분기로 떨어지면서 server-side waiting 상태에서
  // preview = null 로 깜빡이던 회귀 차단.
  resumeFromAiRenderForm: () =>
    set((state) => {
      const conv = state.waitingConversationConfig;
      // Shallow spread — conv 의 top-level 필드만 복사되고 중첩 객체는
      // reference 를 공유한다. conv 하위 필드는 immutable-by-convention
      // (Zustand 패턴) 이므로 현재는 충분; 향후 deep mutation 이 필요하면
      // structuredClone 으로 교체.
      const nextConv =
        conv && typeof conv === "object"
          ? { ...(conv as Record<string, unknown>), pendingFormToolCall: null }
          : conv;
      // spec/conventions/conversation-thread.md §9.7.1 — "render_form 제출은
      // multi-turn AI 대화 한복판의 form 입력 1건 완료이지 `waiting_for_input`
      // 해제 자체가 아니다". 따라서 `status` 는 `waiting_for_input` 유지 —
      // backend 가 form 제출 후 곧 다음 turn 의 새 waiting 으로 emit 한다.
      //
      // 옛 `status: 'running'` 설정 시 회귀 (2026-05-23 사용자 보고):
      // REST 폴링 (executionsApi.getById, 2s) 이 backend 의 transient phase
      // (`execution.status='running' + nodeExec='running'`) 를 잡으면
      // `applyExecutionSnapshot:144-167` 의 `running && prevStatus='waiting_for_input'
      // && !hasWaitingNode` 분기가 발화해 `resumeFromConversation()` 호출 →
      // `CLEAR_INPUT_AFFORDANCE` 가 `waitingNodeId / waitingInteractionType /
      // waitingConversationConfig / isWaitingAiResponse` 전부 wipe → timeline
      // 이 일시적으로 빈 채로 보였다 AI 응답 도착 시 다시 채워짐.
      //
      // status 를 'waiting_for_input' 으로 유지하면 위 분기 entry 조건 자체가
      // 깨지고 (`prevStatus === 'waiting_for_input'` 이지만 `execution.status`
      // 도 running phase 일 때 line 124-130 의 `reconcileToWaiting` 가 true
      // 가 되어 effectiveExecutionStatus='waiting_for_input' 분기 — same-node
      // early return — 으로 흐르며 store wipe 가 발생하지 않는다).
      return {
        waitingConversationConfig: nextConv,
      };
    }),

  // 카드만 내리고 나머지 대기 맥락은 둔다. `status` 를 `waiting_for_input` 으로 두는 이유는
  // `resumeFromAiRenderForm` 과 같다(폴링 스냅샷의 재개 분기가 대화 상태를 지우지 않게 한다).
  resumeFromSopConfirmation: () =>
    set((state) => {
      const conv = state.waitingConversationConfig;
      if (!conv || typeof conv !== "object") return {};
      return {
        waitingConversationConfig: {
          ...(conv as Record<string, unknown>),
          pendingConfirmations: null,
        },
      };
    }),

  settleFailedPromptReply: (reply, restorable) => {
    const state = get();
    // 실행이 바뀌면 `epoch` 가 오르고, 대기가 풀리면 `waitingNodeId` 가 빈다.
    if (
      state.promptRender.epoch !== reply.epoch ||
      state.waitingNodeId !== reply.waitingNodeId
    ) {
      return false;
    }
    if (!restorable) {
      set({ isWaitingAiResponse: false });
      return false;
    }
    set({
      ...removeConversationItemAt(
        state,
        sentReplyIndex(state.conversationMessages, reply.optimisticItem),
      ),
      isWaitingAiResponse: false,
      waitingConversationConfig: {
        ...(state.waitingConversationConfig as Record<string, unknown> | null),
        ...reply.prompts,
      },
      promptRender: {
        ...freshPromptRender(state),
        restoredInputs: reply.inputs,
      },
    });
    return true;
  },

  settleFailedGraphForm: (sent, restorable, fieldErrors) => {
    const state = get();
    if (state.executionId !== sent.executionId) return false;
    // 새 입력 대기가 오거나 실행을 새로 불러오면 `epoch` 가 오른다.
    const sameRender = state.promptRender.epoch === sent.epoch;
    if (!restorable) {
      if (sameRender) set({ isWaitingAiResponse: false });
      return false;
    }
    const hiddenBySubmit =
      sameRender && state.status === "running" && state.waitingNodeId === null;
    const row = latestResultForNode(state.nodeResults, sent.waitingNodeId);
    if (
      (!hiddenBySubmit && !isFormShownFor(state, sent.waitingNodeId)) ||
      row?.nodeExecutionId !== sent.nodeExecutionId ||
      isFinishedResult(row)
    ) {
      return false;
    }
    set({
      ...removeConversationItemAt(
        state,
        sentReplyIndex(state.conversationMessages, sent.optimisticItem),
      ),
      status: "waiting_for_input",
      waitingNodeId: sent.waitingNodeId,
      waitingFormConfig: sent.formConfig,
      waitingInteractionType: "form",
      isWaitingAiResponse: false,
      promptRender: {
        ...freshPromptRender(state),
        restoredInputs: { formValues: sent.formValues, fieldErrors },
      },
      selectedResultNodeId: latestResultIdForNode(
        state.nodeResults,
        sent.waitingNodeId,
      ),
    });
    return true;
  },

  pauseForButtons: (nodeId: string, buttonConfig: unknown) =>
    set(
      unlessCancelled((state) => ({
        status: "waiting_for_input",
        waitingNodeId: nodeId,
        waitingFormConfig: null,
        waitingInteractionType: "buttons",
        waitingButtonConfig: buttonConfig,
        waitingConversationConfig: null,
        conversationWait: null,
        promptRender: freshPromptRender(state),
        pendingLastTurnRetry: null,
        selectedResultNodeId: latestResultIdForNode(state.nodeResults, nodeId),
      })),
    ),

  resumeFromButtons: () =>
    set(resumeRunning),

  pauseForConversation: (nodeId: string, config: unknown) =>
    set(
      unlessCancelled((state) => ({
        status: "waiting_for_input",
        waitingNodeId: nodeId,
        waitingFormConfig: null,
        waitingInteractionType: "ai_conversation",
        waitingButtonConfig: null,
        waitingConversationConfig: config,
        conversationWait: conversationWaitOf(state.nodeResults, nodeId, config),
        promptRender: freshPromptRender(state),
        isWaitingAiResponse: false,
        pendingLastTurnRetry: null,
        selectedResultNodeId: latestResultIdForNode(state.nodeResults, nodeId),
      })),
    ),

  resumeFromConversation: () =>
    set(resumeRunning),

  addConversationMessage: (item: ConversationItem) =>
    set((state) => ({
      conversationMessages: [...state.conversationMessages, item],
    })),

  setConversationMessages: (items, coverage) =>
    set((state) => ({
      ...replaceConversationMessages(state, items),
      conversationCoverage: {
        ...(coverage ?? state.conversationCoverage ?? { messages: [] }),
        itemCount: coverage?.itemCount ?? items.length,
      },
    })),

  appendOptimisticUserMessage: ({ content, receivedAt }) =>
    set((state) => {
      // Dedup by receivedAt — re-emit / re-subscribe must not double-append.
      // 단, receivedAt 가 빈 문자열(옛 backend 호환 fallback)이면 dedup 키가
      // 없는 셈이라 같은 빈 키의 *다른* 발화가 무음 drop 되지 않도록 append 한다
      // (드문 중복 < 메시지 손실). 권위 출처 ai_message REPLACE 가 reconcile.
      if (receivedAt) {
        const exists = state.conversationMessages.some(
          (i) => i.type === "user" && i.timestamp === receivedAt,
        );
        if (exists) return {};
      }
      // Reconcile with the client-side optimistic bubble that `sendMessage`
      // appended on send (`optimisticPending`). Its dedup key is a *client*
      // timestamp, so the `receivedAt` check above never catches it — without
      // this branch the local bubble and this server echo coexist as two
      // identical user messages until the turn-end `ai_message` REPLACE
      // collapses them (the "한 메시지가 둘로 보이다 합쳐짐" bug). When matched,
      // stamp the authoritative `receivedAt` (so a re-emit is caught above) and
      // clear the flag — append nothing. Match logic + trade-off:
      // findReconcilableOptimisticIdx.
      const optimisticPendingIdx = findReconcilableOptimisticIdx(
        state.conversationMessages,
        content,
      );
      if (optimisticPendingIdx !== -1) {
        const next = state.conversationMessages.map((i, idx) =>
          idx === optimisticPendingIdx
            ? {
                ...i,
                // spread 불변 패턴 — `delete` 대신 `undefined` 할당으로
                // React/Zustand 의 reference equality 를 유지하면서 flag 해제.
                optimisticPending: undefined,
                timestamp: receivedAt || i.timestamp,
              }
            : i,
        );
        return { conversationMessages: next, isWaitingAiResponse: true };
      }
      // The subsequent authoritative `ai_message` REPLACE recomputes all
      // indices, so this number only matters until then. Tool rows that arrive
      // in between are numbered from it.
      const item: ConversationItem = {
        type: "user",
        content,
        turnIndex: nextCustomerTurn(state.conversationMessages),
        timestamp: receivedAt,
      };
      return {
        conversationMessages: [...state.conversationMessages, item],
        // The user just spoke — an AI response is now pending.
        isWaitingAiResponse: true,
      };
    }),

  upsertToolItem: (item: ConversationItem) =>
    set((state) => {
      if (!item.toolCallId) {
        // Without an id we can't dedup, so fall back to plain append.
        return { conversationMessages: [...state.conversationMessages, item] };
      }
      const exists = state.conversationMessages.some(
        (i) => i.toolCallId === item.toolCallId,
      );
      if (exists) return {};
      return { conversationMessages: [...state.conversationMessages, item] };
    }),

  updateToolItem: (toolCallId: string, patch: Partial<ConversationItem>) =>
    set((state) => {
      let touched = false;
      const next = state.conversationMessages.map((i) => {
        if (i.toolCallId === toolCallId) {
          touched = true;
          return { ...i, ...patch };
        }
        return i;
      });
      if (!touched) return {};
      return { conversationMessages: next };
    }),

  updateConversationConfig: (config: unknown) =>
    set((state) => {
      // Merge with existing config to preserve maxTurns etc.
      const existing = state.waitingConversationConfig as Record<string, unknown> | null;
      const incoming = config as Record<string, unknown> | null;
      return {
        waitingConversationConfig: existing && incoming
          ? { ...existing, ...incoming }
          : incoming ?? existing,
        isWaitingAiResponse: false,
      };
    }),

  setWaitingAiResponse: (value: boolean) =>
    set({ isWaitingAiResponse: value }),

  markLastTurnRetryPending: (nodeExecutionId: string) =>
    set((state) =>
      state.status === "failed"
        ? { pendingLastTurnRetry: { nodeExecutionId } }
        : state,
    ),

  enterLastTurnRetry: () =>
    set((state) => ({
      ...(state.status === "failed" ? {} : CLEAR_INPUT_AFFORDANCE),
      status: "failed" as ExecutionStatus,
      pendingLastTurnRetry: state.pendingLastTurnRetry ?? {
        nodeExecutionId: null,
      },
    })),

  clearLastTurnRetryPending: () => set({ pendingLastTurnRetry: null }),

  setPollingStoppedFor: (executionId: string | null) =>
    set({ pollingStoppedFor: executionId }),

  resumeFromLastTurnRetry: () =>
    set(resumeRunning),

  selectResultNode: (nodeId: string | null) =>
    set({ selectedResultNodeId: nodeId, selectedConversationItemIndex: null }),

  selectConversationItem: (index: number | null) =>
    set({ selectedConversationItemIndex: index }),

  setDrawerExpanded: (value: boolean) => set({ drawerExpanded: value }),
  toggleDrawerExpanded: () =>
    set((state) => ({ drawerExpanded: !state.drawerExpanded })),

  reset: () =>
    set((state) => ({
      executionId: null,
      status: "idle",
      nodeStatuses: new Map(),
      nodeResults: [],
      nodeResultIndexByExecId: new Map(),
      lastIndexByNodeId: new Map(),
      firstNoExecIdIndexByNodeId: new Map(),
      startedAt: null,
      cancelledExecutionId: null,
      pollingStoppedFor: null,
      selectedResultNodeId: null,
      promptRender: freshPromptRender(state),
      // reset 은 idle 복귀 — 두 묶음 모두 클리어 (startExecution 과 동일 정책)
      ...CLEAR_INPUT_AFFORDANCE,
      ...CLEAR_CONVERSATION_SNAPSHOT,
    })),
}));

/** 실패하면 되살릴 카드 · 폼이 `waitingConversationConfig` 에 실리는 키(SOP 확인 카드 · `render_form` 폼) */
const RESTORABLE_PROMPT_KEYS = ["pendingConfirmations", "pendingFormToolCall"] as const;

/**
 * 지금 떠 있는 카드 · 폼에 보내는 응답을 {@link SentPromptReply} 로 담는다. 카드 · 폼을 내리기 전에 부른다.
 * 떠 있는 카드 · 폼이 없으면(그래프 Form 노드) `null` 이다.
 */
export function captureSentPromptReply(
  state: Pick<
    ExecutionState,
    "promptRender" | "waitingNodeId" | "waitingConversationConfig"
  >,
  optimisticItem: ConversationItem,
  inputs: PromptInputs,
): SentPromptReply | null {
  const config = (state.waitingConversationConfig ?? {}) as Record<
    string,
    unknown
  >;
  const prompts: Record<string, unknown> = {};
  for (const key of RESTORABLE_PROMPT_KEYS) {
    if (config[key]) prompts[key] = config[key];
  }
  if (Object.keys(prompts).length === 0) return null;
  return {
    epoch: state.promptRender.epoch,
    waitingNodeId: state.waitingNodeId,
    prompts,
    optimisticItem,
    inputs,
  };
}

/**
 * 지금 떠 있는 그래프 Form 노드의 폼 제출을 {@link SentGraphForm} 으로 담는다. 폼을 내리기 전에 부른다. 그래프
 * Form 의 입력 대기가 아니면 `null` 이다.
 */
export function captureSentGraphForm(
  state: Pick<
    ExecutionState,
    | "executionId"
    | "promptRender"
    | "waitingNodeId"
    | "waitingFormConfig"
    | "waitingInteractionType"
    | "nodeResults"
  >,
  optimisticItem: ConversationItem,
  formValues: Record<string, unknown>,
): SentGraphForm | null {
  const { waitingNodeId } = state;
  if (!waitingNodeId || state.waitingInteractionType !== "form") return null;
  return {
    executionId: state.executionId,
    epoch: state.promptRender.epoch,
    waitingNodeId,
    nodeExecutionId: latestResultForNode(state.nodeResults, waitingNodeId)
      ?.nodeExecutionId,
    formConfig: state.waitingFormConfig,
    optimisticItem,
    formValues,
  };
}

/**
 * store 가 끝난 실행을 담고 있는지. store 는 서버의 `cancelled` 를 `failed` 로 담으므로
 * (`applyExecutionSnapshot` · `execution.cancelled` 핸들러) `completed` · `failed` 두 값만 본다.
 * 서버 응답의 상태로 종결을 가르는 `isTerminalServerExecutionStatus`(completed · failed ·
 * cancelled)와 판정 대상이 다르다.
 *
 * 사용 예: `useExecutionStore(selectStoreExecutionFinished)`
 */
export function selectStoreExecutionFinished(
  state: Pick<ExecutionState, "status">,
): boolean {
  return state.status === "completed" || state.status === "failed";
}

/**
 * store 가 담은 실행이 취소됐는지. 서버는 턴을 커밋한 뒤 입력 대기 · 재개 이벤트를 보내므로 그 직후 취소되면
 * 그 이벤트나 먼저 읽은 조회 응답이 취소보다 늦게 올 수 있다. 취소는 되돌릴 수 없는 종결이라 이 값이 참이면
 * 화면을 다시 대기 · 실행 중으로 바꾸지 않는다(CLE-T-DCD3PH).
 */
export function selectStoreExecutionCancelled(
  state: Pick<ExecutionState, "executionId" | "cancelledExecutionId">,
): boolean {
  return (
    state.cancelledExecutionId !== null &&
    state.cancelledExecutionId === state.executionId
  );
}

/**
 * 실패한 실행에서 마지막 턴 재시도 턴이 끝나기를 기다리는 중인지(`pendingLastTurnRetry`).
 * REST 폴링 대체 경로는 store 가 끝난 실행이어도 이 값이 참이면 계속 받는다(CLE-T-GKVH1B).
 */
export function selectAwaitingLastTurnRetry(
  state: Pick<ExecutionState, "status" | "pendingLastTurnRetry">,
): boolean {
  return state.status === "failed" && state.pendingLastTurnRetry !== null;
}

/**
 * REST 폴링 대체 경로가 계속 받아야 하는지. 끝나지 않은 실행이거나, 끝난 실행이어도 마지막 턴
 * 재시도 턴을 기다리는 중이면 참이다. 폴링 훅의 활성 판정과 응답 처리가 이 한 곳을 쓴다.
 */
export function selectShouldPoll(
  state: Pick<ExecutionState, "status" | "pendingLastTurnRetry">,
): boolean {
  return (
    !selectStoreExecutionFinished(state) || selectAwaitingLastTurnRetry(state)
  );
}

/**
 * `waitingInteractionType === 'ai_form_render'` 인 경우 활성 form 의 toolCallId
 * 를 반환하는 파생 selector. 단일 정의를 유지하여 shape 변경 시 한 곳만 수정하면 된다.
 *
 * `page.tsx` 와 `run-results-drawer.tsx` 두 곳에서 동일 로직이 중복되던 것을
 * 통일 (spec/conventions/conversation-thread.md §9.7.1 단일 진실 원칙).
 *
 * 사용 예: `useExecutionStore(selectPendingFormToolCallId)`
 */
export function selectPendingFormToolCallId(
  state: Pick<
    ReturnType<typeof useExecutionStore.getState>,
    "waitingInteractionType" | "waitingConversationConfig"
  >,
): string | null {
  if (state.waitingInteractionType !== "ai_form_render") return null;
  return (
    (
      state.waitingConversationConfig as
        | { pendingFormToolCall?: { toolCallId?: string } | null }
        | null
    )?.pendingFormToolCall?.toolCallId ?? null
  );
}
