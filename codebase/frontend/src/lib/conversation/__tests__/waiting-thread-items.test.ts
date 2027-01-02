import { describe, expect, it } from "vitest";
import type { ConversationItem } from "@/lib/stores/execution-store";
import {
  messagesToConversationItems,
  type ConversationTurn,
  type RawMessage,
  type TurnDebugEntry,
} from "../conversation-utils";
import { itemsOfWaitingThread } from "../waiting-thread-items";

const at = (minute: number) => `2027-01-02T00:0${minute}:00.000Z`;

/** 이름으로 가리는 호출 기록 */
const call = (name: string) => ({
  requestPayload: { request: name },
  responsePayload: { response: name },
  durationMs: name.length,
});
const record = (turnIndex: number, ...names: string[]): TurnDebugEntry => ({
  turnIndex,
  llmCalls: names.map(call),
});

function turn(
  nodeId: string,
  source: ConversationTurn["source"],
  text: string,
  minute: number,
  extra: Partial<ConversationTurn> = {},
): ConversationTurn {
  return {
    nodeId,
    nodeLabel: nodeId,
    nodeType: "ai_agent",
    seq: minute,
    source,
    text,
    timestamp: at(minute),
    ...extra,
  } as ConversationTurn;
}

const user = (content: string): RawMessage => ({ role: "user", content });
const answer = (content: string): RawMessage => ({ role: "assistant", content });
const toolCalls = (id: string) => [{ id, name: "lookup", arguments: "{}" }];

const ROWS = [
  { nodeExecutionId: "row-a", nodeId: "a", status: "completed", startedAt: at(0) },
  { nodeExecutionId: "row-b", nodeId: "b", status: "waiting_for_input", startedAt: at(3) },
];

/** 노드 `b` 의 대기. 앞에 노드 `a` 가 나눈 대화가 있다. */
function waitingItems(options: {
  turns: ConversationTurn[];
  messages: RawMessage[];
  turnRecords?: TurnDebugEntry[];
  prev?: ConversationItem[];
  prevRowId?: string;
}) {
  return itemsOfWaitingThread({
    waiting: { nodeId: "b", startedAt: at(3) },
    nodeResults: ROWS,
    prev: [],
    prevRowId: undefined,
    ...options,
    turns: [
      turn("a", "ai_user", "앞 질문", 1),
      turn("a", "ai_assistant", "네", 2),
      ...options.turns,
    ],
  });
}

/** AI 항목의 글과 거기 붙은 응답 기록의 이름 */
const recordsOf = (items: ConversationItem[]) =>
  items
    .filter((item) => item.type === "assistant")
    .map((item) => [
      item.content,
      (item.responsePayload as { response?: string } | undefined)?.response,
    ]);

describe("itemsOfWaitingThread — LLM 호출 기록 (CLE-T-QEAJ4P)", () => {
  const twoTurns = [
    turn("b", "ai_user", "질문 1", 4),
    turn("b", "ai_assistant", "답 1", 5),
    turn("b", "ai_user", "질문 2", 6),
    turn("b", "ai_assistant", "답 2", 7),
  ];
  const twoTurnMessages = [
    user("질문 1"),
    answer("답 1"),
    user("질문 2"),
    answer("답 2"),
  ];

  it("턴 기록을 자기 답에만 붙인다", () => {
    const items = waitingItems({
      turns: twoTurns,
      messages: twoTurnMessages,
      turnRecords: [record(1, "첫째"), record(2, "둘째 턴")],
    });

    expect(recordsOf(items)).toEqual([
      ["네", undefined],
      ["답 1", "첫째"],
      ["답 2", "둘째 턴"],
    ]);
    expect(items.at(-1)).toMatchObject({
      ...call("둘째 턴"),
      timestamp: at(7),
    });
  });

  it("화면의 답에 이미 있던 기록을 먼저 쓰고 없는 답만 턴 기록으로 채운다", () => {
    const items = waitingItems({
      turns: twoTurns,
      messages: twoTurnMessages,
      turnRecords: [record(1, "첫째"), record(2, "줄어든 기록")],
      // `ai_message` 는 방금 끝난 턴의 기록만 싣는다.
      prev: messagesToConversationItems(twoTurnMessages, {
        turnRecords: [record(2, "온전한 기록")],
      }),
      prevRowId: "row-b",
    });

    expect(recordsOf(items)).toEqual([
      ["네", undefined],
      ["답 1", "첫째"],
      ["답 2", "온전한 기록"],
    ]);
  });

  it("앞 노드의 대화에 붙어 있던 기록은 글이 같아도 옮기지 않는다", () => {
    const items = waitingItems({
      turns: [
        turn("b", "ai_user", "질문", 4),
        turn("b", "ai_assistant", "네", 5),
      ],
      messages: [user("질문"), answer("네")],
      prev: messagesToConversationItems([user("앞 질문"), answer("네")], {
        turnRecords: [record(1, "앞 노드")],
      }),
      prevRowId: "row-a",
    });

    expect(recordsOf(items)).toEqual([
      ["네", undefined],
      ["네", undefined],
    ]);
  });

  it("스레드에 도구를 부른 답이 없으면 최종 답에 마지막 호출을 붙인다", () => {
    const items = waitingItems({
      turns: [
        turn("b", "ai_user", "질문", 4),
        turn("b", "ai_assistant", "답", 5),
      ],
      messages: [
        user("질문"),
        { ...answer(""), toolCalls: toolCalls("call-1") },
        { role: "tool", content: "{}", toolCallId: "call-1" },
        answer("답"),
      ],
      turnRecords: [record(1, "도구를 부른 호출", "마지막 호출")],
    });

    expect(recordsOf(items)).toEqual([
      ["네", undefined],
      ["답", "마지막 호출"],
    ]);
  });

  it("스레드에 도구를 부른 답도 있으면 부른 도구로 짝짓는다", () => {
    const called = (id: string) => ({ toolCalls: toolCalls(id) });
    const items = waitingItems({
      turns: [
        turn("b", "ai_user", "질문", 4),
        turn("b", "ai_assistant", "", 5, called("call-1")),
        turn("b", "ai_assistant", "답", 6),
      ],
      // 둘째 호출은 스레드에 없다.
      messages: [
        user("질문"),
        { ...answer(""), ...called("call-1") },
        { role: "tool", content: "{}", toolCallId: "call-1" },
        { ...answer(""), ...called("call-2") },
        { role: "tool", content: "{}", toolCallId: "call-2" },
        answer("답"),
      ],
      turnRecords: [record(1, "첫 호출", "둘째 호출", "마지막 호출")],
    });

    expect(recordsOf(items)).toEqual([
      ["네", undefined],
      ["", "첫 호출"],
      ["답", "마지막 호출"],
    ]);
  });

  it("글이 같은 답이 되풀이되면 뒤에서부터 하나씩 짝짓는다", () => {
    const items = waitingItems({
      turns: [
        turn("b", "ai_user", "질문 1", 4),
        turn("b", "ai_assistant", "확인했습니다", 5),
        turn("b", "ai_user", "질문 2", 6),
        turn("b", "ai_assistant", "확인했습니다", 7),
      ],
      messages: [
        user("질문 1"),
        answer("확인했습니다"),
        user("질문 2"),
        answer("확인했습니다"),
      ],
      turnRecords: [record(1, "첫째"), record(2, "둘째 턴")],
    });

    expect(recordsOf(items).slice(1)).toEqual([
      ["확인했습니다", "첫째"],
      ["확인했습니다", "둘째 턴"],
    ]);
  });

  it("스레드에 없는 답의 기록을 앞 노드의 같은 답에 붙이지 않는다", () => {
    const items = waitingItems({
      turns: [
        turn("b", "ai_user", "질문", 4),
        turn("b", "ai_assistant", "네", 5),
      ],
      messages: [user("첫 질문"), answer("네"), user("질문"), answer("네")],
      turnRecords: [record(1, "첫째"), record(2, "둘째 턴")],
    });

    expect(recordsOf(items)).toEqual([
      ["네", undefined],
      ["네", "둘째 턴"],
    ]);
  });

  it("앞 메시지가 지워진 대화에서 마지막 질문에 답이 없으면 기록을 그 앞 답에 붙인다", () => {
    const items = waitingItems({
      turns: [...twoTurns, turn("b", "ai_user", "질문 3", 8)],
      messages: [...twoTurnMessages.slice(2), user("질문 3")],
      turnRecords: [record(2, "둘째 턴")],
    });

    expect(recordsOf(items)).toEqual([
      ["네", undefined],
      ["답 1", undefined],
      ["답 2", "둘째 턴"],
    ]);
  });

  it("기록이 없으면 답에 빈 기록을 붙이지 않는다", () => {
    const items = waitingItems({ turns: twoTurns, messages: twoTurnMessages });

    expect(items.at(-1)).not.toHaveProperty("requestPayload");
  });
});
