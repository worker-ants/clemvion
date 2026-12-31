import { describe, expect, it } from "vitest";
import type { ConversationItem } from "@/lib/stores/execution-store";
import type { PresentationPayload } from "../conversation-utils";
import {
  attachPresentations,
  currentShownTurn,
  nextCustomerTurn,
  isLastTurnOpen,
  isOwnAnswer,
  matchTurnRecords,
  ragDeltasByShownTurn,
  turnsOfItems,
  turnsOfMessages,
} from "../node-turns";
import type { RagSource, TurnRagDelta } from "../rag-types";

const FORM_SUBMITTED = JSON.stringify({ ok: true, type: "form_submitted" });
const FORM_CANCELLED = JSON.stringify({ ok: false, type: "cancelled" });

const u = (content = "질문") => ({ role: "user", content });
const a = (...callIds: string[]) => ({
  role: "assistant",
  content: "답",
  ...(callIds.length > 0
    ? { toolCalls: callIds.map((id) => ({ id, name: "tool" })) }
    : {}),
});
const r = (toolCallId: string, content = "{}") => ({
  role: "tool",
  toolCallId,
  content,
});

const user = (turnIndex: number): ConversationItem => ({
  type: "user",
  content: "질문",
  turnIndex,
});
const ai = (turnIndex: number, callsTools = false): ConversationItem => ({
  type: "assistant",
  content: "답",
  turnIndex,
  ...(callsTools ? { assistantToolCalls: [{ name: "tool" }] } : {}),
});
const tool = (
  turnIndex: number,
  toolCallId: string,
  toolResult: unknown = {},
): ConversationItem => ({
  type: "tool",
  content: "tool",
  turnIndex,
  toolCallId,
  toolResult,
});

/** 다른 노드 실행이 만든 항목 */
const other = (item: ConversationItem): ConversationItem => ({
  ...item,
  isFromOtherRow: true,
});

const card = (toolCallId: string): PresentationPayload => ({
  type: "table",
  toolCallId,
  renderedAt: "2026-12-31T00:00:00.000Z",
  payload: {},
});
/** 카드가 붙은 자리를 「항목 자리 → 카드 ID」로 줄인다. */
const cardsAt = (items: readonly ConversationItem[]) =>
  Object.fromEntries(
    items.flatMap((item, at) =>
      item.presentations
        ? [[at, item.presentations.map((p) => p.toolCallId)]]
        : [],
    ),
  );

const source = (chunkId: string): RagSource => ({
  chunkId,
  documentId: `doc-${chunkId}`,
  documentName: `${chunkId}.md`,
  content: "",
  score: 1,
});
const delta = (turnIndex: number, ...chunkIds: string[]): TurnRagDelta => ({
  turnIndex,
  ragSources: chunkIds.map(source),
  ragDiagnostics: null,
});

describe("turnsOfMessages — 저장된 메시지에서 노드의 턴을 센다", () => {
  it("사용자 메시지마다 턴이 시작하고 도구를 부른 AI 메시지도 같은 턴이다", () => {
    expect(
      turnsOfMessages([u(), a("c1"), r("c1"), a(), u(), a()]),
    ).toEqual([
      { shownTurnIndex: 1, assistantAt: [1, 3] },
      { shownTurnIndex: 2, assistantAt: [5] },
    ]);
  });

  it("폼 제출은 새 턴이고 화면의 턴 번호는 그대로다", () => {
    expect(
      turnsOfMessages([u(), a("f1"), r("f1", FORM_SUBMITTED), a(), u(), a()]),
    ).toEqual([
      { shownTurnIndex: 1, assistantAt: [1] },
      { shownTurnIndex: 1, assistantAt: [3] },
      { shownTurnIndex: 2, assistantAt: [5] },
    ]);
  });

  it("폼 제출이 아닌 도구 결과는 본문에 form_submitted 가 있어도 새 턴이 아니다", () => {
    const found = JSON.stringify({ type: "text", text: "form_submitted" });
    expect(turnsOfMessages([u(), a("s1"), r("s1", found), a()])).toEqual(
      turnsOfMessages([u(), a("s1"), r("s1"), a()]),
    );
  });

  it("폼 대신 메시지를 보내면 그 메시지로 한 턴만 는다", () => {
    expect(
      turnsOfMessages([u(), a("f1"), r("f1", FORM_CANCELLED), u(), a()]),
    ).toEqual([
      { shownTurnIndex: 1, assistantAt: [1] },
      { shownTurnIndex: 2, assistantAt: [4] },
    ]);
  });

  it("답이 끝난 뒤 사용자 메시지 없이 이어진 AI 메시지는 새 턴이다", () => {
    expect(turnsOfMessages([u(), a(), a(), u(), a()])).toEqual([
      { shownTurnIndex: 1, assistantAt: [1] },
      { shownTurnIndex: 1, assistantAt: [2] },
      { shownTurnIndex: 2, assistantAt: [4] },
    ]);
  });

  it("주입된 메시지는 세지 않는다", () => {
    const injected = (message: ReturnType<typeof u>) => ({
      ...message,
      source: "injected" as const,
    });
    expect(turnsOfMessages([injected(u()), injected(a()), u(), a()])).toEqual([
      { shownTurnIndex: 1, assistantAt: [3] },
    ]);
  });

  it("사용자 메시지 없이 시작한 대화의 첫 AI 메시지는 첫 턴이다", () => {
    expect(turnsOfMessages([{ role: "system" }, a(), u(), a()])).toEqual([
      { shownTurnIndex: 1, assistantAt: [1] },
      { shownTurnIndex: 1, assistantAt: [3] },
    ]);
  });
});

describe("turnsOfItems — 화면 항목에서 노드의 턴을 센다", () => {
  it("메시지로 셀 때와 같다", () => {
    expect(
      turnsOfItems([
        user(1),
        ai(1, true),
        tool(1, "f1", { ok: true, type: "form_submitted" }),
        ai(1),
        user(2),
        ai(2),
      ]),
    ).toEqual([
      { shownTurnIndex: 1, assistantAt: [1] },
      { shownTurnIndex: 1, assistantAt: [3] },
      { shownTurnIndex: 2, assistantAt: [5] },
    ]);
  });

  it("도구 행 없이 폼 제출 카드만 보여도 새 턴으로 센다", () => {
    expect(
      turnsOfItems([
        user(1),
        ai(1, true),
        {
          type: "presentation",
          content: "제출",
          turnIndex: 0,
          presentation: { nodeLabel: "AI", interactionType: "form_submitted" },
        },
        ai(1),
      ]),
    ).toEqual([
      { shownTurnIndex: 1, assistantAt: [1] },
      { shownTurnIndex: 1, assistantAt: [3] },
    ]);
  });
});

describe("turnsOfItems — 다른 노드 실행의 항목", () => {
  it("사용자 메시지는 화면의 턴 번호만 올리고 답은 세지 않는다", () => {
    const items = [
      other(user(1)),
      other(ai(1)),
      other(user(2)),
      other(ai(2)),
      user(3),
      ai(3),
    ];
    expect(turnsOfItems(items)).toEqual([
      { shownTurnIndex: 3, assistantAt: [5] },
    ]);
  });

  it("앞 노드가 넘긴 메시지에 답하면 그 메시지의 턴 번호를 함께 쓴다", () => {
    const items = [
      other(user(1)),
      other(ai(1)),
      other(user(2)),
      other(ai(2)),
      ai(2),
      user(3),
      ai(3),
    ];
    expect(turnsOfItems(items)).toEqual([
      { shownTurnIndex: 2, assistantAt: [4] },
      { shownTurnIndex: 3, assistantAt: [6] },
    ]);
  });

  it("다른 노드 실행의 폼 제출은 턴을 늘리지 않는다", () => {
    const submitted: ConversationItem = {
      type: "presentation",
      content: "",
      turnIndex: 0,
      presentation: { nodeLabel: "폼", interactionType: "form_submitted" },
    };
    // 도구를 부른 답 뒤라 자기 항목이면 새 턴이 시작한다.
    const items = [user(1), ai(1, true), submitted, ai(1)];
    expect(turnsOfItems(items)).toHaveLength(2);
    expect(turnsOfItems(items.with(2, other(submitted)))).toHaveLength(1);
  });
});

describe("currentShownTurn — 화면의 지금 턴 번호를 센다", () => {
  const injected = (item: ConversationItem) => ({ ...item, isInjected: true });

  it.each<{ name: string; items: ConversationItem[]; turn: number }>([
    { name: "빈 목록이면 첫 턴이다", items: [], turn: 1 },
    {
      name: "주입된 고객 메시지는 세지 않는다",
      items: [injected(user(1)), injected(user(1))],
      turn: 1,
    },
    {
      name: "마지막 고객 메시지의 번호가 한 칸 작아도 고객 메시지 수를 쓴다",
      items: [other(user(1)), other(ai(1)), user(2), ai(2), user(2)],
      turn: 3,
    },
    {
      name: "앞 메시지가 지워져 고객 메시지 수가 더 작으면 항목의 번호를 쓴다",
      items: [user(4), ai(4), tool(4, "t1")],
      turn: 4,
    },
    {
      name: "대화 항목이 아닌 것의 번호는 보지 않는다",
      items: [user(1), { type: "system_error", content: "오류", turnIndex: 9 }],
      turn: 1,
    },
  ])("$name", ({ items, turn }) => {
    expect(currentShownTurn(items)).toBe(turn);
  });
});

describe("nextCustomerTurn — 고객이 다음에 보낼 메시지의 턴 번호를 센다", () => {
  const injected = (item: ConversationItem) => ({ ...item, isInjected: true });

  it.each<{ name: string; items: ConversationItem[]; turn: number }>([
    { name: "빈 목록이면 첫 턴이다", items: [], turn: 1 },
    { name: "인사말만 있으면 첫 턴이다", items: [ai(1)], turn: 1 },
    {
      name: "주입된 고객 메시지만 있으면 첫 턴이다",
      items: [injected(user(1)), injected(user(1))],
      turn: 1,
    },
    { name: "지금 턴 다음 번호다", items: [user(1), ai(1)], turn: 2 },
    {
      name: "앞 메시지가 지워진 대화는 남은 번호에 이어서 센다",
      items: [user(4), ai(4), tool(4, "t1")],
      turn: 5,
    },
    {
      name: "고객 메시지가 모두 지워지고 답만 남아도 남은 번호에 이어서 센다",
      items: [ai(4)],
      turn: 5,
    },
  ])("$name", ({ items, turn }) => {
    expect(nextCustomerTurn(items)).toBe(turn);
  });
});

describe("isOwnAnswer", () => {
  it.each([
    ["이 노드 실행의 답", ai(1), true],
    ["다른 노드 실행의 답", other(ai(1)), false],
    ["앞 노드에서 주입한 답", { ...ai(1), isInjected: true }, false],
    ["사용자 메시지", user(1), false],
    ["도구 항목", tool(1, "c1"), false],
  ])("%s", (_label, item, expected) => {
    expect(isOwnAnswer(item)).toBe(expected);
  });
});

describe("matchTurnRecords — 턴 기록을 노드의 턴에 맞춘다", () => {
  const records = (...turnIndexes: number[]) =>
    turnIndexes.map((turnIndex) => ({ turnIndex }));
  /** 맞춘 결과를 「기록 번호 → AI 메시지 자리」로 줄인다. */
  const matched = (
    turns: ReturnType<typeof turnsOfMessages>,
    entries: { turnIndex: number }[],
    lastTurnOpen = false,
  ) =>
    matchTurnRecords(turns, entries, lastTurnOpen).map(({ turn, record }) => [
      record.turnIndex,
      turn.assistantAt,
    ]);

  it("지운 메시지가 없으면 기록의 번호가 노드의 턴 순서다", () => {
    const turns = turnsOfMessages([
      u(),
      a("f1"),
      r("f1", FORM_SUBMITTED),
      a(),
      u(),
      a(),
    ]);
    expect(matched(turns, records(1, 2, 3))).toEqual([
      [1, [1]],
      [2, [3]],
      [3, [5]],
    ]);
  });

  it("앞 메시지가 지워졌으면 마지막 기록부터 거꾸로 맞추고 짝이 없는 기록은 버린다", () => {
    const turns = turnsOfMessages([u(), a(), u(), a()]);
    expect(matched(turns, records(6, 7, 8))).toEqual([
      [7, [1]],
      [8, [3]],
    ]);
  });

  it("기록이 앞 턴에만 있으면 뒤 턴에 붙이지 않는다", () => {
    const turns = turnsOfMessages([u(), a(), u(), a()]);
    expect(matched(turns, records(1))).toEqual([[1, [1]]]);
  });

  it("중간 기록이 빠져 있어도 남은 기록의 자리는 그대로다", () => {
    const turns = turnsOfMessages([u(), a(), u(), a(), u(), a()]);
    expect(matched(turns, records(1, 3))).toEqual([
      [1, [1]],
      [3, [5]],
    ]);
  });

  it("답이 없는 마지막 사용자 메시지도 처리한 턴이면 그 기록을 앞 답에 붙이지 않는다", () => {
    const turns = turnsOfMessages([u(), a(), u()]);
    expect(matched(turns, records(6, 7))).toEqual([
      [6, [1]],
      [7, []],
    ]);
  });

  it("마지막 사용자 메시지를 처리하는 중이면 마지막 기록은 앞 답의 것이다", () => {
    const turns = turnsOfMessages([u(), a(), u()]);
    expect(matched(turns, records(6, 7), true)).toEqual([[7, [1]]]);
  });

  it("기록이 없으면 빈 목록이다", () => {
    expect(matched(turnsOfMessages([u(), a()]), [])).toEqual([]);
  });
});

describe("isLastTurnOpen", () => {
  it.each([
    ["resumed", true],
    ["waiting_for_input", true],
    ["ended", false],
    [undefined, false],
  ])("상태가 %s 이면 %s 다", (status, expected) => {
    expect(isLastTurnOpen({ config: {}, output: {}, status })).toBe(expected);
  });

  it("출력이 없으면 처리를 마친 것으로 본다", () => {
    expect(isLastTurnOpen(null)).toBe(false);
  });
});

describe("attachPresentations — 카드를 띄운 턴의 마지막 AI 메시지에 붙인다", () => {
  const items = [
    user(1),
    ai(1, true),
    tool(1, "t1"),
    ai(1),
    user(2),
    ai(2, true),
    tool(2, "t2"),
    ai(2),
  ];

  it("턴마다 그 턴의 카드를 붙인다", () => {
    const next = attachPresentations(items, [card("t1"), card("t2")], "first");
    expect(cardsAt(next)).toEqual({ 3: ["t1"], 7: ["t2"] });
  });

  it("폼을 띄운 턴의 카드는 폼을 부른 AI 메시지에 붙인다", () => {
    const next = attachPresentations(
      [
        user(1),
        ai(1, true),
        tool(1, "t1"),
        tool(1, "f1", { ok: true, type: "form_submitted" }),
        ai(1, true),
        tool(1, "t2"),
        ai(1),
      ],
      [card("t1"), card("f1"), card("t2")],
      "first",
    );
    expect(cardsAt(next)).toEqual({ 1: ["t1", "f1"], 6: ["t2"] });
  });

  it("도구 항목이 없는 카드는 정한 쪽의 AI 메시지에 붙인다", () => {
    const missing = [card("gone")];
    expect(cardsAt(attachPresentations(items, missing, "first"))).toEqual({
      1: ["gone"],
    });
    expect(cardsAt(attachPresentations(items, missing, "last"))).toEqual({
      7: ["gone"],
    });
  });

  it("이미 붙어 있는 카드 뒤에 더하고 받은 항목은 바꾸지 않는다", () => {
    const shown = items.map((item, at) =>
      at === 3 ? { ...item, presentations: [card("t0")] } : item,
    );
    const next = attachPresentations(shown, [card("t1")], "last");
    expect(cardsAt(next)).toEqual({ 3: ["t0", "t1"] });
    expect(cardsAt(shown)).toEqual({ 3: ["t0"] });
    expect(next[7]).toBe(shown[7]);
  });

  it("붙일 카드나 AI 메시지가 없으면 받은 목록을 그대로 돌려준다", () => {
    expect(attachPresentations(items, [], "last")).toBe(items);
    const onlyUser = [user(1)];
    expect(attachPresentations(onlyUser, [card("t1")], "last")).toBe(onlyUser);
  });

  it("다른 노드 실행의 AI 메시지에는 붙이지 않는다", () => {
    const items = [other(user(1)), other(ai(1)), user(2), ai(2)];
    expect(cardsAt(attachPresentations(items, [card("t1")], "first"))).toEqual({
      3: ["t1"],
    });
  });

  it("주입된 AI 메시지에는 붙이지 않는다", () => {
    const next = attachPresentations(
      [{ ...ai(1), isInjected: true }, user(1), ai(1)],
      [card("gone")],
      "first",
    );
    expect(cardsAt(next)).toEqual({ 2: ["gone"] });
  });
});

describe("ragDeltasByShownTurn — 검색 기록의 번호를 화면의 턴 번호로 바꾼다", () => {
  const withForm = [
    user(1),
    ai(1, true),
    tool(1, "f1", { ok: true, type: "form_submitted" }),
    ai(1),
    user(2),
    ai(2),
  ];

  it("폼 제출로 시작한 턴의 청크는 앞 사용자 메시지의 턴에 중복 없이 합친다", () => {
    const shown = ragDeltasByShownTurn(
      withForm,
      [delta(1, "k1", "k2"), delta(2, "k2", "k3"), delta(3, "k4")],
      false,
    );
    expect(
      shown.map((d) => [d.turnIndex, d.ragSources.map((s) => s.chunkId)]),
    ).toEqual([
      [1, ["k1", "k2", "k3"]],
      [2, ["k4"]],
    ]);
  });

  it("합친 턴의 검색 진단도 함께 센다", () => {
    const diagnostics = (queriesUsed: string[], resultCount: number) => ({
      attempted: true,
      searchedKbCount: 1,
      queriesUsed,
      resultCount,
    });
    const [first] = ragDeltasByShownTurn(
      withForm,
      [
        { ...delta(1), ragDiagnostics: diagnostics(["배송"], 0) },
        { ...delta(2, "k1"), ragDiagnostics: diagnostics(["환불"], 1) },
        delta(3),
      ],
      false,
    );
    expect(first.ragDiagnostics).toEqual({
      attempted: true,
      searchedKbCount: 1,
      queriesUsed: ["배송", "환불"],
      resultCount: 1,
    });
  });

  it("화면에 AI 메시지가 없으면 받은 기록을 그대로 돌려준다", () => {
    const deltas = [delta(1, "k1")];
    expect(ragDeltasByShownTurn([], deltas, false)).toBe(deltas);
  });

  it("다른 노드 실행의 답은 건너뛰고 자기 턴 번호로 바꾼다", () => {
    const before = [other(user(1)), other(ai(1)), other(user(2)), other(ai(2))];
    const deltas = [delta(1, "k1")];
    const shownTurns = (items: ConversationItem[]) =>
      ragDeltasByShownTurn(items, deltas, false).map((d) => d.turnIndex);
    expect(shownTurns([...before, user(3), ai(3)])).toEqual([3]);
    expect(shownTurns([...before, ai(2)])).toEqual([2]);
  });

  it("다른 노드 실행의 답만 있으면 받은 기록을 그대로 돌려준다", () => {
    const deltas = [delta(1, "k1")];
    const items = [other(user(1)), other(ai(1)), user(2)];
    expect(ragDeltasByShownTurn(items, deltas, true)).toBe(deltas);
  });
});
