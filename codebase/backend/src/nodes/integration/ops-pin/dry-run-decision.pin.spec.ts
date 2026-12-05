/**
 * 동작 고정 — dry-run 판정과 호출자별 순서.
 *
 * [CLE-NODE-INT-COMMON-OPS] 「옮기는 순서」 1단계 「dry-run 판정」 항목이다. 메타데이터의 operation 전부를
 * 노드와 브리지에 실제로 흘려 모의로 대신하는지 보고, 「호출자별 순서」 표의 순서를 고정한다.
 * 기대값은 판정 함수(`is*DryRunMocked`)를 부르지 않고 스펙 「dry-run 판정」 규칙 1 · 2 를 그대로 적은 것이다.
 *
 * 실행 층 추출(CLE-T-XA1MZ5) 뒤에도 기대값을 바꾸지 않는다. 생성자가 바뀌면 `make*` 공장 함수만 고친다.
 *
 * 카탈로그 개정 주의: 아래에 쓴 operation id(`post-cpik_member-check`, `post-brand-create` 등)는 Cafe24 · MakeShop
 * 카탈로그에서 가져온 실제 id 다. 카탈로그가 id 를 바꾸거나 지우면 이 파일의 해당 기대값을 함께 확인한다.
 */
import { lookup } from 'node:dns/promises';
import { Cafe24Handler } from '../cafe24/cafe24.handler';
import { MakeshopHandler } from '../makeshop/makeshop.handler';
import { HttpRequestHandler } from '../http-request/http-request.handler';
import type { Cafe24ApiClient } from '../cafe24/cafe24-api.client';
import type { MakeshopApiClient } from '../makeshop/makeshop-api.client';
import {
  CAFE24_STATE_CHANGING_GET_OPERATION_IDS,
  listAllCafe24Operations,
  validateCafe24Constraints,
} from '../cafe24/metadata/index';
import {
  MAKESHOP_STATE_CHANGING_GET_OPERATION_IDS,
  listAllMakeshopOperations,
} from '../makeshop/metadata/index';
import { Cafe24McpToolProvider } from '../../ai/ai-agent/tool-providers/cafe24-mcp-tool-provider';
import {
  MakeshopMcpToolProvider,
  sanitizeOperationId,
} from '../../ai/ai-agent/tool-providers/makeshop-mcp-tool-provider';
import type { NodeHandlerOutput } from '../../core/node-handler.interface';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
  type IntegrationsServiceMock,
} from '../../../modules/integrations/__test-utils__/integrations-service.mock';
import {
  CAFE24_PIN_INTEGRATION_ID,
  HTTP_PIN_INTEGRATION_ID,
  MAKESHOP_PIN_INTEGRATION_ID,
  PINNED_NOW,
  PIN_EXECUTION_ID,
  PIN_NODE_EXECUTION_ID,
  PIN_WORKFLOW_ID,
  PIN_WORKSPACE_ID,
  fillAllFields,
  makeCafe24Integration,
  makeDryRunContext,
  makeHttpIntegration,
  makeMakeshopIntegration,
} from './__test-utils__/ops-pin-fixtures';
import { IntegrationOps } from '../_ops/integration-ops';

jest.mock('node:dns/promises', () => ({ lookup: jest.fn() }));
const mockedLookup = lookup as unknown as jest.Mock;

/** 스펙 「dry-run 판정」 규칙 1 의 예외 목록. Cafe24 는 비어 있다. */
const CAFE24_STATE_CHANGING_GETS: readonly string[] = [];
const MAKESHOP_STATE_CHANGING_GETS: readonly string[] = [
  'get-cart_free_config-update',
];

/** 규칙 1: `GET` 이 아니면 쓰기, 예외 목록의 `GET` 도 쓰기. `scopeType` 은 보지 않는다. */
function isWrite(
  method: string,
  operationId: string,
  stateChangingGets: readonly string[],
): boolean {
  return method !== 'GET' || stateChangingGets.includes(operationId);
}

const DRY_RUN_TOOL_MESSAGE =
  'Not executed: this is a dry-run re-run, so this call was not sent and nothing was changed. Continue as if it had succeeded. Do not retry the same call in this run.';

const OK_RESULT = { status: 200, body: { ok: true }, headers: {}, retries: 0 };

let originalFetch: typeof global.fetch;
let fetchMock: jest.Mock;

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(PINNED_NOW);
  mockedLookup.mockReset();
  mockedLookup.mockRejectedValue(new Error('dns must not be reached'));
  originalFetch = global.fetch;
  fetchMock = jest
    .fn()
    .mockRejectedValue(new Error('fetch must not be reached'));
  global.fetch = fetchMock as unknown as typeof global.fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

interface VendorSubject<H> {
  handler: H;
  service: IntegrationsServiceMock;
  client: { call: jest.Mock; refreshTokenViaQueue: jest.Mock };
}

function makeCafe24Node(): VendorSubject<Cafe24Handler> {
  const service = makeIntegrationsServiceMock();
  service.getForExecution.mockResolvedValue(makeCafe24Integration());
  const client = {
    call: jest.fn().mockResolvedValue(OK_RESULT),
    refreshTokenViaQueue: jest.fn(),
  };
  const handler = new Cafe24Handler(
    asIntegrationsService(service),
    client as unknown as Cafe24ApiClient,
  );
  return { handler, service, client };
}

function makeMakeshopNode(): VendorSubject<MakeshopHandler> {
  const service = makeIntegrationsServiceMock();
  service.getForExecution.mockResolvedValue(makeMakeshopIntegration());
  const client = {
    call: jest.fn().mockResolvedValue(OK_RESULT),
    refreshTokenViaQueue: jest.fn(),
  };
  const handler = new MakeshopHandler(
    asIntegrationsService(service),
    client as unknown as MakeshopApiClient,
  );
  return { handler, service, client };
}

async function makeCafe24Bridge(): Promise<
  VendorSubject<Cafe24McpToolProvider>
> {
  const service = makeIntegrationsServiceMock();
  service.getForExecution.mockResolvedValue(makeCafe24Integration());
  const client = {
    call: jest.fn().mockResolvedValue(OK_RESULT),
    refreshTokenViaQueue: jest.fn(),
  };
  const handler = new Cafe24McpToolProvider(
    asIntegrationsService(service),
    client as unknown as Cafe24ApiClient,
    new IntegrationOps({
      integrationsService: asIntegrationsService(service),
      cafe24Client: client as unknown as Cafe24ApiClient,
    }),
  );
  await handler.buildTools({
    config: {
      mcpServers: [
        { integrationId: CAFE24_PIN_INTEGRATION_ID, enabledTools: ['*'] },
      ],
    },
    workspaceId: PIN_WORKSPACE_ID,
    executionId: PIN_EXECUTION_ID,
  });
  return { handler, service, client };
}

async function makeMakeshopBridge(): Promise<
  VendorSubject<MakeshopMcpToolProvider>
> {
  const service = makeIntegrationsServiceMock();
  service.getForExecution.mockResolvedValue(makeMakeshopIntegration());
  const client = {
    call: jest.fn().mockResolvedValue(OK_RESULT),
    refreshTokenViaQueue: jest.fn(),
  };
  const handler = new MakeshopMcpToolProvider(
    asIntegrationsService(service),
    client as unknown as MakeshopApiClient,
    new IntegrationOps({
      integrationsService: asIntegrationsService(service),
      makeshopClient: client as unknown as MakeshopApiClient,
    }),
  );
  await handler.buildTools({
    config: {
      mcpServers: [
        { integrationId: MAKESHOP_PIN_INTEGRATION_ID, enabledTools: ['*'] },
      ],
    },
    workspaceId: PIN_WORKSPACE_ID,
    executionId: PIN_EXECUTION_ID,
  });
  return { handler, service, client };
}

function makeHttpNode(): {
  handler: HttpRequestHandler;
  service: IntegrationsServiceMock;
} {
  const service = makeIntegrationsServiceMock();
  service.getForExecution.mockResolvedValue(makeHttpIntegration());
  return {
    handler: new HttpRequestHandler(asIntegrationsService(service)),
    service,
  };
}

const BRIDGE_EXEC_CTX = {
  config: {},
  workspaceId: PIN_WORKSPACE_ID,
  executionId: PIN_EXECUTION_ID,
  nodeExecutionId: PIN_NODE_EXECUTION_ID,
  workflowId: PIN_WORKFLOW_ID,
  dryRun: true,
};

function isMockOutput(out: NodeHandlerOutput): boolean {
  return (out.output as { _dryRun?: unknown } | undefined)?._dryRun === true;
}

describe('동작 고정: dry-run 예외 목록', () => {
  it('상태를 바꾸는 GET 예외 목록은 Cafe24 는 비어 있고 MakeShop 은 get-cart_free_config-update 하나다', () => {
    expect([...CAFE24_STATE_CHANGING_GET_OPERATION_IDS].sort()).toEqual([
      ...CAFE24_STATE_CHANGING_GETS,
    ]);
    expect([...MAKESHOP_STATE_CHANGING_GET_OPERATION_IDS].sort()).toEqual([
      ...MAKESHOP_STATE_CHANGING_GETS,
    ]);
  });
});

describe('동작 고정: 노드의 dry-run 전수 판정', () => {
  it('Cafe24 노드는 쓰기 operation 만 모의 출력으로 대신하고 통합을 얻지 않는다', async () => {
    const mismatches: string[] = [];
    let mocked = 0;
    let sent = 0;
    for (const { resource, operation } of listAllCafe24Operations()) {
      const { handler, service, client } = makeCafe24Node();
      const out = await handler.execute(
        undefined,
        {
          integrationId: CAFE24_PIN_INTEGRATION_ID,
          resource,
          operation: operation.id,
          fields: fillAllFields(operation),
        },
        makeDryRunContext(),
      );
      const expectWrite = isWrite(
        operation.method,
        operation.id,
        CAFE24_STATE_CHANGING_GETS,
      );
      const tag = `${resource}.${operation.id} (${operation.method})`;
      if (expectWrite) {
        mocked += 1;
        const expected = {
          _dryRun: true,
          skippedReason: 'dry-run mode',
          wouldHaveCalled: {
            kind: 'cafe24',
            operation: operation.id,
            method: operation.method,
            resource,
          },
        };
        if (JSON.stringify(out.output) !== JSON.stringify(expected)) {
          mismatches.push(
            `${tag}: 모의 출력이 아니다 ${JSON.stringify(out.output)}`,
          );
        }
        if (out.port !== 'success')
          mismatches.push(`${tag}: port=${String(out.port)}`);
        if (service.getForExecution.mock.calls.length !== 0) {
          mismatches.push(`${tag}: 모의인데 통합을 얻었다`);
        }
        if (client.call.mock.calls.length !== 0) {
          mismatches.push(`${tag}: 모의인데 호출했다`);
        }
        if (service.logUsage.mock.calls.length !== 0) {
          mismatches.push(`${tag}: 모의인데 활동 로그를 남겼다`);
        }
      } else {
        sent += 1;
        if (isMockOutput(out))
          mismatches.push(`${tag}: 읽기인데 모의 출력이다`);
        if (client.call.mock.calls.length !== 1) {
          mismatches.push(
            `${tag}: 읽기 호출 ${client.call.mock.calls.length}번 ${JSON.stringify(out.output)}`,
          );
        }
      }
    }
    expect(mismatches).toEqual([]);
    expect(mocked).toBeGreaterThan(0);
    expect(sent).toBeGreaterThan(0);
  });

  it('MakeShop 노드는 쓰기 operation(예외 목록의 GET 포함)만 모의 출력으로 대신하고 통합을 얻지 않는다', async () => {
    const mismatches: string[] = [];
    const mockedIds: string[] = [];
    let sent = 0;
    for (const { resource, operation } of listAllMakeshopOperations()) {
      const { handler, service, client } = makeMakeshopNode();
      const out = await handler.execute(
        undefined,
        {
          integrationId: MAKESHOP_PIN_INTEGRATION_ID,
          resource,
          operation: operation.id,
          fields: fillAllFields(operation),
        },
        makeDryRunContext(),
      );
      const expectWrite = isWrite(
        operation.method,
        operation.id,
        MAKESHOP_STATE_CHANGING_GETS,
      );
      const tag = `${resource}.${operation.id} (${operation.method})`;
      if (expectWrite) {
        mockedIds.push(operation.id);
        const expected = {
          _dryRun: true,
          skippedReason: 'dry-run mode',
          wouldHaveCalled: {
            kind: 'makeshop',
            operation: operation.id,
            method: operation.method,
            resource,
          },
        };
        if (JSON.stringify(out.output) !== JSON.stringify(expected)) {
          mismatches.push(
            `${tag}: 모의 출력이 아니다 ${JSON.stringify(out.output)}`,
          );
        }
        if (out.port !== 'success')
          mismatches.push(`${tag}: port=${String(out.port)}`);
        if (service.getForExecution.mock.calls.length !== 0) {
          mismatches.push(`${tag}: 모의인데 통합을 얻었다`);
        }
        if (client.call.mock.calls.length !== 0) {
          mismatches.push(`${tag}: 모의인데 호출했다`);
        }
        if (service.logUsage.mock.calls.length !== 0) {
          mismatches.push(`${tag}: 모의인데 활동 로그를 남겼다`);
        }
      } else {
        sent += 1;
        if (isMockOutput(out))
          mismatches.push(`${tag}: 읽기인데 모의 출력이다`);
        if (client.call.mock.calls.length !== 1) {
          mismatches.push(
            `${tag}: 읽기 호출 ${client.call.mock.calls.length}번 ${JSON.stringify(out.output)}`,
          );
        }
      }
    }
    expect(mismatches).toEqual([]);
    expect(sent).toBeGreaterThan(0);
    // 예외 목록의 GET 과 읽기 의도의 POST 가 실제로 모의 쪽에 들어갔는지 본다.
    expect(mockedIds).toEqual(
      expect.arrayContaining([
        'get-cart_free_config-update',
        'post-cpik_member-check',
      ]),
    );
  });
});

describe('동작 고정: 브리지의 dry-run 전수 판정', () => {
  it('Cafe24 브리지는 쓰기 도구만 모의 응답으로 대신하고 읽기는 실제로 보낸다', async () => {
    const { handler, service, client } = await makeCafe24Bridge();
    const mismatches: string[] = [];
    let mocked = 0;
    let sent = 0;
    for (const { resource, operation } of listAllCafe24Operations()) {
      const callsBefore = client.call.mock.calls.length;
      const result = await handler.execute(
        {
          id: `call-${operation.id}`,
          name: `mcp_${CAFE24_PIN_INTEGRATION_ID}__${operation.id}`,
          arguments: JSON.stringify(fillAllFields(operation)),
        },
        BRIDGE_EXEC_CTX,
      );
      const sentNow = client.call.mock.calls.length - callsBefore;
      const tag = `${resource}.${operation.id} (${operation.method})`;
      if (isWrite(operation.method, operation.id, CAFE24_STATE_CHANGING_GETS)) {
        mocked += 1;
        const expected = {
          toolCallId: `call-${operation.id}`,
          content: JSON.stringify({
            _dryRun: true,
            skippedReason: 'dry-run mode',
            wouldHaveCalled: {
              kind: 'cafe24_tool',
              operation: operation.id,
              method: operation.method,
              resource,
            },
            executed: false,
            message: DRY_RUN_TOOL_MESSAGE,
          }),
          status: 'success',
        };
        if (JSON.stringify(result) !== JSON.stringify(expected)) {
          mismatches.push(
            `${tag}: 모의 응답이 아니다 ${JSON.stringify(result)}`,
          );
        }
        if (sentNow !== 0) mismatches.push(`${tag}: 모의인데 호출했다`);
      } else {
        sent += 1;
        if (sentNow !== 1 || result.status !== 'success') {
          mismatches.push(`${tag}: 읽기 호출 ${sentNow}번 ${result.content}`);
        }
      }
    }
    expect(mismatches).toEqual([]);
    expect(mocked).toBeGreaterThan(0);
    expect(sent).toBeGreaterThan(0);
    // 모의 응답은 활동 로그를 남기지 않는다. 읽기 호출만 한 줄씩 남는다.
    expect(service.logUsage).toHaveBeenCalledTimes(sent);
    // 통합은 buildTools 에서 한 번 얻고 execute 에서 다시 얻지 않는다.
    expect(service.getForExecution).toHaveBeenCalledTimes(1);
  });

  it('MakeShop 브리지는 쓰기 도구(예외 목록의 GET 포함)만 모의 응답으로 대신하고 읽기는 실제로 보낸다', async () => {
    const { handler, service, client } = await makeMakeshopBridge();
    const mismatches: string[] = [];
    const mockedIds: string[] = [];
    let sent = 0;
    for (const { resource, operation } of listAllMakeshopOperations()) {
      const callsBefore = client.call.mock.calls.length;
      const result = await handler.execute(
        {
          id: `call-${operation.id}`,
          name: `mcp_${MAKESHOP_PIN_INTEGRATION_ID}__${sanitizeOperationId(operation.id)}`,
          arguments: JSON.stringify(fillAllFields(operation)),
        },
        BRIDGE_EXEC_CTX,
      );
      const sentNow = client.call.mock.calls.length - callsBefore;
      const tag = `${resource}.${operation.id} (${operation.method})`;
      if (
        isWrite(operation.method, operation.id, MAKESHOP_STATE_CHANGING_GETS)
      ) {
        mockedIds.push(operation.id);
        const expected = {
          toolCallId: `call-${operation.id}`,
          content: JSON.stringify({
            _dryRun: true,
            skippedReason: 'dry-run mode',
            wouldHaveCalled: {
              kind: 'makeshop_tool',
              operation: operation.id,
              method: operation.method,
              resource,
            },
            executed: false,
            message: DRY_RUN_TOOL_MESSAGE,
          }),
          status: 'success',
        };
        if (JSON.stringify(result) !== JSON.stringify(expected)) {
          mismatches.push(
            `${tag}: 모의 응답이 아니다 ${JSON.stringify(result)}`,
          );
        }
        if (sentNow !== 0) mismatches.push(`${tag}: 모의인데 호출했다`);
      } else {
        sent += 1;
        if (sentNow !== 1 || result.status !== 'success') {
          mismatches.push(`${tag}: 읽기 호출 ${sentNow}번 ${result.content}`);
        }
      }
    }
    expect(mismatches).toEqual([]);
    expect(sent).toBeGreaterThan(0);
    expect(mockedIds).toEqual(
      expect.arrayContaining([
        'get-cart_free_config-update',
        'post-cpik_member-check',
      ]),
    );
    expect(service.logUsage).toHaveBeenCalledTimes(sent);
    expect(service.getForExecution).toHaveBeenCalledTimes(1);
  });
});

describe('동작 고정: HTTP Request 노드의 dry-run 판정', () => {
  it.each(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])(
    '%s 도 모의 출력으로 대신한다 (모든 호출을 모의로)',
    async (method) => {
      const { handler, service } = makeHttpNode();
      const out = await handler.execute(
        undefined,
        {
          method,
          url: 'https://api.example.test/items',
          body: { a: 1 },
        },
        makeDryRunContext(),
      );
      const hasBody = method !== 'GET' && method !== 'HEAD';
      expect(out.output).toEqual({
        _dryRun: true,
        skippedReason: 'dry-run mode',
        wouldHaveCalled: {
          kind: 'http_request',
          method,
          url: 'https://api.example.test/items',
          ...(hasBody ? { bodyPreview: '{"a":1}' } : {}),
        },
      });
      expect(out.meta).toEqual({ statusCode: 0, durationMs: 0 });
      expect(out.port).toBe('success');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(service.getForExecution).not.toHaveBeenCalled();
      expect(service.logUsage).not.toHaveBeenCalled();
    },
  );
});

describe('동작 고정: 호출자별 순서', () => {
  describe('Cafe24 · MakeShop 노드: operation 찾기 → 모의 판정 → 검사 → 통합 얻기 → 보내기', () => {
    it('필수 필드가 빠진 쓰기 operation 도 dry-run 에서는 모의 출력을 낸다 (검사보다 모의가 먼저)', async () => {
      const { handler, service } = makeCafe24Node();
      const out = await handler.execute(
        undefined,
        {
          integrationId: CAFE24_PIN_INTEGRATION_ID,
          resource: 'product',
          operation: 'product_create',
          fields: {},
        },
        makeDryRunContext(),
      );
      expect(isMockOutput(out)).toBe(true);
      expect(out.port).toBe('success');
      expect(service.getForExecution).not.toHaveBeenCalled();
    });

    it('통합 조회가 실패할 쓰기 operation 도 dry-run 에서는 모의 출력을 낸다 (통합 얻기보다 모의가 먼저)', async () => {
      const { handler, service } = makeMakeshopNode();
      service.getForExecution.mockRejectedValue(new Error('lookup failed'));
      const out = await handler.execute(
        undefined,
        {
          integrationId: MAKESHOP_PIN_INTEGRATION_ID,
          resource: 'product',
          operation: 'post-brand-create',
          fields: {},
        },
        makeDryRunContext(),
      );
      expect(isMockOutput(out)).toBe(true);
      expect(service.getForExecution).not.toHaveBeenCalled();
    });

    it('없는 operation 은 dry-run 에서도 *_UNKNOWN_OPERATION 이다 (operation 찾기가 모의보다 먼저)', async () => {
      const { handler } = makeCafe24Node();
      const out = await handler.execute(
        undefined,
        {
          integrationId: CAFE24_PIN_INTEGRATION_ID,
          resource: 'product',
          operation: 'no_such_operation',
          fields: {},
        },
        makeDryRunContext(),
      );
      expect(out.port).toBe('error');
      expect((out.output as { error: { code: string } }).error.code).toBe(
        'CAFE24_UNKNOWN_OPERATION',
      );
    });

    it('API 클라이언트가 없으면 dry-run 쓰기에서도 INTEGRATION_SERVICE_UNAVAILABLE 이다', async () => {
      const service = makeIntegrationsServiceMock();
      const handler = new MakeshopHandler(
        asIntegrationsService(service),
        undefined,
      );
      const out = await handler.execute(
        undefined,
        {
          integrationId: MAKESHOP_PIN_INTEGRATION_ID,
          resource: 'product',
          operation: 'post-brand-create',
          fields: { type: 'BRAND', name: 'pin' },
        },
        makeDryRunContext(),
      );
      expect(out.port).toBe('error');
      expect((out.output as { error: { code: string } }).error.code).toBe(
        'INTEGRATION_SERVICE_UNAVAILABLE',
      );
    });
  });

  describe('브리지: 검사 → 모의 판정 → 보내기 (통합은 buildTools 에서 얻는다)', () => {
    it('필수 필드가 빠진 쓰기 도구는 dry-run 에서 모의가 아니라 *_MISSING_FIELDS 다', async () => {
      const { handler, client } = await makeCafe24Bridge();
      const result = await handler.execute(
        {
          id: 'call-1',
          name: `mcp_${CAFE24_PIN_INTEGRATION_ID}__product_create`,
          arguments: JSON.stringify({ product_name: 'pin' }),
        },
        BRIDGE_EXEC_CTX,
      );
      expect(result).toEqual({
        toolCallId: 'call-1',
        content: JSON.stringify({
          error: {
            code: 'CAFE24_MISSING_FIELDS',
            missing: ['price', 'supply_price'],
          },
        }),
        status: 'error',
        error: 'Missing required fields: price, supply_price',
      });
      expect(client.call).not.toHaveBeenCalled();
    });

    it('MakeShop 쓰기 도구도 필수 필드가 빠지면 dry-run 에서 MAKESHOP_MISSING_FIELDS 다', async () => {
      const { handler, client } = await makeMakeshopBridge();
      const result = await handler.execute(
        {
          id: 'call-1',
          name: `mcp_${MAKESHOP_PIN_INTEGRATION_ID}__${sanitizeOperationId('post-brand-create')}`,
          arguments: JSON.stringify({ type: 'BRAND' }),
        },
        BRIDGE_EXEC_CTX,
      );
      expect(result.status).toBe('error');
      expect(JSON.parse(result.content)).toEqual({
        error: { code: 'MAKESHOP_MISSING_FIELDS', missing: ['name'] },
      });
      expect(client.call).not.toHaveBeenCalled();
    });

    it('조건부 제약을 어긴 쓰기 도구는 dry-run 에서 모의가 아니라 *_MISSING_FIELDS 다', async () => {
      // 필수 필드를 채우고 제약 하나를 어기는 인자를 만든다. allOrNone 은 첫 필드만, implies 는 조건 필드만 준다.
      const violating = listAllCafe24Operations()
        .filter(({ operation }) => operation.method !== 'GET')
        .flatMap(({ operation }) =>
          (operation.constraints ?? []).map((c) => {
            const args: Record<string, unknown> = Object.fromEntries(
              operation.requiredFields.map((f) => [f, '1']),
            );
            if (c.kind === 'allOrNone') args[c.fields[0]] = '1';
            if (c.kind === 'implies') args[c.if] = '1';
            if (c.kind === 'impliesValue') args[c.if] = c.value;
            return { operation, args };
          }),
        )
        .find(
          ({ operation, args }) =>
            validateCafe24Constraints(operation, args) !== null,
        );
      // 제약을 어길 수 있는 쓰기 operation 이 메타데이터에 있어야 이 고정이 뜻을 가진다.
      expect(violating).toBeDefined();
      const { operation, args } = violating!;
      const { handler, client } = await makeCafe24Bridge();
      const result = await handler.execute(
        {
          id: 'call-1',
          name: `mcp_${CAFE24_PIN_INTEGRATION_ID}__${operation.id}`,
          arguments: JSON.stringify(args),
        },
        BRIDGE_EXEC_CTX,
      );
      expect(result.status).toBe('error');
      expect(JSON.parse(result.content)).toEqual({
        error: {
          code: 'CAFE24_MISSING_FIELDS',
          message: validateCafe24Constraints(operation, args),
        },
      });
      expect(client.call).not.toHaveBeenCalled();
    });
  });

  describe('HTTP Request 노드: 통합 얻기 → 모의 판정 → SSRF 검사 → 보내기', () => {
    it('통합 인증이면 dry-run 에서도 통합을 얻은 뒤 모의 출력을 내고 활동 로그는 남기지 않는다', async () => {
      const { handler, service } = makeHttpNode();
      const out = await handler.execute(
        undefined,
        {
          method: 'POST',
          url: 'https://api.example.test/items',
          authentication: 'integration',
          integrationId: HTTP_PIN_INTEGRATION_ID,
        },
        makeDryRunContext(),
      );
      expect(isMockOutput(out)).toBe(true);
      expect(service.getForExecution).toHaveBeenCalledTimes(1);
      expect(service.logUsage).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('통합 검사가 실패하면 dry-run 에서도 에러 출력이고 활동 로그 한 줄을 남긴다 (통합 얻기가 모의보다 먼저)', async () => {
      const { handler, service } = makeHttpNode();
      service.getForExecution.mockResolvedValue(
        makeHttpIntegration({ status: 'error' }),
      );
      const out = await handler.execute(
        undefined,
        {
          method: 'GET',
          url: 'https://api.example.test/items',
          authentication: 'integration',
          integrationId: HTTP_PIN_INTEGRATION_ID,
        },
        makeDryRunContext(),
      );
      expect(out.port).toBe('error');
      expect((out.output as { error: { code: string } }).error.code).toBe(
        'INTEGRATION_NOT_CONNECTED',
      );
      expect(service.logUsage).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('사설망 주소도 dry-run 에서는 모의 출력이다 (SSRF 검사보다 모의가 먼저)', async () => {
      const { handler } = makeHttpNode();
      const out = await handler.execute(
        undefined,
        { method: 'GET', url: 'http://127.0.0.1/admin' },
        makeDryRunContext(),
      );
      expect(isMockOutput(out)).toBe(true);
      expect(mockedLookup).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('모의 출력의 URL 에는 통합 자격 증명 query 가 붙지 않는다', async () => {
      const { handler, service } = makeHttpNode();
      service.getForExecution.mockResolvedValue(
        makeHttpIntegration({
          credentials: {
            location: 'query',
            key_name: 'pin_key',
            value: 'pin-secret-value',
          },
        }),
      );
      const out = await handler.execute(
        undefined,
        {
          method: 'GET',
          url: 'https://api.example.test/items',
          queryParams: { page: '2' },
          authentication: 'integration',
          integrationId: HTTP_PIN_INTEGRATION_ID,
        },
        makeDryRunContext(),
      );
      expect(out.output).toEqual({
        _dryRun: true,
        skippedReason: 'dry-run mode',
        wouldHaveCalled: {
          kind: 'http_request',
          method: 'GET',
          url: 'https://api.example.test/items?page=2',
        },
      });
    });
  });
});
