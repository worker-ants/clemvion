import { apiClient } from "./client";
import { unwrap } from "./unwrap";

/**
 * 공유 템플릿 API 클라이언트. 응답 모양은 CLE-SOP-TEMPLATE 「API」를 따른다.
 *
 * 공유 템플릿은 워크스페이스가 게시한 템플릿이다. 서버와 함께 배포하는 기본 템플릿은 `procedure-books.ts` 의
 * `ProcedureBookTemplate` 이고 여기 타입과 섞지 않는다.
 */

/** 게시 본문의 한도. 서버 DTO 의 maxLength 와 같다. */
export const SHARED_TEMPLATE_NAME_MAX = 100;
export const SHARED_TEMPLATE_DESCRIPTION_MAX = 500;
/** 템플릿 하나를 공유할 수 있는 워크스페이스 수 */
export const SHARED_TEMPLATE_TARGET_LIMIT = 50;

/** 공유 템플릿 API 가 돌려주는 에러 코드(CLE-API-ERRCODES-SOP §6.26). 없는 템플릿은 공용 404 `RESOURCE_NOT_FOUND` 다. */
export const SHARED_TEMPLATE_ERROR_CODES = {
  reviewRequired: "PROCEDURE_BOOK_SHARED_TEMPLATE_REVIEW_REQUIRED",
  versionConflict: "PROCEDURE_BOOK_SHARED_TEMPLATE_VERSION_CONFLICT",
  sourceNotApproved: "PROCEDURE_BOOK_SHARED_TEMPLATE_SOURCE_NOT_APPROVED",
  targetNotAllowed: "PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_NOT_ALLOWED",
  targetLimitExceeded: "PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_LIMIT_EXCEEDED",
  definitionInvalid: "PROCEDURE_BOOK_SHARED_TEMPLATE_DEFINITION_INVALID",
} as const;

/** 공유 템플릿 목록 항목. 지금 워크스페이스가 게시했거나 공유받은 것이다. */
export interface SharedProcedureBookTemplate {
  id: string;
  name: string;
  description: string | null;
  /** 게시한 워크스페이스의 이름 */
  publisherName: string;
  /** 게시할 때마다 1씩 오르는 번호. 절차집의 승인 버전 번호와 다르다. */
  publishVersion: number;
  publishedAt: string;
  /** 바인딩에 쓰인 서비스 유형 */
  services: string[];
  /** 워크플로우 바인딩의 이름표 */
  workflowLabels: string[];
  /** 노드가 고른 지식 저장소에서 찾는 계약이 있는지 */
  usesKnowledgeBase: boolean;
  /** 지금 워크스페이스가 게시했는지 */
  owned: boolean;
  /** 원본 절차집. 공유받은 템플릿이거나 원본을 지웠으면 `null` 이다. */
  procedureBookId: string | null;
  /** 공유 대상 수. 공유받은 템플릿이면 `null` 이다. */
  shareCount: number | null;
}

/** 공유 대상 하나. 요청한 사람이 속하지 않은 워크스페이스면 이름이 `null` 이다. */
export interface SharedProcedureBookTemplateTarget {
  workspaceId: string;
  workspaceName: string | null;
}

/** 게시한 쪽의 관리자가 보는 템플릿 하나. 게시와 공유 대상 바꾸기도 이 모양으로 답한다. */
export interface SharedProcedureBookTemplateDetail extends SharedProcedureBookTemplate {
  shares: SharedProcedureBookTemplateTarget[];
}

/** 확인할 자리의 종류. 게시 대화상자가 묶는 순서도 이 순서다. */
export const SHARED_TEMPLATE_REVIEW_KINDS = [
  "guide",
  "customer_message",
  "procedure",
  "condition",
  "ontology",
  "tool",
  "http",
  "email",
  "webhook",
  "mcp",
  "workflow",
  "shop",
] as const;
export type SharedTemplateReviewKind = (typeof SHARED_TEMPLATE_REVIEW_KINDS)[number];

export type SharedTemplateReviewElementType =
  | "procedure"
  | "tool"
  | "guide"
  | "class"
  | "instance"
  | "relation";

/** 게시하기 전에 사람이 확인할 자리 하나 */
export interface SharedTemplateReviewItem {
  kind: SharedTemplateReviewKind;
  element: { type: SharedTemplateReviewElementType; id: string };
  /** 요소 안의 자리(`needs.orderId.description`). 다른 글이 없는 요소는 빈 문자열이고 `value` 는 ID 다. */
  path: string;
  value: string;
}

/** 게시할 최신 승인 버전의 번호와 그 버전에서 모은 확인할 자리 */
export interface SharedTemplatePublishReview {
  approvedVersion: number;
  items: SharedTemplateReviewItem[];
}

/** 공유 대상은 바꾼 것만 보낸다. 바꾼 것이 없는 쪽은 싣지 않는다. */
export interface SharedTemplateTargetChange {
  addWorkspaceIds?: string[];
  removeWorkspaceIds?: string[];
}

export interface SharedTemplatePublishInput extends SharedTemplateTargetChange {
  /** 확인한 승인 버전의 번호. 최신이 아니면 409 다. */
  approvedVersion: number;
  /** 화면이 읽은 게시 버전. 처음 게시하면 `null` 이다. */
  expectedPublishVersion: number | null;
  name: string;
  /** `null` 이면 설명이 없는 템플릿이 된다. 전에 있던 설명도 지워진다. */
  description: string | null;
  reviewed: boolean;
}

export interface SharedTemplatePublishResult {
  template: SharedProcedureBookTemplateDetail;
  /** `true` 면 공유 템플릿을 새로 만들었고(201), `false` 면 있던 것을 새 게시 버전으로 바꿨다(200). */
  created: boolean;
}

/** 공유 템플릿 쿼리 전체의 접두 키. 워크스페이스와 무관하게 모두 무효화할 때 쓴다. */
export function sharedTemplatesQueryPrefix() {
  return ["procedure-books", "shared-templates"] as const;
}

/** 목록 쿼리 키. 워크스페이스마다 보이는 템플릿이 달라서 워크스페이스를 키에 넣는다. */
export function sharedTemplatesQueryKey(workspaceId: string | null) {
  return [...sharedTemplatesQueryPrefix(), workspaceId, "list"] as const;
}

export function sharedTemplateQueryKey(workspaceId: string | null, templateId: string) {
  return [...sharedTemplatesQueryPrefix(), workspaceId, "one", templateId] as const;
}

/** 게시 대화상자가 한 번에 읽는 것(확인할 자리와 지금 게시본)의 키 */
export function sharedTemplatePublishContextQueryKey(workspaceId: string | null, bookId: string) {
  return ["procedure-books", "publish-context", workspaceId, bookId] as const;
}

const base = (templateId: string) =>
  `/shared-procedure-book-templates/${encodeURIComponent(templateId)}`;

const bookBase = (bookId: string) => `/procedure-books/${encodeURIComponent(bookId)}`;

/** 바꾼 것이 없는 쪽은 본문에서 뺀다. */
function targetChangeBody({ addWorkspaceIds, removeWorkspaceIds }: SharedTemplateTargetChange) {
  return {
    ...(addWorkspaceIds?.length ? { addWorkspaceIds } : {}),
    ...(removeWorkspaceIds?.length ? { removeWorkspaceIds } : {}),
  };
}

export const sharedProcedureBookTemplatesApi = {
  /** 지금 워크스페이스가 게시했거나 공유받은 템플릿. 마지막 게시 시각이 늦은 것부터 온다. */
  async list(): Promise<SharedProcedureBookTemplate[]> {
    return unwrap<{ items: SharedProcedureBookTemplate[] }>(
      await apiClient.get("/shared-procedure-book-templates"),
    ).items;
  },

  /** 지금 워크스페이스가 게시한 템플릿 하나와 공유 대상. 관리자 이상이 부른다. */
  async get(templateId: string): Promise<SharedProcedureBookTemplateDetail> {
    return unwrap<SharedProcedureBookTemplateDetail>(await apiClient.get(base(templateId)));
  },

  /** 최신 승인 버전에서 확인할 자리. 승인 버전이 없으면 409 `…_SOURCE_NOT_APPROVED` 다. */
  async publishReview(bookId: string): Promise<SharedTemplatePublishReview> {
    return unwrap<SharedTemplatePublishReview>(
      await apiClient.get(`${bookBase(bookId)}/publish-review-items`),
    );
  },

  /** 게시하거나 다시 게시한다. 그 사이 승인 버전이나 게시 버전이 바뀌었으면 409 `…_VERSION_CONFLICT` 다. */
  async publish(
    bookId: string,
    input: SharedTemplatePublishInput,
  ): Promise<SharedTemplatePublishResult> {
    const response = await apiClient.post(`${bookBase(bookId)}/publish`, {
      approvedVersion: input.approvedVersion,
      expectedPublishVersion: input.expectedPublishVersion,
      name: input.name,
      description: input.description,
      reviewed: input.reviewed,
      ...targetChangeBody(input),
    });
    return {
      template: unwrap<SharedProcedureBookTemplateDetail>(response),
      created: response.status === 201,
    };
  },

  /** 공유 대상만 바꾼다. 게시 버전은 오르지 않는다. */
  async updateTargets(
    templateId: string,
    change: SharedTemplateTargetChange,
  ): Promise<SharedProcedureBookTemplateDetail> {
    return unwrap<SharedProcedureBookTemplateDetail>(
      await apiClient.patch(base(templateId), targetChangeBody(change)),
    );
  },

  /** 게시를 거둔다. 이미 만든 절차집은 그대로다. */
  async withdraw(templateId: string): Promise<void> {
    await apiClient.delete(base(templateId));
  },

  /** 공유받은 워크스페이스에서 공유를 끊는다. */
  async leave(templateId: string): Promise<void> {
    await apiClient.post(`${base(templateId)}/leave`);
  },
};
