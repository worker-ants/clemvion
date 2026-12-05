import { Cafe24Handler } from './cafe24.handler';
import {
  Cafe24ApiClient,
  Cafe24AuthFailedError,
  Cafe24RateLimitedError,
  Cafe24TokenRefreshFailedError,
  Cafe24TransportFailedError,
} from './cafe24-api.client';
import { IntegrationError } from '../_base/integration-handler-base';
import { CAFE24_STATE_CHANGING_GET_OPERATION_IDS } from './metadata/index';
import type { ExecutionContext } from '../../core/node-handler.interface';
import type { Integration } from '../../../modules/integrations/entities/integration.entity';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';

type Mock = jest.Mock;

function makeIntegration(overrides: Partial<Integration> = {}): Integration {
  return {
    id: 'int-cafe24-1',
    workspaceId: 'ws-1',
    serviceType: 'cafe24',
    name: 'My Cafe24',
    authType: 'oauth2',
    credentials: {
      mall_id: 'myshop',
      app_type: 'public',
      access_token: 'access-token-1',
      refresh_token: 'refresh-token-1',
      scopes: ['mall.read_product'],
      expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      cafe24_operator_id: 'operator-1',
    },
    scope: 'personal',
    status: 'connected',
    statusReason: null,
    tokenExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    ...overrides,
  } as Integration;
}

function makeContext(): ExecutionContext {
  return {
    executionId: 'exec-1',
    workflowId: 'wf-1',
    nodeExecutionId: 'ne-1',
    variables: { __workspaceId: 'ws-1' },
    nodeOutputCache: {},
    structuredOutputCache: {},
    engineResolvedConfigCache: {},
    conversationThread: createEmptyConversationThread(),
    recursionDepth: 0,
  };
}

describe('Cafe24Handler', () => {
  let integrationsService: {
    getForExecution: Mock;
    logUsage: Mock;
  };
  let apiClient: { call: Mock };
  let handler: Cafe24Handler;

  beforeEach(() => {
    integrationsService = {
      getForExecution: jest.fn(),
      logUsage: jest.fn().mockResolvedValue(undefined),
    };
    apiClient = { call: jest.fn() };
    handler = new Cafe24Handler(
      integrationsService as never,
      apiClient as unknown as Cafe24ApiClient,
    );
  });

  describe('validate', () => {
    it('rejects missing integrationId / resource / operation', () => {
      const r = handler.validate({});
      expect(r.valid).toBe(false);
      expect(r.errors).toEqual(
        expect.arrayContaining([
          'integrationId is required and must be a string',
          'resource is required and must be a string',
          'operation is required and must be a string',
        ]),
      );
    });

    it('rejects unknown resource enum', () => {
      const r = handler.validate({
        integrationId: 'id',
        resource: 'not_a_resource',
        operation: 'op',
      });
      expect(r.valid).toBe(false);
      expect(r.errors[0]).toMatch(/resource must be one of/);
    });

    it('accepts a well-formed config', () => {
      const r = handler.validate({
        integrationId: 'id',
        resource: 'product',
        operation: 'product_list',
        fields: { shop_no: 1 },
      });
      expect(r.valid).toBe(true);
    });

    it('rejects fields that is not an object', () => {
      const r = handler.validate({
        integrationId: 'id',
        resource: 'product',
        operation: 'product_list',
        fields: 'not-an-object',
      });
      expect(r.valid).toBe(false);
    });
  });

  describe('execute — pre-flight errors route to port:error (D4)', () => {
    // D4 (2026-05-17) — handler.validate() 가 잡지 못한 IntegrationError 는
    // catch + port:'error' 로 라우팅. Integration 4종 모두 동일 패턴.
    const expectErrorOutput = (result: unknown, expectedCode: string): void => {
      const r = result as Record<string, unknown>;
      expect(r.port).toBe('error');
      const output = r.output as { error: { code: string } };
      expect(output.error.code).toBe(expectedCode);
    };

    it('CAFE24_UNKNOWN_OPERATION on operation not in metadata', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_does_not_exist',
          fields: {},
        },
        makeContext(),
      );
      expectErrorOutput(result, 'CAFE24_UNKNOWN_OPERATION');
    });

    // 사전 검증(operation 조회) 실패는 통합을 얻기 전에 끝난 실행이다. 설정의 통합 ID 로 활동 로그를 남기지 않는다
    // (REQ-INTMGMT-053). 예전에는 이 경우에도 api.label 만 채워 기록했다.
    it('operation 조회 실패는 통합을 얻기 전이라 조회도 활동 로그도 하지 않는다 (REQ-INTMGMT-053)', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_does_not_exist',
          fields: {},
        },
        makeContext(),
      );
      expect(result.port).toBe('error');
      expect((result.output as { error: { code: string } }).error.code).toBe(
        'CAFE24_UNKNOWN_OPERATION',
      );
      expect(integrationsService.getForExecution).not.toHaveBeenCalled();
      expect(integrationsService.logUsage).not.toHaveBeenCalled();
    });

    it('CAFE24_MISSING_FIELDS when requiredFields not supplied', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_get',
          fields: {}, // product_no missing
        },
        makeContext(),
      );
      expectErrorOutput(result, 'CAFE24_MISSING_FIELDS');
    });

    // spec/conventions/cafe24-api-metadata.md §2 "constraints 의 의미" — constraints
    // violation routes through the same CAFE24_MISSING_FIELDS code (no new code).
    // customer_list declares `oneOf: [member_id, group_no, since]`.
    it('CAFE24_MISSING_FIELDS when constraints oneOf is violated (customer_list)', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'customer',
          operation: 'customer_list',
          fields: { shop_no: 1 }, // shop_no satisfies requiredFields,
          //                          but neither cellphone nor member_id provided
        },
        makeContext(),
      );
      expectErrorOutput(result, 'CAFE24_MISSING_FIELDS');
      const out = result.output as { error: { message: string } };
      expect(out.error.message).toContain('oneOf');
      expect(out.error.message).toMatch(/cellphone|member_id/);
    });

    it('constraints oneOf satisfied — proceeds past validation (customer_list)', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockResolvedValue({
        status: 200,
        headers: {},
        body: { customers: [] },
      });
      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'customer',
          operation: 'customer_list',
          fields: { shop_no: 1, member_id: 'alice' },
        },
        makeContext(),
      );
      // No CAFE24_MISSING_FIELDS — success path because oneOf satisfied.
      const out = result as { port?: string };
      expect(out.port).toBe('success');
    });

    it('INTEGRATION_TYPE_MISMATCH when integration serviceType is not cafe24', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({ serviceType: 'mcp' }),
      );
      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1 },
        },
        makeContext(),
      );
      expectErrorOutput(result, 'INTEGRATION_TYPE_MISMATCH');
    });

    it('INTEGRATION_NOT_CONNECTED when status !== connected', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({ status: 'expired' }),
      );
      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1 },
        },
        makeContext(),
      );
      expectErrorOutput(result, 'INTEGRATION_NOT_CONNECTED');
    });

    it('CAFE24_INVALID_MALL_ID when credentials.mall_id is malformed', async () => {
      integrationsService.getForExecution.mockResolvedValue(
        makeIntegration({
          credentials: {
            mall_id: 'BAD shop!',
            app_type: 'public',
            access_token: 't',
            refresh_token: 'r',
          },
        }),
      );
      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1 },
        },
        makeContext(),
      );
      expectErrorOutput(result, 'CAFE24_INVALID_MALL_ID');
    });
  });

  describe('execute — runtime', () => {
    it('happy path — dispatches to ApiClient with parsed metadata, returns success envelope', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockResolvedValue({
        status: 200,
        body: { products: [{ product_no: 1 }] },
        headers: {},
        callUsage: 12,
        callRemain: 0,
        callLimit: '5/40',
        retries: 0,
      });

      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1, display: 'T' },
          pagination: { limit: 50, offset: 0 },
        },
        makeContext(),
      );

      // ApiClient invoked with metadata-driven path / query / method.
      const callArgs = apiClient.call.mock.calls[0];
      expect(callArgs[1]).toEqual({
        method: 'GET',
        path: 'products',
        query: { shop_no: 1, display: 'T', limit: 50, offset: 0 },
        body: undefined,
      });

      expect(result.port).toBe('success');
      expect(result.output).toEqual({
        response: { products: [{ product_no: 1 }] },
      });
      const meta = result.meta as Record<string, unknown>;
      expect(meta.statusCode).toBe(200);
      expect(typeof meta.durationMs).toBe('number');
      expect(meta.callUsage).toBe(12);
      expect(meta.callLimit).toBe('5/40');

      // Config echo preserves raw input (Principle 7).
      const cfg = result.config;
      expect(cfg.resource).toBe('product');
      expect(cfg.operation).toBe('product_list');
      expect(cfg.fields).toEqual({ shop_no: 1, display: 'T' });

      // Usage log (success).
      expect(integrationsService.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-cafe24-1' }),
        expect.objectContaining({ status: 'success' }),
      );

      // W3 — api field value assertion (INT-US-05)
      expect(integrationsService.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-cafe24-1' }),
        expect.objectContaining({
          api: expect.objectContaining({
            label: 'cafe24.product.product_list',
            method: 'GET',
            path: expect.stringContaining('products'),
          }),
        }),
      );
    });

    it('path placeholders are substituted from fields', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockResolvedValue({
        status: 200,
        body: { product: { product_no: 42 } },
        headers: {},
        retries: 0,
      });

      await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_get',
          fields: { product_no: 42, shop_no: 1 },
        },
        makeContext(),
      );

      const callOpts = apiClient.call.mock.calls[0][1] as {
        path: string;
        query: Record<string, unknown>;
      };
      expect(callOpts.path).toBe('products/42');
      expect(callOpts.query).toEqual({ shop_no: 1 });
    });

    it('PUT — body fields routed to body, path fields to URL', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockResolvedValue({
        status: 200,
        body: {},
        headers: {},
        retries: 0,
      });

      await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_update',
          fields: {
            product_no: 1001,
            product_name: 'New name',
            price: '10000.00',
          },
        },
        makeContext(),
      );

      const callOpts = apiClient.call.mock.calls[0][1] as {
        method: string;
        path: string;
        body: Record<string, unknown>;
      };
      expect(callOpts.method).toBe('PUT');
      expect(callOpts.path).toBe('products/1001');
      expect(callOpts.body).toEqual({
        product_name: 'New name',
        price: '10000.00',
      });
    });

    // G-3c — `customers_wishlist_count` 의 `member_id` 를 location query→path 로
    // 정정(공식 docs `customers/{member_id}/wishlist/count`)했으므로, path param
    // 으로 승격된 필드가 실제로 URL 에 보간되고 query 에서 제거되는지 (그리고 같은
    // operation 의 다른 location 필드 `shop_no` 는 query 에 남는지) 회귀 보호한다.
    it('path-location field (migrated from query) interpolates into URL and is absent from query (customers_wishlist_count)', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockResolvedValue({
        status: 200,
        body: { count: 3 },
        headers: {},
        retries: 0,
      });

      await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'personal',
          operation: 'customers_wishlist_count',
          fields: { member_id: 'tester01', shop_no: 1 },
        },
        makeContext(),
      );

      const callOpts = apiClient.call.mock.calls[0][1] as {
        method: string;
        path: string;
        query: Record<string, unknown>;
      };
      expect(callOpts.method).toBe('GET');
      expect(callOpts.path).toBe('customers/tester01/wishlist/count');
      expect(callOpts.query).toEqual({ shop_no: 1 });
      expect(callOpts.query).not.toHaveProperty('member_id');
    });

    it('Cafe24 4xx (404) — routes to error port with CAFE24_404', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      // CLE-T-44T4FQ — 에러 응답에도 호출 제한 헤더가 오고 meta 에 실린다(REQ-CAFENODE-027).
      apiClient.call.mockResolvedValue({
        status: 404,
        body: { error: { code: '404', message: 'Not Found' } },
        headers: { 'x-api-call-limit': '7/40' },
        callUsage: 7,
        callRemain: 33,
        callLimit: '7/40',
        retries: 0,
      });

      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_get',
          fields: { product_no: 9999 },
        },
        makeContext(),
      );

      expect(result.port).toBe('error');
      const out = result.output as {
        error: Record<string, unknown>;
        response: unknown;
      };
      expect(out.error.code).toBe('CAFE24_404');
      expect((out.error.details as Record<string, unknown>).statusCode).toBe(
        404,
      );
      expect(
        (out.error.details as Record<string, unknown>).cafe24ErrorCode,
      ).toBe('404');
      expect(out.response).toEqual({
        error: { code: '404', message: 'Not Found' },
      });
      expect(result.meta).toMatchObject({
        statusCode: 404,
        callUsage: 7,
        callRemain: 33,
        callLimit: '7/40',
      });
      expect(integrationsService.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-cafe24-1' }),
        expect.objectContaining({ status: 'failed' }),
      );
    });

    // CLE-T-8SCV17 — 자동 추종 뒤에도 남은 3xx 는 성공이 아니다. 판정은 `status < 200 || status >= 300` 이고
    // 404 · 422 · 5xx 밖이라 CAFE24_4XX 로 나간다(CLE-NODE-CAFE24-CONFIG 에러 코드 표).
    it.each([301, 302, 304])(
      'Cafe24 %i — routes to error port with CAFE24_4XX',
      async (status) => {
        integrationsService.getForExecution.mockResolvedValue(
          makeIntegration(),
        );
        apiClient.call.mockResolvedValue({
          status,
          body: null,
          headers: {},
          retries: 0,
        });

        const result = await handler.execute(
          null,
          {
            integrationId: 'id',
            resource: 'product',
            operation: 'product_list',
            fields: { shop_no: 1 },
          },
          makeContext(),
        );

        expect(result.port).toBe('error');
        const out = result.output as { error: Record<string, unknown> };
        expect(out.error.code).toBe('CAFE24_4XX');
        expect(out.error.message).toBe(`Cafe24 API returned ${status}`);
        expect((out.error.details as Record<string, unknown>).statusCode).toBe(
          status,
        );
        expect((result.meta as Record<string, unknown>).statusCode).toBe(
          status,
        );
        expect(integrationsService.logUsage).toHaveBeenCalledWith(
          expect.objectContaining({ id: 'int-cafe24-1' }),
          expect.objectContaining({
            status: 'failed',
            error: expect.objectContaining({ code: 'CAFE24_4XX' }),
          }),
        );
      },
    );

    // CLE-T-44T4FQ — 설정 에코의 자격 증명 모양 키는 핸들러 출력에서도 가린다(REQ-CAFENODE-030).
    it('masks credential-like keys inside fields on the config echo', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockResolvedValue({
        status: 200,
        body: { products: [] },
        headers: {},
        retries: 0,
      });

      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1, apiKey: 'secret' },
        },
        makeContext(),
      );

      expect(result.port).toBe('success');
      const fields = result.config.fields as Record<string, unknown>;
      expect(fields.apiKey).toBe('***');
      expect(fields.shop_no).toBe(1);
    });

    it('Cafe24AuthFailedError — error port + CAFE24_AUTH_FAILED', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockRejectedValue(
        new Cafe24AuthFailedError(401, 'myshop', {
          error: 'Unauthorized',
        }),
      );

      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1 },
        },
        makeContext(),
      );

      expect(result.port).toBe('error');
      const out = result.output as { error: Record<string, unknown> };
      expect(out.error.code).toBe('CAFE24_AUTH_FAILED');
      expect(integrationsService.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-cafe24-1' }),
        expect.objectContaining({ status: 'failed' }),
      );
    });

    it('Cafe24RateLimitedError — error port + CAFE24_RATE_LIMITED + retries detail', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockRejectedValue(
        new Cafe24RateLimitedError(2, 5, 'myshop'),
      );

      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'order',
          operation: 'order_list',
          fields: {
            shop_no: 1,
            start_date: '2026-01-01',
            end_date: '2026-01-31',
          },
        },
        makeContext(),
      );

      expect(result.port).toBe('error');
      const out = result.output as { error: Record<string, unknown> };
      expect(out.error.code).toBe('CAFE24_RATE_LIMITED');
      const details = out.error.details as Record<string, unknown>;
      expect(details.retries).toBe(2);
      expect(details.lastRetryAfterSec).toBe(5);
    });

    it('Cafe24TransportFailedError — error port + CAFE24_TRANSPORT_FAILED', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockRejectedValue(
        new Cafe24TransportFailedError(new Error('ECONNRESET')),
      );

      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1 },
        },
        makeContext(),
      );

      expect(result.port).toBe('error');
      const out = result.output as { error: Record<string, unknown> };
      expect(out.error.code).toBe('CAFE24_TRANSPORT_FAILED');
      expect((result.meta as Record<string, unknown>).statusCode).toBe(0);
    });

    // CLE-T-DJGSBR — 갱신 실패 전용 타입은 연결 테스트에서만 CAFE24_API_ERROR 다.
    // 노드 출력은 바꾸지 않아 분류되지 않은 예외와 같이 CAFE24_TRANSPORT_FAILED 로 나간다.
    it('Cafe24TokenRefreshFailedError — node output stays CAFE24_TRANSPORT_FAILED', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockRejectedValue(
        new Cafe24TokenRefreshFailedError(500, '{"error":"server_error"}'),
      );

      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1 },
        },
        makeContext(),
      );

      expect(result.port).toBe('error');
      const out = result.output as { error: Record<string, unknown> };
      expect(out.error.code).toBe('CAFE24_TRANSPORT_FAILED');
      expect(out.error.message).toContain('token refresh failed (500)');
      expect((result.meta as Record<string, unknown>).statusCode).toBe(0);
    });

    it('IntegrationError from base layer routes to port:error (D4)', async () => {
      integrationsService.getForExecution.mockRejectedValue(
        new IntegrationError('INTEGRATION_NOT_FOUND', 'gone'),
      );

      const result = (await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1 },
        },
        makeContext(),
      )) as unknown as Record<string, unknown>;
      expect(result.port).toBe('error');
      const out = result.output as { error: { code: string } };
      expect(out.error.code).toBe('INTEGRATION_NOT_FOUND');
    });

    // B-5-6: logUsage 가 DB 다운 등으로 실패해도 result port 는 정상.
    // logUsage 는 진단용이며 실패가 노드 실행 자체를 깨면 안 된다.
    it('logUsage failure does not crash the handler — result port still success', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockResolvedValue({
        status: 200,
        body: { products: [] },
        headers: {},
        retries: 0,
      });
      integrationsService.logUsage.mockRejectedValue(new Error('db down'));

      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1 },
        },
        makeContext(),
      );

      // result.port should still be 'success' — logUsage failure swallowed.
      expect(result.port).toBe('success');
      expect(integrationsService.logUsage).toHaveBeenCalled();
    });
  });

  // Re-run dry-run (CLE-EXEC-RERUN-DRYRUN 「부수효과 판정」) — cafe24 mocks non-GET
  // operations and the state-changing GET list (empty today), and passes other
  // GET operations through.
  describe('execute — dry-run', () => {
    function makeDryRunContext(): ExecutionContext {
      const ctx = makeContext();
      ctx.variables = { ...ctx.variables, __dryRun: true };
      return ctx;
    }

    it('WRITE op (PUT) — returns _dryRun mock on success port, no ApiClient call', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());

      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_update',
          fields: {
            product_no: 1001,
            product_name: 'New name',
            price: '10000.00',
          },
        },
        makeDryRunContext(),
      );

      // No external commerce API call in the mocked write path.
      expect(apiClient.call).not.toHaveBeenCalled();
      // Integration resolve is also short-circuited (mock is pre-resolve).
      expect(integrationsService.getForExecution).not.toHaveBeenCalled();

      expect(result.port).toBe('success');
      const output = result.output as {
        _dryRun?: boolean;
        skippedReason?: string;
        wouldHaveCalled?: Record<string, unknown>;
      };
      expect(output._dryRun).toBe(true);
      expect(output.skippedReason).toBe('dry-run mode');
      expect(output.wouldHaveCalled).toEqual({
        kind: 'cafe24',
        operation: 'product_update',
        method: 'PUT',
        resource: 'product',
      });

      // Config echo still mirrors the real success shape.
      expect(result.config.resource).toBe('product');
      expect(result.config.operation).toBe('product_update');

      // A mocked call reaches no external API, so it leaves no activity log.
      expect(integrationsService.logUsage).not.toHaveBeenCalled();
    });

    it('READ op (GET) — ApiClient IS called normally even in dry-run', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockResolvedValue({
        status: 200,
        body: { products: [{ product_no: 1 }] },
        headers: {},
        retries: 0,
      });

      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1 },
        },
        makeDryRunContext(),
      );

      // GET passes through — real call performed, no dry-run mock.
      expect(apiClient.call).toHaveBeenCalledTimes(1);
      expect(apiClient.call.mock.calls[0][1]).toEqual(
        expect.objectContaining({ method: 'GET' }),
      );
      expect(result.port).toBe('success');
      const output = result.output as { _dryRun?: boolean; response?: unknown };
      expect(output._dryRun).toBeUndefined();
      expect(output.response).toEqual({ products: [{ product_no: 1 }] });
      // A real call is logged as usual.
      expect(integrationsService.logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-cafe24-1' }),
        expect.objectContaining({ status: 'success' }),
      );
    });

    describe('GET listed as state-changing', () => {
      // The list is empty today. List one GET for this test only and remove it after.
      const exceptions = CAFE24_STATE_CHANGING_GET_OPERATION_IDS as Set<string>;
      let added = false;
      beforeEach(() => {
        added = !exceptions.has('product_list');
        exceptions.add('product_list');
      });
      afterEach(() => {
        if (added) exceptions.delete('product_list');
      });

      it('returns the _dryRun mock without calling ApiClient', async () => {
        integrationsService.getForExecution.mockResolvedValue(
          makeIntegration(),
        );

        const result = await handler.execute(
          null,
          {
            integrationId: 'id',
            resource: 'product',
            operation: 'product_list',
            fields: { shop_no: 1 },
          },
          makeDryRunContext(),
        );

        expect(apiClient.call).not.toHaveBeenCalled();
        expect(integrationsService.logUsage).not.toHaveBeenCalled();
        expect(result.port).toBe('success');
        expect(result.output).toEqual({
          _dryRun: true,
          skippedReason: 'dry-run mode',
          wouldHaveCalled: {
            kind: 'cafe24',
            operation: 'product_list',
            method: 'GET',
            resource: 'product',
          },
        });
      });
    });

    it('non-dry-run WRITE op — unchanged, real ApiClient call performed', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockResolvedValue({
        status: 200,
        body: {},
        headers: {},
        retries: 0,
      });

      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_update',
          fields: {
            product_no: 1001,
            product_name: 'New name',
            price: '10000.00',
          },
        },
        makeContext(),
      );

      expect(apiClient.call).toHaveBeenCalledTimes(1);
      expect(apiClient.call.mock.calls[0][1]).toEqual(
        expect.objectContaining({ method: 'PUT' }),
      );
      expect(result.port).toBe('success');
      const output = result.output as { _dryRun?: boolean };
      expect(output._dryRun).toBeUndefined();
    });
  });

  // [노드 취소](CLE-EXEC-CANCEL-NODES#fetch-자체-타임아웃과의-연쇄) — the handler is the only place that knows the
  // execution's abortSignal; if it stops forwarding it, the client's cascade
  // becomes dead code and nothing else fails. Pinned here for that reason.
  describe('abortSignal forwarding (CLE-EXEC-CANCEL 「fetch 자체 타임아웃과의 연쇄」)', () => {
    it('rethrows AbortError so the ENGINE can classify the node as cancelled', async () => {
      // The client rethrows AbortError (bypassing its transport wrapper), but
      // that only matters if the handler lets it through too. Swallowing it here
      // maps to `port:'error'` + `*_TRANSPORT_FAILED`, and rule 19's `cancelled`
      // classification in `executeNode` is never reached — so the node is
      // recorded `failed` and no `execution.node.cancelled` event fires.
      //
      // Forwarding the signal (tested above) is only half the wiring; this is
      // the other half, and it is invisible from the client's own suite.
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      const abortErr = Object.assign(new Error('aborted'), {
        name: 'AbortError',
      });
      apiClient.call.mockRejectedValue(abortErr);

      await expect(
        handler.execute(
          null,
          {
            integrationId: 'id',
            resource: 'product',
            operation: 'product_list',
            fields: { shop_no: 1 },
          },
          makeContext(),
        ),
      ).rejects.toMatchObject({ name: 'AbortError' });
    });

    // The shared `isAbortErrorLike` matches on `name`, so an AbortError that is
    // not an `Error` instance (another realm's DOMException under jest's VM)
    // passes through too. The old `instanceof Error` check dropped it into
    // `*_TRANSPORT_FAILED`. One test per catch: the API call has its own catch,
    // and a failure before it reaches only the outer one.
    it('rethrows an AbortError that is not an Error instance (API call)', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      const foreign = { name: 'AbortError', message: 'aborted' };
      expect(foreign instanceof Error).toBe(false);
      apiClient.call.mockRejectedValue(foreign);

      await expect(
        handler.execute(
          null,
          {
            integrationId: 'id',
            resource: 'product',
            operation: 'product_list',
            fields: { shop_no: 1 },
          },
          makeContext(),
        ),
      ).rejects.toBe(foreign);
    });

    it('rethrows an AbortError that is not an Error instance (before the API call)', async () => {
      const foreign = { name: 'AbortError', message: 'aborted' };
      integrationsService.getForExecution.mockRejectedValue(foreign);

      await expect(
        handler.execute(
          null,
          {
            integrationId: 'id',
            resource: 'product',
            operation: 'product_list',
            fields: { shop_no: 1 },
          },
          makeContext(),
        ),
      ).rejects.toBe(foreign);
    });

    it('still maps ordinary transport failures to the error port', async () => {
      // The boundary: only AbortError bypasses D4. A real transport fault must
      // keep returning an error-port output rather than throwing.
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockRejectedValue(new Error('ECONNRESET'));

      const result = await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1 },
        },
        makeContext(),
      );
      expect(result.output.error).toBeDefined();
    });

    it('passes context.abortSignal into the client call', async () => {
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockResolvedValue({ status: 200, body: { ok: true } });
      const controller = new AbortController();

      await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1 },
        },
        { ...makeContext(), abortSignal: controller.signal },
      );

      expect(apiClient.call).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ signal: controller.signal }),
      );
    });

    it('passes undefined when the execution has no abortSignal', async () => {
      // The boundary: forwarding must not invent a signal, or callers outside a
      // node run would gain one they never set.
      integrationsService.getForExecution.mockResolvedValue(makeIntegration());
      apiClient.call.mockResolvedValue({ status: 200, body: { ok: true } });

      await handler.execute(
        null,
        {
          integrationId: 'id',
          resource: 'product',
          operation: 'product_list',
          fields: { shop_no: 1 },
        },
        makeContext(),
      );

      // 키가 없거나 값이 undefined 면 신호를 만들어 넣지 않은 것이다.
      const options = apiClient.call.mock.calls[0][1] as { signal?: unknown };
      expect(options.signal).toBeUndefined();
    });
  });
});

// 워크스페이스 컨텍스트 누락은 배포 구성 에러라 공통 코드 `INTEGRATION_SERVICE_UNAVAILABLE` 로 에러 포트에 나간다.
// 통합을 조회하지 않고 얻은 통합도 없어 활동 로그를 남기지 않는다(CLE-NODE-INT-COMMON-ERROR, CLE-T-MYDNQN).
describe('Cafe24Handler — 워크스페이스 컨텍스트 누락', () => {
  it('INTEGRATION_SERVICE_UNAVAILABLE 로 에러 포트에 보내고 통합을 조회하지 않는다', async () => {
    const integrationsService = {
      getForExecution: jest.fn(),
      logUsage: jest.fn().mockResolvedValue(undefined),
    };
    const apiClient = { call: jest.fn() };
    const handler = new Cafe24Handler(
      integrationsService as never,
      apiClient as unknown as Cafe24ApiClient,
    );
    const context = makeContext();
    context.variables = {};
    const result = (await handler.execute(
      null,
      {
        integrationId: 'int-1',
        resource: 'product',
        operation: 'product_list',
        fields: { shop_no: 1 },
      },
      context,
    )) as unknown as { port: string; output: { error: { code: string } } };
    expect(result.port).toBe('error');
    expect(result.output.error.code).toBe('INTEGRATION_SERVICE_UNAVAILABLE');
    expect(integrationsService.getForExecution).not.toHaveBeenCalled();
    expect(integrationsService.logUsage).not.toHaveBeenCalled();
    expect(apiClient.call).not.toHaveBeenCalled();
  });
});
