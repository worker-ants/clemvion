/**
 * 동작 고정 — HTTP Request 노드의 통합 인증 경로.
 *
 * [CLE-NODE-INT-COMMON-OPS] 「옮기는 순서」 1단계다. 통합 얻기, 요청 조립(자격 증명 헤더 · query · base_url · 본문),
 * 활동 로그 행, 응답 상태 · 전송 오류 · SSRF 판정에서 에러 코드로 가는 표, 노드 출력을 지금 값으로 고정한다.
 * 실행 층 추출(CLE-T-XA1MZ5) 뒤에도 기대값을 바꾸지 않는다. 생성자가 바뀌면 `makeSubject` 만 고친다.
 *
 * 실제 외부 호출은 없다. `fetch` 와 DNS 조회는 가짜다. SSRF 가드는 실물을 쓰고, 가드 자체가 고장 난 경우만
 * `assertSafeOutboundUrl` 을 감싼 jest.fn 으로 한 번 주입한다.
 */
import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { Logger } from '@nestjs/common';
import { HttpRequestHandler } from '../http-request/http-request.handler';
import { IntegrationError } from '../_base/integration-handler-base';
import {
  SSRF_BLOCKED_CLIENT_MESSAGE,
  SSRF_GUARD_FAILED_CLIENT_MESSAGE,
  SsrfBlockedError,
  assertSafeOutboundUrl,
} from '../../../common/utils/ssrf/outbound-guard';
import type { Integration } from '../../../modules/integrations/entities/integration.entity';
import type {
  ExecutionContext,
  NodeHandlerOutput,
} from '../../core/node-handler.interface';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
  type IntegrationsServiceMock,
} from '../../../modules/integrations/__test-utils__/integrations-service.mock';
import { setEnvForEach } from '../../../shared/testing/env';
import {
  HTTP_PIN_INTEGRATION_ID,
  PINNED_NOW,
  PIN_NODE_EXECUTION_ID,
  PIN_NODE_ID,
  PIN_WORKFLOW_ID,
  PIN_WORKSPACE_ID,
  flushMicrotasks,
  SERVER_ABORT_KINDS,
  makeAbortError,
  makeServerAbortReason,
  makeDryRunContext,
  makeHttpIntegration,
  makeNodeContext,
  errorOf,
  failedRow as pinFailedRow,
  rows,
} from './__test-utils__/ops-pin-fixtures';

jest.mock('../../../common/utils/ssrf/outbound-guard', () => {
  const actual = jest.requireActual(
    '../../../common/utils/ssrf/outbound-guard',
  );
  return {
    ...actual,
    assertSafeOutboundUrl: jest.fn(actual.assertSafeOutboundUrl),
  };
});

jest.mock('node:dns/promises', () => ({
  lookup: jest.fn(),
}));
const mockedLookup = lookup as unknown as jest.MockedFunction<
  (hostname: string, options: { all: true }) => Promise<LookupAddress[]>
>;
const PUBLIC_ADDRESS: LookupAddress = { address: '93.184.216.34', family: 4 };

// 차단 판정은 가드가 켜진 상태를 가정한다.
setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: undefined });

interface Subject {
  handler: HttpRequestHandler;
  service: IntegrationsServiceMock;
  integration: Integration;
}

function makeSubject(integration = makeHttpIntegration()): Subject {
  const service = makeIntegrationsServiceMock();
  service.getForExecution.mockResolvedValue(integration);
  const handler = new HttpRequestHandler(asIntegrationsService(service));
  return { handler, service, integration };
}

/** `rawConfig` 를 config 와 같게 둔다(리터럴 참조). 엔진이 노드를 부르는 모양이다. */
async function run(
  subject: Subject,
  config: Record<string, unknown>,
  context: ExecutionContext = makeNodeContext(),
): Promise<NodeHandlerOutput> {
  return subject.handler.execute(undefined, config, {
    ...context,
    rawConfig: context.rawConfig ?? Object.freeze({ ...config }),
  });
}

const GET_ITEMS = {
  method: 'GET',
  url: 'https://api.example.com/items',
  authentication: 'integration',
  integrationId: HTTP_PIN_INTEGRATION_ID,
  queryParams: [{ key: 'page', value: '2' }],
};

const ITEMS_URL = 'https://api.example.com/items?page=2';
const ITEMS_API = { method: 'GET', path: 'api.example.com/items' };

function jsonResponse(
  status: number,
  statusText: string,
  body: unknown = { ok: true },
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    statusText,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

let fetchMock: jest.SpiedFunction<typeof fetch>;

function fetchInit(index = 0): RequestInit {
  return fetchMock.mock.calls[index][1] as RequestInit;
}

function failedRow(
  code: string,
  message: string,
  api: { method: string; path: string } = ITEMS_API,
) {
  return pinFailedRow(code, message, api);
}

beforeEach(() => {
  mockedLookup.mockReset();
  mockedLookup.mockResolvedValue([PUBLIC_ADDRESS]);
  fetchMock = jest
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => jsonResponse(200, 'OK'));
  jest.spyOn(Date, 'now').mockReturnValue(PINNED_NOW);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('동작 고정: HTTP Request 노드 요청 조립', () => {
  it('자격 증명 헤더가 같은 이름의 사용자 헤더를 덮고, query 를 붙이고, JSON 본문에 Content-Type 을 넣고, 리다이렉트는 손으로 따른다', async () => {
    const subject = makeSubject();
    await run(subject, {
      ...GET_ITEMS,
      method: 'POST',
      headers: [
        { key: 'X-Pin-Key', value: 'user-supplied' },
        { key: 'X-Trace', value: 't1' },
      ],
      body: { a: 1 },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(ITEMS_URL);
    const init = fetchInit();
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({
      'X-Pin-Key': 'pin-secret-value',
      'X-Trace': 't1',
      'Content-Type': 'application/json',
    });
    expect(init.body).toBe('{"a":1}');
    expect(init.redirect).toBe('manual');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('GET 은 본문을 싣지 않는다', async () => {
    const subject = makeSubject();
    await run(subject, { ...GET_ITEMS, body: { a: 1 } });

    expect(fetchInit().body).toBeUndefined();
    expect(fetchInit().headers).toEqual({ 'X-Pin-Key': 'pin-secret-value' });
  });

  it('API 키 query 는 사용자 query 뒤에 붙고, base_url 은 상대 경로 앞에 붙고, default_headers 는 사용자 헤더 밑에 깔린다', async () => {
    const subject = makeSubject(
      makeHttpIntegration({
        credentials: {
          location: 'query',
          key_name: 'pin_key',
          value: 'pin-secret-value',
          base_url: 'https://api.example.com/v1/',
          default_headers: { Accept: 'application/json', 'X-Trace': 'd' },
        },
      }),
    );
    await run(subject, {
      ...GET_ITEMS,
      url: '/items',
      headers: [{ key: 'X-Trace', value: 'u' }],
    });

    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://api.example.com/v1/items?page=2&pin_key=pin-secret-value',
    );
    expect(fetchInit().headers).toEqual({
      Accept: 'application/json',
      'X-Trace': 'u',
    });
    expect(rows(subject.service)).toEqual([
      {
        nodeExecutionId: PIN_NODE_EXECUTION_ID,
        workflowId: PIN_WORKFLOW_ID,
        status: 'success',
        durationMs: 0,
        error: null,
        api: { method: 'GET', path: 'api.example.com/v1/items' },
      },
    ]);
  });

  it('노드 취소 신호는 요청 신호로 이어진다. 취소로 끊긴 요청은 다시 던지고 활동 로그를 남기지 않는다', async () => {
    const subject = makeSubject();
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () =>
            reject(makeAbortError()),
          );
        }),
    );
    const upstream = new AbortController();
    const pending = run(
      subject,
      GET_ITEMS,
      makeNodeContext({ abortSignal: upstream.signal }),
    );
    await flushMicrotasks();
    expect(fetchInit().signal).not.toBe(upstream.signal);
    upstream.abort();

    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(subject.service.logUsage).not.toHaveBeenCalled();
  });

  it.each(SERVER_ABORT_KINDS)(
    '서버 쪽 중단(%s)으로 끊긴 요청도 다시 던지고 활동 로그를 남기지 않는다',
    async (kind) => {
      const subject = makeSubject();
      const upstream = new AbortController();
      fetchMock.mockImplementation(() => {
        upstream.abort(makeServerAbortReason(kind));
        return Promise.reject(makeAbortError());
      });
      await expect(
        run(
          subject,
          GET_ITEMS,
          makeNodeContext({ abortSignal: upstream.signal }),
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(subject.service.logUsage).not.toHaveBeenCalled();
    },
  );
});

describe('동작 고정: HTTP Request 노드 통합 얻기', () => {
  it('리터럴 통합 id 는 노드 id 와 함께 조회하고 표현식이 아니라고 알린다', async () => {
    const subject = makeSubject();
    await run(subject, GET_ITEMS);

    expect(subject.service.getForExecution).toHaveBeenCalledTimes(1);
    expect(subject.service.getForExecution).toHaveBeenCalledWith(
      HTTP_PIN_INTEGRATION_ID,
      PIN_WORKSPACE_ID,
      { nodeId: PIN_NODE_ID, fromExpression: false },
    );
  });

  it('표현식으로 고른 통합 id 는 fromExpression 을 켜서 조회한다', async () => {
    const subject = makeSubject();
    await run(
      subject,
      GET_ITEMS,
      makeNodeContext({
        rawConfig: Object.freeze({
          ...GET_ITEMS,
          integrationId: '{{ $vars.integration }}',
        }),
      }),
    );

    expect(subject.service.getForExecution).toHaveBeenCalledWith(
      HTTP_PIN_INTEGRATION_ID,
      PIN_WORKSPACE_ID,
      { nodeId: PIN_NODE_ID, fromExpression: true },
    );
  });

  it.each(['none', 'custom'])(
    '인증이 %s 면 통합을 조회하지 않고 활동 로그도 남기지 않는다',
    async (authentication) => {
      const subject = makeSubject();
      fetchMock.mockImplementation(async () =>
        jsonResponse(500, 'Server Error'),
      );
      const out = await run(subject, { ...GET_ITEMS, authentication });

      expect(out.port).toBe('error');
      expect(subject.service.getForExecution).not.toHaveBeenCalled();
      expect(subject.service.logUsage).not.toHaveBeenCalled();
      expect(fetchInit().headers).toEqual({});
    },
  );
});

describe('동작 고정: HTTP Request 노드 활동 로그 행', () => {
  it('성공한 요청은 얻은 통합으로 success 행 하나를 남긴다. api 는 query 를 뺀 host+path 다', async () => {
    const subject = makeSubject();
    await run(subject, GET_ITEMS);

    expect(subject.service.logUsage).toHaveBeenCalledTimes(1);
    expect(subject.service.logUsage.mock.calls[0][0]).toBe(subject.integration);
    expect(rows(subject.service)).toEqual([
      {
        nodeExecutionId: PIN_NODE_EXECUTION_ID,
        workflowId: PIN_WORKFLOW_ID,
        status: 'success',
        durationMs: 0,
        error: null,
        api: ITEMS_API,
      },
    ]);
  });

  it.each([
    [404, 'Not Found'],
    [500, 'Internal Server Error'],
  ])(
    'HTTP %i 응답은 HTTP_<상태> 코드와 statusText 로 failed 행을 남긴다',
    async (status, statusText) => {
      const subject = makeSubject();
      fetchMock.mockImplementation(async () =>
        jsonResponse(status, statusText, { error: 'x' }),
      );
      await run(subject, GET_ITEMS);

      expect(rows(subject.service)).toEqual([
        failedRow(`HTTP_${status}`, statusText),
      ]);
    },
  );

  it('전송 오류는 HTTP_TRANSPORT_FAILED 행을 남긴다', async () => {
    const subject = makeSubject();
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    await run(subject, GET_ITEMS);

    expect(rows(subject.service)).toEqual([
      failedRow('HTTP_TRANSPORT_FAILED', 'fetch failed'),
    ]);
  });

  it('노드 자체 타임아웃(노드 취소 신호 없이 끊긴 요청)은 전송 오류로 기록한다', async () => {
    const subject = makeSubject();
    fetchMock.mockRejectedValue(makeAbortError());
    const out = await run(subject, GET_ITEMS);

    expect(errorOf(out).code).toBe('HTTP_TRANSPORT_FAILED');
    expect(rows(subject.service)).toEqual([
      failedRow('HTTP_TRANSPORT_FAILED', 'This operation was aborted'),
    ]);
  });

  it.each([
    [
      '유형이 다른 통합',
      { serviceType: 'cafe24' },
      'INTEGRATION_TYPE_MISMATCH',
      'Integration httppin000000001 is type "cafe24", not "http"',
    ],
    [
      '연결되지 않은 통합',
      { status: 'error', statusReason: 'token_revoked' },
      'INTEGRATION_NOT_CONNECTED',
      'Integration "Pin HTTP" is error (token_revoked)',
    ],
    [
      '자격 증명이 빠진 통합',
      { credentials: { location: 'header', key_name: 'X-Pin-Key' } },
      'INTEGRATION_INCOMPLETE',
      'HTTP integration (api_key) is missing location/key_name/value',
    ],
  ] as const)(
    '통합을 얻은 뒤 실패(%s)는 요청 전 URL 로 failed 행을 남기고 요청하지 않는다',
    async (_label, overrides, code, message) => {
      const subject = makeSubject(
        makeHttpIntegration(overrides as Partial<Integration>),
      );
      const out = await run(subject, GET_ITEMS);

      expect(errorOf(out).code).toBe(code);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(rows(subject.service)).toEqual([failedRow(code, message)]);
    },
  );

  it('지원하지 않는 인증 방식의 통합도 failed 행을 남긴다', async () => {
    const subject = makeSubject(makeHttpIntegration({ authType: 'oauth2' }));
    const out = await run(subject, GET_ITEMS);

    expect(errorOf(out).code).toBe('INTEGRATION_AUTH_UNSUPPORTED');
    expect(rows(subject.service)).toEqual([
      failedRow('INTEGRATION_AUTH_UNSUPPORTED', errorOf(out).message),
    ]);
  });

  it.each([
    [
      '사설 IP 리터럴',
      'http://127.0.0.1/admin',
      [PUBLIC_ADDRESS],
      '127.0.0.1/admin',
    ],
    [
      '사설 주소로 풀리는 호스트',
      'https://internal.example.com/admin',
      [{ address: '10.0.0.5', family: 4 }],
      'internal.example.com/admin',
    ],
  ] as const)(
    'SSRF 차단(%s)은 HTTP_BLOCKED 와 일반화한 문구로 행을 남기고 요청하지 않는다',
    async (_label, url, addresses, path) => {
      const subject = makeSubject();
      mockedLookup.mockResolvedValue([...addresses]);
      const out = await run(subject, { ...GET_ITEMS, url });

      expect(errorOf(out).code).toBe('HTTP_BLOCKED');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(rows(subject.service)).toEqual([
        failedRow('HTTP_BLOCKED', SSRF_BLOCKED_CLIENT_MESSAGE, {
          method: 'GET',
          path,
        }),
      ]);
    },
  );

  it('SSRF 가드 자체가 실패하면 INTEGRATION_CALL_FAILED 와 고정 문구로 행을 남긴다', async () => {
    const subject = makeSubject();
    jest.mocked(assertSafeOutboundUrl).mockImplementationOnce(() => {
      throw new Error('guard exploded at 10.1.2.3');
    });
    const out = await run(subject, GET_ITEMS);

    expect(errorOf(out)).toEqual({
      code: 'INTEGRATION_CALL_FAILED',
      message: SSRF_GUARD_FAILED_CLIENT_MESSAGE,
      details: { url: ITEMS_URL, method: 'GET' },
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rows(subject.service)).toEqual([
      failedRow('INTEGRATION_CALL_FAILED', SSRF_GUARD_FAILED_CLIENT_MESSAGE),
    ]);
  });

  it('사설 주소로 가는 리다이렉트는 따라가지 않고 HTTP_BLOCKED 행을 남긴다', async () => {
    const subject = makeSubject();
    fetchMock.mockImplementation(
      async () =>
        new Response(null, {
          status: 302,
          statusText: 'Found',
          headers: { location: 'http://127.0.0.1/secret' },
        }),
    );
    const out = await run(subject, GET_ITEMS);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(errorOf(out).code).toBe('HTTP_BLOCKED');
    expect(rows(subject.service)).toEqual([
      failedRow('HTTP_BLOCKED', SSRF_BLOCKED_CLIENT_MESSAGE),
    ]);
  });

  it('공개 주소로 가는 리다이렉트는 따라가 두 번째 fetch 를 하고 최종 응답을 낸다', async () => {
    const subject = makeSubject();
    fetchMock
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          statusText: 'Found',
          headers: { location: '/moved?x=1' },
        }),
      )
      .mockResolvedValueOnce(jsonResponse(200, 'OK', { moved: true }));
    const out = await run(subject, GET_ITEMS);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://api.example.com/moved?x=1',
    );
    expect(fetchInit(1).redirect).toBe('manual');
    expect(out.port).toBe('success');
    expect((out.output as { response: unknown }).response).toEqual({
      moved: true,
    });
  });

  it('리다이렉트가 5홉을 넘으면 따라가기를 멈추고 HTTP_BLOCKED 행을 남긴다', async () => {
    const subject = makeSubject();
    fetchMock.mockImplementation(
      async () =>
        new Response(null, {
          status: 302,
          statusText: 'Found',
          headers: { location: '/again' },
        }),
    );
    const out = await run(subject, GET_ITEMS);

    // 첫 요청 1회 + 따라간 5홉. 여섯 번째 3xx 에서 멈춘다.
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(errorOf(out).code).toBe('HTTP_BLOCKED');
    expect(rows(subject.service)).toEqual([
      failedRow('HTTP_BLOCKED', SSRF_BLOCKED_CLIENT_MESSAGE),
    ]);
  });

  it('출처가 다른 곳으로 리다이렉트하면 자격 증명 헤더를 빼고 따라간다', async () => {
    const subject = makeSubject();
    fetchMock
      .mockResolvedValueOnce(
        new Response(null, {
          status: 302,
          statusText: 'Found',
          headers: { location: 'https://other.example.org/landing' },
        }),
      )
      .mockResolvedValueOnce(jsonResponse(200, 'OK'));
    await run(subject, {
      ...GET_ITEMS,
      headers: [{ key: 'X-Trace', value: 't1' }],
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchInit(0).headers).toMatchObject({
      'X-Pin-Key': 'pin-secret-value',
      'X-Trace': 't1',
    });
    const second = fetchInit(1).headers as Record<string, string>;
    expect(second['X-Pin-Key']).toBeUndefined();
    expect(second['X-Trace']).toBe('t1');
  });

  it('호출에 걸린 시간(Date.now 차)을 durationMs 로 기록한다', async () => {
    const subject = makeSubject();
    let now = PINNED_NOW;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    fetchMock.mockImplementation(async () => {
      now += 250;
      return jsonResponse(200, 'OK');
    });
    const out = await run(subject, GET_ITEMS);

    expect(out.meta).toEqual({ statusCode: 200, durationMs: 250 });
  });

  it('노드 timeout 이 지나면 요청을 끊고 걸린 시간을 durationMs 로 기록한다', async () => {
    const subject = makeSubject();
    let now = PINNED_NOW;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    fetchMock.mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          (init as RequestInit).signal?.addEventListener('abort', () => {
            now += 80;
            reject(makeAbortError());
          });
        }),
    );
    const out = await run(subject, { ...GET_ITEMS, timeout: 50 });

    expect(errorOf(out).code).toBe('HTTP_TRANSPORT_FAILED');
    expect(
      (rows(subject.service)[0] as { durationMs: number }).durationMs,
    ).toBe(80);
  });

  it('연결할 때 막힌 요청(cause 에 SSRF 판정)도 HTTP_BLOCKED 행을 남긴다', async () => {
    const subject = makeSubject();
    fetchMock.mockRejectedValue(
      new TypeError('fetch failed', {
        cause: new SsrfBlockedError('resolved to 10.0.0.5 at connect time'),
      }),
    );
    const out = await run(subject, GET_ITEMS);

    expect(errorOf(out).code).toBe('HTTP_BLOCKED');
    expect(rows(subject.service)).toEqual([
      failedRow('HTTP_BLOCKED', SSRF_BLOCKED_CLIENT_MESSAGE),
    ]);
  });

  it('워크스페이스가 없으면 통합을 조회하지 않고 행도 남기지 않는다', async () => {
    const subject = makeSubject();
    const out = await run(
      subject,
      GET_ITEMS,
      makeNodeContext({ variables: {} }),
    );

    expect(errorOf(out).code).toBe('INTEGRATION_SERVICE_UNAVAILABLE');
    expect(subject.service.getForExecution).not.toHaveBeenCalled();
    expect(subject.service.logUsage).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [
      '통합 에러',
      new IntegrationError('INTEGRATION_NOT_FOUND', 'Integration not found'),
      'INTEGRATION_NOT_FOUND',
    ],
    ['분류되지 않은 에러', new Error('db down'), 'INTEGRATION_CALL_FAILED'],
  ] as const)(
    '통합 조회가 거절되면(%s) 행을 남기지 않는다',
    async (_label, rejection, code) => {
      const subject = makeSubject();
      subject.service.getForExecution.mockRejectedValue(rejection);
      const out = await run(subject, GET_ITEMS);

      expect(errorOf(out).code).toBe(code);
      expect(subject.service.logUsage).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('통합 서비스가 없으면 INTEGRATION_SERVICE_UNAVAILABLE 로 끝나고 요청하지 않는다', async () => {
    const handler = new HttpRequestHandler();
    const out = await handler.execute(undefined, GET_ITEMS, {
      ...makeNodeContext(),
      rawConfig: Object.freeze({ ...GET_ITEMS }),
    });

    expect(out).toEqual({
      config: GET_ITEMS,
      output: {
        requestBodyType: 'json',
        error: {
          code: 'INTEGRATION_SERVICE_UNAVAILABLE',
          message:
            'Integration-based authentication is not available in this environment',
          details: { url: 'https://api.example.com/items', method: 'GET' },
        },
      },
      meta: { statusCode: 0, durationMs: 0 },
      port: 'error',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('dry-run 응답은 통합을 얻지만 행을 남기지 않는다', async () => {
    const subject = makeSubject();
    await run(subject, GET_ITEMS, makeDryRunContext());

    expect(subject.service.getForExecution).toHaveBeenCalledTimes(1);
    expect(subject.service.logUsage).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('nodeExecutionId 가 없으면 행을 남기지 않는다', async () => {
    const subject = makeSubject();
    const out = await run(
      subject,
      GET_ITEMS,
      makeNodeContext({ nodeExecutionId: undefined }),
    );

    expect(out.port).toBe('success');
    expect(subject.service.logUsage).not.toHaveBeenCalled();
  });

  it.each([
    ['성공', async () => jsonResponse(200, 'OK'), 'success'],
    [
      '전송 오류',
      async () => {
        throw new TypeError('fetch failed');
      },
      'error',
    ],
  ] as const)(
    '활동 로그 기록이 실패해도(%s) 노드 결과는 그대로다',
    async (_label, impl, port) => {
      const subject = makeSubject();
      subject.service.logUsage.mockRejectedValue(new Error('db down'));
      fetchMock.mockImplementation(impl);
      const out = await run(subject, GET_ITEMS);

      expect(out.port).toBe(port);
      expect(subject.service.logUsage).toHaveBeenCalledTimes(1);
    },
  );
});

describe('동작 고정: HTTP Request 노드 응답 상태 → 에러 코드', () => {
  it.each([
    [200, 'OK'],
    [201, 'Created'],
  ])('HTTP %i 은 success 포트다', async (status, statusText) => {
    const subject = makeSubject();
    fetchMock.mockImplementation(async () => jsonResponse(status, statusText));
    const out = await run(subject, GET_ITEMS);

    expect(out.port).toBe('success');
    expect(out.meta).toEqual({ statusCode: status, durationMs: 0 });
  });

  it.each([
    [302, 'Found', 'HTTP_4XX'],
    [400, 'Bad Request', 'HTTP_4XX'],
    [401, 'Unauthorized', 'HTTP_4XX'],
    [403, 'Forbidden', 'HTTP_4XX'],
    [404, 'Not Found', 'HTTP_4XX'],
    [409, 'Conflict', 'HTTP_4XX'],
    [422, 'Unprocessable Entity', 'HTTP_4XX'],
    [429, 'Too Many Requests', 'HTTP_4XX'],
    [500, 'Internal Server Error', 'HTTP_5XX'],
    [502, 'Bad Gateway', 'HTTP_5XX'],
    [503, 'Service Unavailable', 'HTTP_5XX'],
  ])(
    'HTTP %i 는 error 포트의 %s · %s 다(Location 없는 3xx 는 따라가지 않는다)',
    async (status, statusText, code) => {
      const subject = makeSubject();
      fetchMock.mockImplementation(async () =>
        jsonResponse(status, statusText, { error: 'x' }),
      );
      const out = await run(subject, GET_ITEMS);

      expect(out.port).toBe('error');
      expect(errorOf(out)).toEqual({
        code,
        message: `HTTP ${status} ${statusText}`,
        details: {
          statusCode: status,
          statusText,
          url: ITEMS_URL,
          method: 'GET',
        },
      });
      expect(rows(subject.service)).toEqual([
        failedRow(`HTTP_${status}`, statusText),
      ]);
    },
  );
});

describe('동작 고정: HTTP Request 노드 출력', () => {
  it('성공 출력', async () => {
    const subject = makeSubject();
    fetchMock.mockImplementation(async () =>
      jsonResponse(
        200,
        'OK',
        { items: [1, 2] },
        {
          'x-request-id': 'r1',
          'set-cookie': 'sid=secret',
        },
      ),
    );
    const config = {
      ...GET_ITEMS,
      method: 'POST',
      body: { a: 1 },
      timeout: 5000,
    };
    const out = await run(subject, config);

    expect(out).toEqual({
      config,
      output: {
        response: { items: [1, 2] },
        requestBody: { a: 1 },
        requestBodyType: 'json',
        responseHeaders: {
          'content-type': 'application/json',
          'set-cookie': '[REDACTED]',
          'x-request-id': 'r1',
        },
      },
      meta: { statusCode: 200, durationMs: 0 },
      port: 'success',
    });
  });

  it('JSON 으로 읽을 수 없는 본문은 null 이고, text 응답은 문자열이다', async () => {
    const subject = makeSubject();
    fetchMock.mockImplementation(
      async () => new Response('plain', { status: 200, statusText: 'OK' }),
    );
    const asJson = await run(subject, GET_ITEMS);
    fetchMock.mockImplementation(
      async () => new Response('plain', { status: 200, statusText: 'OK' }),
    );
    const asText = await run(subject, { ...GET_ITEMS, responseType: 'text' });

    expect((asJson.output as { response: unknown }).response).toBeNull();
    expect((asText.output as { response: unknown }).response).toBe('plain');
  });

  it('비 2xx 출력은 응답 본문 · 헤더와 에러를 함께 싣는다', async () => {
    const subject = makeSubject();
    fetchMock.mockImplementation(async () =>
      jsonResponse(404, 'Not Found', { error: 'missing' }),
    );
    const out = await run(subject, GET_ITEMS);

    expect(out).toEqual({
      config: GET_ITEMS,
      output: {
        response: { error: 'missing' },
        requestBodyType: 'json',
        responseHeaders: { 'content-type': 'application/json' },
        error: {
          code: 'HTTP_4XX',
          message: 'HTTP 404 Not Found',
          details: {
            statusCode: 404,
            statusText: 'Not Found',
            url: ITEMS_URL,
            method: 'GET',
          },
        },
      },
      meta: { statusCode: 404, durationMs: 0 },
      port: 'error',
    });
  });

  it('전송 오류 출력에는 응답 필드가 없다', async () => {
    const subject = makeSubject();
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));
    const out = await run(subject, GET_ITEMS);

    expect(out).toEqual({
      config: GET_ITEMS,
      output: {
        requestBodyType: 'json',
        error: {
          code: 'HTTP_TRANSPORT_FAILED',
          message: 'fetch failed',
          details: { url: ITEMS_URL, method: 'GET' },
        },
      },
      meta: { statusCode: 0, durationMs: 0 },
      port: 'error',
    });
  });

  it('API 키를 query 로 실은 요청의 에러 출력은 그 query 값을 가린다', async () => {
    const subject = makeSubject(
      makeHttpIntegration({
        credentials: {
          location: 'query',
          key_name: 'pin_key',
          value: 'pin-secret-value',
        },
      }),
    );
    fetchMock.mockImplementation(async () =>
      jsonResponse(500, 'Internal Server Error'),
    );
    const out = await run(subject, GET_ITEMS);

    expect(errorOf(out).details.url).not.toContain('pin-secret-value');
    expect(errorOf(out).details).toEqual({
      statusCode: 500,
      statusText: 'Internal Server Error',
      url: 'https://api.example.com/items?page=2&pin_key=%5BREDACTED%5D',
      method: 'GET',
    });
  });

  it('통합을 얻은 뒤 실패한 출력은 요청 전 URL 로 에러를 싣는다', async () => {
    const subject = makeSubject(
      makeHttpIntegration({ status: 'error', statusReason: 'token_revoked' }),
    );
    const out = await run(subject, GET_ITEMS);

    expect(out).toEqual({
      config: GET_ITEMS,
      output: {
        requestBodyType: 'json',
        error: {
          code: 'INTEGRATION_NOT_CONNECTED',
          message: 'Integration "Pin HTTP" is error (token_revoked)',
          details: { url: 'https://api.example.com/items', method: 'GET' },
        },
      },
      meta: { statusCode: 0, durationMs: 0 },
      port: 'error',
    });
  });

  it('SSRF 차단 출력은 query 까지 붙은 URL 로 에러를 싣는다', async () => {
    const subject = makeSubject();
    const config = { ...GET_ITEMS, url: 'http://127.0.0.1/admin' };
    const out = await run(subject, config);

    expect(out).toEqual({
      config,
      output: {
        requestBodyType: 'json',
        error: {
          code: 'HTTP_BLOCKED',
          message: SSRF_BLOCKED_CLIENT_MESSAGE,
          details: { url: 'http://127.0.0.1/admin?page=2', method: 'GET' },
        },
      },
      meta: { statusCode: 0, durationMs: 0 },
      port: 'error',
    });
  });

  it('config 에코의 URL 은 사용자 정보를 지운다', async () => {
    const subject = makeSubject();
    const out = await run(subject, {
      ...GET_ITEMS,
      url: 'https://user:pass@api.example.com/items',
    });

    expect((out.config as { url: string }).url).not.toContain('pass');
    expect((out.config as { url: string }).url).toBe(
      'https://api.example.com/items',
    );
  });
});
