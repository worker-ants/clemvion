import type { ConversationItem } from "@/lib/stores/execution-store";
import { tryParseJson } from "@/lib/utils/parse-json";
import type { PresentationPayload } from "./conversation-utils";
import type { RagDiagnostics, TurnRagDelta } from "./rag-types";

/**
 * 멀티턴 AI 노드의 「턴」을 저장된 메시지나 화면 항목에서 세고, 턴마다 저장된 기록과 표시물을 맞는 AI 메시지에
 * 붙인다(CLE-EXEC-HYDRATION 「표시물과 턴 기록을 붙일 메시지」).
 *
 * 노드의 턴과 화면의 턴 번호는 다르다. 노드의 턴은 사용자 메시지 · 폼 제출 · 승인 결정마다 하나씩 늘고, 화면의 턴
 * 번호는 사용자 메시지로만 는다(CLE-IX-THREAD).
 */
export interface NodeTurn {
  /** 화면의 턴 번호. 기록의 `turnIndex` 는 노드가 센 번호라 이 값과 다를 수 있다. */
  shownTurnIndex: number;
  /** 이 턴의 AI 메시지가 받은 목록에서 있는 자리. 아직 답이 없으면 비어 있다. */
  assistantAt: number[];
}

/** 턴을 세는 데 쓰는 사건. 메시지와 화면 항목을 이것으로 바꿔 한 규칙으로 센다. */
type TurnEvent =
  | { kind: "user" }
  /** 다른 노드 실행의 사용자 메시지. 노드의 턴은 아니고 화면의 턴 번호만 올린다. */
  | { kind: "otherRowUser" }
  | { kind: "assistant"; callsTools: boolean }
  | { kind: "formSubmitted" }
  | null;

/** 턴을 셀 때 읽는 저장된 메시지의 필드. */
interface TurnMessage {
  role: string;
  content?: unknown;
  toolCalls?: readonly unknown[];
  source?: "live" | "injected";
}

function countTurns(events: readonly TurnEvent[]): NodeTurn[] {
  const turns: NodeTurn[] = [];
  let shownTurn = 0;
  // 앞 AI 메시지가 도구를 불렀으면 턴이 이어지는 중이다.
  let continues = false;

  const start = (): NodeTurn => {
    const turn: NodeTurn = { shownTurnIndex: shownTurn || 1, assistantAt: [] };
    turns.push(turn);
    return turn;
  };

  events.forEach((event, at) => {
    if (event === null) return;
    if (event.kind === "otherRowUser") {
      shownTurn++;
      return;
    }
    if (event.kind === "user") {
      shownTurn++;
      start();
      continues = true;
      return;
    }
    if (event.kind === "formSubmitted") {
      // 폼은 앞 AI 메시지가 도구로 띄운다. 답이 없는 턴에서는 이미 센 제출이거나 앞 노드의 폼이다.
      if (continues && (turns.at(-1)?.assistantAt.length ?? 0) > 0) start();
      return;
    }
    // 답이 끝난 뒤 이어진 AI 메시지는 사용자 메시지 없이 시작한 새 턴이다(SOP 에이전트의 승인 결정 턴).
    const current = continues ? turns.at(-1) : undefined;
    (current ?? start()).assistantAt.push(at);
    continues = event.callsTools;
  });
  return turns;
}

/** 폼을 제출한 도구 결과의 `type` */
const FORM_SUBMITTED_TYPE = "form_submitted";

function isFormSubmitted(result: unknown): boolean {
  return (
    typeof result === "object" &&
    result !== null &&
    (result as { type?: unknown }).type === FORM_SUBMITTED_TYPE
  );
}

function eventOfMessage(message: TurnMessage): TurnEvent {
  if (message.source === "injected") return null;
  switch (message.role) {
    case "user":
      return { kind: "user" };
    case "assistant":
      return {
        kind: "assistant",
        callsTools: (message.toolCalls?.length ?? 0) > 0,
      };
    case "tool":
      // 도구 결과는 클 수 있어 문자열을 먼저 보고 JSON 으로 바꾼다.
      return typeof message.content === "string" &&
        message.content.includes(FORM_SUBMITTED_TYPE) &&
        isFormSubmitted(tryParseJson(message.content))
        ? { kind: "formSubmitted" }
        : null;
    default:
      return null;
  }
}

function eventOfItem(item: ConversationItem): TurnEvent {
  if (item.isInjected) return null;
  if (item.isFromOtherRow) {
    return item.type === "user" ? { kind: "otherRowUser" } : null;
  }
  switch (item.type) {
    case "user":
      return { kind: "user" };
    case "assistant":
      return {
        kind: "assistant",
        callsTools: (item.assistantToolCalls?.length ?? 0) > 0,
      };
    case "tool":
      return isFormSubmitted(item.toolResult)
        ? { kind: "formSubmitted" }
        : null;
    case "presentation":
      return item.presentation?.interactionType === "form_submitted"
        ? { kind: "formSubmitted" }
        : null;
    default:
      return null;
  }
}

/** 저장된 메시지에서 노드의 턴을 센다. 주입된 메시지는 세지 않는다. */
export function turnsOfMessages(messages: readonly TurnMessage[]): NodeTurn[] {
  return countTurns(messages.map(eventOfMessage));
}

/** 화면 항목에서 노드의 턴을 센다. 주입된 항목과 다른 노드 실행의 항목은 세지 않는다. */
export function turnsOfItems(items: readonly ConversationItem[]): NodeTurn[] {
  return countTurns(items.map(eventOfItem));
}

/** 고객이 보낸 메시지인지. 주입된 메시지는 고객이 보낸 것이 아니다. */
export function isCustomerMessage(item: ConversationItem): boolean {
  return item.type === "user" && !item.isInjected;
}

/** 화면의 턴 번호가 붙는 항목인지. 시스템 안내와 표시물의 번호는 턴을 세는 데 쓰지 않는다. */
export function hasShownTurn({ type }: ConversationItem): boolean {
  return type === "user" || type === "assistant" || type === "tool";
}

/**
 * 화면의 지금 턴 번호. 대화 목록이 새로 오기 전에 화면에 더하는 도구 항목에 매긴다. 이벤트의 `turnIndex` 는 노드가 센
 * 번호라 앞 노드의 대화가 있으면 화면의 번호와 다르다.
 *
 * 고객 메시지(주입된 것은 뺀다)의 수와 사용자 · AI · 도구 항목의 가장 큰 번호 가운데 큰 쪽이고 1보다 작지 않다. 마지막
 * 고객 메시지에 작은 번호가 붙었거나 앞 메시지가 지워져 수가 모자라도 맞는 번호가 나온다.
 */
export function currentShownTurn(items: readonly ConversationItem[]): number {
  const numbers = items.filter(hasShownTurn).map((item) => item.turnIndex);
  return Math.max(1, items.filter(isCustomerMessage).length, ...numbers);
}

/**
 * 고객이 다음에 보낼 메시지의 턴 번호. 보낸 직후 넣는 항목과 서버가 알려 준 새 메시지가 함께 쓴다. 고객의 첫 메시지는
 * 앞에 인사말이나 주입된 메시지가 있어도 1이다.
 */
export function nextCustomerTurn(items: readonly ConversationItem[]): number {
  const current = currentShownTurn(items);
  const isFirst = current === 1 && !items.some(isCustomerMessage);
  return isFirst ? 1 : current + 1;
}

/** 이 노드 실행이 만든 답인지. 검색 기록과 LLM 호출 기록은 이런 답에만 붙인다(CLE-EXEC-PREVIEW 「UI 불변량」). */
export function isOwnAnswer(item: ConversationItem): boolean {
  return item.type === "assistant" && !item.isInjected && !item.isFromOtherRow;
}

/**
 * 저장된 출력의 마지막 사용자 메시지를 아직 처리하는 중일 수 있는지. 처리하는 중이면 마지막 턴 기록은 그 앞 답의
 * 것이다. 끝난 출력에서는 답이 없어도 처리한 턴이다(조건으로 끝난 턴).
 */
export function isLastTurnOpen(outputData: unknown): boolean {
  const status = (outputData as { status?: unknown } | null | undefined)
    ?.status;
  return status === "resumed" || status === "waiting_for_input";
}

/**
 * 턴 기록을 노드의 턴에 맞춘다. 기록의 `turnIndex` 는 노드가 센 턴 번호다.
 *
 * 메시지가 모두 남아 있으면 번호가 곧 노드의 턴 순서다. 기록 번호가 남은 턴 수보다 크면 앞 메시지가 지워진 대화이므로
 * 마지막 기록을 마지막 턴에 맞추고 거꾸로 센다. 짝이 없는 기록은 버린다.
 */
export function matchTurnRecords<T extends { turnIndex: number }>(
  turns: readonly NodeTurn[],
  records: readonly T[],
  lastTurnOpen: boolean,
): { turn: NodeTurn; record: T }[] {
  const unanswered = turns.at(-1)?.assistantAt.length === 0;
  const recorded = lastTurnOpen && unanswered ? turns.slice(0, -1) : turns;
  const lastRecord = records.reduce((max, r) => Math.max(max, r.turnIndex), 0);
  const removed = Math.max(0, lastRecord - recorded.length);
  return records.flatMap((record) => {
    const turn = recorded[record.turnIndex - 1 - removed];
    return turn ? [{ turn, record }] : [];
  });
}

/**
 * 표시물을 그것을 띄운 턴의 마지막 AI 메시지에 붙인다. 띄운 턴은 `toolCallId` 가 같은 도구 항목으로 찾는다.
 *
 * 도구 항목이 없는 표시물은 `fallback` 쪽의 AI 메시지에 붙인다. 저장된 대화를 처음부터 그릴 때는 지워진 앞 턴의
 * 것이므로 첫 메시지, 이미 그린 화면에 더할 때는 방금 끝난 턴의 것이므로 마지막 메시지다. 붙일 것이 없으면 받은
 * 목록을 그대로 돌려준다.
 */
export function attachPresentations(
  items: ConversationItem[],
  presentations: readonly PresentationPayload[],
  fallback: "first" | "last",
): ConversationItem[] {
  if (presentations.length === 0) return items;
  const turns = turnsOfItems(items);
  // AI 메시지마다 그 턴의 마지막 AI 메시지가 있는 자리
  const lastAnswerOf = new Map<number, number>();
  for (const { assistantAt } of turns) {
    for (const at of assistantAt) lastAnswerOf.set(at, assistantAt.at(-1)!);
  }
  const answers = [...lastAnswerOf.keys()];
  const fallbackAt = fallback === "first" ? answers[0] : answers.at(-1);
  if (fallbackAt === undefined) return items;

  // 도구 항목은 바로 앞 AI 메시지가 부른 것이다.
  const shownAt = new Map<string, number>();
  let caller: number | undefined;
  items.forEach((item, at) => {
    if (lastAnswerOf.has(at)) caller = at;
    if (item.type !== "tool" || !item.toolCallId || caller === undefined) return;
    shownAt.set(item.toolCallId, lastAnswerOf.get(caller)!);
  });

  const added = new Map<number, PresentationPayload[]>();
  for (const presentation of presentations) {
    const at = shownAt.get(presentation.toolCallId) ?? fallbackAt;
    added.set(at, [...(added.get(at) ?? []), presentation]);
  }
  return items.map((item, at) => {
    const more = added.get(at);
    return more
      ? { ...item, presentations: [...(item.presentations ?? []), ...more] }
      : item;
  });
}

function mergeDiagnostics(
  a: RagDiagnostics | null,
  b: RagDiagnostics | null,
): RagDiagnostics | null {
  if (!a || !b) return a ?? b;
  const attempted = a.attempted || b.attempted;
  const skipReason = attempted ? undefined : (a.skipReason ?? b.skipReason);
  return {
    attempted,
    searchedKbCount: Math.max(a.searchedKbCount, b.searchedKbCount),
    queriesUsed: [...a.queriesUsed, ...b.queriesUsed],
    resultCount: a.resultCount + b.resultCount,
    ...(skipReason ? { skipReason } : {}),
  };
}

/**
 * 턴별 검색 기록의 `turnIndex` 를 화면의 턴 번호로 바꾼다. 화면에서 한 턴으로 보이는 노드의 턴들은 청크를 중복 없이
 * 합친다. 화면에 AI 메시지가 없으면 맞출 자리가 없으므로 받은 기록을 그대로 돌려준다.
 */
export function ragDeltasByShownTurn(
  items: readonly ConversationItem[],
  deltas: TurnRagDelta[],
  lastTurnOpen: boolean,
): TurnRagDelta[] {
  const turns = turnsOfItems(items);
  if (!turns.some((turn) => turn.assistantAt.length > 0)) return deltas;

  const shown = new Map<number, TurnRagDelta>();
  for (const { turn, record } of matchTurnRecords(turns, deltas, lastTurnOpen)) {
    const turnIndex = turn.shownTurnIndex;
    const prev = shown.get(turnIndex);
    if (!prev) {
      shown.set(turnIndex, { ...record, turnIndex });
      continue;
    }
    const known = new Set(prev.ragSources.map((source) => source.chunkId));
    shown.set(turnIndex, {
      turnIndex,
      ragSources: [
        ...prev.ragSources,
        ...record.ragSources.filter((source) => !known.has(source.chunkId)),
      ],
      ragDiagnostics: mergeDiagnostics(
        prev.ragDiagnostics,
        record.ragDiagnostics,
      ),
    });
  }
  return [...shown.values()];
}
