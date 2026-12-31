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
  type ProcedureBookDefinitionErrorList,
  type ProcedureBookUsage,
} from "@/lib/api/procedure-books";
import { resolveServerError, serverErrorMessage, type ServerErrorKeyTable } from "@/lib/api/server-error-messages";
import {
  SHARED_TEMPLATE_ERROR_CODES,
  SHARED_TEMPLATE_TARGET_LIMIT,
} from "@/lib/api/shared-procedure-book-templates";
import { SOP_SCENARIO_ERROR_CODES } from "@/lib/api/sop-scenarios";
import type { TFunction, TranslationKey } from "@/lib/i18n";
import { YamlFileReadError } from "./read-yaml-files";

/** 절차집 API 에러를 화면이 가르는 모양으로 읽는다. 코드별 `details` 모양은 CLE-SOP-BOOK-UI 「에러」. */
export interface ProcedureBookApiError {
  status?: number;
  code?: string;
  definitionErrors?: ProcedureBookDefinitionErrorList;
  check?: ProcedureBookCheckResult;
  usages?: ProcedureBookUsage[];
  /** 결정을 기다리거나 처리 중인 승인 요청 수. 이 요청이 남은 절차집은 지우지 못한다. */
  openApprovalRequests?: number;
  /** 결정하려던 승인 요청의 지금 상태 */
  approvalStatus?: string;
  /** 형식 검사(`VALIDATION_ERROR`)에 걸린 칸. 같은 칸은 한 번만 적는다. */
  invalidFields?: string[];
  /** 워크스페이스에서 먼저 돌고 있는 시나리오 실행. 다른 절차집의 것일 수 있다. */
  activeRun?: { runId: string; procedureBookId: string };
}

function field<T>(details: unknown, key: string): T | undefined {
  if (typeof details !== "object" || details === null) return undefined;
  return (details as Record<string, unknown>)[key] as T | undefined;
}

/** `totalErrors` 를 보내지 않는 옛 서버는 에러를 모두 싣는다. */
function readDefinitionErrors(details: unknown): ProcedureBookDefinitionErrorList | undefined {
  const errors = field<ProcedureBookDefinitionError[]>(details, "errors");
  if (!Array.isArray(errors)) return undefined;
  return {
    errors,
    totalErrors: field<number>(details, "totalErrors") ?? errors.length,
    totalErrorsExact: field<boolean>(details, "totalErrorsExact") ?? true,
  };
}

function readInvalidFields(details: unknown): string[] | undefined {
  if (!Array.isArray(details)) return undefined;
  const names = details.map((item) => field<unknown>(item, "field"));
  return [...new Set(names.filter((name) => typeof name === "string"))];
}

function readActiveRun(details: unknown): ProcedureBookApiError["activeRun"] {
  const runId = field<unknown>(details, "runId");
  const procedureBookId = field<unknown>(details, "procedureBookId");
  return typeof runId === "string" && typeof procedureBookId === "string" ? { runId, procedureBookId } : undefined;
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
    invalidFields: readInvalidFields(details),
    activeRun: readActiveRun(details),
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

/**
 * 공유 템플릿 화면이 받는 코드의 문구. 역할 거부(403) 같은 그 밖의 코드는 공용 표에서 고른다. 공유 대상 한도 초과는 응답의
 * 한도를 함께 적어야 해서 {@link sharedTemplateErrorMessage} 가 따로 만든다.
 */
export const SHARED_TEMPLATE_ERRORS: ServerErrorKeyTable = {
  [SHARED_TEMPLATE_ERROR_CODES.reviewRequired]: "procedureBooks.sharedTemplates.errors.reviewRequired",
  [SHARED_TEMPLATE_ERROR_CODES.versionConflict]: "procedureBooks.sharedTemplates.errors.versionConflict",
  [SHARED_TEMPLATE_ERROR_CODES.sourceNotApproved]: "procedureBooks.sharedTemplates.errors.sourceNotApproved",
  [SHARED_TEMPLATE_ERROR_CODES.targetNotAllowed]: "procedureBooks.sharedTemplates.errors.targetNotAllowed",
  [SHARED_TEMPLATE_ERROR_CODES.definitionInvalid]: "procedureBooks.sharedTemplates.errors.definitionInvalid",
  RESOURCE_NOT_FOUND: "procedureBooks.sharedTemplates.errors.notFound",
  VALIDATION_ERROR: "procedureBooks.sharedTemplates.errors.invalid",
};

/**
 * 공유 템플릿 API 의 실패를 화면 문구로 바꾼다. 공유 대상 때문에 막혔으면 응답의 값(막힌 워크스페이스 · 한도)을 함께 적는다.
 * `workspaceName` 은 워크스페이스 ID 를 화면에 보이는 이름으로 바꾼다. 이름을 모르는 대상은 적지 않는다.
 */
export function sharedTemplateErrorMessage(
  error: unknown,
  t: TFunction,
  fallback: string,
  workspaceName?: (id: string) => string | undefined,
): string {
  if (axios.isAxiosError<ApiErrorBody>(error)) {
    const code = extractApiCode(error);
    const details = extractApiDetails(error);
    if (code === SHARED_TEMPLATE_ERROR_CODES.targetLimitExceeded) {
      const limit = field<unknown>(details, "limit");
      return t("procedureBooks.sharedTemplates.errors.targetLimitExceeded", {
        limit: typeof limit === "number" ? limit : SHARED_TEMPLATE_TARGET_LIMIT,
      });
    }
    if (code === SHARED_TEMPLATE_ERROR_CODES.targetNotAllowed) {
      const ids = field<unknown>(details, "workspaceIds");
      const names = (Array.isArray(ids) ? ids : []).flatMap((id) => workspaceName?.(String(id)) ?? []);
      if (names.length > 0) {
        return t("procedureBooks.sharedTemplates.errors.targetNotAllowedNames", { names: names.join(", ") });
      }
    }
  }
  return serverErrorMessage(error, t, fallback, SHARED_TEMPLATE_ERRORS);
}

/** 시나리오를 저장할 때 받는 코드의 문구 */
export const SCENARIO_SAVE_ERRORS: ServerErrorKeyTable = {
  [SOP_SCENARIO_ERROR_CODES.revisionConflict]: "procedureBooks.scenarios.conflict",
  [SOP_SCENARIO_ERROR_CODES.limitExceeded]: "procedureBooks.scenarios.limitReached",
  [SOP_SCENARIO_ERROR_CODES.notFound]: "procedureBooks.scenarios.notFound",
  [SOP_SCENARIO_ERROR_CODES.validation]: "procedureBooks.scenarios.saveInvalid",
};

/** 시나리오를 돌리라고 요청할 때 받는 코드의 문구 */
export const SCENARIO_RUN_ERRORS: ServerErrorKeyTable = {
  [PROCEDURE_BOOK_ERROR_CODES.revisionConflict]: "procedureBooks.scenarios.dialog.draftConflict",
  [PROCEDURE_BOOK_ERROR_CODES.modelConfigNotFound]: "procedureBooks.scenarios.dialog.modelMissing",
  [SOP_SCENARIO_ERROR_CODES.runInProgress]: "procedureBooks.scenarios.dialog.inProgressElsewhere",
  [SOP_SCENARIO_ERROR_CODES.defaultModelMissing]: "procedureBooks.scenarios.dialog.defaultModelMissing",
  [SOP_SCENARIO_ERROR_CODES.notFound]: "procedureBooks.scenarios.dialog.targetGone",
  [SOP_SCENARIO_ERROR_CODES.validation]: "procedureBooks.scenarios.dialog.invalid",
};

/** 시나리오 요청의 실패 문구 키. `table` 에 없는 코드는 공용 표에 있어도 `fallback` 하나로 알린다. */
export function scenarioErrorKey(
  error: unknown,
  table: ServerErrorKeyTable,
  fallback: TranslationKey,
): TranslationKey {
  const { key, source } = resolveServerError(error, table);
  return key && source === "override" ? key : fallback;
}
