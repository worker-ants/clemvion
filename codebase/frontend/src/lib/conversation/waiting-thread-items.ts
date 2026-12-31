import type { ConversationItem } from "@/lib/stores/execution-store";
import { ownRowOf } from "./continues-failed-row";
import {
  belongsToOtherRow,
  mergeOrphanToolItems,
  threadTurnsToConversationItems,
  type ConversationTurn,
  type OwnRow,
  type RawMessage,
} from "./conversation-utils";

/**
 * 대기가 싣고 온 스레드로 만든 화면의 항목. 스레드는 실행 전체의 대화라 이 대기의 행이 만들지 않은 항목에 표시해 둔다. 그래야
 * 검색 기록이 다른 노드의 답에 붙지 않는다(CLE-EXEC-PREVIEW-STORE 「다른 노드 실행의 항목」).
 *
 * `includeToolTurns` 를 켜지 않은 노드의 스레드에는 도구 행이 없다. `prev`(지금 화면의 항목)에 있던 도구 행은
 * `mergeOrphanToolItems` 로 옮긴다. `prevRowId` 는 `prev` 가 보여 주는 대화의 행이다.
 */
export function itemsOfWaitingThread({
  waiting,
  messages,
  turns,
  nodeResults,
  prev,
  prevRowId,
}: {
  waiting: OwnRow;
  messages: readonly RawMessage[] | undefined;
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
  return mergeOrphanToolItems(threadItems, prev, {
    prevIsOtherRow:
      prevRow !== undefined &&
      belongsToOtherRow(
        { nodeId: prevRow.nodeId, timestamp: prevRow.startedAt },
        ownRow,
      ),
  });
}
