import type { AxiosError } from "axios";
import type { TFunction, TranslationKey } from "@/lib/i18n";
import { formatDate } from "@/lib/utils/date";
import {
  extractApiCode,
  extractApiDetails,
  extractApiMessage,
  type ApiErrorBody,
} from "./errors";
import type { ConnectionTestResult } from "./integrations";
import {
  SERVER_ERROR_CODE_TO_I18N,
  resolveServerError,
  type ServerErrorKeyTable,
} from "./server-error-messages";

/**
 * Backend integration 에러 코드 중 frontend 가 도메인-aware 메시지로 remap 하는
 * 화이트리스트. 각 코드는 번역 문구(i18n 키)와 짝을 이룬다. 토스트 헬퍼
 * `formatIntegrationErrorToast` 가 이 매핑을 조회해 번역 문구를 앞에 두고
 * backend 의 영문 `message` 를 괄호에 붙인다. 설치 대기 409
 * (`*_INSTALL_PENDING`)처럼 `details.pendingInstallExpiresAt` 이 오면 번역 문구
 * 뒤에 설치 기한 문장(`integrations.retryAfterPendingInstallExpiry`)을 더한다.
 *
 * 새 매핑 추가 시:
 *   1. INTEGRATION_LOCALIZED_ERROR_CODES 에 의미 기반 alias + 실제 backend 코드
 *   2. INTEGRATION_ERROR_CODE_TO_I18N 에 i18n 키 추가 (ko/en parity 유지)
 *   3. 호출자는 `formatIntegrationErrorToast` · `isIntegrationNameTaken` 처럼 이
 *      모듈의 헬퍼만 import 한다. 코드 문자열을 컴포넌트에 직접 박지 않는다
 *      (ai-review W11 — 2026-05-16).
 *
 * 코드 정의: NERV CLE-INT-MANAGE 「에러 코드」 · CLE-API-ERRCODES.
 */
export const INTEGRATION_LOCALIZED_ERROR_CODES = {
  /**
   * 동일 (workspaceId, mall_id) cafe24 통합이 이미 존재 — app_type 무관.
   * 코드 이름의 `PRIVATE` 토큰은 historical artifact (2026-05-15 신설 당시
   * Private 흐름 한정이었음). NERV CLE-INT-OAUTH Rationale
   * 「`CAFE24_PRIVATE_APP_ALREADY_CONNECTED` 이름을 유지한다」 참조.
   */
  CAFE24_DUPLICATE_MALL: "CAFE24_PRIVATE_APP_ALREADY_CONNECTED",
  /**
   * `oauth/begin`(`new`)이 다시 쓸 설치 대기 행이 남의 개인 통합이다. `details.pendingInstallExpiresAt` 에 설치 기한이
   * 온다. NERV CLE-INT-OAUTH 「설치 대기 행 재사용의 권한」.
   */
  CAFE24_INSTALL_PENDING_BY_OTHER: "CAFE24_PRIVATE_APP_INSTALL_PENDING",
  MAKESHOP_INSTALL_PENDING_BY_OTHER: "MAKESHOP_INSTALL_PENDING",
  /** 역할 하한 거부. 코드를 고르는 규칙은 NERV CLE-INT-MANAGE 「권한」. */
  EDITOR_REQUIRED: "EDITOR_REQUIRED",
  ADMIN_REQUIRED: "ADMIN_REQUIRED",
  /**
   * 워크스페이스에 같은 이름의 통합이 있다. 생성 · 별칭 수정과 Cafe24 Private · MakeShop `oauth/begin` 이 낸다.
   * NERV CLE-INT-MANAGE 「에러 코드」.
   */
  NAME_TAKEN: "INTEGRATION_NAME_TAKEN",
  /** 통합을 만든 사람이 워크스페이스를 나가 조직 통합을 개인으로 바꿀 수 없다(REQ-INTMGMT-067). */
  OWNER_NOT_MEMBER: "INTEGRATION_OWNER_NOT_MEMBER",
} as const;

export type IntegrationLocalizedErrorCode =
  (typeof INTEGRATION_LOCALIZED_ERROR_CODES)[keyof typeof INTEGRATION_LOCALIZED_ERROR_CODES];

/** Backend 에러 코드 → 한글 primary 메시지 i18n 키. */
export const INTEGRATION_ERROR_CODE_TO_I18N: Readonly<
  Record<IntegrationLocalizedErrorCode, TranslationKey>
> = {
  [INTEGRATION_LOCALIZED_ERROR_CODES.CAFE24_DUPLICATE_MALL]:
    "integrations.cafe24DuplicateMallToast",
  [INTEGRATION_LOCALIZED_ERROR_CODES.CAFE24_INSTALL_PENDING_BY_OTHER]:
    "integrations.cafe24InstallPendingByOtherToast",
  [INTEGRATION_LOCALIZED_ERROR_CODES.MAKESHOP_INSTALL_PENDING_BY_OTHER]:
    "integrations.makeshopInstallPendingByOtherToast",
  [INTEGRATION_LOCALIZED_ERROR_CODES.EDITOR_REQUIRED]:
    "integrations.editorRequiredToast",
  [INTEGRATION_LOCALIZED_ERROR_CODES.ADMIN_REQUIRED]:
    "integrations.adminRequiredToast",
  [INTEGRATION_LOCALIZED_ERROR_CODES.NAME_TAKEN]: "integrations.nameTakenToast",
  [INTEGRATION_LOCALIZED_ERROR_CODES.OWNER_NOT_MEMBER]:
    "integrations.ownerNotMemberToast",
};

/**
 * 오류 응답에서 코드 · 메시지 · details 를 꺼낸다. 응답 본문을 읽는 규칙(전역 예외 필터의 `{error:{code,message,details}}`
 * 래핑과 평탄한 `{code,message}`)은 `lib/api/errors.ts` 의 `extract*` 헬퍼가 갖는다.
 * `serverMessage` 는 응답 본문의 문구, `errorMessage` 는 axios 같은 오류 객체 자체의 문구다.
 */
function readIntegrationError(err: unknown): {
  code?: string;
  serverMessage?: string;
  errorMessage?: string;
  details?: unknown;
} {
  // 호출자는 axios 오류 말고 응답 모양만 맞춘 객체나 Error 도 넘긴다. `extract*` 는 `response?.data` 만 읽는다.
  const e = (err ?? {}) as AxiosError<ApiErrorBody>;
  return {
    code: extractApiCode(e),
    serverMessage: extractApiMessage(e),
    errorMessage: e.message,
    details: extractApiDetails(e),
  };
}

/** 이름 충돌(`INTEGRATION_NAME_TAKEN`) 응답인지 본다. 통합 추가 화면이 이름 칸에 오류를 보일 때 쓴다. */
export function isIntegrationNameTaken(err: unknown): boolean {
  return (
    readIntegrationError(err).code ===
    INTEGRATION_LOCALIZED_ERROR_CODES.NAME_TAKEN
  );
}

/** 설치 대기 409 의 `details.pendingInstallExpiresAt`. 없거나 문자열이 아니면 `null`. */
function pendingInstallExpiresAt(details: unknown): string | null {
  if (!details || typeof details !== "object") return null;
  const value = (details as { pendingInstallExpiresAt?: unknown })
    .pendingInstallExpiresAt;
  return typeof value === "string" && value ? value : null;
}

/** 연결 테스트 실패로 거절된 요청의 `details.testCode`. 다른 코드의 오류거나 문자열이 아니면 `undefined`. */
function connectionTestCode(
  code: string | undefined,
  details: unknown,
): string | undefined {
  if (code !== "INTEGRATION_TEST_FAILED") return undefined;
  if (!details || typeof details !== "object") return undefined;
  const value = (details as { testCode?: unknown }).testCode;
  return typeof value === "string" ? value : undefined;
}

/**
 * 통합 API 오류를 토스트 문구로 바꾼다. 코드는 공용 해석 함수 `resolveServerError` 에 이 모듈의 표
 * (`INTEGRATION_ERROR_CODE_TO_I18N`)를 `overrides` 로 넘겨 고른다(NERV CLE-UI-I18N-BACKEND 규칙 5, Task CLE-T-7QQPK7).
 * 통합 표에 있는 코드는 번역 문구를 앞에 두고 서버 문구를 괄호에 둔다. 설치 대기 409 는 설치 기한을 화면 시각으로
 * 붙인다. 통합 표에 없으면 공용 표의 사전 문구, 서버 문구, 오류 객체의 문구, `fallbackKey` 순으로 고른다.
 * 공용 표를 보는 것은 가드 거부(`NOT_A_MEMBER` 등)처럼 영문 서버 문구가 한국어 화면에 그대로 보이지 않게 하려는
 * 것이다(Task CLE-T-CHP94Z).
 *
 * 자격 증명 교체의 `INTEGRATION_TEST_FAILED` 는 코드 하나가 모든 실패를 뜻해서 `details.testCode` 로 고른다. 문구는 연결
 * 테스트 결과와 같다(`connectionTestFailureMessage`, Task CLE-T-KJJ68T).
 */
export function formatIntegrationErrorToast(
  err: unknown,
  t: TFunction,
  fallbackKey: TranslationKey,
): string {
  const { key, source } = resolveServerError(
    err,
    INTEGRATION_ERROR_CODE_TO_I18N,
  );
  const { code, serverMessage, errorMessage, details } =
    readIntegrationError(err);
  const testCode = connectionTestCode(code, details);
  if (testCode && Object.hasOwn(CONNECTION_TEST_CODE_TO_I18N, testCode)) {
    return connectionTestFailureMessage(
      { code: testCode, message: serverMessage ?? "" },
      t,
    );
  }
  if (!key) return serverMessage ?? errorMessage ?? t(fallbackKey);
  if (source === "shared") return t(key);
  const expiresAt = pendingInstallExpiresAt(details);
  const primary = expiresAt
    ? `${t(key)} ${t("integrations.retryAfterPendingInstallExpiry", {
        expiresAt: formatDate(expiresAt, "datetime"),
      })}`
    : t(key);
  return serverMessage ? `${primary} (${serverMessage})` : primary;
}

/**
 * 통합 OAuth 콜백 팝업이 postMessage 로 보내는 실패 코드 → 화면 문구 키. 코드는 대상 통합의 `last_error.code` 와 같다.
 * 코드 정의: NERV CLE-INT-OAUTH-CALLBACK 「에러 매핑」, Task CLE-T-3WGPC0. 역할 하한 거부(`ADMIN_REQUIRED` 등)는
 * 위 `INTEGRATION_ERROR_CODE_TO_I18N` 이 맡는다.
 */
export const OAUTH_CALLBACK_CODE_TO_I18N: Readonly<
  Record<string, TranslationKey>
> = {
  OAUTH_DENIED: "integrations.oauthCallbackDenied",
  OAUTH_STATE_MISSING: "integrations.oauthCallbackStateInvalid",
  OAUTH_STATE_MISMATCH: "integrations.oauthCallbackStateInvalid",
  OAUTH_STATE_INVALID: "integrations.oauthCallbackStateInvalid",
  OAUTH_STATE_EXPIRED: "integrations.oauthCallbackStateExpired",
  OAUTH_CODE_MISSING: "integrations.oauthCallbackCodeMissing",
  OAUTH_TOKEN_EXCHANGE_FAILED: "integrations.oauthCallbackTokenExchangeFailed",
  OAUTH_INVALID_SCOPE: "integrations.oauthCallbackInvalidScope",
  INTEGRATION_INSTALL_EXPIRED: "integrations.oauthCallbackInstallExpired",
  OAUTH_CALLBACK_FAILED: "integrations.oauthFailedShort",
};

/**
 * OAuth 콜백 팝업의 실패 payload 를 화면 문구로 바꾼다. 콜백 코드 매핑, 통합 코드 매핑(역할 하한), 공용 코드 매핑 순으로
 * 보고, 모르는 코드나 코드가 없는 payload(옛 백엔드 · 지원하지 않는 provider)는 서버 문구 `error`, 그것도 없으면
 * `integrations.oauthFailedShort` 다.
 */
export function formatOAuthCallbackError(
  payload: { code?: string | null; error?: string | null },
  t: TFunction,
): string {
  const code = payload.code ?? undefined;
  if (code) {
    const tables: readonly ServerErrorKeyTable[] = [
      OAUTH_CALLBACK_CODE_TO_I18N,
      INTEGRATION_ERROR_CODE_TO_I18N,
      SERVER_ERROR_CODE_TO_I18N,
    ];
    const key = tables.find((table) => Object.hasOwn(table, code))?.[code];
    if (key) return t(key);
  }
  return payload.error || t("integrations.oauthFailedShort");
}

/**
 * 연결 테스트 실패 결과의 `code` → 화면 문구 키. 에러 봉투의 최상위 코드가 아니라 200 응답 본문과
 * 교체 실패의 `details.testCode` 에 오는 분류 코드라 위 표와 나눈다.
 * 백엔드의 `CONNECTION_TEST_CODES` · `McpFailureCode` 와 짝이 맞는지는 `connection-test-codes.contract.test.ts` 가 본다.
 * 여기 없는 코드(`INTEGRATION_*` · `CAFE24_*` · `MAKESHOP_*`)는 서버 문구를 그대로 보인다.
 * 코드 정의: NERV CLE-INT-AUTH, Task CLE-T-KJJ68T.
 */
export const CONNECTION_TEST_CODE_TO_I18N: ServerErrorKeyTable = {
  EMAIL_HOST_BLOCKED: "integrations.testEmailHostBlocked",
  EMAIL_CONNECT_FAILED: "integrations.testEmailConnectFailed",
  DB_HOST_BLOCKED: "integrations.testDbHostBlocked",
  DB_AUTH_FAILED: "integrations.testDbAuthFailed",
  DB_CONNECT_FAILED: "integrations.testDbConnectFailed",
  HTTP_BLOCKED: "integrations.testHttpBlocked",
  HTTP_AUTH_FAILED: "integrations.testHttpAuthFailed",
  HTTP_SERVER_ERROR: "integrations.testHttpServerError",
  HTTP_CONNECT_FAILED: "integrations.testHttpConnectFailed",
  MCP_HTTPS_REQUIRED: "integrations.testMcpHttpsRequired",
  MCP_HOST_BLOCKED: "integrations.testMcpHostBlocked",
  MCP_AUTH_FAILED: "integrations.testMcpAuthFailed",
  MCP_CONNECT_FAILED: "integrations.testMcpConnectFailed",
  MCP_LIST_FAILED: "integrations.testMcpListFailed",
  MCP_TIMEOUT: "integrations.testMcpTimeout",
  MCP_READ_LIMIT_EXCEEDED: "integrations.testMcpReadLimitExceeded",
};

/** 성공했지만 자격 증명을 확인하지 못한 이유 코드 → 화면 문구 키. Task CLE-T-A87QFZ. */
export const UNVERIFIED_REASON_TO_I18N: ServerErrorKeyTable = {
  HTTP_BASE_URL_MISSING: "integrations.connectionUnverifiedBaseUrl",
  HTTP_STATUS_NOT_VERIFIABLE: "integrations.connectionUnverifiedStatus",
};

/**
 * 연결 테스트 실패 결과를 화면 문구로 바꾼다. 아는 코드면 사전 문구 뒤 괄호에 서버 문구를 둔다(통합 화면의 다른 오류와 같다.
 * 드라이버 오류나 상태 코드가 거기 있다). 모르는 코드나 코드가 없는 결과는 서버 문구다.
 */
export function connectionTestFailureMessage(
  result: Pick<ConnectionTestResult, "code" | "message">,
  t: TFunction,
): string {
  const { code, message } = result;
  const key =
    code && Object.hasOwn(CONNECTION_TEST_CODE_TO_I18N, code)
      ? CONNECTION_TEST_CODE_TO_I18N[code]
      : undefined;
  if (!key) return message;
  return message ? `${t(key)} (${message})` : t(key);
}

/**
 * 성공했지만 자격 증명을 확인하지 못한 결과의 안내 문구. 확인한 성공이거나 `verified` 가 없는 옛 응답이면 `undefined` 이고
 * 부르는 화면이 자기 성공 문구를 쓴다. 모르는 이유 코드는 서버 문구를 그대로 보인다.
 */
export function unverifiedSuccessMessage(
  result: ConnectionTestResult,
  t: TFunction,
): string | undefined {
  if (!result.success || result.verified !== false) return undefined;
  const reason = result.unverifiedReason;
  const key =
    reason && Object.hasOwn(UNVERIFIED_REASON_TO_I18N, reason)
      ? UNVERIFIED_REASON_TO_I18N[reason]
      : undefined;
  // 백엔드는 4xx 일 때 늘 `statusCode` 를 싣는다. 빠진 응답에도 자리표시자를 그대로 보이지 않으려고 범위를 적는다.
  if (key) return t(key, { status: result.statusCode ?? "4xx" });
  return result.message || t("integrations.connectionUnverified");
}
