import type { ConversationItem } from "@/lib/stores/execution-store";
import type { RagSource, TurnRagDelta } from "./rag-types";
import { tryParseJson } from "@/lib/utils/parse-json";
import {
  attachPresentations,
  isLastTurnOpen,
  isOwnAnswer,
  matchTurnRecords,
  turnsOfMessages,
} from "./node-turns";

/**
 * `ConversationTurn` wire shape carried inside `EXECUTION_WAITING_FOR_INPUT`
 * payload's `conversationThread.turns`. Mirrors
 * spec/conventions/conversation-thread.md §1.2 ConversationTurn (the
 * authoritative spec) and §1.1 ConversationTurnSource for the `source` enum.
 *
 * Frontend uses this as the **1차 데이터 소스** for the conversation Preview
 * tab (spec §9.3) — emit messages (`ai_message.messages[]`) are reserved for
 * the LLM debug panels (Request / Response / LLM Usage).
 */
export type ConversationTurnSource =
  | "ai_user"
  | "ai_assistant"
  | "ai_tool"
  | "presentation_user"
  | "system"
  | "system_error"
  | "rag";

/**
 * `data` payload shape for `source: 'system_error'` turns — the inline error
 * marker that appears in the conversation thread when an AI Agent multi-turn
 * node ends with `output.error` set.
 *
 * SoT: spec/conventions/conversation-thread.md §1.2 `data?` 행 비고.
 * `code` / `message` / `retryable` / `retryAfterSec` mirror
 * `output.error.{code, message, details.retryable, details.retryAfterSec}`
 * (the host node's `output.error` is the single source of truth).
 */
export interface SystemErrorTurnData {
  code: string;
  message: string;
  retryable: boolean;
  retryAfterSec?: number;
  nodeId: string;
  nodeLabel: string;
  /**
   * The `NodeExecution.id` (row primary key) of the failed turn. Required
   * by `execution.retry_last_turn` to spawn a new NodeExecution from the
   * persisted `_retryState`. Optional in history view payloads where the
   * row id may not be available — UI suppresses the retry button.
   *
   * SoT: spec/conventions/conversation-thread.md §1.2 `data?` 비고 +
   * spec/5-system/6-websocket-protocol.md §4.2 retry_last_turn payload.
   */
  nodeExecutionId?: string;
  /**
   * 에러가 난 노드 실행 행의 ID. 재시도를 받지 않는 노드에도 있다. 같은 노드의 다른 행을 골랐는지 가릴 때 쓰고 재시도
   * 명령에는 쓰지 않는다. 노드의 완료 · 실패 이벤트로 만든 에러 줄에만 있다.
   */
  rowId?: string;
}

export interface ConversationTurn {
  seq: number;
  nodeId: string;
  nodeLabel: string;
  nodeType: string;
  source: ConversationTurnSource;
  text: string;
  data?: Record<string, unknown>;
  toolCalls?: Array<{ id?: string; name?: string; arguments?: string }>;
  toolCallId?: string;
  timestamp?: string;
  /**
   * Optional structured interaction type carried by `presentation_user`
   * turns. Backend may eventually populate this directly from the
   * presentation node's `output.interaction.type`. When absent, the
   * frontend falls back to `inferInteractionTypeFromData` so changes to
   * how backend reports this field stay non-breaking.
   */
  interactionType?: "button_click" | "form_submitted" | "button_continue";
  /**
   * `source === 'ai_assistant'` 한정. AI Agent 가 `render_*` 표현 도구
   * (spec/4-nodes/3-ai/1-ai-agent.md §4.1) 로 emit 한 표·차트·캐러셀·템플릿·폼
   * 페이로드. top-level 독립 필드 (`data?` 와 별개).
   */
  presentations?: PresentationPayload[];
}

/**
 * spec/4-nodes/3-ai/1-ai-agent.md §7.10 — single source of truth for the
 * payload shape emitted by the `render_*` tool family.
 */
export type PresentationType =
  | "table"
  | "chart"
  | "carousel"
  | "template"
  | "form";

export interface PresentationPayloadTruncation {
  itemsTruncated?: boolean;
  rowsTruncated?: boolean;
  itemsTotalCount?: number;
  rowsTotalCount?: number;
}

export interface PresentationPayload {
  type: PresentationType;
  toolCallId: string;
  renderedAt: string;
  payload: Record<string, unknown>;
  truncation?: PresentationPayloadTruncation;
}

/**
 * Infer a `presentation_user` turn's `interaction.type` from the shape of
 * `data` (node-output §4.5):
 *   - `{ buttonId, buttonLabel, url, ... }` → `button_continue` (URL +
 *     buttonId both required so a stray `url` field in a form payload
 *     doesn't mis-classify as a link continue)
 *   - `{ buttonId, buttonLabel, ... }` → `button_click`
 *   - else (data is a flat field map, or missing) → `form_submitted`
 *
 * Used as fallback when `ConversationTurn.interactionType` is not carried
 * on the wire.
 */
export function inferInteractionTypeFromData(
  data: Record<string, unknown> | undefined,
): "button_click" | "form_submitted" | "button_continue" {
  if (!data || typeof data !== "object") return "form_submitted";
  const hasButtonId = "buttonId" in data;
  if (hasButtonId && "url" in data) return "button_continue";
  if (hasButtonId) return "button_click";
  return "form_submitted";
}

/**
 * spec/conventions/conversation-thread.md §9.5 compatibility strip — older
 * persisted data may carry inline marker pairs like
 * `[user-input]label[/user-input]` injected by legacy Template/Form handler
 * code. The marker has been formally banned by §1.6; new emit/storage paths
 * must not produce it. The renderer strips opening and closing tags only
 * (label content is preserved) so the visible body stays clean for both
 * live conversationThread snapshots and historical `output.messages`.
 *
 * **replace-only**: the `/g` flag on this regex would corrupt `lastIndex`
 * across `exec`/`test` calls on the same instance; only use it with
 * `String.prototype.replace`.
 */
const USER_INPUT_MARKER_RE = /\[\/?user-input\]/g;

/**
 * @param s — input string. `undefined` and `""` both return `""`.
 * @returns the input with all `[user-input]` and `[/user-input]` tags
 *   removed. Inner label content is preserved.
 */
export function stripInlineMarkers(s: string | undefined): string {
  if (!s) return "";
  return s.replace(USER_INPUT_MARKER_RE, "");
}

/** 버튼 클릭 · 링크 이동 턴의 글 첫머리. 백엔드 `renderInteractionText` 가 만든다. */
const CLICKED_PREFIX = "clicked: ";
const CONTINUED = "continued";
const CONTINUED_PREFIX = `${CONTINUED}: `;
const USER_INPUT_OPEN = "[user-input]";

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const KNOWN_TEXT_STARTS = [
  escapeRegExp(CLICKED_PREFIX),
  escapeRegExp(CONTINUED_PREFIX),
  `${escapeRegExp(CONTINUED)}$`,
  escapeRegExp(USER_INPUT_OPEN),
  "$",
].join("|");

/**
 * 주입된 `presentation_user` 턴 앞의 출처 접두(`[from <노드 이름>] `). 노드 이름에 `] ` 가 들어갈 수 있어서
 * 접두 뒤에 아는 글 모양이 오는 자리를 먼저 찾고, 없으면 처음 나오는 `] ` 에서 끊는다.
 */
const INJECTED_SOURCE_PREFIXES = [
  new RegExp(String.raw`^\[from (.+?)\] (?=${KNOWN_TEXT_STARTS})`),
  /^\[from (.+?)\] /,
];

/**
 * 주입된 사용자 메시지에 출처 접두가 있으면 앞 노드의 `presentation_user` 턴과 같은 카드 항목의 값으로 바꾼다.
 * 접두가 없으면 `null` 이다(앞 AI 노드에서 사용자가 쓴 글).
 *
 * 저장된 메시지와 `execution.ai_message` 의 메시지에는 턴의 `data` 가 없어 글에서 읽는다. 무엇을 했는지는
 * 사용자 입력 표시(`[user-input]`)를 떼기 전 글의 첫머리로 가린다. 표시를 떼면 폼에 적은 `clicked: …` 와 버튼
 * 클릭을 가릴 수 없다. 폼 값은 한 줄로 이은 글이라 필드별로 나누지 않는다
 * (CLE-EXEC-PREVIEW-RENDER 「주입된 메시지의 표시」).
 */
function parseInjectedPresentation(
  content: string | undefined,
): Pick<ConversationItem, "content" | "presentation"> | null {
  if (!content) return null;
  const match = INJECTED_SOURCE_PREFIXES.map((re) => re.exec(content)).find(
    (m) => m !== null,
  );
  if (!match) return null;

  const nodeLabel = match[1];
  const raw = content.slice(match[0].length);
  const text = stripInlineMarkers(raw);
  if (raw.startsWith(CLICKED_PREFIX)) {
    return {
      content: text,
      presentation: {
        nodeLabel,
        interactionType: "button_click",
        data: { buttonLabel: text.slice(CLICKED_PREFIX.length) },
      },
    };
  }
  if (raw === CONTINUED || raw.startsWith(CONTINUED_PREFIX)) {
    return {
      content: text,
      presentation: {
        nodeLabel,
        interactionType: "button_continue",
        ...(raw !== CONTINUED && {
          data: { url: text.slice(CONTINUED_PREFIX.length) },
        }),
      },
    };
  }
  if (raw === "" || raw.startsWith(USER_INPUT_OPEN)) {
    return {
      content: text,
      presentation: { nodeLabel, interactionType: "form_submitted" },
    };
  }
  return { content: text, presentation: { nodeLabel } };
}

/**
 * spec/conventions/conversation-thread.md §9.8 — content blank 동치성.
 * Assistant 메시지 본문이 시각적으로 비어있는지 판정하는 **단일 결정 함수**.
 *
 * LLM provider 가 tool_use 블록 사이에 빈 text 블록 (`" "`, `"\n"`) 을 같이
 * emit 하면 `result.content` 가 truthy 공백문자가 되는데, ReactMarkdown 으로
 * 렌더하면 사용자 눈에는 빈 버블처럼 보인다. 본 함수는 다음 4가지를 모두
 * 동치 (blank) 로 처리해 LLM provider 마다 다른 빈 content 표현을 흡수한다:
 *
 *   - `null`
 *   - `undefined`
 *   - `""` (빈 문자열)
 *   - `" "`, `"\n"`, `"   \t\n"` 등 whitespace-only 문자열
 *
 * 본 판정의 사용처 (spec §9.8):
 *   1. 그룹 분류 (§9.6): `ai_assistant` 가 tool-call group parent 인지 결정
 *   2. 헤더 라벨 (SelectedItemDetail): "Tool Call" vs "AI Response"
 *   3. placeholder (timeline bubble): `(empty)` 표시 여부
 *
 * Spec 의 "단일 결정 함수" 요구에 따라 본 모듈에서 export 한 단일 정의만
 * UI / 변환 함수가 import 해 사용한다 (다중 정의 금지).
 */
export function isAssistantContentBlank(content: unknown): boolean {
  return typeof content !== "string" || content.trim() === "";
}

/** 화면의 대화를 가진 노드 실행 행. `startedAt` 은 그 대화를 시작한 시각이다(`ownRowOf`). */
export interface OwnRow {
  nodeId: string;
  startedAt?: string;
}

/**
 * 스레드의 턴이나 행이 `ownRow` 가 아닌 다른 노드 실행의 것인지. 같은 노드면 시작한 뒤의 것만 자기 것이다. 노드나 시각을
 * 모르면 자기 것으로 본다(CLE-EXEC-PREVIEW-STORE 「다른 노드 실행의 항목」).
 */
export function belongsToOtherRow(
  { nodeId, timestamp }: { nodeId?: string; timestamp?: string },
  ownRow: OwnRow,
): boolean {
  if (!nodeId) return false;
  if (nodeId !== ownRow.nodeId) return true;
  // 읽을 수 없는 시각은 `NaN` 이라 비교가 거짓이다.
  return Date.parse(timestamp ?? "") < Date.parse(ownRow.startedAt ?? "");
}

/**
 * Convert a `ConversationThread.turns` snapshot (the 1차 데이터 소스 for
 * conversation Preview per spec §9.3) into the inspector's `ConversationItem`
 * timeline shape. Each source maps to a single render kind that
 * `ConversationInspector` already knows how to draw:
 *
 *   - `ai_user` → `{ type: "user" }` chat bubble
 *   - `ai_assistant` → `{ type: "assistant" }` chat bubble
 *   - `ai_tool` → `{ type: "tool" }` tool-call row
 *   - `presentation_user` → `{ type: "presentation" }` grey system card with
 *     structured `presentation` metadata (nodeLabel + interaction kind + data)
 *   - `system` → `{ type: "system" }` centered note row
 *
 * `turnIndex` is allocated only to `ai_user` / `ai_assistant` / `ai_tool`
 * items so both sources show the same turn number; `presentation` and
 * `system` items carry `turnIndex: 0` because they don't participate in
 * AI-Agent turn counting (spec §1.1 — turn counter advances on ai_user only).
 *
 * `ownRow` 를 넘기면 그 행이 만들지 않은 항목에 `isFromOtherRow` 를 단다.
 */
export function threadTurnsToConversationItems(
  turns: ConversationTurn[],
  ownRow?: OwnRow,
): ConversationItem[] {
  if (!Array.isArray(turns) || turns.length === 0) return [];
  const items: ConversationItem[] = [];
  // spec/conventions/conversation-thread.md §1.1 — turn counter advances on
  // `ai_user` source only (presentation_user / system do not contribute).
  // ai_assistant / ai_tool inherit the current counter. Edge case: a thread
  // that starts with ai_assistant before any ai_user (transient mid-execution
  // snapshot) gets turnIndex 1 as a non-zero floor so renderer key paths
  // (`${item.type}-${item.turnIndex}`) stay stable.
  let turnIndex = 0;
  for (const turn of turns) {
    const at = items.length;
    switch (turn.source) {
      case "ai_user": {
        turnIndex++;
        items.push({
          type: "user",
          content: stripInlineMarkers(turn.text),
          turnIndex,
          timestamp: turn.timestamp,
        });
        break;
      }
      case "ai_assistant": {
        const effectiveTurnIndex = turnIndex || 1;
        items.push({
          type: "assistant",
          content: stripInlineMarkers(turn.text),
          turnIndex: effectiveTurnIndex,
          assistantToolCalls: turn.toolCalls?.length
            ? turn.toolCalls.map((tc) => ({
                ...(tc.id ? { id: tc.id } : {}),
                name: tc.name ?? "",
                arguments: tc.arguments,
              }))
            : undefined,
          // spec/4-nodes/3-ai/1-ai-agent.md §7.10 — render_* display-only
          // payloads ride along with the assistant turn so the chat UI can
          // inline-render tables/charts/carousels/templates next to the
          // assistant's text response.
          presentations:
            turn.presentations && turn.presentations.length > 0
              ? turn.presentations
              : undefined,
          timestamp: turn.timestamp,
        });
        break;
      }
      case "ai_tool": {
        const effectiveTurnIndex = turnIndex || 1;
        items.push({
          type: "tool",
          // For tool turns the `text` is usually the tool result body; the
          // toolCallId is the link back to the assistant call that named it.
          // We leave `content` to the renderer (which looks up the tool name
          // from the previous assistant call when available).
          content: turn.text || "",
          turnIndex: effectiveTurnIndex,
          toolCallId: turn.toolCallId,
          toolResult: tryParseJson(turn.text ?? ""),
          timestamp: turn.timestamp,
        });
        break;
      }
      case "presentation_user": {
        // Prefer the wire-level field when backend ships it; otherwise infer
        // from `data` shape (node-output §4.5).
        const interactionType =
          turn.interactionType ?? inferInteractionTypeFromData(turn.data);
        items.push({
          type: "presentation",
          content: stripInlineMarkers(turn.text),
          turnIndex: 0,
          presentation: {
            nodeLabel: turn.nodeLabel,
            nodeType: turn.nodeType,
            interactionType,
            data: turn.data,
          },
          timestamp: turn.timestamp,
        });
        break;
      }
      case "system": {
        items.push({
          type: "system",
          content: stripInlineMarkers(turn.text),
          turnIndex: 0,
          timestamp: turn.timestamp,
        });
        break;
      }
      case "rag": {
        // [대화 스레드](CLE-IX-THREAD) 「`rag`」 — `rag` 는 wire
        // (`conversationThread.turns`, backend enum 5값) 에 실려오지 않는 frontend
        // 합성 source 다. 실제 item 은 `mergeRagRetrievalItems` 가
        // `meta.turnDebug[].ragSources` 에서 만든다
        // ([대화 미리보기](CLE-EXEC-PREVIEW) 「변환 함수 계약」).
        // 본 case 는 `_exhaustive: never` 가 컴파일 타임에 강제하는 방어 분기 —
        // `system_error` 와 동일 구조 ([인터랙션 타입 레지스트리](CLE-IX-TYPES)).
        break;
      }
      case "system_error": {
        // spec/conventions/conversation-thread.md §9.1 + §9.6 — inline error
        // turn rendered as ❌ centered red line with retry action. Not absorbed
        // into tool-call groups (§9.6 rule: system_error stays unclaim).
        // §9.8 isAssistantContentBlank evaluation does not apply.
        const errorData = turn.data as Partial<SystemErrorTurnData> | undefined;
        items.push({
          type: "system_error",
          content: errorData?.message ?? turn.text ?? "",
          turnIndex: 0,
          systemError: errorData
            ? {
                code: errorData.code ?? "UNKNOWN_ERROR",
                message: errorData.message ?? turn.text ?? "",
                retryable: errorData.retryable ?? false,
                retryAfterSec: errorData.retryAfterSec,
                nodeId: errorData.nodeId ?? turn.nodeId,
                nodeLabel: errorData.nodeLabel ?? turn.nodeLabel,
                nodeExecutionId: errorData.nodeExecutionId,
              }
            : {
                code: "UNKNOWN_ERROR",
                message: turn.text ?? "",
                retryable: false,
                nodeId: turn.nodeId,
                nodeLabel: turn.nodeLabel,
              },
          timestamp: turn.timestamp,
        });
        break;
      }
      default: {
        // Unknown source (forward-compat: backend ships a value the frontend
        // hasn't been updated for yet). Skip silently and warn — soft
        // exhaustive check, no runtime crash.
        const _exhaustive: never = turn.source;
        if (typeof console !== "undefined") {
          console.warn(
            "[threadTurnsToConversationItems] unknown ConversationTurnSource:",
            _exhaustive,
          );
        }
      }
    }
    // 턴 하나는 항목을 하나까지만 만든다.
    if (ownRow && items.length > at && belongsToOtherRow(turn, ownRow)) {
      items[at].isFromOtherRow = true;
    }
  }
  return items;
}

interface LlmCallEntry {
  requestPayload?: unknown;
  responsePayload?: unknown;
  durationMs?: number;
  /** ISO8601 — LLM 호출 시작/종료 절대 시각. 어시스턴트 turn 발생 시각 출처.
   *  spec/5-system/6-websocket-protocol.md §4.4 */
  startedAt?: string;
  finishedAt?: string;
}

/** Provider tool execution metadata persisted on each turnDebug entry.
 * The handler builds this in parallel with the LLM-facing tool messages
 * so the UI can render success/error/pending without parsing tool content. */
interface TurnToolCallEntry {
  toolCallId: string;
  name?: string;
  providerKey?: string;
  status: "success" | "error";
  durationMs?: number;
  /** ISO8601 — tool 실행 시작/종료 절대 시각. 영속(history) tool turn 발생 시각 출처. */
  startedAt?: string;
  finishedAt?: string;
  error?: string;
}

interface TurnDebugEntry {
  turnIndex: number;
  /** All LLM calls in this turn (1 without tool calls, 2+ with tool calls) */
  llmCalls?: LlmCallEntry[];
  toolCalls?: TurnToolCallEntry[];
  totalDurationMs?: number;
  /** Legacy: single request/response (backward compat) */
  requestPayload?: unknown;
  responsePayload?: unknown;
  durationMs?: number;
}

/**
 * Origin marker emitted by backend per
 * spec/5-system/6-websocket-protocol.md §4.4.6. `'live'` = produced by the
 * current AI node's handler in this turn. `'injected'` = prepended by
 * ConversationThread injection (an upstream node's turn). Missing → treated
 * as `'live'` for backward compatibility with older payloads and persisted
 * `outputData.messages`.
 */
export type MessageSource = "live" | "injected";

export interface RawMessage {
  role: string;
  content?: string;
  toolCalls?: Array<{ id?: string; name?: string; arguments?: string }>;
  toolCallId?: string;
  source?: MessageSource;
}

interface ToolStatusInfo {
  status: "success" | "error";
  durationMs?: number;
  /** ISO8601 — tool 실행 시작 절대 시각 (영속 turnDebug 출처). */
  startedAt?: string;
  error?: string;
}

interface ConvertOptions {
  /** 노드가 센 턴 번호별 기록. 어느 AI 메시지의 것인지는 {@link matchTurnRecords} 가 정한다. */
  turnRecords?: readonly TurnDebugEntry[];
  /** 마지막 사용자 메시지를 아직 처리하는 중인지({@link isLastTurnOpen}). */
  lastTurnOpen?: boolean;
  toolStatusByCallId?: Map<string, ToolStatusInfo>;
  metaModel?: string;
}

/** 턴 기록의 LLM 호출을 그 호출이 낸 AI 메시지의 자리에 하나씩 놓는다. */
function llmCallsByMessage(
  messages: readonly RawMessage[],
  turnRecords: readonly TurnDebugEntry[],
  lastTurnOpen: boolean,
): Map<number, LlmCallEntry> {
  const callAt = new Map<number, LlmCallEntry>();
  if (turnRecords.length === 0) return callAt;
  const matched = matchTurnRecords(
    turnsOfMessages(messages),
    turnRecords,
    lastTurnOpen,
  );
  for (const { turn, record } of matched) {
    // 옛 기록은 턴마다 호출 하나를 기록에 바로 싣는다.
    const calls = record.llmCalls?.length ? record.llmCalls : [record];
    turn.assistantAt.forEach((at, i) => {
      const call = calls[i];
      if (call) callAt.set(at, call);
    });
  }
  return callAt;
}

/**
 * Convert a raw message array (chat history shape used by both live WS
 * payloads and persisted outputData) into the inspector's ConversationItem
 * shape. Tool messages are linked back to the assistant call that produced
 * them via `toolCallId`, so each tool item knows its name and arguments
 * even though the raw `role: 'tool'` message only carries the result content.
 *
 * **Note**: returned `content` for `user` and `assistant` items has
 * `[user-input]…[/user-input]` markers stripped (spec
 * conversation-thread §9.5 compat). The raw bytes are preserved on
 * `requestPayload` / `responsePayload` so LLM debug panels still see what
 * was actually sent to the model.
 *
 * 주입된 사용자 메시지에 출처 접두(`[from <노드 이름>] `)가 있으면 사용자 말풍선 대신
 * `threadTurnsToConversationItems` 가 `presentation_user` 턴으로 만드는 것과 같은 카드 항목이 된다
 * ({@link parseInjectedPresentation}). 메시지와 항목의 자리는 그대로 하나씩 맞는다.
 */
export function messagesToConversationItems(
  messages: RawMessage[],
  options: ConvertOptions = {},
): ConversationItem[] {
  if (!Array.isArray(messages) || messages.length === 0) return [];

  const { turnRecords, lastTurnOpen, toolStatusByCallId, metaModel } = options;
  const callAt = llmCallsByMessage(
    messages,
    turnRecords ?? [],
    lastTurnOpen ?? false,
  );
  const items: ConversationItem[] = [];
  let currentTurn = 0;
  // Track the most recent assistant tool calls so subsequent tool messages
  // can resolve their name / arguments by toolCallId.
  const callInfoByCallId = new Map<
    string,
    { name: string; arguments?: string; turnIndex: number }
  >();

  for (const [at, msg] of messages.entries()) {
    // spec/5-system/6-websocket-protocol.md §4.4.6 — `source` defaults to
    // `'live'` when absent (older backends / persisted outputData).
    const isInjected = msg.source === "injected";

    if (msg.role === "user") {
      // Only `live` user messages advance the turn counter. Injected user
      // messages (ConversationThread prepended an upstream node's turn) are
      // displayed in the timeline but must NOT shift `currentTurn`.
      if (!isInjected) currentTurn++;
      const presentation = isInjected
        ? parseInjectedPresentation(msg.content)
        : null;
      if (presentation) {
        items.push({
          type: "presentation",
          ...presentation,
          turnIndex: 0,
          isInjected,
        });
        continue;
      }
      items.push({
        type: "user",
        // §9.5 compat — strip legacy `[user-input]…[/user-input]` markers from
        // the visible body. Raw payload (requestPayload/responsePayload) is
        // unaffected — debug panels still see what was actually sent to LLM.
        content: stripInlineMarkers(msg.content),
        turnIndex: currentTurn || 1,
        isInjected,
      });
      continue;
    }

    if (msg.role === "assistant") {
      // For injected assistant messages (other AI Agent's turn prepended via
      // thread injection), keep the current turn so they group with whatever
      // injected user messages preceded them. They have no call record: the
      // current node's `llmCalls[]` only covers live assistant calls.
      const turn = currentTurn || 1;
      const callDebug = callAt.get(at);

      const resp = callDebug?.responsePayload as
        | Record<string, unknown>
        | undefined;
      const usage = resp?.usage as Record<string, unknown> | undefined;

      const respToolCalls = resp?.toolCalls as
        | Array<{ id?: string; name?: string; arguments?: string }>
        | undefined;
      const rawToolCalls = respToolCalls ?? msg.toolCalls;
      const toolCalls = rawToolCalls?.map((tc) => ({
        ...(tc.id ? { id: tc.id } : {}),
        name: tc.name ?? "",
        arguments: tc.arguments,
      }));

      // Remember each tool call so the next tool message can resolve its name.
      if (rawToolCalls) {
        for (const tc of rawToolCalls) {
          if (!tc.id) continue;
          callInfoByCallId.set(tc.id, {
            name: tc.name ?? "",
            arguments: tc.arguments,
            turnIndex: turn,
          });
        }
      }

      items.push({
        type: "assistant",
        content: stripInlineMarkers(msg.content),
        turnIndex: turn,
        isInjected,
        assistantToolCalls: toolCalls?.length ? toolCalls : undefined,
        requestPayload: callDebug?.requestPayload,
        responsePayload: callDebug?.responsePayload,
        durationMs: callDebug?.durationMs,
        // spec/conventions/conversation-thread.md §9.12 — 어시스턴트 발생
        // 절대 시각은 해당 LLM 호출의 startedAt (tool-call 만 있는 응답 포함).
        timestamp: callDebug?.startedAt,
        metadata: {
          model: (resp?.model as string) ?? metaModel,
          inputTokens: (usage?.inputTokens as number) ?? undefined,
          outputTokens: (usage?.outputTokens as number) ?? undefined,
        },
      });
      continue;
    }

    if (msg.role === "tool") {
      const callId = msg.toolCallId;
      const info = callId ? callInfoByCallId.get(callId) : undefined;
      const status = callId ? toolStatusByCallId?.get(callId) : undefined;

      const item: ConversationItem = {
        type: "tool",
        content: info?.name ?? "(unknown tool)",
        turnIndex: info?.turnIndex ?? (currentTurn || 1),
        isInjected,
        toolCallId: callId,
        toolArgs: info?.arguments ? tryParseJson(info.arguments) : undefined,
        toolResult: tryParseJson(msg.content),
      };
      if (status) {
        item.toolStatus = status.status;
        if (status.durationMs !== undefined) item.durationMs = status.durationMs;
        // §9.12 — 영속(history) tool 발생 시각은 turnDebug 의 startedAt.
        if (status.startedAt !== undefined) item.timestamp = status.startedAt;
        if (status.error !== undefined) item.error = status.error;
      }
      items.push(item);
      continue;
    }
    // system messages and unknown roles are skipped.
  }

  return items;
}

/**
 * Build a `toolCallId` → status map from `meta.turnDebug[].toolCalls`. Used
 * by parseHistoryMessages and by the live event handler so success/error
 * decoration is the same for both code paths.
 */
function toolStatusMapFromDebug(
  debugHistory: TurnDebugEntry[],
): Map<string, ToolStatusInfo> {
  const map = new Map<string, ToolStatusInfo>();
  for (const turn of debugHistory) {
    for (const tc of turn.toolCalls ?? []) {
      if (!tc.toolCallId) continue;
      map.set(tc.toolCallId, {
        status: tc.status,
        durationMs: tc.durationMs,
        startedAt: tc.startedAt,
        error: tc.error,
      });
    }
  }
  return map;
}

/**
 * Extract a `toolCallId` → status snapshot from a list of ConversationItems.
 * Used by the WS handler so when an `ai_message` snapshot replaces the
 * timeline, in-flight `tool_call_completed` info (success / error / duration
 * / error message) survives the replacement instead of reverting to undefined.
 * Pending items are intentionally not preserved — the snapshot's
 * meta.turnDebug.toolCalls would already carry the authoritative status.
 */
export function toolStatusMapFromItems(
  items: ConversationItem[],
): Map<string, ToolStatusInfo> {
  const map = new Map<string, ToolStatusInfo>();
  for (const item of items) {
    if (item.type !== "tool" || !item.toolCallId) continue;
    if (item.toolStatus !== "success" && item.toolStatus !== "error") continue;
    map.set(item.toolCallId, {
      status: item.toolStatus,
      durationMs: item.durationMs,
      // §9.12 — carry tool 발생 시각도 보존. 없으면 ai_message 스냅샷 REPLACE 시
      // messagesToConversationItems 가 tool item 을 재생성할 때 timestamp 가
      // 유실된다 (toolStatusMapFromDebug 영속 경로와 대칭 유지).
      startedAt: item.timestamp,
      error: item.error,
    });
  }
  return map;
}

/** 저장된 노드 출력에서 대화 메시지와 그 주변 값이 있는 자리를 읽는다. */
export function readStoredOutput(outputData: unknown): {
  raw: Record<string, unknown> | null;
  wrapper: Record<string, unknown> | null;
  resultNode: Record<string, unknown> | undefined;
  messages: RawMessage[] | undefined;
} {
  const raw = outputData as Record<string, unknown> | null;
  // Support the current unified wrapper, the Stage-5 LLM `result` wrapper
  // (messages live at `output.result.messages`), and the legacy flat shape.
  const wrapper =
    raw &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    "config" in raw &&
    "output" in raw
      ? (raw.output as Record<string, unknown> | null)
      : raw;
  const resultNode =
    wrapper && typeof wrapper === "object"
      ? (wrapper.result as Record<string, unknown> | undefined)
      : undefined;
  // Prefer the post-Stage-5 `output.result.messages`; fall back to the
  // legacy flat `output.messages`.
  const messages =
    (resultNode?.messages as RawMessage[] | undefined) ??
    (wrapper?.messages as RawMessage[] | undefined);
  return { raw, wrapper, resultNode, messages };
}

/**
 * Parse conversation messages from a completed AI Agent node's outputData.
 * Maps user / assistant / tool messages to ConversationItem format and
 * attaches per-LLM-call debug data + per-tool status from `meta.turnDebug`.
 *
 * When function calling occurs, a single turn produces multiple assistant
 * messages (one with tool calls, one with the final response) and one or
 * more tool messages between them. Each assistant message is matched to
 * the corresponding LLM call entry; each tool message is linked to the
 * assistant call that produced it via toolCallId.
 */
export function parseHistoryMessages(
  outputData: unknown,
): ConversationItem[] {
  // Debug trace moved from `output._turnDebugHistory` to `meta.turnDebug` — check both.
  const { raw, wrapper, resultNode, messages } = readStoredOutput(outputData);
  if (!messages) return [];

  // Turn records from persisted history. New shape lives under
  // `meta.turnDebug`; legacy under `output._turnDebugHistory`.
  const topMeta =
    raw &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    "meta" in raw
      ? (raw.meta as Record<string, unknown> | undefined)
      : undefined;
  const debugHistory = ((topMeta?.turnDebug as TurnDebugEntry[] | undefined) ??
    (wrapper?._turnDebugHistory as TurnDebugEntry[] | undefined) ??
    []) as TurnDebugEntry[];
  const toolStatusByCallId = toolStatusMapFromDebug(debugHistory);

  const meta =
    topMeta ??
    (wrapper?.metadata as Record<string, unknown> | undefined);
  const metaModel = (meta?.model as string | undefined) ?? undefined;

  // The execution-history page only reads NodeExecution.outputData (no live
  // thread snapshot), so the render_* payloads the backend echoes under
  // `output.result.presentations` are attached to the messages here. That makes
  // AssistantPresentationsBlock render the same inline preview the chat
  // surface shows.
  const items = attachPresentations(
    messagesToConversationItems(messages, {
      turnRecords: debugHistory,
      lastTurnOpen: isLastTurnOpen(raw),
      toolStatusByCallId,
      metaModel,
    }),
    (resultNode?.presentations as PresentationPayload[] | undefined) ?? [],
    "first",
  );

  // spec/conventions/conversation-thread.md §9.10 CT-S9 + data-hydration-
  // surfaces §1 — `output.error` 가 set 된 multi-turn 종결 노드의 history
  // view 에서 thread 마지막에 `system_error` ConversationItem 을 합성. live
  // view (use-execution-events.ts handleNodeFailed/Completed) 와 동일한
  // marker 가 새로고침 후에도 복원되도록 한다 (OQ3 결정).
  const errorObj =
    wrapper && typeof wrapper === "object"
      ? (wrapper.error as Record<string, unknown> | undefined)
      : undefined;
  if (
    errorObj &&
    typeof errorObj.code === "string" &&
    typeof errorObj.message === "string"
  ) {
    const details = errorObj.details as Record<string, unknown> | undefined;
    const retryable =
      typeof details?.retryable === "boolean" ? details.retryable : false;
    const retryAfterSec =
      typeof details?.retryAfterSec === "number"
        ? details.retryAfterSec
        : undefined;
    items.push({
      type: "system_error",
      content: errorObj.message,
      turnIndex: 0,
      systemError: {
        code: errorObj.code,
        message: errorObj.message,
        retryable,
        retryAfterSec,
        // history view 는 caller-provided node context 가 없으므로 빈 문자열
        // 로 둔다. UI 는 chip 에 `<nodeLabel> · <code>` (nodeLabel 빈 경우
        // `<code>` 단독) 으로 fallback 렌더 — §9.1 매핑표.
        nodeId: "",
        nodeLabel: "",
      },
    });
  }

  return items;
}

/**
 * `waiting_for_input.conversationThread.turns` snapshot 을 store 에 적용할 때
 * 사라지는 **live timeline 항목** 을 보존한다. spec/conventions/conversation-
 * thread.md §1.1 — `includeToolTurns: false` (default) 이면 `ai_tool` 턴과
 * tool 호출만 있는 intermediate `ai_assistant` 턴이 thread 에 push 되지 않는다.
 * thread 가 LLM context 효율을 위해 lean 한 것은 의도된 설계이지만, 이를
 * 그대로 UI timeline 의 1차 소스로 쓰면 직전 `ai_message` snapshot 으로 그렸던
 * 🔧 tool row 와 🤖 + ToolCallBadge intermediate assistant row 가 통째로
 * 사라져 사용자가 도구 호출 사실을 잃는다 (PR #206 이후 발견된 회귀).
 *
 * 본 헬퍼는 thread 기반 신규 items 에서 누락된 다음 두 종류의 prev 항목을
 * 같은 턴에 끼워넣는다:
 *
 *   1. `type: "tool"` 이고 `toolCallId` 가 thread items 의 동일 id 와
 *      겹치지 않는 항목 (실행 시간 동안 `tool_call_started`/`_completed` 가
 *      `upsertToolItem` 으로 store 에 누적시킨 row).
 *   2. `type: "assistant"` + `assistantToolCalls?.length > 0` 이고 그 안의
 *      어느 toolCall id 도 thread items 의 tool/assistant 에 등장하지 않는
 *      항목 (intermediate "🤖 + ToolCallBadge" row).
 *
 * 삽입 위치는 그 도구를 부른 최종 답 직전이다(`insertionIndex`). orphan 들 간
 * 상대 순서는 prev 의 순서를 유지한다.
 *
 * `prev` 는 노드 실행 하나의 메시지에서 만든 목록이라 턴 번호가 1 부터 시작하고
 * thread 의 번호는 실행 전체에서 센다. 그래서 두 목록에서 같은 답을 찾아 그 차이만큼
 * `prev` 의 번호를 옮긴다. `prevIsOtherRow` 는 `prev` 가 지금 대기하는 행이 아닌 다른
 * 노드 실행의 대화라는 뜻이고 거기서 가져온 항목에 `isFromOtherRow` 를 단다.
 *
 * 비고: 신규 thread items 가 같은 toolCallId 를 이미 가지고 있으면
 * (`includeToolTurns: true` 인 워크플로) merge 는 no-op 으로 작동한다.
 */
export function mergeOrphanToolItems(
  threadItems: ConversationItem[],
  prev: ConversationItem[],
  { prevIsOtherRow = false }: { prevIsOtherRow?: boolean } = {},
): ConversationItem[] {
  if (prev.length === 0) return threadItems;
  const shift = turnShift(threadItems, prev, prevIsOtherRow);
  const orphans = collectOrphans(threadItems, prev, (item) => ({
    ...item,
    turnIndex: item.turnIndex + shift,
    ...(prevIsOtherRow ? { isFromOtherRow: true } : {}),
  }));
  if (orphans.length === 0) return threadItems;

  const result = [...threadItems];
  for (const orphan of orphans) {
    result.splice(insertionIndex(result, orphan), 0, orphan.item);
  }
  return result;
}

/** thread 에 없어서 옮겨 넣을 `prev` 의 항목 */
interface Orphan {
  /** thread 의 턴 번호와 행 표시를 단 항목 */
  item: ConversationItem;
  /** `prev` 에서 이 항목 뒤에 처음 나오는 최종 답의 글 */
  answer: string | undefined;
}

/** `prev` 에서 thread 에 없는 도구 행과 도구만 부른 AI 메시지를 순서대로 모은다. */
function collectOrphans(
  threadItems: readonly ConversationItem[],
  prev: readonly ConversationItem[],
  moveToThread: (item: ConversationItem) => ConversationItem,
): Orphan[] {
  // Collect dedup keys from `threadItems`:
  //   - `knownToolCallIds`: toolCallIds appearing on thread tool items or on
  //     thread assistantToolCalls[].id (id is dropped by the converter for
  //     forward-compat, so this set is usually populated only from tool items).
  //   - `turnsWithIntermediateAssistant`: turns (`turnKey`) where the thread
  //     already carries an assistant with toolCalls. With `includeToolTurns:
  //     true` (spec §1.1) thread enumerates all intermediate assistants
  //     itself; merging the same turn's prev intermediate assistant would
  //     double-render the row.
  const knownToolCallIds = new Set<string>();
  const turnsWithIntermediateAssistant = new Set<string>();
  for (const it of threadItems) {
    if (it.type === "tool" && it.toolCallId) {
      knownToolCallIds.add(it.toolCallId);
      continue;
    }
    if (it.type === "assistant" && it.assistantToolCalls?.length) {
      // 호출이 있다고 결과 행도 있는 것은 아니다. thread 는 `render_*` 의 결과를 쌓지 않는다.
      turnsWithIntermediateAssistant.add(turnKey(it));
    }
  }

  const orphans: Orphan[] = [];
  let answer: string | undefined;
  for (const before of [...prev].reverse()) {
    if (isFinalAnswer(before)) {
      answer = before.content;
      continue;
    }
    const item = moveToThread(before);
    if (item.type === "tool") {
      if (item.toolCallId && !knownToolCallIds.has(item.toolCallId)) {
        orphans.push({ item, answer });
      }
      continue;
    }
    if (item.type === "assistant" && item.assistantToolCalls?.length) {
      // intermediate assistant: skip when the thread itself already enumerates
      // intermediate assistants in this turn (includeToolTurns: true).
      if (turnsWithIntermediateAssistant.has(turnKey(item))) continue;
      // Heuristic: treat blank/whitespace content as the canonical
      // "tool-call only" shape. Covering the common LLM provider behaviour
      // (no/blank text alongside tool_use) is acceptable; explicit thinking text alongside tools is
      // rare and stays on the messages-snapshot view in the debug tabs.
      const blank =
        typeof item.content !== "string" || item.content.trim() === "";
      if (blank) orphans.push({ item, answer });
    }
  }
  return orphans.reverse();
}

/**
 * 도구 행을 넣을 자리. 같은 턴에서 그 도구를 부른 최종 답 앞이다. 노드 실행 둘이 턴 번호를 나눠 쓸 수 있어 글이 같은 답을
 * 먼저 찾고 없으면 그 턴의 첫 최종 답을 쓴다. 아직 최종 답이 없으면 그 턴의 끝이고 턴의 항목도 없으면 목록의 끝이다.
 */
function insertionIndex(
  items: readonly ConversationItem[],
  { item, answer }: Orphan,
): number {
  const turn = turnKey(item);
  const isItsAnswer = (it: ConversationItem) =>
    turnKey(it) === turn && isFinalAnswer(it);
  const sameAnswer = items.findIndex(
    (it) => isItsAnswer(it) && it.content === answer,
  );
  if (sameAnswer !== -1) return sameAnswer;
  const firstAnswer = items.findIndex(isItsAnswer);
  if (firstAnswer !== -1) return firstAnswer;
  const last = items.findLastIndex((it) => turnKey(it) === turn);
  return last === -1 ? items.length : last + 1;
}

/** 턴의 최종 답인지. 글이 있고 도구를 부르지 않은 AI 메시지다. */
function isFinalAnswer(item: ConversationItem): boolean {
  return (
    item.type === "assistant" &&
    !item.assistantToolCalls?.length &&
    typeof item.content === "string" &&
    item.content.trim() !== ""
  );
}

/** 화면의 턴을 가르는 키. 앞 노드가 넘긴 메시지에 답하면 두 노드 실행이 한 번호를 나눠 쓴다. */
function turnKey(item: ConversationItem): string {
  return `${item.isFromOtherRow ? "other" : "own"}:${item.turnIndex}`;
}

/**
 * `prev` 의 턴 번호를 thread 의 번호로 옮길 때 더할 값. `prev` 의 마지막 최종 답과 글이 같은 답을 thread 의 뒤에서부터
 * 찾는다. 글이 같은 답이 없으면 thread 의 마지막 최종 답을 짝으로 보고 답이 아예 없으면 옮기지 않는다.
 */
function turnShift(
  threadItems: readonly ConversationItem[],
  prev: readonly ConversationItem[],
  prevIsOtherRow: boolean,
): number {
  const last = prev.findLast(isFinalAnswer);
  if (!last) return 0;
  const lastIsOtherRow = prevIsOtherRow || !!last.isFromOtherRow;
  const answers = threadItems.filter(
    (it) => isFinalAnswer(it) && !!it.isFromOtherRow === lastIsOtherRow,
  );
  const same =
    answers.findLast((it) => it.content === last.content) ?? answers.at(-1);
  return same ? same.turnIndex - last.turnIndex : 0;
}

/**
 * spec/conventions/conversation-thread.md §9.6 — tool-call 그룹 분류의
 * **단일 결정 함수** (SoT). conversation Preview (`SummaryView`) 와 좌측
 * 실행 트리 timeline (`ResultTimeline`) 양 surface 가 동일 결과를 사용해
 * 시각 일관성을 유지한다 (Inv-5, §9.9).
 *
 * 본 함수는 `items` 를 순회하며 다음을 도출:
 *
 *   1. 각 **blank intermediate assistant** (parent 분류 조건 — §9.6 의 세
 *      조건) 가 후행 unclaimed tool 가운데 자기가 부른 것을 claim.
 *   2. `claimedToolIndices`: 자식으로 흡수된 tool 인덱스 집합 — 표준 위치
 *      에서 standalone 렌더를 skip 해야 하는 대상.
 *   3. `childrenByParent`: parent 인덱스 → 자식 tool 인덱스 배열 — parent
 *      렌더 시 nested children 영역에서 표시할 tool 인덱스 순서.
 *
 * 매칭은 호출 `id` 와 도구 행의 `toolCallId` 로 한다. thread 는 `render_*` 의 결과를
 * 쌓지 않으므로 개수만 세면 다음 라운드의 도구를 가져온다. 어느 한쪽에 id 가 없는 옛
 * 기록은 `assistantToolCalls.length` 개까지 순서대로 claim 한다. 어느 쪽이든 사이에 낀
 * AI 메시지가 부른 도구는 가져오지 않는다.
 *
 * 적용 예 (spec §9.6 의 "적용 surface" 표):
 *
 *   - SummaryView: chip 형 parent + indented children container (full chat bubble)
 *   - ResultTimeline: 한 줄 parent row + 좌측 vertical line + indented child rows
 *
 * 두 surface 가 시각 form 은 달라도 본 함수의 결과 (그룹 구성·자식 수·
 * claim 결과) 는 동일하다 — Inv-5.
 */
export function groupToolCallItems(items: ConversationItem[]): {
  claimedToolIndices: Set<number>;
  childrenByParent: Map<number, number[]>;
} {
  const claimedToolIndices = new Set<number>();
  const childrenByParent = new Map<number, number[]>();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (
      it.type !== "assistant" ||
      !it.assistantToolCalls?.length ||
      !isAssistantContentBlank(it.content)
    ) {
      continue;
    }
    const needed = it.assistantToolCalls.length;
    const ids = it.assistantToolCalls.map((tc) => tc.id);
    const children: number[] = [];
    /** 사이에 낀 AI 메시지가 부른 도구. 결과는 부른 메시지 바로 뒤에 오므로 그쪽 것이다 */
    const calledLater = new Set<string | undefined>();
    let j = i + 1;
    while (j < items.length && children.length < needed) {
      const next = items[j];
      next.assistantToolCalls?.forEach((tc) => calledLater.add(tc.id));
      const isOwnCall =
        !next.toolCallId ||
        (!calledLater.has(next.toolCallId) &&
          (ids.includes(undefined) || ids.includes(next.toolCallId)));
      if (next.type === "tool" && isOwnCall && !claimedToolIndices.has(j)) {
        children.push(j);
        claimedToolIndices.add(j);
      }
      j++;
    }
    childrenByParent.set(i, children);
  }
  return { claimedToolIndices, childrenByParent };
}

/**
 * 그 턴에 지식 저장소 도구(`kb_*`) 호출이 가져온 청크를 턴 단위로 모아 🔎 `rag`
 * 행으로 timeline 에 끼워 넣는다 ([대화 미리보기](CLE-EXEC-PREVIEW) 「출처별 시각
 * 매핑」, [대화 스레드](CLE-IX-THREAD) 「`rag`」). 엔진은 LLM 호출 전에 KB 를 미리
 * 검색하지 않는다([RAG 검색](CLE-KB-SEARCH)). 그래서 같은 호출이 🔧 `tool` 행으로도
 * 보인다. 도구 행은 호출 하나와 그 결과이고, `rag` 행은 그 턴에 모인 청크를
 * `chunkId` 중복 없이 보여 준다.
 *
 * `mergeOrphanToolItems` 와 같은 **후처리 병합** 계열이다 — 대화 turn 을 만들지
 * 않고 보조 관찰성 레인(「데이터 소스」)의 행만 추가하므로 「변환 함수 계약」 의
 * 1차 변환 등가성 정의 양변에 들어가지 않는다. 대신 **Inv-9** 가 References 탭·📚
 * chip 과의 `sources[]` 동일성을 규정하며, 그래서 호출자는 `turnRefIndex` 와
 * **동일 소스**(`ragDeltasByShownTurn` 으로 화면의 턴 번호에 맞춘 기록) 를 넘겨야 한다.
 *
 * 삽입 위치는 같은 `turnIndex` 에서 이 노드 실행이 만든 **첫 답 앞**이다. 행은 그 턴 전체의 청크
 * 모음이라 턴 머리에 두고, 시각도 그 assistant 항목의 시각(턴 기준 시각)을 그대로
 * 쓴다. 실제 검색은 그 뒤 도구 호출에서 일어나고 호출마다의 시각은 🔧 도구 행에
 * 있다(「요소별 시각과 소요 시간」). 이 노드 실행이 만든 답이 없는 턴에는 붙이지
 * 않는다(`isOwnAnswer`): thread 는 execution 스코프지만 `meta` 는 노드 스코프라
 * 스코프가 다르다 (「UI 불변량」 · CT-S20).
 *
 * `ragSources` 가 비어있으면(검색했으나 결과 0건) 행을 만들지 않는다 — 표시할
 * 청크가 없어 chip·행 모두 무의미하고, 결측 허용 규칙과도 정합 (CT-S19).
 *
 * 그 턴에서 이 노드 실행이 만든 답에는 `metadata.ragChunks` 에 그 턴의 청크 수를 채운다.
 * 실행 결과 드로어의 AI 응답 행이 이 값으로 `📚 N` 을 그린다
 * ([실행 결과 드로어](CLE-EXEC-RUN-DRAWER) 「AI 응답」). 🔎 행 · 📚 칩과 같은
 * `ragSources` 를 세므로 Inv-9 가 그대로 지켜진다. 입력 항목은 바꾸지 않고 새 객체를 만든다.
 */
export function mergeRagRetrievalItems(
  items: ConversationItem[],
  ragDeltas: TurnRagDelta[],
): ConversationItem[] {
  const byTurn = new Map<number, RagSource[]>();
  for (const d of ragDeltas) {
    if (d.ragSources.length > 0) byTurn.set(d.turnIndex, d.ragSources);
  }
  if (byTurn.size === 0) return items;

  const out: ConversationItem[] = [];
  const inserted = new Set<number>();
  for (const item of items) {
    const turnSources = isOwnAnswer(item)
      ? byTurn.get(item.turnIndex)
      : undefined;
    if (turnSources && !inserted.has(item.turnIndex)) {
      inserted.add(item.turnIndex);
      out.push({
        type: "rag",
        content: "",
        turnIndex: item.turnIndex,
        rag: { sources: turnSources },
        timestamp: item.timestamp,
      });
    }
    out.push(
      turnSources
        ? {
            ...item,
            metadata: { ...item.metadata, ragChunks: turnSources.length },
          }
        : item,
    );
  }
  return out;
}
