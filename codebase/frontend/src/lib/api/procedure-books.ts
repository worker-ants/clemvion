import { apiClient } from "./client";
import { normalizePagedResponse, type PagedResult } from "./paginated";

/**
 * 절차집 API 클라이언트. 응답 형태는 CLE-SOP-BOOK-UI 「API」와 백엔드
 * `modules/sop/procedure-books/dto/responses/procedure-book-response.dto.ts` 를 따른다.
 *
 * 지금은 SOP 에이전트 노드 설정 패널이 절차집을 고르는 데 쓰는 목록 조회만 둔다.
 * 절차집 목록 · 상세 화면이 생기면 나머지 엔드포인트를 여기에 더한다.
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
  /** 그 버전의 바인딩이 쓰는 서비스 유형 목록(`http` · `cafe24` · `makeshop`). */
  services: string[];
  warningCount: number;
  embeddingModel: string;
  needsReapproval: boolean;
}

export interface ProcedureBookSummary {
  id: string;
  name: string;
  description: string | null;
  templateKey: string | null;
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

/** 목록 쿼리 키. 파라미터마다 캐시를 나눈다. */
export function procedureBooksListQueryKey(params: ProcedureBookListParams) {
  return ["procedure-books", "list", params] as const;
}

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
};
