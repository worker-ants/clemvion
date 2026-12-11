import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AxiosResponse } from "axios";

const getMock = vi.fn();

vi.mock("../client", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
  },
}));

import { SOP_TRACE_MAX_PAGES, sopTraceApi } from "../sop-trace";

function fakeAxios<T>(data: T): AxiosResponse<T> {
  return {
    data,
    status: 200,
    statusText: "OK",
    headers: {},
    config: {},
  } as unknown as AxiosResponse<T>;
}

function item(id: number) {
  return {
    id,
    type: "llm",
    executionId: "exec-1",
    nodeId: "node-1",
    nodeExecutionId: "ne-1",
    sessionId: "sess-1",
    turnIndex: 1,
    caseId: null,
    bookId: "book-1",
    bookVersion: 2,
    at: "2026-12-11T00:00:00.000Z",
    data: { op: "classify" },
  };
}

beforeEach(() => vi.clearAllMocks());

describe("sopTraceApi.list", () => {
  it("GET /executions/:id/sop-trace 에 쿼리를 싣고 봉투를 벗긴다", async () => {
    getMock.mockResolvedValue(
      fakeAxios({ data: { items: [item(1)], nextCursor: null, hasMore: false } }),
    );
    const page = await sopTraceApi.list("exec-1", {
      sessionId: "sess-1",
      afterId: 10,
    });
    expect(getMock).toHaveBeenCalledWith("/executions/exec-1/sop-trace", {
      params: { sessionId: "sess-1", afterId: 10 },
    });
    expect(page.items.map((e) => e.id)).toEqual([1]);
    expect(page.hasMore).toBe(false);
  });

  it("모양이 맞지 않는 항목은 버린다", async () => {
    getMock.mockResolvedValue(
      fakeAxios({
        data: { items: [item(1), { id: "x" }, null], nextCursor: null, hasMore: false },
      }),
    );
    const page = await sopTraceApi.list("exec-1", {});
    expect(page.items.map((e) => e.id)).toEqual([1]);
  });
});

describe("sopTraceApi.listAll", () => {
  it("hasMore 가 false 가 될 때까지 커서로 이어 읽는다", async () => {
    getMock
      .mockResolvedValueOnce(
        fakeAxios({ data: { items: [item(1), item(2)], nextCursor: "c2", hasMore: true } }),
      )
      .mockResolvedValueOnce(
        fakeAxios({ data: { items: [item(3)], nextCursor: null, hasMore: false } }),
      );
    const events = await sopTraceApi.listAll("exec-1", { sessionId: "sess-1" });
    expect(events.map((e) => e.id)).toEqual([1, 2, 3]);
    expect(getMock).toHaveBeenNthCalledWith(2, "/executions/exec-1/sop-trace", {
      params: { sessionId: "sess-1", cursor: "c2", limit: 500 },
    });
  });

  it(`커서가 끝나지 않아도 ${SOP_TRACE_MAX_PAGES}쪽에서 멈춘다`, async () => {
    let n = 0;
    getMock.mockImplementation(() => {
      n += 1;
      return Promise.resolve(
        fakeAxios({ data: { items: [item(n)], nextCursor: `c${n}`, hasMore: true } }),
      );
    });
    const events = await sopTraceApi.listAll("exec-1", {});
    expect(getMock).toHaveBeenCalledTimes(SOP_TRACE_MAX_PAGES);
    expect(events).toHaveLength(SOP_TRACE_MAX_PAGES);
  });

  it("조회 실패는 호출자에게 넘긴다", async () => {
    getMock.mockRejectedValue(new Error("404"));
    await expect(sopTraceApi.listAll("exec-1", {})).rejects.toThrow("404");
  });
});
