/** Slack 이 `response_url` 에 쓰는 호스트. Slack API 주소를 `slack.com` 으로 고정했으므로 GovSlack 은 넣지 않는다. */
const SLACK_RESPONSE_URL_HOST = 'hooks.slack.com';

/** 경고 로그에 싣는 `target`(프로토콜과 호스트)의 최대 길이. 본문에서 받은 값이라 길이를 믿지 않는다. */
const LOGGED_TARGET_MAX_LENGTH = 100;

/** {@link checkSlackResponseUrl} 의 결과. 거절이면 `target` 은 로그에 남길 프로토콜과 호스트이고, 해석할 수 없는 주소면 고정 문구다. */
export type SlackResponseUrlCheck =
  { allowed: true } | { allowed: false; target: string };

/**
 * Interactivity 본문의 `response_url` 로 요청해도 되는지 본다. `https://hooks.slack.com` 기본 포트만 받고
 * 사용자 정보가 든 주소는 거절한다 (CLE-CHAT-SLACK-OUTBOUND 「response_url 허용 주소」 · REQ-SLACK-046, NERV Task `CLE-T-4E7W5Y`).
 *
 * 본문은 서명 검증을 거치지만 서명 비밀은 트리거를 만드는 사용자가 넣는다. 그 사용자는 임의 본문에 서명할 수 있어서
 * 서명이 이 주소를 보증하지 못한다. 공용 SSRF 가드 대신 호스트를 고정한 이유는 임의의 외부 주소로 나가는 요청도 막고
 * `ALLOW_PRIVATE_HOST_TARGETS` 와 무관하게 적용하기 위해서다.
 *
 * 경로 · 쿼리 · 사용자 정보에는 비밀이 있을 수 있어 `target` 에 넣지 않는다.
 */
export function checkSlackResponseUrl(
  responseUrl: string,
): SlackResponseUrlCheck {
  let parsed: URL;
  try {
    parsed = new URL(responseUrl);
  } catch {
    return { allowed: false, target: '해석할 수 없는 주소' };
  }
  // `host` 는 기본 포트(443)를 빼고 나머지 포트를 붙인 값이라 다른 포트도 여기서 걸린다.
  const allowed =
    parsed.protocol === 'https:' &&
    parsed.host === SLACK_RESPONSE_URL_HOST &&
    parsed.username === '' &&
    parsed.password === '';
  return allowed
    ? { allowed }
    : {
        allowed,
        target: `${parsed.protocol}//${parsed.host}`.slice(
          0,
          LOGGED_TARGET_MAX_LENGTH,
        ),
      };
}
