/** 프로바이더가 `Retry-After` 로 더 긴 시간을 알려도 다시 부르기 전에 이보다 오래 기다리지 않는다. SOP 턴은 더 짧은 자체 상한을 쓴다. */
export const RETRY_AFTER_MAX_WAIT_MS = 60_000;

/**
 * Provider SDK 가 throw 한 에러에서 RFC 7231 Retry-After 헤더를 추출해 ms 로
 * 정규화. Anthropic / OpenAI SDK 의 APIError 류는 `headers` 또는
 * `response.headers` 에서 헤더를 노출한다. 두 SDK 가 주는 값은 Fetch `Headers` 라서 `get()` 으로 읽고, 헤더를 일반
 * 객체로 주는 클라이언트는 이름으로 꺼낸다.
 *
 * RFC 7231 §7.1.3:
 *  - delta-seconds: `30`
 *  - HTTP-date: `Mon, 11 Jun 2025 00:00:00 GMT`
 *
 * 양쪽 모두 ms 로 변환. 음수·NaN·parse 실패·헤더 누락 시 null (caller 가
 * exponential fallback 사용).
 *
 * refactor M-9: 물리 위치가 spec 무언급(`node-output.md §3.2.1` 은 `retryAfterSec`
 * 의미만 규정)이라 `llm.service.ts` 에서 본 `shared/utils/` 로 이동 —
 * `sanitizeLastErrorMessage` 선례와 동일. retry-after 만 필요한 소비자가 llm 모듈을
 * import 하던 결합을 끊는다. 재발 차단을 위해 `llm.service` 에 re-export 는 두지 않는다.
 *
 * 같은 파일의 `parseRetryAfterHeader` 와 합치지 않았다. 이쪽은 에러 객체에서 헤더를 찾고 지난 날짜를 0 으로 바꾼다
 * (LLM 재시도 대기는 이 값과 지수 백오프 가운데 큰 쪽이고 AI 노드의 `retryAfterSec` 은 0 을 싣지 않는다). 합치면 두 호출부의 지난 날짜 · 소수 초 처리가 바뀐다.
 */
export function extractRetryAfterMs(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const errObj = err as {
    headers?: unknown;
    response?: { headers?: unknown } | null;
  };
  const rawHeaders =
    errObj.headers ??
    (errObj.response && typeof errObj.response === 'object'
      ? errObj.response.headers
      : undefined);
  if (!rawHeaders || typeof rawHeaders !== 'object') return null;
  const rawValue = readRetryAfter(rawHeaders);
  if (rawValue === undefined || rawValue === null) return null;
  // 헤더 값은 보통 string 이지만 일부 클라이언트가 number / array 로 wrap 해서 반환할 수 있다.
  // string / number 가 아니면 의미 있는 변환이 불가능하므로 null.
  if (typeof rawValue !== 'string' && typeof rawValue !== 'number') return null;
  const str = String(rawValue).trim();
  if (str.length === 0) return null;
  // delta-seconds 우선 시도 (간단한 형식, parseFloat 가 ISO 날짜의 첫 숫자를
  // 잘못 잡지 않도록 Number() 로 strict 변환).
  const seconds = Number(str);
  if (Number.isFinite(seconds)) {
    // 음수 delta-seconds 는 RFC 7231 위반 — fallback 사용. 일부 JS 엔진의
    // `Date.parse('-5')` 가 비표준 결과를 반환할 수 있어 여기서 explicit
    // reject 로 차단.
    if (seconds < 0) return null;
    return Math.floor(seconds * 1000);
  }
  // HTTP-date format — Date.parse 로 epoch ms 환산 후 now 와 차이를 계산.
  const dateMs = Date.parse(str);
  if (Number.isFinite(dateMs)) {
    const delta = dateMs - Date.now();
    return delta > 0 ? delta : 0;
  }
  return null;
}

/** `Headers` 는 `get()` 으로, 일반 객체는 이름(소문자 · 표준 · 대문자 표기)으로 읽는다. */
function readRetryAfter(headers: object): unknown {
  const { get } = headers as { get?: unknown };
  if (typeof get === 'function') {
    return (get as (name: string) => unknown).call(headers, 'retry-after');
  }
  const record = headers as Record<string, unknown>;
  return (
    record['retry-after'] ?? record['Retry-After'] ?? record['RETRY-AFTER']
  );
}

/**
 * `Retry-After` 헤더 값을 밀리초로 바꾼다. 초 값(소수 허용)이나 HTTP 날짜를 받는다. 읽지 못하거나 음수거나 지난 날짜면
 * `undefined` 다. 지난 날짜를 0 으로 바꾸는 `extractRetryAfterMs` 와 다르다. 호출자에게 기다릴 시간으로 넘기는 값이라
 * 근거가 없으면 싣지 않는다([CLE-NODE-INT-COMMON-OPS-RESULT] 「다시 보내기」).
 *
 * 쓰는 곳: Cafe24 클라이언트가 재전송을 끈 429 에서, SOP 도구 실행기가 HTTP 바인딩 429 에서 쓴다.
 */
export function parseRetryAfterHeader(
  value: string | undefined,
  now: number = Date.now(),
): number | undefined {
  if (value === undefined) return undefined;
  const text = value.trim();
  if (text === '') return undefined;
  if (/^-?\d+(\.\d+)?$/.test(text)) {
    const ms = Math.round(Number(text) * 1000);
    return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
  }
  const at = Date.parse(text);
  if (Number.isNaN(at)) return undefined;
  const ms = at - now;
  return ms >= 0 ? ms : undefined;
}
