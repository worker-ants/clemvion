import type { LookupAddress } from 'node:dns';
import { lookup } from 'node:dns/promises';
import { Logger } from '@nestjs/common';
import { HttpRequestHandler, extractApiPath } from './http-request.handler.js';
import {
  SSRF_BLOCKED_CLIENT_MESSAGE,
  SSRF_GUARD_FAILED_CLIENT_MESSAGE,
  SsrfBlockedError,
  assertSafeOutboundUrl,
  safeOutboundDispatcher,
} from '../../../common/utils/ssrf/outbound-guard.js';
import { ExecutionContext } from '../../core/node-handler.interface.js';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';
import { setEnvForEach, withEnv } from '../../../shared/testing/env';

// 가드는 **실물 그대로** 쓴다(아래 차단 테스트들이 실제 대역 판정을 본다) — `jest.fn` 으로 감싸기만 해 한 테스트에서만
// «판정 아닌 오류» 를 주입한다. `SsrfBlockedError` 도 실물이라 핸들러의 판정 분기가 그대로 동작한다.
jest.mock('../../../common/utils/ssrf/outbound-guard.js', () => {
  const actual = jest.requireActual(
    '../../../common/utils/ssrf/outbound-guard.js',
  );
  return {
    ...actual,
    assertSafeOutboundUrl: jest.fn(actual.assertSafeOutboundUrl),
  };
});

// DNS 는 가짜로 둔다. 실물 해석 가드(`assertSafeOutboundHostResolved`)는 literal IP · localhost 가 아닌 호스트마다
// `lookup` 을 부르고 시한이 없다. 그래서 DNS 가 느린 환경에서는 `api.example.com` 을 쓰는 테스트가 jest 시한(5초)을
// 넘겨 flaky 가 된다(NERV Task `CLE-T-WC482N`). 기본값은 공인 주소 하나로 답하게 해 가드를 통과시키고, 해석 결과로
// 막는 경로는 테스트마다 따로 정한다. `outbound-guard.spec.ts` · `http-redirect.spec.ts` 와 같은 이유다.
jest.mock('node:dns/promises', () => ({
  lookup: jest.fn(),
}));
// 가드는 `lookup(host, { all: true })` 오버로드만 쓴다 — `jest.mocked(lookup)` 은 단일 주소 오버로드로 잡혀 배열을 거부한다.
const mockedLookup = lookup as unknown as jest.MockedFunction<
  (hostname: string, options: { all: true }) => Promise<LookupAddress[]>
>;
const PUBLIC_ADDRESS: LookupAddress = { address: '93.184.216.34', family: 4 };

beforeEach(() => {
  mockedLookup.mockReset();
  mockedLookup.mockResolvedValue([PUBLIC_ADDRESS]);
});

function makeContext(rawConfig?: Record<string, unknown>): ExecutionContext {
  return {
    executionId: 'exec-1',
    workflowId: 'wf-1',
    variables: {},
    nodeOutputCache: {},
    structuredOutputCache: {},
    engineResolvedConfigCache: {},
    conversationThread: createEmptyConversationThread(),
    recursionDepth: 0,
    ...(rawConfig ? { rawConfig: Object.freeze({ ...rawConfig }) } : {}),
  };
}

// 차단 테스트는 가드가 켜진 상태를 가정한다. 바깥 환경에서 `ALLOW_PRIVATE_HOST_TARGETS` 를 켜 두어도 테스트마다 꺼진 값에서
// 시작하고 끝나면 되돌린다(CLE-T-F4Z845).
setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: undefined });

describe('HttpRequestHandler', () => {
  let handler: HttpRequestHandler;
  const context: ExecutionContext = {
    executionId: 'exec-1',
    workflowId: 'wf-1',
    variables: {},
    nodeOutputCache: {},
    structuredOutputCache: {},
    engineResolvedConfigCache: {},
    conversationThread: createEmptyConversationThread(),
    recursionDepth: 0,
  };

  beforeEach(() => {
    handler = new HttpRequestHandler();
  });

  describe('validate', () => {
    it('should pass with valid method and url', () => {
      const result = handler.validate({
        method: 'GET',
        url: 'https://api.example.com',
      });
      expect(result.valid).toBe(true);
      expect(result.errors).toHaveLength(0);
    });

    it('should accept missing method (schema default is GET)', () => {
      const result = handler.validate({ url: 'https://api.example.com' });
      expect(result.valid).toBe(true);
    });

    it('should fail when url is missing', () => {
      const result = handler.validate({ method: 'GET' });
      expect(result.valid).toBe(false);
      // Schema warningRule "URL must be entered." fires.
      expect(result.errors.some((e) => e.includes('URL'))).toBe(true);
    });

    it('should fail with invalid method', () => {
      const result = handler.validate({
        method: 'INVALID',
        url: 'https://api.example.com',
      });
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('method');
    });

    it('should fail with negative timeout', () => {
      const result = handler.validate({
        method: 'GET',
        url: 'https://api.example.com',
        timeout: -1,
      });
      expect(result.valid).toBe(false);
      expect(result.errors[0]).toContain('timeout');
    });

    it('should accept all valid HTTP methods', () => {
      const methods = [
        'GET',
        'POST',
        'PUT',
        'PATCH',
        'DELETE',
        'HEAD',
        'OPTIONS',
      ];
      for (const method of methods) {
        const result = handler.validate({
          method,
          url: 'https://api.example.com',
        });
        expect(result.valid).toBe(true);
      }
    });
  });

  describe('execute', () => {
    let originalFetch: typeof global.fetch;

    beforeEach(() => {
      originalFetch = global.fetch;
    });

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('sanitizes embedded URL credentials on config echo (CONVENTIONS §7)', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: jest.fn().mockResolvedValue('ok'),
        json: jest.fn().mockResolvedValue({}),
        headers: { get: jest.fn().mockReturnValue(null) },
      });

      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://secret:p4ss@api.example.com/data',
          responseType: 'text',
        },
        context,
      )) as unknown as { config: { url: string } };

      expect(result.config.url).not.toContain('secret');
      expect(result.config.url).not.toContain('p4ss');
      expect(result.config.url).toContain('api.example.com');
    });

    // CONVENTIONS Principle 7 D1 — config echo enumerates schema fields only;
    // a non-schema (credential-shaped) field injected into rawConfig must NOT
    // leak into output.config (spread `{ ...rawConfig }` would have leaked it).
    it('does not echo non-schema credential-shaped config fields (Principle 7 D1)', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: jest.fn().mockResolvedValue('ok'),
        json: jest.fn().mockResolvedValue({}),
        headers: { get: jest.fn().mockReturnValue(null) },
      });
      const ctx = makeContext({
        method: 'GET',
        url: 'https://api.example.com/data',
        apiKey: 'SUPER_SECRET_KEY',
        authToken: 'LEAKED_TOKEN',
      });
      const result = (await handler.execute(
        null,
        { method: 'GET', url: 'https://api.example.com/data' },
        ctx,
      )) as unknown as { config: Record<string, unknown> };
      expect(result.config).not.toHaveProperty('apiKey');
      expect(result.config).not.toHaveProperty('authToken');
      expect(JSON.stringify(result.config)).not.toContain('SUPER_SECRET_KEY');
      // legit schema fields are still echoed
      expect(result.config.method).toBe('GET');
      expect(result.config.url).toContain('api.example.com');
    });

    it('should return success port on 2xx response', async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({ data: 'test' }),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      const result = (await handler.execute(
        null,
        { method: 'GET', url: 'https://api.example.com/data' },
        context,
      )) as unknown as {
        port: string;
        output: { response: unknown };
        meta: { statusCode: number; durationMs: number };
      };

      expect(result.port).toBe('success');
      expect(result.output.response).toEqual({ data: 'test' });
      expect(result.meta.statusCode).toBe(200);
      expect(typeof result.meta.durationMs).toBe('number');
    });

    it('should return error port on non-2xx response', async () => {
      const mockResponse = {
        ok: false,
        status: 404,
        json: jest.fn().mockResolvedValue({ error: 'not found' }),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      const result = (await handler.execute(
        null,
        { method: 'GET', url: 'https://api.example.com/missing' },
        context,
      )) as unknown as {
        port: string;
        output: { response: unknown };
        meta: { statusCode: number };
      };

      expect(result.port).toBe('error');
      expect(result.meta.statusCode).toBe(404);
    });

    it('should return error port on network failure', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('Network error'));

      const result = (await handler.execute(
        null,
        { method: 'GET', url: 'https://api.example.com/fail' },
        context,
      )) as unknown as {
        port: string;
        output: Record<string, unknown> & {
          error: { code: string; message: string };
        };
        meta: { statusCode: number };
      };

      expect(result.port).toBe('error');
      expect(result.output.error.code).toBe('HTTP_TRANSPORT_FAILED');
      expect(result.output.error.message).toBe('Network error');
      // 옛 호환 필드 `output.response: { error }` 는 걷었다(CLE-T-RR16EK). 응답이
      // 없으니 `response` · `responseHeaders` 둘 다 키가 없다.
      expect(result.output).not.toHaveProperty('response');
      expect(result.output).not.toHaveProperty('responseHeaders');
      expect(result.meta.statusCode).toBe(0);
    });

    it('should append array-shaped query params to URL', async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/data',
          queryParams: [
            { key: 'page', value: '1' },
            { key: 'limit', value: '10' },
          ],
        },
        context,
      );

      const calledUrl = (global.fetch as jest.Mock).mock.calls[0][0] as string;
      expect(calledUrl).toContain('page=1');
      expect(calledUrl).toContain('limit=10');
    });

    it('should send array-shaped user headers to fetch', async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/data',
          headers: [
            { key: 'Authorization', value: 'Bearer mytoken' },
            { key: 'X-Custom', value: 'custom-value' },
          ],
        },
        context,
      );

      const args = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
      const headers = args.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer mytoken');
      expect(headers['X-Custom']).toBe('custom-value');
      // Array indices must not leak through as header names.
      expect(headers['0']).toBeUndefined();
      expect(headers['1']).toBeUndefined();
    });

    it('should drop header rows with empty keys', async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/data',
          headers: [
            { key: '', value: 'ignored' },
            { key: '   ', value: 'ignored-too' },
            { key: 'X-Keep', value: 'yes' },
          ],
        },
        context,
      );

      const args = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
      const headers = args.headers as Record<string, string>;
      expect(Object.keys(headers)).toEqual(['X-Keep']);
      expect(headers['X-Keep']).toBe('yes');
    });

    it('should drop query param rows with empty keys', async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/data',
          queryParams: [
            { key: '', value: 'skip' },
            { key: '   ', value: 'skip' },
            { key: 'keep', value: 'yes' },
          ],
        },
        context,
      );

      const url = (global.fetch as jest.Mock).mock.calls[0][0] as string;
      expect(url).toContain('keep=yes');
      expect(url).not.toContain('skip');
    });

    it('should accept legacy Record-shaped headers and queryParams', async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/data',
          headers: { 'X-Legacy': 'on' },
          queryParams: { page: '1' },
        },
        context,
      );

      const url = (global.fetch as jest.Mock).mock.calls[0][0] as string;
      const args = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
      expect(url).toContain('page=1');
      expect((args.headers as Record<string, string>)['X-Legacy']).toBe('on');
    });

    it('should strip CRLF from header keys and values (injection guard)', async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/data',
          headers: [{ key: 'X-Safe\r\nX-Injected', value: 'ok\r\nEvil: yes' }],
        },
        context,
      );

      const args = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
      const headers = args.headers as Record<string, string>;
      expect(headers['X-SafeX-Injected']).toBe('okEvil: yes');
      expect(headers['X-Injected']).toBeUndefined();
      expect(headers['Evil']).toBeUndefined();
    });

    it('should treat legacy bodyType "form" as x-www-form-urlencoded', async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await handler.execute(
        null,
        {
          method: 'POST',
          url: 'https://api.example.com/form',
          bodyType: 'form',
          body: { name: 'alice' },
        },
        context,
      );

      const args = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
      const headers = args.headers as Record<string, string>;
      expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded');
      expect(args.body).toBe('name=alice');
    });

    it('should send x-www-form-urlencoded body with correct content-type', async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await handler.execute(
        null,
        {
          method: 'POST',
          url: 'https://api.example.com/form',
          bodyType: 'x-www-form-urlencoded',
          body: { name: 'alice', age: 30 },
        },
        context,
      );

      const args = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
      const headers = args.headers as Record<string, string>;
      expect(headers['Content-Type']).toBe('application/x-www-form-urlencoded');
      expect(args.body).toBe('name=alice&age=30');
    });

    it('should send form-data body and omit explicit Content-Type', async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await handler.execute(
        null,
        {
          method: 'POST',
          url: 'https://api.example.com/upload',
          bodyType: 'form-data',
          body: { field: 'value' },
        },
        context,
      );

      const args = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
      expect(args.body).toBeInstanceOf(FormData);
      expect((args.body as FormData).get('field')).toBe('value');
      const headers = args.headers as Record<string, string>;
      expect(headers['Content-Type']).toBeUndefined();
    });

    it('should send JSON body for POST requests', async () => {
      const mockResponse = {
        ok: true,
        status: 201,
        json: jest.fn().mockResolvedValue({ id: 1 }),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      await handler.execute(
        null,
        {
          method: 'POST',
          url: 'https://api.example.com/data',
          body: { name: 'test' },
        },
        context,
      );

      const fetchArgs = (global.fetch as jest.Mock).mock
        .calls[0][1] as RequestInit;
      expect(fetchArgs.body).toBe(JSON.stringify({ name: 'test' }));
    });

    it('should handle text response type', async () => {
      const mockResponse = {
        ok: true,
        status: 200,
        text: jest.fn().mockResolvedValue('plain text response'),
      };
      global.fetch = jest.fn().mockResolvedValue(mockResponse);

      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/text',
          responseType: 'text',
        },
        context,
      )) as unknown as { port: string; output: { response: unknown } };

      expect(result.port).toBe('success');
      expect(result.output.response).toBe('plain text response');
    });

    // Re-run dry-run (spec/5-system/13-replay-rerun.md §7) — when
    // `context.variables.__dryRun === true` the handler must NOT perform the
    // real HTTP call and instead return a success-shaped dry-run mock.
    describe('dry-run (__dryRun)', () => {
      function dryRunContext(): ExecutionContext {
        return {
          executionId: 'exec-1',
          workflowId: 'wf-1',
          variables: { __dryRun: true },
          nodeOutputCache: {},
          structuredOutputCache: {},
          engineResolvedConfigCache: {},
          conversationThread: createEmptyConversationThread(),
          recursionDepth: 0,
        };
      }

      it('returns a dry-run mock on success port and performs NO fetch', async () => {
        const fetchSpy = jest.fn();
        global.fetch = fetchSpy as unknown as typeof global.fetch;

        const result = (await handler.execute(
          null,
          {
            method: 'POST',
            url: 'https://api.example.com/orders',
            body: { sku: 'ABC', qty: 2 },
            bodyType: 'json',
          },
          dryRunContext(),
        )) as unknown as {
          port: string;
          config: { url: string };
          output: {
            _dryRun: boolean;
            skippedReason: string;
            wouldHaveCalled: {
              kind: string;
              method: string;
              url: string;
              bodyPreview?: string;
            };
          };
        };

        // No real call.
        expect(fetchSpy).not.toHaveBeenCalled();
        // Success-shaped output (mirrors the normal 2xx return).
        expect(result.port).toBe('success');
        expect(result.config.url).toBe('https://api.example.com/orders');
        // Dry-run mock contract (§7.2).
        expect(result.output._dryRun).toBe(true);
        expect(result.output.wouldHaveCalled.kind).toBe('http_request');
        expect(result.output.wouldHaveCalled.method).toBe('POST');
        expect(result.output.wouldHaveCalled.url).toBe(
          'https://api.example.com/orders',
        );
        // bodyPreview reflects the JSON-serialized request body.
        expect(result.output.wouldHaveCalled.bodyPreview).toContain('ABC');
      });

      it('skips SSRF host checks in dry-run (no throw, no fetch) for blocked hosts', async () => {
        const fetchSpy = jest.fn();
        global.fetch = fetchSpy as unknown as typeof global.fetch;
        const { service } = (() => {
          const getForExecution = jest.fn().mockResolvedValue({
            id: 'int-1',
            name: 'API',
            serviceType: 'http',
            authType: 'bearer_token',
            status: 'connected',
            credentials: { token: 't' },
          });
          const logUsage = jest.fn().mockResolvedValue(undefined);
          return { service: { getForExecution, logUsage } };
        })();
        const authedHandler = new HttpRequestHandler(service as never);

        const ctx: ExecutionContext = {
          executionId: 'exec-1',
          workflowId: 'wf-1',
          variables: { __dryRun: true, __workspaceId: 'ws-1' },
          nodeOutputCache: {},
          structuredOutputCache: {},
          engineResolvedConfigCache: {},
          conversationThread: createEmptyConversationThread(),
          recursionDepth: 0,
        };

        const result = (await authedHandler.execute(
          null,
          {
            method: 'GET',
            // would normally be SSRF-blocked (link-local metadata endpoint)
            url: 'http://169.254.169.254/latest/meta-data/',
            authentication: 'integration',
            integrationId: 'int-1',
          },
          ctx,
        )) as unknown as {
          port: string;
          output: { _dryRun: boolean; wouldHaveCalled: { kind: string } };
        };

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(result.port).toBe('success');
        expect(result.output._dryRun).toBe(true);
        expect(result.output.wouldHaveCalled.kind).toBe('http_request');
      });

      it('does NOT leak integration credential query params (custom key) in wouldHaveCalled.url', async () => {
        const fetchSpy = jest.fn();
        global.fetch = fetchSpy as unknown as typeof global.fetch;
        const getForExecution = jest.fn().mockResolvedValue({
          id: 'int-1',
          name: 'API',
          serviceType: 'http',
          authType: 'api_key',
          status: 'connected',
          // custom key name 'apptoken' — NOT in the URL credential blacklist,
          // so only capturing the pre-credential URL prevents the leak.
          credentials: {
            location: 'query',
            key_name: 'apptoken',
            value: 'SECRET123',
          },
        });
        const logUsage = jest.fn().mockResolvedValue(undefined);
        const authedHandler = new HttpRequestHandler({
          getForExecution,
          logUsage,
        } as never);

        const ctx: ExecutionContext = {
          executionId: 'exec-1',
          workflowId: 'wf-1',
          variables: { __dryRun: true, __workspaceId: 'ws-1' },
          nodeOutputCache: {},
          structuredOutputCache: {},
          engineResolvedConfigCache: {},
          conversationThread: createEmptyConversationThread(),
          recursionDepth: 0,
        };

        const result = (await authedHandler.execute(
          null,
          {
            method: 'GET',
            url: 'https://api.example.com/data',
            authentication: 'integration',
            integrationId: 'int-1',
          },
          ctx,
        )) as unknown as {
          output: { wouldHaveCalled: { url: string } };
        };

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(result.output.wouldHaveCalled.url).not.toContain('SECRET123');
        expect(result.output.wouldHaveCalled.url).not.toContain('apptoken');
      });

      it('omits bodyPreview when there is no request body (GET)', async () => {
        const fetchSpy = jest.fn();
        global.fetch = fetchSpy as unknown as typeof global.fetch;

        const result = (await handler.execute(
          null,
          { method: 'GET', url: 'https://api.example.com/data' },
          dryRunContext(),
        )) as unknown as {
          output: { wouldHaveCalled: { bodyPreview?: string } };
        };

        expect(fetchSpy).not.toHaveBeenCalled();
        expect(result.output.wouldHaveCalled.bodyPreview).toBeUndefined();
      });

      it('normal (non-dry-run) behavior is unchanged — fetch IS called', async () => {
        const fetchSpy = jest.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: jest.fn().mockResolvedValue({ ok: true }),
        });
        global.fetch = fetchSpy as unknown as typeof global.fetch;

        const result = (await handler.execute(
          null,
          { method: 'GET', url: 'https://api.example.com/data' },
          context, // variables: {} — no __dryRun
        )) as unknown as {
          port: string;
          output: { _dryRun?: boolean };
        };

        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(result.port).toBe('success');
        expect(result.output._dryRun).toBeUndefined();
      });
    });
  });

  describe('integration-backed authentication', () => {
    const contextWithWorkspace: ExecutionContext = {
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

    function makeService(
      authType: string,
      credentials: Record<string, unknown>,
    ) {
      const logUsage = jest.fn().mockResolvedValue(undefined);
      const getForExecution = jest.fn().mockResolvedValue({
        id: 'int-1',
        name: 'API',
        serviceType: 'http',
        authType,
        status: 'connected',
        credentials,
      });
      return { service: { getForExecution, logUsage }, logUsage };
    }

    beforeEach(() => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({ ok: true }),
      });
    });

    it('attaches bearer token from integration credentials', async () => {
      const { service, logUsage } = makeService('bearer_token', {
        token: 'abc',
      });
      const handler = new HttpRequestHandler(service as never);
      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/me',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      );
      const args = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
      expect((args.headers as Record<string, string>).Authorization).toBe(
        'Bearer abc',
      );
      expect(logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-1' }),
        expect.objectContaining({ status: 'success' }),
      );
    });

    it('merges user-provided headers with integration credential headers', async () => {
      const { service } = makeService('bearer_token', { token: 'abc' });
      const handler = new HttpRequestHandler(service as never);
      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/me',
          authentication: 'integration',
          integrationId: 'int-1',
          headers: [{ key: 'X-Request-Id', value: 'req-42' }],
        },
        contextWithWorkspace,
      );
      const args = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
      const headers = args.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer abc');
      expect(headers['X-Request-Id']).toBe('req-42');
    });

    it('prioritizes integration credential headers over user headers', async () => {
      const { service } = makeService('bearer_token', { token: 'real' });
      const handler = new HttpRequestHandler(service as never);
      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/me',
          authentication: 'integration',
          integrationId: 'int-1',
          headers: [{ key: 'Authorization', value: 'Bearer attacker' }],
        },
        contextWithWorkspace,
      );
      const args = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
      const headers = args.headers as Record<string, string>;
      expect(headers.Authorization).toBe('Bearer real');
    });

    it('places API key in header when location=header', async () => {
      const { service } = makeService('api_key', {
        location: 'header',
        key_name: 'X-Api-Key',
        value: 'secret',
      });
      const handler = new HttpRequestHandler(service as never);
      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/x',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      );
      const args = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
      expect((args.headers as Record<string, string>)['X-Api-Key']).toBe(
        'secret',
      );
    });

    it('places API key in query when location=query', async () => {
      const { service } = makeService('api_key', {
        location: 'query',
        key_name: 'token',
        value: 'abc',
      });
      const handler = new HttpRequestHandler(service as never);
      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/x',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      );
      const url = (global.fetch as jest.Mock).mock.calls[0][0] as string;
      expect(url).toContain('token=abc');
    });

    it('uses base_url when URL is relative', async () => {
      const { service } = makeService('bearer_token', {
        token: 't',
        base_url: 'https://api.example.com',
      });
      const handler = new HttpRequestHandler(service as never);
      await handler.execute(
        null,
        {
          method: 'GET',
          url: '/me',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      );
      const url = (global.fetch as jest.Mock).mock.calls[0][0] as string;
      expect(url).toBe('https://api.example.com/me');
    });

    it('builds basic auth header', async () => {
      const { service } = makeService('basic', {
        username: 'u',
        password: 'p',
      });
      const handler = new HttpRequestHandler(service as never);
      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/x',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      );
      const args = (global.fetch as jest.Mock).mock.calls[0][1] as RequestInit;
      const expected = `Basic ${Buffer.from('u:p').toString('base64')}`;
      expect((args.headers as Record<string, string>).Authorization).toBe(
        expected,
      );
    });

    it('rejects when authentication=integration without integrationId', () => {
      const { service } = makeService('bearer_token', { token: 't' });
      const handler = new HttpRequestHandler(service as never);
      const result = handler.validate({
        method: 'GET',
        url: 'https://x',
        authentication: 'integration',
      });
      expect(result.valid).toBe(false);
      void service;
    });

    it('blocks outbound requests to private IPv4 ranges', async () => {
      const { service, logUsage } = makeService('bearer_token', { token: 't' });
      const handler = new HttpRequestHandler(service as never);
      // D4 (2026-05-17) — SSRF 차단이 throw 대신 port:'error' + HTTP_BLOCKED 로 라우팅.
      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'http://169.254.169.254/latest/meta-data/',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      )) as unknown as Record<string, unknown>;
      expect(result.port).toBe('error');
      const output = result.output as {
        error: { code: string; message: string };
      };
      expect(output.error.code).toBe('HTTP_BLOCKED');
      // 정찰 면 축소 — output.error.message 는 차단된 host/IP 미노출 일반화 문구.
      expect(output.error.message).toBe('Request blocked by SSRF policy.');
      expect(logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-1' }),
        expect.objectContaining({
          status: 'failed',
          // usage 로그 message 도 일반화 — Activity API(GET /integrations/:id/activity)로
          // workspace 사용자에게 노출되므로 host/IP 미포함이어야 한다 (ai-review WARNING).
          error: expect.objectContaining({
            code: 'HTTP_BLOCKED',
            message: 'Request blocked by SSRF policy.',
          }),
        }),
      );
    });

    /**
     * 가드가 던지는 «판정» 은 `SsrfBlockedError` 하나뿐이다. 그 밖의 오류는 가드의 고장이지 차단이 아니므로 `HTTP_BLOCKED`
     * (= 사용자에게 «당신의 URL 이 SSRF 정책에 막혔다») 로 보고하면 거짓이고, Activity 로그에도 그 거짓이 남는다. 분류되지
     * 않은 실패(`INTEGRATION_CALL_FAILED`, 공통 §4.2)로 돌린다 — 자격증명 resolve 실패가 쓰는 preflight 경로와 같다.
     */
    it('가드가 판정 아닌 오류를 던지면 HTTP_BLOCKED 가 아니라 INTEGRATION_CALL_FAILED', async () => {
      const { service, logUsage } = makeService('bearer_token', { token: 't' });
      const handler = new HttpRequestHandler(service as never);
      (assertSafeOutboundUrl as unknown as jest.Mock).mockImplementationOnce(
        () => {
          throw new TypeError('hostname.toLowerCase is not a function');
        },
      );

      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/v1/me',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      )) as unknown as Record<string, unknown>;

      expect(result.port).toBe('error');
      const output = result.output as {
        error: { code: string; message: string };
      };
      expect(output.error.code).toBe('INTEGRATION_CALL_FAILED');
      // 원문은 서버 로그에만 남기고 고정 문구를 내보낸다(CLE-T-E991S1). 차단 판정의 일반화 문구와 같은 규칙이다.
      expect(output.error.message).toBe('The outbound address check failed.');
      expect(output.error.message).toBe(SSRF_GUARD_FAILED_CLIENT_MESSAGE);
      expect(JSON.stringify(output.error)).not.toContain('toLowerCase');
      expect(logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-1' }),
        expect.objectContaining({
          status: 'failed',
          error: {
            code: 'INTEGRATION_CALL_FAILED',
            message: 'The outbound address check failed.',
          },
        }),
      );
    });

    /**
     * 리다이렉트 홉 검사에서 가드가 고장 나도 preflight 와 같은 코드 · 문구로 나간다(CLE-T-E991S1). 전에는 홉에서만
     * `HTTP_TRANSPORT_FAILED` 였고, 채팅 채널은 이를 «외부 서비스 응답을 받지 못했습니다» 로 전했다.
     */
    it('리다이렉트 홉에서 가드가 판정 아닌 오류를 던져도 INTEGRATION_CALL_FAILED 와 고정 문구', async () => {
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      const urlGuard = assertSafeOutboundUrl as unknown as jest.Mock;
      const actualGuard = jest.requireActual(
        '../../../common/utils/ssrf/outbound-guard.js',
      ).assertSafeOutboundUrl as (u: string) => URL;
      // preflight 는 실물로 통과시키고, 홉 검사에서만 고장을 낸다.
      urlGuard
        .mockImplementationOnce(actualGuard)
        .mockImplementationOnce(() => {
          throw new TypeError('hostname.toLowerCase is not a function');
        });
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: false,
        status: 302,
        headers: {
          get: (h: string) =>
            h.toLowerCase() === 'location'
              ? 'https://cdn.example.net/next'
              : null,
        },
        body: null,
        text: jest.fn(),
        json: jest.fn(),
      });
      const { service, logUsage } = makeService('bearer_token', { token: 't' });
      const handler = new HttpRequestHandler(service as never);

      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/start',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      )) as unknown as Record<string, unknown>;

      expect(result.port).toBe('error');
      const output = result.output as {
        error: { code: string; message: string };
      };
      expect(output.error).toMatchObject({
        code: 'INTEGRATION_CALL_FAILED',
        message: 'The outbound address check failed.',
      });
      expect(logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-1' }),
        expect.objectContaining({
          status: 'failed',
          error: {
            code: 'INTEGRATION_CALL_FAILED',
            message: 'The outbound address check failed.',
          },
        }),
      );
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('hostname.toLowerCase'),
      );
      warnSpy.mockRestore();
    });

    it('blocks localhost by name (D4 — port:error + HTTP_BLOCKED)', async () => {
      const { service } = makeService('bearer_token', { token: 't' });
      const handler = new HttpRequestHandler(service as never);
      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'http://localhost:9000/admin',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      )) as unknown as Record<string, unknown>;
      expect(result.port).toBe('error');
      const output = result.output as {
        error: { code: string; message: string };
      };
      expect(output.error.code).toBe('HTTP_BLOCKED');
      // 정찰 면 축소 — output.error.message 는 차단된 host/IP 미노출 일반화 문구.
      expect(output.error.message).toBe('Request blocked by SSRF policy.');
    });

    // CLE-NODE-INT-COMMON-ERROR — SSRF guard now applies to ALL authentication methods,
    // not just `integration`. `none`/`custom` requests can no longer reach
    // cloud IMDS / private networks unless ALLOW_PRIVATE_HOST_TARGETS=true.
    it('blocks authentication=none requests to cloud IMDS', async () => {
      const { service, logUsage } = makeService('bearer_token', { token: 't' });
      const handler = new HttpRequestHandler(service as never);
      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'http://169.254.169.254/latest/meta-data/',
          authentication: 'none',
        },
        contextWithWorkspace,
      )) as unknown as Record<string, unknown>;
      expect(result.port).toBe('error');
      const output = result.output as {
        error: { code: string; message: string };
      };
      expect(output.error.code).toBe('HTTP_BLOCKED');
      // 정찰 면 축소 — output.error.message 는 차단된 host/IP 미노출 일반화 문구.
      expect(output.error.message).toBe('Request blocked by SSRF policy.');
      // 차단된 IP(169.254.169.254)가 클라이언트 메시지에 노출되지 않아야 한다.
      expect(output.error.message).not.toContain('169.254');
      // `none` auth generates no Usage log (spec §4.2).
      expect(logUsage).not.toHaveBeenCalled();
    });

    // 짝: 같은 SSRF 차단이라도 통합 인증으로 통합을 얻었으면 얻은 통합으로 기록한다(아래 «blocks outbound requests to
    // private IPv4 ranges»). none · custom 인증은 설정에 integrationId 가 남아 있어도 통합을 얻지 않으므로 조회도 기록도
    // 하지 않는다(REQ-INTMGMT-053 · 062).
    it.each(['none', 'custom'])(
      'authentication=%s 는 integrationId 가 남아 있어도 조회 · 기록하지 않는다',
      async (authentication) => {
        const { service, logUsage } = makeService('bearer_token', {
          token: 't',
        });
        const handler = new HttpRequestHandler(service as never);
        const result = (await handler.execute(
          null,
          {
            method: 'GET',
            url: 'http://169.254.169.254/latest/meta-data/',
            authentication,
            integrationId: 'int-1',
          },
          contextWithWorkspace,
        )) as unknown as Record<string, unknown>;
        expect(result.port).toBe('error');
        expect(service.getForExecution).not.toHaveBeenCalled();
        expect(logUsage).not.toHaveBeenCalled();
      },
    );

    it('blocks authentication=custom requests to private RFC1918', async () => {
      const { service } = makeService('bearer_token', { token: 't' });
      const handler = new HttpRequestHandler(service as never);
      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'http://10.0.0.5/internal-admin',
          authentication: 'custom',
        },
        contextWithWorkspace,
      )) as unknown as Record<string, unknown>;
      expect(result.port).toBe('error');
      expect((result.output as { error: { code: string } }).error.code).toBe(
        'HTTP_BLOCKED',
      );
    });

    it('allows none-auth private targets when ALLOW_PRIVATE_HOST_TARGETS=true (opt-out)', async () => {
      await withEnv({ ALLOW_PRIVATE_HOST_TARGETS: 'true' }, async () => {
        global.fetch = jest.fn().mockResolvedValue({
          ok: true,
          status: 200,
          text: jest.fn().mockResolvedValue('ok'),
          json: jest.fn().mockResolvedValue({ ok: true }),
          headers: { get: jest.fn().mockReturnValue(null) },
        });
        const { service } = makeService('bearer_token', { token: 't' });
        const handler = new HttpRequestHandler(service as never);
        const result = (await handler.execute(
          null,
          {
            method: 'GET',
            url: 'http://10.0.0.5/internal-admin',
            authentication: 'none',
          },
          contextWithWorkspace,
        )) as unknown as Record<string, unknown>;
        expect(result.port).toBe('success');
        expect(global.fetch).toHaveBeenCalled();
      });
    });

    // CLE-NODE-INT-COMMON-ERROR — SSRF 가드는 none/custom 포함 전 인증 방식 공통. IMDS·RFC1918·
    // localhost 교차조합을 매트릭스로 단언 (literal IP/localhost fast-path 라 DNS
    // 없이 결정적 차단).
    it.each([
      ['none', 'http://169.254.169.254/latest/meta-data/', 'IMDS'],
      ['none', 'http://10.0.0.5/internal', 'RFC1918'],
      ['none', 'http://localhost:9000/admin', 'localhost'],
      ['custom', 'http://169.254.169.254/latest/meta-data/', 'IMDS'],
      ['custom', 'http://192.168.1.10/internal', 'RFC1918'],
      ['custom', 'http://localhost:5432/db', 'localhost'],
    ])(
      'blocks authentication=%s → %s (%s) with HTTP_BLOCKED',
      async (authentication, url) => {
        const { service } = makeService('bearer_token', { token: 't' });
        const handler = new HttpRequestHandler(service as never);
        const result = (await handler.execute(
          null,
          { method: 'GET', url, authentication },
          contextWithWorkspace,
        )) as unknown as Record<string, unknown>;
        expect(result.port).toBe('error');
        const output = result.output as {
          error: { code: string; message: string };
        };
        expect(output.error.code).toBe('HTTP_BLOCKED');
        // 정찰 면 축소 — output.error.message 는 차단된 host/IP 미노출 일반화 문구.
        expect(output.error.message).toBe('Request blocked by SSRF policy.');
      },
    );

    // DNS rebinding — 이름은 공인 도메인인데 해석 결과가 내부 대역이면 literal 판정을 지나도 해석 가드에서 막힌다.
    // 위 `node:dns/promises` 가짜가 가드에 실제로 닿는지도 이 테스트로 확인한다. 가짜가 빠지면 실제 조회에서 내부 주소가
    // 나오지 않아 요청이 가드를 지나가고 이 테스트가 실패한다.
    it('blocks a public hostname that resolves to a private IP (DNS rebinding) with HTTP_BLOCKED', async () => {
      mockedLookup.mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }]);
      const { service } = makeService('bearer_token', { token: 't' });
      const handler = new HttpRequestHandler(service as never);
      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://rebind.example.com/internal',
          authentication: 'none',
        },
        contextWithWorkspace,
      )) as unknown as Record<string, unknown>;
      expect(result.port).toBe('error');
      const output = result.output as {
        error: { code: string; message: string };
      };
      expect(output.error.code).toBe('HTTP_BLOCKED');
      expect(output.error.message).toBe('Request blocked by SSRF policy.');
      expect(mockedLookup).toHaveBeenCalledWith('rebind.example.com', {
        all: true,
      });
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('blocks redirect to internal host with HTTP_BLOCKED + generalized message (spec §4.2/§6)', async () => {
      // start = 공인 IP(SSRF 통과) → 302 → internal IMDS. manual redirect follow
      // 가 각 hop 을 재검증하므로 redirect 대상 SSRF 차단도 HTTP_BLOCKED 로 라우팅.
      const warnSpy = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      global.fetch = jest.fn().mockResolvedValueOnce({
        ok: false,
        status: 302,
        headers: {
          get: (h: string) =>
            h.toLowerCase() === 'location'
              ? 'http://169.254.169.254/latest/meta-data/'
              : null,
        },
        text: jest.fn(),
        json: jest.fn(),
      });
      const { service, logUsage } = makeService('bearer_token', { token: 't' });
      const handler = new HttpRequestHandler(service as never);
      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'http://93.184.216.34/start',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      )) as unknown as Record<string, unknown>;
      expect(result.port).toBe('error');
      const output = result.output as {
        error: { code: string; message: string };
      };
      expect(output.error.code).toBe('HTTP_BLOCKED');
      expect(output.error.message).toBe('Request blocked by SSRF policy.');
      expect(output.error.message).not.toContain('169.254');
      // 원본 host/IP 는 서버 로그(logger.warn)에만 보존된다.
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('169.254.169.254'),
      );
      // usage 로그(Activity API 노출)는 일반화 — 원본 미포함.
      expect(logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-1' }),
        expect.objectContaining({
          error: expect.objectContaining({
            code: 'HTTP_BLOCKED',
            message: 'Request blocked by SSRF policy.',
          }),
        }),
      );
      warnSpy.mockRestore();
    });

    it('blocks redirect chain exceeding 5 hops with HTTP_BLOCKED (spec §4.2/§6)', async () => {
      // 매 응답이 공인 IP 로 302 → SSRF 는 통과하나 5홉 초과 시 HTTP_BLOCKED.
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 302,
        headers: {
          get: (h: string) =>
            h.toLowerCase() === 'location' ? 'http://93.184.216.34/next' : null,
        },
        text: jest.fn(),
        json: jest.fn(),
      });
      const { service } = makeService('bearer_token', { token: 't' });
      const handler = new HttpRequestHandler(service as never);
      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'http://93.184.216.34/start',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      )) as unknown as Record<string, unknown>;
      expect(result.port).toBe('error');
      const output = result.output as {
        error: { code: string; message: string };
      };
      expect(output.error.code).toBe('HTTP_BLOCKED');
      expect(output.error.message).toBe('Request blocked by SSRF policy.');
      // 첫 요청 + 5홉까지 따라가고, 6번째 리다이렉트에서 멈춘다 — 횟수를 보지 않으면 상한 off-by-one 도 HTTP_BLOCKED 로 끝난다.
      expect(global.fetch).toHaveBeenCalledTimes(6);
    });

    describe('cross-origin redirect hop — integration credentials (CLE-T-FC2BWA)', () => {
      function redirectTo(location: string) {
        return {
          ok: false,
          status: 302,
          headers: {
            get: (h: string) =>
              h.toLowerCase() === 'location' ? location : null,
          },
          text: jest.fn(),
          json: jest.fn(),
        };
      }
      const okResponse = {
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({ ok: true }),
      };

      it('drops the credential headers but keeps user headers when the hop leaves the origin', async () => {
        global.fetch = jest
          .fn()
          .mockResolvedValueOnce(redirectTo('https://cdn.example.net/file'))
          .mockResolvedValueOnce(okResponse);
        const { service } = makeService('bearer_token', {
          token: 'abc',
          default_headers: { 'X-Tenant': 'acme' },
        });
        const handler = new HttpRequestHandler(service as never);

        const result = (await handler.execute(
          null,
          {
            method: 'GET',
            url: 'https://api.example.com/start',
            authentication: 'integration',
            integrationId: 'int-1',
            headers: [{ key: 'X-Request-Id', value: 'req-42' }],
          },
          contextWithWorkspace,
        )) as unknown as Record<string, unknown>;

        expect(result.port).toBe('success');
        const calls = (global.fetch as jest.Mock).mock.calls as [
          string,
          RequestInit,
        ][];
        expect(calls).toHaveLength(2);
        expect(calls[0][1].headers).toMatchObject({
          Authorization: 'Bearer abc',
          'X-Tenant': 'acme',
        });
        expect(calls[1][0]).toBe('https://cdn.example.net/file');
        expect(calls[1][1].headers).toEqual({ 'X-Request-Id': 'req-42' });
      });

      it('keeps the credential headers on a same-origin hop', async () => {
        global.fetch = jest
          .fn()
          .mockResolvedValueOnce(redirectTo('/v2/start'))
          .mockResolvedValueOnce(okResponse);
        const { service } = makeService('bearer_token', { token: 'abc' });
        const handler = new HttpRequestHandler(service as never);

        await handler.execute(
          null,
          {
            method: 'GET',
            url: 'https://api.example.com/start',
            authentication: 'integration',
            integrationId: 'int-1',
          },
          contextWithWorkspace,
        );

        const calls = (global.fetch as jest.Mock).mock.calls as [
          string,
          RequestInit,
        ][];
        expect(calls[1][0]).toBe('https://api.example.com/v2/start');
        expect(calls[1][1].headers).toMatchObject({
          Authorization: 'Bearer abc',
        });
      });

      it('strips the query API key from a cross-origin hop URL', async () => {
        global.fetch = jest
          .fn()
          .mockResolvedValueOnce(
            redirectTo('https://cdn.example.net/file?token=abc&v=2'),
          )
          .mockResolvedValueOnce(okResponse);
        const { service } = makeService('api_key', {
          location: 'query',
          key_name: 'token',
          value: 'abc',
        });
        const handler = new HttpRequestHandler(service as never);

        await handler.execute(
          null,
          {
            method: 'GET',
            url: 'https://api.example.com/x',
            authentication: 'integration',
            integrationId: 'int-1',
          },
          contextWithWorkspace,
        );

        const calls = (global.fetch as jest.Mock).mock.calls as [
          string,
          RequestInit,
        ][];
        expect(calls[0][0]).toContain('token=abc');
        expect(calls[1][0]).toBe('https://cdn.example.net/file?v=2');
      });
    });

    // 자격 증명 query 의 이름(`key_name`)은 사용자가 정한다. 이름 목록(`QUERY_PARAM_BLACKLIST`)에 없는 이름이어도
    // 에러 출력의 `details.url` 에 값이 남으면 안 된다(NERV Task `CLE-T-6H2AKH`). `key` 는 목록에 없는 이름이다.
    describe('credential query masking in error details (CLE-T-6H2AKH)', () => {
      const SECRET = 'K3Y-S3CR3T';
      type ErrorResult = {
        port: string;
        output: {
          error: { code: string; details: { url: string } };
        };
      };

      function apiKeyQueryService(keyName = 'key') {
        return makeService('api_key', {
          location: 'query',
          key_name: keyName,
          value: SECRET,
        });
      }

      async function run(
        service: unknown,
        url = 'https://api.example.com/x',
      ): Promise<ErrorResult> {
        const handler = new HttpRequestHandler(service as never);
        return (await handler.execute(
          null,
          {
            method: 'GET',
            url,
            authentication: 'integration',
            integrationId: 'int-1',
          },
          contextWithWorkspace,
        )) as unknown as ErrorResult;
      }

      function expectMasked(
        result: ErrorResult,
        code: string,
        keyName = 'key',
      ) {
        expect(result.port).toBe('error');
        expect(result.output.error.code).toBe(code);
        const detailsUrl = result.output.error.details.url;
        expect(detailsUrl).not.toContain(SECRET);
        expect(new URL(detailsUrl).searchParams.get(keyName)).toBe(
          '[REDACTED]',
        );
      }

      it.each([
        [401, 'HTTP_4XX'],
        [503, 'HTTP_5XX'],
      ])(
        'masks the credential query in details.url on HTTP %d',
        async (status, code) => {
          global.fetch = jest.fn().mockResolvedValue({
            ok: false,
            status,
            statusText: 'Failed',
            json: jest.fn().mockResolvedValue({}),
          });
          const { service, logUsage } = apiKeyQueryService();

          const result = await run(service);

          // 요청에는 키가 실렸다 — 가림은 출력에만 적용한다.
          const sent = (global.fetch as jest.Mock).mock.calls[0][0] as string;
          expect(sent).toContain(`key=${SECRET}`);
          expectMasked(result, code);
          // 첫 인자는 통합 자체라 자격 증명을 원래 품는다. 활동 로그로 남는 것은 두 번째 인자다.
          expect(
            JSON.stringify(logUsage.mock.calls.map((call) => call[1])),
          ).not.toContain(SECRET);
        },
      );

      it('masks the credential query in details.url on transport failure', async () => {
        global.fetch = jest.fn().mockRejectedValue(new Error('ECONNRESET'));
        const { service, logUsage } = apiKeyQueryService();

        const result = await run(service);

        expectMasked(result, 'HTTP_TRANSPORT_FAILED');
        // 첫 인자는 통합 자체라 자격 증명을 원래 품는다. 활동 로그로 남는 것은 두 번째 인자다.
        expect(
          JSON.stringify(logUsage.mock.calls.map((call) => call[1])),
        ).not.toContain(SECRET);
      });

      it('masks the credential query in details.url when the preflight guard blocks', async () => {
        global.fetch = jest.fn();
        const { service } = apiKeyQueryService();

        const result = await run(service, 'https://10.0.0.5/x');

        expect(global.fetch).not.toHaveBeenCalled();
        expectMasked(result, 'HTTP_BLOCKED');
      });

      it('masks the credential query in details.url when the preflight guard breaks', async () => {
        global.fetch = jest.fn();
        jest.mocked(assertSafeOutboundUrl).mockImplementationOnce(() => {
          throw new Error('guard exploded');
        });
        const { service } = apiKeyQueryService();

        const result = await run(service);

        expectMasked(result, 'INTEGRATION_CALL_FAILED');
      });

      it('masks the credential query echoed into the last redirect hop URL', async () => {
        global.fetch = jest
          .fn()
          .mockResolvedValueOnce({
            ok: false,
            status: 302,
            headers: {
              get: (h: string) =>
                h.toLowerCase() === 'location'
                  ? `https://api.example.com/v2/x?key=${SECRET}`
                  : null,
            },
            text: jest.fn(),
            json: jest.fn(),
          })
          .mockResolvedValueOnce({
            ok: false,
            status: 404,
            statusText: 'Not Found',
            json: jest.fn().mockResolvedValue({}),
          });
        const { service } = apiKeyQueryService();

        const result = await run(service);

        expectMasked(result, 'HTTP_4XX');
        expect(result.output.error.details.url).toContain('/v2/x');
      });

      it('masks a credential query name case-insensitively', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          json: jest.fn().mockResolvedValue({}),
        });
        const { service } = apiKeyQueryService('X-Client-Key');

        const result = await run(service);

        expectMasked(result, 'HTTP_4XX', 'X-Client-Key');
      });

      it('masks the credential query even when the request URL cannot be parsed', async () => {
        global.fetch = jest.fn();
        const { service } = apiKeyQueryService();

        const result = await run(service, 'not a url');

        expect(result.port).toBe('error');
        expect(result.output.error.code).toBe('HTTP_BLOCKED');
        expect(result.output.error.details.url).not.toContain(SECRET);
        expect(result.output.error.details.url).toContain('key=%5BREDACTED%5D');
      });

      it('keeps non-credential query values in details.url', async () => {
        global.fetch = jest.fn().mockResolvedValue({
          ok: false,
          status: 400,
          statusText: 'Bad Request',
          json: jest.fn().mockResolvedValue({}),
        });
        const { service } = apiKeyQueryService();

        const result = await run(service, 'https://api.example.com/x?page=2');

        expectMasked(result, 'HTTP_4XX');
        expect(
          new URL(result.output.error.details.url).searchParams.get('page'),
        ).toBe('2');
      });
    });

    describe('userinfo masking in error details (CLE-T-RR16EK)', () => {
      const USERINFO_URL = 'https://alice:pa55w0rd@api.example.com/x';
      type ErrorResult = {
        port: string;
        output: {
          error: { code: string; details: { url: string } };
        };
      };

      async function run(url = USERINFO_URL): Promise<ErrorResult> {
        return (await handler.execute(
          null,
          { method: 'GET', url },
          context,
        )) as unknown as ErrorResult;
      }

      function expectNoUserinfo(result: ErrorResult, code: string) {
        expect(result.port).toBe('error');
        expect(result.output.error.code).toBe(code);
        const detailsUrl = result.output.error.details.url;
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
      ])(
        'strips user:pass@ from details.url on HTTP %d',
        async (status, code) => {
          global.fetch = jest.fn().mockResolvedValue({
            ok: false,
            status,
            statusText: 'Failed',
            headers: new Headers(),
            json: jest.fn().mockResolvedValue({}),
          });

          expectNoUserinfo(await run(), code);
        },
      );

      it('strips user:pass@ from details.url on transport failure', async () => {
        global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));

        expectNoUserinfo(await run(), 'HTTP_TRANSPORT_FAILED');
      });

      it('strips user:pass@ from details.url when the preflight guard blocks', async () => {
        global.fetch = jest.fn();

        const result = await run('https://alice:pa55w0rd@10.0.0.5/x');

        expect(global.fetch).not.toHaveBeenCalled();
        expectNoUserinfo(result, 'HTTP_BLOCKED');
      });
    });

    it('allows custom-auth private targets when ALLOW_PRIVATE_HOST_TARGETS=true (opt-out)', async () => {
      await withEnv({ ALLOW_PRIVATE_HOST_TARGETS: 'true' }, async () => {
        global.fetch = jest.fn().mockResolvedValue({
          ok: true,
          status: 200,
          text: jest.fn().mockResolvedValue('ok'),
          json: jest.fn().mockResolvedValue({ ok: true }),
          headers: { get: jest.fn().mockReturnValue(null) },
        });
        const { service } = makeService('bearer_token', { token: 't' });
        const handler = new HttpRequestHandler(service as never);
        const result = (await handler.execute(
          null,
          {
            method: 'GET',
            url: 'http://192.168.1.10/internal',
            authentication: 'custom',
          },
          contextWithWorkspace,
        )) as unknown as Record<string, unknown>;
        expect(result.port).toBe('success');
        expect(global.fetch).toHaveBeenCalled();
      });
    });

    // dry-run 은 SSRF 가드 이전에 mock 을 반환하므로(실제 fetch 없음) none/custom
    // 사설 대상도 차단되지 않고 success mock 으로 흐른다 (spec §4 step8, 13-replay-rerun §7).
    it.each(['none', 'custom'])(
      'dry-run skips SSRF guard for authentication=%s (no real fetch)',
      async (authentication) => {
        const dryRunContext = {
          ...contextWithWorkspace,
          variables: { __dryRun: true, __workspaceId: 'ws-1' },
        };
        const fetchSpy = jest.fn();
        global.fetch = fetchSpy;
        const { service } = makeService('bearer_token', { token: 't' });
        const handler = new HttpRequestHandler(service as never);
        const result = (await handler.execute(
          null,
          {
            method: 'GET',
            url: 'http://169.254.169.254/latest/meta-data/',
            authentication,
          },
          dryRunContext,
        )) as unknown as {
          port: string;
          output: { _dryRun: boolean; wouldHaveCalled: { kind: string } };
        };
        // mock success, 실제 fetch·차단 없음 + dry-run 계약 단언.
        expect(result.port).toBe('success');
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(result.output._dryRun).toBe(true);
        expect(result.output.wouldHaveCalled.kind).toBe('http_request');
      },
    );

    it('SSRF error path config echo strips URL credentials (Principle 7 D1)', async () => {
      const { service } = makeService('bearer_token', { token: 't' });
      const handler = new HttpRequestHandler(service as never);
      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'http://alice:s3cr3t@10.0.0.5/internal',
          authentication: 'none',
        },
        contextWithWorkspace,
      )) as unknown as {
        config: { url?: string };
        output: { error: { code: string } };
      };
      expect(result.output.error.code).toBe('HTTP_BLOCKED');
      // config echo (Principle 7) 는 차단 경로에서도 URL userinfo 자격증명을 노출하지 않는다.
      // url 이 실제로 echo 됨을 먼저 단언해야 strip 검증이 무의미해지지 않는다 (I5).
      expect(result.config.url).toBeDefined();
      expect(result.config.url).not.toContain('s3cr3t');
      expect(result.config.url).not.toContain('alice');
    });

    it('logs HTTP transport failure with HTTP_TRANSPORT_FAILED', async () => {
      const { service, logUsage } = makeService('bearer_token', { token: 't' });
      global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
      const handler = new HttpRequestHandler(service as never);
      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/x',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      );
      expect(logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-1' }),
        expect.objectContaining({
          status: 'failed',
          error: expect.objectContaining({ code: 'HTTP_TRANSPORT_FAILED' }),
        }),
      );
    });

    it('logs HTTP non-2xx as failed', async () => {
      const { service, logUsage } = makeService('bearer_token', { token: 't' });
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'Server Error',
        json: jest.fn().mockResolvedValue({ error: 'boom' }),
      });
      const handler = new HttpRequestHandler(service as never);
      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/x',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      );
      expect(logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-1' }),
        expect.objectContaining({
          status: 'failed',
          error: expect.objectContaining({ code: 'HTTP_500' }),
        }),
      );
    });

    // W3 — api field value assertion in logUsage (INT-US-05)
    it('passes api.method and api.path to logUsage on success (INT-US-05)', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({ ok: true }),
      });
      const { service, logUsage } = makeService('bearer_token', {
        token: 'abc',
      });
      const handler = new HttpRequestHandler(service as never);
      await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/me',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      );
      expect(logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-1' }),
        expect.objectContaining({
          status: 'success',
          api: expect.objectContaining({
            method: 'GET',
            path: 'api.example.com/me',
          }),
        }),
      );
    });

    it('passes api.method and api.path to logUsage on transport failure (INT-US-05)', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
      const { service, logUsage } = makeService('bearer_token', {
        token: 'abc',
      });
      const handler = new HttpRequestHandler(service as never);
      await handler.execute(
        null,
        {
          method: 'POST',
          url: 'https://api.example.com/orders',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        contextWithWorkspace,
      );
      expect(logUsage).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'int-1' }),
        expect.objectContaining({
          status: 'failed',
          api: expect.objectContaining({
            method: 'POST',
            path: 'api.example.com/orders',
          }),
        }),
      );
    });

    describe('connect-time address guard (CLE-T-BS1WD1)', () => {
      const RESOLVED_INTERNAL = '10.0.0.7';
      type BlockResult = {
        port: string;
        output: {
          error: { code: string; message: string; details: { url: string } };
        };
      };

      function connectTimeBlock(): TypeError {
        return new TypeError('fetch failed', {
          cause: new SsrfBlockedError(
            `hostname "api.example.com" resolved to restricted IP "${RESOLVED_INTERNAL}" at connect time`,
          ),
        });
      }

      function fetchOptionsOf(call: number) {
        return (global.fetch as jest.Mock).mock.calls[
          call
        ][1] as RequestInit & {
          dispatcher?: unknown;
        };
      }

      it('passes the guard dispatcher to the first request and to each redirect hop', async () => {
        global.fetch = jest
          .fn()
          .mockResolvedValueOnce({
            ok: false,
            status: 302,
            headers: {
              get: (h: string) =>
                h.toLowerCase() === 'location'
                  ? 'https://api.example.com/next'
                  : null,
            },
            text: jest.fn(),
            json: jest.fn(),
          })
          .mockResolvedValueOnce({
            ok: true,
            status: 200,
            json: jest.fn().mockResolvedValue({ ok: true }),
          });
        const { service } = makeService('bearer_token', { token: 'abc' });
        const handler = new HttpRequestHandler(service as never);

        await handler.execute(
          null,
          {
            method: 'GET',
            url: 'https://api.example.com/start',
            authentication: 'integration',
            integrationId: 'int-1',
          },
          contextWithWorkspace,
        );

        const guard = safeOutboundDispatcher();
        expect(guard).toBeDefined();
        expect(global.fetch).toHaveBeenCalledTimes(2);
        expect(fetchOptionsOf(0).dispatcher).toBe(guard);
        expect(fetchOptionsOf(1).dispatcher).toBe(guard);
      });

      it('leaves the global dispatcher in place when ALLOW_PRIVATE_HOST_TARGETS=true', async () => {
        await withEnv({ ALLOW_PRIVATE_HOST_TARGETS: 'true' }, async () => {
          await new HttpRequestHandler().execute(
            null,
            { method: 'GET', url: 'https://api.example.com/x' },
            context,
          );

          expect(fetchOptionsOf(0)).not.toHaveProperty('dispatcher');
        });
      });

      it('reports a connect-time block as HTTP_BLOCKED and keeps the address out of output and usage log', async () => {
        global.fetch = jest.fn().mockRejectedValue(connectTimeBlock());
        const warn = jest
          .spyOn(Logger.prototype, 'warn')
          .mockImplementation(() => undefined);
        const { service, logUsage } = makeService('api_key', {
          location: 'query',
          key_name: 'key',
          value: 'K3Y-S3CR3T',
        });
        const handler = new HttpRequestHandler(service as never);

        try {
          const result = (await handler.execute(
            null,
            {
              method: 'GET',
              url: 'https://api.example.com/x',
              authentication: 'integration',
              integrationId: 'int-1',
            },
            contextWithWorkspace,
          )) as unknown as BlockResult;

          expect(result.port).toBe('error');
          expect(result.output.error.code).toBe('HTTP_BLOCKED');
          expect(result.output.error.message).toBe(SSRF_BLOCKED_CLIENT_MESSAGE);
          expect(JSON.stringify(result)).not.toContain(RESOLVED_INTERNAL);
          expect(JSON.stringify(result)).not.toContain('K3Y-S3CR3T');
          expect(logUsage).toHaveBeenCalledTimes(1);
          expect(logUsage.mock.calls[0][1]).toEqual(
            expect.objectContaining({
              status: 'failed',
              error: {
                code: 'HTTP_BLOCKED',
                message: SSRF_BLOCKED_CLIENT_MESSAGE,
              },
            }),
          );
          expect(warn).toHaveBeenCalledWith(
            expect.stringContaining(RESOLVED_INTERNAL),
          );
        } finally {
          warn.mockRestore();
        }
      });

      it('reports a connect-time block as HTTP_BLOCKED without an integration too', async () => {
        global.fetch = jest.fn().mockRejectedValue(connectTimeBlock());

        const result = (await new HttpRequestHandler().execute(
          null,
          { method: 'GET', url: 'https://api.example.com/x' },
          context,
        )) as unknown as BlockResult;

        expect(result.port).toBe('error');
        expect(result.output.error.code).toBe('HTTP_BLOCKED');
        expect(JSON.stringify(result)).not.toContain(RESOLVED_INTERNAL);
      });

      it('keeps other connection failures as HTTP_TRANSPORT_FAILED', async () => {
        global.fetch = jest.fn().mockRejectedValue(
          new TypeError('fetch failed', {
            cause: Object.assign(new Error('getaddrinfo ENOTFOUND'), {
              code: 'ENOTFOUND',
            }),
          }),
        );

        const result = (await new HttpRequestHandler().execute(
          null,
          { method: 'GET', url: 'https://api.example.com/x' },
          context,
        )) as unknown as BlockResult;

        expect(result.output.error.code).toBe('HTTP_TRANSPORT_FAILED');
      });
    });
  });

  // ENG-RC-* — Phase 2 raw-echo migration. Verifies that `config` carries
  // the **raw** (pre-evaluation) settings the workflow author entered,
  // `output.requestBody` carries the evaluated body that hit the wire, and
  // `output.responseHeaders` carries the response headers with credential-
  // shaped values redacted.
  describe('ENG-RC-* — raw config echo + output.requestBody / responseHeaders', () => {
    let originalFetch: typeof global.fetch;

    beforeEach(() => {
      originalFetch = global.fetch;
    });

    afterEach(() => {
      global.fetch = originalFetch;
    });

    it('echoes rawConfig templates on config and evaluated body on output', async () => {
      const rawConfig = {
        method: 'POST',
        url: '{{ $input.endpoint }}',
        body: { user: '{{ $input.name }}' },
        bodyType: 'json',
      };
      const evaluated = {
        method: 'POST',
        url: 'https://api.example.com/users',
        body: { user: 'Alice' },
        bodyType: 'json',
      };
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({ ok: true }),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      });

      const result = (await handler.execute(
        null,
        evaluated,
        makeContext(rawConfig),
      )) as unknown as {
        config: { url: string; body: unknown; method: string };
        output: {
          requestBody: unknown;
          requestBodyType: string;
          responseHeaders: Record<string, string>;
        };
      };

      // config echoes the raw template
      expect(result.config.url).toBe('{{ $input.endpoint }}');
      expect(result.config.body).toEqual({ user: '{{ $input.name }}' });
      expect(result.config.method).toBe('POST');
      // output surfaces the evaluated body
      expect(result.output.requestBody).toEqual({ user: 'Alice' });
      expect(result.output.requestBodyType).toBe('json');
      expect(result.output.responseHeaders['content-type']).toBe(
        'application/json',
      );
    });

    it('omits requestBody for GET (no body) but still emits requestBodyType', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
        headers: new Headers(),
      });

      const result = (await handler.execute(
        null,
        { method: 'GET', url: 'https://api.example.com/x' },
        makeContext(),
      )) as unknown as {
        output: { requestBody?: unknown; requestBodyType: string };
      };

      expect(result.output.requestBody).toBeUndefined();
      // requestBodyType uses the evaluated default ('json') even when no
      // body was sent — review W-5 (Principle 7 — output is evaluated).
      expect(result.output.requestBodyType).toBe('json');
    });

    it('omits requestBody for body: null', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
        headers: new Headers(),
      });

      // `body: null` is treated identically to `body: undefined` in the
      // wire-encoding path (`fetchOptions.body` stays unset). The output
      // contract should mirror that — `requestBody` is null per the cap
      // helper's null-passthrough rule.
      const result = (await handler.execute(
        null,
        {
          method: 'POST',
          url: 'https://api.example.com/x',
          body: null,
          bodyType: 'json',
        },
        makeContext(),
      )) as unknown as {
        output: { requestBody?: unknown; requestBodyType: string };
      };

      // `truncateBodyForOutput(null) → { value: null, truncated: false }`,
      // so `null` is emitted explicitly; `undefined` would be omitted.
      expect(result.output.requestBody).toBeNull();
      expect(result.output.requestBodyType).toBe('json');
    });

    it('records x-www-form-urlencoded body verbatim on requestBody', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
        headers: new Headers(),
      });

      const result = (await handler.execute(
        null,
        {
          method: 'POST',
          url: 'https://api.example.com/form',
          bodyType: 'x-www-form-urlencoded',
          body: { name: 'alice', age: 30 },
        },
        makeContext(),
      )) as unknown as {
        output: { requestBody: unknown; requestBodyType: string };
      };

      // The wire format is `name=alice&age=30` (URLSearchParams), but the
      // echoed `requestBody` is the structured input the user passed —
      // intentional, since the round-trip serialisation is lossy for booleans
      // and the Principle-7 contract is "evaluated value", not "wire bytes".
      expect(result.output.requestBody).toEqual({ name: 'alice', age: 30 });
      expect(result.output.requestBodyType).toBe('x-www-form-urlencoded');
    });

    it('records form-data entries on requestBody', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
        headers: new Headers(),
      });

      const result = (await handler.execute(
        null,
        {
          method: 'POST',
          url: 'https://api.example.com/upload',
          bodyType: 'form-data',
          body: { field: 'value' },
        },
        makeContext(),
      )) as unknown as {
        output: {
          requestBody: Record<string, string>;
          requestBodyType: string;
        };
      };

      expect(result.output.requestBodyType).toBe('form-data');
      expect(result.output.requestBody).toEqual({ field: 'value' });
    });

    it('redacts sensitive response headers', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
        headers: new Headers({
          'Content-Type': 'application/json',
          Authorization: 'Bearer leaked',
          'Set-Cookie': 'sid=abc',
          'X-Custom-Token': 't',
        }),
      });

      const result = (await handler.execute(
        null,
        { method: 'GET', url: 'https://api.example.com/x' },
        makeContext(),
      )) as unknown as { output: { responseHeaders: Record<string, string> } };

      expect(result.output.responseHeaders['content-type']).toBe(
        'application/json',
      );
      expect(result.output.responseHeaders.authorization).toBe('[REDACTED]');
      expect(result.output.responseHeaders['set-cookie']).toBe('[REDACTED]');
      expect(result.output.responseHeaders['x-custom-token']).toBe(
        '[REDACTED]',
      );
    });

    it('caps oversized request bodies and sets bodyTruncated', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: jest.fn().mockResolvedValue({}),
        headers: new Headers(),
      });

      const huge = 'x'.repeat(300 * 1024);
      const result = (await handler.execute(
        null,
        {
          method: 'POST',
          url: 'https://api.example.com/x',
          body: huge,
          bodyType: 'raw',
        },
        makeContext(),
      )) as unknown as {
        output: { requestBody: string; bodyTruncated?: boolean };
      };

      expect(result.output.bodyTruncated).toBe(true);
      expect(typeof result.output.requestBody).toBe('string');
      expect(
        Buffer.byteLength(result.output.requestBody, 'utf8'),
      ).toBeLessThanOrEqual(256 * 1024);
    });

    it('still surfaces requestBody on non-2xx error port', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 500,
        statusText: 'boom',
        json: jest.fn().mockResolvedValue({ error: 'boom' }),
        headers: new Headers({ 'Content-Type': 'application/json' }),
      });

      const result = (await handler.execute(
        null,
        {
          method: 'POST',
          url: 'https://api.example.com/x',
          body: { x: 1 },
          bodyType: 'json',
        },
        makeContext(),
      )) as unknown as {
        port: string;
        output: {
          requestBody: unknown;
          requestBodyType: string;
          responseHeaders: Record<string, string>;
        };
      };

      expect(result.port).toBe('error');
      expect(result.output.requestBody).toEqual({ x: 1 });
      expect(result.output.requestBodyType).toBe('json');
      expect(result.output.responseHeaders['content-type']).toBe(
        'application/json',
      );
    });

    it('surfaces requestBody on transport-error port (no responseHeaders)', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));

      const result = (await handler.execute(
        null,
        {
          method: 'POST',
          url: 'https://api.example.com/x',
          body: { ping: 1 },
          bodyType: 'json',
        },
        makeContext(),
      )) as unknown as {
        port: string;
        output: {
          requestBody: unknown;
          requestBodyType: string;
          responseHeaders?: Record<string, string>;
        };
      };

      expect(result.port).toBe('error');
      expect(result.output.requestBody).toEqual({ ping: 1 });
      expect(result.output.requestBodyType).toBe('json');
      expect(result.output.responseHeaders).toBeUndefined();
    });

    describe('cancellation — context.abortSignal cascade (CLE-EXEC-CANCEL 「fetch 자체 타임아웃과의 연쇄」)', () => {
      // [노드 취소](CLE-EXEC-CANCEL#취소-에러-분류) rule 19 (finding 01a0e599-78b6-7714-a5c1-ba2c658d1888):
      // an AbortError caused by the execution being cancelled is rethrown so the
      // engine records the node as `cancelled`. It never reaches the error port,
      // and the node's own timeout keeps HTTP_TRANSPORT_FAILED.
      const abortError = () =>
        Object.assign(new Error('aborted'), { name: 'AbortError' });
      const okResponse = (overrides: Record<string, unknown> = {}) => ({
        ok: true,
        status: 200,
        text: jest.fn().mockResolvedValue('ok'),
        json: jest.fn().mockResolvedValue({}),
        headers: { get: jest.fn().mockReturnValue(null) },
        ...overrides,
      });
      const withUpstream = (upstream: AbortController): ExecutionContext => ({
        ...context,
        abortSignal: upstream.signal,
      });
      type ErrorResult = { port: string; output: { error: { code: string } } };

      it('already-aborted upstream: aborts the fetch and rethrows the AbortError', async () => {
        let observedSignal: AbortSignal | undefined;
        global.fetch = jest
          .fn()
          .mockImplementation((_url, init: RequestInit) => {
            observedSignal = init.signal as AbortSignal | undefined;
            return Promise.reject(abortError());
          });

        const upstream = new AbortController();
        upstream.abort();

        await expect(
          handler.execute(
            null,
            { method: 'GET', url: 'https://api.example.com/ping' },
            withUpstream(upstream),
          ),
        ).rejects.toMatchObject({ name: 'AbortError' });

        expect(observedSignal).toBeDefined();
        expect(observedSignal!.aborted).toBe(true);
      });

      it('upstream abort fired during fetch cascades and rethrows instead of HTTP_TRANSPORT_FAILED', async () => {
        let observedSignal: AbortSignal | undefined;
        global.fetch = jest
          .fn()
          .mockImplementation((_url, init: RequestInit) => {
            observedSignal = init.signal as AbortSignal | undefined;
            return new Promise((_, reject) => {
              const failAsAborted = () => reject(abortError());
              // **이미 aborted 인 signal 도 즉시 reject 한다** — 실제 `fetch` 의 동작이다.
              //
              // 종전에는 `addEventListener('abort', …)` 만 달았다. 이미 abort 된 signal 에
              // 붙은 리스너는 **다시 발화하지 않으므로** 이 promise 가 영원히 pending 이
              // 되고, jest 기본 5000ms 타임아웃으로 죽는다.
              //
              // 그 조건이 CI 에서 항상 성립했다(2026-08-09, `#1111` 에서 2회 연속 실패).
              // 그때 핸들러는 fetch 전에 `assertSafeOutboundHostResolved` 로 **실제 DNS 조회**를
              // await 했다. 아래 `setTimeout(…, 10)` 이 그 조회보다 먼저 끝나면 fetch 는
              // **이미 aborted 인 signal** 을 받는다 — 러너에서는 매번 그랬다.
              // 로컬에서 abort 를 즉시 발화시키면 같은 실패가 재현된다(실증 완료).
              // 지금은 이 파일이 DNS 를 가짜로 둬서(파일 상단, `CLE-T-WC482N`) 그 경쟁이 없다.
              // 그래도 mock 은 실제 `fetch` 처럼 동작해야 하므로 이 분기는 남긴다.
              //
              // 프로덕션 코드의 결함이 아니다 — 진짜 `fetch` 는 이 경우 곧바로
              // `AbortError` 로 reject 한다. **mock 이 그 동작을 안 따랐던 것**이라
              // 여기를 고친다(타임아웃 상향은 증상 덮기다).
              if (observedSignal!.aborted) failAsAborted();
              else observedSignal!.addEventListener('abort', failAsAborted);
            });
          });

        const upstream = new AbortController();
        const exec = handler.execute(
          null,
          { method: 'GET', url: 'https://api.example.com/long' },
          withUpstream(upstream),
        );
        // fire upstream abort after handler.execute started
        setTimeout(() => upstream.abort(), 10);
        await expect(exec).rejects.toMatchObject({ name: 'AbortError' });

        expect(observedSignal!.aborted).toBe(true);
      });

      it('own timeout while upstream is open stays on the error port as HTTP_TRANSPORT_FAILED', async () => {
        // Only the node's controller aborts here. That is the node timeout
        // (REQ-HTTP-009), outside the cancellation contract.
        global.fetch = jest.fn().mockImplementation(
          (_url, init: RequestInit) =>
            new Promise((_, reject) => {
              init.signal!.addEventListener('abort', () =>
                reject(abortError()),
              );
            }),
        );
        const upstream = new AbortController();

        const result = (await handler.execute(
          null,
          { method: 'GET', url: 'https://api.example.com/slow', timeout: 20 },
          withUpstream(upstream),
        )) as unknown as ErrorResult;

        expect(upstream.signal.aborted).toBe(false);
        expect(result.port).toBe('error');
        expect(result.output.error.code).toBe('HTTP_TRANSPORT_FAILED');
      });

      it('a non-abort failure keeps its transport mapping even after cancellation', async () => {
        // Only an AbortError marks the node cancelled. Anything else that lands
        // after the cancel keeps the mapping it would have had.
        global.fetch = jest
          .fn()
          .mockRejectedValue(new TypeError('fetch failed'));
        const upstream = new AbortController();
        upstream.abort();

        const result = (await handler.execute(
          null,
          { method: 'GET', url: 'https://api.example.com/x' },
          withUpstream(upstream),
        )) as unknown as ErrorResult;

        expect(result.port).toBe('error');
        expect(result.output.error.code).toBe('HTTP_TRANSPORT_FAILED');
      });

      it('upstream abort during the JSON body read is rethrown, not swallowed as a null body', async () => {
        const upstream = new AbortController();
        global.fetch = jest.fn().mockResolvedValue(
          okResponse({
            json: jest.fn().mockImplementation(() => {
              upstream.abort();
              return Promise.reject(abortError());
            }),
          }),
        );

        await expect(
          handler.execute(
            null,
            {
              method: 'GET',
              url: 'https://api.example.com/x',
              responseType: 'json',
            },
            withUpstream(upstream),
          ),
        ).rejects.toMatchObject({ name: 'AbortError' });
      });

      it('an unparsable JSON body with upstream open still yields a null response', async () => {
        global.fetch = jest.fn().mockResolvedValue(
          okResponse({
            json: jest.fn().mockRejectedValue(new SyntaxError('bad json')),
          }),
        );

        const result = (await handler.execute(
          null,
          {
            method: 'GET',
            url: 'https://api.example.com/x',
            responseType: 'json',
          },
          withUpstream(new AbortController()),
        )) as unknown as { port: string; output: { response: unknown } };

        expect(result.port).toBe('success');
        expect(result.output.response).toBeNull();
      });

      it('upstream abort during a text body read is rethrown', async () => {
        const upstream = new AbortController();
        global.fetch = jest.fn().mockResolvedValue(
          okResponse({
            text: jest.fn().mockImplementation(() => {
              upstream.abort();
              return Promise.reject(abortError());
            }),
          }),
        );

        await expect(
          handler.execute(
            null,
            {
              method: 'GET',
              url: 'https://api.example.com/x',
              responseType: 'text',
            },
            withUpstream(upstream),
          ),
        ).rejects.toMatchObject({ name: 'AbortError' });
      });

      describe('own timeout covers the body read (CLE-T-EFE3BW)', () => {
        // The server sends headers and never finishes the body. Before this
        // change the timer was cleared before the body read, so the node hung
        // until the execution was cancelled, whatever `timeout` said. Now the
        // timer stays armed until the body has been read (same as Cafe24 ·
        // MakeShop `readResponseBody`), and its abort ends the node on the
        // error port with the same HTTP_TRANSPORT_FAILED as a header timeout.
        const hangingBodyFetch = () => {
          let observedSignal: AbortSignal | undefined;
          const hang = () =>
            new Promise((_, reject) => {
              const fail = () => reject(abortError());
              if (observedSignal!.aborted) fail();
              else observedSignal!.addEventListener('abort', fail);
            });
          global.fetch = jest
            .fn()
            .mockImplementation((_url, init: RequestInit) => {
              observedSignal = init.signal as AbortSignal | undefined;
              return Promise.resolve(
                okResponse({
                  json: jest.fn().mockImplementation(hang),
                  text: jest.fn().mockImplementation(hang),
                }),
              );
            });
        };

        it.each(['json', 'text'] as const)(
          'a body that never finishes ends on the error port when the timeout fires (%s)',
          async (responseType) => {
            hangingBodyFetch();
            const upstream = new AbortController();

            const result = (await handler.execute(
              null,
              {
                method: 'GET',
                url: 'https://api.example.com/stalled',
                responseType,
                timeout: 20,
              },
              withUpstream(upstream),
            )) as unknown as ErrorResult & {
              meta: { statusCode: number };
            };

            expect(upstream.signal.aborted).toBe(false);
            expect(result.port).toBe('error');
            expect(result.output.error.code).toBe('HTTP_TRANSPORT_FAILED');
            expect(result.meta.statusCode).toBe(0);
          },
        );

        it('a body-read timeout on an integration request logs one failed HTTP_TRANSPORT_FAILED entry', async () => {
          hangingBodyFetch();
          const logUsage = jest.fn().mockResolvedValue(undefined);
          const service = {
            getForExecution: jest.fn().mockResolvedValue({
              id: 'int-1',
              name: 'API',
              serviceType: 'http',
              authType: 'bearer_token',
              status: 'connected',
              credentials: { token: 't' },
            }),
            logUsage,
          };

          const result = (await new HttpRequestHandler(
            service as never,
          ).execute(
            null,
            {
              method: 'GET',
              url: 'https://api.example.com/stalled',
              authentication: 'integration',
              integrationId: 'int-1',
              timeout: 20,
            },
            {
              ...withUpstream(new AbortController()),
              nodeExecutionId: 'ne-1',
              variables: { __workspaceId: 'ws-1' },
            },
          )) as unknown as ErrorResult;

          expect(result.output.error.code).toBe('HTTP_TRANSPORT_FAILED');
          expect(logUsage).toHaveBeenCalledTimes(1);
          expect(logUsage.mock.calls[0][1]).toMatchObject({
            status: 'failed',
            error: { code: 'HTTP_TRANSPORT_FAILED' },
          });
        });

        it('a finished request clears its timer, so the controller never aborts afterwards', async () => {
          let observedSignal: AbortSignal | undefined;
          global.fetch = jest
            .fn()
            .mockImplementation((_url, init: RequestInit) => {
              observedSignal = init.signal as AbortSignal | undefined;
              return Promise.resolve(okResponse());
            });

          const result = (await handler.execute(
            null,
            { method: 'GET', url: 'https://api.example.com/data', timeout: 20 },
            context,
          )) as unknown as { port: string };
          await new Promise((resolve) => setTimeout(resolve, 60));

          expect(result.port).toBe('success');
          expect(observedSignal!.aborted).toBe(false);
        });
      });

      it('a cancelled integration request writes no activity log', async () => {
        // Same as Cafe24 · MakeShop: a cancel is neither success nor failure of
        // the external call (REQ-HTTP-029 counts finished calls only).
        const logUsage = jest.fn().mockResolvedValue(undefined);
        const service = {
          getForExecution: jest.fn().mockResolvedValue({
            id: 'int-1',
            name: 'API',
            serviceType: 'http',
            authType: 'bearer_token',
            status: 'connected',
            credentials: { token: 't' },
          }),
          logUsage,
        };
        global.fetch = jest.fn().mockRejectedValue(abortError());
        const upstream = new AbortController();
        upstream.abort();

        await expect(
          new HttpRequestHandler(service as never).execute(
            null,
            {
              method: 'GET',
              url: 'https://api.example.com/x',
              authentication: 'integration',
              integrationId: 'int-1',
            },
            {
              ...withUpstream(upstream),
              nodeExecutionId: 'ne-1',
              variables: { __workspaceId: 'ws-1' },
            },
          ),
        ).rejects.toMatchObject({ name: 'AbortError' });

        expect(service.getForExecution).toHaveBeenCalled();
        expect(logUsage).not.toHaveBeenCalled();
      });

      it('removes its upstream listener once a successful request settles', async () => {
        // A request that succeeds never aborts its own controller, so cleanup
        // hung off that controller leaked one listener per call on the
        // execution-wide signal.
        let observedSignal: AbortSignal | undefined;
        global.fetch = jest
          .fn()
          .mockImplementation((_url, init: RequestInit) => {
            observedSignal = init.signal as AbortSignal | undefined;
            return Promise.resolve(okResponse());
          });
        const upstream = new AbortController();
        const add = jest.spyOn(upstream.signal, 'addEventListener');
        const remove = jest.spyOn(upstream.signal, 'removeEventListener');

        const result = (await handler.execute(
          null,
          { method: 'GET', url: 'https://api.example.com/data' },
          withUpstream(upstream),
        )) as unknown as { port: string };

        expect(result.port).toBe('success');
        expect(add).toHaveBeenCalledTimes(1);
        expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0][1]);
        // A cancel that lands after the node finished no longer reaches it.
        upstream.abort();
        expect(observedSignal!.aborted).toBe(false);
      });

      it('removes its upstream listener after a transport failure', async () => {
        global.fetch = jest.fn().mockRejectedValue(new Error('ECONNREFUSED'));
        const upstream = new AbortController();
        const add = jest.spyOn(upstream.signal, 'addEventListener');
        const remove = jest.spyOn(upstream.signal, 'removeEventListener');

        const result = (await handler.execute(
          null,
          { method: 'GET', url: 'https://api.example.com/data' },
          withUpstream(upstream),
        )) as unknown as ErrorResult;

        expect(result.output.error.code).toBe('HTTP_TRANSPORT_FAILED');
        expect(add).toHaveBeenCalledTimes(1);
        expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0][1]);
      });

      it('no upstream signal — fetch controller behaves as today (no regression)', async () => {
        let observedSignal: AbortSignal | undefined;
        global.fetch = jest
          .fn()
          .mockImplementation((_url, init: RequestInit) => {
            observedSignal = init.signal as AbortSignal | undefined;
            return Promise.resolve({
              ok: true,
              status: 200,
              text: jest.fn().mockResolvedValue('ok'),
              json: jest.fn().mockResolvedValue({}),
              headers: { get: jest.fn().mockReturnValue(null) },
            });
          });

        await handler.execute(
          null,
          { method: 'GET', url: 'https://api.example.com/data' },
          context, // no abortSignal
        );

        expect(observedSignal).toBeDefined();
        // controller is only aborted on timeout (not within this test window)
        expect(observedSignal!.aborted).toBe(false);
      });
    });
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

// 워크스페이스 컨텍스트 누락은 배포 구성 에러라 공통 코드 `INTEGRATION_SERVICE_UNAVAILABLE` 로 에러 포트에 나간다.
// 통합을 조회하지 않고 얻은 통합도 없어 활동 로그를 남기지 않는다(CLE-NODE-INT-COMMON-ERROR, CLE-T-MYDNQN).
describe('HttpRequestHandler — 워크스페이스 컨텍스트 누락 (통합 인증)', () => {
  it('INTEGRATION_SERVICE_UNAVAILABLE 로 에러 포트에 보내고 요청을 보내지 않는다', async () => {
    const fetchSpy = jest.fn();
    const originalFetch = global.fetch;
    global.fetch = fetchSpy as unknown as typeof global.fetch;
    try {
      const getForExecution = jest.fn();
      const logUsage = jest.fn().mockResolvedValue(undefined);
      const handler = new HttpRequestHandler({
        getForExecution,
        logUsage,
      } as never);
      // makeContext() 의 variables 는 비어 있다(`__workspaceId` 없음).
      const result = (await handler.execute(
        null,
        {
          method: 'GET',
          url: 'https://api.example.com/v1/items',
          authentication: 'integration',
          integrationId: 'int-1',
        },
        makeContext(),
      )) as unknown as { port: string; output: { error: { code: string } } };
      expect(result.port).toBe('error');
      expect(result.output.error.code).toBe('INTEGRATION_SERVICE_UNAVAILABLE');
      expect(getForExecution).not.toHaveBeenCalled();
      expect(logUsage).not.toHaveBeenCalled();
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      global.fetch = originalFetch;
    }
  });
});
