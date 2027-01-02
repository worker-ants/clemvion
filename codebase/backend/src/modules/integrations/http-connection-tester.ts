import {
  appendQueryParams,
  resolveHttpCredentials,
} from '../../nodes/integration/_ops/http-credentials';
import { mergeHeaders } from '../../nodes/integration/_ops/http-headers';
import {
  discardBody,
  followRedirectsSafely,
} from '../../nodes/integration/_ops/http-redirect';
import {
  CONNECTION_TEST_CODES,
  CONNECTION_TEST_UNVERIFIED_REASONS,
} from './connection-test-codes';
import { blockedResult, sendTestRequest } from './http-test-request';
import type { IntegrationTestResult } from './integrations.service';

/**
 * `base_url` 로 요청을 보낼 수 없는 이유. 보낼 수 있으면 `undefined`. 사용자 이름이나 비밀번호가 든 URL 은 `fetch` 가
 * 거절하면서 URL 전체를 오류 문구에 싣는다. 그래서 요청하기 전에 고정 문구로 끝낸다.
 */
function baseUrlProblem(value: string): string | undefined {
  const url = URL.parse(value);
  if (!url) return 'base_url is not a valid URL.';
  if (url.username !== '' || url.password !== '') {
    return 'base_url must not include a user name or password.';
  }
  return undefined;
}

function classify(status: number): IntegrationTestResult {
  if (status === 401 || status === 403) {
    return {
      success: false,
      code: CONNECTION_TEST_CODES.HTTP_AUTH_FAILED,
      message: `The server rejected the credentials (HTTP ${status}).`,
    };
  }
  if (status >= 500) {
    return {
      success: false,
      code: CONNECTION_TEST_CODES.HTTP_SERVER_ERROR,
      message: `The server returned HTTP ${status}.`,
    };
  }
  if (status >= 400) {
    // base_url 은 대개 API 의 뿌리라 그 자체가 자원이 아니다 — 서버에는 닿았다(spec §5.3).
    return {
      success: true,
      verified: false,
      unverifiedReason:
        CONNECTION_TEST_UNVERIFIED_REASONS.HTTP_STATUS_NOT_VERIFIABLE,
      statusCode: status,
      message: `Reached the server, but base_url answered HTTP ${status} — the credentials could not be verified.`,
    };
  }
  return { success: true, message: 'Connection successful' };
}

/**
 * HTTP/REST 통합 연결 테스트(spec/2-navigation/4-integration.md §5.3). HTTP Request 노드와 같은 방식으로 자격증명을
 * 붙여 `GET base_url` 을 보내고, 리다이렉트는 노드와 같은 `followRedirectsSafely` 로 최대 5홉 따라가며 홉마다 SSRF 를
 * 다시 검사한다 — 판정은 마지막 응답으로 한다. 출처(scheme · host · port)가 바뀐 홉부터는 자격 증명 헤더 · query 를 싣지
 * 않는다. 응답 본문은 읽지 않는다.
 *
 * - 2xx(또는 `Location` 없는 3xx) → 성공
 * - 401 · 403 → `HTTP_AUTH_FAILED`
 * - 그 밖의 4xx → 성공이되 `verified: false` · `HTTP_STATUS_NOT_VERIFIABLE`
 * - 5xx → `HTTP_SERVER_ERROR`
 * - SSRF 차단(첫 요청 · 리다이렉트 대상 · 연결할 때 푼 주소) · 5홉 초과 → `HTTP_BLOCKED`(차단된 host 는 메시지에 싣지 않는다)
 * - 네트워크 · 타임아웃 · TLS → `HTTP_CONNECT_FAILED`
 *
 * `base_url` 이 URL 이 아니거나 사용자 이름 · 비밀번호가 들어 있으면 호출하지 않고 고정 문구의 `HTTP_CONNECT_FAILED` 로
 * 끝낸다. `base_url` 이 비어 있으면(노드가 URL 전체를 적는 통합) 호출하지 않고 성공에 `verified: false` ·
 * `HTTP_BASE_URL_MISSING` 을 싣는다. 던지지 않는다.
 */
export async function testHttpConnection(
  authType: string,
  credentials: Record<string, unknown>,
): Promise<IntegrationTestResult> {
  const resolved = resolveHttpCredentials(authType, credentials);
  if (!resolved.ok) {
    return { success: false, code: resolved.code, message: resolved.message };
  }
  if (!resolved.baseUrl) {
    return {
      success: true,
      verified: false,
      unverifiedReason:
        CONNECTION_TEST_UNVERIFIED_REASONS.HTTP_BASE_URL_MISSING,
      message:
        'base_url is empty, so the connection was not checked — this integration relies on nodes to set the full URL.',
    };
  }
  const problem = baseUrlProblem(resolved.baseUrl);
  if (problem) {
    return {
      success: false,
      code: CONNECTION_TEST_CODES.HTTP_CONNECT_FAILED,
      message: problem,
    };
  }

  const { headers, queryParams, defaultHeaders } = resolved.credentials;
  // 노드와 같은 함수로 합친다. 공용 헤더 위에 자격 증명 헤더를 놓는다.
  const requestHeaders = mergeHeaders(defaultHeaders, headers);
  // 노드와 같은 함수로 query 자격증명을 붙인다 — 같은 URL 문자열이 나가야 테스트 통과가 실행 성공을 뜻한다.
  const url = appendQueryParams(resolved.baseUrl, queryParams);

  return sendTestRequest(
    url,
    { method: 'GET', headers: requestHeaders },
    async (first, init) => {
      // 출처가 바뀐 홉에서 자격 증명을 빼는 규칙도 노드와 같다 — 같은 `credentials` 를 넘긴다.
      const followed = await followRedirectsSafely(
        first,
        url,
        init,
        resolved.credentials,
      );
      if (followed.blocked) return blockedResult(followed.reason);
      await discardBody(followed.response);
      return classify(followed.response.status);
    },
  );
}
