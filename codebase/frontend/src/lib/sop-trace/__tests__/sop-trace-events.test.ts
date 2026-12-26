import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SOP_TRACE_EVENT_TYPES,
  maxSopTraceEventId,
  mergeSopTraceEvents,
  sopTraceEventsFromPayload,
  type SopTraceEvent,
} from "../sop-trace-events";

const EXEC = "11111111-1111-4111-8111-111111111111";
const NODE = "22222222-2222-4222-8222-222222222222";
const NODE_EXEC = "33333333-3333-4333-8333-333333333333";
const SESSION = "44444444-4444-4444-8444-444444444444";
const BOOK = "55555555-5555-4555-8555-555555555555";

function ev(id: number, type = "llm", turnIndex = 1): SopTraceEvent {
  return {
    id,
    type,
    executionId: EXEC,
    nodeId: NODE,
    nodeExecutionId: NODE_EXEC,
    sessionId: SESSION,
    turnIndex,
    caseId: null,
    bookId: BOOK,
    bookVersion: 3,
    at: "2026-12-11T00:00:00.000Z",
    data: {},
  };
}

describe("mergeSopTraceEvents", () => {
  it("이미 있는 id 는 버리고 id 오름차순으로 합친다", () => {
    const merged = mergeSopTraceEvents(
      [ev(1), ev(3)],
      [ev(3, "reply"), ev(2), ev(5), ev(2)],
    );
    expect(merged.map((e) => e.id)).toEqual([1, 2, 3, 5]);
    // 겹친 id 는 먼저 받은 것을 남긴다(같은 저장 행이라 내용이 같다)
    expect(merged.find((e) => e.id === 3)?.type).toBe("llm");
  });

  it("새 이벤트가 없으면 기존 배열 참조를 그대로 돌려준다", () => {
    const existing = [ev(1), ev(2)];
    expect(mergeSopTraceEvents(existing, [ev(2), ev(1)])).toBe(existing);
    expect(mergeSopTraceEvents(existing, [])).toBe(existing);
  });

  it("뒤에 붙는 이벤트만 오면 정렬 없이 덧붙인다", () => {
    const merged = mergeSopTraceEvents([ev(1), ev(2)], [ev(4), ev(3)]);
    expect(merged.map((e) => e.id)).toEqual([1, 2, 3, 4]);
  });
});

// __dirname = codebase/frontend/src/lib/sop-trace/__tests__ → 5단계 위가 codebase/ 다.
const backendTraceTypesFile = path.resolve(
  __dirname,
  "../../../../../backend/src/modules/sop/trace/sop-trace-event.types.ts",
);

// 백엔드 원문이 없는 격리 환경에서는 건너뛴다.
describe.skipIf(!existsSync(backendTraceTypesFile))("SOP_TRACE_EVENT_TYPES", () => {
  it("서버의 이벤트 종류와 같은 목록이다", () => {
    const source = readFileSync(backendTraceTypesFile, "utf8");
    const block = /SOP_TRACE_KINDS[^=]*=\s*\[([^\]]+)\]/.exec(source)?.[1] ?? "";
    const kinds = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
    expect(kinds).toContain("approval");
    expect([...SOP_TRACE_EVENT_TYPES]).toEqual(kinds);
  });
});

describe("maxSopTraceEventId", () => {
  it("가장 큰 id 를, 비었으면 null 을 돌려준다", () => {
    expect(maxSopTraceEventId([ev(2), ev(9), ev(4)])).toBe(9);
    expect(maxSopTraceEventId([])).toBeNull();
  });
});

describe("sopTraceEventsFromPayload", () => {
  it("봉투의 실행 · 노드 · 대화 ID 를 이벤트마다 채운다", () => {
    const events = sopTraceEventsFromPayload({
      executionId: EXEC,
      nodeId: NODE,
      nodeExecutionId: NODE_EXEC,
      sessionId: SESSION,
      timestamp: "2026-12-11T00:00:01.000Z",
      events: [
        {
          id: 7,
          type: "turn_start",
          turnIndex: 2,
          caseId: null,
          bookId: BOOK,
          bookVersion: 3,
          at: "2026-12-11T00:00:00.500Z",
          data: { input: { kind: "message", text: "환불해 주세요" } },
        },
      ],
    });
    expect(events).toEqual([
      {
        id: 7,
        type: "turn_start",
        executionId: EXEC,
        nodeId: NODE,
        nodeExecutionId: NODE_EXEC,
        sessionId: SESSION,
        turnIndex: 2,
        caseId: null,
        bookId: BOOK,
        bookVersion: 3,
        at: "2026-12-11T00:00:00.500Z",
        data: { input: { kind: "message", text: "환불해 주세요" } },
      },
    ]);
  });

  it("id · type · turnIndex 가 맞지 않는 항목은 버린다", () => {
    const events = sopTraceEventsFromPayload({
      executionId: EXEC,
      nodeId: NODE,
      nodeExecutionId: NODE_EXEC,
      sessionId: SESSION,
      events: [
        { id: "8", type: "llm", turnIndex: 1, data: {} },
        { id: 9, type: 3, turnIndex: 1, data: {} },
        { id: 10, type: "llm", data: {} },
        null,
        { id: 11, type: "llm", turnIndex: 1 },
      ],
    });
    expect(events.map((e) => e.id)).toEqual([11]);
    expect(events[0].data).toEqual({});
    expect(events[0].caseId).toBeNull();
  });

  it("봉투에 실행 · 대화 ID 가 없으면 빈 배열이다", () => {
    expect(
      sopTraceEventsFromPayload({ events: [{ id: 1, type: "llm", turnIndex: 1 }] }),
    ).toEqual([]);
    expect(sopTraceEventsFromPayload(null)).toEqual([]);
    expect(
      sopTraceEventsFromPayload({ executionId: EXEC, sessionId: SESSION, events: "x" }),
    ).toEqual([]);
  });
});
