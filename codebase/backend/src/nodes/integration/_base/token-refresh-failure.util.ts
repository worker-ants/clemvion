// 근거: [인증 방식 「Cafe24」](CLE-INT-AUTH-COMMERCE#cafe24) · [통합 상태 REQ-INTSTAT-007](CLE-INT-STATUS)
/**
 * Cafe24 · MakeShop 토큰 갱신 응답이 인증 실패인지 판정한다. 인증 실패면 호출부가 통합을
 * `error(auth_failed)` 로 낮추고 `*AuthFailedError` 를 던진다.
 *
 * - 401 · 403 은 본문과 상관없이 인증 실패다.
 * - 400 은 본문 `error` 가 `invalid_grant` 일 때만 인증 실패다. OAuth 2.0(RFC 6749 §5.2)은
 *   만료 · 폐기된 refresh token 을 400 `invalid_grant` 로 알린다. `invalid_request` 같은
 *   다른 400 은 refresh token 문제가 아니라서 넣지 않는다.
 *
 * MakeShop 토큰 오류 본문 형식은 공식 문서로 확인하지 못했다. Cafe24 와 같은 RFC 6749 형식
 * (`{ "error": "invalid_grant" }`)으로 보고 같은 규칙을 쓴다. 형식이 다르면 판정이 걸리지
 * 않고 지금처럼 `*_API_ERROR` 로 남는다.
 */
/** 토큰 갱신이 인증 실패로 끝난 응답 상태. */
export type TokenRefreshAuthFailureStatus = 400 | 401 | 403;

export function isTokenRefreshAuthFailure(
  status: number,
  body: unknown,
): status is TokenRefreshAuthFailureStatus {
  if (status === 401 || status === 403) return true;
  if (status !== 400) return false;
  return (
    typeof body === 'object' &&
    body !== null &&
    (body as Record<string, unknown>).error === 'invalid_grant'
  );
}
