import type { ConversationItem } from "@/lib/stores/execution-store";
import {
  threadTurnsToConversationItems,
  type ConversationTurn,
  type OwnRow,
  type RawMessage,
} from "./conversation-utils";
import { isOwnAnswer } from "./node-turns";

/**
 * 노드 `nodeId` 의 새 실행 행이 `rowId` 행의 대화를 이어 가는지. 마지막 턴 재시도는 `failed` 로 끝난 행과 같은
 * 노드에 새 행을 만들고 앞 행의 대화로 시작한다(CLE-EXEC-STATE-RETRY). 실시간 이벤트(`use-execution-events.ts`)와
 * 스냅샷(`apply-execution-snapshot.ts`)이 화면의 대화가 어느 행의 것인지 가를 때 함께 쓴다.
 */
export function continuesFailedRow(
  rowId: string,
  nodeId: string,
  nodeResults: ReadonlyArray<{
    nodeExecutionId?: string;
    nodeId: string;
    status: string;
  }>,
): boolean {
  const row = nodeResults.find((result) => result.nodeExecutionId === rowId);
  return row?.status === "failed" && row.nodeId === nodeId;
}

/**
 * 도구를 부르지 않은 AI 답을 센다. 도구를 부른 AI 메시지는 `includeToolTurns` 를 켠 노드만 스레드에 쌓아서, 함께 세면 대기의
 * `messages` 와 수가 맞지 않는다.
 */
const countAnswersOfMessages = (messages: readonly RawMessage[]): number =>
  messages.filter(
    ({ role, source, toolCalls }) =>
      role === "assistant" && source !== "injected" && !toolCalls?.length,
  ).length;
const countOwnAnswers = (items: readonly ConversationItem[]): number =>
  items.filter((item) => isOwnAnswer(item) && !item.assistantToolCalls?.length)
    .length;

/**
 * 대기 행 `waiting` 이 이어 가는 대화를 시작한 행. 마지막 턴을 재시도한 행의 메시지에는 앞 행의 답이 들어 있다. 대기의
 * `messages` 에 담긴 답이 그 행이 스레드에 쌓은 답보다 많으면 `failed` 로 끝난 같은 노드의 앞 행을 가까운 것부터
 * 거슬러 간다. 반복의 앞 회차도 `failed` 일 수 있어 답의 수로 가른다(CLE-EXEC-PREVIEW-STORE 「다른 노드 실행의 항목」).
 *
 * 메모리 압축으로 앞 메시지가 지워졌으면 지워진 만큼 덜 거슬러 간다. 그때 앞 행의 답에는 검색 기록이 보이지 않는다.
 */
export function ownRowOf(
  waiting: OwnRow,
  messages: readonly RawMessage[] | undefined,
  turns: ConversationTurn[],
  nodeResults: ReadonlyArray<{
    nodeId: string;
    status: string;
    startedAt?: string;
  }>,
): OwnRow {
  if (!messages || !waiting.startedAt) return waiting;
  const startedAt = Date.parse(waiting.startedAt);
  const failedRows = nodeResults
    .filter(
      (row) =>
        row.nodeId === waiting.nodeId &&
        row.status === "failed" &&
        Date.parse(row.startedAt ?? "") < startedAt,
    )
    .sort((a, b) => Date.parse(b.startedAt!) - Date.parse(a.startedAt!));

  const wanted = countAnswersOfMessages(messages);
  let own = waiting;
  for (const row of failedRows) {
    const items = threadTurnsToConversationItems(turns, own);
    if (countOwnAnswers(items) >= wanted) break;
    own = { nodeId: waiting.nodeId, startedAt: row.startedAt };
  }
  return own;
}
