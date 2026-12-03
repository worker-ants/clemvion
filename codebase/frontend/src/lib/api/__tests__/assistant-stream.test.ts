import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../client", () => ({
  apiClient: {},
  getAccessToken: () => "token",
  refreshAccessToken: vi.fn(),
}));
vi.mock("@/lib/stores/workspace-store", () => ({
  getCurrentWorkspaceId: () => "ws-1",
}));

import { AssistantStreamError, assistantApi } from "../assistant";

// [AI 어시스턴트 스트리밍과 세션 API](CLE-WF-ASSIST-PROTO) 「세션 REST API」 —
// 스트림을 열기 전에 실패하면 응답 본문 `error.code` 를 오류에 싣는다. 스토어가
// 이 코드로 세션 만료(`ASSISTANT_SESSION_NOT_FOUND`)를 가린다.
describe("assistantApi.streamMessage — 스트림을 열기 전 실패", () => {
  afterEach(() => vi.unstubAllGlobals());

  async function failWith(response: Response): Promise<unknown> {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response));
    try {
      await assistantApi.streamMessage("sess-1", { content: "hi" } as never, () => {});
    } catch (error) {
      return error;
    }
    throw new Error("streamMessage 가 실패하지 않았다");
  }

  it("오류 본문의 error.code 와 HTTP 상태를 싣는다", async () => {
    const error = await failWith(
      new Response(
        JSON.stringify({
          error: { code: "ASSISTANT_SESSION_NOT_FOUND", message: "Assistant session not found." },
        }),
        { status: 404, statusText: "Not Found", headers: { "Content-Type": "application/json" } },
      ),
    );
    expect(error).toBeInstanceOf(AssistantStreamError);
    expect((error as AssistantStreamError).status).toBe(404);
    expect((error as AssistantStreamError).code).toBe("ASSISTANT_SESSION_NOT_FOUND");
  });

  it("본문이 JSON 이 아니면 code 없이 상태만 싣는다", async () => {
    const error = await failWith(
      new Response("<html>bad gateway</html>", { status: 502, statusText: "Bad Gateway" }),
    );
    expect(error).toBeInstanceOf(AssistantStreamError);
    expect((error as AssistantStreamError).status).toBe(502);
    expect((error as AssistantStreamError).code).toBeUndefined();
  });
});
