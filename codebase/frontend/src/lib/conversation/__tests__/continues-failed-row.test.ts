import { describe, expect, it } from "vitest";
import type { ConversationTurn } from "../conversation-utils";
import { ownRowOf } from "../continues-failed-row";

const at = (second: number) =>
  `2026-12-31T00:00:${String(second).padStart(2, "0")}.000Z`;
const say = (second: number, source: "ai_user" | "ai_assistant") =>
  ({
    seq: second,
    nodeId: "ai-1",
    nodeLabel: "AI",
    nodeType: "ai_agent",
    source,
    text: "글",
    timestamp: at(second),
  }) satisfies ConversationTurn;
/** `second` 초에 묻고 1초 뒤에 답한 턴 */
const answered = (second: number) => [
  say(second, "ai_user"),
  say(second + 1, "ai_assistant"),
];
const messages = (answers: number) =>
  Array.from({ length: answers }, () => [
    { role: "user", content: "글" },
    { role: "assistant", content: "글" },
  ]).flat();
const row = (second: number, status: string, nodeId = "ai-1") => ({
  nodeExecutionId: `row-${second}`,
  nodeId,
  status,
  startedAt: at(second),
});

// CLE-EXEC-PREVIEW-STORE 「다른 노드 실행의 항목」 「이어 가는 행」
describe("ownRowOf — 대기 행이 이어 가는 대화의 시작", () => {
  const startOf = (
    startedAt: number,
    answers: number,
    turns: ConversationTurn[],
    rows: ReturnType<typeof row>[],
  ) =>
    ownRowOf(
      { nodeId: "ai-1", startedAt: at(startedAt) },
      messages(answers),
      turns,
      rows,
    ).startedAt;

  it("자기 답만 있으면 대기 행의 시작 시각이다", () => {
    const turns = [...answered(1), ...answered(11)];
    const rows = [row(0, "failed"), row(10, "waiting_for_input")];
    expect(startOf(10, 1, turns, rows)).toBe(at(10));
  });

  it("마지막 턴을 재시도한 행은 실패한 행의 시작 시각까지 거슬러 간다", () => {
    const turns = [...answered(1), say(3, "ai_user"), say(12, "ai_assistant")];
    const rows = [row(0, "failed"), row(10, "waiting_for_input")];
    expect(startOf(10, 2, turns, rows)).toBe(at(0));
  });

  it("재시도를 되풀이하면 첫 행까지 거슬러 가고 반복의 앞 회차에서 멈춘다", () => {
    const turns = [...answered(1), ...answered(11), say(32, "ai_assistant")];
    const rows = [
      row(0, "failed"),
      row(10, "failed"),
      row(20, "failed"),
      row(30, "waiting_for_input"),
    ];
    expect(startOf(30, 2, turns, rows)).toBe(at(10));
  });

  it("답 없이 실패한 턴은 세지 않는다", () => {
    // 대기의 메시지에도 스레드에도 답 없는 고객 메시지가 하나 더 있다.
    const turns = [...answered(1), say(11, "ai_user"), say(12, "ai_assistant")];
    const rows = [row(0, "failed"), row(10, "waiting_for_input")];
    const stored = [{ role: "user", content: "글" }, ...messages(1)];
    expect(
      ownRowOf({ nodeId: "ai-1", startedAt: at(10) }, stored, turns, rows)
        .startedAt,
    ).toBe(at(10));
  });

  // 도구를 부른 AI 메시지는 `includeToolTurns` 를 켠 노드만 스레드에 쌓는다.
  it.each([
    ["스레드에 도구 턴이 없어도", []],
    [
      "스레드에 도구 턴이 있어도",
      [{ ...say(12, "ai_assistant"), text: "", toolCalls: [{ name: "render_form" }] }],
    ],
  ])("%s 폼을 띄우고 기다리는 턴은 답으로 세지 않는다", (_label, toolTurns) => {
    const turns = [...answered(1), say(11, "ai_user"), ...toolTurns];
    const rows = [row(0, "failed"), row(10, "waiting_for_input")];
    const stored = [
      { role: "user", content: "글" },
      { role: "assistant", content: "", toolCalls: [{ name: "render_form" }] },
    ];
    expect(
      ownRowOf({ nodeId: "ai-1", startedAt: at(10) }, stored, turns, rows)
        .startedAt,
    ).toBe(at(10));
  });

  it("재시도한 행이 폼을 띄우고 기다리면 실패한 행부터다", () => {
    const turns = [
      ...answered(1),
      say(11, "ai_user"),
      { ...say(12, "ai_assistant"), text: "", toolCalls: [{ name: "render_form" }] },
    ];
    const rows = [row(0, "failed"), row(10, "waiting_for_input")];
    const stored = [
      ...messages(1),
      { role: "user", content: "글" },
      { role: "assistant", content: "", toolCalls: [{ name: "render_form" }] },
    ];
    expect(
      ownRowOf({ nodeId: "ai-1", startedAt: at(10) }, stored, turns, rows)
        .startedAt,
    ).toBe(at(0));
  });

  it("노드가 앞 노드에서 이어받은 메시지는 답으로 세지 않는다", () => {
    const turns = [...answered(1), say(11, "ai_user")];
    const rows = [row(0, "failed"), row(10, "waiting_for_input")];
    const stored = [
      { role: "assistant", content: "글", source: "injected" as const },
      { role: "user", content: "글" },
    ];
    expect(
      ownRowOf({ nodeId: "ai-1", startedAt: at(10) }, stored, turns, rows)
        .startedAt,
    ).toBe(at(10));
  });

  it("다른 노드의 행이나 성공한 행으로는 거슬러 가지 않는다", () => {
    const turns = [...answered(1), ...answered(11)];
    const rows = [row(0, "completed"), row(5, "failed", "ai-2"), row(10, "waiting_for_input")];
    expect(startOf(10, 2, turns, rows)).toBe(at(10));
  });

  it("대기 행보다 늦게 시작한 실패 행으로는 거슬러 가지 않는다", () => {
    const rows = [row(10, "waiting_for_input"), row(20, "failed")];
    expect(startOf(10, 2, answered(11), rows)).toBe(at(10));
  });

  it("앞 답이 스레드에서 지워져 수가 끝내 같아지지 않으면 가장 앞선 실패 행에서 멈춘다", () => {
    const rows = [row(0, "failed"), row(10, "waiting_for_input")];
    expect(startOf(10, 9, answered(11), rows)).toBe(at(0));
  });

  it.each([
    ["메시지가 없으면", { nodeId: "ai-1", startedAt: at(10) }, undefined],
    ["시작 시각을 모르면", { nodeId: "ai-1" }, messages(2)],
  ])("%s 받은 행을 그대로 쓴다", (_label, waiting, stored) => {
    const rows = [row(0, "failed")];
    expect(ownRowOf(waiting, stored, answered(1), rows)).toBe(waiting);
  });
});
