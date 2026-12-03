import axios from "axios";
import { getCurrentWorkspaceId } from "@/lib/stores/workspace-store";
import { API_BASE_URL } from "./constants";
import { extractApiCode } from "./errors";

export const apiClient = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
  // Serialize array params as repeated keys (`?foo=a&foo=b`) instead of axios
  // v1's default bracket form (`?foo[]=a&foo[]=b`). Express's default query
  // parser ("simple" / Node `querystring`) only recognizes the repeated form,
  // and our global ValidationPipe runs with `forbidNonWhitelisted: true`,
  // which would reject the bracketed key name.
  paramsSerializer: {
    serialize: (params) => {
      const search = new URLSearchParams();
      for (const [key, value] of Object.entries(params)) {
        if (value === undefined || value === null) continue;
        if (Array.isArray(value)) {
          for (const entry of value) {
            if (entry !== undefined && entry !== null) {
              search.append(key, String(entry));
            }
          }
        } else {
          search.append(key, String(value));
        }
      }
      return search.toString();
    },
  },
});

// Access token stored in memory (not localStorage/sessionStorage for security)
let accessToken: string | null = null;

export function setAccessToken(token: string | null) {
  accessToken = token;
}

export function getAccessToken(): string | null {
  return accessToken;
}

// Request interceptor: attach access token + current workspace id.
// 활성 워크스페이스는 access token 의 activeWorkspaceId 클레임으로 확정된다(결정1). 다만 전환기
// 하위호환으로 서버(WorkspaceId 데코레이터·RolesGuard)는 X-Workspace-Id 헤더가 있으면 그것을
// 우선(header-first) 사용하므로, 여기서 헤더를 계속 첨부한다. switchWorkspace 는 /switch 로 토큰
// 클레임도 함께 동기화하며, 향후 이 헤더 첨부를 제거하면 토큰 클레임이 단일 진실이 된다.
apiClient.interceptors.request.use((config) => {
  const token = getAccessToken();
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  const workspaceId = getCurrentWorkspaceId();
  if (workspaceId && !config.headers["X-Workspace-Id"]) {
    config.headers["X-Workspace-Id"] = workspaceId;
  }
  return config;
});

// Shared refresh promise to prevent concurrent refresh calls
let refreshPromise: Promise<string | null> | null = null;

// Flag to suppress interceptor refresh/redirect during session restore
let sessionRestoreInProgress = false;

export function setSessionRestoreInProgress(value: boolean) {
  sessionRestoreInProgress = value;
}

async function doRefresh(): Promise<string | null> {
  const { data } = await apiClient.post("/auth/refresh");
  const newToken = data.data?.accessToken;
  if (newToken) {
    setAccessToken(newToken);
    return newToken;
  }
  return null;
}

// Shared refresh entry point — deduplicates concurrent calls from AuthProvider and interceptor
export function refreshAccessToken(): Promise<string | null> {
  if (!refreshPromise) {
    refreshPromise = doRefresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

/**
 * Carousel disabled stuck 버그 fix — WS auth race 차단.
 *
 * `getAccessToken()` 은 **현재 메모리의 token 을 즉시 반환** 하지만, AuthProvider
 * 가 session restore 중이거나 401 interceptor 가 refresh 중인 시점에는 stale
 * token 일 수 있다. WS `client.connect(token)` 직전 본 함수를 호출하면:
 *   - pending refresh 가 있으면 await 후 fresh token 반환
 *   - 없으면 즉시 현재 token 반환 (overhead 0)
 *
 * 이로써 WS 가 stale token 으로 connect → backend 401 reject → 영구 실패하는
 * race window 를 차단한다. 일반 axios 호출은 401 interceptor 로 자동 retry
 * 되지만 WS 는 그 메커니즘이 없으므로 connect 직전 보호 필요.
 */
export async function ensureFreshAccessToken(): Promise<string | null> {
  if (refreshPromise) {
    // refresh 진행 중 — 그 결과를 await. doRefresh 가 setAccessToken 으로
    // 메모리에 새 token 저장하므로 await 후 getAccessToken 이 fresh 반환.
    await refreshPromise;
  }
  return getAccessToken();
}

/**
 * `/auth/` 아래에서 refresh 재시도를 허용하는 경로 접두사.
 *
 * `/auth/` 아래의 401 은 대개 자격 증명 실패(비밀번호 · 인증 코드 불일치, refresh 실패)라서
 * refresh 를 시도하면 안 된다. 세션 관리 API 는 refresh 쿠키의 Path(`/api/auth`) 안에 있으려고
 * `/auth` 아래로 옮겼을 뿐 일반 JWT API 다. 그래서 여기서 받은 401 은 대개 access token 만료이고
 * refresh 로 복구한다. 세션 폐기의 재인증 실패(비밀번호 · TOTP 불일치)는 응답 코드로 따로 거른다
 * (`RECHECK_FAILURE_CODES`). NERV CLE-ACCT-SESSION, CLE-T-ERAJ7P.
 */
const REFRESH_RETRY_AUTH_PREFIXES = ["/auth/sessions"] as const;

/**
 * 401 응답을 받았을 때 refresh 후 재시도를 건너뛸 요청인지 판정한다.
 * `/auth/` 를 포함한 URL 은 건너뛰고, `REFRESH_RETRY_AUTH_PREFIXES` 아래 경로만 예외로 재시도한다.
 */
export function skipsRefreshRetry(url: string | undefined): boolean {
  if (!url?.includes("/auth/")) return false;
  return !REFRESH_RETRY_AUTH_PREFIXES.some(
    (prefix) =>
      url === prefix ||
      url.startsWith(`${prefix}/`) ||
      url.startsWith(`${prefix}?`),
  );
}

/**
 * 비밀번호 · 인증 코드 재확인이 실패해 받은 401 의 응답 코드. 토큰 만료가 아니라서 refresh 로 복구되지 않는다.
 * refresh 뒤 다시 보내면 서버가 같은 실패를 두 번 센다. 사용자별 재확인 실패 한도와 라우트 스로틀이 절반만 남는다
 * (NERV CLE-API-CONV-RATE 「비밀번호 재확인 실패 한도」, CLE-T-RDTBZC). URL 과 상관없이 이 코드면 재시도하지 않는다.
 */
const RECHECK_FAILURE_CODES: ReadonlySet<string> = new Set([
  "PASSWORD_INVALID",
  "PASSWORD_REQUIRED",
  "TOTP_INVALID",
]);

/** 401 응답이 재확인 실패라서 refresh 재시도를 하지 않을 응답인지 판정한다. */
function isRecheckFailure(error: unknown): boolean {
  if (!axios.isAxiosError(error)) return false;
  const code = extractApiCode(error);
  return code !== undefined && RECHECK_FAILURE_CODES.has(code);
}

// Response interceptor: handle 401 and auto-refresh
apiClient.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;

    if (
      error.response?.status === 401 &&
      !originalRequest._retry &&
      !skipsRefreshRetry(originalRequest.url) &&
      !isRecheckFailure(error) &&
      !sessionRestoreInProgress
    ) {
      originalRequest._retry = true;

      try {
        const newToken = await refreshAccessToken();
        if (newToken) {
          originalRequest.headers.Authorization = `Bearer ${newToken}`;
          return apiClient(originalRequest);
        }
      } catch {
        // Error already handled in doRefresh catch chain
      }
    }

    return Promise.reject(error);
  },
);
