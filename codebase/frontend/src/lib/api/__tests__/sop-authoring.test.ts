import { beforeEach, describe, expect, it, vi } from "vitest";

const getMock = vi.fn();
const postMock = vi.fn();
vi.mock("../client", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
    post: (...args: unknown[]) => postMock(...args),
  },
}));

import { sopAuthoringApi, sopAuthoringQueryPrefix } from "../sop-authoring";

const BOOK_ID = "11111111-1111-4111-8111-111111111111";
const RUN_ID = "22222222-2222-4222-8222-222222222222";
const PATH = `/procedure-books/${BOOK_ID}/authoring-runs`;
const RUN = { id: RUN_ID, status: "queued" };
const envelope = (data: unknown) => ({ data: { data } });
const sentForm = () => [...(postMock.mock.calls[0][1] as FormData).entries()];

beforeEach(() => vi.clearAllMocks());

describe("sopAuthoringApi", () => {
  it("붙여 넣은 글과 모델을 multipart 로 보내고 봉투를 벗겨 돌려줘요", async () => {
    postMock.mockResolvedValue(envelope(RUN));

    await expect(
      sopAuthoringApi.start(BOOK_ID, { source: { text: "환불 규정" }, modelConfigId: "model-1" }),
    ).resolves.toEqual(RUN);
    expect(postMock).toHaveBeenCalledWith(PATH, expect.any(FormData), {
      headers: { "Content-Type": "multipart/form-data" },
    });
    expect(sentForm()).toEqual([
      ["text", "환불 규정"],
      ["modelConfigId", "model-1"],
    ]);
  });

  it("파일을 보낼 때는 글을 싣지 않고 모델을 고르지 않았으면 그 칸도 빼요", async () => {
    const file = new File(["환불 규정"], "refund.md");
    postMock.mockResolvedValue(envelope(RUN));

    await sopAuthoringApi.start(BOOK_ID, { source: { file } });

    expect(sentForm().map(([name]) => name)).toEqual(["file"]);
    expect(sentForm()[0][1]).toMatchObject({ name: "refund.md", size: file.size });
  });

  it("목록 · 조회 · 취소의 경로로 부르고 봉투를 벗겨요", async () => {
    getMock.mockResolvedValueOnce(envelope({ items: [RUN] })).mockResolvedValueOnce(envelope(RUN));
    postMock.mockResolvedValue(envelope({ ...RUN, status: "cancelled" }));

    await expect(sopAuthoringApi.list(BOOK_ID)).resolves.toEqual({ items: [RUN] });
    await expect(sopAuthoringApi.get(BOOK_ID, RUN_ID)).resolves.toEqual(RUN);
    await expect(sopAuthoringApi.cancel(BOOK_ID, RUN_ID)).resolves.toMatchObject({ status: "cancelled" });
    expect(getMock.mock.calls).toEqual([[PATH], [`${PATH}/${RUN_ID}`]]);
    expect(postMock.mock.calls).toEqual([[`${PATH}/${RUN_ID}/cancel`]]);
  });

  it("경로에 넣는 ID 를 인코딩해요", async () => {
    getMock.mockResolvedValue(envelope(RUN));
    await sopAuthoringApi.get("a/b", "../c");
    expect(getMock).toHaveBeenCalledWith("/procedure-books/a%2Fb/authoring-runs/..%2Fc");
  });
});

describe("sopAuthoringQueryPrefix", () => {
  it("절차집 상세의 키로 시작하지 않아요", () => {
    expect(sopAuthoringQueryPrefix(BOOK_ID)).toEqual(["procedure-books", "authoring", BOOK_ID]);
  });
});
