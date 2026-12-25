import { beforeEach, describe, expect, it, vi } from "vitest";

const getMock = vi.fn();
const postMock = vi.fn();
const patchMock = vi.fn();
vi.mock("../client", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
    post: (...args: unknown[]) => postMock(...args),
    patch: (...args: unknown[]) => patchMock(...args),
  },
}));

import { sopInboxApi, sopInboxQueryKey, sopInboxQueryPrefix } from "../sop-inbox";

const BOOK_ID = "11111111-1111-4111-8111-111111111111";
const PATH = `/procedure-books/${BOOK_ID}/inbox`;
const envelope = (data: unknown) => ({ data: { data } });

beforeEach(() => vi.clearAllMocks());

describe("sopInboxApi", () => {
  it("기간과 상태를 쿼리로 보내고 봉투를 벗겨 돌려줘요", async () => {
    const inbox = { latestVersion: 3, limited: false, similarity: { state: "ready", missing: 0 }, groups: [] };
    getMock.mockResolvedValue(envelope(inbox));

    await expect(sopInboxApi.list(BOOK_ID, { period: "30d", status: "open" })).resolves.toEqual(inbox);
    expect(getMock).toHaveBeenCalledWith(PATH, { params: { period: "30d", status: "open" } });
  });

  it("상태 변경에 화면에서 본 상태를 함께 보내요", async () => {
    patchMock.mockResolvedValue(envelope({ changed: [7], skipped: [] }));
    const input = { items: [{ id: 7, from: "new" as const }], status: "dismissed" as const, dismissReason: "광고 문의" };

    await expect(sopInboxApi.changeStatus(BOOK_ID, input)).resolves.toEqual({ changed: [7], skipped: [] });
    expect(patchMock).toHaveBeenCalledWith(PATH, input);
  });

  it("임베딩 계산과 다시 분류에 항목 ID 를 보내요", async () => {
    postMock.mockResolvedValueOnce(envelope({ state: "done", embedded: 2 }));
    await expect(sopInboxApi.embed(BOOK_ID, [1, 2])).resolves.toEqual({ state: "done", embedded: 2 });
    expect(postMock).toHaveBeenLastCalledWith(`${PATH}/embed`, { ids: [1, 2] });

    postMock.mockResolvedValueOnce(envelope({ version: 3, items: [] }));
    await expect(sopInboxApi.reclassify(BOOK_ID, [1])).resolves.toEqual({ version: 3, items: [] });
    expect(postMock).toHaveBeenLastCalledWith(`${PATH}/reclassify`, { ids: [1] });
  });

  it("쿼리 키는 절차집 접두로 시작하고 조건마다 달라요", () => {
    const key = sopInboxQueryKey(BOOK_ID, { period: "7d", status: "open" });
    expect(key.slice(0, sopInboxQueryPrefix(BOOK_ID).length)).toEqual([...sopInboxQueryPrefix(BOOK_ID)]);
    expect(key).not.toEqual(sopInboxQueryKey(BOOK_ID, { period: "7d", status: "all" }));
  });
});
