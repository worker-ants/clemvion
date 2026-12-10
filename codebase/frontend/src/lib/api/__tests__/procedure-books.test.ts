import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AxiosResponse } from "axios";

const getMock = vi.fn();

vi.mock("../client", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
  },
}));

import {
  procedureBooksApi,
  procedureBooksListQueryKey,
  type ProcedureBookSummary,
} from "../procedure-books";

function fakeAxios<T>(data: T): AxiosResponse<T> {
  return {
    data,
    status: 200,
    statusText: "OK",
    headers: {},
    config: {},
  } as unknown as AxiosResponse<T>;
}

const BOOK: ProcedureBookSummary = {
  id: "11111111-1111-4111-8111-111111111111",
  name: "Cafe24 CS 표준",
  description: null,
  templateKey: "cafe24-cs-standard",
  latestVersion: {
    version: 3,
    versionId: "22222222-2222-4222-8222-222222222222",
    approvedAt: "2026-12-01T09:00:00.000Z",
    approvedBy: { id: "u1", name: "Kim" },
    services: ["cafe24"],
    warningCount: 0,
    embeddingModel: "text-embedding-3-small",
    needsReapproval: false,
  },
  hasUnapprovedChanges: false,
  createdAt: "2026-11-01T09:00:00.000Z",
  updatedAt: "2026-12-01T09:00:00.000Z",
  updatedBy: { id: "u1", name: "Kim" },
};

beforeEach(() => vi.clearAllMocks());

describe("procedureBooksApi.list", () => {
  it("GET /procedure-books 에 쿼리를 넘기고 페이지 응답을 정규화해요", async () => {
    getMock.mockResolvedValue(
      fakeAxios({
        data: [BOOK],
        pagination: { page: 1, limit: 100, totalItems: 1, totalPages: 1 },
      }),
    );

    const result = await procedureBooksApi.list({
      limit: 100,
      sort: "name",
      order: "asc",
    });

    expect(getMock).toHaveBeenCalledWith("/procedure-books", {
      params: { limit: 100, sort: "name", order: "asc" },
    });
    expect(result.items).toEqual([BOOK]);
    expect(result.totalItems).toBe(1);
    expect(result.totalPages).toBe(1);
  });

  it("빈 검색어는 쿼리에 싣지 않아요", async () => {
    getMock.mockResolvedValue(fakeAxios({ data: [], pagination: {} }));

    await procedureBooksApi.list({ limit: 20, search: "" });

    expect(getMock).toHaveBeenCalledWith("/procedure-books", {
      params: { limit: 20 },
    });
  });

  it("승인 버전이 없는 절차집은 latestVersion 이 null 그대로예요", async () => {
    const draftOnly = { ...BOOK, latestVersion: null };
    getMock.mockResolvedValue(fakeAxios({ data: [draftOnly] }));

    const result = await procedureBooksApi.list();

    expect(result.items[0].latestVersion).toBeNull();
  });
});

describe("procedureBooksListQueryKey", () => {
  it("쿼리 키에 목록 파라미터를 담아 캐시를 파라미터별로 나눠요", () => {
    expect(procedureBooksListQueryKey({ limit: 100, sort: "name" })).toEqual([
      "procedure-books",
      "list",
      { limit: 100, sort: "name" },
    ]);
  });
});
