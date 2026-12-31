import { describe, expect, it } from "vitest";
import type { SopTraceEvent } from "@/lib/sop-trace/sop-trace-events";
import type { ConversationItem } from "@/lib/stores/execution-store";
import {
  extractSopAgentResult,
  findSopLlmCallRecord,
  groupSopTraceTurns,
  isAiMadeSource,
  listSopTraceCases,
  summarizeSopTrace,
} from "../sop-trace-view-model";

let nextId = 1;
function ev(
  type: string,
  turnIndex: number,
  data: Record<string, unknown> = {},
  caseId: string | null = null,
  extra: Partial<SopTraceEvent> = {},
): SopTraceEvent {
  return {
    id: nextId++,
    type,
    executionId: "exec",
    nodeId: "node",
    nodeExecutionId: "ne",
    sessionId: "sess",
    turnIndex,
    caseId,
    bookId: "book",
    bookVersion: 3,
    at: `2026-12-11T00:00:0${turnIndex}.000Z`,
    data,
    ...extra,
  };
}

function turnOne(): SopTraceEvent[] {
  return [
    ev("turn_start", 1, {
      input: { kind: "message", text: "주문 취소해 주세요" },
      identity: { userId: "u1", verified: true, method: "hmac" },
      principal: "u1",
    }),
    ev("llm", 1, { op: "classify", model: "m-small", usage: { input: 10, output: 2 }, durationMs: 40, callIndex: 0 }),
    ev("concept", 1, { primary: "cancel", routed: "new_case" }),
    ev("case", 1, { status: "active", prev: null, concept: "cancel" }, "c-1"),
    ev("candidates", 1, { items: [], conditionFalse: [], selected: "proc.cancel", method: "single" }, "c-1"),
    ev("transition", 1, { kind: "entry", from: null, to: "proc.cancel", counted: false }, "c-1"),
    ev("llm", 1, { op: "extract", model: "m-small", durationMs: 30, callIndex: 1 }, "c-1"),
    ev("acquire", 1, { field: "orderNo", resolver: "extract", ok: true, source: "user", value: "20261201-1" }, "c-1"),
    ev("validation", 1, { layer: "schema", target: "orderNo", ok: true }, "c-1"),
    ev("automation", 1, { procedureId: "proc.cancel", level: "auto", raised: false }, "c-1"),
    ev("tool_call", 1, { callId: "k1", contractId: "orders.cancel", operation: "orders_cancel", effect: "update", args: {}, ok: true, attempt: 1, durationMs: 120, dryRun: true, replayed: false }, "c-1"),
    ev("case", 1, { status: "done", prev: "active" }, "c-1"),
    ev("llm", 1, { op: "compose", model: "m-big", durationMs: 200, callIndex: 2 }),
    ev("reply", 1, { text: "취소했어요" }),
    ev("turn_end", 1, { reason: "waiting", timings: { totalMs: 900, stages: {}, llmMs: 270, llmCalls: 3, toolMs: 120, toolCalls: 1 } }),
  ];
}

describe("groupSopTraceTurns", () => {
  it("턴마다 고객 입력 · 응답과 다섯 묶음으로 나눈다", () => {
    nextId = 1;
    const turns = groupSopTraceTurns(turnOne());
    expect(turns).toHaveLength(1);
    const [t] = turns;
    expect(t.turnIndex).toBe(1);
    expect(t.input).toEqual({ kind: "message", text: "주문 취소해 주세요" });
    expect(t.reply).toBe("취소했어요");
    expect(t.endReason).toBe("waiting");
    expect(t.bundles.map((b) => b.key)).toEqual([
      "cases",
      "procedures",
      "values",
      "validation",
      "tools",
    ]);
    const byKey = Object.fromEntries(t.bundles.map((b) => [b.key, b]));
    expect(byKey.cases.events.map((e) => e.type)).toEqual(["concept", "case", "case"]);
    expect(byKey.procedures.events.map((e) => e.type)).toEqual(["candidates", "transition"]);
    expect(byKey.values.events.map((e) => e.type)).toEqual(["acquire"]);
    expect(byKey.validation.events.map((e) => e.type)).toEqual(["validation", "automation"]);
    expect(byKey.tools.events.map((e) => e.type)).toEqual(["tool_call"]);
  });

  it("llm 이벤트는 그 결과를 쓴 다음 이벤트의 묶음에 들어가고 응답 작성은 응답에 붙는다", () => {
    nextId = 1;
    const [t] = groupSopTraceTurns(turnOne());
    const byKey = Object.fromEntries(t.bundles.map((b) => [b.key, b]));
    expect(byKey.cases.llm.map((e) => e.data.op)).toEqual(["classify"]);
    expect(byKey.values.llm.map((e) => e.data.op)).toEqual(["extract"]);
    expect(byKey.procedures.llm).toEqual([]);
    expect(t.replyLlm.map((e) => e.data.op)).toEqual(["compose"]);
  });

  it("결정 턴은 고객 입력 대신 결정을 읽고 approval 이벤트를 검증 결과 묶음에 넣는다", () => {
    nextId = 1;
    const [t] = groupSopTraceTurns([
      ev("turn_start", 3, { input: { kind: "approval", approvalRequestId: "ar-1", decision: "approved" } }),
      ev("case", 3, { status: "active", prev: "awaiting_approval" }, "c-1"),
      ev("confirm", 3, { actionId: "a-1", state: "confirmed" }, "c-1"),
      ev("approval", 3, { approvalRequestId: "ar-1", status: "approved", result: "executed" }, "c-1"),
      ev("turn_end", 3, { reason: "completed" }),
    ]);
    expect(t.input).toEqual({ kind: "approval", decision: "approved" });
    const validation = t.bundles.find((b) => b.key === "validation");
    expect(validation?.events.map((e) => e.type)).toEqual(["confirm", "approval"]);
  });

  it("넘김 · 한도 · 에러 · 미일치 · 노드 끝은 턴 끝 강조로 모은다", () => {
    nextId = 1;
    const events = [
      ev("turn_start", 2, { input: { kind: "message", text: "사람이랑 얘기할래요" } }),
      ev("unmatched", 2, { kind: "concept" }),
      ev("limit", 2, { counter: "transitions", value: 11, limit: 10 }),
      ev("error", 2, { scope: "tool", kind: "timeout", message: "늦음", retryable: true }),
      ev("handoff", 2, { reason: "customer_request", heldActions: [] }),
      ev("reply", 2, { text: "담당자에게 넘길게요" }),
      ev("turn_end", 2, { reason: "handoff", timings: { totalMs: 1 } }),
      ev("node_end", 2, { port: "handoff", handoffReason: "customer_request", cases: [], turns: 2 }),
    ];
    const [t] = groupSopTraceTurns(events);
    expect(t.highlights.map((e) => e.type)).toEqual([
      "unmatched",
      "limit",
      "error",
      "handoff",
      "node_end",
    ]);
    expect(t.bundles).toEqual([]);
  });

  it("턴은 turnIndex 오름차순이고 턴 시작이 없어도 묶는다", () => {
    nextId = 1;
    const events = [
      ev("turn_start", 2, { input: { kind: "message", text: "b" } }),
      ev("node_end", 3, { port: "user_ended", cases: [], turns: 2 }),
      ev("turn_start", 1, { input: { kind: "message", text: "a" } }),
    ];
    const turns = groupSopTraceTurns(events);
    expect(turns.map((t) => t.turnIndex)).toEqual([1, 2, 3]);
    expect(turns[2].input).toBeNull();
    expect(turns[2].highlights.map((e) => e.type)).toEqual(["node_end"]);
  });

  it("요청 건을 고르면 그 요청 건의 이벤트만 남기고 해당 없는 턴은 뺀다", () => {
    nextId = 1;
    const events = [
      ...turnOne(),
      ev("turn_start", 2, { input: { kind: "message", text: "배송지 바꿔 주세요" } }),
      ev("case", 2, { status: "active", concept: "address" }, "c-2"),
      ev("acquire", 2, { field: "addr", resolver: "extract", ok: false, reason: "missing" }, "c-2"),
      ev("reply", 2, { text: "새 주소를 알려 주세요" }),
    ];
    const turns = groupSopTraceTurns(events, { caseId: "c-2" });
    expect(turns.map((t) => t.turnIndex)).toEqual([2]);
    const all = turns[0].bundles.flatMap((b) => b.events);
    expect(all.every((e) => e.caseId === "c-2")).toBe(true);
    expect(turns[0].reply).toBe("새 주소를 알려 주세요");

    const first = groupSopTraceTurns(events, { caseId: "c-1" });
    expect(first.map((t) => t.turnIndex)).toEqual([1]);
    const byKey = Object.fromEntries(first[0].bundles.map((b) => [b.key, b]));
    // caseId 가 없는 개념 분류와 그 llm 은 빠진다
    expect(byKey.cases.events.map((e) => e.type)).toEqual(["case", "case"]);
    expect(byKey.cases.llm).toEqual([]);
    expect(byKey.values.llm.map((e) => e.data.op)).toEqual(["extract"]);
  });
});

describe("summarizeSopTrace", () => {
  it("이벤트로 승인 버전 · 턴 수 · 종료 사유 · 넘김 사유 · 검증된 고객을 정한다", () => {
    nextId = 1;
    const events = [
      ...turnOne(),
      ev("turn_start", 2, { input: { kind: "message", text: "x" }, identity: null, principal: null }, null, { bookVersion: 4 }),
      ev("handoff", 2, { reason: "approval_required", heldActions: [] }, null, { bookVersion: 4 }),
      ev("node_end", 2, { port: "handoff", handoffReason: "approval_required", cases: [], turns: 2 }, null, { bookVersion: 4 }),
    ];
    expect(summarizeSopTrace(events, null)).toEqual({
      bookVersion: 4,
      turnCount: 2,
      endReason: "handoff",
      handoffReason: "approval_required",
      verified: true,
    });
  });

  it("이벤트가 없으면 노드 출력 값을 쓴다", () => {
    expect(
      summarizeSopTrace([], {
        sessionId: "sess",
        endReason: "completed",
        definitionVersion: 7,
        turnCount: 5,
        cases: [],
        handoff: { reason: "limit" },
        principal: null,
      }),
    ).toEqual({
      bookVersion: 7,
      turnCount: 5,
      endReason: "completed",
      handoffReason: "limit",
      verified: null,
    });
  });

  it("고객 식별이 검증에 실패했으면 verified 는 false 다", () => {
    nextId = 1;
    const events = [
      ev("turn_start", 1, {
        input: { kind: "message", text: "x" },
        identity: { userId: "u1", verified: false, reason: "bad_signature" },
        principal: null,
      }),
    ];
    expect(summarizeSopTrace(events, null).verified).toBe(false);
  });
});

describe("listSopTraceCases", () => {
  it("노드 출력의 요청 건에 추적 이벤트의 최신 상태를 덮고 지운 요청 건은 뺀다", () => {
    nextId = 1;
    const events = [
      ev("case", 1, { status: "active", concept: "cancel" }, "c-1"),
      ev("case", 1, { status: "asking", concept: "address" }, "c-2"),
      ev("case", 2, { status: "done", prev: "active" }, "c-1"),
      ev("case", 2, { dropped: "stated" }, "c-3"),
      ev("acquire", 2, { field: "x", ok: true }, "c-4"),
    ];
    const cases = listSopTraceCases(events, [
      { caseId: "c-0", concept: "refund", status: "done" },
      { caseId: "c-3", concept: "noise", status: "active" },
    ]);
    expect(cases).toEqual([
      { caseId: "c-0", concept: "refund", status: "done" },
      { caseId: "c-1", concept: "cancel", status: "done" },
      { caseId: "c-2", concept: "address", status: "asking" },
      { caseId: "c-4", concept: null, status: null },
    ]);
  });
});

describe("listSopTraceCases — 승인 요청", () => {
  it("노드 출력의 승인 요청에 approval 이벤트의 최신 상태를 덮는다", () => {
    nextId = 1;
    const events = [
      ev("approval", 2, { approvalRequestId: "ar-1", status: "pending" }, "c-1"),
      ev("approval", 3, { approvalRequestId: "ar-1", status: "approved", result: "failed" }, "c-1"),
      ev("approval", 3, { approvalRequestId: "ar-2", status: "pending" }, "c-2"),
    ];
    const cases = listSopTraceCases(events, [
      { caseId: "c-1", concept: "cancel", status: "awaiting_approval", approval: { status: "pending", result: null } },
      { caseId: "c-3", concept: "refund", status: "cancelled", approval: { status: "rejected", result: null } },
    ]);
    expect(cases.map((c) => [c.caseId, c.approval])).toEqual([
      ["c-1", { status: "approved", result: "failed" }],
      ["c-3", { status: "rejected", result: null }],
      ["c-2", { status: "pending", result: null }],
    ]);
  });
});

describe("extractSopAgentResult", () => {
  it("cases[].approval 의 상태와 처리 결과를 읽고 없거나 모양이 틀리면 싣지 않는다", () => {
    const result = extractSopAgentResult({
      config: {},
      output: {
        result: {
          cases: [
            { caseId: "c-1", concept: "cancel", status: "done", approval: { approvalRequestId: "ar-1", status: "approved", decidedAt: "2026-12-20T00:00:00.000Z", result: "executed" } },
            { caseId: "c-2", concept: "cancel", status: "cancelled", approval: { approvalRequestId: "ar-2", status: "rejected", decidedAt: null } },
            { caseId: "c-3", concept: "cancel", status: "active", approval: null },
            { caseId: "c-4", concept: "cancel", status: "active", approval: "x" },
          ],
        },
      },
    });
    expect(result?.cases).toStrictEqual([
      { caseId: "c-1", concept: "cancel", status: "done", approval: { status: "approved", result: "executed" } },
      { caseId: "c-2", concept: "cancel", status: "cancelled", approval: { status: "rejected", result: null } },
      { caseId: "c-3", concept: "cancel", status: "active" },
      { caseId: "c-4", concept: "cancel", status: "active" },
    ]);
  });

  it("구조화 출력의 output.result 를 읽는다", () => {
    const result = extractSopAgentResult({
      config: {},
      output: {
        result: {
          sessionId: "44444444-4444-4444-8444-444444444444",
          endReason: null,
          definitionVersion: 2,
          turnCount: 1,
          cases: [{ caseId: "c-1", concept: "cancel", status: "active", actions: [], values: {} }],
          handoff: null,
          principal: { userId: "u1", method: "hmac", source: null },
        },
      },
      meta: {},
      status: "waiting_for_input",
    });
    expect(result).toEqual({
      sessionId: "44444444-4444-4444-8444-444444444444",
      endReason: null,
      definitionVersion: 2,
      turnCount: 1,
      cases: [{ caseId: "c-1", concept: "cancel", status: "active" }],
      handoff: null,
      principal: { userId: "u1" },
    });
  });

  it("출력이 없거나 모양이 다르면 null", () => {
    expect(extractSopAgentResult(null)).toBeNull();
    expect(extractSopAgentResult({ config: {}, output: "x" })).toBeNull();
  });
});

describe("isAiMadeSource", () => {
  it("llm-composed 와 user-classified 를 AI 가 만든 값으로 본다", () => {
    expect(isAiMadeSource("llm-composed")).toBe(true);
    expect(isAiMadeSource("user-classified")).toBe(true);
    expect(isAiMadeSource("user")).toBe(false);
    expect(isAiMadeSource("api")).toBe(false);
    expect(isAiMadeSource(undefined)).toBe(false);
  });
});

describe("findSopLlmCallRecord", () => {
  it("meta.turnDebug 의 같은 턴 llmCalls[callIndex] 를 찾는다", () => {
    const outputData = {
      config: {},
      output: { result: {} },
      meta: {
        turnDebug: [
          { turnIndex: 1, llmCalls: [{ requestPayload: { a: 1 }, responsePayload: { b: 1 } }] },
          {
            turnIndex: 2,
            llmCalls: [
              { requestPayload: { a: 2 }, responsePayload: { b: 2 } },
              { requestPayload: { a: 3 }, responsePayload: { b: 3 }, durationMs: 9 },
            ],
          },
        ],
      },
    };
    expect(findSopLlmCallRecord(outputData, undefined, 2, 1)).toEqual({
      requestPayload: { a: 3 },
      responsePayload: { b: 3 },
      durationMs: 9,
    });
    expect(findSopLlmCallRecord(outputData, undefined, 3, 0)).toBeNull();
  });

  it("기록이 없으면 대화 메시지의 호출 기록으로 찾는다", () => {
    const record = findSopLlmCallRecord(
      { config: {}, output: { result: {} } },
      [
        {
          type: "assistant",
          content: "hi",
          turnIndex: 1,
          requestPayload: { q: 1 },
          responsePayload: { r: 1 },
        } as never,
      ],
      1,
      0,
    );
    expect(record).toEqual({
      requestPayload: { q: 1 },
      responsePayload: { r: 1 },
      durationMs: undefined,
    });
  });

  it("앞 노드의 대화가 있으면 노드의 턴 순서로 기록을 찾는다", () => {
    const outputData = { config: {}, output: { result: {} } };
    const record = (name: string) => ({
      requestPayload: { q: name },
      responsePayload: { r: name },
    });
    const items: ConversationItem[] = [
      { type: "user", content: "질문 가", turnIndex: 1, isFromOtherRow: true },
      { type: "assistant", content: "답 가", turnIndex: 1, isFromOtherRow: true, ...record("가") },
      { type: "user", content: "질문 나", turnIndex: 2 },
      { type: "assistant", content: "답 나", turnIndex: 2, ...record("나") },
    ];
    expect(findSopLlmCallRecord(outputData, items, 1, 0)).toMatchObject(record("나"));
    // 노드의 두 번째 턴은 아직 없다. 화면 번호가 2 인 답은 첫 턴의 것이다.
    expect(findSopLlmCallRecord(outputData, items, 2, 0)).toBeNull();
  });

  it("노드 출력에 저장된 기록이 있으면 대화 메시지의 기록보다 먼저 쓴다", () => {
    const stored = { requestPayload: { q: "저장" }, responsePayload: { r: "저장" } };
    const outputData = {
      config: {},
      output: { _turnDebugHistory: [{ turnIndex: 2, llmCalls: [stored] }] },
    };
    const shown = { requestPayload: { q: "화면" }, responsePayload: { r: "화면" } };
    const items: ConversationItem[] = [
      { type: "user", content: "질문 1", turnIndex: 1 },
      { type: "assistant", content: "답 1", turnIndex: 1, ...shown },
      { type: "user", content: "질문 2", turnIndex: 2 },
      { type: "assistant", content: "답 2", turnIndex: 2, ...shown },
    ];
    expect(findSopLlmCallRecord(outputData, items, 2, 0)).toMatchObject(stored);
    // 저장된 기록에 없는 턴은 화면의 기록으로 채우지 않는다.
    expect(findSopLlmCallRecord(outputData, items, 1, 0)).toBeNull();
  });

  it("한 턴의 답이 여럿이면 호출 순서로 기록을 찾는다", () => {
    const record = (name: string) => ({
      requestPayload: { q: name },
      responsePayload: { r: name },
    });
    const items: ConversationItem[] = [
      { type: "user", content: "질문", turnIndex: 1 },
      {
        type: "assistant",
        content: "",
        turnIndex: 1,
        assistantToolCalls: [{ name: "조회", arguments: "{}" }],
        ...record("첫 호출"),
      },
      { type: "tool", content: "", turnIndex: 1, toolCallId: "t1" },
      { type: "assistant", content: "답", turnIndex: 1, ...record("둘째 호출") },
    ];
    const outputData = { config: {}, output: { result: {} } };
    expect(findSopLlmCallRecord(outputData, items, 1, 0)).toMatchObject(record("첫 호출"));
    expect(findSopLlmCallRecord(outputData, items, 1, 1)).toMatchObject(record("둘째 호출"));
  });
});
