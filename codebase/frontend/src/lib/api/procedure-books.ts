import { apiClient } from "./client";
import {
  collectAllPages,
  normalizePagedResponse,
  type PagedResult,
} from "./paginated";
import { unwrap } from "./unwrap";

/**
 * 절차집 API 클라이언트. 응답 형태는 CLE-SOP-BOOK-UI 「API」와 백엔드
 * `modules/sop/procedure-books/dto/responses/procedure-book-response.dto.ts` 를 따른다.
 *
 * 절차집 목록 · 상세 화면과 SOP 에이전트 노드 설정 패널이 함께 쓴다.
 */

export interface ProcedureBookUserRef {
  id: string;
  name: string;
}

/** 최신 승인 버전 요약. 승인 버전이 없는 절차집은 `latestVersion` 이 `null` 이다. */
export interface ProcedureBookLatestVersion {
  version: number;
  versionId: string;
  approvedAt: string;
  approvedBy: ProcedureBookUserRef;
  /** 그 버전의 바인딩이 쓰는 서비스 유형 목록(`http` · `cafe24` · `makeshop` · `email` · `webhook` · `mcp`). */
  services: string[];
  warningCount: number;
  embeddingModel: string;
  needsReapproval: boolean;
  /** 그 버전에 노드가 고른 지식 저장소에서 찾는 계약이 있는지. 노드 설정의 지식 저장소 묶음을 보일지 정한다. */
  usesKnowledgeBase: boolean;
  /** 그 버전의 워크플로우 바인딩에 나오는 이름표(절차집에 나오는 순서, 중복 없음). 노드 설정이 이름표마다 워크플로우를 고르게 한다. */
  workflowLabels: string[];
}

/** 공유 템플릿으로 만든 절차집의 출처. 이름과 게시 버전은 만들 때의 값이다. */
export interface ProcedureBookSharedTemplateOrigin {
  name: string;
  publishVersion: number;
  /** 지금 게시 버전. 공유가 끊겼거나 게시를 거뒀으면 `null` 이고 새 버전을 알리지 않는다. */
  currentPublishVersion: number | null;
}

export interface ProcedureBookSummary {
  id: string;
  name: string;
  description: string | null;
  templateKey: string | null;
  /** 공유 템플릿으로 만들지 않았으면 `null` 이다. */
  sharedTemplate: ProcedureBookSharedTemplateOrigin | null;
  latestVersion: ProcedureBookLatestVersion | null;
  hasUnapprovedChanges: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: ProcedureBookUserRef;
}

export interface ProcedureBookListParams {
  page?: number;
  /** 백엔드 상한은 100 이다. */
  limit?: number;
  sort?: "name" | "created_at" | "updated_at";
  order?: "asc" | "desc";
  search?: string;
}

/** 목록 쿼리 전체의 접두 키. 파라미터와 무관하게 모든 목록 캐시를 무효화할 때 쓴다. */
export function procedureBooksListQueryPrefix() {
  return ["procedure-books", "list"] as const;
}

/** 목록 쿼리 키. 파라미터마다 캐시를 나눈다. */
export function procedureBooksListQueryKey(params: ProcedureBookListParams) {
  return ["procedure-books", "list", params] as const;
}

/** 고르는 자리의 목록을 읽을 때 한 페이지의 조건. 백엔드 상한인 100개씩 이름순으로 읽는다. */
const PROCEDURE_BOOK_OPTIONS_PARAMS = {
  limit: 100,
  sort: "name",
  order: "asc",
} satisfies ProcedureBookListParams;

/** 절차집을 고르는 자리(노드 설정 · 통계 필터 · 알림 규칙)가 함께 쓰는 쿼리. 워크스페이스의 절차집이 모두 들어 있다. */
export const procedureBookOptionsQuery = {
  queryKey: ["procedure-books", "list", "options"] as const,
  queryFn: () => procedureBooksApi.listOptions(),
};

/**
 * 정의. 서버가 돌려주는 것은 정규형이다. 폼 편집은 CLE-SOP-BOOK-SCHEMA 의 키를 그대로 고쳐 보내고
 * 형식 검사는 서버가 하므로 키를 좁히지 않는다.
 */
export type ProcedureBookDefinition = Record<string, unknown>;

export interface ProcedureBookDraft {
  definition: ProcedureBookDefinition;
  /** 화면이 읽은 초안 revision. 가져오기 · 승인 · 옛 버전 불러오기에 그대로 돌려보낸다. */
  revision: number;
}

export interface ProcedureBookDetail extends ProcedureBookSummary {
  draft: ProcedureBookDraft;
  /** 워크스페이스에 기본 임베딩 설정이 있는지. 없으면 승인할 수 없다. */
  embeddingConfigured: boolean;
}

/** 승인 검증 결과의 대상 종류. 화면의 묶음 순서도 이 순서다. */
export const PROCEDURE_BOOK_CHECK_KINDS = [
  "class",
  "instance",
  "relation",
  "edge",
  "procedure",
  "tool",
  "guide",
] as const;
export type ProcedureBookCheckKind = (typeof PROCEDURE_BOOK_CHECK_KINDS)[number];

export interface ProcedureBookCheckIssue {
  severity: "error" | "warning";
  code: string;
  kind: ProcedureBookCheckKind;
  /** 대상 ID. 정의 전체에 걸린 항목이면 빈 문자열일 수 있다. */
  target: string;
  /** `target` 이 길어 뒤를 잘랐다. 마지막 ID 가 온전하지 않다. */
  targetTruncated?: true;
  /** 정의 안 경로(`procedures[3].next[0].to`). 없을 수 있다. */
  path?: string;
  /** `path` 가 길어 뒤를 잘랐다. 온전한 경로로 쓰지 않는다. */
  pathTruncated?: true;
  /** 영문 설명. 화면에는 `translateProcedureBookCheckIssue` 로 화면 언어에 맞춰 보인다. */
  message: string;
  /** 설명에 끼운 값과 문장을 가르는 `reason`. 끼운 값이 없는 문장과 옛 버전에 저장된 경고에는 없다. */
  params?: Record<string, string | number>;
}

/** `errorCount` · `warningCount` 는 전체 수다. 둘의 합이 `issues` 길이보다 크면 일부만 실렸다. */
export interface ProcedureBookCheckResult {
  ok: boolean;
  errorCount: number;
  warningCount: number;
  issues: ProcedureBookCheckIssue[];
}

/** 초안 저장 · 가져오기 · 옛 버전 불러오기의 응답. 새 초안과 그 검증 결과다. */
export interface ProcedureBookSaveResult extends ProcedureBookDetail {
  check: ProcedureBookCheckResult;
}

export interface ProcedureBookVersionSummary {
  version: number;
  versionId: string;
  approvedAt: string;
  approvedBy: ProcedureBookUserRef;
  note: string | null;
  services: string[];
  warningCount: number;
  embeddingModel: string;
}

export interface ProcedureBookVersionDetail extends ProcedureBookVersionSummary {
  definition: ProcedureBookDefinition;
  /** 승인할 때 남은 경고 */
  warnings: ProcedureBookCheckIssue[];
}

export interface ProcedureBookUsage {
  workflowId: string;
  workflowName: string;
  nodes: { nodeId: string; nodeName: string }[];
}

/** YAML 파일 하나. `content` 는 파일 텍스트 그대로다. */
export interface ProcedureBookFile {
  name: string;
  content: string;
}

/**
 * 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 의 `details.errors[]` 항목. 줄 · 열은 1부터 센다.
 *
 * `message` 는 영문이다. `code` 는 어느 문장인지, `params` 는 문장에 끼운 값이다. 한국어 화면은 이 둘로 문장을 고른다
 * (`lib/i18n/procedure-book-definition-labels.ts`). 이 필드를 보내지 않는 옛 서버의 응답이면 둘 다 없다.
 */
export interface ProcedureBookDefinitionError {
  file?: string;
  line?: number;
  column?: number;
  path: string;
  /** `path` 를 잘랐으면 `true`. 자른 경로로는 정의 안의 자리를 찾지 못한다. */
  pathTruncated?: boolean;
  code?: string;
  message: string;
  params?: Record<string, string | number>;
}

/** 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 의 `details`. 서버는 에러를 앞에서부터 한도까지만 싣는다. */
export interface ProcedureBookDefinitionErrorList {
  errors: ProcedureBookDefinitionError[];
  /** 찾은 에러의 수. `errors` 에 싣지 않은 것도 센다. */
  totalErrors: number;
  /** `false` 면 서버가 끝까지 세지 않았다. `totalErrors` 건 이상이 있다. */
  totalErrorsExact: boolean;
}

/** 절차집 API 가 돌려주는 에러 코드(CLE-SOP-BOOK-UI 「에러」). */
export const PROCEDURE_BOOK_ERROR_CODES = {
  definitionInvalid: "PROCEDURE_BOOK_DEFINITION_INVALID",
  revisionConflict: "PROCEDURE_BOOK_REVISION_CONFLICT",
  inUse: "PROCEDURE_BOOK_IN_USE",
  approvalRequestsOpen: "PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN",
  checkFailed: "PROCEDURE_BOOK_CHECK_FAILED",
  embeddingFailed: "PROCEDURE_BOOK_EMBEDDING_FAILED",
  importTimeout: "PROCEDURE_BOOK_IMPORT_TIMEOUT",
  modelConfigNotFound: "MODEL_CONFIG_NOT_FOUND",
} as const;

export interface ProcedureBookCreateInput {
  name: string;
  description?: string | null;
  /** 이 기본 템플릿의 정의를 초안으로 복사한다. `sharedTemplateId` · `files` 와 함께 줄 수 없다. */
  templateKey?: string;
  /** 이 공유 템플릿의 지금 게시 버전을 초안으로 복사한다. `templateKey` · `files` 와 함께 줄 수 없다. */
  sharedTemplateId?: string;
  /** 셋을 모두 주지 않으면 빈 정의로 만든다. */
  files?: ProcedureBookFile[];
}

/** 템플릿 목록 항목(`GET /procedure-book-templates`). `services` 는 템플릿 바인딩의 서비스 유형이다. */
export interface ProcedureBookTemplate {
  key: string;
  name: string;
  services: string[];
}

/** 폼으로 고친 초안 저장. 정의 전체를 보내고 읽은 revision 을 함께 보낸다. */
export interface ProcedureBookUpdateDraftInput {
  definition: ProcedureBookDefinition;
  expectedRevision: number;
}

export interface ProcedureBookImportInput {
  files: ProcedureBookFile[];
  expectedRevision: number;
}

export interface ProcedureBookApproveInput {
  expectedRevision: number;
  note?: string;
}

export interface ProcedureBookApproveResult {
  version: ProcedureBookVersionDetail;
  /** `true` 면 새 버전을 만들었고(201), `false` 면 같은 정의의 버전이 이미 있었다(200). */
  created: boolean;
}

export interface ProcedureBookVersionListParams {
  page?: number;
  limit?: number;
}

/** 내보낼 대상. 승인 버전 번호나 지금 초안. */
export type ProcedureBookExportTarget = number | "draft";

/** 상세 쿼리 전체의 접두 키. 절차집과 무관하게 모든 상세 캐시를 무효화할 때 쓴다. */
export function procedureBookDetailQueryPrefix() {
  return ["procedure-books", "detail"] as const;
}

export function procedureBookDetailQueryKey(id: string) {
  return ["procedure-books", "detail", id] as const;
}

/** 한 절차집의 버전 목록 전체(모든 페이지)의 접두 키. */
export function procedureBookVersionsQueryPrefix(id: string) {
  return ["procedure-books", "versions", id] as const;
}

export function procedureBookVersionsQueryKey(
  id: string,
  params: ProcedureBookVersionListParams,
) {
  return ["procedure-books", "versions", id, params] as const;
}

export function procedureBookVersionQueryKey(id: string, version: number) {
  return ["procedure-books", "version", id, version] as const;
}

/** 저장된 초안의 승인 검증 결과. 초안 revision 이 바뀌면 다시 검증한다. */
export function procedureBookCheckQueryKey(id: string, revision: number) {
  return ["procedure-books", "check", id, revision] as const;
}

export function procedureBookUsagesQueryKey(id: string) {
  return ["procedure-books", "usages", id] as const;
}

export function procedureBookTemplatesQueryKey() {
  return ["procedure-books", "templates"] as const;
}

// 서버 `procedure-book-export-file-name.ts` 와 같은 규칙. 파일 시스템이 받지 않는 글자와 제어 문자를 `_` 로 바꾼다.
const EXPORT_FILE_NAME_FORBIDDEN = /[\\/:*?"<>|\u0000-\u001f\u007f]/g;

/** 내보내기 파일 이름. `<이름>-v<번호>.yaml` 또는 `<이름>-draft.yaml` 이다. */
export function procedureBookExportFileName(
  name: string,
  target: ProcedureBookExportTarget,
): string {
  const safe = name.replace(EXPORT_FILE_NAME_FORBIDDEN, "_");
  return target === "draft" ? `${safe}-draft.yaml` : `${safe}-v${target}.yaml`;
}

const base = (id: string) => `/procedure-books/${encodeURIComponent(id)}`;

export const procedureBooksApi = {
  async list(
    params: ProcedureBookListParams = {},
  ): Promise<PagedResult<ProcedureBookSummary>> {
    const { search, ...rest } = params;
    const { data } = await apiClient.get("/procedure-books", {
      params: { ...rest, ...(search ? { search } : {}) },
    });
    return normalizePagedResponse<ProcedureBookSummary>(data, params.page ?? 1);
  },

  /** 워크스페이스의 절차집을 끝 페이지까지 읽는다. */
  async listOptions(): Promise<{ items: ProcedureBookSummary[] }> {
    return {
      items: await collectAllPages((page) =>
        procedureBooksApi.list({ ...PROCEDURE_BOOK_OPTIONS_PARAMS, page }),
      ),
    };
  },

  async get(id: string): Promise<ProcedureBookDetail> {
    return unwrap<ProcedureBookDetail>(await apiClient.get(base(id)));
  },

  /** 빈 정의 · 기본 템플릿 · 공유 템플릿 · YAML 파일로 만든다. 템플릿이 없으면 404 `RESOURCE_NOT_FOUND` 다. */
  async create(input: ProcedureBookCreateInput): Promise<ProcedureBookSaveResult> {
    const body: Record<string, unknown> = { name: input.name };
    if (input.description) body.description = input.description;
    if (input.templateKey) body.templateKey = input.templateKey;
    if (input.sharedTemplateId) body.sharedTemplateId = input.sharedTemplateId;
    if (input.files && input.files.length > 0) body.files = input.files;
    return unwrap<ProcedureBookSaveResult>(
      await apiClient.post("/procedure-books", body),
    );
  },

  async remove(id: string): Promise<void> {
    await apiClient.delete(base(id));
  },

  /**
   * 폼으로 고친 초안을 저장한다(`PATCH`). 구조가 틀리면 400 `PROCEDURE_BOOK_DEFINITION_INVALID`,
   * 다른 요청이 먼저 저장했으면 409 `PROCEDURE_BOOK_REVISION_CONFLICT` 다.
   */
  async update(id: string, input: ProcedureBookUpdateDraftInput): Promise<ProcedureBookSaveResult> {
    return unwrap<ProcedureBookSaveResult>(
      await apiClient.patch(base(id), {
        definition: input.definition,
        expectedRevision: input.expectedRevision,
      }),
    );
  },

  /** YAML 파일로 초안을 통째로 바꾼다. */
  async importYaml(
    id: string,
    input: ProcedureBookImportInput,
  ): Promise<ProcedureBookSaveResult> {
    return unwrap<ProcedureBookSaveResult>(
      await apiClient.post(`${base(id)}/import`, {
        files: input.files,
        expectedRevision: input.expectedRevision,
      }),
    );
  },

  /** 승인 검증. 정의를 주지 않으면 지금 저장된 초안을 검증한다. */
  async check(
    id: string,
    definition?: ProcedureBookDefinition,
  ): Promise<ProcedureBookCheckResult> {
    return unwrap<ProcedureBookCheckResult>(
      await apiClient.post(`${base(id)}/check`, definition ? { definition } : {}),
    );
  },

  async approve(
    id: string,
    input: ProcedureBookApproveInput,
  ): Promise<ProcedureBookApproveResult> {
    const body: Record<string, unknown> = { expectedRevision: input.expectedRevision };
    if (input.note) body.note = input.note;
    const response = await apiClient.post(`${base(id)}/approve`, body);
    return {
      version: unwrap<ProcedureBookVersionDetail>(response),
      created: response.status === 201,
    };
  },

  async listVersions(
    id: string,
    params: ProcedureBookVersionListParams = {},
  ): Promise<PagedResult<ProcedureBookVersionSummary>> {
    const { data } = await apiClient.get(`${base(id)}/versions`, { params });
    return normalizePagedResponse<ProcedureBookVersionSummary>(data, params.page ?? 1);
  },

  async getVersion(id: string, version: number): Promise<ProcedureBookVersionDetail> {
    return unwrap<ProcedureBookVersionDetail>(
      await apiClient.get(`${base(id)}/versions/${version}`),
    );
  },

  /** 옛 승인 버전의 정의를 초안으로 불러온다. 승인 버전은 바뀌지 않는다. */
  async restoreVersion(
    id: string,
    version: number,
    input: { expectedRevision: number },
  ): Promise<ProcedureBookSaveResult> {
    return unwrap<ProcedureBookSaveResult>(
      await apiClient.post(`${base(id)}/versions/${version}/restore`, {
        expectedRevision: input.expectedRevision,
      }),
    );
  },

  /** YAML 하나로 내보낸다. 다운로드(createObjectURL · anchor)는 호출부가 한다. */
  async exportYaml(id: string, target: ProcedureBookExportTarget): Promise<Blob> {
    const response = await apiClient.get(`${base(id)}/export`, {
      params: { version: String(target) },
      responseType: "blob",
    });
    return response.data instanceof Blob
      ? response.data
      : new Blob([response.data as BlobPart], { type: "application/yaml" });
  },

  /** 서버 코드에 있는 절차집 템플릿 목록. 멤버면 볼 수 있다. */
  async templates(): Promise<ProcedureBookTemplate[]> {
    return unwrap<{ items: ProcedureBookTemplate[] }>(await apiClient.get("/procedure-book-templates"))
      .items;
  },

  async usages(id: string): Promise<ProcedureBookUsage[]> {
    return unwrap<{ items: ProcedureBookUsage[] }>(await apiClient.get(`${base(id)}/usages`))
      .items;
  },
};
