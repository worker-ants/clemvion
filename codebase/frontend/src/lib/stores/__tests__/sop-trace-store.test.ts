import { beforeEach, describe, expect, it } from "vitest";
import {
  SOP_TRACE_STORE_MAX_EXECUTIONS,
  useSopTraceStore,
} from "../sop-trace-store";
import type { SopTraceEvent } from "@/lib/sop-trace/sop-trace-events";

function ev(executionId: string, id: number): SopTraceEvent {
  return {
    id,
    type: "llm",
    executionId,
    nodeId: "n",
    nodeExecutionId: "ne",
    sessionId: "s",
    turnIndex: 1,
    caseId: null,
    bookId: "b",
    bookVersion: 1,
    at: "",
    data: {},
  };
}

describe("useSopTraceStore", () => {
  beforeEach(() => {
    useSopTraceStore.getState().reset();
  });

  it("실행마다 이벤트를 모으고 겹친 id 는 한 번만 둔다", () => {
    const { append } = useSopTraceStore.getState();
    append("e1", [ev("e1", 2), ev("e1", 1)]);
    append("e1", [ev("e1", 2), ev("e1", 3)]);
    append("e2", [ev("e2", 1)]);
    const { eventsByExecution } = useSopTraceStore.getState();
    expect(eventsByExecution.e1.map((e) => e.id)).toEqual([1, 2, 3]);
    expect(eventsByExecution.e2.map((e) => e.id)).toEqual([1]);
  });

  it("새 이벤트가 없으면 상태를 바꾸지 않는다", () => {
    const { append } = useSopTraceStore.getState();
    append("e1", [ev("e1", 1)]);
    const before = useSopTraceStore.getState().eventsByExecution;
    append("e1", [ev("e1", 1)]);
    expect(useSopTraceStore.getState().eventsByExecution).toBe(before);
  });

  it("보충 요청은 그 순간의 마지막 id 를 기억하고 차수를 올린다", () => {
    const { append, requestResync } = useSopTraceStore.getState();
    append("e1", [ev("e1", 4), ev("e1", 7)]);
    requestResync("e1");
    // 보충 요청 뒤에 온 이벤트는 afterId 를 바꾸지 않는다(그 사이 빠진 이벤트를 다시 읽어야 한다)
    append("e1", [ev("e1", 12)]);
    expect(useSopTraceStore.getState().resyncByExecution.e1).toEqual({
      seq: 1,
      afterId: 7,
    });
    requestResync("e1");
    expect(useSopTraceStore.getState().resyncByExecution.e1).toEqual({
      seq: 2,
      afterId: 12,
    });
  });

  it("이벤트가 없는 실행의 보충 요청은 afterId 가 null 이다", () => {
    useSopTraceStore.getState().requestResync("e9");
    expect(useSopTraceStore.getState().resyncByExecution.e9).toEqual({
      seq: 1,
      afterId: null,
    });
  });

  it(`실행은 최근 ${SOP_TRACE_STORE_MAX_EXECUTIONS}개만 남긴다`, () => {
    const { append } = useSopTraceStore.getState();
    for (let i = 0; i <= SOP_TRACE_STORE_MAX_EXECUTIONS; i++) {
      append(`e${i}`, [ev(`e${i}`, 1)]);
    }
    const keys = Object.keys(useSopTraceStore.getState().eventsByExecution);
    expect(keys).toHaveLength(SOP_TRACE_STORE_MAX_EXECUTIONS);
    expect(keys).not.toContain("e0");
    expect(keys).toContain(`e${SOP_TRACE_STORE_MAX_EXECUTIONS}`);
  });
});
