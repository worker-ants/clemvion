/**
 * 실행 층 웹훅 대상([CLE-NODE-INT-COMMON-OPS-MSG] 「웹훅」) 단위 테스트. loopback 의 가짜 HTTP 서버로 보낸다.
 */
import type { ServerResponse } from 'node:http';
import { Logger } from '@nestjs/common';
import { SSRF_BLOCKED_CLIENT_MESSAGE } from '../../../common/utils/ssrf/outbound-guard';
import { verifySignatureHeader } from '../../../modules/external-interaction/notification-signature.util';
import type { Integration } from '../../../modules/integrations/entities/integration.entity';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
  type IntegrationsServiceMock,
} from '../../../modules/integrations/__test-utils__/integrations-service.mock';
import { setEnvForEach } from '../../../shared/testing/env';
import {
  PIN_NODE_EXECUTION_ID,
  PIN_NODE_ID,
  PIN_WORKFLOW_ID,
  rows,
} from '../ops-pin/__test-utils__/ops-pin-fixtures';
import {
  type FakeWebhookServer,
  startFakeWebhookServer,
} from './__test-utils__/fake-webhook-server';
import { makeWebhookIntegration } from './__test-utils__/message-integrations';
import { IntegrationOps } from './integration-ops';
import type {
  OpContext,
  OpFailure,
  OpResult,
  WebhookOpTarget,
} from './integration-ops.types';

setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: 'true' });

const CTX: OpContext = {
  nodeExecutionId: PIN_NODE_EXECUTION_ID,
  workflowId: PIN_WORKFLOW_ID,
  nodeId: PIN_NODE_ID,
  dryRun: 'off',
};
const SECRET_PATH = '/hooks/T00-private-path';
const SIGNING_SECRET = 'whsec-test-only';
const BODY = { order_id: '1001', note: '배송 요청' };

let servers: FakeWebhookServer[] = [];

async function hook(
  respond?: (res: ServerResponse) => void,
): Promise<FakeWebhookServer> {
  const server = await startFakeWebhookServer(respond);
  servers.push(server);
  return server;
}

const status =
  (code: number, headers: Record<string, string> = {}, body = 'x') =>
  (res: ServerResponse): void => {
    res.writeHead(code, headers);
    res.end(body);
  };

function makeSubject(): {
  ops: IntegrationOps;
  service: IntegrationsServiceMock;
} {
  const service = makeIntegrationsServiceMock();
  return {
    ops: new IntegrationOps({
      integrationsService: asIntegrationsService(service),
    }),
    service,
  };
}

function send(
  ops: IntegrationOps,
  integration: Integration,
  target: Partial<WebhookOpTarget> = {},
  ctx: Partial<OpContext> = {},
): Promise<OpResult> {
  return ops.run(
    { service: 'webhook', body: BODY, readResponseBody: false, ...target },
    { ...CTX, ...ctx },
    () => Promise.resolve(integration),
  );
}

function asFailure(result: OpResult): OpFailure {
  if (result.kind !== 'failed') {
    throw new Error(`expected a failure, got ${result.kind}`);
  }
  return result;
}

function timeoutReason(): DOMException {
  return new DOMException('signal timed out', 'TimeoutError');
}

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  await Promise.all(servers.map((server) => server.close()));
  servers = [];
  jest.restoreAllMocks();
});

describe('웹훅 대상 — 요청 만들기', () => {
  it('통합의 URL 로 서명한 본문을 한 번 보내고 host 만 기록한다', async () => {
    const server = await hook();
    const { ops, service } = makeSubject();
    const result = await send(
      ops,
      makeWebhookIntegration({
        url: `${server.origin}${SECRET_PATH}?token=abc`,
        method: 'PUT',
        default_headers: { 'X-Shop': 'pin' },
        signing_secret: SIGNING_SECRET,
      }),
      { idempotencyKey: 'key-1' },
    );

    expect(result).toEqual({
      kind: 'response',
      status: 200,
      body: {},
      meta: {},
      durationMs: expect.any(Number),
    });
    expect(server.requests()).toHaveLength(1);
    const [request] = server.requests();
    expect(request).toMatchObject({
      method: 'PUT',
      url: `${SECRET_PATH}?token=abc`,
      rawBody: JSON.stringify(BODY),
      headers: {
        'content-type': 'application/json',
        'idempotency-key': 'key-1',
        'x-shop': 'pin',
      },
    });
    expect(
      verifySignatureHeader(
        request.headers['x-signature'] as string,
        request.rawBody,
        SIGNING_SECRET,
      ),
    ).toEqual({ valid: true });
    expect(rows(service)).toEqual([
      expect.objectContaining({
        status: 'success',
        api: { method: 'PUT', path: new URL(server.origin).host },
      }),
    ]);
  });

  it('서명 키가 없으면 서명 헤더를 싣지 않고 메서드가 없으면 POST 다', async () => {
    const server = await hook();
    const { ops } = makeSubject();
    await send(ops, makeWebhookIntegration({ url: server.origin }));

    const [request] = server.requests();
    expect(request.method).toBe('POST');
    expect(request.headers['x-signature']).toBeUndefined();
    expect(request.headers['idempotency-key']).toBeUndefined();
  });

  it('기본 헤더가 대소문자만 다른 같은 이름이면 실행 층의 값이 덮는다', async () => {
    const server = await hook();
    const { ops } = makeSubject();
    await send(
      ops,
      makeWebhookIntegration({
        url: server.origin,
        default_headers: {
          'content-type': 'text/plain',
          'IDEMPOTENCY-KEY': 'stale',
          'x-hook-sign': 'forged',
        },
        signing_secret: SIGNING_SECRET,
        signature_header: 'X-Hook-Sign',
      }),
      { idempotencyKey: 'key-2' },
    );

    const [request] = server.requests();
    expect(request.headers['content-type']).toBe('application/json');
    expect(request.headers['idempotency-key']).toBe('key-2');
    expect(
      verifySignatureHeader(
        request.headers['x-hook-sign'] as string,
        request.rawBody,
        SIGNING_SECRET,
      ).valid,
    ).toBe(true);
  });

  it.each<[string, Record<string, unknown>]>([
    ['url 이 없음', { url: undefined }],
    ['url 이 http(s) 가 아님', { url: 'ftp://hooks.example.com/x' }],
    ['url 을 읽을 수 없음', { url: 'hooks.example.com' }],
    ['url 에 사용자 정보가 있음', { url: 'https://u:pw@hooks.example.com/x' }],
    ['메서드가 목록에 없음', { method: 'GET' }],
    [
      '서명 헤더가 Content-Type',
      { signing_secret: SIGNING_SECRET, signature_header: 'content-type' },
    ],
    [
      '서명 헤더가 Idempotency-Key',
      { signing_secret: SIGNING_SECRET, signature_header: 'Idempotency-Key' },
    ],
    [
      '서명 헤더 이름에 쓸 수 없는 문자',
      { signing_secret: SIGNING_SECRET, signature_header: 'X Sign' },
    ],
    ['기본 헤더 값에 쓸 수 없는 문자', { default_headers: { 'X-A': '한' } }],
    [
      '기본 헤더 값에 제어 문자',
      { default_headers: { 'X-A': 'hdr-secret\u0001' } },
    ],
    [
      'fetch 가 거절하는 기본 헤더 이름',
      { default_headers: { 'Transfer-Encoding': 'hdr-secret' } },
    ],
    [
      'fetch 가 거절하는 서명 헤더 이름',
      { signing_secret: SIGNING_SECRET, signature_header: 'Upgrade' },
    ],
    [
      'Content-Length 가 본문 길이와 다름',
      { default_headers: { 'Content-Length': '1' } },
    ],
  ])('%s 이면 INTEGRATION_INCOMPLETE 이고 보내지 않는다', async (_l, patch) => {
    const server = await hook();
    const { ops } = makeSubject();
    const result = asFailure(
      await send(ops, makeWebhookIntegration({ url: server.origin, ...patch })),
    );

    expect(result).toMatchObject({
      code: 'INTEGRATION_INCOMPLETE',
      requestSent: false,
    });
    expect(server.requests()).toHaveLength(0);
    expect(JSON.stringify(result)).not.toContain('pw@');
    expect(JSON.stringify(result)).not.toContain('hdr-secret');
    expect(JSON.stringify(result)).not.toContain(SIGNING_SECRET);
  });

  it('보낼 수 있는 기본 헤더는 적은 그대로 나간다', async () => {
    const server = await hook();
    const { ops } = makeSubject();
    const length = String(Buffer.byteLength(JSON.stringify(BODY)));
    const result = await send(
      ops,
      makeWebhookIntegration({
        url: server.origin,
        default_headers: {
          Authorization: 'Bearer abc',
          'X-Latin': 'caf\u00e9',
          'X-Tab': 'a\tb',
          'X-Newline': 'abc\r\n',
          Connection: 'close',
          'Content-Length': length,
        },
      }),
    );

    expect(result).toMatchObject({ kind: 'response', status: 200 });
    expect(server.requests()[0].headers).toMatchObject({
      authorization: 'Bearer abc',
      'x-latin': 'caf\u00e9',
      'x-tab': 'a\tb',
      'x-newline': 'abc',
      connection: 'close',
      'content-length': length,
    });
  });

  it('dry-run 은 보내지 않고 본문 앞부분만 싣는다', async () => {
    const { ops } = makeSubject();
    const acquire = jest.fn();
    const result = await ops.run(
      {
        service: 'webhook',
        body: { text: 'a'.repeat(500) },
        readResponseBody: true,
      },
      { ...CTX, dryRun: 'writes' },
      acquire,
    );

    expect(result).toEqual({
      kind: 'mocked',
      wouldHaveCalled: {
        bodyPreview: JSON.stringify({ text: 'a'.repeat(500) }).slice(0, 200),
      },
    });
    expect(acquire).not.toHaveBeenCalled();
  });
});

describe('웹훅 대상 — 응답', () => {
  it('readResponseBody 면 2xx 본문을 글자로 돌려준다', async () => {
    const server = await hook(status(201, {}, '{"id":7}'));
    const { ops } = makeSubject();
    await expect(
      send(ops, makeWebhookIntegration({ url: server.origin }), {
        readResponseBody: true,
      }),
    ).resolves.toMatchObject({ status: 201, body: '{"id":7}' });
  });

  it('readResponseBody 가 아니면 끝나지 않는 본문도 기다리지 않는다', async () => {
    const server = await hook((res) => {
      res.writeHead(200);
      res.write('never ends');
    });
    const { ops } = makeSubject();
    await expect(
      send(ops, makeWebhookIntegration({ url: server.origin })),
    ).resolves.toMatchObject({ kind: 'response', status: 200, body: {} });
  });

  it('리다이렉트를 따라가지 않는다', async () => {
    const target = await hook();
    const server = await hook(status(307, { location: target.origin }));
    const { ops } = makeSubject();
    const result = asFailure(
      await send(ops, makeWebhookIntegration({ url: server.origin })),
    );

    expect(result).toMatchObject({
      code: 'HTTP_4XX',
      status: 307,
      requestSent: true,
    });
    expect(target.requests()).toHaveLength(0);
  });

  it('5xx 는 다시 보내지 않고 URL 경로를 결과와 기록에 싣지 않는다', async () => {
    const server = await hook(status(503, {}, 'internal detail'));
    const { ops, service } = makeSubject();
    const result = asFailure(
      await send(
        ops,
        makeWebhookIntegration({ url: `${server.origin}${SECRET_PATH}` }),
      ),
    );

    expect(result).toMatchObject({
      code: 'HTTP_5XX',
      status: 503,
      requestSent: true,
      details: { url: server.origin, method: 'POST', statusCode: 503 },
    });
    expect(result.response).toBeUndefined();
    expect(server.requests()).toHaveLength(1);
    expect(JSON.stringify([result, rows(service)])).not.toContain(SECRET_PATH);
  });

  it('429 는 다시 보내지 않고 Retry-After 를 밀리초로 싣는다', async () => {
    const server = await hook(status(429, { 'retry-after': '3' }));
    const { ops } = makeSubject();
    expect(
      asFailure(
        await send(ops, makeWebhookIntegration({ url: server.origin })),
      ),
    ).toMatchObject({ code: 'HTTP_4XX', status: 429, retryAfterMs: 3000 });
    expect(server.requests()).toHaveLength(1);
  });

  it('응답 없이 끊기면 결과를 모르고 다시 보내지 않는다', async () => {
    const server = await hook((res) => res.destroy());
    const { ops } = makeSubject();
    const result = asFailure(
      await send(ops, makeWebhookIntegration({ url: server.origin })),
    );

    expect(result).toMatchObject({
      code: 'HTTP_TRANSPORT_FAILED',
      requestSent: true,
    });
    expect(result.status).toBeUndefined();
    expect(server.requests()).toHaveLength(1);
  });

  it('2xx 헤더를 받은 뒤 본문이 끊겨도 나간 것으로 보고 다시 보내지 않는다', async () => {
    const server = await hook((res) => {
      res.writeHead(200, { 'content-length': '100' });
      res.write('{"id":', () => res.destroy());
    });
    const { ops } = makeSubject();
    const result = asFailure(
      await send(ops, makeWebhookIntegration({ url: server.origin }), {
        readResponseBody: true,
      }),
    );

    expect(result).toMatchObject({
      code: 'HTTP_TRANSPORT_FAILED',
      requestSent: true,
    });
    expect(server.requests()).toHaveLength(1);
  });
});

describe('웹훅 대상 — 차단과 시한', () => {
  it('사설 주소는 HTTP_BLOCKED 이고 보내지 않는다', async () => {
    delete process.env.ALLOW_PRIVATE_HOST_TARGETS;
    const server = await hook();
    const { ops } = makeSubject();
    expect(
      asFailure(
        await send(ops, makeWebhookIntegration({ url: server.origin })),
      ),
    ).toMatchObject({
      code: 'HTTP_BLOCKED',
      message: SSRF_BLOCKED_CLIENT_MESSAGE,
      requestSent: false,
    });
    expect(server.requests()).toHaveLength(0);
  });

  it('보낸 뒤 시한이 지나면 timedOut 이고 다시 보내지 않는다', async () => {
    const caller = new AbortController();
    const server = await hook(() => caller.abort(timeoutReason()));
    const { ops } = makeSubject();
    expect(
      asFailure(
        await send(
          ops,
          makeWebhookIntegration({ url: server.origin }),
          {},
          { signal: caller.signal },
        ),
      ),
    ).toMatchObject({
      code: 'HTTP_TRANSPORT_FAILED',
      message: 'Webhook call stopped by the caller deadline',
      requestSent: true,
      timedOut: true,
    });
    expect(server.requests()).toHaveLength(1);
  });

  it('보내기 전에 시한이 지났으면 보내지 않고 행도 남기지 않는다', async () => {
    const caller = new AbortController();
    caller.abort(timeoutReason());
    const server = await hook();
    const { ops, service } = makeSubject();
    expect(
      asFailure(
        await send(
          ops,
          makeWebhookIntegration({ url: server.origin }),
          {},
          { signal: caller.signal },
        ),
      ),
    ).toMatchObject({ requestSent: false, timedOut: true });
    expect(server.requests()).toHaveLength(0);
    expect(rows(service)).toEqual([]);
  });

  it('취소는 다시 던진다', async () => {
    const caller = new AbortController();
    const server = await hook(() => caller.abort());
    const { ops, service } = makeSubject();
    await expect(
      send(
        ops,
        makeWebhookIntegration({ url: server.origin }),
        {},
        { signal: caller.signal },
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(rows(service)).toEqual([]);
  });

  it('유형이 다른 통합은 보내지 않는다', async () => {
    const server = await hook();
    const { ops } = makeSubject();
    expect(
      asFailure(
        await send(
          ops,
          makeWebhookIntegration(
            { url: server.origin },
            { serviceType: 'http' },
          ),
        ),
      ),
    ).toMatchObject({ code: 'INTEGRATION_TYPE_MISMATCH', requestSent: false });
    expect(server.requests()).toHaveLength(0);
  });
});
