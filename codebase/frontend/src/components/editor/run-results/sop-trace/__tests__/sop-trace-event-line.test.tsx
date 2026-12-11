import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { translate, type TFunction } from "@/lib/i18n";
import type { SopTraceEvent } from "@/lib/sop-trace/sop-trace-events";
import { EventLine, highlightText } from "../sop-trace-event-line";

const t: TFunction = (key, params) => translate("ko", key, params);

function event(
  type: string,
  data: Record<string, unknown> = {},
  caseId: string | null = null,
): SopTraceEvent {
  return {
    id: 1,
    type,
    executionId: "exec-1",
    nodeId: "sop-1",
    nodeExecutionId: "ne-1",
    sessionId: "s-1",
    turnIndex: 1,
    caseId,
    bookId: "book-1",
    bookVersion: 3,
    at: "2026-12-11T00:00:00.000Z",
    data,
  };
}

function text(e: SopTraceEvent): string {
  const { container } = render(<EventLine t={t} event={e} />);
  return container.textContent ?? "";
}

const ROWS: Array<{ name: string; event: SopTraceEvent; expected: string[] }> = [
  { name: "version", event: event("version", { from: 2, to: 3 }), expected: ["승인 버전 바뀜", "v2 → v3"] },
  { name: "concept", event: event("concept", { primary: "주문", routed: "취소" }), expected: ["개념 분류", "주문", "(취소)"] },
  { name: "concept 없음", event: event("concept", {}), expected: ["해당 개념 없음"] },
  { name: "case", event: event("case", { prev: "pending", status: "active", concept: "주문" }, "c-1"), expected: ["요청 건 상태", "c-1", "대기열 → 진행 중", "(주문)"] },
  { name: "case dropped", event: event("case", { dropped: true }, "c-9"), expected: ["요청 건 지움", "c-9"] },
  { name: "candidates", event: event("candidates", { items: [1, 2], selected: "p-1", method: "llm" }), expected: ["후보 절차", "2건", "선택 p-1", "(llm)"] },
  { name: "choice", event: event("choice", { state: "asked", options: ["a", "b"], procedureId: "p-2" }), expected: ["선택지", "asked: a, b", "→ p-2"] },
  { name: "declined", event: event("declined", { procedureId: "p-3", reason: "no" }), expected: ["절차 거절", "p-3: no"] },
  { name: "transition", event: event("transition", { from: "p-1", to: "p-2", kind: "next" }), expected: ["절차 이동", "p-1 → p-2", "(next)"] },
  { name: "transition 시작", event: event("transition", { to: "p-2", kind: "start" }), expected: ["— → p-2"] },
  { name: "lock", event: event("lock", { op: "acquire", key: { classId: "order", value: "o-1" }, holder: "c-1" }), expected: ["잠금", "acquire order=o-1", "(c-1)"] },
  { name: "acquire 성공", event: event("acquire", { ok: true, field: "orderId", value: "A1", source: "llm-composed" }), expected: ["값 받기", "orderId = A1", "AI 작성", "AI 가 만든 값"] },
  { name: "acquire 실패", event: event("acquire", { ok: false, field: "orderId", reason: "missing" }), expected: ["값 받지 못함", "orderId", "(missing)"] },
  { name: "knowledge search", event: event("knowledge", { mode: "search", toolId: "kb", results: [1, 2, 3] }), expected: ["안내 문서 검색", "kb", "3건"] },
  { name: "knowledge search 실패", event: event("knowledge", { mode: "search", toolId: "kb", ok: false, errorClass: "net", code: "E1" }), expected: ["안내 문서 검색", "실패 net E1"] },
  { name: "knowledge inject", event: event("knowledge", { mode: "inject", docIds: ["d1", "d2"] }), expected: ["안내 문서 넣음", "d1, d2"] },
  { name: "validation 성공", event: event("validation", { layer: "schema", target: "orderId", ok: true }), expected: ["검증 (schema)", "orderId", "성공"] },
  { name: "validation 실패", event: event("validation", { layer: "api", target: "orderId", ok: false, reason: "bad" }), expected: ["검증 (api)", "실패", "bad"] },
  { name: "automation", event: event("automation", { procedureId: "p-1", level: "auto", raised: true }), expected: ["자동화 수준", "p-1 · auto", "수준 올림"] },
  { name: "confirm", event: event("confirm", { actionId: "a-1", state: "approved", version: 4 }), expected: ["확인 카드", "a-1 · approved", "(v4)"] },
  {
    name: "tool_call 재시도",
    event: event("tool_call", {
      contractId: "c24.get", operation: "get", ok: false, errorClass: "timeout", code: "T1",
      durationMs: 120, attempt: 2, owner: { result: "won" }, dryRun: true, replayed: true,
    }),
    expected: ["도구 호출", "c24.get", "· get", "실패", "(timeout · T1)", "120ms", "2번째 시도", "소유권 won", "모의 응답", "기록 재사용"],
  },
  { name: "알 수 없는 type", event: event("brand_new", { x: 1 }), expected: ["brand_new"] },
];

describe("EventLine", () => {
  it.each(ROWS)("$name 줄에 type 별 문구를 보인다", ({ event: e, expected }) => {
    const out = text(e);
    for (const piece of expected) expect(out).toContain(piece);
  });

  it("첫 시도(attempt 1) 와 성공한 도구 호출에는 시도 횟수 · 오류를 보이지 않는다", () => {
    const out = text(event("tool_call", { contractId: "c24.get", ok: true, attempt: 1 }));
    expect(out).toContain("성공");
    expect(out).not.toContain("번째 시도");
    expect(out).not.toContain("모의 응답");
    expect(out).not.toContain("기록 재사용");
  });

  it("AI 가 만들지 않은 값에는 AI 표식이 없다", () => {
    const out = text(event("acquire", { ok: true, field: "f", value: "v", source: "user" }));
    expect(out).toContain("고객 입력");
    expect(out).not.toContain("AI 가 만든 값");
  });

  it.each(ROWS.map((r) => [r.name, r.event] as const))(
    "%s 의 data 가 비어도 undefined · NaN · [object Object] 를 보이지 않는다",
    (_name, e) => {
      const { container } = render(<EventLine t={t} event={{ ...e, data: {} }} />);
      const out = container.textContent ?? "";
      expect(out).not.toMatch(/undefined|NaN|\[object Object\]/);
    },
  );
});

describe("highlightText", () => {
  it("handoff · limit · error · unmatched · node_end 의 요약 문구를 만든다", () => {
    expect(highlightText(t, event("handoff", { reason: "tool_failed" }))).toBe("처리 넘김: 서비스 호출 실패");
    expect(highlightText(t, event("limit", { counter: "turns", value: 5, limit: 5 }))).toBe("한도 도달: turns 5/5");
    expect(highlightText(t, event("error", { scope: "tool", kind: "net", message: "boom" }))).toBe("에러 (tool · net): boom");
    expect(highlightText(t, event("unmatched", { kind: "concept" }))).toBe("받을 개념 · 절차 없음 (concept)");
    expect(highlightText(t, event("node_end", { port: "handoff", handoffReason: "limit" }))).toBe("노드 종료: 처리 넘김 · 한도 도달");
    expect(highlightText(t, event("node_end", { port: "completed" }))).toBe("노드 종료: 모두 끝남");
  });

  it("알 수 없는 type 은 type 그대로 보인다", () => {
    expect(highlightText(t, event("zzz"))).toBe("zzz");
  });
});
