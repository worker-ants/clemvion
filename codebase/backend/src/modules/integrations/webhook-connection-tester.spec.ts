import { createServer, type AddressInfo } from 'node:net';
import { Logger } from '@nestjs/common';
import { fetch as undiciFetch } from 'undici';

import { assertSafeOutboundHostResolved } from '../../common/utils/ssrf/outbound-guard';
import {
  type FakeWebhookServer,
  startFakeWebhookServer,
} from '../../nodes/integration/_ops/__test-utils__/fake-webhook-server';
import { setEnvForEach } from '../../shared/testing/env';
import { testWebhookConnection } from './webhook-connection-tester';

jest.mock('../../common/utils/ssrf/outbound-guard', () => {
  const actual = jest.requireActual<
    typeof import('../../common/utils/ssrf/outbound-guard')
  >('../../common/utils/ssrf/outbound-guard');
  return {
    ...actual,
    assertSafeOutboundHostResolved: jest.fn(
      actual.assertSafeOutboundHostResolved,
    ),
  };
});

/**
 * 웹훅 연결 테스트([CLE-INT-AUTH] 「Webhook (Outbound)」, NERV Task `CLE-T-6ZE6TF`). `HEAD` 한 번으로 서버에 닿는지만 본다.
 * 서버는 loopback 에 뜬다. 연결할 때 푼 주소의 판정은 `http-connection-tester.connect-guard.spec.ts` 가 본다.
 */

/** URL 의 경로와 질의에 든 비밀값. 어떤 결과에도 나오면 안 된다. */
const SECRET_PATH = '/services/T0/s3cr3t-path?token=s3cr3t-query';

const closers: Array<() => Promise<void>> = [];

async function start(
  respond?: Parameters<typeof startFakeWebhookServer>[0],
): Promise<FakeWebhookServer> {
  const server = await startFakeWebhookServer(respond);
  closers.push(() => server.close());
  return server;
}

const test = (credentials: Record<string, unknown>) =>
  testWebhookConnection('webhook_outbound', {
    method: 'POST',
    ...credentials,
  });

let warn: jest.SpyInstance;
const originalFetch = global.fetch;

beforeEach(() => {
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  // jest 에서는 Node 내장 fetch 가 던진 오류가 시험의 `Error` 와 다른 클래스라 원인(`cause`)을 읽지 못한다. 같은 realm 에
  // 올라오는 npm undici 의 fetch 를 쓰면 운영과 같은 오류를 받는다.
  global.fetch = undiciFetch as unknown as typeof global.fetch;
});

afterEach(async () => {
  jest.restoreAllMocks();
  global.fetch = originalFetch;
  for (const close of closers.splice(0)) await close();
});

describe('testWebhookConnection', () => {
  setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: 'true' });

  it('HEAD 를 한 번 보낸다. 본문 · 서명 · 기본 헤더는 싣지 않는다', async () => {
    const server = await start();
    await expect(
      test({
        url: `${server.origin}${SECRET_PATH}`,
        method: 'PUT',
        default_headers: { 'X-Team': 'cs', Authorization: 'Bearer abc' },
        signing_secret: 'shh',
        signature_header: 'X-Shop-Signature',
      }),
    ).resolves.toEqual({
      success: true,
      message: expect.stringContaining('HTTP 200') as string,
      statusCode: 200,
    });
    const requests = server.requests();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      method: 'HEAD',
      url: SECRET_PATH,
      rawBody: '',
    });
    for (const name of ['x-team', 'authorization', 'x-shop-signature']) {
      expect(requests[0].headers).not.toHaveProperty(name);
    }
  });

  // 발송은 실제 본문의 길이와 달라 실패한다. 연결 테스트는 기본 헤더를 싣지 않아 알 수 없다.
  it('본문 길이와 다른 Content-Length 기본 헤더도 숫자면 통과한다', async () => {
    const server = await start();
    await expect(
      test({
        url: server.origin,
        default_headers: { 'Content-Length': '999' },
      }),
    ).resolves.toMatchObject({ success: true, statusCode: 200 });
    expect(server.requests()).toHaveLength(1);
  });

  it.each([204, 400, 401, 403, 404, 405, 500, 503])(
    'HTTP %i 를 받아도 접속은 성공이고 상태 코드를 싣는다',
    async (status) => {
      const server = await start((res) => res.writeHead(status).end());
      const result = await test({ url: `${server.origin}${SECRET_PATH}` });
      expect(result).toMatchObject({ success: true, statusCode: status });
      expect(result).not.toHaveProperty('code');
      expect(result.message).toContain(String(status));
      expect(result.message).toMatch(/not checked/);
    },
  );

  it('리다이렉트를 따라가지 않고 받은 상태 코드로 답한다', async () => {
    const other = await start();
    const server = await start((res) =>
      res.writeHead(302, { location: other.origin }).end(),
    );
    await expect(test({ url: server.origin })).resolves.toMatchObject({
      success: true,
      statusCode: 302,
    });
    expect(other.requests()).toEqual([]);
  });

  describe('닿지 못하면 HTTP_CONNECT_FAILED 이고 경로와 질의를 싣지 않는다', () => {
    async function expectConnectFailure(url: string): Promise<string> {
      const result = await test({ url });
      expect(result).toEqual({
        success: false,
        code: 'HTTP_CONNECT_FAILED',
        message: expect.any(String) as string,
      });
      expect(JSON.stringify([result, warn.mock.calls])).not.toContain('s3cr3t');
      return result.message;
    }

    it('연결을 거절하는 주소', async () => {
      const server = await startFakeWebhookServer();
      await server.close();
      await expect(
        expectConnectFailure(`${server.origin}${SECRET_PATH}`),
      ).resolves.toContain('ECONNREFUSED');
    });

    it('주소가 여럿인데 모두 거절하면 원인의 문구가 비어 있어 코드를 싣는다', async () => {
      const cause = Object.assign(new AggregateError([]), {
        code: 'ECONNREFUSED',
      });
      jest
        .spyOn(global, 'fetch')
        .mockRejectedValue(new TypeError('fetch failed', { cause }));
      await expect(
        expectConnectFailure(`http://nowhere.test${SECRET_PATH}`),
      ).resolves.toBe('fetch failed: ECONNREFUSED');
    });

    it('TLS 로 답하지 않는 서버', async () => {
      const server = await start();
      await expectConnectFailure(
        `${server.origin.replace('http:', 'https:')}${SECRET_PATH}`,
      );
      expect(server.requests()).toEqual([]);
    });

    it('답하지 않고 끊는 서버', async () => {
      const server = await start((res) => res.destroy());
      await expectConnectFailure(`${server.origin}${SECRET_PATH}`);
    });

    it('10초 안에 답하지 않는 서버', async () => {
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      const limited = jest
        .spyOn(AbortSignal, 'timeout')
        .mockImplementation(() => timeout(60));
      const server = await start(() => undefined);
      await expect(
        expectConnectFailure(`${server.origin}${SECRET_PATH}`),
      ).resolves.toBe('The request timed out after 10 seconds.');
      expect(limited).toHaveBeenCalledWith(10_000);
    });

    it('주소 검사가 고장 나면 막힌 주소라고 하지 않는다', async () => {
      const server = await start();
      jest
        .mocked(assertSafeOutboundHostResolved)
        .mockRejectedValueOnce(new TypeError('guard is broken'));
      await expect(
        expectConnectFailure(`${server.origin}${SECRET_PATH}`),
      ).resolves.toBe('The outbound address check failed.');
      expect(server.requests()).toEqual([]);
    });

    it('HTTP 가 아닌 답', async () => {
      const server = createServer((socket) => {
        socket.on('error', () => undefined).resume();
        socket.end('s3cr3t banner\r\n');
      });
      await new Promise<void>((resolve) =>
        server.listen(0, '127.0.0.1', resolve),
      );
      closers.push(
        () => new Promise<void>((resolve) => server.close(() => resolve())),
      );
      const { port } = server.address() as AddressInfo;
      await expectConnectFailure(`http://127.0.0.1:${port}${SECRET_PATH}`);
    });
  });

  describe('웹훅 발송이 거르는 값이면 요청하지 않고 INTEGRATION_INCOMPLETE 다', () => {
    it.each<[string, (origin: string) => Record<string, unknown>]>([
      ['URL 이 아닌 값', () => ({ url: 'hooks.example.com/receive' })],
      ['http · https 가 아닌 URL', () => ({ url: 'ftp://hooks.example.com' })],
      [
        '사용자 정보가 든 URL',
        (origin) => ({ url: origin.replace('//', '//user:s3cr3t@') }),
      ],
      ['모르는 메서드', (origin) => ({ url: origin, method: 'GET' })],
      [
        '헤더로 쓸 수 없는 기본 헤더 값',
        (origin) => ({
          url: origin,
          default_headers: { 'X-Shop': 's3cr3t\r\nb' },
        }),
      ],
      [
        '헤더로 쓸 수 없는 서명 헤더 이름',
        (origin) => ({
          url: origin,
          signing_secret: 's3cr3t',
          signature_header: 'X Signature',
        }),
      ],
      [
        '덮어쓸 수 없는 서명 헤더 이름',
        (origin) => ({
          url: origin,
          signing_secret: 's3cr3t',
          signature_header: 'Content-Type',
        }),
      ],
      [
        '제어 문자가 든 기본 헤더 값',
        (origin) => ({
          url: origin,
          default_headers: { 'X-Shop': 's3cr3t\u0001' },
        }),
      ],
      [
        'fetch 가 거절하는 기본 헤더 이름',
        (origin) => ({
          url: origin,
          default_headers: { 'Transfer-Encoding': 's3cr3t' },
        }),
      ],
      [
        'fetch 가 거절하는 서명 헤더 이름',
        (origin) => ({
          url: origin,
          signing_secret: 's3cr3t',
          signature_header: 'Connection',
        }),
      ],
    ])('%s', async (_name, credentials) => {
      const server = await start();
      const result = await test(credentials(server.origin));
      expect(result).toEqual({
        success: false,
        code: 'INTEGRATION_INCOMPLETE',
        message: expect.any(String) as string,
      });
      expect(result.message).not.toContain('s3cr3t');
      expect(server.requests()).toEqual([]);
    });

    it('서명 키가 없으면 서명 헤더 이름은 보지 않는다', async () => {
      const server = await start();
      await expect(
        test({ url: server.origin, signature_header: 'X Signature' }),
      ).resolves.toMatchObject({ success: true });
    });
  });
});

describe('testWebhookConnection — 사설망 차단', () => {
  setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: undefined });

  it.each(['127.0.0.1', '10.0.0.1', '169.254.169.254', '[::1]', 'localhost'])(
    '%s 는 요청하지 않고 HTTP_BLOCKED 다',
    async (host) => {
      const send = jest.spyOn(globalThis, 'fetch');
      await expect(
        test({ url: `http://${host}${SECRET_PATH}` }),
      ).resolves.toEqual({
        success: false,
        code: 'HTTP_BLOCKED',
        message: 'Request blocked by SSRF policy.',
      });
      expect(send).not.toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain('s3cr3t');
    },
  );
});
