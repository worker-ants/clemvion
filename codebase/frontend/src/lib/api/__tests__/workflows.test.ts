import { beforeEach, describe, expect, it, vi } from "vitest";

const getMock = vi.fn();

vi.mock("../client", () => ({
  apiClient: { get: (...args: unknown[]) => getMock(...args) },
}));

import { workflowsApi } from "../workflows";

beforeEach(() => vi.clearAllMocks());

// SOP 에이전트 노드 설정은 백엔드 상한 100개를 넘는 워크플로우도 보여야 한다(CLE-NODE-SOP-WF 「설정 화면」).
// 첫 페이지만 읽으면 뒤쪽 워크플로우를 고르지 못하고 이미 고른 것이 「찾을 수 없음」으로 보인다.
describe("workflowsApi.listOptions", () => {
  const page = (page: number, totalPages: number, ids: string[]) => ({
    data: {
      data: ids.map((id) => ({ id, name: id })),
      pagination: { page, limit: 100, totalItems: 3, totalPages },
    },
  });

  it("끝 페이지까지 이름순으로 읽고 두 번 온 워크플로우는 하나만 남겨요", async () => {
    getMock
      .mockResolvedValueOnce(page(1, 2, ["w1", "w2"]))
      .mockResolvedValueOnce(page(2, 2, ["w2", "w3"]));

    const { items } = await workflowsApi.listOptions();

    expect(items.map((w) => w.id)).toEqual(["w1", "w2", "w3"]);
    expect(getMock.mock.calls).toEqual(
      [1, 2].map((n) => [
        "/workflows",
        { params: { limit: 100, sort: "name", order: "asc", page: n } },
      ]),
    );
  });
});
