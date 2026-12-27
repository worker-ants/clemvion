import { beforeEach, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock("../client", () => ({ apiClient: client }));

import {
  sharedProcedureBookTemplatesApi as api,
  sharedTemplatePublishContextQueryKey,
  sharedTemplateQueryKey,
  sharedTemplatesQueryKey,
  sharedTemplatesQueryPrefix,
} from "../shared-procedure-book-templates";

const envelope = (data: unknown, status = 200) => ({ data: { data }, status });

beforeEach(() => vi.clearAllMocks());

describe("sharedProcedureBookTemplatesApi", () => {
  it("목록은 고정 목록 응답의 items 를 돌려줘요", async () => {
    client.get.mockResolvedValue(envelope({ items: [{ id: "t-1" }] }));

    expect(await api.list()).toEqual([{ id: "t-1" }]);
    expect(client.get).toHaveBeenCalledWith("/shared-procedure-book-templates");
  });

  it("템플릿 하나와 확인할 자리를 각자의 경로에서 읽어요", async () => {
    client.get.mockResolvedValueOnce(envelope({ id: "t-1", shares: [] }));
    expect(await api.get("t-1")).toEqual({ id: "t-1", shares: [] });
    expect(client.get).toHaveBeenLastCalledWith("/shared-procedure-book-templates/t-1");

    client.get.mockResolvedValueOnce(envelope({ approvedVersion: 2, items: [] }));
    expect(await api.publishReview("b-1")).toEqual({ approvedVersion: 2, items: [] });
    expect(client.get).toHaveBeenLastCalledWith("/procedure-books/b-1/publish-review-items");
  });

  it.each([
    [201, true],
    [200, false],
  ])("게시 응답 %i 는 성공이고 새로 만들었는지는 %s 예요", async (status, created) => {
    client.post.mockResolvedValue(envelope({ id: "t-1" }, status));

    const result = await api.publish("b-1", {
      approvedVersion: 2,
      expectedPublishVersion: null,
      name: "본사 CS",
      description: null,
      reviewed: true,
    });

    expect(result).toEqual({ template: { id: "t-1" }, created });
    // 처음 게시하면 expectedPublishVersion 을 빼지 않고 null 로 보낸다. 바꾼 대상이 없으면 두 목록을 싣지 않는다.
    expect(client.post).toHaveBeenCalledWith("/procedure-books/b-1/publish", {
      approvedVersion: 2,
      expectedPublishVersion: null,
      name: "본사 CS",
      description: null,
      reviewed: true,
    });
  });

  it("공유 대상은 바꾼 쪽만 보내요", async () => {
    client.patch.mockResolvedValue(envelope({ id: "t-1" }));

    await api.updateTargets("t-1", { addWorkspaceIds: [], removeWorkspaceIds: ["ws-2"] });
    expect(client.patch).toHaveBeenLastCalledWith("/shared-procedure-book-templates/t-1", {
      removeWorkspaceIds: ["ws-2"],
    });

    await api.updateTargets("t-1", { addWorkspaceIds: ["ws-3"] });
    expect(client.patch).toHaveBeenLastCalledWith("/shared-procedure-book-templates/t-1", {
      addWorkspaceIds: ["ws-3"],
    });
  });

  it("게시 거두기는 DELETE, 공유 끊기는 leave 로 보내요", async () => {
    client.delete.mockResolvedValue({ status: 204 });
    client.post.mockResolvedValue(envelope({ ok: true }));

    await api.withdraw("t-1");
    expect(client.delete).toHaveBeenCalledWith("/shared-procedure-book-templates/t-1");
    await api.leave("t-1");
    expect(client.post).toHaveBeenCalledWith("/shared-procedure-book-templates/t-1/leave");
  });
});

describe("공유 템플릿 쿼리 키", () => {
  it("워크스페이스마다 다르고 접두 키로 함께 무효화돼요", () => {
    expect(sharedTemplatesQueryKey("ws-1")).not.toEqual(sharedTemplatesQueryKey("ws-2"));
    expect(sharedTemplateQueryKey("ws-1", "t-1")).not.toEqual(sharedTemplateQueryKey("ws-2", "t-1"));
    expect(sharedTemplatePublishContextQueryKey("ws-1", "b-1")).not.toEqual(
      sharedTemplatePublishContextQueryKey("ws-2", "b-1"),
    );
    const prefix = [...sharedTemplatesQueryPrefix()];
    for (const key of [sharedTemplatesQueryKey("ws-1"), sharedTemplateQueryKey("ws-1", "t-1")]) {
      expect(key.slice(0, prefix.length)).toEqual(prefix);
    }
  });
});
