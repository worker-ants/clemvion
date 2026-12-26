import { beforeEach, describe, expect, it, vi } from "vitest";

const getMock = vi.fn();
const postMock = vi.fn();
vi.mock("../client", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
    post: (...args: unknown[]) => postMock(...args),
  },
}));

import {
  sopApprovalRequestQueryKey,
  sopApprovalRequestsApi,
  sopApprovalRequestsQueryKey,
  sopApprovalRequestsQueryPrefix,
} from "../sop-approval-requests";

const BOOK_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const PATH = `/procedure-books/${BOOK_ID}/approval-requests`;

beforeEach(() => vi.clearAllMocks());

describe("sopApprovalRequestsApi", () => {
  it("상태와 페이지를 쿼리로 보내고 정렬은 보내지 않아요", async () => {
    getMock.mockResolvedValue({
      data: { data: [{ id: REQUEST_ID }], pagination: { page: 2, limit: 20, totalItems: 21, totalPages: 2 } },
    });

    await expect(sopApprovalRequestsApi.list(BOOK_ID, { status: "all", page: 2 })).resolves.toEqual({
      items: [{ id: REQUEST_ID }],
      page: 2,
      totalItems: 21,
      totalPages: 2,
    });
    expect(getMock).toHaveBeenCalledWith(PATH, { params: { status: "all", page: 2, limit: 20 } });
  });

  it("요청 하나는 `approvalRequestId` 로만 찾아요", async () => {
    getMock.mockResolvedValue({ data: { data: [{ id: REQUEST_ID }], pagination: {} } });

    await expect(sopApprovalRequestsApi.get(BOOK_ID, REQUEST_ID)).resolves.toEqual({ id: REQUEST_ID });
    expect(getMock).toHaveBeenCalledWith(PATH, { params: { approvalRequestId: REQUEST_ID } });
  });

  it("그 요청이 없으면 null 이에요", async () => {
    getMock.mockResolvedValue({ data: { data: [], pagination: {} } });
    await expect(sopApprovalRequestsApi.get(BOOK_ID, REQUEST_ID)).resolves.toBeNull();
  });

  it("결정을 보내고 저장한 항목을 돌려받아요", async () => {
    postMock.mockResolvedValue({ data: { data: { id: REQUEST_ID, status: "rejected" } } });
    const input = { decision: "reject" as const, memo: "기간 지남", customerMessage: "기간이 지났어요" };

    await expect(sopApprovalRequestsApi.decide(BOOK_ID, REQUEST_ID, input)).resolves.toEqual({
      id: REQUEST_ID,
      status: "rejected",
    });
    expect(postMock).toHaveBeenCalledWith(`${PATH}/${REQUEST_ID}/decide`, input);
  });

  it("목록과 요청 하나의 쿼리 키는 절차집 접두로 시작하고 서로 달라요", () => {
    const prefix = [...sopApprovalRequestsQueryPrefix(BOOK_ID)];
    const list = sopApprovalRequestsQueryKey(BOOK_ID, { status: "pending", page: 1 });
    const one = sopApprovalRequestQueryKey(BOOK_ID, REQUEST_ID);
    expect(list.slice(0, prefix.length)).toEqual(prefix);
    expect(one.slice(0, prefix.length)).toEqual(prefix);
    expect(list).not.toEqual(one);
    expect(list).not.toEqual(sopApprovalRequestsQueryKey(BOOK_ID, { status: "pending", page: 2 }));
  });
});
