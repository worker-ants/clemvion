import axios from "axios";
import { extractApiCode, extractApiDetails, type ApiErrorBody } from "@/lib/api/errors";
import { serverErrorMessage, type ServerErrorKeyTable } from "@/lib/api/server-error-messages";
import {
  SOP_AUTHORING_ERROR_CODES as CODES,
  SOP_AUTHORING_FILE_MAX_BYTES,
  type SopAuthoringRunSummary,
} from "@/lib/api/sop-authoring";
import type { TFunction } from "@/lib/i18n";
import { isRecord } from "./definition-model";

export const FILE_MAX_MB = SOP_AUTHORING_FILE_MAX_BYTES / (1024 * 1024);

/** 파일 이름. 붙여 넣은 글이면 그렇게 적는다. */
export const sourceLabel = (t: TFunction, { sourceName }: Pick<SopAuthoringRunSummary, "sourceName">): string =>
  sourceName ?? t("procedureBooks.authoring.pasted");

/** 문서에서의 자리. 절 제목과 쪽 가운데 있는 것만 적고 둘 다 없으면 빈 글이다. */
export function placeLabel(t: TFunction, { section, page }: { section: string | null; page: number | null }): string {
  return [
    section && t("procedureBooks.authoring.proposal.place.section", { name: section }),
    page !== null && t("procedureBooks.authoring.proposal.place.page", { page }),
  ]
    .filter(Boolean)
    .join(" · ");
}

export interface AuthoringStartFailure {
  message: string;
  /** 이 절차집에서 이미 만들고 있는 작성 실행 */
  activeRunId?: string;
}

const UNREADABLE_REASONS = ["corrupt", "password", "encoding", "timeout", "memory"] as const;

/** 이 화면에서만 다르게 읽거나 이 화면만 받는 코드의 문구. 그 밖의 코드는 공용 표에서 고른다. */
const START_ERRORS: ServerErrorKeyTable = {
  [CODES.runInProgress]: "procedureBooks.authoring.errors.inProgress",
  [CODES.sourceEmpty]: "procedureBooks.authoring.errors.sourceEmpty",
  [CODES.invalidFileType]: "procedureBooks.authoring.errors.fileType",
  [CODES.defaultModelMissing]: "procedureBooks.authoring.errors.defaultModelMissing",
  [CODES.modelNotFound]: "procedureBooks.authoring.errors.modelMissing",
  [CODES.notFound]: "procedureBooks.detail.notFound",
};

/** 작성 실행 요청의 실패를 화면 문구로 바꾼다. 상한은 서버 설정으로 바뀔 수 있어 응답의 값을 적는다. */
export function readStartFailure(t: TFunction, error: unknown): AuthoringStartFailure {
  const message = serverErrorMessage(error, t, t("procedureBooks.authoring.errors.failed"), START_ERRORS);
  if (!axios.isAxiosError<ApiErrorBody>(error)) return { message };
  const raw = extractApiDetails(error);
  const details = isRecord(raw) ? raw : {};
  const code = extractApiCode(error);
  // 앞단 프록시가 막은 413 에는 코드가 없다.
  if (code === CODES.payloadTooLarge || error.response?.status === 413) {
    return { message: t("procedureBooks.authoring.errors.fileTooLarge", { mb: FILE_MAX_MB }) };
  }
  switch (code) {
    case CODES.runInProgress:
      return { message, ...(typeof details.runId === "string" ? { activeRunId: details.runId } : {}) };
    case CODES.sourceTooLong: {
      const limit = Number(details.limit).toLocaleString();
      return {
        message:
          details.unit === "pages"
            ? t("procedureBooks.authoring.errors.tooManyPages", { limit })
            : t("procedureBooks.authoring.errors.tooManyChars", { limit }),
      };
    }
    case CODES.fileUnreadable: {
      const reason = UNREADABLE_REASONS.find((item) => item === details.reason) ?? "corrupt";
      return { message: t(`procedureBooks.authoring.errors.${reason}`) };
    }
    default:
      return { message };
  }
}
