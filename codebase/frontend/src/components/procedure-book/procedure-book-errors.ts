import axios from "axios";
import {
  extractApiCode,
  extractApiDetails,
  type ApiErrorBody,
} from "@/lib/api/errors";
import type {
  ProcedureBookCheckResult,
  ProcedureBookDefinitionError,
  ProcedureBookUsage,
} from "@/lib/api/procedure-books";

/** 절차집 API 에러를 화면이 가르는 모양으로 읽는다. 코드별 `details` 모양은 CLE-SOP-BOOK-UI 「에러」. */
export interface ProcedureBookApiError {
  status?: number;
  code?: string;
  definitionErrors?: ProcedureBookDefinitionError[];
  check?: ProcedureBookCheckResult;
  usages?: ProcedureBookUsage[];
}

function field<T>(details: unknown, key: string): T | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  return (details as Record<string, unknown>)[key] as T | undefined;
}

export function readProcedureBookError(error: unknown): ProcedureBookApiError {
  if (!axios.isAxiosError<ApiErrorBody>(error)) return {};
  const details = extractApiDetails(error);
  const definitionErrors = field<ProcedureBookDefinitionError[]>(details, "errors");
  const usages = field<ProcedureBookUsage[]>(details, "usages");
  return {
    status: error.response?.status,
    code: extractApiCode(error),
    definitionErrors: Array.isArray(definitionErrors) ? definitionErrors : undefined,
    check: field<ProcedureBookCheckResult>(details, "check"),
    usages: Array.isArray(usages) ? usages : undefined,
  };
}
