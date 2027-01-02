import { Logger } from '@nestjs/common';
import {
  SSRF_BLOCKED_CLIENT_MESSAGE,
  SsrfBlockedError,
  assertSafeOutboundHostResolved,
  assertSafeOutboundUrl,
  safeOutboundDispatcher,
} from '../../common/utils/ssrf/outbound-guard';
import { appendQueryParams } from '../../nodes/integration/_ops/http-credentials';
import { MAX_REDIRECT_HOPS } from '../../nodes/integration/_ops/http-redirect';
import { MCP_ERROR_MESSAGE_MAX_LEN } from '../mcp/mcp-error-codes';
import { testHttpConnection } from './http-connection-tester';
import { HTTP_TEST_TIMEOUT_MS } from './http-test-request';

jest.mock('../../common/utils/ssrf/outbound-guard', () => ({
  ...jest.requireActual('../../common/utils/ssrf/outbound-guard'),
  assertSafeOutboundUrl: jest.fn(),
  assertSafeOutboundHostResolved: jest.fn(),
  safeOutboundDispatcher: jest.fn(),
}));

/**
 * spec/2-navigation/4-integration.md §5.3 — HTTP/REST 연결 테스트. 노드와 같은 방식으로 자격증명을 붙여 `GET base_url`,
 * 리다이렉트는 노드처럼 5홉(홉마다 SSRF), 10초. 2xx 성공 · 401/403 `HTTP_AUTH_FAILED` · 그 밖 4xx 는 성공이되 «확인 못 함» ·
 * 5xx `HTTP_SERVER_ERROR` · 차단 `HTTP_BLOCKED` · 전송 실패 `HTTP_CONNECT_FAILED`. 종전에는 이 테스터가 없어 구조만 맞으면 성공이었다.
 */
describe('testHttpConnection', () => {
  const mockedUrlGuard = assertSafeOutboundUrl as unknown as jest.Mock;
  const mockedHostGuard =
    assertSafeOutboundHostResolved as unknown as jest.Mock;
  const mockedConnectGuard = safeOutboundDispatcher as unknown as jest.Mock;
  /** 연결 시점 판정 dispatcher 자리표시. 실제 판정은 `http-connection-tester.connect-guard.spec.ts` 가 실제 fetch 로 본다. */
  const connectGuard = { name: 'connect-guard-dispatcher' };
  let fetchMock: jest.SpyInstance;

  const bearer = { base_url: 'https://api.example.com/v1', token: 'tok-123' };

  function respond(
    status: number,
    headers: Record<string, string> = {},
  ): Response {
    return new Response([204, 205, 304].includes(status) ? null : 'body', {
      status,
      headers,
    });
  }

  beforeEach(() => {
    jest.clearAllMocks();
    mockedUrlGuard.mockImplementation((u: string) => new URL(u));
    mockedHostGuard.mockResolvedValue(undefined);
    mockedConnectGuard.mockReturnValue(connectGuard);
    fetchMock = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  it('base_url 이 없으면 호출하지 않고 성공 + «확인하지 않았다» 안내', async () => {
    const result = await testHttpConnection('bearer_token', {
      token: 'tok-123',
    });

    expect(result).toEqual({
      success: true,
      verified: false,
      unverifiedReason: 'HTTP_BASE_URL_MISSING',
      message: expect.stringMatching(/base_url.*not checked/i) as string,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('2xx 면 성공 — GET, 수동 리다이렉트, 대기 신호, 노드와 같은 Bearer 헤더', async () => {
    fetchMock.mockResolvedValue(respond(200));

    const result = await testHttpConnection('bearer_token', bearer);

    expect(result).toEqual({ success: true, message: 'Connection successful' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.com/v1');
    expect(init.method).toBe('GET');
    expect(init.redirect).toBe('manual');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok-123' });
    expect(HTTP_TEST_TIMEOUT_MS).toBe(10_000);
  });

  it('api_key(header) 와 default_headers — 자격증명 헤더가 이긴다(노드와 같은 병합 순서)', async () => {
    fetchMock.mockResolvedValue(respond(200));

    await testHttpConnection('api_key', {
      base_url: 'https://api.example.com',
      location: 'header',
      key_name: 'X-Api-Key',
      value: 'k-1',
      default_headers: { 'X-Api-Key': 'stale', Accept: 'application/json' },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual({
      'X-Api-Key': 'k-1',
      Accept: 'application/json',
    });
  });

  it('api_key(query) 는 URL query 에 붙는다 — 기존 query 는 보존', async () => {
    fetchMock.mockResolvedValue(respond(200));

    await testHttpConnection('api_key', {
      base_url: 'https://api.example.com/v1?region=kr',
      location: 'query',
      key_name: 'api_key',
      value: 'k 1',
    });

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    const parsed = new URL(url);
    expect(parsed.searchParams.get('region')).toBe('kr');
    expect(parsed.searchParams.get('api_key')).toBe('k 1');
  });

  it('query 자격증명은 노드와 같은 문자열로 붙는다 — 같은 키가 있어도 덮어쓰지 않고 덧붙인다', async () => {
    fetchMock.mockResolvedValue(respond(200));
    const base = 'https://api.example.com/v1?api_key=stale';

    await testHttpConnection('api_key', {
      base_url: base,
      location: 'query',
      key_name: 'api_key',
      value: 'k-1',
    });

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(appendQueryParams(base, { api_key: 'k-1' }));
    expect(url).toBe('https://api.example.com/v1?api_key=stale&api_key=k-1');
  });

  it('basic 은 Authorization: Basic', async () => {
    fetchMock.mockResolvedValue(respond(200));
    await testHttpConnection('basic', {
      base_url: 'https://api.example.com',
      username: 'u',
      password: 'p',
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toMatchObject({
      Authorization: `Basic ${Buffer.from('u:p').toString('base64')}`,
    });
  });

  it.each([401, 403])('%i 은 HTTP_AUTH_FAILED', async (status) => {
    fetchMock.mockResolvedValue(respond(status));

    const result = await testHttpConnection('bearer_token', bearer);

    expect(result.success).toBe(false);
    expect(result.code).toBe('HTTP_AUTH_FAILED');
    expect(result.message).toContain(String(status));
  });

  it.each([404, 405, 400])(
    '%i(401/403 외 4xx)은 성공이되 자격증명을 확인하지 못했다고 알린다',
    async (status) => {
      fetchMock.mockResolvedValue(respond(status));

      const result = await testHttpConnection('bearer_token', bearer);

      expect(result).toEqual({
        success: true,
        verified: false,
        unverifiedReason: 'HTTP_STATUS_NOT_VERIFIABLE',
        statusCode: status,
        message: expect.stringMatching(/could not be verified/i) as string,
      });
      expect(result.message).toContain(String(status));
    },
  );

  it.each([500, 503])('%i(5xx)은 HTTP_SERVER_ERROR', async (status) => {
    fetchMock.mockResolvedValue(respond(status));
    const result = await testHttpConnection('bearer_token', bearer);
    expect(result).toMatchObject({ success: false, code: 'HTTP_SERVER_ERROR' });
  });

  it('전송 실패는 HTTP_CONNECT_FAILED', async () => {
    fetchMock.mockRejectedValue(
      Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('connect ECONNREFUSED'), {
          code: 'ECONNREFUSED',
        }),
      }),
    );
    const result = await testHttpConnection('bearer_token', bearer);
    expect(result).toMatchObject({
      success: false,
      code: 'HTTP_CONNECT_FAILED',
    });
  });

  it('전송 실패 메시지는 원인까지 싣되 길이를 제한한다', async () => {
    fetchMock.mockRejectedValueOnce(
      Object.assign(new TypeError('fetch failed'), {
        cause: new Error('getaddrinfo ENOTFOUND api.example.com'),
      }),
    );
    const short = await testHttpConnection('bearer_token', bearer);
    expect(short.message).toBe(
      'fetch failed: getaddrinfo ENOTFOUND api.example.com',
    );

    fetchMock.mockRejectedValueOnce(
      new TypeError('x'.repeat(MCP_ERROR_MESSAGE_MAX_LEN + 50)),
    );
    const long = await testHttpConnection('bearer_token', bearer);
    expect(long).toMatchObject({ success: false, code: 'HTTP_CONNECT_FAILED' });
    expect(long.message).toHaveLength(MCP_ERROR_MESSAGE_MAX_LEN);
  });

  it('헤더로 보낼 수 없는 자격 증명은 실패 메시지에 싣지 않는다', async () => {
    // 가짜 fetch 를 쓰지 않는다. 문구는 실제 fetch 가 접속하기 전에 만든다.
    fetchMock.mockRestore();
    const result = await testHttpConnection('bearer_token', {
      base_url: 'https://api.example.com/v1',
      token: 'fake-part-one\nfake-part-two',
    });
    expect(result).toMatchObject({
      success: false,
      code: 'HTTP_CONNECT_FAILED',
    });
    expect(result.message).toContain('invalid header value');
    expect(result.message).not.toMatch(/fake-part/);
  });

  it('길이 상한에 걸치는 자격 증명 값도 가린 뒤에 자른다', async () => {
    const before = 'x'.repeat(MCP_ERROR_MESSAGE_MAX_LEN - 30);
    // 먼저 자르면 닫는 문구가 없어져 값을 알아보지 못한다.
    fetchMock.mockRejectedValueOnce(
      new TypeError(
        `${before} Headers.append: "fake-part-one\nfake-part-two" is an invalid header value.`,
      ),
    );
    const result = await testHttpConnection('bearer_token', bearer);
    expect(result.message).toContain(before);
    expect(result.message).not.toMatch(/fake/);
  });

  it('base_url 에 사용자 이름이나 비밀번호가 있으면 요청하지 않고 URL 을 싣지 않은 문구로 실패한다', async () => {
    for (const userinfo of ['fake-user:fake-pw', 'fake-user', ':fake-pw']) {
      const result = await testHttpConnection('api_key', {
        base_url: `https://${userinfo}@api.example.com/v1`,
        location: 'query',
        key_name: 'k',
        value: 'fake-key',
      });
      expect(result).toEqual({
        success: false,
        code: 'HTTP_CONNECT_FAILED',
        message: 'base_url must not include a user name or password.',
      });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('대기 초과(TimeoutError)는 HTTP_CONNECT_FAILED — 시간 초과라고 알린다', async () => {
    fetchMock.mockRejectedValue(
      Object.assign(new Error('The operation was aborted due to timeout'), {
        name: 'TimeoutError',
      }),
    );
    const result = await testHttpConnection('bearer_token', bearer);
    expect(result).toMatchObject({
      success: false,
      code: 'HTTP_CONNECT_FAILED',
    });
    expect(result.message).toMatch(/timed out/i);
  });

  it('첫 URL 이 SSRF 가드에 막히면 HTTP_BLOCKED — 호출하지 않고 일반화 문구만', async () => {
    mockedUrlGuard.mockImplementation(() => {
      throw new SsrfBlockedError('169.254.169.254');
    });

    const result = await testHttpConnection('bearer_token', {
      ...bearer,
      base_url: 'http://169.254.169.254/latest',
    });

    expect(result).toEqual({
      success: false,
      code: 'HTTP_BLOCKED',
      message: SSRF_BLOCKED_CLIENT_MESSAGE,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  /**
   * 전송 타임아웃 신호는 **가드를 통과한 뒤** 만든다 — `AbortSignal.timeout` 은 생성 시점부터 세므로 가드보다 먼저 만들면
   * 가드의 DNS 조회 시간만큼 `fetch` 예산이 깎인다(느린 DNS 에서 정상 연결이 «10초 초과» 로 오분류). 차단돼 fetch 까지
   * 가지 않는 경우 신호가 아예 만들어지지 않는 것으로 그 순서를 관측한다.
   */
  it('가드에 막히면 전송 타임아웃 신호를 만들지 않는다 — 신호는 가드 통과 뒤에 만든다', async () => {
    const timeoutSpy = jest.spyOn(AbortSignal, 'timeout');
    try {
      mockedHostGuard.mockRejectedValue(new SsrfBlockedError('10.0.0.9'));

      const result = await testHttpConnection('bearer_token', bearer);

      expect(result).toMatchObject({ success: false, code: 'HTTP_BLOCKED' });
      expect(timeoutSpy).not.toHaveBeenCalled();
    } finally {
      // 단언이 실패해도 스파이를 되돌린다 — 안 그러면 다음 테스트로 새어 나간다(이 파일엔 전역 `restoreMocks` 가 없다).
      timeoutSpy.mockRestore();
    }
  });

  it('host 가 사설 IP 로 해석돼도 HTTP_BLOCKED', async () => {
    mockedHostGuard.mockRejectedValue(new SsrfBlockedError('10.0.0.9'));
    const result = await testHttpConnection('bearer_token', bearer);
    expect(result).toMatchObject({ success: false, code: 'HTTP_BLOCKED' });
    expect(result.message).not.toContain('10.0.0.9');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  /**
   * 판정은 `SsrfBlockedError` 하나뿐이다 — 그 밖의 오류는 가드의 고장이지 차단이 아니다. preflight 호출이 `try` 밖에 있었기에
   * 이 경우 테스터가 던져 «던지지 않는다»(`dispatchTest` 의 tester 계약)를 깼다.
   */
  it('가드가 판정 아닌 오류를 던지면 HTTP_BLOCKED 가 아니라 HTTP_CONNECT_FAILED — 던지지 않는다', async () => {
    mockedUrlGuard.mockImplementation(() => {
      throw new TypeError('hostname.toLowerCase is not a function');
    });

    const result = await testHttpConnection('bearer_token', bearer);

    expect(result).toMatchObject({
      success: false,
      code: 'HTTP_CONNECT_FAILED',
      message: 'The outbound address check failed.',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  /**
   * 연결 시점 판정(CLE-T-NESSYD). HTTP Request 노드와 같은 `safeOutboundDispatcher()` 를 첫 요청에 싣는다. 리다이렉트 홉은
   * `followRedirectsSafely` 가 `init` 을 펼쳐 새 요청을 만들므로 같은 dispatcher 를 물려받는다.
   */
  it('첫 요청과 리다이렉트 홉에 연결 시점 판정 dispatcher 를 싣는다', async () => {
    fetchMock
      .mockResolvedValueOnce(
        respond(302, { location: 'https://other.example.com/me' }),
      )
      .mockResolvedValueOnce(respond(200));

    const result = await testHttpConnection('bearer_token', bearer);

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    for (const [, init] of fetchMock.mock.calls as [string, RequestInit][]) {
      expect((init as RequestInit & { dispatcher?: unknown }).dispatcher).toBe(
        connectGuard,
      );
    }
  });

  it('사설 대상 허용(dispatcher 없음)이면 dispatcher 를 싣지 않는다', async () => {
    mockedConnectGuard.mockReturnValue(undefined);
    fetchMock.mockResolvedValue(respond(200));

    await testHttpConnection('bearer_token', bearer);

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect('dispatcher' in init).toBe(false);
  });

  it.each([
    ['첫 요청', [] as Response[]],
    ['리다이렉트 홉', [respond(302, { location: '/v2/me' })]],
  ])(
    '%s의 연결 시점 판정 차단은 HTTP_BLOCKED — 일반화 문구만, 막힌 주소는 서버 로그에만',
    async (_label, before) => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        for (const res of before) fetchMock.mockResolvedValueOnce(res);
        fetchMock.mockRejectedValueOnce(
          new TypeError('fetch failed', {
            cause: new SsrfBlockedError(
              'hostname "api.example.com" resolved to restricted IP "10.0.0.7" at connect time',
            ),
          }),
        );

        const result = await testHttpConnection('bearer_token', bearer);

        expect(result).toEqual({
          success: false,
          code: 'HTTP_BLOCKED',
          message: SSRF_BLOCKED_CLIENT_MESSAGE,
        });
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('10.0.0.7'));
      } finally {
        warn.mockRestore();
      }
    },
  );

  it('판정 아닌 연결 오류는 cause 가 있어도 HTTP_CONNECT_FAILED 로 둔다', async () => {
    fetchMock.mockRejectedValue(
      new TypeError('fetch failed', {
        cause: new Error('connect ECONNREFUSED 93.184.216.34:443'),
      }),
    );

    const result = await testHttpConnection('bearer_token', bearer);

    expect(result).toMatchObject({
      success: false,
      code: 'HTTP_CONNECT_FAILED',
    });
  });

  it('리다이렉트는 따라가서 마지막 응답으로 판정한다 — 같은 헤더를 싣는다', async () => {
    fetchMock
      .mockResolvedValueOnce(respond(302, { location: '/v2/me' }))
      .mockResolvedValueOnce(respond(200));

    const result = await testHttpConnection('bearer_token', bearer);

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [second, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(second).toBe('https://api.example.com/v2/me');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer tok-123' });
  });

  it('출처가 바뀐 홉에는 노드와 같이 자격 증명 헤더 · 공용 헤더를 싣지 않는다', async () => {
    fetchMock
      .mockResolvedValueOnce(
        respond(302, { location: 'https://login.example.net/v1' }),
      )
      .mockResolvedValueOnce(respond(200));

    await testHttpConnection('bearer_token', {
      ...bearer,
      default_headers: { 'X-Tenant': 'acme' },
    });

    const [first, firstInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(first).toBe('https://api.example.com/v1');
    expect(firstInit.headers).toMatchObject({
      Authorization: 'Bearer tok-123',
      'X-Tenant': 'acme',
    });
    const [second, init] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(second).toBe('https://login.example.net/v1');
    expect(init.headers).toEqual({});
  });

  it('출처가 바뀐 홉의 URL 에서 query 자격 증명을 뺀다', async () => {
    fetchMock
      .mockResolvedValueOnce(
        respond(302, {
          location: 'https://login.example.net/v1?api_key=k-1&next=%2Fhome',
        }),
      )
      .mockResolvedValueOnce(respond(200));

    await testHttpConnection('api_key', {
      base_url: 'https://api.example.com/v1',
      location: 'query',
      key_name: 'api_key',
      value: 'k-1',
    });

    const [second] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(second).toBe('https://login.example.net/v1?next=%2Fhome');
  });

  it('리다이렉트 뒤에서 거부하면 HTTP_AUTH_FAILED 로 잡는다', async () => {
    fetchMock
      .mockResolvedValueOnce(
        respond(301, { location: 'https://auth.example.com/v1' }),
      )
      .mockResolvedValueOnce(respond(401));

    const result = await testHttpConnection('bearer_token', bearer);

    expect(result).toMatchObject({ success: false, code: 'HTTP_AUTH_FAILED' });
  });

  it('리다이렉트 대상이 SSRF 가드에 막히면 HTTP_BLOCKED — 대상 host 를 싣지 않는다', async () => {
    fetchMock.mockResolvedValueOnce(
      respond(302, { location: 'http://10.1.2.3/admin' }),
    );
    mockedUrlGuard.mockImplementation((u: string) => {
      if (u.includes('10.1.2.3')) throw new SsrfBlockedError('10.1.2.3');
      return new URL(u);
    });

    const result = await testHttpConnection('bearer_token', bearer);

    expect(result).toEqual({
      success: false,
      code: 'HTTP_BLOCKED',
      message: SSRF_BLOCKED_CLIENT_MESSAGE,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('리다이렉트 대상 host 가 사설 IP 로 해석돼도 HTTP_BLOCKED — 홉마다 DNS 가드도 다시 탄다', async () => {
    fetchMock.mockResolvedValueOnce(
      respond(302, { location: 'https://internal.example.com/admin' }),
    );
    mockedHostGuard.mockImplementation(async (host: string) => {
      if (host === 'internal.example.com') {
        throw new SsrfBlockedError('internal.example.com -> 10.0.0.7');
      }
    });

    const result = await testHttpConnection('bearer_token', bearer);

    expect(result).toEqual({
      success: false,
      code: 'HTTP_BLOCKED',
      message: SSRF_BLOCKED_CLIENT_MESSAGE,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it(`리다이렉트가 ${MAX_REDIRECT_HOPS}홉을 넘으면 HTTP_BLOCKED`, async () => {
    fetchMock.mockResolvedValue(respond(302, { location: '/again' }));

    const result = await testHttpConnection('bearer_token', bearer);

    expect(MAX_REDIRECT_HOPS).toBe(5);
    expect(result).toMatchObject({ success: false, code: 'HTTP_BLOCKED' });
    expect(fetchMock).toHaveBeenCalledTimes(MAX_REDIRECT_HOPS + 1);
  });

  it('Location 없는 3xx 는 성공(서버에 닿았다)', async () => {
    fetchMock.mockResolvedValue(respond(304));
    const result = await testHttpConnection('bearer_token', bearer);
    expect(result.success).toBe(true);
  });

  it('형식이 틀린 base_url 은 SSRF 차단이 아니라 HTTP_CONNECT_FAILED 로 분명히 알린다', async () => {
    const result = await testHttpConnection('bearer_token', {
      base_url: 'not a url',
      token: 'tok-123',
    });
    expect(result).toEqual({
      success: false,
      code: 'HTTP_CONNECT_FAILED',
      message: 'base_url is not a valid URL.',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('none 은 자격 증명 헤더 없이 default_headers 만 실어 접속한다', async () => {
    fetchMock.mockResolvedValue(respond(200));

    const result = await testHttpConnection('none', {
      base_url: 'https://api.example.com/v1',
      default_headers: { 'X-Tenant': 'acme' },
    });

    expect(result).toEqual({ success: true, message: 'Connection successful' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.com/v1');
    expect(init.headers).toEqual({ 'X-Tenant': 'acme' });
  });

  it('지원하지 않는 인증 방식은 노드와 같은 코드로 실패한다', async () => {
    const result = await testHttpConnection('oauth2', {
      base_url: 'https://api.example.com',
    });
    expect(result).toMatchObject({
      success: false,
      code: 'INTEGRATION_AUTH_UNSUPPORTED',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
