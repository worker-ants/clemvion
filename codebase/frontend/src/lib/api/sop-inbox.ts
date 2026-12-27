import { apiClient } from "./client";
import type { ProcedureBookUserRef } from "./procedure-books";
import { unwrap } from "./unwrap";

/**
 * 보강함 API 클라이언트. 응답 형태는 CLE-SOP-INBOX 「API」와 백엔드 `modules/sop/inbox/dto` 를 따른다.
 *
 * 항목은 절차집이 받지 못한 고객 메시지 하나이고 묶음은 비슷한 항목끼리 모은 것이다.
 */

/** 서버 `sop-inbox.types.ts` 의 상한과 같다. */
export const SOP_INBOX_LIST_MAX = 300;
export const SOP_INBOX_EMBED_MAX = 100;
export const SOP_INBOX_RECLASSIFY_MAX = 20;
export const SOP_INBOX_DISMISS_REASON_MAX = 500;

export type SopInboxStatus = "new" | "reviewing" | "resolved" | "dismissed";
/** 사람이 고를 수 있는 상태. `resolved` 는 다시 분류만 정한다. */
export type SopInboxEditableStatus = Exclude<SopInboxStatus, "resolved">;
export type SopInboxStatusFilter = "open" | "resolved" | "dismissed" | "all";
export type SopInboxPeriod = "1d" | "7d" | "30d" | "90d";
/** `concept` 은 맞는 개념이 없던 항목, `procedure` 는 개념은 찾았지만 맞는 절차가 없던 항목이다. */
export type SopInboxKind = "concept" | "procedure";
export type SopInboxResultOutcome =
  | "procedure_found"
  | "undecided"
  | "concept_only"
  | "none"
  | "human"
  | "end";
export type SopInboxFailureReason =
  | "provider_error"
  | "invalid_answer"
  | "narrow_failed"
  | "model_unavailable"
  | "time_limit";
export type SopInboxSkipReason = "not_found" | "not_open" | "in_progress" | "no_input";

export interface SopInboxNamedRef {
  id: string;
  label: string;
}

/** 마지막으로 판정한 결과. 그 뒤에 다시 돌린 분류가 실패해도 남는다. */
export interface SopInboxResult {
  outcome: SopInboxResultOutcome;
  /** 판정에 쓴 승인 버전 */
  version: number;
  concept: SopInboxNamedRef | null;
  procedure: SopInboxNamedRef | null;
  at: string;
}

export interface SopInboxItem {
  id: number;
  status: SopInboxStatus;
  dismissReason: string | null;
  /** 고객이 보낸 글. 남아 있지 않으면 null 이다. */
  text: string | null;
  textState: "full" | "cut" | "missing";
  at: string;
  /** 메시지를 처리할 때 쓴 승인 버전 */
  bookVersion: number;
  workflowId: string;
  executionId: string;
  sessionId: string;
  turnIndex: number;
  changedBy: ProcedureBookUserRef | null;
  changedAt: string | null;
  result: SopInboxResult | null;
  /** 마지막 다시 분류가 실패한 이유. 실패하지 않았으면 null 이다. */
  lastFailureReason: SopInboxFailureReason | null;
}

export interface SopInboxGroup {
  kind: SopInboxKind;
  /** 절차 공백의 기준 개념. 개념 공백이거나 읽지 못했으면 null 이다. */
  concept: SopInboxNamedRef | null;
  /** 최신 항목부터. 항목이 없는 묶음은 오지 않는다. */
  items: SopInboxItem[];
}

export interface SopInbox {
  latestVersion: number | null;
  /** 조건에 맞는 항목이 300건을 넘어 최신 것만 실었다. */
  limited: boolean;
  similarity: { state: "ready" | "pending" | "unavailable"; missing: number | null };
  groups: SopInboxGroup[];
}

/**
 * 기간은 프리셋이나 직접 고른 시작일 · 종료일이다. 서버는 `period` 가 `custom` 일 때만 시작일을 읽고 `period` 가 없으면
 * 종료일까지의 7일로 본다. 그래서 직접 고른 기간에도 `period` 를 함께 보낸다.
 */
export type SopInboxListParams = { status: SopInboxStatusFilter } & (
  | { period: SopInboxPeriod }
  | { period: "custom"; startDate: string; endDate: string }
);

export interface SopInboxStatusChange {
  /** `from` 은 화면에서 본 상태다. 서버의 상태가 다르면 그 항목은 바꾸지 않는다. */
  items: { id: number; from: SopInboxStatus }[];
  status: SopInboxEditableStatus;
  /** `dismissed` 로 바꿀 때만 준다. */
  dismissReason?: string;
}

export interface SopInboxStatusChangeResult {
  changed: number[];
  skipped: { id: number; reason: "not_found" | "status_changed" }[];
}

export interface SopInboxEmbedResult {
  state: "done" | "unavailable" | "failed";
  embedded: number;
}

export interface SopInboxReclassifyItem {
  id: number;
  outcome: SopInboxResultOutcome | "failed" | "skipped";
  reason: SopInboxFailureReason | SopInboxSkipReason | null;
  status: SopInboxStatus | null;
  concept: SopInboxNamedRef | null;
  procedure: SopInboxNamedRef | null;
}

export interface SopInboxReclassifyResult {
  version: number | null;
  items: SopInboxReclassifyItem[];
}

/** 절차집 하나의 보강함 목록 전체. 조건과 무관하게 무효로 할 때 쓴다. */
export function sopInboxQueryPrefix(bookId: string) {
  return ["procedure-books", "inbox", bookId] as const;
}

export function sopInboxQueryKey(bookId: string, params: SopInboxListParams) {
  return [...sopInboxQueryPrefix(bookId), params] as const;
}

const base = (bookId: string) => `/procedure-books/${encodeURIComponent(bookId)}/inbox`;

export const sopInboxApi = {
  async list(bookId: string, params: SopInboxListParams): Promise<SopInbox> {
    return unwrap<SopInbox>(await apiClient.get(base(bookId), { params }));
  },

  async changeStatus(
    bookId: string,
    change: SopInboxStatusChange,
  ): Promise<SopInboxStatusChangeResult> {
    return unwrap<SopInboxStatusChangeResult>(await apiClient.patch(base(bookId), change));
  },

  /** 항목 원문의 임베딩을 만든다. 한 번에 100건까지다. */
  async embed(bookId: string, ids: number[]): Promise<SopInboxEmbedResult> {
    return unwrap<SopInboxEmbedResult>(await apiClient.post(`${base(bookId)}/embed`, { ids }));
  },

  /** 최신 승인 버전으로 다시 분류한다. 한 번에 20건까지이고 서버가 45초 안에 끝낸다. */
  async reclassify(bookId: string, ids: number[]): Promise<SopInboxReclassifyResult> {
    return unwrap<SopInboxReclassifyResult>(
      await apiClient.post(`${base(bookId)}/reclassify`, { ids }),
    );
  },
};
