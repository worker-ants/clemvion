import type { ConversationItem } from "@/lib/stores/execution-store";
import {
  parseHistoryMessages,
  readStoredOutput,
  stripInlineMarkers,
  toolStatusMapFromItems,
  type PresentationPayload,
  type RawMessage,
} from "./conversation-utils";
import { attachPresentations } from "./node-turns";

/**
 * 저장된 대화(노드 출력의 메시지 목록)를 화면에 어디까지 반영했는지(CLE-EXEC-HYDRATION 「저장된 대화의
 * 새 턴」). store 의 `conversationCoverage` 다. 테스트 커버리지와는 무관하다.
 */
export interface ConversationCoverage {
  /** 마지막으로 반영한 노드 실행 행. 대화를 채웠지만 어느 행의 것인지 모르면 없다. */
  nodeExecutionId?: string;
  startedAt?: string;
  /** 반영할 때 그 행의 턴 수(`turnCount`) */
  turnCount?: number;
  /** 반영한 그 행의 메시지 목록. 시스템 메시지는 뺀다. */
  messages: readonly RawMessage[];
  /** 그때의 화면 항목 수. 이 뒤의 항목은 화면에만 더해진 것이다. */
  itemCount: number;
}

/**
 * 저장된 대화를 화면의 어디에 이어 붙일지. `itemCount` 는 이미 반영한 앞부분의 화면 항목 수이고 그 뒤의 항목은
 * 화면에만 더해진 것이다.
 *
 * - `all`: 화면의 대화가 비어 있다. 저장된 메시지를 모두 붙인다.
 * - `newRow`: 새로 시작한 노드 실행 행이다. 앞 노드에서 주입한 메시지를 빼고 모두 붙인다. 첫 메시지가 앞 노드에서
 *   넘겨받은 고객 메시지이고 화면에 이미 있으면 그것도 뺀다({@link carriedMessageEnd}). `leftByCondition` 은 마지막으로
 *   반영한 행이 조건 포트로 나갔다는 뜻이다. 그 행의 응답은 고객 메시지에 답한 것으로 보지 않는다.
 * - `after`: 적어 둔 메시지 목록(`messages`)이 저장된 메시지의 어디까지인지 찾아 그 뒤만 붙인다.
 *   `retriesFailedTurn` 은 실패한 행의 마지막 턴을 다시 시도한 새 행이라는 뜻이다. 두 행은 그 턴의 고객 메시지까지만
 *   같고 그 뒤에 부른 도구와 응답은 다를 수 있다.
 */
export type AppliedConversation =
  | { kind: "all" }
  | { kind: "newRow"; itemCount: number; leftByCondition?: boolean }
  | {
      kind: "after";
      messages: readonly RawMessage[];
      itemCount: number;
      retriesFailedTurn?: boolean;
    };

/** 화면에 항목으로 그리는 메시지만 남긴다. 결과의 순서와 수는 `messagesToConversationItems` 의 항목과 같다. */
export function timelineMessages(
  messages: readonly RawMessage[],
): RawMessage[] {
  return messages.filter(
    ({ role }) => role === "user" || role === "assistant" || role === "tool",
  );
}

/**
 * 같은 메시지인지. 도구 결과는 `toolCallId` 만 본다. `render_form` 폼을 제출하면 같은 `toolCallId` 의
 * 결과가 그 자리에서 바뀐다.
 * AI 메시지는 글이 같아도 부른 도구가 다르면 다른 메시지다. 도구만 부른 메시지는 글이 비어 있다.
 */
function isSameMessage(a: RawMessage, b: RawMessage): boolean {
  if (a.role !== b.role) return false;
  if (a.role === "tool") return a.toolCallId === b.toolCallId;
  if (a.toolCalls && b.toolCalls && toolCallIds(a) !== toolCallIds(b)) {
    return false;
  }
  return stripInlineMarkers(a.content) === stripInlineMarkers(b.content);
}

function toolCallIds(message: RawMessage): string {
  return (message.toolCalls ?? []).map(({ id }) => id).join();
}

/**
 * 저장된 메시지 중 아직 반영하지 않은 첫 자리. 메모리 압축은 앞쪽만 지우므로 저장된 목록은 반영한 목록의
 * 뒷부분에 새 메시지를 이은 모양이다. 가장 길게 겹치는 자리를 찾고 겹침이 없으면 0 이다. 저장된 목록이
 * 반영한 목록 안에 다 들어가면(늦게 온 옛 응답) 붙일 것이 없으므로 끝을 돌려준다.
 *
 * `retriesFailedTurn` 이면 마지막 고객 메시지까지만 겹쳐도 된다. 실패한 턴이 부른 도구는 재시도한 턴의 목록에
 * 없으므로 처음 달라지는 자리를 돌려준다.
 */
function firstUnappliedIndex(
  applied: readonly RawMessage[],
  stored: readonly RawMessage[],
  retriesFailedTurn = false,
): number {
  const lastUser = retriesFailedTurn
    ? lastIndexOf(applied, ({ role }) => role === "user")
    : -1;
  for (let cut = 0; cut < applied.length; cut++) {
    const overlap = Math.min(applied.length - cut, stored.length);
    let matched = 0;
    while (
      matched < overlap &&
      isSameMessage(applied[cut + matched], stored[matched])
    ) {
      matched++;
    }
    if (matched === overlap) return overlap;
    const coversLastUser = cut <= lastUser && lastUser < cut + matched;
    if (coversLastUser) return matched;
  }
  return 0;
}

/**
 * 화면에만 더해진 항목(`screenOnly`)과 새로 붙일 항목(`fresh`)의 짝을 찾는다. 키는 `screenOnly` 의 자리,
 * 값은 `fresh` 의 자리다. 도구 항목은 `toolCallId`, 사용자 메시지는 글로 찾는다. 확인 카드에 답한 항목은 화면
 * 언어의 글이라 저장된 글과 다를 수 있어서 앞뒤로 짝지은 메시지 사이에서 순서로 찾는다.
 */
function matchScreenOnlyItems(
  screenOnly: readonly ConversationItem[],
  fresh: readonly ConversationItem[],
): Map<number, number> {
  const matches = new Map<number, number>();
  const findUser = (
    from: number,
    to: number,
    accepts: (item: ConversationItem) => boolean,
  ) =>
    fresh.findIndex(
      (item, i) =>
        i >= from &&
        i < to &&
        item.type === "user" &&
        !item.isInjected &&
        accepts(item),
    );

  let nextUser = 0;
  screenOnly.forEach((item, i) => {
    let found = -1;
    if (item.type === "tool" && item.toolCallId) {
      found = fresh.findIndex(
        (f) => f.type === "tool" && f.toolCallId === item.toolCallId,
      );
    } else if (item.type === "user" && !item.viaCard) {
      const text = stripInlineMarkers(item.content);
      found = findUser(nextUser, fresh.length, (f) => f.content === text);
      if (found !== -1) nextUser = found + 1;
    }
    if (found !== -1) matches.set(i, found);
  });

  /** `index` 뒤에서 처음 나오는 짝지은 사용자 메시지의 `fresh` 자리. 없으면 `fresh` 의 끝이다. */
  const nextMatchedUser = (index: number): number => {
    for (let j = index + 1; j < screenOnly.length; j++) {
      const match = matches.get(j);
      if (screenOnly[j].type === "user" && match !== undefined) return match;
    }
    return fresh.length;
  };

  let from = 0;
  screenOnly.forEach((item, i) => {
    if (item.type !== "user") return;
    if (item.viaCard) {
      const found = findUser(from, nextMatchedUser(i), () => true);
      if (found !== -1) matches.set(i, found);
    }
    const match = matches.get(i);
    if (match !== undefined) from = match + 1;
  });
  return matches;
}

/**
 * 새로 붙일 항목에 화면에만 더해진 항목을 합친다. 짝이 있는 항목은 저장된 자리에 하나만 남긴다. 짝이 없는
 * 항목은 바로 앞에 있던 짝 뒤에 둔다. 짝이 없는 사용자 메시지는 아직 처리되지 않은 입력이라 그 뒤의 항목과
 * 함께 `pending` 으로 돌려준다.
 */
function mergeScreenOnlyItems(
  screenOnly: readonly ConversationItem[],
  fresh: readonly ConversationItem[],
): { merged: ConversationItem[]; pending: ConversationItem[] } {
  const matches = matchScreenOnlyItems(screenOnly, fresh);
  const liveToolStatus = toolStatusMapFromItems([...screenOnly]);
  const placed = fresh.map((item) => {
    const live = item.toolCallId
      ? liveToolStatus.get(item.toolCallId)
      : undefined;
    if (!live || item.toolStatus) return item;
    return {
      ...item,
      toolStatus: live.status,
      durationMs: live.durationMs,
      error: live.error,
      timestamp: item.timestamp ?? live.startedAt,
    };
  });

  const firstPending = screenOnly.findIndex(
    (item, i) => item.type === "user" && !matches.has(i),
  );
  const before: ConversationItem[] = [];
  const following: ConversationItem[][] = fresh.map(() => []);
  const pending: ConversationItem[] = [];
  let anchor = -1;
  screenOnly.forEach((item, i) => {
    const match = matches.get(i);
    if (match !== undefined) {
      anchor = Math.max(anchor, match);
      if (item.type === "user") {
        // 보낸 시각이 있는 화면의 항목을 두고 글만 저장된 것으로 맞춘다.
        placed[match] = { ...item, content: fresh[match].content };
      }
      return;
    }
    if (firstPending !== -1 && i >= firstPending) pending.push(item);
    else if (anchor === -1) before.push(item);
    else following[anchor].push(item);
  });
  return {
    merged: [
      ...before,
      ...placed.flatMap((item, i) => [item, ...following[i]]),
    ],
    pending,
  };
}

function lastIndexOf<T>(
  items: readonly T[],
  accepts: (item: T) => boolean,
): number {
  for (let i = items.length - 1; i >= 0; i--) {
    if (accepts(items[i])) return i;
  }
  return -1;
}

/** 앞선 항목의 마지막 턴 번호에 이어서 번호를 다시 매긴다. 번호가 그대로인 항목은 같은 객체로 둔다. */
function continueTurnIndexes(
  preceding: readonly ConversationItem[],
  items: readonly ConversationItem[],
): ConversationItem[] {
  const countsTurn = ({ type }: ConversationItem) =>
    type === "user" || type === "assistant" || type === "tool";
  let turn = preceding
    .filter(countsTurn)
    .reduce((last, item) => Math.max(last, item.turnIndex), 0);
  return items.map((item) => {
    if (!countsTurn(item)) return item;
    if (item.type === "user" && !item.isInjected) turn++;
    const turnIndex = turn || 1;
    return item.turnIndex === turnIndex ? item : { ...item, turnIndex };
  });
}

/**
 * 저장된 `presentations` 중 화면에 없는 것만 그것을 띄운 턴의 AI 메시지에 붙인다. 붙일 것이 없으면 받은 목록을
 * 그대로 돌려준다. `execution.ai_message` 를 받은 직후 소켓이 끊기면 글은 있고 폼은 없다.
 */
function attachMissingPresentations(
  items: ConversationItem[],
  presentations: readonly PresentationPayload[],
): ConversationItem[] {
  const shown = new Set(
    items.flatMap((item) =>
      (item.presentations ?? []).map((p) => p.toolCallId),
    ),
  );
  const missing = presentations.filter((p) => !shown.has(p.toolCallId));
  return attachPresentations(items, missing, "last");
}

const isInjectedMessage = (message: RawMessage) => message.source === "injected";

/**
 * 새 행의 첫 메시지(`first`)가 화면에 이미 보이는 고객 메시지를 넘겨받은 것이면 그 화면 항목 바로 뒤의 자리를, 아니면
 * -1 을 돌려준다. 앞 노드는 아직 처리하지 못한 고객 메시지들을 줄바꿈으로 이어 다음 노드의 첫 메시지로 넘긴다
 * (CLE-NODE-SOP-CARRY 「첫 턴」). 화면의 뒤쪽 고객 메시지를 같은 방법으로 이어 견준다. 마지막 고객 메시지에 이미
 * 답했으면 넘길 메시지가 없으므로 고객이 같은 말을 다시 한 것으로 본다. AI 에이전트는 메시지를 넘기며 조건 포트로 나갈
 * 때도 응답을 남기므로(글이 비어도 남긴다) `leftByCondition` 이면 응답이 있어도 견준다.
 *
 * 웹채팅 위젯은 같은 메시지를 `channel-web-chat/src/lib/conversation.ts` 의 `repeatsCustomerMessages` 가 가린다.
 * 판정을 바꾸면 그쪽도 본다.
 */
function carriedMessageEnd(
  prev: readonly ConversationItem[],
  first: RawMessage | undefined,
  leftByCondition: boolean,
): number {
  if (first?.role !== "user") return -1;
  const carried = stripInlineMarkers(first.content);
  const isCustomer = (item: ConversationItem) =>
    item.type === "user" && !item.isInjected;
  const last = lastIndexOf(prev, isCustomer);
  const isAnswered = prev
    .slice(last + 1)
    .some((item) => item.type === "assistant");
  if (isAnswered && !leftByCondition) return -1;
  let joined = "";
  for (let i = last; i >= 0; i--) {
    if (!isCustomer(prev[i])) continue;
    const text = stripInlineMarkers(prev[i].content);
    joined = i === last ? text : `${text}\n${joined}`;
    if (joined === carried) return last + 1;
    if (joined.length >= carried.length) return -1;
  }
  return -1;
}

/** 저장된 메시지 가운데 새로 붙일 것의 자리. 무엇을 붙이는지는 {@link AppliedConversation} 에 적었다. */
function freshIndexes(
  applied: AppliedConversation,
  stored: readonly RawMessage[],
): number[] {
  const all = stored.map((_, i) => i);
  switch (applied.kind) {
    case "all":
      return all;
    case "newRow":
      return all.filter((i) => !isInjectedMessage(stored[i]));
    case "after":
      return all.slice(
        firstUnappliedIndex(
          applied.messages,
          stored,
          applied.retriesFailedTurn,
        ),
      );
  }
}

/** 확인 대기(`optimisticPending`)와 카드 응답(`viaCard`) 표시를 지운다. 없으면 같은 객체로 둔다. */
function clearPending(item: ConversationItem): ConversationItem {
  return item.optimisticPending || item.viaCard
    ? { ...item, optimisticPending: undefined, viaCard: undefined }
    : item;
}

/**
 * 합친 항목의 확인 대기 표시를 정리한다. 저장된 메시지는 서버가 처리한 것이라 확인을 기다리지 않는다.
 *
 * `lastUserAwaitsEcho` 면 마지막 사용자 메시지만 확인 대기로 표시한다. 그 메시지의 `execution.user_message` 가
 * 뒤늦게 오면 `appendOptimisticUserMessage` 가 같은 항목으로 맞춘다. 카드 응답에는 그 이벤트가 오지 않는다.
 */
function settlePending(
  merged: readonly ConversationItem[],
  lastUserAwaitsEcho: boolean,
): ConversationItem[] {
  const lastUser = lastIndexOf(merged, (item) => item.type === "user");
  return merged.map((item, i) =>
    lastUserAwaitsEcho && i === lastUser && !item.viaCard
      ? { ...item, optimisticPending: true }
      : clearPending(item),
  );
}

/**
 * 화면의 대화를 두고 저장된 노드 출력에서 아직 반영하지 않은 메시지만 뒤에 붙인다. 규칙의 정본은
 * CLE-EXEC-HYDRATION 「저장된 대화의 새 턴」이다. 어디에 이어 붙일지(`applied`)는 호출자가 노드 실행 행을 보고
 * 정한다(`apply-execution-snapshot.ts` `appliedConversationFor`).
 *
 * 돌려주는 `messages` · `itemCount` 는 붙인 뒤의 반영 위치다. 붙인 메시지가 없으면 `appended` 가 `false` 이고 둘은
 * 받은 값 그대로다. 새 행의 메시지가 화면에 이미 있는 넘겨받은 메시지뿐이면 늘어난 항목이 없어도 반영 위치가 새 행으로
 * 옮겨 가므로 `appended` 는 `true` 다.
 */
export function appendStoredMessages(
  prev: ConversationItem[],
  applied: AppliedConversation,
  outputData: unknown,
): {
  items: ConversationItem[];
  appended: boolean;
  messages: readonly RawMessage[];
  itemCount: number;
} {
  const { raw, resultNode, messages } = readStoredOutput(outputData);
  const stored = timelineMessages(messages ?? []);
  // 이 행의 AI 메시지가 아직 없으면 폼을 붙일 자리도 없다. 앞 노드의 메시지에 붙이지 않는다.
  const presentations = stored.some(
    (message) => message.role === "assistant" && !isInjectedMessage(message),
  )
    ? ((resultNode?.presentations as PresentationPayload[] | undefined) ?? [])
    : [];

  const unapplied = freshIndexes(applied, stored);
  const carriedEnd =
    applied.kind === "newRow"
      ? carriedMessageEnd(
          prev,
          stored[unapplied[0]],
          applied.leftByCondition ?? false,
        )
      : -1;
  const isCarried = carriedEnd !== -1;
  const freshAt = isCarried ? unapplied.slice(1) : unapplied;
  // 넘겨받은 고객 메시지는 화면에 있는 것까지 반영한 것으로 본다.
  const itemCount =
    applied.kind === "all" ? 0 : Math.max(applied.itemCount, carriedEnd);
  const appliedItems = prev.slice(0, itemCount);
  const screenOnly = prev.slice(itemCount);
  // 폴링은 같은 대화를 거듭 받는다. 붙일 메시지가 없으면 저장된 출력을 항목으로 바꾸지 않는다.
  if (freshAt.length === 0 && !isCarried) {
    const attached = attachMissingPresentations(appliedItems, presentations);
    return {
      items: attached === appliedItems ? prev : [...attached, ...screenOnly],
      appended: false,
      messages: applied.kind === "after" ? applied.messages : [],
      itemCount,
    };
  }

  // 앞의 항목은 `stored` 와 하나씩 맞는다. 저장된 오류가 있으면 끝에 `system_error` 하나가 더 있다.
  // `presentations` 는 화면에 없는 것만 붙여야 해서 여기서는 떼어 둔다.
  const parsed = parseHistoryMessages(outputData).map((item) =>
    item.presentations ? { ...item, presentations: undefined } : item,
  );
  const fresh = freshAt.map((i) => parsed[i]);
  // 화면의 대화를 남긴 행과 붙이는 행이 다르면 화면에 있던 에러 줄은 앞 행의 것이다. 마지막 턴 재시도도 앞 행의
  // 대화는 이어 가지만 에러 줄은 실패한 행의 것이다.
  const rowChanged =
    applied.kind === "newRow" ||
    (applied.kind === "after" && applied.retriesFailedTurn === true);
  const markEarlierError = (item: ConversationItem): ConversationItem =>
    rowChanged && item.type === "system_error"
      ? { ...item, isFromOtherRow: true }
      : item;
  const { merged, pending } = mergeScreenOnlyItems(screenOnly.map(markEarlierError), [
    ...fresh,
    ...parsed.slice(stored.length),
  ]);

  // 재개 스냅샷은 턴을 처리하는 중의 출력이다. 마지막 메시지가 사용자 것이면 그 확인이 아직 오지 않았을 수 있다.
  const lastUserAwaitsEcho =
    raw?.status === "resumed" && fresh.at(-1)?.type === "user";
  // 새 행의 메시지를 붙이면 화면에 있던 항목은 앞 행의 것이다. 넘겨받은 고객 메시지도 스레드에는 앞 노드의 것으로 있다.
  const earlier =
    applied.kind === "newRow"
      ? appliedItems.map(
          (item): ConversationItem => ({ ...item, isFromOtherRow: true }),
        )
      : appliedItems.map(markEarlierError);
  // 넘겨받은 메시지뿐이면 화면에 있는 그 메시지의 확인도 아직 오지 않았을 수 있다.
  const kept = fresh.length === 0 ? earlier : earlier.map(clearPending);
  const reflected = attachMissingPresentations(
    [
      ...kept,
      ...continueTurnIndexes(kept, settlePending(merged, lastUserAwaitsEcho)),
    ],
    presentations,
  );
  return {
    items: [...reflected, ...continueTurnIndexes(reflected, pending)],
    appended: true,
    messages: stored,
    itemCount: reflected.length,
  };
}
