/**
 * 동작 고정 — MakeShop 통합 노드.
 *
 * [CLE-NODE-INT-COMMON-OPS] 「옮기는 순서」 1단계다. 호출 조립(query · body · 페이지 번호 변환), 통합 얻기,
 * 활동 로그 행, 상태 코드 · 클라이언트 예외에서 에러 코드로 가는 표, 노드 출력을 지금 값으로 고정한다.
 * 실행 층 추출(CLE-T-XA1MZ5) 뒤에도 기대값을 바꾸지 않는다. 생성자가 바뀌면 `makeSubject` 만 고친다.
 */
import { Logger } from '@nestjs/common';
import { MakeshopHandler } from '../makeshop/makeshop.handler';
import {
  MakeshopApiClient,
  MakeshopAuthFailedError,
  MakeshopIncompleteCredentialsError,
  MakeshopRateLimitedError,
  MakeshopTokenRefreshFailedError,
  MakeshopTransportFailedError,
} from '../makeshop/makeshop-api.client';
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
  MAKESHOP_PIN_INTEGRATION_ID,
  PINNED_NOW,
  PIN_NODE_EXECUTION_ID,
  PIN_NODE_ID,
  PIN_WORKFLOW_ID,
  PIN_WORKSPACE_ID,
  SERVER_ABORT_KINDS,
  makeAbortError,
  makeServerAbortReason,
  makeDryRunContext,
  makeMakeshopIntegration,
  makeNodeContext,
} from './__test-utils__/ops-pin-fixtures';

interface Subject {
  handler: MakeshopHandler;
  service: IntegrationsServiceMock;
  client: { call: jest.Mock };
  integration: Integration;
}

function makeSubject(integration = makeMakeshopIntegration()): Subject {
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
  const handler = new MakeshopHandler(
    asIntegrationsService(service),
    client as unknown as MakeshopApiClient,
  );
  return { handler, service, client, integration };
}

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

/** 페이지가 있는 읽기 operation. `InquiryTimeFrom` 이 필수다. */
const CART_FREE = {
  integrationId: MAKESHOP_PIN_INTEGRATION_ID,
  resource: 'product',
  operation: 'get-cart_free',
  fields: { InquiryTimeFrom: '2026-01-01 00:00:00' },
};

const CART_FREE_API = {
  label: 'makeshop.product.get-cart_free',
  method: 'GET',
  path: 'cart_free',
};

const BRAND_CREATE = {
  integrationId: MAKESHOP_PIN_INTEGRATION_ID,
  resource: 'product',
  operation: 'post-brand-create',
  fields: { type: 'BRAND', name: 'pin' },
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
    api: CART_FREE_API,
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

describe('동작 고정: MakeShop 노드 호출 조립', () => {
  it('query 필드는 query 로 보내고 선언되지 않은 필드와 null 은 버리며 취소 신호를 넘긴다', async () => {
    const subject = makeSubject();
    const controller = new AbortController();
    await run(
      subject,
      {
        ...CART_FREE,
        fields: {
          InquiryTimeFrom: '2026-01-01 00:00:00',
          InquiryTimeTo: null,
          not_declared: 'x',
        },
      },
      makeNodeContext({ abortSignal: controller.signal }),
    );
    const [integrationArg, options] = subject.client.call.mock.calls[0];
    expect(integrationArg).toBe(subject.integration);
    expect(options).toEqual({
      method: 'GET',
      path: 'cart_free',
      query: { InquiryTimeFrom: '2026-01-01 00:00:00' },
      body: undefined,
      signal: controller.signal,
    });
    expect(options.signal).toBe(controller.signal);
  });

  it('쓰기 operation 은 body 필드를 body 로 보낸다', async () => {
    const subject = makeSubject();
    await run(subject, {
      ...BRAND_CREATE,
      fields: { type: 'BRAND', name: 'pin', brand_id: 3 },
    });
    expect(subject.client.call.mock.calls[0][1]).toEqual({
      method: 'POST',
      path: 'brand/create',
      query: {},
      body: { type: 'BRAND', name: 'pin', brand_id: 3 },
    });
  });

  it.each([
    ['없음', undefined, {}],
    ['limit 만', { limit: 10 }, { limit: 10 }],
    ['숫자 문자열 limit', { limit: '10' }, { limit: 10 }],
    ['offset 0', { limit: 10, offset: 0 }, { limit: 10, page: 1 }],
    ['limit 없는 offset 0', { offset: 0 }, { page: 1 }],
    ['offset 20 / limit 10', { limit: 10, offset: 20 }, { limit: 10, page: 3 }],
  ])(
    '페이지가 있는 operation 의 pagination(%s)은 limit · page 로 바꿔 query 에 더한다',
    async (_label, pagination, expected) => {
      const subject = makeSubject();
      await run(subject, { ...CART_FREE, pagination });
      expect(subject.client.call.mock.calls[0][1].query).toEqual({
        InquiryTimeFrom: '2026-01-01 00:00:00',
        ...expected,
      });
    },
  );

  it.each([
    ['객체가 아님', 'abc', 'pagination must be an object'],
    ['배열', [10], 'pagination must be an object'],
    [
      'limit 0',
      { limit: 0 },
      'pagination.limit must be a positive integer (got 0)',
    ],
    [
      'limit 소수',
      { limit: 1.5 },
      'pagination.limit must be a positive integer (got 1.5)',
    ],
    [
      '음수 offset',
      { limit: 10, offset: -1 },
      'pagination.offset must be a non-negative integer (got -1)',
    ],
    [
      'limit 없는 offset',
      { offset: 5 },
      'pagination.offset requires pagination.limit (offset 5) — MakeShop pages by page number (page = offset / limit + 1)',
    ],
    [
      'limit 배수가 아닌 offset',
      { limit: 10, offset: 15 },
      'pagination.offset must be a multiple of pagination.limit (offset 15, limit 10) — MakeShop pages by page number (page = offset / limit + 1)',
    ],
  ])(
    'pagination 이 틀리면(%s) 통합을 얻기 전에 MAKESHOP_INVALID_PAGINATION 이고 행이 없다',
    async (_label, pagination, message) => {
      const subject = makeSubject();
      const out = await run(subject, { ...CART_FREE, pagination });
      expect(errorOf(out)).toEqual({
        code: 'MAKESHOP_INVALID_PAGINATION',
        message: `${message} (for product.get-cart_free)`,
        details: { resource: 'product', operation: 'get-cart_free' },
      });
      expect(subject.service.getForExecution).not.toHaveBeenCalled();
      expect(subject.service.logUsage).not.toHaveBeenCalled();
    },
  );

  it('페이지가 없는 operation 은 틀린 pagination 도 무시한다', async () => {
    const subject = makeSubject();
    const out = await run(subject, {
      integrationId: MAKESHOP_PIN_INTEGRATION_ID,
      resource: 'product',
      operation: 'get-brand',
      fields: {},
      pagination: { limit: -1 },
    });
    expect(out.port).toBe('success');
    expect(subject.client.call.mock.calls[0][1]).toEqual({
      method: 'GET',
      path: 'brand',
      query: {},
      body: undefined,
    });
  });
});

describe('동작 고정: MakeShop 노드 통합 얻기', () => {
  it('리터럴 참조면 fromExpression: false 와 노드 id 로 조회한다', async () => {
    const subject = makeSubject();
    await run(subject, CART_FREE);
    expect(subject.service.getForExecution).toHaveBeenCalledWith(
      MAKESHOP_PIN_INTEGRATION_ID,
      PIN_WORKSPACE_ID,
      { nodeId: PIN_NODE_ID, fromExpression: false },
    );
  });

  it('표현식 참조면 fromExpression: true 로 조회한다', async () => {
    const subject = makeSubject();
    await run(
      subject,
      CART_FREE,
      makeNodeContext({
        rawConfig: { ...CART_FREE, integrationId: '{{ $vars.shop }}' },
      }),
    );
    expect(subject.service.getForExecution).toHaveBeenCalledWith(
      MAKESHOP_PIN_INTEGRATION_ID,
      PIN_WORKSPACE_ID,
      { nodeId: PIN_NODE_ID, fromExpression: true },
    );
  });
});

describe('동작 고정: MakeShop 노드 활동 로그 행', () => {
  it('성공은 success 행 한 줄이다', async () => {
    const subject = makeSubject();
    await run(subject, CART_FREE);
    expect(subject.service.logUsage.mock.calls[0][0]).toBe(subject.integration);
    expect(rows(subject.service)).toEqual([
      {
        nodeExecutionId: PIN_NODE_EXECUTION_ID,
        workflowId: PIN_WORKFLOW_ID,
        status: 'success',
        durationMs: 0,
        error: null,
        api: CART_FREE_API,
      },
    ]);
  });

  it('HTTP 실패는 failed 행 한 줄이다', async () => {
    const subject = makeSubject();
    subject.client.call.mockResolvedValue({
      status: 500,
      body: {},
      headers: {},
      retries: 0,
    });
    await run(subject, CART_FREE);
    expect(rows(subject.service)).toEqual([
      failedRow('MAKESHOP_5XX', 'MakeShop API returned 500'),
    ]);
  });

  it('전송 실패는 failed 행 한 줄이다', async () => {
    const subject = makeSubject();
    const err = new MakeshopTransportFailedError(new Error('socket hang up'));
    subject.client.call.mockRejectedValue(err);
    await run(subject, CART_FREE);
    expect(rows(subject.service)).toEqual([
      failedRow('MAKESHOP_TRANSPORT_FAILED', err.message),
    ]);
  });

  it.each([
    [
      '다른 종류의 통합',
      { serviceType: 'cafe24' },
      'INTEGRATION_TYPE_MISMATCH',
      `Integration ${MAKESHOP_PIN_INTEGRATION_ID} is type "cafe24", not "makeshop"`,
    ],
    [
      '연결되지 않은 통합',
      { status: 'error', statusReason: null },
      'INTEGRATION_NOT_CONNECTED',
      'Integration "Pin MakeShop" is error',
    ],
    [
      '형식이 틀린 shop_uid',
      { credentials: { shop_uid: 'x' } },
      'MAKESHOP_INVALID_SHOP_UID',
      'shop_uid "x" does not match /^[A-Za-z0-9_-]{2,64}$/',
    ],
  ])(
    '통합을 얻은 뒤 검사 실패(%s)는 failed 행 한 줄이고 보내지 않는다',
    async (_label, overrides, code, message) => {
      const subject = makeSubject(
        makeMakeshopIntegration(overrides as Partial<Integration>),
      );
      const out = await run(subject, CART_FREE);
      expect(errorOf(out)).toEqual({
        code,
        message,
        details: expect.any(Object),
      });
      expect(rows(subject.service)).toEqual([failedRow(code, message)]);
      expect(subject.client.call).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['필수 필드 누락', { ...CART_FREE, fields: {} }],
    ['없는 operation', { ...CART_FREE, operation: 'no-such-operation' }],
  ])('통합을 얻기 전 실패(%s)는 행이 없다', async (_label, config) => {
    const subject = makeSubject();
    const out = await run(subject, config);
    expect(out.port).toBe('error');
    expect(subject.service.getForExecution).not.toHaveBeenCalled();
    expect(subject.service.logUsage).not.toHaveBeenCalled();
  });

  it('모의 출력은 행이 없다', async () => {
    const subject = makeSubject();
    await run(subject, BRAND_CREATE, makeDryRunContext());
    expect(subject.service.logUsage).not.toHaveBeenCalled();
  });

  it('취소는 에러를 다시 던지고 행이 없다', async () => {
    const subject = makeSubject();
    const abort = makeAbortError();
    subject.client.call.mockRejectedValue(abort);
    await expect(run(subject, CART_FREE)).rejects.toBe(abort);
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
          CART_FREE,
          makeNodeContext({ abortSignal: controller.signal }),
        ),
      ).rejects.toBe(reason);
      expect(subject.service.logUsage).not.toHaveBeenCalled();
    },
  );

  it('nodeExecutionId 가 없으면 행이 없다', async () => {
    const subject = makeSubject();
    await run(
      subject,
      CART_FREE,
      makeNodeContext({ nodeExecutionId: undefined }),
    );
    expect(subject.service.logUsage).not.toHaveBeenCalled();
  });
});

describe('동작 고정: MakeShop 노드 에러 코드 표', () => {
  it.each([
    [302, 'MAKESHOP_4XX'],
    [400, 'MAKESHOP_4XX'],
    [401, 'MAKESHOP_4XX'],
    [403, 'MAKESHOP_4XX'],
    [404, 'MAKESHOP_404'],
    [409, 'MAKESHOP_4XX'],
    [422, 'MAKESHOP_422'],
    [429, 'MAKESHOP_4XX'],
    [500, 'MAKESHOP_5XX'],
    [503, 'MAKESHOP_5XX'],
  ])('상태 %i 은 %s 이다', async (status, code) => {
    const subject = makeSubject();
    subject.client.call.mockResolvedValue({
      status,
      body: {},
      headers: {},
      retries: 0,
    });
    const out = await run(subject, CART_FREE);
    expect(errorOf(out).code).toBe(code);
    expect(out.meta).toEqual({ statusCode: status, durationMs: 0 });
    expect(rows(subject.service)).toEqual([
      failedRow(code, `MakeShop API returned ${status}`),
    ]);
  });

  it.each([
    [
      'MakeshopAuthFailedError',
      new MakeshopAuthFailedError(403, 'pin_shop', { message: 'denied' }),
      'MAKESHOP_AUTH_FAILED',
      403,
    ],
    [
      'MakeshopRateLimitedError',
      new MakeshopRateLimitedError(2, 1, 'pin_shop'),
      'MAKESHOP_RATE_LIMITED',
      429,
    ],
    [
      'MakeshopTransportFailedError',
      new MakeshopTransportFailedError(new Error('ETIMEDOUT')),
      'MAKESHOP_TRANSPORT_FAILED',
      0,
    ],
    [
      'MakeshopTokenRefreshFailedError',
      new MakeshopTokenRefreshFailedError(502, 'bad gateway'),
      'MAKESHOP_TRANSPORT_FAILED',
      0,
    ],
    ['알 수 없는 Error', new Error('boom'), 'MAKESHOP_TRANSPORT_FAILED', 0],
    [
      'MakeshopIncompleteCredentialsError',
      new MakeshopIncompleteCredentialsError('shop_uid missing'),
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
      const out = await run(subject, CART_FREE);
      expect(errorOf(out).code).toBe(code);
      expect(errorOf(out).message).toBe(err.message);
      expect(out.meta).toEqual({ statusCode, durationMs: 0 });
      expect(rows(subject.service)).toEqual([failedRow(code, err.message)]);
    },
  );
});

describe('동작 고정: MakeShop 노드 출력', () => {
  const ECHO = {
    integrationId: MAKESHOP_PIN_INTEGRATION_ID,
    resource: 'product',
    operation: 'get-cart_free',
    fields: { InquiryTimeFrom: '2026-01-01 00:00:00' },
  };

  it('성공 출력: 응답 본문만 싣고 meta 는 상태 코드와 걸린 시간뿐이다', async () => {
    const subject = makeSubject();
    subject.client.call.mockResolvedValue({
      status: 200,
      body: { list: [{ id: 1 }] },
      headers: { 'x-ratelimit-remaining': '9' },
      retries: 1,
    });
    expect(
      await run(subject, { ...CART_FREE, pagination: { limit: 10 } }),
    ).toEqual({
      config: { ...ECHO, pagination: { limit: 10 } },
      output: { response: { list: [{ id: 1 }] } },
      meta: { statusCode: 200, durationMs: 0 },
      port: 'success',
    });
  });

  it('HTTP 실패 출력: 응답 본문과 MakeShop 에러 코드 · 메시지를 details 에 싣는다', async () => {
    const subject = makeSubject();
    subject.client.call.mockResolvedValue({
      status: 404,
      body: { error_code: 'E404', error_message: 'not found' },
      headers: {},
      retries: 0,
    });
    expect(await run(subject, CART_FREE)).toEqual({
      config: ECHO,
      output: {
        response: { error_code: 'E404', error_message: 'not found' },
        error: {
          code: 'MAKESHOP_404',
          message: 'MakeShop API returned 404',
          details: {
            statusCode: 404,
            shopUid: 'pin_shop',
            resource: 'product',
            operation: 'get-cart_free',
            makeshopErrorCode: 'E404',
            makeshopMessage: 'not found',
          },
        },
      },
      meta: { statusCode: 404, durationMs: 0 },
      port: 'error',
    });
  });

  it('인증 실패 출력: 응답 본문을 response 에, 상태 코드를 details 와 meta 에 싣는다', async () => {
    const subject = makeSubject();
    const err = new MakeshopAuthFailedError(401, 'pin_shop', {
      message: 'expired',
    });
    subject.client.call.mockRejectedValue(err);
    expect(await run(subject, CART_FREE)).toEqual({
      config: ECHO,
      output: {
        response: { message: 'expired' },
        error: {
          code: 'MAKESHOP_AUTH_FAILED',
          message: err.message,
          details: {
            shopUid: 'pin_shop',
            resource: 'product',
            operation: 'get-cart_free',
            statusCode: 401,
          },
        },
      },
      meta: { statusCode: 401, durationMs: 0 },
      port: 'error',
    });
  });

  it('통합을 얻은 뒤 에러 출력: details 에 shopUid 를 더한다', async () => {
    const subject = makeSubject(
      makeMakeshopIntegration({ credentials: { shop_uid: 'x' } }),
    );
    expect(await run(subject, CART_FREE)).toEqual({
      config: ECHO,
      output: {
        error: {
          code: 'MAKESHOP_INVALID_SHOP_UID',
          message: 'shop_uid "x" does not match /^[A-Za-z0-9_-]{2,64}$/',
          details: {
            resource: 'product',
            operation: 'get-cart_free',
            shopUid: 'x',
          },
        },
      },
      meta: { statusCode: 0, durationMs: 0 },
      port: 'error',
    });
  });

  it('모의 출력: operation · method · resource 만 싣고 statusCode 는 0 이다', async () => {
    const subject = makeSubject();
    expect(await run(subject, BRAND_CREATE, makeDryRunContext())).toEqual({
      config: {
        integrationId: MAKESHOP_PIN_INTEGRATION_ID,
        resource: 'product',
        operation: 'post-brand-create',
        fields: { type: 'BRAND', name: 'pin' },
      },
      output: {
        _dryRun: true,
        skippedReason: 'dry-run mode',
        wouldHaveCalled: {
          kind: 'makeshop',
          operation: 'post-brand-create',
          method: 'POST',
          resource: 'product',
        },
      },
      meta: { statusCode: 0, durationMs: 0 },
      port: 'success',
    });
    expect(subject.client.call).not.toHaveBeenCalled();
  });
});
