// conversation 렌더 규약 (필수). SoT: spec/conventions/conversation-thread §9.4·§9.5,
// spec/7-channel-web-chat/1-widget-app §2.
// - 1차 소스 = waiting_for_input.conversationThread.turns snapshot (ai_message.messages[] raw 직접 노출 금지).
// - 표시 전 [user-input]…[/user-input] 마커 strip.
// - turn.source(백엔드 5값)→말풍선 role 축약: presentation_user·ai_user→user, 그 외→assistant (roleOf).
//   명시 turn.role 이 있으면 그것이 우선(라이브 dispatch·구형 fixture 호환).

import { serverTime } from "./eia-events";
import type { ConversationThread, ConversationTurn, TurnSource } from "./eia-types";

const USER_INPUT_MARKER = /\[\/?user-input\]/g;

/** LLM-facing prompt-injection 방어 마커를 표시용으로 제거. */
export function stripUserInputMarkers(text: string): string {
  return text.replace(USER_INPUT_MARKER, "");
}

export interface DisplayMessage {
  /** 'user' = 사용자 발화, 'assistant' = 봇. */
  role: "user" | "assistant";
  text: string;
  nodeLabel?: string;
  /** source 마커 — 누락 시 'live' 폴백(conversation-thread §4.4.6). */
  source: TurnSource;
  /** inline presentation 페이로드(carousel/table/chart/template). */
  presentations?: Array<Record<string, unknown>>;
  /** 메시지를 낸 노드. 낙관적 말풍선에는 없다. */
  nodeId?: string;
  /** 서버 시각(epoch ms). 스레드 항목은 쌓은 시각, 이벤트는 낸 시각이다. 낙관적 말풍선에는 없다. */
  at?: number;
  /** 표시 노드의 결과(`execution.message`). 대화 스레드에 없는 메시지라 합칠 때 따로 다룬다(`message-order`). */
  displayOnly?: true;
}

/**
 * 사용자 발화로 취급하는 백엔드 `ConversationTurnSource`(WS §4.4.5 / conversation-thread §1.1):
 * form/carousel 등 presentation 제출(`presentation_user`)과 AI 대화의 사용자 turn(`ai_user`).
 * 그 외(`ai_assistant`/`ai_tool`/`system`, 또는 미상)는 assistant 측으로 본다. (명시 `role` 이 있으면
 * roleOf 가 이 매핑보다 우선하므로, wire 에 존재하지 않는 리터럴을 방어적으로 넣지 않는다.)
 */
const USER_TURN_SOURCES = new Set<TurnSource>(["presentation_user", "ai_user"]);

/**
 * turn → 말풍선 role. 명시 `role`(라이브 dispatch·구형 fixture) 이 있으면 우선하고, 없으면 wire
 * `source`(백엔드 5값)를 user/assistant 로 축약한다 — 새로고침 복원 thread 는 `role` 없이
 * source 만 실려 오므로(EIA getStatus / SSE waiting) 이 매핑이 없으면 전부 assistant 로 렌더된다.
 * 매핑 SoT: spec/7-channel-web-chat/1-widget-app §2.
 */
function roleOf(turn: ConversationTurn): "user" | "assistant" {
  if (turn.role) return turn.role;
  if (turn.source && USER_TURN_SOURCES.has(turn.source)) return "user";
  return "assistant";
}

/**
 * 앞 노드가 이미 받은 고객 메시지를 다음 노드가 사용자 프롬프트로 넘겨받아 다시 쌓은 항목인지.
 *
 * 단일 턴 AI 에이전트는 프롬프트를 `ai_user` 로 쌓는다. 프롬프트가 고객 메시지면 같은 말이 스레드에 두 번 있고,
 * SOP 에이전트가 범위 밖 메시지를 모아 넘기면 줄바꿈으로 이은 글이 한 번 더 있다. 고객은 한 번만 말했으므로
 * 화면에는 그리지 않는다. 바로 앞이 다른 노드가 받은 고객 메시지일 때만 본다. 그 사이에 답이 있으면 고객이 다시
 * 말한 것이다.
 *
 * 에디터의 실행 화면은 같은 메시지를 `frontend/src/lib/conversation/append-stored-messages.ts` 의
 * `carriedMessageEnd` 가 가린다. 판정을 바꾸면 그쪽도 본다.
 */
function repeatsCustomerMessages(turn: DisplayMessage, shown: DisplayMessage[]): boolean {
  if (turn.source !== "ai_user" || turn.nodeId === undefined || shown.at(-1)?.role !== "user") return false;
  const text = turn.text.trim();
  let joined: string | undefined;
  for (const earlier of shown.filter((m) => m.role === "user").reverse()) {
    if (earlier.nodeId === undefined || earlier.nodeId === turn.nodeId) return false;
    joined = joined === undefined ? earlier.text.trim() : `${earlier.text.trim()}\n${joined}`;
    if (joined === text) return true;
    if (joined.length >= text.length) return false;
  }
  return false;
}

/** conversationThread.turns → 표시 메시지. raw text 직접 노출 대신 strip+메타 분기.
 *  텍스트가 비어도 presentation 이 있으면 메시지로 포함(inline presentation 전용 turn).
 *  다음 노드가 다시 쌓은 고객 메시지는 뺀다(`repeatsCustomerMessages`). */
export function threadToMessages(thread: ConversationThread | undefined): DisplayMessage[] {
  const shown: DisplayMessage[] = [];
  for (const t of thread?.turns ?? []) {
    const hasText = typeof t.text === "string" && t.text.length > 0;
    const hasPresentations = Array.isArray(t.presentations) && t.presentations.length > 0;
    if (!hasText && !hasPresentations) continue;
    const message: DisplayMessage = {
      role: roleOf(t),
      text: typeof t.text === "string" ? stripUserInputMarkers(t.text) : "",
      nodeLabel: t.nodeLabel,
      source: (t.source as TurnSource) ?? "live", // 누락 시 live 폴백
      presentations: Array.isArray(t.presentations) ? t.presentations : undefined,
      nodeId: t.nodeId,
      at: serverTime(t.timestamp),
    };
    if (!repeatsCustomerMessages(message, shown)) shown.push(message);
  }
  return shown;
}

/**
 * 스레드가 어디까지 왔는지. 마지막 항목의 순번이고, 항목이 아직 없으면 -1 이다. 스레드가 없거나 순번을 모르면
 * `undefined`.
 */
export function threadPosition(thread: ConversationThread | undefined): number | undefined {
  if (!thread?.turns) return undefined;
  return thread.turns.length === 0 ? -1 : thread.turns.at(-1)?.seq;
}
