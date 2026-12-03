import { replaceKnownSecret } from '../../../shared/utils/sanitize-error-message';

/** {@link describeClientFailure} 가 돌려주는 두 문장. 둘 다 그 호출에 쓴 비밀을 지운 뒤다. */
export interface ClientFailureText {
  /** 로그에 쓰는 문장. `detail` 을 주면 그 함수가 푼 문장(예: fetch 오류의 `cause`)이다. */
  log: string;
  /**
   * 반환값에 쓰는 문장. 어댑터를 거쳐 `chat_channel_last_error` 에 저장된다. `Error` 가 아니면
   * 원문 대신 `fallback` 이다.
   */
  reason: string;
}

/**
 * 채팅 채널 프로바이더 클라이언트(`providers/<프로바이더>/<프로바이더>-client.ts`)가 실패 문장을
 * 만드는 유일한 길이다(NERV Task `CLE-T-7SV4PQ`).
 *
 * fetch 의 헤더 검증 오류는 헤더 값(`Bearer <토큰>` · `Bot <토큰>`)을, Telegram 오류는 URL 경로의
 * 토큰을 원문에 실을 수 있다. 그래서 로그 · 반환값에 쓰기 전에 그 호출에 쓴 `secret` 을
 * `replaceKnownSecret` 으로 지운다. 클라이언트는 `replaceKnownSecret` 을 직접 부르지 않고 이 함수만
 * 쓴다(`provider-client-secret-scrub.spec.ts` 가 지킨다).
 *
 * 치환 범위는 클라이언트가 만든 실패 문장뿐이다. 프로바이더가 돌려준 4xx 본문은 자격 증명 거부
 * 판별 입력이라 이 함수를 지나지 않는다.
 */
export function describeClientFailure(
  error: unknown,
  secret: string,
  options: { fallback: string; detail?: (error: unknown) => string },
): ClientFailureText {
  const message = error instanceof Error ? error.message : String(error);
  const logSource = options.detail ? options.detail(error) : message;
  return {
    log: replaceKnownSecret(logSource, secret),
    reason:
      error instanceof Error
        ? replaceKnownSecret(message, secret)
        : options.fallback,
  };
}
