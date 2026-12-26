import { apiClient } from "./client";
import { normalizePagedResponse, type PagedResult } from "./paginated";
import type { ProcedureBookUserRef } from "./procedure-books";
import { unwrap } from "./unwrap";

/**
 * 고객 요청 승인 API 클라이언트. 응답 형태는 CLE-SOP-APPROVAL-DATA 「API」를 따른다.
 *
 * 승인 요청은 고객이 확정한 action 하나를 담당자가 승인하거나 거절하는 일이다. 초안을 승인 버전으로 만드는
 * 절차집 승인과 다르다. 값이 없는 필드는 `null` 이다.
 */

/** 서버의 상한과 같다. 메모와 고객 안내에 각각 적용된다. */
export const SOP_APPROVAL_REQUEST_TEXT_MAX = 500;
export const SOP_APPROVAL_REQUEST_PAGE_SIZE = 20;

export const SOP_APPROVAL_REQUEST_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "expired",
  "closed",
] as const;
export type SopApprovalRequestStatus = (typeof SOP_APPROVAL_REQUEST_STATUSES)[number];
export type SopApprovalRequestStatusFilter = SopApprovalRequestStatus | "all";

/** `closed` 인 이유 */
export const SOP_APPROVAL_REQUEST_CLOSE_REASONS = [
  "customer_cancelled",
  "version_changed",
  "session_ended",
  "execution_ended",
] as const;
export type SopApprovalRequestCloseReason = (typeof SOP_APPROVAL_REQUEST_CLOSE_REASONS)[number];

/** 승인한 action 의 처리 결과 */
export const SOP_APPROVAL_REQUEST_RESULTS = [
  "executed",
  "failed",
  "unknown",
  "not_run",
  "not_applied",
] as const;
export type SopApprovalRequestResult = (typeof SOP_APPROVAL_REQUEST_RESULTS)[number];

export interface SopApprovalRequestParam {
  name: string;
  label: string;
  value: unknown;
  /** 값의 출처 태그(`user` · `api` 등) */
  source: string;
  /** 고객 화면에는 보이지 않는 값 */
  internal: boolean;
}

export interface SopApprovalRequestCheck {
  /** `semantic` 은 값 하나의 의미 검증, `intent` 는 고객의 말과 맞는지 본 의도 부합 검증이다. */
  kind: "semantic" | "intent";
  target: string;
  verdict: "true" | "false" | "undecidable";
  reason: string;
}

/** 고객이 확정한 action 의 사본 */
export interface SopApprovalRequestAction {
  procedureId: string;
  procedureLabel: string;
  toolContractId: string;
  toolLabel: string;
  effect: "read" | "create" | "update" | "delete";
  /** 부르는 외부 API 이름 */
  api: string | null;
  params: SopApprovalRequestParam[];
  checks: SopApprovalRequestCheck[];
}

export interface SopApprovalRequest {
  /** 승인 요청 ID(`approvalRequestId`) */
  id: string;
  status: SopApprovalRequestStatus;
  closeReason: SopApprovalRequestCloseReason | null;
  /** 결정할 수 있는 가장 낮은 역할 */
  approverRole: "editor" | "admin";
  createdAt: string;
  expiresAt: string;
  decidedBy: ProcedureBookUserRef | null;
  decidedAt: string | null;
  /** 담당자끼리 보는 메모 */
  memo: string | null;
  /** 거절할 때 고객에게 그대로 전한 글 */
  customerMessage: string | null;
  result: SopApprovalRequestResult | null;
  /** 결정이나 만료를 대화에 반영한 시각 */
  appliedAt: string | null;
  /** 시험 실행의 요청이다. 승인해도 외부 서비스를 바꾸지 않는다. */
  dryRun: boolean;
  action: SopApprovalRequestAction;
  workflowId: string;
  executionId: string;
}

export interface SopApprovalRequestListParams {
  status: SopApprovalRequestStatusFilter;
  page: number;
}

export interface SopApprovalRequestDecideInput {
  decision: "approve" | "reject";
  memo?: string;
  /** 거절할 때만 보낸다. 승인에 붙이면 서버가 400 으로 거절한다. */
  customerMessage?: string;
}

/** 결정 API 가 돌려주는 에러 코드. 역할 부족과 없는 요청은 공용 코드다. */
export const SOP_APPROVAL_REQUEST_ERROR_CODES = {
  notPending: "SOP_APPROVAL_NOT_PENDING",
  editorRequired: "EDITOR_REQUIRED",
  adminRequired: "ADMIN_REQUIRED",
} as const;

/** 절차집 하나의 승인 요청 전체. 목록과 요청 하나를 함께 무효로 할 때 쓴다. */
export function sopApprovalRequestsQueryPrefix(bookId: string) {
  return ["procedure-books", "approval-requests", bookId] as const;
}

export function sopApprovalRequestsQueryKey(bookId: string, params: SopApprovalRequestListParams) {
  return [...sopApprovalRequestsQueryPrefix(bookId), "list", params] as const;
}

export function sopApprovalRequestQueryKey(bookId: string, approvalRequestId: string) {
  return [...sopApprovalRequestsQueryPrefix(bookId), "one", approvalRequestId] as const;
}

const base = (bookId: string) => `/procedure-books/${encodeURIComponent(bookId)}/approval-requests`;

export const sopApprovalRequestsApi = {
  async list(
    bookId: string,
    { status, page }: SopApprovalRequestListParams,
  ): Promise<PagedResult<SopApprovalRequest>> {
    const { data } = await apiClient.get(base(bookId), {
      params: { status, page, limit: SOP_APPROVAL_REQUEST_PAGE_SIZE },
    });
    return normalizePagedResponse<SopApprovalRequest>(data, page);
  },

  /** 상태와 관계없이 요청 하나를 읽는다. 이 절차집에 없으면 null 이다. */
  async get(bookId: string, approvalRequestId: string): Promise<SopApprovalRequest | null> {
    const { data } = await apiClient.get(base(bookId), { params: { approvalRequestId } });
    return normalizePagedResponse<SopApprovalRequest>(data).items[0] ?? null;
  },

  /** 결정을 저장하고 저장한 항목을 받는다. 서버는 action 의 실행 결과를 기다리지 않는다. */
  async decide(
    bookId: string,
    approvalRequestId: string,
    input: SopApprovalRequestDecideInput,
  ): Promise<SopApprovalRequest> {
    return unwrap<SopApprovalRequest>(
      await apiClient.post(
        `${base(bookId)}/${encodeURIComponent(approvalRequestId)}/decide`,
        input,
      ),
    );
  },
};
