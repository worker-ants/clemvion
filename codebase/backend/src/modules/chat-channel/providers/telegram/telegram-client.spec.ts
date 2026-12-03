import { VALUE_MASK_MARKER } from '../../../../shared/utils/sanitize-error-message';
import {
  expectNoSecretInCalls,
  withMockedFetch,
  withRejectingFetch,
} from '../../../../shared/testing/client-fetch';
import {
  describeFetchError,
  safeHost,
  TelegramClient,
} from './telegram-client';

describe('describeFetchError', () => {
  it('plain Error → message', () => {
    expect(describeFetchError(new Error('boom'))).toBe('boom');
  });

  it('fetch failed with cause + code → unwraps cause and code', () => {
    const cause = Object.assign(
      new Error('getaddrinfo ENOTFOUND api.telegram.org'),
      {
        code: 'ENOTFOUND',
      },
    );
    const err = new TypeError('fetch failed');
    (err as { cause?: unknown }).cause = cause;
    expect(describeFetchError(err)).toBe(
      'fetch failed ← Error: getaddrinfo ENOTFOUND api.telegram.org [ENOTFOUND]',
    );
  });

  it('fetch failed with cause but no code', () => {
    const cause = new Error('socket hang up');
    const err = new TypeError('fetch failed');
    (err as { cause?: unknown }).cause = cause;
    expect(describeFetchError(err)).toBe(
      'fetch failed ← Error: socket hang up',
    );
  });

  it('fetch failed with non-Error cause', () => {
    const err = new TypeError('fetch failed');
    (err as { cause?: unknown }).cause = 'arbitrary';
    expect(describeFetchError(err)).toBe('fetch failed ← cause=arbitrary');
  });

  it('non-Error throwable → String()', () => {
    expect(describeFetchError('raw string')).toBe('raw string');
    expect(describeFetchError(undefined)).toBe('undefined');
  });
});

describe('safeHost', () => {
  it('extracts host', () => {
    expect(safeHost('https://api.telegram.org/botSECRET/sendMessage')).toBe(
      'api.telegram.org',
    );
  });

  it('non-URL → unknown', () => {
    expect(safeHost('not a url')).toBe('unknown');
  });
});

/**
 * 실패 원문과 로그에서 봇 토큰을 지운다(NERV Task `CLE-T-H0GF4K`).
 *
 * Telegram 은 토큰을 URL 경로(`/bot<토큰>/<메서드>`)에 싣는다. 지금 Node 의 fetch 오류 원문
 * (`fetch failed`)에는 URL 이 없지만, 시도마다 남기는 로그는 `cause` 까지 풀어 쓴다
 * ({@link describeFetchError}). 원문이나 `cause` 에 URL 이 실리는 오류가 와도 토큰이 로그와
 * `chat_channel_last_error` 에 닿지 않게 한다. Slack · Discord 클라이언트와 같은 규칙이다.
 */
describe('TelegramClient — 실패 원문과 로그에서 봇 토큰을 지운다', () => {
  const token = '1234567890:AAH-telegram-secret';

  it('description 과 시도별 · 최종 로그에 토큰이 없다', async () => {
    const cause = new Error(
      `connect ECONNREFUSED https://api.telegram.org/bot${token}/getMe`,
    );
    const err = new TypeError(`request to /bot${token}/getMe failed`);
    (err as { cause?: unknown }).cause = cause;
    const { result, warnCalls } = await withRejectingFetch(err, () =>
      new TelegramClient().getMe(token),
    );

    expect(result.ok).toBe(false);
    expect(result.description).toBe(
      `request to /bot${VALUE_MASK_MARKER}/getMe failed`,
    );
    // 시도 3번 + 최종 1번.
    expect(warnCalls).toHaveLength(4);
    expectNoSecretInCalls(warnCalls, [token]);
  });
});

/**
 * 4xx 응답에는 HTTP status 를 싣는다. 본문이 JSON 이 아니면 `error_code` 가 없으므로 어댑터가
 * 이 status 로 자격 증명 거부를 판정한다(NERV Task `CLE-T-PDWFV8`).
 */
describe('TelegramClient — 4xx 에 HTTP status 를 싣는다', () => {
  const respond = (json: () => Promise<unknown>) =>
    jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => null },
      json,
    });

  it('비 JSON 본문 — 재시도하지 않고 status 만 싣는다', async () => {
    const fetchMock = respond(() =>
      Promise.reject(new SyntaxError('Unexpected token <')),
    );
    const { result } = await withMockedFetch(fetchMock, () =>
      new TelegramClient().getMe('123:abc'),
    );
    expect(result).toEqual({ ok: false, status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('JSON 본문 — 원본 필드를 그대로 두고 status 를 더한다', async () => {
    const fetchMock = respond(() =>
      Promise.resolve({
        ok: false,
        error_code: 401,
        description: 'Unauthorized',
      }),
    );
    const { result } = await withMockedFetch(fetchMock, () =>
      new TelegramClient().getMe('123:abc'),
    );
    expect(result).toEqual({
      ok: false,
      error_code: 401,
      description: 'Unauthorized',
      status: 401,
    });
  });
});
