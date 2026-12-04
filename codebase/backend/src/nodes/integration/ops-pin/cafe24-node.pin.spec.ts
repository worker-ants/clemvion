/**
 * 동작 고정 — Cafe24 통합 노드.
 *
 * [CLE-NODE-INT-COMMON-OPS] 「옮기는 순서」 1단계다. 호출 조립(path · query · body · 페이지), 통합 얻기,
 * 활동 로그 행, 상태 코드 · 클라이언트 예외에서 에러 코드로 가는 표, 노드 출력을 지금 값으로 고정한다.
 * 실행 층 추출(CLE-T-XA1MZ5) 뒤에도 기대값을 바꾸지 않는다. 생성자가 바뀌면 `makeSubject` 만 고친다.
 */
import { Logger } from '@nestjs/common';
import { Cafe24Handler } from '../cafe24/cafe24.handler';
import {
  Cafe24ApiClient,
  Cafe24AuthFailedError,
  Cafe24IncompleteCredentialsError,
  Cafe24RateLimitedError,
  Cafe24TokenRefreshFailedError,
  Cafe24TransportFailedError,
} from '../cafe24/cafe24-api.client';
import { IntegrationError } from '../_base/integration-handler-base';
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
import {
  CAFE24_PIN_INTEGRATION_ID,
  PINNED_NOW,
  PIN_NODE_EXECUTION_ID,
  PIN_NODE_ID,
  PIN_WORKFLOW_ID,
  PIN_WORKSPACE_ID,
  SERVER_ABORT_KINDS,
  makeAbortError,
  makeServerAbortReason,
  makeCafe24Integration,
  makeDryRunContext,
  makeNodeContext,
} from './__test-utils__/ops-pin-fixtures';

interface Subject {
  handler: Cafe24Handler;
  service: IntegrationsServiceMock;
  client: { call: jest.Mock };
  integration: Integration;
}

function makeSubject(integration = makeCafe24Integration()): Subject {
  const service = makeIntegrationsServiceMock();
  service.getForExecution.mockResolvedValue(integration);
  const client = {
    call: jest.fn().mockResolvedValue({
      status: 200,
      body: { ok: true },
      headers: {},
      retries: 0,
    }),
  };
  const handler = new Cafe24Handler(
    asIntegrationsService(service),
    client as unknown as Cafe24ApiClient,
  );
  return { handler, service, client, integration };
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

const PRODUCT_GET = {
  integrationId: CAFE24_PIN_INTEGRATION_ID,
  resource: 'product',
  operation: 'product_get',
  fields: { product_no: 7 },
};

const PRODUCT_GET_API = {
  label: 'cafe24.product.product_get',
  method: 'GET',
  path: 'products/{product_no}',
};

function rows(service: IntegrationsServiceMock): unknown[] {
  return service.logUsage.mock.calls.map((call) => call[1]);
}

function failedRow(code: string, message: string) {
  return {
    nodeExecutionId: PIN_NODE_EXECUTION_ID,
    workflowId: PIN_WORKFLOW_ID,
    status: 'failed',
    durationMs: 0,
    error: { code, message },
    api: PRODUCT_GET_API,
  };
}

function errorOf(out: NodeHandlerOutput): {
  code: string;
  message: string;
  details: Record<string, unknown>;
} {
  return (
    out.output as {
      error: {
        code: string;
        message: string;
        details: Record<string, unknown>;
      };
    }
  ).error;
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(PINNED_NOW);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('동작 고정: Cafe24 노드 호출 조립', () => {
  it('path 변수는 URL 인코딩해 채우고 query 필드만 query 로, 선언되지 않은 필드와 null 은 버린다', async () => {
    const subject = makeSubject();
    const controller = new AbortController();
    await run(
      subject,
      {
        ...PRODUCT_GET,
        fields: {
          product_no: 'a/b 1',
          shop_no: 1,
          variants: null,
          not_declared: 'x',
        },
      },
      makeNodeContext({ abortSignal: controller.signal }),
    );
    expect(subject.client.call).toHaveBeenCalledTimes(1);
    const [integrationArg, options] = subject.client.call.mock.calls[0];
    expect(integrationArg).toBe(subject.integration);
    expect(options).toEqual({
      method: 'GET',
      path: 'products/a%2Fb%201',
      query: { shop_no: 1 },
      body: undefined,
      signal: controller.signal,
    });
    expect(options.signal).toBe(controller.signal);
  });

  it('페이지가 있는 operation 은 pagination 의 limit · offset 을 query 에 더한다', async () => {
    const subject = makeSubject();
    await run(subject, {
      integrationId: CAFE24_PIN_INTEGRATION_ID,
      resource: 'product',
      operation: 'product_list',
      fields: {
        shop_no: 1,
        created_start_date: '2026-01-01',
        created_end_date: '2026-01-31',
      },
      pagination: { limit: 10, offset: 20 },
    });
    expect(subject.client.call.mock.calls[0][1]).toEqual({
      method: 'GET',
      path: 'products',
      query: {
        shop_no: 1,
        created_start_date: '2026-01-01',
        created_end_date: '2026-01-31',
        limit: 10,
        offset: 20,
      },
      body: undefined,
    });
  });

  it('pagination 에 limit 만 있으면 limit 만 더한다', async () => {
    const subject = makeSubject();
    await run(subject, {
      integrationId: CAFE24_PIN_INTEGRATION_ID,
      resource: 'product',
      operation: 'product_list',
      fields: { shop_no: 1 },
      pagination: { limit: 5 },
    });
    expect(subject.client.call.mock.calls[0][1].query).toEqual({
      shop_no: 1,
      limit: 5,
    });
  });

  it('페이지가 없는 operation 은 pagination 을 무시한다', async () => {
    const subject = makeSubject();
    await run(subject, { ...PRODUCT_GET, pagination: { limit: 5, offset: 5 } });
    expect(subject.client.call.mock.calls[0][1].query).toEqual({});
  });

  it('쓰기 operation 은 body 필드를 body 로 보낸다', async () => {
    const subject = makeSubject();
    await run(subject, {
      integrationId: CAFE24_PIN_INTEGRATION_ID,
      resource: 'product',
      operation: 'product_update',
      fields: { product_no: 7, shop_no: 1, display: 'T' },
    });
    expect(subject.client.call.mock.calls[0][1]).toEqual({
      method: 'PUT',
      path: 'products/7',
      query: {},
      body: { shop_no: 1, display: 'T' },
    });
  });
});

describe('동작 고정: Cafe24 노드 통합 얻기', () => {
  it('리터럴 참조면 fromExpression: false 와 노드 id 로 조회한다', async () => {
    const subject = makeSubject();
    await run(subject, PRODUCT_GET);
    expect(subject.service.getForExecution).toHaveBeenCalledWith(
      CAFE24_PIN_INTEGRATION_ID,
      PIN_WORKSPACE_ID,
      { nodeId: PIN_NODE_ID, fromExpression: false },
    );
  });

  it('표현식 참조면 fromExpression: true 로, 노드 id 가 없으면 null 로 조회한다', async () => {
    const subject = makeSubject();
    await run(
      subject,
      PRODUCT_GET,
      makeNodeContext({
        nodeId: undefined,
        rawConfig: { ...PRODUCT_GET, integrationId: '{{ $vars.shop }}' },
      }),
    );
    expect(subject.service.getForExecution).toHaveBeenCalledWith(
      CAFE24_PIN_INTEGRATION_ID,
      PIN_WORKSPACE_ID,
      { nodeId: null, fromExpression: true },
    );
  });

  it('워크스페이스 맥락이 없으면 조회하지 않고 INTEGRATION_SERVICE_UNAVAILABLE 이다', async () => {
    const subject = makeSubject();
    const context = makeNodeContext();
    context.variables = {};
    const out = await run(subject, PRODUCT_GET, context);
    expect(errorOf(out).code).toBe('INTEGRATION_SERVICE_UNAVAILABLE');
    expect(subject.service.getForExecution).not.toHaveBeenCalled();
    expect(subject.service.logUsage).not.toHaveBeenCalled();
  });
});

describe('동작 고정: Cafe24 노드 활동 로그 행', () => {
  it('성공은 success 행 한 줄이고 api 의 path 는 템플릿 그대로다', async () => {
    const subject = makeSubject();
    await run(subject, PRODUCT_GET);
    expect(subject.service.logUsage).toHaveBeenCalledTimes(1);
    expect(subject.service.logUsage.mock.calls[0][0]).toBe(subject.integration);
    expect(rows(subject.service)).toEqual([
      {
        nodeExecutionId: PIN_NODE_EXECUTION_ID,
        workflowId: PIN_WORKFLOW_ID,
        status: 'success',
        durationMs: 0,
        error: null,
        api: PRODUCT_GET_API,
      },
    ]);
  });

  it('HTTP 실패는 failed 행 한 줄이다', async () => {
    const subject = makeSubject();
    subject.client.call.mockResolvedValue({
      status: 404,
      body: {},
      headers: {},
      retries: 0,
    });
    await run(subject, PRODUCT_GET);
    expect(rows(subject.service)).toEqual([
      failedRow('CAFE24_404', 'Cafe24 API returned 404'),
    ]);
  });

  it('전송 실패는 failed 행 한 줄이다', async () => {
    const subject = makeSubject();
    const err = new Cafe24TransportFailedError(new Error('socket hang up'));
    subject.client.call.mockRejectedValue(err);
    await run(subject, PRODUCT_GET);
    expect(rows(subject.service)).toEqual([
      failedRow('CAFE24_TRANSPORT_FAILED', err.message),
    ]);
  });

  it.each([
    [
      '다른 종류의 통합',
      { serviceType: 'makeshop' },
      'INTEGRATION_TYPE_MISMATCH',
      `Integration ${CAFE24_PIN_INTEGRATION_ID} is type "makeshop", not "cafe24"`,
    ],
    [
      '연결되지 않은 통합',
      { status: 'expired', statusReason: 'refresh_failed' },
      'INTEGRATION_NOT_CONNECTED',
      'Integration "Pin Cafe24" is expired (refresh_failed)',
    ],
    [
      '형식이 틀린 mall_id',
      { credentials: { mall_id: 'Bad_Mall' } },
      'CAFE24_INVALID_MALL_ID',
      'mall_id "Bad_Mall" does not match /^[a-z0-9-]{3,50}$/',
    ],
  ])(
    '통합을 얻은 뒤 검사 실패(%s)는 failed 행 한 줄이고 보내지 않는다',
    async (_label, overrides, code, message) => {
      const subject = makeSubject(
        makeCafe24Integration(overrides as Partial<Integration>),
      );
      const out = await run(subject, PRODUCT_GET);
      expect(errorOf(out)).toEqual({
        code,
        message,
        details: expect.any(Object),
      });
      expect(rows(subject.service)).toEqual([failedRow(code, message)]);
      expect(subject.client.call).not.toHaveBeenCalled();
    },
  );

  it('클라이언트가 자격 증명이 모자라다고 하면 INTEGRATION_INCOMPLETE 행 한 줄이다', async () => {
    const subject = makeSubject();
    const err = new Cafe24IncompleteCredentialsError('client_id missing');
    subject.client.call.mockRejectedValue(err);
    const out = await run(subject, PRODUCT_GET);
    expect(errorOf(out).code).toBe('INTEGRATION_INCOMPLETE');
    expect(rows(subject.service)).toEqual([
      failedRow('INTEGRATION_INCOMPLETE', err.message),
    ]);
  });

  it.each([
    ['필수 필드 누락', { ...PRODUCT_GET, fields: {} }],
    [
      '조건부 제약 위반',
      {
        integrationId: CAFE24_PIN_INTEGRATION_ID,
        resource: 'product',
        operation: 'product_list',
        fields: { shop_no: 1, created_start_date: '2026-01-01' },
      },
    ],
    ['없는 operation', { ...PRODUCT_GET, operation: 'no_such_operation' }],
  ])('통합을 얻기 전 실패(%s)는 행이 없다', async (_label, config) => {
    const subject = makeSubject();
    const out = await run(subject, config);
    expect(out.port).toBe('error');
    expect(subject.service.getForExecution).not.toHaveBeenCalled();
    expect(subject.service.logUsage).not.toHaveBeenCalled();
  });

  it('통합 조회가 실패하면 행이 없다', async () => {
    const subject = makeSubject();
    subject.service.getForExecution.mockRejectedValue(
      new IntegrationError('INTEGRATION_NOT_FOUND', 'not found'),
    );
    const out = await run(subject, PRODUCT_GET);
    expect(errorOf(out).code).toBe('INTEGRATION_NOT_FOUND');
    expect(subject.service.logUsage).not.toHaveBeenCalled();
  });

  it('모의 출력은 행이 없다', async () => {
    const subject = makeSubject();
    await run(
      subject,
      { ...PRODUCT_GET, operation: 'product_update' },
      makeDryRunContext(),
    );
    expect(subject.service.logUsage).not.toHaveBeenCalled();
  });

  it('취소는 에러를 다시 던지고 행이 없다', async () => {
    const subject = makeSubject();
    const abort = makeAbortError();
    subject.client.call.mockRejectedValue(abort);
    await expect(run(subject, PRODUCT_GET)).rejects.toBe(abort);
    expect(subject.service.logUsage).not.toHaveBeenCalled();
  });

  it.each(SERVER_ABORT_KINDS)(
    '서버 쪽 중단(%s)으로 끊긴 호출도 다시 던지고 행이 없다',
    async (kind) => {
      const subject = makeSubject();
      const reason = makeServerAbortReason(kind);
      const controller = new AbortController();
      subject.client.call.mockImplementation(() => {
        controller.abort(reason);
        return Promise.reject(reason);
      });
      await expect(
        run(
          subject,
          PRODUCT_GET,
          makeNodeContext({ abortSignal: controller.signal }),
        ),
      ).rejects.toBe(reason);
      expect(subject.service.logUsage).not.toHaveBeenCalled();
    },
  );

  it('nodeExecutionId 가 없으면 행이 없다', async () => {
    const subject = makeSubject();
    const out = await run(
      subject,
      PRODUCT_GET,
      makeNodeContext({ nodeExecutionId: undefined }),
    );
    expect(out.port).toBe('success');
    expect(subject.service.logUsage).not.toHaveBeenCalled();
  });

  it('기록이 실패해도 출력은 그대로다', async () => {
    const subject = makeSubject();
    subject.service.logUsage.mockRejectedValue(new Error('db down'));
    const out = await run(subject, PRODUCT_GET);
    expect(out.port).toBe('success');
    expect(out.output).toEqual({ response: { ok: true } });
  });
});

describe('동작 고정: Cafe24 노드 에러 코드 표', () => {
  it.each([
    [302, 'CAFE24_4XX'],
    [400, 'CAFE24_4XX'],
    [401, 'CAFE24_4XX'],
    [403, 'CAFE24_4XX'],
    [404, 'CAFE24_404'],
    [409, 'CAFE24_4XX'],
    [422, 'CAFE24_422'],
    [429, 'CAFE24_4XX'],
    [500, 'CAFE24_5XX'],
    [503, 'CAFE24_5XX'],
  ])('상태 %i 은 %s 이다', async (status, code) => {
    const subject = makeSubject();
    subject.client.call.mockResolvedValue({
      status,
      body: {},
      headers: {},
      retries: 0,
    });
    const out = await run(subject, PRODUCT_GET);
    expect(out.port).toBe('error');
    expect(errorOf(out).code).toBe(code);
    expect(out.meta).toEqual({ statusCode: status, durationMs: 0 });
    expect(rows(subject.service)).toEqual([
      failedRow(code, `Cafe24 API returned ${status}`),
    ]);
  });

  it.each([
    [
      'Cafe24AuthFailedError',
      new Cafe24AuthFailedError(401, 'pinmall', { error: 'invalid_token' }),
      'CAFE24_AUTH_FAILED',
      401,
    ],
    [
      'Cafe24AuthFailedError(400)',
      new Cafe24AuthFailedError(400, 'pinmall', undefined),
      'CAFE24_AUTH_FAILED',
      400,
    ],
    [
      'Cafe24RateLimitedError',
      new Cafe24RateLimitedError(2, 3, 'pinmall'),
      'CAFE24_RATE_LIMITED',
      429,
    ],
    [
      'Cafe24TransportFailedError',
      new Cafe24TransportFailedError(new Error('ECONNRESET')),
      'CAFE24_TRANSPORT_FAILED',
      0,
    ],
    [
      'Cafe24TokenRefreshFailedError',
      new Cafe24TokenRefreshFailedError(503, 'unavailable'),
      'CAFE24_TRANSPORT_FAILED',
      0,
    ],
    ['알 수 없는 Error', new Error('boom'), 'CAFE24_TRANSPORT_FAILED', 0],
    [
      'Cafe24IncompleteCredentialsError',
      new Cafe24IncompleteCredentialsError('mall_id missing'),
      'INTEGRATION_INCOMPLETE',
      0,
    ],
    [
      'IntegrationError',
      new IntegrationError('INTEGRATION_NOT_CONNECTED', 'gone'),
      'INTEGRATION_NOT_CONNECTED',
      0,
    ],
  ])(
    '클라이언트 예외 %s 는 %s 이고 상태 코드는 %i 다',
    async (_label, err, code, statusCode) => {
      const subject = makeSubject();
      subject.client.call.mockRejectedValue(err);
      const out = await run(subject, PRODUCT_GET);
      expect(out.port).toBe('error');
      expect(errorOf(out).code).toBe(code);
      expect(errorOf(out).message).toBe(err.message);
      expect(out.meta).toEqual({ statusCode, durationMs: 0 });
      expect(rows(subject.service)).toEqual([failedRow(code, err.message)]);
    },
  );
});

describe('동작 고정: Cafe24 노드 출력', () => {
  const ECHO = {
    integrationId: CAFE24_PIN_INTEGRATION_ID,
    resource: 'product',
    operation: 'product_get',
    fields: { product_no: 7 },
  };

  it('성공 출력: 응답 본문과 호출 한도 헤더를 그대로 싣는다', async () => {
    const subject = makeSubject();
    subject.client.call.mockResolvedValue({
      status: 200,
      body: { product: { product_no: 7 } },
      headers: { 'x-api-call-limit': '3/40' },
      callUsage: 3,
      callRemain: 37,
      callLimit: '3/40',
      timeUsage: 0.5,
      timeRemain: 9.5,
      retries: 0,
    });
    expect(await run(subject, PRODUCT_GET)).toEqual({
      config: ECHO,
      output: { response: { product: { product_no: 7 } } },
      meta: {
        statusCode: 200,
        durationMs: 0,
        callUsage: 3,
        callRemain: 37,
        callLimit: '3/40',
        timeUsage: 0.5,
        timeRemain: 9.5,
      },
      port: 'success',
    });
  });

  it('config 에코는 rawConfig 에서 만들고 자격 증명 키를 가린다', async () => {
    const subject = makeSubject();
    const out = await run(
      subject,
      PRODUCT_GET,
      makeNodeContext({
        rawConfig: {
          ...PRODUCT_GET,
          fields: { product_no: '{{ $input.no }}', access_token: 'leak' },
        },
      }),
    );
    expect(out.config).toEqual({
      ...ECHO,
      fields: { product_no: '{{ $input.no }}', access_token: '***' },
    });
  });

  it('HTTP 실패 출력: 응답 본문과 Cafe24 에러 코드 · 메시지를 details 에 싣는다', async () => {
    const subject = makeSubject();
    subject.client.call.mockResolvedValue({
      status: 422,
      body: { error: { code: 'invalid_param', message: 'bad product_no' } },
      headers: {},
      retries: 0,
    });
    expect(await run(subject, PRODUCT_GET)).toEqual({
      config: ECHO,
      output: {
        response: {
          error: { code: 'invalid_param', message: 'bad product_no' },
        },
        error: {
          code: 'CAFE24_422',
          message: 'Cafe24 API returned 422',
          details: {
            statusCode: 422,
            mallId: 'pinmall',
            resource: 'product',
            operation: 'product_get',
            cafe24ErrorCode: 'invalid_param',
            cafe24Message: 'bad product_no',
          },
        },
      },
      meta: { statusCode: 422, durationMs: 0 },
      port: 'error',
    });
  });

  it('인증 실패 출력: 응답 본문을 response 에, 상태 코드를 details 와 meta 에 싣는다', async () => {
    const subject = makeSubject();
    const err = new Cafe24AuthFailedError(401, 'pinmall', {
      error: 'invalid_token',
    });
    subject.client.call.mockRejectedValue(err);
    expect(await run(subject, PRODUCT_GET)).toEqual({
      config: ECHO,
      output: {
        response: { error: 'invalid_token' },
        error: {
          code: 'CAFE24_AUTH_FAILED',
          message: err.message,
          details: {
            mallId: 'pinmall',
            resource: 'product',
            operation: 'product_get',
            statusCode: 401,
          },
        },
      },
      meta: { statusCode: 401, durationMs: 0 },
      port: 'error',
    });
  });

  it('한도 초과 출력: 재시도 횟수와 마지막 대기 초를 details 에 싣는다', async () => {
    const subject = makeSubject();
    const err = new Cafe24RateLimitedError(2, 3, 'pinmall');
    subject.client.call.mockRejectedValue(err);
    expect(await run(subject, PRODUCT_GET)).toEqual({
      config: ECHO,
      output: {
        error: {
          code: 'CAFE24_RATE_LIMITED',
          message:
            'Cafe24 leaky bucket exhausted after 2 retries (mall=pinmall)',
          details: {
            mallId: 'pinmall',
            resource: 'product',
            operation: 'product_get',
            retries: 2,
            lastRetryAfterSec: 3,
          },
        },
      },
      meta: { statusCode: 429, durationMs: 0 },
      port: 'error',
    });
  });

  it('통합을 얻기 전 에러 출력: details 에 resource · operation 만 싣는다', async () => {
    const subject = makeSubject();
    expect(await run(subject, { ...PRODUCT_GET, fields: {} })).toEqual({
      config: { ...ECHO, fields: {} },
      output: {
        error: {
          code: 'CAFE24_MISSING_FIELDS',
          message:
            'missing required fields [product_no] for product.product_get',
          details: { resource: 'product', operation: 'product_get' },
        },
      },
      meta: { statusCode: 0, durationMs: 0 },
      port: 'error',
    });
  });

  it('통합을 얻은 뒤 에러 출력: details 에 mallId 를 더한다', async () => {
    const subject = makeSubject(
      makeCafe24Integration({ credentials: { mall_id: 'Bad_Mall' } }),
    );
    expect(await run(subject, PRODUCT_GET)).toEqual({
      config: ECHO,
      output: {
        error: {
          code: 'CAFE24_INVALID_MALL_ID',
          message: 'mall_id "Bad_Mall" does not match /^[a-z0-9-]{3,50}$/',
          details: {
            resource: 'product',
            operation: 'product_get',
            mallId: 'Bad_Mall',
          },
        },
      },
      meta: { statusCode: 0, durationMs: 0 },
      port: 'error',
    });
  });

  it('모의 출력: operation · method · resource 만 싣고 statusCode 는 0 이다', async () => {
    const subject = makeSubject();
    const config = {
      ...PRODUCT_GET,
      operation: 'product_update',
      fields: { product_no: 7, display: 'T' },
    };
    expect(await run(subject, config, makeDryRunContext())).toEqual({
      config: { ...ECHO, operation: 'product_update', fields: config.fields },
      output: {
        _dryRun: true,
        skippedReason: 'dry-run mode',
        wouldHaveCalled: {
          kind: 'cafe24',
          operation: 'product_update',
          method: 'PUT',
          resource: 'product',
        },
      },
      meta: { statusCode: 0, durationMs: 0 },
      port: 'success',
    });
    expect(subject.client.call).not.toHaveBeenCalled();
  });
});
