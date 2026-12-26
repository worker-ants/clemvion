import { describe, expect, it } from "vitest";
import type { DisplayMessage } from "./conversation";
import { addDisplayMessage, isAnswerShown, isBeforeThread, mergeMessages } from "./message-order";

const user = (text: string, at?: number, nodeId = "sop"): DisplayMessage => ({ role: "user", text, source: "ai_user", nodeId, at });
const bot = (text: string, at?: number, nodeId = "sop"): DisplayMessage => ({ role: "assistant", text, source: "ai_assistant", nodeId, at });
/** 이벤트로 온 AI 답. */
const liveBot = (text: string, at?: number, nodeId = "sop"): DisplayMessage => ({ ...bot(text, at, nodeId), source: "live" });
/** 보낸 직후 그린 고객 말풍선. 서버 시각이 없다. */
const optimistic = (text: string): DisplayMessage => ({ role: "user", text, source: "live" });
const display = (name: string, at?: number, nodeId = "show"): DisplayMessage => ({
  role: "assistant",
  text: "",
  source: "live",
  presentations: [{ output: { rendered: name } }],
  nodeId,
  at,
  displayOnly: true,
});
const names = (messages: DisplayMessage[]) =>
  messages.map((m) => (m.displayOnly ? `[${(m.presentations?.[0].output as { rendered: string }).rendered}]` : m.text));

describe("addDisplayMessage — 표시물의 자리", () => {
  it("받은 메시지 가운데 가장 늦으면 시각이 없는 말풍선 뒤, 맨 끝에 붙인다", () => {
    expect(names(addDisplayMessage([bot("답", 10), optimistic("질문")], display("표", 20)))).toEqual(["답", "질문", "[표]"]);
  });
  it("앞선 시각이면 제 자리에 끼운다", () => {
    const thread = [user("q1", 10), bot("a1", 20), user("q2", 30)];
    expect(names(addDisplayMessage(thread, display("표", 25)))).toEqual(["q1", "a1", "[표]", "q2"]);
    expect(names(addDisplayMessage(thread, display("환영", 5)))).toEqual(["[환영]", "q1", "a1", "q2"]);
  });
  it("앞 노드의 답과 시각이 같으면 그 뒤에 둔다", () => {
    expect(names(addDisplayMessage([bot("a1", 20), user("q2", 30)], display("표", 20)))).toEqual(["a1", "[표]", "q2"]);
  });
  it("같은 이벤트가 다시 오면 그대로 두고, 같은 노드가 다시 낸 결과는 더한다", () => {
    const once = addDisplayMessage([user("q1", 10)], display("표", 20));
    expect(addDisplayMessage(once, display("표", 20))).toBe(once);
    expect(names(addDisplayMessage(once, display("표", 21)))).toEqual(["q1", "[표]", "[표]"]);
    expect(names(addDisplayMessage(once, display("차트", 20, "chart")))).toEqual(["q1", "[표]", "[차트]"]);
  });
  it("가장 늦은 메시지와 시각이 같으면 시각이 없는 말풍선 뒤에 붙인다", () => {
    expect(names(addDisplayMessage([bot("답", 10), optimistic("질문")], display("표", 10)))).toEqual(["답", "질문", "[표]"]);
  });
  it("스레드 항목 하나라도 시각을 모르면 그리지 않는다", () => {
    const thread = [user("q1", 10), bot("a1")];
    expect(addDisplayMessage(thread, display("표", 20))).toBe(thread);
  });
});

describe("mergeMessages — 표시물이 있는 화면과 스냅샷", () => {
  it("표시물은 길이에 넣지 않는다", () => {
    const local = [optimistic("q1"), display("표", 15), display("차트", 16, "chart")];
    const merged = mergeMessages(local, [user("q1", 10)]);
    expect(names(merged)).toEqual(["q1", "[표]", "[차트]"]);
    // 스냅샷을 골랐으므로 낙관적 말풍선 자리에 스레드 항목이 있다.
    expect(merged[0].source).toBe("ai_user");
  });
  it("스냅샷에 새로 들어온 답을 표시물 앞에 둔다", () => {
    expect(names(mergeMessages([optimistic("q1"), display("표", 15)], [user("q1", 10), bot("a1", 14, "answer")]))).toEqual([
      "q1",
      "a1",
      "[표]",
    ]);
  });
  it("스냅샷이 짧으면 화면을 그대로 둔다", () => {
    const local = [user("q1", 10), liveBot("스레드에 없는 답", 12), display("표", 15)];
    expect(mergeMessages(local, [user("q1", 10)])).toBe(local);
  });
  it("스레드에 아무것도 없어도 표시물은 남는다", () => {
    expect(names(mergeMessages([display("환영", 5)], []))).toEqual(["[환영]"]);
  });
  it("스냅샷의 순서를 알 수 없으면 표시물을 뺀다", () => {
    expect(names(mergeMessages([display("표", 15)], [user("q1"), bot("a1", 20)]))).toEqual(["q1", "a1"]);
  });
});

describe("isAnswerShown — 다시 온 답", () => {
  const thread = [user("q1", 10), bot("a1", 20)];
  it("스레드의 마지막 항목보다 앞섰으면 이미 보인 답이다", () => {
    expect(isAnswerShown(thread, { text: "다른 글", nodeId: "x", at: 19 })).toBe(true);
  });
  it("조금 늦어도 마지막 답과 노드 · 글이 같으면 이미 보인 답이다", () => {
    expect(isAnswerShown(thread, { text: "a1", nodeId: "sop", at: 21 })).toBe(true);
    expect(isAnswerShown([...thread, display("표", 22)], { text: "a1", nodeId: "sop", at: 21 })).toBe(true);
  });
  it("이벤트 글의 입력 표시는 스레드 글처럼 떼고 견준다", () => {
    expect(isAnswerShown(thread, { text: "[user-input]a1[/user-input]", nodeId: "sop", at: 21 })).toBe(true);
  });
  it.each([
    ["글이 다르다", { text: "a2", nodeId: "sop", at: 21 }],
    ["노드가 다르다", { text: "a1", nodeId: "other", at: 21 }],
    ["시각을 모른다", { text: "a1", nodeId: "sop", at: undefined }],
  ])("%s → 새 답이다", (_name, answer) => {
    expect(isAnswerShown(thread, answer)).toBe(false);
  });
  it("마지막이 고객 메시지면 글과 노드가 같아도 새 답이다", () => {
    expect(isAnswerShown([user("네", 10)], { text: "네", nodeId: "sop", at: 11 })).toBe(false);
  });
  it("노드를 모르는 마지막 답은 노드를 모르는 새 답과 같다고 보지 않는다", () => {
    const unknown: DisplayMessage = { role: "assistant", text: "a1", source: "ai_assistant", at: 20 };
    expect(isAnswerShown([unknown], { text: "a1", at: 21 })).toBe(false);
  });
  it("고객이 새로 보낸 뒤 온 같은 글은 새 답이다", () => {
    expect(isAnswerShown([...thread, optimistic("q1")], { text: "a1", nodeId: "sop", at: 40 })).toBe(false);
  });
  it("이벤트로 그린 답은 같은 이벤트일 때만 이미 보인 답이다", () => {
    const live = [optimistic("q1"), liveBot("a1", 21)];
    expect(isAnswerShown(live, { text: "a1", nodeId: "sop", at: 21 })).toBe(true);
    expect(isAnswerShown(live, { text: "a1", nodeId: "sop", at: 30 })).toBe(false);
  });
});

describe("isBeforeThread", () => {
  it("스레드 항목의 시각만 본다", () => {
    expect(isBeforeThread([user("q1", 10), liveBot("a1", 30)], 20)).toBe(false);
    expect(isBeforeThread([user("q1", 10), bot("a1", 30)], 20)).toBe(true);
    expect(isBeforeThread([bot("a1", 30)], 30)).toBe(false);
    expect(isBeforeThread([bot("a1", 30)], undefined)).toBe(false);
  });
});
