/**
 * 실행 층 HTTP 전송 경로(`CLE-NODE-HTTP-EXEC`) 단위 테스트.
 *
 * HTTP Request 노드가 쓰는 동작(노드 출력 · 활동 로그 행 · 에러 코드 표)은 `ops-pin/http-request-node.pin.spec.ts` 가
 * 노드 표면에서 고정한다. 여기서는 노드가 쓰지 않는 표면(`baseUrlOnly` · `declaredEffect` · 시한 결과 · `requestSent`)과
 * 단계 순서, 결과에 싣는 URL 의 자격 증명 가림을 본다.
 *
 * 실제 외부 호출은 없다. `fetch` 와 DNS 조회는 가짜다. SSRF 가드는 실물을 쓰고, 가드 자체가 고장 난 경우만
 * `assertSafeOutboundUrl` 을 감싼 jest.fn 으로 한 번 주입한다.
 */
import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { Logger } from '@nestjs/common';
import {
  SSRF_BLOCKED_CLIENT_MESSAGE,
  SsrfBlockedError,
  assertSafeOutboundUrl,
} from '../../../common/utils/ssrf/outbound-guard';
import type { Integration } from '../../../modules/integrations/entities/integration.entity';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
  type IntegrationsServiceMock,
} from '../../../modules/integrations/__test-utils__/integrations-service.mock';
import { setEnvForEach } from '../../../shared/testing/env';
import {
  PINNED_NOW,
  PIN_NODE_EXECUTION_ID,
  PIN_NODE_ID,
  PIN_WORKFLOW_ID,
  SERVER_ABORT_KINDS,
  failedRow,
  makeAbortError,
  makeHttpIntegration,
  makeServerAbortReason,
  rows,
} from '../ops-pin/__test-utils__/ops-pin-fixtures';
import {
  HTTP_ORIGIN_MISMATCH,
  extractApiPath,
  sanitizeUrlCredentials,
} from './http-operation';
import { HTTP_TRANSPORT_FAILED } from './http-transport';
import { IntegrationOps } from './integration-ops';
import type {
  HttpOpCall,
  HttpOpFailure,
  HttpOpRequest,
  HttpOpResponse,
  HttpOpTarget,
  OpContext,
} from './integration-ops.types';

jest.mock('../../../common/utils/ssrf/outbound-guard', () => {
  const actual = jest.requireActual(
    '../../../common/utils/ssrf/outbound-guard',
  );
  return {
    ...actual,
    assertSafeOutboundUrl: jest.fn(actual.assertSafeOutboundUrl),
  };
});

// DNS 는 가짜로 둔다. 실물 해석 가드는 호스트마다 `lookup` 을 부르고 시한이 없어 느린 DNS 에서 flaky 가 된다
// (NERV Task `CLE-T-WC482N`). 기본값은 공인 주소 하나다.
jest.mock('node:dns/promises', () => ({
  lookup: jest.fn(),
}));
const mockedLookup = lookup as unknown as jest.MockedFunction<
  (hostname: string, options: { all: true }) => Promise<LookupAddress[]>
>;
const PUBLIC_ADDRESS: LookupAddress = { address: '93.184.216.34', family: 4 };

// 차단 판정은 가드가 켜진 상태를 가정한다.
setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: undefined });

const CTX: OpContext = {
  nodeExecutionId: PIN_NODE_EXECUTION_ID,
  workflowId: PIN_WORKFLOW_ID,
  nodeId: PIN_NODE_ID,
  dryRun: 'off',
};

const ITEMS_URL = 'https://api.example.com/items';
const ITEMS_API = { method: 'GET', path: 'api.example.com/items' };
const DEADLINE_MESSAGE = 'HTTP call stopped by the caller deadline';

interface Subject {
  ops: IntegrationOps;
  service: IntegrationsServiceMock;
}

function makeSubject(): Subject {
  const service = makeIntegrationsServiceMock();
  const ops = new IntegrationOps({
    integrationsService: asIntegrationsService(service),
  });
  return { ops, service };
}

function httpTarget(
  request: Partial<HttpOpRequest> = {},
  extra: Omit<HttpOpTarget, 'service' | 'request'> = {},
): HttpOpTarget {
  return {
    service: 'http',
    request: { method: 'GET', url: ITEMS_URL, ...request },
    ...extra,
  };
}

/** 통합을 붙여 보낸다. 붙이기는 통과해야 한다. */
async function attachAndSend(
  call: HttpOpCall,
  integration: Integration,
): Promise<HttpOpResponse | HttpOpFailure> {
  await expect(call.attach(integration)).resolves.toBeNull();
  return call.send();
}

function asFailure(result: HttpOpResponse | HttpOpFailure): HttpOpFailure {
  if (result.kind !== 'failed') {
    throw new Error(`expected a failure, got HTTP ${result.status}`);
  }
  return result;
}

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

function redirectResponse(location: string): Response {
  return new Response(null, { status: 302, headers: { location } });
}

/** 호출자가 건 시한의 이유. `AbortSignal.timeout` 이 싣는 이유와 이름(`TimeoutError`)이 같다. */
function timeoutReason(): DOMException {
  return new DOMException('signal timed out', 'TimeoutError');
}

/** 요청 신호가 끊기면 `AbortError` 로 끝나는 fetch. `onStart` 는 fetch 가 불린 직후 돈다. */
function hangingFetch(onStart: () => void = () => undefined) {
  return (_url: unknown, init?: RequestInit): Promise<Response> =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(makeAbortError()));
      onStart();
    });
}

let fetchMock: jest.SpiedFunction<typeof fetch>;

function fetchUrl(index = 0): string {
  return fetchMock.mock.calls[index][0] as string;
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

describe('HttpOpCall — effect 와 모의 판정', () => {
  it.each([
    ['GET', 'read'],
    ['get', 'read'],
    ['HEAD', 'read'],
    ['POST', 'write'],
    ['PUT', 'write'],
    ['PATCH', 'write'],
    ['DELETE', 'write'],
    ['OPTIONS', 'write'],
  ])('%s 는 %s 다', (method, effect) => {
    const { ops } = makeSubject();
    expect(ops.begin(httpTarget({ method }), CTX).effect).toBe(effect);
  });

  it('declaredEffect 가 write 면 GET 도 쓰기다', () => {
    const { ops } = makeSubject();
    const call = ops.begin(httpTarget({}, { declaredEffect: 'write' }), CTX);
    expect(call.effect).toBe('write');
  });

  it('declaredEffect 가 read 여도 POST 는 쓰기다', () => {
    const { ops } = makeSubject();
    const call = ops.begin(
      httpTarget({ method: 'POST' }, { declaredEffect: 'read' }),
      CTX,
    );
    expect(call.effect).toBe('write');
  });

  it.each([
    ['all', 'GET', true],
    ['all', 'POST', true],
    ['writes', 'GET', false],
    ['writes', 'POST', true],
    ['off', 'POST', false],
  ] as const)(
    'dryRun %s 에서 %s 를 모의로 대신하는가 → %s',
    (dryRun, method, mocked) => {
      const { ops } = makeSubject();
      const call = ops.begin(httpTarget({ method }), { ...CTX, dryRun });
      expect(call.shouldMock()).toBe(mocked);
    },
  );

  it('api 는 label 없이 메서드와 query 를 뺀 host+path 다', () => {
    const { ops } = makeSubject();
    const call = ops.begin(
      httpTarget({ method: 'post', url: `${ITEMS_URL}?page=2` }),
      CTX,
    );
    expect(call.api).toEqual({
      method: 'POST',
      path: 'api.example.com/items',
    });
  });
});

describe('HttpOpCall.preview', () => {
  it('본문이 있으면 앞부분을 싣고, GET 은 싣지 않는다', () => {
    const { ops } = makeSubject();
    expect(
      ops
        .begin(
          httpTarget({ method: 'POST', body: { name: 'a' }, bodyType: 'json' }),
          CTX,
        )
        .preview(),
    ).toEqual({ method: 'POST', url: ITEMS_URL, bodyPreview: '{"name":"a"}' });
    expect(ops.begin(httpTarget(), CTX).preview()).toEqual({
      method: 'GET',
      url: ITEMS_URL,
    });
  });

  it('붙인 뒤에는 base_url 을 잇고 사용자 query 를 싣는다', async () => {
    const { ops } = makeSubject();
    const call = ops.begin(
      httpTarget({ url: '/items', query: { page: '2' } }),
      CTX,
    );
    await call.attach(
      makeHttpIntegration({
        credentials: {
          location: 'header',
          key_name: 'X-Pin-Key',
          value: 'pin-secret-value',
          base_url: 'https://api.example.com',
        },
      }),
    );
    expect(call.preview()).toEqual({
      method: 'GET',
      url: 'https://api.example.com/items?page=2',
    });
  });

  // 키 이름 `apptoken` 은 가릴 이름 목록에 없다. 자격 증명 query 를 붙이기 전 URL 을 싣는 것만이 새는 것을 막는다.
  it('자격 증명 query(이름을 사용자가 정한 키)는 싣지 않는다', async () => {
    const { ops } = makeSubject();
    const call = ops.begin(httpTarget({ url: `${ITEMS_URL}/data` }), {
      ...CTX,
      dryRun: 'all',
    });
    await call.attach(
      makeHttpIntegration({
        credentials: {
          location: 'query',
          key_name: 'apptoken',
          value: 'SECRET123',
        },
      }),
    );

    expect(call.shouldMock()).toBe(true);
    const url = String(call.preview().url);
    expect(url).not.toContain('SECRET123');
    expect(url).not.toContain('apptoken');
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('HttpOpCall.send — 결과', () => {
  it('2xx 는 상태 · 본문 · 걸린 시간 · 가린 헤더를 돌려주고 통합이 붙어 있으면 success 행을 남긴다', async () => {
    const { ops, service } = makeSubject();
    fetchMock.mockResolvedValue(
      jsonResponse(201, 'Created', { id: 7 }, { 'x-request-id': 'r-1' }),
    );

    const result = await attachAndSend(
      ops.begin(httpTarget(), CTX),
      makeHttpIntegration(),
    );

    expect(result).toEqual({
      kind: 'response',
      status: 201,
      body: { id: 7 },
      meta: {},
      durationMs: 0,
      headers: expect.objectContaining({ 'x-request-id': 'r-1' }),
    });
    expect(rows(service)).toEqual([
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

  it('통합 없이 보낸 요청은 행을 남기지 않는다', async () => {
    const { ops, service } = makeSubject();
    const result = await ops.begin(httpTarget(), CTX).send();
    expect(result.kind).toBe('response');
    expect(rows(service)).toEqual([]);
  });

  it('2xx 가 아닌 응답은 상태 · 본문 · 헤더와 함께 실패로 돌려주고 요청은 나갔다', async () => {
    const { ops, service } = makeSubject();
    fetchMock.mockResolvedValue(
      jsonResponse(503, 'Service Unavailable', { retry: true }),
    );

    const result = await attachAndSend(
      ops.begin(httpTarget(), CTX),
      makeHttpIntegration(),
    );

    expect(result).toEqual({
      kind: 'failed',
      code: 'HTTP_5XX',
      message: 'HTTP 503 Service Unavailable',
      requestSent: true,
      status: 503,
      response: { retry: true },
      headers: expect.objectContaining({ 'content-type': 'application/json' }),
      details: {
        statusCode: 503,
        statusText: 'Service Unavailable',
        url: ITEMS_URL,
        method: 'GET',
      },
      durationMs: 0,
    });
    expect(rows(service)).toEqual([
      failedRow('HTTP_503', 'Service Unavailable', ITEMS_API),
    ]);
  });

  it('전송 오류는 HTTP_TRANSPORT_FAILED 이고 요청은 나갔다', async () => {
    const { ops } = makeSubject();
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    const result = asFailure(await ops.begin(httpTarget(), CTX).send());

    expect(result).toMatchObject({
      code: HTTP_TRANSPORT_FAILED,
      message: 'fetch failed',
      requestSent: true,
    });
    expect(result.timedOut).toBeUndefined();
  });

  it('followRedirects 를 끄면 통합이 붙어 있어도 3xx 를 따라가지 않는다', async () => {
    const { ops } = makeSubject();
    fetchMock.mockResolvedValue(redirectResponse('https://api.example.com/v2'));

    const result = asFailure(
      await attachAndSend(
        ops.begin(httpTarget({ followRedirects: false }), CTX),
        makeHttpIntegration(),
      ),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({ code: 'HTTP_4XX', status: 302 });
  });

  it('followRedirects 를 켜면 통합 없이도 3xx 를 따라간다', async () => {
    const { ops } = makeSubject();
    fetchMock
      .mockResolvedValueOnce(redirectResponse('https://api.example.com/v2'))
      .mockResolvedValueOnce(jsonResponse(200, 'OK'));

    const result = await ops
      .begin(httpTarget({ followRedirects: true }), CTX)
      .send();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchUrl(1)).toBe('https://api.example.com/v2');
    expect(result.kind).toBe('response');
  });
});

describe('HttpOpCall.send — baseUrlOnly', () => {
  const BASE = 'https://api.example.com';

  function integrationWithBase(baseUrl?: string): Integration {
    return makeHttpIntegration({
      credentials: {
        location: 'header',
        key_name: 'X-Pin-Key',
        value: 'pin-secret-value',
        ...(baseUrl ? { base_url: baseUrl } : {}),
      },
    });
  }

  it.each([
    ['상대 경로', '/items'],
    ['같은 origin 의 절대 URL', `${BASE}/items`],
  ])('%s 는 보낸다', async (_label, url) => {
    const { ops } = makeSubject();
    const result = await attachAndSend(
      ops.begin(httpTarget({ url }, { baseUrlOnly: true }), CTX),
      integrationWithBase(BASE),
    );

    expect(result.kind).toBe('response');
    expect(fetchUrl()).toBe(`${BASE}/items`);
  });

  it('origin 이 다르면 HTTP_ORIGIN_MISMATCH 이고 보내지 않으며 행을 한 줄 남긴다', async () => {
    const { ops, service } = makeSubject();
    const result = asFailure(
      await attachAndSend(
        ops.begin(
          httpTarget(
            { url: 'https://evil.example.net/x' },
            { baseUrlOnly: true },
          ),
          CTX,
        ),
        integrationWithBase(BASE),
      ),
    );

    const message =
      'Request URL origin differs from the integration base_url origin';
    expect(result).toEqual({
      kind: 'failed',
      code: HTTP_ORIGIN_MISMATCH,
      message,
      requestSent: false,
      details: { url: 'https://evil.example.net/x', method: 'GET' },
      durationMs: 0,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rows(service)).toEqual([
      failedRow(HTTP_ORIGIN_MISMATCH, message, {
        method: 'GET',
        path: 'evil.example.net/x',
      }),
    ]);
  });

  it('포트가 다르면 origin 이 다르다', async () => {
    const { ops } = makeSubject();
    const result = await attachAndSend(
      ops.begin(
        httpTarget(
          { url: 'https://api.example.com:8443/items' },
          { baseUrlOnly: true },
        ),
        CTX,
      ),
      integrationWithBase(BASE),
    );

    expect(asFailure(result).code).toBe(HTTP_ORIGIN_MISMATCH);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('origin 이 없는 URL(`null` origin)은 같은 값끼리도 다르다고 본다', async () => {
    const { ops } = makeSubject();
    const result = await attachAndSend(
      ops.begin(
        httpTarget({ url: 'file:///srv/b' }, { baseUrlOnly: true }),
        CTX,
      ),
      integrationWithBase('file:///srv/a'),
    );

    expect(asFailure(result).code).toBe(HTTP_ORIGIN_MISMATCH);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('통합에 base_url 이 없으면 HTTP_ORIGIN_MISMATCH 이고 보내지 않는다', async () => {
    const { ops } = makeSubject();
    const result = asFailure(
      await attachAndSend(
        ops.begin(httpTarget({}, { baseUrlOnly: true }), CTX),
        integrationWithBase(),
      ),
    );

    expect(result).toMatchObject({
      code: HTTP_ORIGIN_MISMATCH,
      message: 'baseUrlOnly needs the integration base_url, but none is set',
      requestSent: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('통합을 붙이지 않은 호출도 base_url 이 없어 보내지 않고 행도 남기지 않는다', async () => {
    const { ops, service } = makeSubject();
    const result = asFailure(
      await ops.begin(httpTarget({}, { baseUrlOnly: true }), CTX).send(),
    );

    expect(result.code).toBe(HTTP_ORIGIN_MISMATCH);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rows(service)).toEqual([]);
  });
});

describe('HttpOpCall.send — requestSent', () => {
  it('사전 검사가 막으면 보내지 않았다', async () => {
    const { ops } = makeSubject();
    const result = asFailure(
      await ops.begin(httpTarget({ url: 'https://10.0.0.5/x' }), CTX).send(),
    );

    expect(result).toMatchObject({
      code: 'HTTP_BLOCKED',
      message: SSRF_BLOCKED_CLIENT_MESSAGE,
      requestSent: false,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('첫 요청의 연결 시점 차단은 보내지 않았다', async () => {
    const { ops } = makeSubject();
    fetchMock.mockRejectedValue(
      new TypeError('fetch failed', {
        cause: new SsrfBlockedError('resolved to 10.0.0.5 at connect time'),
      }),
    );

    const result = asFailure(await ops.begin(httpTarget(), CTX).send());

    expect(result).toMatchObject({ code: 'HTTP_BLOCKED', requestSent: false });
  });

  it('리다이렉트 홉의 연결 시점 차단은 첫 요청이 나간 뒤라 보냈다', async () => {
    const { ops } = makeSubject();
    fetchMock
      .mockResolvedValueOnce(redirectResponse('https://cdn.example.net/file'))
      .mockRejectedValueOnce(
        new TypeError('fetch failed', {
          cause: new SsrfBlockedError('resolved to 10.0.0.5 at connect time'),
        }),
      );

    const result = asFailure(
      await ops.begin(httpTarget({ followRedirects: true }), CTX).send(),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result).toMatchObject({ code: 'HTTP_BLOCKED', requestSent: true });
  });

  it('사설 주소로 가는 리다이렉트는 따라가지 않고 HTTP_BLOCKED 이며 보냈다', async () => {
    const { ops } = makeSubject();
    fetchMock.mockResolvedValueOnce(redirectResponse('https://10.0.0.5/x'));

    const result = asFailure(
      await ops.begin(httpTarget({ followRedirects: true }), CTX).send(),
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toMatchObject({
      code: 'HTTP_BLOCKED',
      message: SSRF_BLOCKED_CLIENT_MESSAGE,
      requestSent: true,
    });
  });

  it('붙이기에 실패하면 보내지 않았고 요청 전 URL 로 행을 남긴다', async () => {
    const { ops, service } = makeSubject();
    const call = ops.begin(httpTarget(), CTX);

    const result = await call.attach(
      makeHttpIntegration({ status: 'error', statusReason: 'token_revoked' }),
    );

    const message = 'Integration "Pin HTTP" is error (token_revoked)';
    expect(result).toEqual({
      kind: 'failed',
      code: 'INTEGRATION_NOT_CONNECTED',
      message,
      requestSent: false,
      details: { url: ITEMS_URL, method: 'GET' },
      durationMs: 0,
    });
    expect(rows(service)).toEqual([
      failedRow('INTEGRATION_NOT_CONNECTED', message, ITEMS_API),
    ]);
  });
});

describe('HttpOpCall.send — 시한 · 취소 · 요청 시간 한도', () => {
  it('보낸 뒤 호출자 시한(TimeoutError)이면 timedOut 결과이고 행을 한 줄 남긴다', async () => {
    const { ops, service } = makeSubject();
    const caller = new AbortController();
    fetchMock.mockImplementation(
      hangingFetch(() => caller.abort(timeoutReason())),
    );

    const result = await attachAndSend(
      ops.begin(httpTarget(), { ...CTX, signal: caller.signal }),
      makeHttpIntegration(),
    );

    expect(result).toEqual({
      kind: 'failed',
      code: HTTP_TRANSPORT_FAILED,
      message: DEADLINE_MESSAGE,
      requestSent: true,
      timedOut: true,
      details: { url: ITEMS_URL, method: 'GET' },
      durationMs: 0,
    });
    expect(rows(service)).toEqual([
      failedRow(HTTP_TRANSPORT_FAILED, DEADLINE_MESSAGE, ITEMS_API),
    ]);
  });

  it('보내기 전에 호출자 시한이 지났으면 보내지 않고 행도 남기지 않는다', async () => {
    const { ops, service } = makeSubject();
    const caller = new AbortController();
    caller.abort(timeoutReason());

    const result = asFailure(
      await attachAndSend(
        ops.begin(httpTarget(), { ...CTX, signal: caller.signal }),
        makeHttpIntegration(),
      ),
    );

    expect(result).toMatchObject({
      code: HTTP_TRANSPORT_FAILED,
      message: DEADLINE_MESSAGE,
      requestSent: false,
      timedOut: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rows(service)).toEqual([]);
  });

  it('요청 시간 한도(timeoutMs)를 넘기면 전송 실패이고 timedOut 이 아니다', async () => {
    const { ops, service } = makeSubject();
    fetchMock.mockImplementation(hangingFetch());

    const result = asFailure(
      await attachAndSend(
        ops.begin(httpTarget(), { ...CTX, timeoutMs: 20 }),
        makeHttpIntegration(),
      ),
    );

    expect(result).toMatchObject({
      code: HTTP_TRANSPORT_FAILED,
      message: 'This operation was aborted',
      requestSent: true,
    });
    expect(result.timedOut).toBeUndefined();
    expect(rows(service)).toEqual([
      failedRow(HTTP_TRANSPORT_FAILED, 'This operation was aborted', ITEMS_API),
    ]);
  });

  it('호출자 신호의 취소는 결과가 아니라 다시 던지고 행을 남기지 않는다', async () => {
    const { ops, service } = makeSubject();
    const caller = new AbortController();
    fetchMock.mockImplementation(hangingFetch(() => caller.abort()));

    await expect(
      attachAndSend(
        ops.begin(httpTarget(), { ...CTX, signal: caller.signal }),
        makeHttpIntegration(),
      ),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(rows(service)).toEqual([]);
  });

  it.each(SERVER_ABORT_KINDS)(
    '엔진이 %s 로 끊은 신호도 취소라 다시 던진다',
    async (kind) => {
      const { ops, service } = makeSubject();
      const caller = new AbortController();
      fetchMock.mockImplementation(
        hangingFetch(() => caller.abort(makeServerAbortReason(kind))),
      );

      await expect(
        attachAndSend(
          ops.begin(httpTarget(), { ...CTX, signal: caller.signal }),
          makeHttpIntegration(),
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
      expect(rows(service)).toEqual([]);
    },
  );
});

describe('HttpOpCall 단계 순서', () => {
  it('attach 는 한 번만 부를 수 있다', async () => {
    const { ops } = makeSubject();
    const call = ops.begin(httpTarget(), CTX);
    await call.attach(makeHttpIntegration());
    await expect(call.attach(makeHttpIntegration())).rejects.toThrow(
      'must come once',
    );
  });

  it('attach 가 실패한 호출은 보낼 수 없다', async () => {
    const { ops } = makeSubject();
    const call = ops.begin(httpTarget(), CTX);
    await call.attach(makeHttpIntegration({ serviceType: 'cafe24' }));
    await expect(call.send()).rejects.toThrow('must follow a passing attach');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('send 는 한 번만 부를 수 있고, 보낸 뒤에는 붙일 수 없다', async () => {
    const { ops } = makeSubject();
    const call = ops.begin(httpTarget(), CTX);
    await call.send();
    await expect(call.send()).rejects.toThrow('must follow a passing attach');
    await expect(call.attach(makeHttpIntegration())).rejects.toThrow(
      'must come once',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('IntegrationOps.run — HTTP 대상', () => {
  it('얻은 통합을 붙여 보낸다', async () => {
    const { ops, service } = makeSubject();
    const result = await ops.run(httpTarget(), CTX, async () =>
      makeHttpIntegration(),
    );

    expect(result.kind).toBe('response');
    expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({
      'X-Pin-Key': 'pin-secret-value',
    });
    expect(rows(service)).toHaveLength(1);
  });

  it('쓰기 요청은 dry-run(writes)에서 통합을 얻지 않고 모의로 대신한다', async () => {
    const { ops } = makeSubject();
    const acquire = jest.fn(async () => makeHttpIntegration());

    const result = await ops.run(
      httpTarget({ method: 'POST', body: 'x', bodyType: 'raw' }),
      { ...CTX, dryRun: 'writes' },
      acquire,
    );

    expect(result).toEqual({
      kind: 'mocked',
      wouldHaveCalled: { method: 'POST', url: ITEMS_URL, bodyPreview: 'x' },
    });
    expect(acquire).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('통합을 얻다가 호출자 시한이 지나면 timedOut 결과이고 보내지 않았다', async () => {
    const { ops, service } = makeSubject();
    const caller = new AbortController();
    caller.abort(timeoutReason());

    const result = await ops.run(
      httpTarget(),
      { ...CTX, signal: caller.signal },
      () => Promise.reject(makeAbortError()),
    );

    expect(result).toEqual({
      kind: 'failed',
      code: HTTP_TRANSPORT_FAILED,
      message: DEADLINE_MESSAGE,
      requestSent: false,
      timedOut: true,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rows(service)).toEqual([]);
  });
});

// 자격 증명 query 의 이름(`key_name`)은 사용자가 정한다. 가릴 이름 목록에 없는 이름이어도 실패의 `details.url` 에 값이
// 남으면 안 된다(NERV Task `CLE-T-6H2AKH`). `key` 는 목록에 없는 이름이다.
describe('details.url 의 자격 증명 query 가림 (CLE-T-6H2AKH)', () => {
  const SECRET = 'K3Y-S3CR3T';

  function apiKeyQueryIntegration(keyName = 'key'): Integration {
    return makeHttpIntegration({
      credentials: { location: 'query', key_name: keyName, value: SECRET },
    });
  }

  async function sendWithKey(
    service: Subject,
    url = ITEMS_URL,
    keyName = 'key',
  ): Promise<HttpOpFailure> {
    return asFailure(
      await attachAndSend(
        service.ops.begin(httpTarget({ url }), CTX),
        apiKeyQueryIntegration(keyName),
      ),
    );
  }

  function expectMasked(result: HttpOpFailure, code: string, keyName = 'key') {
    expect(result.code).toBe(code);
    const detailsUrl = String(result.details?.url);
    expect(detailsUrl).not.toContain(SECRET);
    expect(new URL(detailsUrl).searchParams.get(keyName)).toBe('[REDACTED]');
  }

  it.each([
    [401, 'Unauthorized', 'HTTP_4XX'],
    [503, 'Service Unavailable', 'HTTP_5XX'],
  ])('HTTP %d 에서 가린다', async (status, statusText, code) => {
    const subject = makeSubject();
    fetchMock.mockResolvedValue(jsonResponse(status, statusText, {}));

    const result = await sendWithKey(subject);

    // 요청에는 키가 실렸다. 가림은 결과에만 적용한다.
    expect(fetchUrl()).toContain(`key=${SECRET}`);
    expectMasked(result, code);
    expect(JSON.stringify(rows(subject.service))).not.toContain(SECRET);
  });

  it('전송 오류에서 가린다', async () => {
    const subject = makeSubject();
    fetchMock.mockRejectedValue(new Error('ECONNRESET'));

    const result = await sendWithKey(subject);

    expectMasked(result, HTTP_TRANSPORT_FAILED);
    expect(JSON.stringify(rows(subject.service))).not.toContain(SECRET);
  });

  it('사전 검사가 막을 때 가린다', async () => {
    const result = await sendWithKey(makeSubject(), 'https://10.0.0.5/x');

    expect(fetchMock).not.toHaveBeenCalled();
    expectMasked(result, 'HTTP_BLOCKED');
  });

  it('사전 검사 가드가 고장 날 때 가린다', async () => {
    jest.mocked(assertSafeOutboundUrl).mockImplementationOnce(() => {
      throw new Error('guard exploded');
    });

    const result = await sendWithKey(makeSubject());

    expectMasked(result, 'INTEGRATION_CALL_FAILED');
  });

  it('리다이렉트로 되돌아온 마지막 홉 URL 의 같은 이름도 가린다', async () => {
    fetchMock
      .mockResolvedValueOnce(
        redirectResponse(`https://api.example.com/v2/x?key=${SECRET}`),
      )
      .mockResolvedValueOnce(jsonResponse(404, 'Not Found', {}));

    const result = await sendWithKey(makeSubject());

    expectMasked(result, 'HTTP_4XX');
    expect(result.details?.url).toContain('/v2/x');
  });

  it('이름을 대소문자 구분 없이 가린다', async () => {
    fetchMock.mockResolvedValue(jsonResponse(403, 'Forbidden', {}));

    const result = await sendWithKey(makeSubject(), ITEMS_URL, 'X-Client-Key');

    expectMasked(result, 'HTTP_4XX', 'X-Client-Key');
  });

  it('URL 을 해석할 수 없어도 가린다', async () => {
    const result = await sendWithKey(makeSubject(), 'not a url');

    expect(result.code).toBe('HTTP_BLOCKED');
    expect(result.details?.url).not.toContain(SECRET);
    expect(result.details?.url).toContain('key=%5BREDACTED%5D');
  });

  it('자격 증명이 아닌 query 값은 남긴다', async () => {
    fetchMock.mockResolvedValue(jsonResponse(400, 'Bad Request', {}));

    const result = await sendWithKey(makeSubject(), `${ITEMS_URL}?page=2`);

    expectMasked(result, 'HTTP_4XX');
    expect(new URL(String(result.details?.url)).searchParams.get('page')).toBe(
      '2',
    );
  });
});

describe('details.url 의 사용자 정보 제거 (CLE-T-RR16EK)', () => {
  const USERINFO_URL = 'https://alice:pa55w0rd@api.example.com/x';

  async function sendTo(url = USERINFO_URL): Promise<HttpOpFailure> {
    return asFailure(
      await makeSubject().ops.begin(httpTarget({ url }), CTX).send(),
    );
  }

  function expectNoUserinfo(result: HttpOpFailure, code: string) {
    expect(result.code).toBe(code);
    const detailsUrl = String(result.details?.url);
    expect(detailsUrl).not.toContain('alice');
    expect(detailsUrl).not.toContain('pa55w0rd');
    expect(detailsUrl).not.toContain('@');
    const parsed = new URL(detailsUrl);
    expect(parsed.username).toBe('');
    expect(parsed.password).toBe('');
  }

  it.each([
    [404, 'HTTP_4XX'],
    [502, 'HTTP_5XX'],
  ])('HTTP %d 에서 user:pass@ 를 지운다', async (status, code) => {
    fetchMock.mockResolvedValue(jsonResponse(status, 'Failed', {}));
    expectNoUserinfo(await sendTo(), code);
  });

  it('전송 오류에서 user:pass@ 를 지운다', async () => {
    fetchMock.mockRejectedValue(new Error('ECONNREFUSED'));
    expectNoUserinfo(await sendTo(), HTTP_TRANSPORT_FAILED);
  });

  it('사전 검사가 막을 때 user:pass@ 를 지운다', async () => {
    const result = await sendTo('https://alice:pa55w0rd@10.0.0.5/x');

    expect(fetchMock).not.toHaveBeenCalled();
    expectNoUserinfo(result, 'HTTP_BLOCKED');
  });
});

describe('sanitizeUrlCredentials', () => {
  it('가릴 이름 목록에 있는 query 는 이름을 넘기지 않아도 가린다', () => {
    const url = sanitizeUrlCredentials(
      'https://api.example.com/x?access_token=abc&page=2',
    );
    expect(new URL(url).searchParams.get('access_token')).toBe('[REDACTED]');
    expect(new URL(url).searchParams.get('page')).toBe('2');
  });
});

// W1 — extractApiPath unit tests (INT-US-05)
describe('extractApiPath', () => {
  it('extracts host + pathname from an absolute URL (no query string)', () => {
    expect(extractApiPath('https://api.example.com/v1/orders')).toBe(
      'api.example.com/v1/orders',
    );
  });

  it('strips query string from an absolute URL', () => {
    expect(
      extractApiPath('https://api.example.com/v1/orders?page=1&limit=20'),
    ).toBe('api.example.com/v1/orders');
  });

  it('returns relative URL path as-is when no query string or fragment', () => {
    expect(extractApiPath('/v1/orders')).toBe('/v1/orders');
  });

  it('strips query string from a relative URL', () => {
    expect(extractApiPath('/v1/orders?page=1')).toBe('/v1/orders');
  });

  it('strips fragment from a relative URL (I4 fix)', () => {
    expect(extractApiPath('/v1/orders#section')).toBe('/v1/orders');
  });

  it('strips both query string and fragment from a relative URL, keeping the shorter cut', () => {
    expect(extractApiPath('/v1/orders?page=1#section')).toBe('/v1/orders');
  });
});
