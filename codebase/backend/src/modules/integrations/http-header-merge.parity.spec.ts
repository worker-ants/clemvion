import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setEnvForEach } from '../../shared/testing/env';
import { IntegrationOps } from '../../nodes/integration/_ops/integration-ops';
import type { HttpOpRequest } from '../../nodes/integration/_ops/integration-ops.types';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
} from './__test-utils__/integrations-service.mock';
import type { Integration } from './entities/integration.entity';
import { testHttpConnection } from './http-connection-tester';

// 이름이 대소문자만 다른 헤더를 실제 fetch 로 보내고 로컬 서버가 받은 값을 본다(CLE-T-J2CN91). fetch 는 그런 헤더를
// `a, b` 한 줄로 이어 보내므로, 통합의 `Authorization` 이 공용 헤더나 노드 헤더의 값과 섞인다.
setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: 'true' });

let server: Server;
let baseUrl: string;
let received: IncomingHttpHeaders[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    received.push(req.headers);
    req.resume();
    res.setHeader('connection', 'close');
    res.end('{}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

beforeEach(() => {
  received = [];
});

type Credentials = Record<string, unknown>;

async function sendByTester(authType: string, credentials: Credentials) {
  const result = await testHttpConnection(authType, {
    base_url: baseUrl,
    ...credentials,
  });
  expect(result.success).toBe(true);
}

async function sendByNode(
  authType: string,
  credentials: Credentials,
  request: Partial<HttpOpRequest> = {},
) {
  const ops = new IntegrationOps({
    integrationsService: asIntegrationsService(makeIntegrationsServiceMock()),
  });
  const result = await ops.run(
    { service: 'http', request: { method: 'GET', url: baseUrl, ...request } },
    { nodeExecutionId: 'ne', workflowId: 'wf', nodeId: 'n', dryRun: 'off' },
    () =>
      Promise.resolve({
        id: 'int-1',
        serviceType: 'http',
        status: 'connected',
        authType,
        credentials: { base_url: baseUrl, ...credentials },
      } as unknown as Integration),
  );
  expect(result.kind).toBe('response');
}

describe.each([
  ['연결 테스트', sendByTester],
  ['HTTP Request 노드', sendByNode],
] as const)('%s — 대소문자만 다른 헤더', (_name, send) => {
  it('공용 헤더의 authorization 대신 자격 증명 헤더 하나만 보낸다', async () => {
    await send('bearer_token', {
      token: 'tok-cred',
      default_headers: { authorization: 'Basic from-default' },
    });

    expect(received).toHaveLength(1);
    expect(received[0].authorization).toBe('Bearer tok-cred');
  });

  it('api_key 의 헤더 이름과 공용 헤더 이름이 대소문자만 다르면 api_key 값만 보낸다', async () => {
    await send('api_key', {
      location: 'header',
      key_name: 'X-Api-Key',
      value: 'key-cred',
      default_headers: { 'x-api-key': 'key-default', 'X-Trace': 't-1' },
    });

    expect(received[0]['x-api-key']).toBe('key-cred');
    expect(received[0]['x-trace']).toBe('t-1');
  });
});

describe('HTTP Request 노드 — 노드가 적은 헤더', () => {
  it('노드 헤더는 공용 헤더를 덮고 자격 증명 헤더에는 진다', async () => {
    await sendByNode(
      'bearer_token',
      {
        token: 'tok-cred',
        default_headers: { Accept: 'text/plain', 'X-Trace': 't-1' },
      },
      {
        headers: { accept: 'application/json', AUTHORIZATION: 'Basic mine' },
      },
    );

    expect(received[0].accept).toBe('application/json');
    expect(received[0]['x-trace']).toBe('t-1');
    expect(received[0].authorization).toBe('Bearer tok-cred');
  });

  it.each([
    ['json', { a: 1 }],
    ['x-www-form-urlencoded', { a: '1' }],
  ] as const)(
    '%s 본문이어도 소문자로 적은 content-type 하나만 보낸다',
    async (bodyType, body) => {
      await sendByNode(
        'none',
        {},
        {
          method: 'POST',
          bodyType,
          body,
          headers: { 'content-type': 'application/vnd.api+json' },
        },
      );

      expect(received[0]['content-type']).toBe('application/vnd.api+json');
    },
  );

  it('form-data 본문은 소문자로 적은 content-type 대신 경계 값이 든 헤더를 보낸다', async () => {
    await sendByNode(
      'none',
      {},
      {
        method: 'POST',
        bodyType: 'form-data',
        body: { a: '1' },
        headers: { 'content-type': 'text/plain' },
      },
    );

    expect(received[0]['content-type']).toMatch(
      /^multipart\/form-data; boundary=/,
    );
  });
});
