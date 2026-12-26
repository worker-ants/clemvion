import { beforeEach, describe, expect, it, vi } from "vitest";

const getMock = vi.fn();

vi.mock("../client", () => ({
  apiClient: { get: (...args: unknown[]) => getMock(...args) },
}));

import { knowledgeBasesApi } from "../knowledge-bases";

beforeEach(() => vi.clearAllMocks());

// SOP 에이전트 노드 설정은 백엔드 상한 100개를 넘는 저장소도 보여야 한다(CLE-NODE-SOP-KB 「설정 화면」).
describe("knowledgeBasesApi.listOptions", () => {
  const page = (page: number, totalPages: number, ids: string[]) => ({
    data: {
      data: ids.map((id) => ({ id, name: id })),
      pagination: { page, limit: 100, totalItems: 3, totalPages },
    },
  });

  it("끝 페이지까지 이름순으로 읽고 두 번 온 저장소는 하나만 남겨요", async () => {
    getMock
      .mockResolvedValueOnce(page(1, 2, ["k1", "k2"]))
      .mockResolvedValueOnce(page(2, 2, ["k2", "k3"]));

    const { items } = await knowledgeBasesApi.listOptions();

    expect(items.map((kb) => kb.id)).toEqual(["k1", "k2", "k3"]);
    expect(getMock.mock.calls).toEqual(
      [1, 2].map((n) => [
        "/knowledge-bases",
        { params: { limit: 100, sort: "name", order: "asc", page: n } },
      ]),
    );
  });
});
