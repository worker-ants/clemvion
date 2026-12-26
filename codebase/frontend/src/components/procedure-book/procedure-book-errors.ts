import axios from "axios";
import {
  extractApiCode,
  extractApiDetails,
  type ApiErrorBody,
} from "@/lib/api/errors";
import {
  PROCEDURE_BOOK_ERROR_CODES,
  type ProcedureBookCheckResult,
  type ProcedureBookDefinitionError,
  type ProcedureBookDefinitionErrors,
  type ProcedureBookUsage,
} from "@/lib/api/procedure-books";
import type { TranslationKey } from "@/lib/i18n";
import { YamlFileReadError } from "./read-yaml-files";

/** 절차집 API 에러를 화면이 가르는 모양으로 읽는다. 코드별 `details` 모양은 CLE-SOP-BOOK-UI 「에러」. */
export interface ProcedureBookApiError {
  status?: number;
  code?: string;
  definitionErrors?: ProcedureBookDefinitionErrors;
  check?: ProcedureBookCheckResult;
  usages?: ProcedureBookUsage[];
  /** 결정을 기다리거나 처리 중인 승인 요청 수. 이 요청이 남은 절차집은 지우지 못한다. */
  openApprovalRequests?: number;
  /** 결정하려던 승인 요청의 지금 상태 */
  approvalStatus?: string;
}

function field<T>(details: unknown, key: string): T | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  return (details as Record<string, unknown>)[key] as T | undefined;
}

/** `totalErrors` 를 보내지 않는 옛 서버는 에러를 모두 싣는다. */
function readDefinitionErrors(details: unknown): ProcedureBookDefinitionErrors | undefined {
  const errors = field<ProcedureBookDefinitionError[]>(details, "errors");
  if (!Array.isArray(errors)) return undefined;
  return {
    errors,
    totalErrors: field<number>(details, "totalErrors") ?? errors.length,
    totalErrorsExact: field<boolean>(details, "totalErrorsExact") ?? true,
  };
}

export function readProcedureBookError(error: unknown): ProcedureBookApiError {
  if (!axios.isAxiosError<ApiErrorBody>(error)) return {};
  const details = extractApiDetails(error);
  const usages = field<ProcedureBookUsage[]>(details, "usages");
  return {
    status: error.response?.status,
    code: extractApiCode(error),
    definitionErrors: readDefinitionErrors(details),
    check: field<ProcedureBookCheckResult>(details, "check"),
    usages: Array.isArray(usages) ? usages : undefined,
    openApprovalRequests: field<number>(details, "openApprovalRequests"),
    approvalStatus: field<string>(details, "status"),
  };
}

/**
 * YAML 파일을 보내는 두 대화상자(가져오기 · 새 절차집)가 함께 쓰는 실패 문구의 i18n 키. 파일을 고치거나 다시 보내면
 * 되는 실패만 고르고 나머지는 `undefined` 라 각 대화상자가 자기 문구를 보인다(CLE-SOP-BOOK-UI 「가져오기와 내보내기」).
 *
 * `SERVICE_UNAVAILABLE` 은 가져오기 대기 한도 말고 잠금 대기 초과에서도 온다. 그래서 원인을 적지 않고 다시 하라고만
 * 알리는 공용 문구를 쓴다.
 */
export function yamlRequestErrorKey(error: unknown): TranslationKey | undefined {
  if (error instanceof YamlFileReadError) return "procedureBooks.files.readFailed";
  const { status, code } = readProcedureBookError(error);
  if (status === 413) return "procedureBooks.files.tooLarge";
  if (code === PROCEDURE_BOOK_ERROR_CODES.importTimeout) return "procedureBooks.files.timedOut";
  if (code === "SERVICE_UNAVAILABLE") return "errors.codes.serviceUnavailable";
  return undefined;
}
