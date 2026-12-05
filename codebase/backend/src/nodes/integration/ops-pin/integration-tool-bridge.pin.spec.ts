/**
 * 동작 고정 — AI 에이전트의 통합 도구 브리지(Cafe24 · MakeShop 도구 프로바이더).
 *
 * [CLE-NODE-INT-COMMON-OPS] 「옮기는 순서」 1단계다. 통합 얻기(`buildTools`), 호출 조립, 활동 로그 행과
 * 기록을 기다린 뒤 결과를 돌려주는 순서, 상태 코드 · 클라이언트 예외에서 에러 코드로 가는 표,
 * 도구 결과(`content` 포함)를 지금 값으로 고정한다.
 *
 * 실행 층 추출(CLE-T-XA1MZ5)과 브리지 전환(CLE-T-NFQZ06) 뒤에도 기대값을 바꾸지 않는다. 생성자가 바뀌면 `VENDORS` 의
 * `makeSubject` 만 고친다(브리지 전환에서 실행 층 인자가 더해졌다).
 * 예외 하나는 스펙 「의도한 동작 변경」이다. 브리지 전환 전에는 취소 신호를 클라이언트에 넘기지 않았고 지금은 넘긴다
 * (「취소 신호를 넘긴다」 테스트). 기대값은 신호를 넘기는 커밋에서 바꿨다.
 */
import { Logger } from '@nestjs/common';
import {
  Cafe24ApiClient,
  Cafe24AuthFailedError,
  Cafe24IncompleteCredentialsError,
  Cafe24RateLimitedError,
  Cafe24TokenRefreshFailedError,
  Cafe24TransportFailedError,
} from '../cafe24/cafe24-api.client';
import {
  MakeshopApiClient,
  MakeshopAuthFailedError,
  MakeshopIncompleteCredentialsError,
  MakeshopRateLimitedError,
  MakeshopTokenRefreshFailedError,
  MakeshopTransportFailedError,
} from '../makeshop/makeshop-api.client';
import { IntegrationError } from '../_base/integration-handler-base';
import { Cafe24McpToolProvider } from '../../ai/ai-agent/tool-providers/cafe24-mcp-tool-provider';
import { MakeshopMcpToolProvider } from '../../ai/ai-agent/tool-providers/makeshop-mcp-tool-provider';
import type {
  AgentToolProvider,
  AgentToolResult,
  ProviderBuildCtx,
  ProviderExecCtx,
} from '../../ai/ai-agent/tool-providers/agent-tool-provider.interface';
import type { Integration } from '../../../modules/integrations/entities/integration.entity';
import { ExecutionLookupScope } from '../../../modules/integrations/execution-lookup-scope';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
  type IntegrationsServiceMock,
} from '../../../modules/integrations/__test-utils__/integrations-service.mock';
import {
  CAFE24_PIN_INTEGRATION_ID,
  MAKESHOP_PIN_INTEGRATION_ID,
  PINNED_NOW,
  PIN_EXECUTION_ID,
  PIN_NODE_EXECUTION_ID,
  PIN_NODE_ID,
  PIN_WORKFLOW_ID,
  PIN_WORKSPACE_ID,
  deferred,
  flushMicrotasks,
  makeCafe24Integration,
  makeMakeshopIntegration,
  failedRow as pinFailedRow,
  rows,
} from './__test-utils__/ops-pin-fixtures';
import { IntegrationOps } from '../_ops/integration-ops';

interface Subject {
  provider: AgentToolProvider;
  service: IntegrationsServiceMock;
  client: { call: jest.Mock; refreshTokenViaQueue: jest.Mock };
  integration: Integration;
}

interface Vendor {
  name: string;
  prefix: 'CAFE24' | 'MAKESHOP';
  apiName: string;
  integrationId: string;
  makeSubject: (credentials?: Record<string, unknown>) => Subject;
  /** 노드라면 `*_INVALID_MALL_ID` · `*_INVALID_SHOP_UID` 로 막히는 식별자 자격 증명. */
  badIdentifier: Record<string, unknown>;
  /** 읽기 도구 하나와 그 인자 · 활동 로그 `api`. */
  readTool: string;
  readArgs: Record<string, unknown>;
  readApi: { label: string; method: string; path: string };
  /** 필수 필드 하나를 빼면 *_MISSING_FIELDS 가 되는 도구. */
  missingTool: string;
  missingArgs: Record<string, unknown>;
  missingFields: string[];
  authFailed: () => Error & { responseBody: unknown };
  rateLimited: () => Error;
  transportFailed: () => Error;
  tokenRefreshFailed: () => Error;
  incompleteCredentials: () => Error;
}

function makeClient() {
  return {
    call: jest.fn().mockResolvedValue({
      status: 200,
      body: { ok: true },
      headers: {},
      retries: 0,
    }),
    refreshTokenViaQueue: jest.fn(),
  };
}

const VENDORS: Vendor[] = [
  {
    name: 'Cafe24',
    prefix: 'CAFE24',
    apiName: 'Cafe24',
    integrationId: CAFE24_PIN_INTEGRATION_ID,
    makeSubject: (credentials = {}) => {
      const base = makeCafe24Integration();
      const integration = makeCafe24Integration({
        credentials: { ...base.credentials, ...credentials },
      });
      const service = makeIntegrationsServiceMock();
      service.getForExecution.mockResolvedValue(integration);
      const client = makeClient();
      const provider = new Cafe24McpToolProvider(
        asIntegrationsService(service),
        client as unknown as Cafe24ApiClient,
        new IntegrationOps({
          integrationsService: asIntegrationsService(service),
          cafe24Client: client as unknown as Cafe24ApiClient,
        }),
      );
      return { provider, service, client, integration };
    },
    badIdentifier: { mall_id: 'Bad_Mall' },
    readTool: `mcp_${CAFE24_PIN_INTEGRATION_ID}__product_get`,
    readArgs: { product_no: 7 },
    readApi: {
      label: 'cafe24.product.product_get',
      method: 'GET',
      path: 'products/{product_no}',
    },
    missingTool: `mcp_${CAFE24_PIN_INTEGRATION_ID}__product_get`,
    missingArgs: { shop_no: 1 },
    missingFields: ['product_no'],
    authFailed: () =>
      new Cafe24AuthFailedError(401, 'pinmall', { error: 'invalid_token' }),
    rateLimited: () => new Cafe24RateLimitedError(2, 3, 'pinmall'),
    transportFailed: () =>
      new Cafe24TransportFailedError(new Error('ECONNRESET')),
    tokenRefreshFailed: () =>
      new Cafe24TokenRefreshFailedError(503, 'unavailable'),
    incompleteCredentials: () =>
      new Cafe24IncompleteCredentialsError('mall_id missing'),
  },
  {
    name: 'MakeShop',
    prefix: 'MAKESHOP',
    apiName: 'MakeShop',
    integrationId: MAKESHOP_PIN_INTEGRATION_ID,
    makeSubject: (credentials = {}) => {
      const base = makeMakeshopIntegration();
      const integration = makeMakeshopIntegration({
        credentials: { ...base.credentials, ...credentials },
      });
      const service = makeIntegrationsServiceMock();
      service.getForExecution.mockResolvedValue(integration);
      const client = makeClient();
      const provider = new MakeshopMcpToolProvider(
        asIntegrationsService(service),
        client as unknown as MakeshopApiClient,
        new IntegrationOps({
          integrationsService: asIntegrationsService(service),
          makeshopClient: client as unknown as MakeshopApiClient,
        }),
      );
      return { provider, service, client, integration };
    },
    badIdentifier: { shop_uid: 'x' },
    readTool: `mcp_${MAKESHOP_PIN_INTEGRATION_ID}__get_cart_free`,
    readArgs: { InquiryTimeFrom: '2026-01-01 00:00:00' },
    readApi: {
      label: 'makeshop.product.get-cart_free',
      method: 'GET',
      path: 'cart_free',
    },
    missingTool: `mcp_${MAKESHOP_PIN_INTEGRATION_ID}__get_cart_free`,
    missingArgs: { limit: 10 },
    missingFields: ['InquiryTimeFrom'],
    authFailed: () =>
      new MakeshopAuthFailedError(403, 'pin_shop', { message: 'denied' }),
    rateLimited: () => new MakeshopRateLimitedError(2, 1, 'pin_shop'),
    transportFailed: () =>
      new MakeshopTransportFailedError(new Error('ETIMEDOUT')),
    tokenRefreshFailed: () =>
      new MakeshopTokenRefreshFailedError(502, 'bad gateway'),
    incompleteCredentials: () =>
      new MakeshopIncompleteCredentialsError('shop_uid missing'),
  },
];

const EXEC_CTX: ProviderExecCtx = {
  config: {},
  workspaceId: PIN_WORKSPACE_ID,
  executionId: PIN_EXECUTION_ID,
  nodeExecutionId: PIN_NODE_EXECUTION_ID,
  workflowId: PIN_WORKFLOW_ID,
};

function buildCtx(
  integrationId: string,
  overrides: Partial<ProviderBuildCtx> = {},
): ProviderBuildCtx {
  return {
    config: { mcpServers: [{ integrationId, enabledTools: ['*'] }] },
    workspaceId: PIN_WORKSPACE_ID,
    executionId: PIN_EXECUTION_ID,
    ...overrides,
  };
}

async function ready(vendor: Vendor): Promise<Subject> {
  const subject = vendor.makeSubject();
  await subject.provider.buildTools(buildCtx(vendor.integrationId));
  return subject;
}

function toolCall(name: string, args: Record<string, unknown> | string) {
  return {
    id: 'call-pin',
    name,
    arguments: typeof args === 'string' ? args : JSON.stringify(args),
  };
}

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(PINNED_NOW);
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe.each(VENDORS)('동작 고정: $name 브리지', (vendor) => {
  const P = vendor.prefix;

  function failedRow(code: string, message: string) {
    return pinFailedRow(code, message, vendor.readApi);
  }

  describe('통합 얻기', () => {
    it('buildTools 에서 노드 id · 서버별 표현식 여부 · 조회 범위로 통합을 얻는다', async () => {
      const subject = vendor.makeSubject();
      const scope = new ExecutionLookupScope();
      await subject.provider.buildTools(
        buildCtx(vendor.integrationId, {
          nodeId: PIN_NODE_ID,
          mcpServerFromExpression: [false],
          integrationLookupScope: scope,
        }),
      );
      expect(subject.service.getForExecution).toHaveBeenCalledTimes(1);
      const call = subject.service.getForExecution.mock.calls[0];
      expect(call.slice(0, 3)).toEqual([
        vendor.integrationId,
        PIN_WORKSPACE_ID,
        { nodeId: PIN_NODE_ID, fromExpression: false },
      ]);
      expect((call[3] as { scope: unknown }).scope).toBe(scope);
    });

    it('서버별 표현식 여부가 없으면 표현식으로 조회한다', async () => {
      const subject = vendor.makeSubject();
      await subject.provider.buildTools(buildCtx(vendor.integrationId));
      expect(subject.service.getForExecution.mock.calls[0][2]).toEqual({
        nodeId: null,
        fromExpression: true,
      });
    });

    it('execute 는 다시 조회하지 않고 buildTools 에서 얻은 통합으로 보낸다', async () => {
      const subject = await ready(vendor);
      await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      expect(subject.service.getForExecution).toHaveBeenCalledTimes(1);
      expect(subject.client.call.mock.calls[0][0]).toBe(subject.integration);
    });
  });

  describe('호출 조립', () => {
    it('취소 신호를 넘긴다 (스펙 「의도한 동작 변경」에서 바뀐 기대값)', async () => {
      const subject = await ready(vendor);
      const controller = new AbortController();
      await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        { ...EXEC_CTX, signal: controller.signal },
      );
      const options = subject.client.call.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect(options.signal).toBe(controller.signal);
    });

    it('신호가 없으면 신호를 만들어 넣지 않는다', async () => {
      const subject = await ready(vendor);
      await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      const options = subject.client.call.mock.calls[0][1] as Record<
        string,
        unknown
      >;
      expect('signal' in options).toBe(false);
    });

    it('취소로 끊긴 호출은 AbortError 를 다시 던지고 행을 남기지 않는다', async () => {
      const subject = await ready(vendor);
      const controller = new AbortController();
      const abortError = new Error('This operation was aborted');
      abortError.name = 'AbortError';
      subject.client.call.mockImplementation(() => {
        controller.abort();
        return Promise.reject(abortError);
      });
      await expect(
        subject.provider.execute(toolCall(vendor.readTool, vendor.readArgs), {
          ...EXEC_CTX,
          signal: controller.signal,
        }),
      ).rejects.toBe(abortError);
      expect(subject.service.logUsage).not.toHaveBeenCalled();
    });

    it('쇼핑몰 식별자 형식을 보지 않고 보낸다(노드는 *_INVALID_* 로 막는다)', async () => {
      const subject = vendor.makeSubject(vendor.badIdentifier);
      await subject.provider.buildTools(buildCtx(vendor.integrationId));
      const result = await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      expect(subject.client.call).toHaveBeenCalledTimes(1);
      expect(result.status).toBe('success');
      expect(rows(subject.service)).toEqual([
        {
          nodeExecutionId: PIN_NODE_EXECUTION_ID,
          workflowId: PIN_WORKFLOW_ID,
          status: 'success',
          durationMs: 0,
          error: null,
          api: vendor.readApi,
        },
      ]);
    });
  });

  describe('활동 로그 행', () => {
    it('호출에 걸린 시간(Date.now 차)을 durationMs 로 기록한다', async () => {
      const subject = await ready(vendor);
      let now = PINNED_NOW;
      jest.spyOn(Date, 'now').mockImplementation(() => now);
      subject.client.call.mockImplementation(async () => {
        now += 250;
        return { status: 200, body: { ok: true }, headers: {}, retries: 0 };
      });
      await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      expect(
        (rows(subject.service)[0] as { durationMs: number }).durationMs,
      ).toBe(250);
    });

    it('성공은 success 행 한 줄이고 api 의 path 는 템플릿 그대로다', async () => {
      const subject = await ready(vendor);
      await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      expect(subject.service.logUsage.mock.calls[0][0]).toBe(
        subject.integration,
      );
      expect(rows(subject.service)).toEqual([
        {
          nodeExecutionId: PIN_NODE_EXECUTION_ID,
          workflowId: PIN_WORKFLOW_ID,
          status: 'success',
          durationMs: 0,
          error: null,
          api: vendor.readApi,
        },
      ]);
    });

    it('HTTP 실패는 failed 행 한 줄이다', async () => {
      const subject = await ready(vendor);
      subject.client.call.mockResolvedValue({
        status: 404,
        body: {},
        headers: {},
        retries: 0,
      });
      await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      expect(rows(subject.service)).toEqual([
        failedRow(`${P}_404`, `${vendor.apiName} API returned 404`),
      ]);
    });

    it('전송 실패는 failed 행 한 줄이다', async () => {
      const subject = await ready(vendor);
      const err = vendor.transportFailed();
      subject.client.call.mockRejectedValue(err);
      await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      expect(rows(subject.service)).toEqual([
        failedRow(`${P}_TRANSPORT_FAILED`, err.message),
      ]);
    });

    it.each([
      ['필수 필드 누락', 'missing'],
      ['JSON 이 아닌 인자', 'badJson'],
      ['없는 operation', 'unknownOp'],
    ])('보내기 전 실패(%s)는 행이 없다', async (_label, kind) => {
      const subject = await ready(vendor);
      const call =
        kind === 'missing'
          ? toolCall(vendor.missingTool, vendor.missingArgs)
          : kind === 'badJson'
            ? toolCall(vendor.readTool, '{not json')
            : toolCall(`mcp_${vendor.integrationId}__no_such_op`, {});
      const result = await subject.provider.execute(call, EXEC_CTX);
      expect(result.status).toBe('error');
      expect(subject.client.call).not.toHaveBeenCalled();
      expect(subject.service.logUsage).not.toHaveBeenCalled();
    });

    it('nodeExecutionId 가 없으면 행이 없다', async () => {
      const subject = await ready(vendor);
      const result = await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        { ...EXEC_CTX, nodeExecutionId: undefined },
      );
      expect(result.status).toBe('success');
      expect(subject.service.logUsage).not.toHaveBeenCalled();
    });

    it.each([
      ['성공', 'ok'],
      ['HTTP 실패', 'http'],
      ['전송 실패', 'transport'],
    ])('기록을 기다린 뒤 결과를 돌려준다 (%s)', async (_label, kind) => {
      const subject = await ready(vendor);
      if (kind === 'http') {
        subject.client.call.mockResolvedValue({
          status: 500,
          body: {},
          headers: {},
          retries: 0,
        });
      } else if (kind === 'transport') {
        subject.client.call.mockRejectedValue(vendor.transportFailed());
      }
      const gate = deferred<void>();
      subject.service.logUsage.mockReturnValue(gate.promise);
      let settled = false;
      const pending = subject.provider
        .execute(toolCall(vendor.readTool, vendor.readArgs), EXEC_CTX)
        .then((r) => {
          settled = true;
          return r;
        });
      await flushMicrotasks();
      expect(subject.service.logUsage).toHaveBeenCalledTimes(1);
      expect(settled).toBe(false);
      gate.resolve();
      await pending;
      expect(settled).toBe(true);
    });

    it('예외 경로의 기록 실패는 삼키고 결과는 그대로다', async () => {
      const subject = await ready(vendor);
      const err = vendor.transportFailed();
      subject.client.call.mockRejectedValue(err);
      subject.service.logUsage.mockRejectedValue(new Error('db down'));
      const result = await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      expect(JSON.parse(result.content)).toEqual({
        error: { code: `${P}_TRANSPORT_FAILED`, message: err.message },
      });
    });
  });

  describe('에러 코드 표', () => {
    it.each([
      [302, `${P}_4XX`],
      [400, `${P}_4XX`],
      [401, `${P}_AUTH_FAILED`],
      [403, `${P}_AUTH_FAILED`],
      [404, `${P}_404`],
      [409, `${P}_4XX`],
      [422, `${P}_422`],
      [429, `${P}_RATE_LIMITED`],
      [500, `${P}_5XX`],
      [503, `${P}_5XX`],
    ])('상태 %i 은 %s 이다', async (status, code) => {
      const subject = await ready(vendor);
      subject.client.call.mockResolvedValue({
        status,
        body: { reason: 'x' },
        headers: {},
        retries: 0,
      });
      const result = await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      const message = `${vendor.apiName} API returned ${status}`;
      expect(result).toEqual({
        toolCallId: 'call-pin',
        content: JSON.stringify({ status, response: { reason: 'x' } }),
        status: 'error',
        mcpErrorDelta: {
          integrationId: vendor.integrationId,
          phase: 'tools/call',
          code,
          message,
        },
      });
      expect(rows(subject.service)).toEqual([failedRow(code, message)]);
    });

    it.each([
      ['인증 실패', 'authFailed', `${P}_AUTH_FAILED`],
      ['한도 초과', 'rateLimited', `${P}_RATE_LIMITED`],
      ['전송 실패', 'transportFailed', `${P}_TRANSPORT_FAILED`],
      ['토큰 갱신 실패', 'tokenRefreshFailed', `${P}_CALL_FAILED`],
      ['자격 증명 부족', 'incompleteCredentials', `${P}_CALL_FAILED`],
    ] as const)(
      '클라이언트 예외(%s)는 %s 다',
      async (_label, factory, code) => {
        const subject = await ready(vendor);
        const err = vendor[factory]();
        subject.client.call.mockRejectedValue(err);
        const result = await subject.provider.execute(
          toolCall(vendor.readTool, vendor.readArgs),
          EXEC_CTX,
        );
        expect(result.status).toBe('error');
        expect(JSON.parse(result.content).error.code).toBe(code);
        expect(result.mcpErrorDelta?.code).toBe(code);
        expect(rows(subject.service)).toEqual([failedRow(code, err.message)]);
      },
    );

    it.each([
      ['알 수 없는 Error', new Error('boom')],
      [
        'IntegrationError',
        new IntegrationError('INTEGRATION_NOT_CONNECTED', 'gone'),
      ],
    ])('클라이언트 예외(%s)는 *_CALL_FAILED 다', async (_label, err) => {
      const subject = await ready(vendor);
      subject.client.call.mockRejectedValue(err);
      const result = await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      expect(JSON.parse(result.content).error.code).toBe(`${P}_CALL_FAILED`);
      expect(rows(subject.service)).toEqual([
        failedRow(`${P}_CALL_FAILED`, err.message),
      ]);
    });
  });

  describe('도구 결과', () => {
    it('성공: content 는 상태 코드와 응답 본문이고 mcpErrorDelta 가 없다', async () => {
      const subject = await ready(vendor);
      subject.client.call.mockResolvedValue({
        status: 200,
        body: { items: [1, 2] },
        headers: {},
        retries: 0,
      });
      const result = await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      expect(result).toEqual({
        toolCallId: 'call-pin',
        content: JSON.stringify({ status: 200, response: { items: [1, 2] } }),
        status: 'success',
      });
      expect('mcpErrorDelta' in result).toBe(false);
    });

    it('인증 실패: content 에 응답 본문을 싣고 error 에 메시지를 둔다', async () => {
      const subject = await ready(vendor);
      const err = vendor.authFailed();
      subject.client.call.mockRejectedValue(err);
      const result: AgentToolResult = await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      expect(result).toEqual({
        toolCallId: 'call-pin',
        content: JSON.stringify({
          error: {
            code: `${P}_AUTH_FAILED`,
            message: err.message,
            response: err.responseBody,
          },
        }),
        status: 'error',
        error: err.message,
        mcpErrorDelta: {
          integrationId: vendor.integrationId,
          phase: 'tools/call',
          code: `${P}_AUTH_FAILED`,
          message: err.message,
        },
      });
    });

    it('한도 초과: content 에 코드와 메시지만 싣는다', async () => {
      const subject = await ready(vendor);
      const err = vendor.rateLimited();
      subject.client.call.mockRejectedValue(err);
      const result = await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      expect(result.content).toBe(
        JSON.stringify({
          error: { code: `${P}_RATE_LIMITED`, message: err.message },
        }),
      );
      expect(result.error).toBe(err.message);
    });

    it('필수 필드 누락: 빠진 필드 목록을 싣고 mcpErrorDelta 가 없다', async () => {
      const subject = await ready(vendor);
      const result = await subject.provider.execute(
        toolCall(vendor.missingTool, vendor.missingArgs),
        EXEC_CTX,
      );
      expect(result).toEqual({
        toolCallId: 'call-pin',
        content: JSON.stringify({
          error: { code: `${P}_MISSING_FIELDS`, missing: vendor.missingFields },
        }),
        status: 'error',
        error: `Missing required fields: ${vendor.missingFields.join(', ')}`,
      });
    });

    it('JSON 이 아닌 인자: *_MCP_TOOL_ARGS_INVALID 다', async () => {
      const subject = await ready(vendor);
      const result = await subject.provider.execute(
        toolCall(vendor.readTool, '{not json'),
        EXEC_CTX,
      );
      expect(result).toEqual({
        toolCallId: 'call-pin',
        content: JSON.stringify({
          error: { code: `${P}_MCP_TOOL_ARGS_INVALID` },
        }),
        status: 'error',
        error: 'Tool arguments are not valid JSON',
      });
    });

    it('없는 operation: *_UNKNOWN_OPERATION 이다', async () => {
      const subject = await ready(vendor);
      const result = await subject.provider.execute(
        toolCall(`mcp_${vendor.integrationId}__no_such_op`, {}),
        EXEC_CTX,
      );
      expect(result).toEqual({
        toolCallId: 'call-pin',
        content: JSON.stringify({
          error: { code: `${P}_UNKNOWN_OPERATION`, operation: 'no_such_op' },
        }),
        status: 'error',
        error: `Unknown ${vendor.name === 'Cafe24' ? 'cafe24' : 'makeshop'} operation no_such_op`,
      });
    });

    it('buildTools 를 부르지 않은 실행: *_MCP_NO_SESSION 이다', async () => {
      const subject = vendor.makeSubject();
      const result = await subject.provider.execute(
        toolCall(vendor.readTool, vendor.readArgs),
        EXEC_CTX,
      );
      expect(result.status).toBe('error');
      expect(JSON.parse(result.content).error.code).toBe(`${P}_MCP_NO_SESSION`);
      expect(subject.client.call).not.toHaveBeenCalled();
    });
  });
});

describe('동작 고정: 브리지 호출 조립', () => {
  it('Cafe24: path 변수를 URL 인코딩해 채우고 query 필드만 query 로, 선언되지 않은 필드와 null 은 버린다', async () => {
    const subject = await ready(VENDORS[0]);
    await subject.provider.execute(
      toolCall(`mcp_${CAFE24_PIN_INTEGRATION_ID}__product_get`, {
        product_no: 'a/b 1',
        shop_no: 1,
        variants: null,
        not_declared: 'x',
      }),
      EXEC_CTX,
    );
    expect(subject.client.call.mock.calls[0][1]).toEqual({
      method: 'GET',
      path: 'products/a%2Fb%201',
      query: { shop_no: 1 },
      body: undefined,
    });
  });

  it('Cafe24: 쓰기 도구는 body 필드를 body 로 보낸다', async () => {
    const subject = await ready(VENDORS[0]);
    await subject.provider.execute(
      toolCall(`mcp_${CAFE24_PIN_INTEGRATION_ID}__product_update`, {
        product_no: 7,
        shop_no: 1,
        display: 'T',
      }),
      EXEC_CTX,
    );
    expect(subject.client.call.mock.calls[0][1]).toEqual({
      method: 'PUT',
      path: 'products/7',
      query: {},
      body: { shop_no: 1, display: 'T' },
    });
  });

  it('Cafe24: 브리지는 페이지 인자를 따로 다루지 않아 선언되지 않은 limit · offset 은 버린다', async () => {
    const subject = await ready(VENDORS[0]);
    await subject.provider.execute(
      toolCall(`mcp_${CAFE24_PIN_INTEGRATION_ID}__product_list`, {
        shop_no: 1,
        limit: 10,
        offset: 20,
      }),
      EXEC_CTX,
    );
    expect(subject.client.call.mock.calls[0][1]).toEqual({
      method: 'GET',
      path: 'products',
      query: { shop_no: 1 },
      body: undefined,
    });
  });

  it('MakeShop: 선언된 limit · page 필드는 query 로 그대로 보낸다 (페이지 번호로 바꾸지 않는다)', async () => {
    const subject = await ready(VENDORS[1]);
    await subject.provider.execute(
      toolCall(`mcp_${MAKESHOP_PIN_INTEGRATION_ID}__get_cart_free`, {
        InquiryTimeFrom: '2026-01-01 00:00:00',
        limit: 10,
        page: 3,
        not_declared: 'x',
      }),
      EXEC_CTX,
    );
    expect(subject.client.call.mock.calls[0][1]).toEqual({
      method: 'GET',
      path: 'cart_free',
      query: { InquiryTimeFrom: '2026-01-01 00:00:00', limit: 10, page: 3 },
      body: undefined,
    });
  });

  it('MakeShop: 쓰기 도구는 body 필드를 body 로 보낸다', async () => {
    const subject = await ready(VENDORS[1]);
    await subject.provider.execute(
      toolCall(`mcp_${MAKESHOP_PIN_INTEGRATION_ID}__post_brand_create`, {
        type: 'BRAND',
        name: 'pin',
      }),
      EXEC_CTX,
    );
    expect(subject.client.call.mock.calls[0][1]).toEqual({
      method: 'POST',
      path: 'brand/create',
      query: {},
      body: { type: 'BRAND', name: 'pin' },
    });
  });
});
