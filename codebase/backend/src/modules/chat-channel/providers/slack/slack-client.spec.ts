import { VALUE_MASK_MARKER } from '../../../../shared/utils/sanitize-error-message';
import { realFetchHeaderError } from '../../../../shared/testing/real-fetch-header-error';
import {
  expectNoSecretInCalls,
  withMockedFetch,
  withRejectingFetch,
} from '../../../../shared/testing/client-fetch';
import { SlackClient } from './slack-client';

/**
 * 실패 원문에서 봇 토큰을 지운다(NERV Task `CLE-T-H0GF4K`).
 *
 * Node 24 의 fetch 는 헤더 값에 CR · LF · NUL 이 있으면 요청을 만들지 않고
 * `Headers.append: "Bearer <토큰 전체>" is an invalid header value.` 로 거부한다.
 * 이 원문이 그대로 반환되면 어댑터 → dispatcher · binder 를 거쳐 `chat_channel_last_error`
 * 와 로그에 토큰 평문이 남는다. 시크릿 저장소 평문은 DB 와 로그에 닿으면 안 된다.
 *
 * 원문은 실제 fetch 로 만든다({@link realFetchHeaderError}). 재시도 백오프(1s · 2s)는
 * `withRejectingFetch` 가 가짜 타이머로 넘긴다.
 */
describe('SlackClient — 실패 원문에서 봇 토큰을 지운다', () => {
  const token = 'xoxb-AAA\nBBBB';
  const parts = [token, 'xoxb-AAA', 'BBBB'];
  const masked = `Headers.append: "Bearer ${VALUE_MASK_MARKER}" is an invalid header value.`;

  it('call 경로(auth.test): 반환 error 와 로그에 토큰이 없다', async () => {
    const rejection = await realFetchHeaderError(`Bearer ${token}`);
    const { result, warnCalls } = await withRejectingFetch(rejection, () =>
      new SlackClient().authTest(token),
    );

    expect(result.ok).toBe(false);
    expect(result.error).toBe(masked);
    expectNoSecretInCalls(warnCalls, parts);
  });

  it('filesUploadV2 경로: 반환 error 와 로그에 토큰이 없다', async () => {
    const rejection = await realFetchHeaderError(`Bearer ${token}`);
    const { result, warnCalls } = await withRejectingFetch(rejection, () =>
      new SlackClient().filesUploadV2(token, {
        channel_id: 'C1',
        filename: 'a.png',
        file: Buffer.from([1, 2, 3]),
      }),
    );

    expect(result.ok).toBe(false);
    expect(result.error).toBe(masked);
    expectNoSecretInCalls(warnCalls, parts);
  });
});

/**
 * 여러 줄을 붙여 넣은 토큰(끝에 줄바꿈)은 fetch 가 끝 공백을 떼고 원문에 싣는다. 정확 일치만
 * 보면 빗나가 평문이 남던 경우다.
 */
describe('SlackClient — 끝에 줄바꿈이 붙은 토큰도 지운다', () => {
  it('반환 error 와 로그에 토큰 본문이 없다', async () => {
    const token = 'xoxb-AAA\nBBBB\n';
    const rejection = await realFetchHeaderError(`Bearer ${token}`);
    const { result, warnCalls } = await withRejectingFetch(rejection, () =>
      new SlackClient().authTest(token),
    );

    expect(result.error).toBe(
      `Headers.append: "Bearer ${VALUE_MASK_MARKER}" is an invalid header value.`,
    );
    expectNoSecretInCalls(warnCalls, ['xoxb-AAA', 'BBBB']);
  });
});

/**
 * 치환은 클라이언트가 만든 진단 문장에만 건다. 프로바이더가 돌려준 4xx 본문의 `error` 코드는
 * 자격 증명 거부 판별(어댑터의 `code` 선언)의 입력이라 건드리지 않는다. 토큰이 아주 짧아
 * 코드 문자열과 겹쳐도 그대로다.
 */
describe('SlackClient — 프로바이더 4xx 본문은 바꾸지 않는다', () => {
  it('짧은 토큰이 코드 문자열과 겹쳐도 `error` 코드가 그대로다', async () => {
    const original = global.fetch;
    (global as unknown as { fetch: jest.Mock }).fetch = jest
      .fn()
      .mockResolvedValue({
        ok: false,
        status: 401,
        headers: { get: () => null },
        json: async () => ({ ok: false, error: 'invalid_auth' }),
      });
    try {
      const res = await new SlackClient().authTest('a');
      expect(res).toEqual({ ok: false, error: 'invalid_auth', status: 401 });
    } finally {
      global.fetch = original;
    }
  });
});

/**
 * 본문이 JSON 이 아닌 4xx 는 `error` 를 `HTTP <status>` 로 합성하고 HTTP status 를 함께 싣는다.
 * 어댑터가 이 status 로 자격 증명 거부를 판정한다(NERV Task `CLE-T-PDWFV8`).
 */
describe('SlackClient — 비 JSON 4xx 에 HTTP status 를 싣는다', () => {
  const plainText401 = () =>
    jest.fn().mockResolvedValue({
      ok: false,
      status: 401,
      headers: { get: () => null },
      json: () => Promise.reject(new SyntaxError('Unexpected token <')),
    });

  it('call(auth.test) — 재시도하지 않고 status 를 싣는다', async () => {
    const fetchMock = plainText401();
    const { result } = await withMockedFetch(fetchMock, () =>
      new SlackClient().authTest('xoxb-token'),
    );
    expect(result).toEqual({ ok: false, error: 'HTTP 401', status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('filesUploadV2 — 재시도하지 않고 status 를 싣는다', async () => {
    const fetchMock = plainText401();
    const { result } = await withMockedFetch(fetchMock, () =>
      new SlackClient().filesUploadV2('xoxb-token', {
        channel_id: 'C1',
        filename: 'a.png',
        file: Buffer.from('x'),
      }),
    );
    expect(result).toEqual({ ok: false, error: 'HTTP 401', status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
