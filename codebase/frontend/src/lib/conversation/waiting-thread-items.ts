import type { ConversationItem } from "@/lib/stores/execution-store";
import { ownRowOf } from "./continues-failed-row";
import { isOwnAnswer } from "./node-turns";
import {
  belongsToOtherRow,
  mergeOrphanToolItems,
  messagesToConversationItems,
  threadTurnsToConversationItems,
  type ConversationTurn,
  type OwnRow,
  type RawMessage,
  type TurnDebugEntry,
} from "./conversation-utils";

/**
 * 대기가 싣고 온 스레드로 만든 화면의 항목. 스레드는 실행 전체의 대화라 이 대기의 행이 만들지 않은 항목에 표시해 둔다. 그래야
 * 검색 기록이 다른 노드의 답에 붙지 않는다(CLE-EXEC-PREVIEW-STORE 「다른 노드 실행의 항목」).
 *
 * `includeToolTurns` 를 켜지 않은 노드의 스레드에는 도구 행이 없다. `prev`(지금 화면의 항목)에 있던 도구 행은
 * `mergeOrphanToolItems` 로 옮긴다. `prevRowId` 는 `prev` 가 보여 주는 대화의 행이다.
 *
 * 스레드에는 LLM 호출 기록도 없다. `prev` 의 같은 답에 붙어 있던 기록을 먼저 옮기고, 남은 답은 대기가 싣고 온 턴 기록
 * (`turnRecords`)으로 채운다. 턴 기록은 전송할 때 깊은 값이 줄어들 수 있어 나중에 본다.
 */
export function itemsOfWaitingThread({
  waiting,
  messages,
  turnRecords,
  turns,
  nodeResults,
  prev,
  prevRowId,
}: {
  waiting: OwnRow;
  messages: RawMessage[] | undefined;
  /** 이 대기의 행이 턴마다 남긴 기록(`nodeOutput.meta.turnDebug`) */
  turnRecords?: readonly TurnDebugEntry[];
  turns: ConversationTurn[];
  nodeResults: ReadonlyArray<{
    nodeExecutionId?: string;
    nodeId: string;
    status: string;
    startedAt?: string;
  }>;
  prev: ConversationItem[];
  prevRowId: string | undefined;
}): ConversationItem[] {
  const ownRow = ownRowOf(waiting, messages, turns, nodeResults);
  const threadItems = threadTurnsToConversationItems(turns, ownRow);
  if (threadItems.length === 0) return threadItems;
  const prevRow = prevRowId
    ? nodeResults.find((row) => row.nodeExecutionId === prevRowId)
    : undefined;
  const prevIsOtherRow =
    prevRow !== undefined &&
    belongsToOtherRow(
      { nodeId: prevRow.nodeId, timestamp: prevRow.startedAt },
      ownRow,
    );
  const items = mergeOrphanToolItems(threadItems, prev, { prevIsOtherRow });
  // 대기 이벤트는 턴이 끝난 뒤 나가므로 답이 없는 마지막 턴에는 기록도 없다.
  const recorded = messagesToConversationItems(messages ?? [], {
    turnRecords,
    lastTurnOpen: true,
  });
  return fillCallRecords(
    prevIsOtherRow ? items : fillCallRecords(items, prev),
    recorded,
  );
}

const hasCallRecord = (item: ConversationItem): boolean =>
  item.requestPayload != null || item.responsePayload != null;

/** 글이 같은 답인지. 둘 다 도구를 불렀으면 부른 도구도 같아야 한다. */
function isSameAnswer(a: ConversationItem, b: ConversationItem): boolean {
  if (a.content !== b.content) return false;
  const callsOfA = a.assistantToolCalls ?? [];
  const callsOfB = b.assistantToolCalls ?? [];
  if (callsOfA.length === 0 || callsOfB.length === 0) return true;
  return (
    callsOfA.length === callsOfB.length &&
    callsOfA.every((call, i) => call.id === callsOfB[i].id)
  );
}

/**
 * `items` 에서 LLM 호출 기록이 없는 자기 답에 `source` 의 같은 답에 붙은 기록을 옮긴다. 두 목록은 같은 대화지만 한쪽에만
 * 있는 답이 있을 수 있어 차례 대신 글로 짝짓는다. 글이 같은 답이 여럿이면 뒤에서부터 하나씩 짝짓는다.
 */
function fillCallRecords(
  items: ConversationItem[],
  source: readonly ConversationItem[],
): ConversationItem[] {
  if (!source.some(hasCallRecord)) return items;
  const filled = [...items];
  let end = source.length;
  for (let at = items.length - 1; at >= 0; at--) {
    const item = items[at];
    if (!isOwnAnswer(item)) continue;
    const found = source.findLastIndex(
      (other, i) => i < end && isOwnAnswer(other) && isSameAnswer(item, other),
    );
    if (found === -1) continue;
    end = found;
    if (hasCallRecord(item) || !hasCallRecord(source[found])) continue;
    const { requestPayload, responsePayload, durationMs } = source[found];
    filled[at] = { ...item, requestPayload, responsePayload, durationMs };
  }
  return filled;
}
