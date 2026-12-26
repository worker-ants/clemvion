import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AxiosResponse } from "axios";

const getMock = vi.fn();
const postMock = vi.fn();
const deleteMock = vi.fn();
const patchMock = vi.fn();

vi.mock("../client", () => ({
  apiClient: {
    get: (...args: unknown[]) => getMock(...args),
    post: (...args: unknown[]) => postMock(...args),
    delete: (...args: unknown[]) => deleteMock(...args),
    patch: (...args: unknown[]) => patchMock(...args),
  },
}));

import {
  procedureBookExportFileName,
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
  sharedTemplate: null,
  latestVersion: {
    version: 3,
    versionId: "22222222-2222-4222-8222-222222222222",
    approvedAt: "2026-12-01T09:00:00.000Z",
    approvedBy: { id: "u1", name: "Kim" },
    services: ["cafe24"],
    warningCount: 0,
    embeddingModel: "text-embedding-3-small",
    needsReapproval: false,
    usesKnowledgeBase: false,
    workflowLabels: [],
  },
  hasUnapprovedChanges: false,
  createdAt: "2026-11-01T09:00:00.000Z",
  updatedAt: "2026-12-01T09:00:00.000Z",
  updatedBy: { id: "u1", name: "Kim" },
};

beforeEach(() => vi.clearAllMocks());

// 고르는 자리(노드 설정 · 통계 필터 · 알림 규칙)는 백엔드 상한 100개를 넘는 절차집도 보여야 한다(NERV Task CLE-T-H5GAS8).
describe("procedureBooksApi.listOptions", () => {
  const page = (page: number, totalPages: number, ids: string[]) =>
    fakeAxios({
      data: ids.map((id) => ({ ...BOOK, id })),
      pagination: { page, limit: 100, totalItems: 3, totalPages },
    });

  it("끝 페이지까지 이름순으로 읽어 하나로 합쳐요", async () => {
    getMock.mockImplementation(
      (_url: string, { params }: { params: { page: number } }) =>
        Promise.resolve(page(params.page, 3, [`b${params.page}`])),
    );
    const result = await procedureBooksApi.listOptions();
    expect(result.items.map((b) => b.id)).toEqual(["b1", "b2", "b3"]);
    expect(getMock.mock.calls.map(([, config]) => config.params)).toEqual(
      [1, 2, 3].map((n) => ({ limit: 100, sort: "name", order: "asc", page: n })),
    );
  });

  it.each([0, 1])("전체가 %i 페이지면 한 번만 읽어요", async (totalPages) => {
    getMock.mockResolvedValue(page(1, totalPages, []));
    expect((await procedureBooksApi.listOptions()).items).toEqual([]);
    expect(getMock).toHaveBeenCalledTimes(1);
  });

  it("읽는 동안 목록이 밀려 같은 절차집이 두 번 오면 하나만 남겨요", async () => {
    getMock
      .mockResolvedValueOnce(page(1, 2, ["b1", "b2"]))
      .mockResolvedValueOnce(page(2, 2, ["b2", "b3"]));
    const { items } = await procedureBooksApi.listOptions();
    expect(items.map((b) => b.id)).toEqual(["b1", "b2", "b3"]);
  });
});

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

// 상세 · 가져오기 · 검증 · 승인 · 버전 · 내보내기 · 사용처 (NERV CLE-SOP-BOOK-UI 「API」, Task CLE-T-610C0P).
describe("procedureBooksApi 상세 · 쓰기 엔드포인트", () => {
  const ID = BOOK.id;
  const CHECK = { ok: true, errorCount: 0, warningCount: 0, issues: [] };

  it("상세는 응답 봉투를 벗겨 돌려줘요", async () => {
    const detail = {
      ...BOOK,
      draft: { definition: { formatVersion: 1 }, revision: 7 },
      embeddingConfigured: true,
    };
    getMock.mockResolvedValue(fakeAxios({ data: detail }));

    await expect(procedureBooksApi.get(ID)).resolves.toEqual(detail);
    expect(getMock).toHaveBeenCalledWith(`/procedure-books/${ID}`);
  });

  it("만들기는 이름 · 설명 · 파일만 보내고 빈 설명은 빼요", async () => {
    postMock.mockResolvedValue(fakeAxios({ data: { id: ID } }));

    await procedureBooksApi.create({
      name: "CS",
      description: "",
      files: [{ name: "book.yaml", content: "formatVersion: 1\n" }],
    });

    expect(postMock).toHaveBeenCalledWith("/procedure-books", {
      name: "CS",
      files: [{ name: "book.yaml", content: "formatVersion: 1\n" }],
    });
  });

  it("공유 템플릿으로 만들면 sharedTemplateId 만 보내요", async () => {
    postMock.mockResolvedValue(fakeAxios({ data: { id: BOOK.id } }));

    await procedureBooksApi.create({ name: "CS", sharedTemplateId: "t-1" });

    expect(postMock).toHaveBeenCalledWith("/procedure-books", { name: "CS", sharedTemplateId: "t-1" });
  });

  it("템플릿으로 만들면 templateKey 를 보내요", async () => {
    postMock.mockResolvedValue(fakeAxios({ data: { id: ID } }));

    await procedureBooksApi.create({ name: "CS", templateKey: "cafe24-cs-standard" });

    expect(postMock).toHaveBeenCalledWith("/procedure-books", {
      name: "CS",
      templateKey: "cafe24-cs-standard",
    });
  });

  it("템플릿 목록은 고정 목록의 items 를 돌려줘요", async () => {
    const template = { key: "cafe24-cs-standard", name: "Cafe24 쇼핑몰 CS 표준 절차집", services: ["cafe24"] };
    getMock.mockResolvedValue(fakeAxios({ data: { items: [template] } }));

    await expect(procedureBooksApi.templates()).resolves.toEqual([template]);
    expect(getMock).toHaveBeenCalledWith("/procedure-book-templates");
  });

  it("초안 저장은 정의와 expectedRevision 을 PATCH 로 보내고 새 초안 · 검증 결과를 돌려줘요", async () => {
    const saved = { id: ID, draft: { definition: { formatVersion: 1 }, revision: 8 }, check: CHECK };
    patchMock.mockResolvedValue(fakeAxios({ data: saved }));

    await expect(
      procedureBooksApi.update(ID, { definition: { formatVersion: 1 }, expectedRevision: 7 }),
    ).resolves.toEqual(saved);

    expect(patchMock).toHaveBeenCalledWith(`/procedure-books/${ID}`, {
      definition: { formatVersion: 1 },
      expectedRevision: 7,
    });
  });

  it("가져오기는 파일과 expectedRevision 을 보내요", async () => {
    postMock.mockResolvedValue(fakeAxios({ data: { id: ID, check: CHECK } }));

    await procedureBooksApi.importYaml(ID, {
      files: [{ name: "a.yml", content: "x: 1" }],
      expectedRevision: 3,
    });

    expect(postMock).toHaveBeenCalledWith(`/procedure-books/${ID}/import`, {
      files: [{ name: "a.yml", content: "x: 1" }],
      expectedRevision: 3,
    });
  });

  it("검증은 정의를 주지 않으면 빈 본문으로 저장된 초안을 검증해요", async () => {
    postMock.mockResolvedValue(fakeAxios({ data: CHECK }));

    await expect(procedureBooksApi.check(ID)).resolves.toEqual(CHECK);
    expect(postMock).toHaveBeenCalledWith(`/procedure-books/${ID}/check`, {});
  });

  it("승인은 201 이면 새 버전, 200 이면 이미 있는 버전으로 알려요", async () => {
    const version = { version: 4, warnings: [] };
    postMock.mockResolvedValueOnce({ ...fakeAxios({ data: version }), status: 201 });
    postMock.mockResolvedValueOnce(fakeAxios({ data: version }));

    await expect(
      procedureBooksApi.approve(ID, { expectedRevision: 7, note: "첫 승인" }),
    ).resolves.toEqual({ version, created: true });
    await expect(
      procedureBooksApi.approve(ID, { expectedRevision: 7 }),
    ).resolves.toEqual({ version, created: false });
    expect(postMock).toHaveBeenNthCalledWith(1, `/procedure-books/${ID}/approve`, {
      expectedRevision: 7,
      note: "첫 승인",
    });
    expect(postMock).toHaveBeenNthCalledWith(2, `/procedure-books/${ID}/approve`, {
      expectedRevision: 7,
    });
  });

  it("버전 목록은 페이지 응답을 정규화하고 버전 하나는 봉투를 벗겨요", async () => {
    getMock.mockResolvedValueOnce(
      fakeAxios({
        data: [{ version: 2 }],
        pagination: { page: 1, limit: 20, totalItems: 1, totalPages: 1 },
      }),
    );
    getMock.mockResolvedValueOnce(fakeAxios({ data: { version: 2, definition: {} } }));

    const list = await procedureBooksApi.listVersions(ID, { page: 1, limit: 20 });
    const one = await procedureBooksApi.getVersion(ID, 2);

    expect(getMock).toHaveBeenNthCalledWith(1, `/procedure-books/${ID}/versions`, {
      params: { page: 1, limit: 20 },
    });
    expect(list.items).toEqual([{ version: 2 }]);
    expect(getMock).toHaveBeenNthCalledWith(2, `/procedure-books/${ID}/versions/2`);
    expect(one).toEqual({ version: 2, definition: {} });
  });

  it("옛 버전 불러오기는 expectedRevision 을 보내요", async () => {
    postMock.mockResolvedValue(fakeAxios({ data: { id: ID, check: CHECK } }));

    await procedureBooksApi.restoreVersion(ID, 2, { expectedRevision: 9 });

    expect(postMock).toHaveBeenCalledWith(
      `/procedure-books/${ID}/versions/2/restore`,
      { expectedRevision: 9 },
    );
  });

  it("내보내기는 version 쿼리로 YAML 을 Blob 으로 받아요", async () => {
    getMock.mockResolvedValue(fakeAxios("formatVersion: 1\n"));

    const blob = await procedureBooksApi.exportYaml(ID, "draft");

    expect(getMock).toHaveBeenCalledWith(`/procedure-books/${ID}/export`, {
      params: { version: "draft" },
      responseType: "blob",
    });
    expect(blob).toBeInstanceOf(Blob);
  });

  it("사용처는 고정 목록의 items 를 돌려줘요", async () => {
    const usage = {
      workflowId: "wf-1",
      workflowName: "주문 응대",
      nodes: [{ nodeId: "n1", nodeName: "SOP" }],
    };
    getMock.mockResolvedValue(fakeAxios({ data: { items: [usage] } }));

    await expect(procedureBooksApi.usages(ID)).resolves.toEqual([usage]);
    expect(getMock).toHaveBeenCalledWith(`/procedure-books/${ID}/usages`);
  });

  it("삭제는 DELETE 를 보내요", async () => {
    deleteMock.mockResolvedValue({ status: 204 });

    await procedureBooksApi.remove(ID);

    expect(deleteMock).toHaveBeenCalledWith(`/procedure-books/${ID}`);
  });
});

describe("procedureBookExportFileName", () => {
  it("승인 버전은 -v<번호>, 초안은 -draft 를 붙이고 쓸 수 없는 글자는 _ 로 바꿔요", () => {
    expect(procedureBookExportFileName("CS 표준", 3)).toBe("CS 표준-v3.yaml");
    expect(procedureBookExportFileName('a/b:c*?"<>|\\', "draft")).toBe(
      "a_b_c_______-draft.yaml",
    );
    expect(procedureBookExportFileName("tab\there", 1)).toBe("tab_here-v1.yaml");
  });
});
