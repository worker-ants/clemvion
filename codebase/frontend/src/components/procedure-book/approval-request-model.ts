import {
  SOP_APPROVAL_REQUEST_ERROR_CODES,
  SOP_APPROVAL_REQUEST_TEXT_MAX,
  type SopApprovalRequest,
  type SopApprovalRequestCheck,
} from "@/lib/api/sop-approval-requests";
import type { TFunction } from "@/lib/i18n";
import { readProcedureBookError } from "./procedure-book-errors";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** 결정했거나 시한이 지났지만 대화에 아직 반영하지 않은 요청이다(CLE-SOP-APPROVAL-DATA 「처리 중」). */
export function isApprovalInProgress(request: SopApprovalRequest): boolean {
  if (request.status === "pending" || request.status === "closed") return false;
  return request.appliedAt === null && request.result === null;
}

/** 시한까지 남은 시간. 결정할 수 있는지는 서버가 판정하므로 여기서는 보이기만 한다. */
export function remainingTimeText(t: TFunction, expiresAt: string, now: number): string {
  const left = new Date(expiresAt).getTime() - now;
  if (left <= 0) return t("procedureBooks.approvalRequests.remaining.over");
  if (left < MINUTE_MS) return t("procedureBooks.approvalRequests.remaining.underMinute");
  const minutes = Math.floor((left % HOUR_MS) / MINUTE_MS);
  const hours = Math.floor(left / HOUR_MS);
  return hours > 0
    ? t("procedureBooks.approvalRequests.remaining.hours", { hours, minutes })
    : t("procedureBooks.approvalRequests.remaining.minutes", { minutes });
}

/** 확정하기 전에 한 검증을 결과별로 가른다. `passed` 는 검증했고 모두 맞았을 때만 true 다. */
export function splitChecks(checks: SopApprovalRequestCheck[]) {
  const failed = checks.filter(({ verdict }) => verdict === "false");
  const undecidable = checks.filter(({ verdict }) => verdict === "undecidable");
  return {
    failed,
    undecidable,
    passed: checks.length > 0 && failed.length === 0 && undecidable.length === 0,
  };
}

export interface DecideFailure {
  message: string;
  /** 다시 보내도 소용없는 실패면 창을 닫는다. 아니면 적은 글이 남도록 열어 둔다. */
  close: boolean;
  /** 다른 담당자의 결정이나 만료로 바뀐 요청이다. 바뀐 항목을 화면에 남겨 보인다. */
  showLatest: boolean;
}

/** 결정 API 의 실패를 화면 문구와 다음 동작으로 바꾼다(CLE-SOP-APPROVAL-DATA 「에러」). */
export function decideFailure(t: TFunction, error: unknown): DecideFailure {
  const { status, code, approvalStatus } = readProcedureBookError(error);
  if (code === SOP_APPROVAL_REQUEST_ERROR_CODES.notPending) {
    return { message: t(notPendingKey(approvalStatus)), close: true, showLatest: true };
  }
  if (code === SOP_APPROVAL_REQUEST_ERROR_CODES.adminRequired) {
    return failure(t("procedureBooks.approvalRequests.adminOnly"), true);
  }
  if (code === SOP_APPROVAL_REQUEST_ERROR_CODES.editorRequired) {
    return failure(t("procedureBooks.approvalRequests.errors.editorRequired"), true);
  }
  if (status === 404) {
    return failure(t("procedureBooks.approvalRequests.errors.notFound"), true);
  }
  if (status === 400) {
    return failure(
      t("procedureBooks.approvalRequests.errors.invalid", { max: SOP_APPROVAL_REQUEST_TEXT_MAX }),
      false,
    );
  }
  return failure(t("procedureBooks.approvalRequests.errors.failed"), false);
}

function failure(message: string, close: boolean): DecideFailure {
  return { message, close, showLatest: false };
}

function notPendingKey(status: string | undefined) {
  switch (status) {
    case "expired":
      return "procedureBooks.approvalRequests.errors.expired" as const;
    case "closed":
      return "procedureBooks.approvalRequests.errors.closed" as const;
    // 시한이 지났거나 실행이 끝났는데 서버의 정리 작업이 아직 돌지 않으면 저장된 상태가 그대로다.
    case "pending":
      return "procedureBooks.approvalRequests.errors.ending" as const;
    default:
      return "procedureBooks.approvalRequests.errors.alreadyDecided" as const;
  }
}
