import { beforeEach, describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import { translate, type TFunction } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type { SopTraceEvent } from "@/lib/sop-trace/sop-trace-events";
import { EventLine, highlightText } from "../sop-trace-event-line";
import { errorClassLabel, toolCodeLabel } from "../sop-trace-labels";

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
  { name: "knowledge search 실패", event: event("knowledge", { mode: "search", toolId: "kb", ok: false, errorClass: "net", code: "E1" }), expected: ["안내 문서 검색", "실패", "net", "E1"] },
  {
    name: "knowledge search 실패 (실행기 코드)",
    event: event("knowledge", { mode: "search", toolId: "kb", ok: false, errorClass: "unavailable", code: "SOP_TOOL_SEARCH_UNAVAILABLE" }),
    expected: ["안내 문서 검색", "실패", "일시적으로 쓸 수 없음", "안내 검색 일시 장애", "SOP_TOOL_SEARCH_UNAVAILABLE", "안내 문서 검색을 잠시 쓸 수 없어요."],
  },
  {
    name: "knowledge search 지식 저장소",
    event: event("knowledge", {
      mode: "search",
      toolId: "kb",
      knowledgeBase: { id: "kb-1", name: "고객 안내" },
      results: [
        { docId: "d1", chunkId: "c1", title: "배송.md", score: 0.9 },
        { docId: "d1", chunkId: "c2", title: "배송.md", score: 0.8 },
        { docId: "d2", chunkId: "c3", title: "환불.md", score: 0.8 },
      ],
    }),
    expected: ["지식 저장소 검색", "kb · 고객 안내 · 3건", "(배송.md, 환불.md)"],
  },
  {
    name: "knowledge search 지식 저장소 실패",
    event: event("knowledge", { mode: "search", toolId: "kb", knowledgeBase: { id: "kb-1" }, ok: false, errorClass: "auth", code: "SOP_TOOL_SEARCH_NOT_CONFIGURED" }),
    expected: ["지식 저장소 검색", "kb · kb-1 · 실패", "SOP_TOOL_SEARCH_NOT_CONFIGURED"],
  },
  { name: "knowledge inject", event: event("knowledge", { mode: "inject", docIds: ["d1", "d2"] }), expected: ["안내 문서 넣음", "d1, d2"] },
  { name: "validation 성공", event: event("validation", { layer: "schema", target: "orderId", ok: true }), expected: ["검증 (schema)", "orderId", "성공"] },
  { name: "validation 실패", event: event("validation", { layer: "api", target: "orderId", ok: false, reason: "bad" }), expected: ["검증 (api)", "실패", "bad"] },
  { name: "approval 생성", event: event("approval", { approvalRequestId: "ar-1", status: "pending" }, "c-1"), expected: ["고객 요청 승인: 승인 대기"] },
  { name: "approval 승인", event: event("approval", { approvalRequestId: "ar-1", status: "approved", result: "executed" }, "c-1"), expected: ["고객 요청 승인: 승인 · 실행됨"] },
  { name: "approval 종료", event: event("approval", { approvalRequestId: "ar-1", status: "closed", closeReason: "customer_cancelled" }, "c-1"), expected: ["고객 요청 승인: 종료", "(customer_cancelled)"] },
  { name: "automation", event: event("automation", { procedureId: "p-1", level: "auto", raised: true }), expected: ["자동화 수준", "p-1 · auto", "수준 올림"] },
  { name: "confirm", event: event("confirm", { actionId: "a-1", state: "approved", version: 4 }), expected: ["확인 카드", "a-1 · approved", "(v4)"] },
  {
    name: "tool_call 재시도",
    event: event("tool_call", {
      contractId: "c24.get", operation: "get", ok: false, errorClass: "timeout", code: "T1",
      durationMs: 120, attempt: 2, owner: { result: "won" }, dryRun: true, replayed: true,
    }),
    expected: ["도구 호출", "c24.get", "· get", "실패", "timeout", "T1", "120ms", "2번째 시도", "소유권 won", "모의 응답", "기록 재사용"],
  },
  {
    name: "tool_call 실패 (실행기 코드)",
    event: event("tool_call", { contractId: "c24.get", ok: false, errorClass: "auth", code: "SOP_TOOL_SCOPE_MISSING" }),
    expected: ["도구 호출", "실패", "연결 · 설정 문제", "권한 범위 부족", "SOP_TOOL_SCOPE_MISSING", "연결에 이 도구가 쓰는 권한 범위가 없어요."],
  },
  {
    name: "tool_call 실패 (근거 코드)",
    event: event("tool_call", { contractId: "c24.get", ok: false, errorClass: "auth", code: "SOP_TOOL_AUTH_FAILED", sourceCode: "INTEGRATION_NOT_CONNECTED", durationMs: 12 }),
    expected: ["도구 호출", "실패", "SOP_TOOL_AUTH_FAILED · 원인 INTEGRATION_NOT_CONNECTED", "12ms"],
  },
  { name: "알 수 없는 type", event: event("brand_new", { x: 1 }), expected: ["brand_new"] },
];

describe("EventLine", () => {
  beforeEach(() => {
    useLocaleStore.setState({ locale: "ko" });
  });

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

  it("실행기 코드의 짧은 표기가 분류 표기와 같으면 칩 밖에 한 번 더 보이지 않는다", () => {
    const cls = errorClassLabel(t, "unknown_outcome");
    const code = toolCodeLabel(t, "SOP_TOOL_UNKNOWN_OUTCOME");
    expect(code).toBe(cls);
    const { container } = render(
      <EventLine t={t} event={event("tool_call", { contractId: "c", ok: false, errorClass: "unknown_outcome", code: "SOP_TOOL_UNKNOWN_OUTCOME" })} />,
    );
    const chip = container.querySelector('[data-testid="sop-trace-error-class"]');
    expect(chip?.textContent).toBe(cls);
    const outside = (container.textContent ?? "").replace(cls, "");
    expect(outside).not.toContain(cls);
    expect(outside).toContain("SOP_TOOL_UNKNOWN_OUTCOME");
  });

  it("짧은 표기가 분류 표기와 다르면 칩 밖에도 따로 보인다", () => {
    const cls = errorClassLabel(t, "auth");
    const code = toolCodeLabel(t, "SOP_TOOL_SCOPE_MISSING");
    expect(code).not.toBe(cls);
    const { container } = render(
      <EventLine t={t} event={event("tool_call", { contractId: "c", ok: false, errorClass: "auth", code: "SOP_TOOL_SCOPE_MISSING" })} />,
    );
    const outside = (container.textContent ?? "").replace(cls, "");
    expect(outside).toContain(code as string);
  });

  it("분류와 코드가 모두 없는 실패에는 분류 칩과 설명문이 없다", () => {
    const { container } = render(<EventLine t={t} event={event("tool_call", { contractId: "c", ok: false })} />);
    expect(container.querySelector('[data-testid="sop-trace-error-class"]')).toBeNull();
    expect(container.querySelector('[data-testid="sop-trace-error-message"]')).toBeNull();
  });

  it("사전에 없는 코드는 원문만 보이고 설명문이 없다", () => {
    const { container } = render(
      <EventLine t={t} event={event("tool_call", { contractId: "c", ok: false, errorClass: "brand_new", code: "SOP_TOOL_BRAND_NEW" })} />,
    );
    expect(container.textContent).toContain("SOP_TOOL_BRAND_NEW");
    expect(container.querySelector('[data-testid="sop-trace-error-message"]')).toBeNull();
  });

  it.each([
    ["근거 코드가 없는 실패", { ok: false, errorClass: "not_found", code: "SOP_TOOL_NOT_FOUND" }],
    ["근거 코드가 빈 문자열인 실패", { ok: false, errorClass: "auth", code: "SOP_TOOL_AUTH_FAILED", sourceCode: "" }],
    ["성공한 호출", { ok: true, sourceCode: "HTTP_4XX" }],
  ])("%s에는 원인을 보이지 않는다", (_name, data) => {
    const { container } = render(<EventLine t={t} event={event("tool_call", { contractId: "c", ...data })} />);
    expect(container.querySelector('[data-testid="sop-trace-source-code"]')).toBeNull();
    expect(container.textContent).not.toContain("원인");
  });

  it("영어 화면에는 근거 코드의 표기를 영어로 보인다", () => {
    useLocaleStore.setState({ locale: "en" });
    const en: TFunction = (key, params) => translate("en", key, params);
    const { container } = render(
      <EventLine t={en} event={event("tool_call", { contractId: "c", ok: false, errorClass: "rejected", code: "SOP_TOOL_REJECTED", sourceCode: "HTTP_4XX" })} />,
    );
    expect(container.querySelector('[data-testid="sop-trace-source-code"]')?.textContent).toBe("Cause HTTP_4XX");
  });

  it("분류만 있고 코드가 없으면 분류 표기만 보인다", () => {
    const out = text(event("tool_call", { contractId: "c", ok: false, errorClass: "rejected" }));
    expect(out).toContain("요청 거절");
    expect(out).not.toContain("SOP_TOOL_");
  });

  it("영어 화면에서는 분류 · 짧은 표기를 영어로 보이고 한국어 설명 문장은 없다", () => {
    useLocaleStore.setState({ locale: "en" });
    const tEn: TFunction = (key, params) => translate("en", key, params);
    const { container } = render(
      <EventLine t={tEn} event={event("tool_call", { contractId: "c24.get", ok: false, errorClass: "auth", code: "SOP_TOOL_SCOPE_MISSING" })} />,
    );
    const out = container.textContent ?? "";
    expect(out).toContain("Connection or configuration problem");
    expect(out).toContain("Missing permission scope");
    expect(out).toContain("SOP_TOOL_SCOPE_MISSING");
    expect(out).not.toMatch(/[가-힣]/);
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
