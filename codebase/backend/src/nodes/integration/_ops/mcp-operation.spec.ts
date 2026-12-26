/**
 * 실행 층 MCP 대상([CLE-NODE-INT-COMMON-OPS-MCP]) 단위 테스트. 실제 SDK 로 loopback 의 가짜 MCP 서버를 부른다.
 */
import { Logger } from '@nestjs/common';
import type { Integration } from '../../../modules/integrations/entities/integration.entity';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
  type IntegrationsServiceMock,
} from '../../../modules/integrations/__test-utils__/integrations-service.mock';
import {
  type FakeMcpReply,
  type FakeMcpScript,
  type FakeMcpServer,
  type FakeMcpTool,
  FLOOD,
  floodErrorReply,
  floodReply,
  startFakeMcpServer,
  waitForMessages,
  waitForTransfers,
} from '../../../modules/mcp/__test-utils__/fake-mcp-server';
import {
  McpClientService,
  McpHostBlockedError,
} from '../../../modules/mcp/mcp-client.service';
import {
  PIN_NODE_EXECUTION_ID,
  PIN_NODE_ID,
  PIN_WORKFLOW_ID,
  rows,
} from '../ops-pin/__test-utils__/ops-pin-fixtures';
import { makeMcpIntegration } from './__test-utils__/message-integrations';
import { IntegrationOps } from './integration-ops';
import type {
  McpOpTarget,
  OpContext,
  OpFailure,
  OpResult,
} from './integration-ops.types';

const CTX: OpContext = {
  nodeExecutionId: PIN_NODE_EXECUTION_ID,
  workflowId: PIN_WORKFLOW_ID,
  nodeId: PIN_NODE_ID,
  dryRun: 'off',
};
const SERVER_TEXT = 'server says hong@example.com';
const FLOOD_BYTES = 30 * 1024 * 1024;
const INPUT_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    priority: { type: 'string', enum: ['low', 'high'] },
  },
  required: ['title', 'priority'],
};
const CREATE_TICKET: FakeMcpTool = {
  name: 'create_ticket',
  inputSchema: INPUT_SCHEMA,
};
const TARGET: McpOpTarget = {
  service: 'mcp',
  tool: 'create_ticket',
  args: { title: '배송 문의', priority: 'low' },
  inputSchema: INPUT_SCHEMA,
};

let servers: FakeMcpServer[] = [];

async function mcp(script: FakeMcpScript = {}): Promise<FakeMcpServer> {
  const server = await startFakeMcpServer({
    tools: [CREATE_TICKET],
    ...script,
  });
  servers.push(server);
  return server;
}

/** `method` 에만 정한 답을 준다. */
const replyTo =
  (method: string, reply: FakeMcpReply): FakeMcpScript['respond'] =>
  (message) =>
    message.method === method ? reply : undefined;

function makeSubject(config: Record<string, unknown> = {}): {
  ops: IntegrationOps;
  service: IntegrationsServiceMock;
  /** 이 대상이 연 세션의 `close`. */
  closes: jest.SpyInstance[];
} {
  const values: Record<string, unknown> = {
    'mcp.allowInsecureUrl': true,
    ...config,
  };
  const service = makeIntegrationsServiceMock();
  const mcpClient = new McpClientService({
    get: (key: string) => values[key],
  } as never);
  // 끝난 세션의 소켓은 fetch 의 유휴 연결로 잠시 남는다. 그래서 세션을 닫았는지를 본다.
  const closes: jest.SpyInstance[] = [];
  const connect = mcpClient.connect.bind(mcpClient);
  jest.spyOn(mcpClient, 'connect').mockImplementation(async (...args) => {
    const session = await connect(...args);
    closes.push(jest.spyOn(session, 'close'));
    return session;
  });
  return {
    ops: new IntegrationOps({
      integrationsService: asIntegrationsService(service),
      mcpClient,
    }),
    service,
    closes,
  };
}

function send(
  ops: IntegrationOps,
  integration: Integration,
  target: Partial<McpOpTarget> = {},
  ctx: Partial<OpContext> = {},
): Promise<OpResult> {
  return ops.run({ ...TARGET, ...target }, { ...CTX, ...ctx }, () =>
    Promise.resolve(integration),
  );
}

function asFailure(result: OpResult): OpFailure {
  if (result.kind !== 'failed') {
    throw new Error(`expected a failure, got ${result.kind}`);
  }
  return result;
}

const failedRow = (code: string): Record<string, unknown> => ({
  status: 'failed',
  error: { code, message: expect.any(String) },
  api: { label: 'create_ticket', method: null, path: null },
});

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
});

afterEach(async () => {
  await Promise.all(servers.map((server) => server.close()));
  servers = [];
  jest.restoreAllMocks();
});

describe('MCP 대상 — 보내기', () => {
  it('연결하고 도구를 찾아 한 번 부른 뒤 닫는다', async () => {
    const server = await mcp({
      respond: replyTo('tools/call', {
        result: {
          content: [{ type: 'text', text: '접수' }],
          structuredContent: { id: 'T-1' },
        },
      }),
    });
    const { ops, service } = makeSubject();
    const result = await send(
      ops,
      makeMcpIntegration(
        { url: server.url, token: 'secret-token' },
        { authType: 'bearer_token' },
      ),
    );

    expect(result).toEqual({
      kind: 'response',
      body: {
        content: [{ type: 'text', text: '접수' }],
        structuredContent: { id: 'T-1' },
      },
      meta: {},
      durationMs: expect.any(Number),
    });
    expect(server.received('tools/call')).toEqual([
      { name: 'create_ticket', arguments: TARGET.args },
    ]);
    expect(server.received('tools/list')).toHaveLength(1);
    expect(server.messages()[0].headers.authorization).toBe(
      'Bearer secret-token',
    );
    expect(rows(service)).toEqual([
      expect.objectContaining({
        status: 'success',
        error: null,
        api: { label: 'create_ticket', method: null, path: null },
      }),
    ]);
  });

  it.each<[string, FakeMcpScript, string]>([
    ['성공', {}, 'response'],
    ['없는 도구', { tools: [] }, 'failed'],
    [
      '바뀐 규격',
      {
        tools: [{ ...CREATE_TICKET, execution: { taskSupport: 'required' } }],
      },
      'failed',
    ],
    [
      '목록 조회 실패',
      { respond: replyTo('tools/list', { status: 500 }) },
      'failed',
    ],
    [
      'isError',
      {
        respond: replyTo('tools/call', {
          result: { isError: true, content: [] },
        }),
      },
      'failed',
    ],
    [
      '도구 호출 실패',
      { respond: replyTo('tools/call', { status: 500 }) },
      'failed',
    ],
  ])('결과와 무관하게 세션을 한 번 닫는다: %s', async (_name, script, kind) => {
    const server = await mcp(script);
    const { ops, closes } = makeSubject();
    const result = await send(ops, makeMcpIntegration({ url: server.url }));
    expect(result.kind).toBe(kind);
    expect(closes).toHaveLength(1);
    expect(closes[0]).toHaveBeenCalledTimes(1);
  });

  it('structuredContent 가 없으면 body 에도 없다', async () => {
    const server = await mcp();
    const result = await send(
      makeSubject().ops,
      makeMcpIntegration({ url: server.url }),
    );
    expect(result).toMatchObject({
      body: { content: [{ type: 'text', text: 'ok' }] },
    });
    expect(result).not.toHaveProperty('body.structuredContent');
  });

  it('도구를 찾을 때까지 다음 쪽을 받고 찾으면 멈춘다', async () => {
    const server = await mcp({
      pages: [[{ name: 'a' }], [CREATE_TICKET], [{ name: 'b' }]],
    });
    const result = await send(
      makeSubject().ops,
      makeMcpIntegration({ url: server.url }),
    );
    expect(result.kind).toBe('response');
    expect(server.received('tools/list')).toEqual([{}, { cursor: '1' }]);
  });

  it('20쪽까지만 받고 없으면 없는 도구로 본다', async () => {
    const pages = Array.from({ length: 25 }, (_, i) => [{ name: `t${i}` }]);
    pages[22] = [CREATE_TICKET];
    const server = await mcp({ pages });
    const { ops, service } = makeSubject();
    const failure = asFailure(
      await send(ops, makeMcpIntegration({ url: server.url })),
    );
    expect(failure).toMatchObject({
      code: 'MCP_UNKNOWN_TOOL',
      requestSent: false,
    });
    expect(server.received('tools/list')).toHaveLength(20);
    expect(rows(service)).toEqual([
      expect.objectContaining(failedRow('MCP_UNKNOWN_TOOL')),
    ]);
  });

  it('같은 nextCursor 가 다시 오면 멈춘다', async () => {
    const server = await mcp({
      respond: replyTo('tools/list', {
        result: { tools: [], nextCursor: 'same' },
      }),
    });
    const failure = asFailure(
      await send(makeSubject().ops, makeMcpIntegration({ url: server.url })),
    );
    expect(failure.code).toBe('MCP_UNKNOWN_TOOL');
    expect(server.received('tools/list')).toHaveLength(2);
  });
});

describe('MCP 대상 — 인자와 규격', () => {
  it.each([
    ['필수 인자 없음', { title: 'a' }, { missing: ['priority'] }],
    [
      '선택지 밖',
      { title: 'a', priority: 'urgent' },
      { violation: expect.stringContaining('priority') },
    ],
    [
      '종류가 다름',
      { title: 1, priority: 'low' },
      { violation: expect.stringContaining('title') },
    ],
  ])(
    '사본과 맞지 않으면 연결하지 않는다: %s',
    async (_label, args, invalidInput) => {
      const server = await mcp();
      const { ops, service } = makeSubject();
      const integration = makeMcpIntegration({ url: server.url });
      const expected = {
        kind: 'failed',
        code: 'INVALID_TOOL_ARGUMENTS',
        requestSent: false,
        invalidInput,
      };
      await expect(send(ops, integration, { args })).resolves.toMatchObject(
        expected,
      );
      await expect(
        send(ops, integration, { args }, { dryRun: 'writes' }),
      ).resolves.toMatchObject(expected);
      expect(server.messages()).toEqual([]);
      expect(rows(service)).toEqual([]);
    },
  );

  it('인자 값은 메시지에 싣지 않는다', async () => {
    const failure = asFailure(
      await send(makeSubject().ops, makeMcpIntegration({}), {
        args: { title: 'a', priority: 'hong@example.com' },
      }),
    );
    expect(JSON.stringify(failure)).not.toContain('hong@example.com');
  });

  it.each([
    [
      '필수 인자가 늘었다',
      {
        ...CREATE_TICKET,
        inputSchema: {
          ...INPUT_SCHEMA,
          required: ['title', 'priority', 'assignee'],
        },
      },
    ],
    [
      '태스크로만 부르는 도구가 됐다',
      { ...CREATE_TICKET, execution: { taskSupport: 'required' } },
    ],
  ])('부르지 않고 MCP_TOOL_CHANGED 다: %s', async (_label, tool) => {
    const server = await mcp({ tools: [tool] });
    const { ops, service } = makeSubject();
    const failure = asFailure(
      await send(ops, makeMcpIntegration({ url: server.url })),
    );
    expect(failure).toMatchObject({
      code: 'MCP_TOOL_CHANGED',
      requestSent: false,
    });
    expect(server.received('tools/call')).toEqual([]);
    expect(rows(service)).toEqual([
      expect.objectContaining(failedRow('MCP_TOOL_CHANGED')),
    ]);
  });

  it('사본에 없는 필수 인자의 이름은 서버가 준 글이라 싣지 않고 개수만 적는다', async () => {
    const server = await mcp({
      tools: [
        {
          ...CREATE_TICKET,
          inputSchema: {
            type: 'object',
            properties: { priority: { type: 'number' } },
            required: ['title', SERVER_TEXT, 'assignee'],
          },
        },
      ],
    });
    const { ops, service } = makeSubject();
    const failure = asFailure(
      await send(ops, makeMcpIntegration({ url: server.url })),
    );
    expect(failure.message).toBe(
      'MCP tool "create_ticket" changed and no longer accepts the arguments: priority (type), 2 new required argument(s)',
    );
    expect(JSON.stringify([failure, rows(service)])).not.toMatch(
      /hong@example\.com|assignee/,
    );
  });

  it('사본에서 선택이던 인자가 필수가 되면 이름을 적는다', async () => {
    const optional = { ...INPUT_SCHEMA, required: ['title'] };
    const server = await mcp();
    const failure = asFailure(
      await send(makeSubject().ops, makeMcpIntegration({ url: server.url }), {
        inputSchema: optional,
        args: { title: '배송 문의' },
      }),
    );
    expect(failure).toMatchObject({
      code: 'MCP_TOOL_CHANGED',
      message: expect.stringContaining('arguments: priority (missing)'),
    });
  });

  it('선택 인자가 늘거나 설명이 바뀐 것은 보낸다', async () => {
    const server = await mcp({
      tools: [
        {
          ...CREATE_TICKET,
          description: '새 설명',
          inputSchema: {
            ...INPUT_SCHEMA,
            properties: {
              ...INPUT_SCHEMA.properties,
              note: { type: 'string' },
            },
          },
          execution: { taskSupport: 'optional' },
        },
      ],
    });
    const result = await send(
      makeSubject().ops,
      makeMcpIntegration({ url: server.url }),
    );
    expect(result.kind).toBe('response');
  });
});

describe('MCP 대상 — dry-run', () => {
  it.each(['writes', 'all'] as const)(
    '%s 면 연결하지 않고 이름만 돌려준다',
    async (dryRun) => {
      const server = await mcp();
      const result = await send(
        makeSubject().ops,
        makeMcpIntegration({ url: server.url }),
        {},
        { dryRun },
      );
      expect(result).toEqual({
        kind: 'mocked',
        wouldHaveCalled: {
          tool: 'create_ticket',
          arguments: ['title', 'priority'],
        },
      });
      expect(server.messages()).toEqual([]);
    },
  );
});

describe('MCP 대상 — 도구를 부르기 전의 실패', () => {
  it.each([
    [
      '유형이 다름',
      makeMcpIntegration({}, { serviceType: 'http' }),
      'INTEGRATION_TYPE_MISMATCH',
    ],
    [
      '연결됨이 아님',
      makeMcpIntegration({}, { status: 'error' }),
      'INTEGRATION_NOT_CONNECTED',
    ],
    ['url 없음', makeMcpIntegration({}), 'INTEGRATION_INCOMPLETE'],
    [
      'token 없음',
      makeMcpIntegration(
        { url: 'https://mcp.example.com' },
        { authType: 'bearer_token' },
      ),
      'INTEGRATION_INCOMPLETE',
    ],
    [
      '모르는 인증 유형',
      makeMcpIntegration(
        { url: 'https://mcp.example.com' },
        { authType: 'oauth2' },
      ),
      'INTEGRATION_INCOMPLETE',
    ],
  ])('통합 문제: %s', async (_label, integration, code) => {
    const { ops, service } = makeSubject();
    await expect(send(ops, integration)).resolves.toMatchObject({
      kind: 'failed',
      code,
      requestSent: false,
    });
    expect(rows(service)).toEqual([expect.objectContaining(failedRow(code))]);
  });

  it.each([
    ['http 주소', 'http://mcp.example.com', 'MCP_HTTPS_REQUIRED'],
    ['사설 주소', 'https://10.0.0.1/mcp', 'MCP_HOST_BLOCKED'],
  ])('막는 주소: %s', async (_label, url, code) => {
    const { ops, service } = makeSubject({ 'mcp.allowInsecureUrl': false });
    const failure = asFailure(await send(ops, makeMcpIntegration({ url })));
    expect(failure).toMatchObject({ code, requestSent: false });
    expect(rows(service)).toEqual([expect.objectContaining(failedRow(code))]);
  });

  // 통합에 저장된 값이 틀린 것이지 서버가 인증을 거절한 것이 아니다. `MCP_AUTH_FAILED` 면 통합의 상태까지 바뀐다.
  it.each([
    ['기본 헤더', { default_headers: { 'X-Shop': 'a\r\nb' } }, 'none'],
    ['한글 기본 헤더', { default_headers: { 'X-Shop': '상점' } }, 'none'],
    ['토큰', { token: 'a\r\nb' }, 'bearer_token'],
    ['인증 헤더 이름', { header_name: 'X Key', value: 'v' }, 'api_key'],
  ])(
    '헤더로 쓸 수 없는 %s 는 INTEGRATION_INCOMPLETE 이고 통합의 상태를 바꾸지 않는다',
    async (_label, credentials, authType) => {
      const server = await mcp();
      const { ops, service } = makeSubject();
      const failure = asFailure(
        await send(
          ops,
          makeMcpIntegration({ url: server.url, ...credentials }, { authType }),
        ),
      );
      expect(failure).toMatchObject({
        code: 'INTEGRATION_INCOMPLETE',
        requestSent: false,
      });
      expect(failure.message).not.toMatch(/a\r\nb|상점/);
      expect(server.messages()).toEqual([]);
      expect(rows(service)).toEqual([
        expect.objectContaining(failedRow('INTEGRATION_INCOMPLETE')),
      ]);
    },
  );

  it.each(['initialize', 'tools/list'])(
    '%s 의 답이 읽기 한도를 넘으면 도구를 부르지 않고 MCP_READ_LIMIT_EXCEEDED 다',
    async (method) => {
      const server = await mcp({
        respond: (message) =>
          message.method === method
            ? floodReply(message, { tools: [], note: FLOOD }, FLOOD_BYTES)
            : undefined,
      });
      const { ops, service, closes } = makeSubject();
      const failure = asFailure(
        await send(ops, makeMcpIntegration({ url: server.url })),
      );
      expect(failure).toEqual({
        kind: 'failed',
        code: 'MCP_READ_LIMIT_EXCEEDED',
        message: expect.any(String),
        requestSent: false,
      });
      expect(server.received('tools/call')).toEqual([]);
      expect(rows(service)).toEqual([
        expect.objectContaining(failedRow('MCP_READ_LIMIT_EXCEEDED')),
      ]);
      expect(closes.map((close) => close.mock.calls.length)).toEqual(
        method === 'initialize' ? [] : [1],
      );
    },
    30_000,
  );

  it('앞쪽 목록의 합이 읽기 한도를 넘으면 더 찾지 않고 MCP_UNKNOWN_TOOL 이다', async () => {
    const page = (name: string): FakeMcpTool[] => [
      { name, description: 'x'.repeat(2 * 1024 * 1024) },
    ];
    const server = await mcp({
      pages: [page('a'), page('b'), page('c'), [CREATE_TICKET]],
    });
    const failure = asFailure(
      await send(makeSubject().ops, makeMcpIntegration({ url: server.url })),
    );
    expect(failure).toMatchObject({
      code: 'MCP_UNKNOWN_TOOL',
      requestSent: false,
    });
    expect(server.received('tools/list')).toHaveLength(3);
  }, 30_000);

  it.each([
    ['initialize', 401, 'MCP_AUTH_FAILED'],
    ['initialize', 403, 'MCP_AUTH_FAILED'],
    ['initialize', 404, 'MCP_CONNECT_FAILED'],
    ['initialize', 500, 'MCP_CONNECT_FAILED'],
    ['tools/list', 401, 'MCP_AUTH_FAILED'],
    ['tools/list', 403, 'MCP_AUTH_FAILED'],
    ['tools/list', 503, 'MCP_LIST_FAILED'],
  ])('%s 의 %i 는 %s 이고 status 가 없다', async (method, status, code) => {
    const server = await mcp({
      respond: replyTo(method, { status, body: SERVER_TEXT }),
    });
    const { ops, service } = makeSubject();
    const failure = asFailure(
      await send(ops, makeMcpIntegration({ url: server.url })),
    );
    expect(failure).toMatchObject({ code, requestSent: false });
    expect(failure).not.toHaveProperty('status');
    expect(server.received('tools/call')).toEqual([]);
    expect(rows(service)).toEqual([expect.objectContaining(failedRow(code))]);
    expect(JSON.stringify([failure, rows(service)])).not.toContain(SERVER_TEXT);
  });

  it('목록 조회의 JSON-RPC 에러는 MCP_LIST_FAILED 다', async () => {
    const server = await mcp({
      respond: replyTo('tools/list', {
        error: { code: -32601, message: SERVER_TEXT },
      }),
    });
    const failure = asFailure(
      await send(makeSubject().ops, makeMcpIntegration({ url: server.url })),
    );
    expect(failure).toMatchObject({
      code: 'MCP_LIST_FAILED',
      requestSent: false,
    });
    expect(failure).not.toHaveProperty('refused');
    expect(failure.message).not.toContain(SERVER_TEXT);
  });

  it('연결 단계 한도를 넘으면 timedOut 없는 MCP_TIMEOUT 이다', async () => {
    const server = await mcp({ respond: replyTo('initialize', 'silent') });
    const { ops, service } = makeSubject({ 'mcp.connectTimeoutMs': 60 });
    const failure = asFailure(
      await send(ops, makeMcpIntegration({ url: server.url })),
    );
    expect(failure).toMatchObject({ code: 'MCP_TIMEOUT', requestSent: false });
    expect(failure).not.toHaveProperty('timedOut');
    expect(rows(service)).toEqual([
      expect.objectContaining(failedRow('MCP_TIMEOUT')),
    ]);
  });
});

describe('MCP 대상 — 도구를 부른 뒤의 실패', () => {
  const callFailure = async (
    reply: FakeMcpReply,
    ctx: Partial<OpContext> = {},
  ): Promise<{ failure: OpFailure; logged: unknown[] }> => {
    const server = await mcp({ respond: replyTo('tools/call', reply) });
    const { ops, service } = makeSubject();
    const failure = asFailure(
      await send(ops, makeMcpIntegration({ url: server.url }), {}, ctx),
    );
    expect(server.received('tools/call')).toHaveLength(1);
    const logged = rows(service);
    expect(JSON.stringify([failure, logged])).not.toContain(SERVER_TEXT);
    return { failure, logged };
  };

  it.each([
    [401, 'MCP_AUTH_FAILED'],
    [403, 'MCP_AUTH_FAILED'],
    [400, 'MCP_CALL_FAILED'],
    [429, 'MCP_CALL_FAILED'],
    [500, 'MCP_CALL_FAILED'],
  ])('HTTP %i 는 %s 이고 status 를 싣는다', async (status, code) => {
    const { failure, logged } = await callFailure({
      status,
      body: SERVER_TEXT,
      headers: { 'retry-after': '3' },
    });
    expect(failure).toEqual({
      kind: 'failed',
      code,
      message: expect.any(String),
      requestSent: true,
      status,
    });
    expect(logged).toEqual([expect.objectContaining(failedRow(code))]);
  });

  it('다른 origin 으로 보내는 3xx 는 따라가지 않고 status 를 싣는다', async () => {
    const other = await mcp();
    const { failure } = await callFailure({
      status: 307,
      headers: { location: other.url },
    });
    expect(failure).toMatchObject({
      code: 'MCP_CALL_FAILED',
      requestSent: true,
      status: 307,
    });
    expect(other.messages()).toEqual([]);
  });

  it('HTTP 404 는 status 없이 잠시 뒤 다시 할 거절이다', async () => {
    const { failure } = await callFailure({ status: 404, body: SERVER_TEXT });
    expect(failure).toEqual({
      kind: 'failed',
      code: 'MCP_CALL_FAILED',
      message: expect.any(String),
      requestSent: true,
      refused: 'temporary',
    });
  });

  it.each([-32601, -32602])('JSON-RPC %i 는 거절이다', async (code) => {
    const { failure } = await callFailure({
      error: { code, message: SERVER_TEXT },
    });
    expect(failure).toEqual({
      kind: 'failed',
      code: 'MCP_CALL_FAILED',
      message: expect.any(String),
      requestSent: true,
      refused: 'permanent',
    });
  });

  it.each<[string, FakeMcpReply]>([
    ['JSON-RPC 내부 오류', { error: { code: -32603, message: SERVER_TEXT } }],
    ['연결 끊김', 'drop'],
    ['JSON 이 아닌 답', { status: 200, body: SERVER_TEXT }],
    ['모양이 틀린 결과', { result: { content: SERVER_TEXT } }],
  ])('%s 는 표시 없는 MCP_CALL_FAILED 다', async (_label, reply) => {
    const { failure, logged } = await callFailure(reply);
    expect(failure).toEqual({
      kind: 'failed',
      code: 'MCP_CALL_FAILED',
      message: expect.any(String),
      requestSent: true,
    });
    expect(logged).toHaveLength(1);
  });

  it.each(['json', 'sse'] as const)(
    '읽기 한도를 넘은 %s 답은 status 없는 MCP_READ_LIMIT_EXCEEDED 다',
    async (format) => {
      const server = await mcp({
        respond: (message) =>
          message.method === 'tools/call'
            ? floodReply(
                message,
                { content: [{ type: 'text', text: FLOOD }] },
                FLOOD_BYTES,
                { format },
              )
            : undefined,
      });
      const { ops, service, closes } = makeSubject();
      // 200 을 `status` 로 실으면 SOP 의 분류가 상태 코드부터 보고 다르게 나뉜다.
      expect(await send(ops, makeMcpIntegration({ url: server.url }))).toEqual({
        kind: 'failed',
        code: 'MCP_READ_LIMIT_EXCEEDED',
        message: expect.any(String),
        requestSent: true,
      });
      expect(rows(service)).toEqual([
        expect.objectContaining(failedRow('MCP_READ_LIMIT_EXCEEDED')),
      ]);
      expect(server.received('tools/call')).toHaveLength(1);
      expect(closes).toHaveLength(1);
      expect(closes[0]).toHaveBeenCalledTimes(1);
      expect(await waitForTransfers(server)).toMatchObject([{ state: 'cut' }]);
    },
    30_000,
  );

  it.each([
    [401, 'MCP_AUTH_FAILED'],
    [400, 'MCP_CALL_FAILED'],
    [500, 'MCP_CALL_FAILED'],
  ])(
    '본문이 읽기 한도를 넘은 HTTP %i 는 상태 코드로 나눈다',
    async (status, code) => {
      const { failure } = await callFailure(
        floodErrorReply(status, FLOOD_BYTES),
      );
      expect(failure).toMatchObject({ code, status, requestSent: true });
    },
    30_000,
  );

  it('isError 는 고정 문구의 MCP_TOOL_ERROR 다', async () => {
    const { failure, logged } = await callFailure({
      result: { isError: true, content: [{ type: 'text', text: SERVER_TEXT }] },
    });
    expect(failure).toEqual({
      kind: 'failed',
      code: 'MCP_TOOL_ERROR',
      message: expect.any(String),
      requestSent: true,
    });
    expect(logged).toEqual([
      expect.objectContaining(failedRow('MCP_TOOL_ERROR')),
    ]);
  });

  // 연결한 뒤에 이름이 사설 주소로 풀리면 그때의 fetch 가 막힌다. 막힌 요청은 서버에 가지 않았다.
  it('도구를 부를 때 주소 판정이 막으면 MCP_HOST_BLOCKED 이고 requestSent 가 false 다', async () => {
    const server = await mcp();
    const blocked = new McpHostBlockedError(
      'MCP server host is blocked by SSRF policy (host=mcp.example.com)',
    );
    const realFetch = global.fetch;
    jest
      .spyOn(global, 'fetch')
      .mockImplementation((input, init) =>
        typeof init?.body === 'string' && init.body.includes('"tools/call"')
          ? Promise.reject(new TypeError('fetch failed', { cause: blocked }))
          : realFetch(input, init),
      );
    const { ops, service } = makeSubject();
    const failure = asFailure(
      await send(ops, makeMcpIntegration({ url: server.url })),
    );
    expect(failure).toEqual({
      kind: 'failed',
      code: 'MCP_HOST_BLOCKED',
      message: blocked.message,
      requestSent: false,
    });
    expect(server.received('tools/call')).toEqual([]);
    expect(rows(service)).toEqual([
      expect.objectContaining(failedRow('MCP_HOST_BLOCKED')),
    ]);
  });

  it('ctx.timeoutMs 를 넘기면 MCP_TIMEOUT 이고 timedOut 이 없다', async () => {
    const { failure } = await callFailure('silent', { timeoutMs: 60 });
    expect(failure).toMatchObject({ code: 'MCP_TIMEOUT', requestSent: true });
    expect(failure).not.toHaveProperty('timedOut');
  });
});

describe('MCP 대상 — 호출자 신호', () => {
  /** `method` 를 받으면 신호를 끊는 서버. */
  async function interruptedAt(
    method: string,
    reason: DOMException,
  ): Promise<{
    result: Promise<OpResult>;
    server: FakeMcpServer;
    service: IntegrationsServiceMock;
    closes: jest.SpyInstance[];
  }> {
    const controller = new AbortController();
    const server = await mcp({
      respond: (message) => {
        if (message.method !== method) return undefined;
        controller.abort(reason);
        return 'silent';
      },
    });
    const { ops, service, closes } = makeSubject();
    const result = send(
      ops,
      makeMcpIntegration({ url: server.url }),
      {},
      { signal: controller.signal },
    );
    return { result, server, service, closes };
  }

  it.each(['initialize', 'tools/list'])(
    '%s 에서 시한이 지나면 requestSent 가 false 이고 활동 로그가 없다',
    async (method) => {
      const { result, service } = await interruptedAt(
        method,
        new DOMException('late', 'TimeoutError'),
      );
      await expect(result).resolves.toMatchObject({
        kind: 'failed',
        code: 'MCP_TIMEOUT',
        requestSent: false,
        timedOut: true,
      });
      expect(rows(service)).toEqual([]);
    },
  );

  it('도구를 부른 뒤 시한이 지나면 취소를 알리고 한 줄 남긴다', async () => {
    const { result, server, service } = await interruptedAt(
      'tools/call',
      new DOMException('late', 'TimeoutError'),
    );
    await expect(result).resolves.toMatchObject({
      code: 'MCP_TIMEOUT',
      requestSent: true,
      timedOut: true,
    });
    expect(rows(service)).toEqual([
      expect.objectContaining(failedRow('MCP_TIMEOUT')),
    ]);
    expect(await waitForMessages(server, 'notifications/cancelled')).toBe(1);
  });

  it.each(['initialize', 'tools/list', 'tools/call'])(
    '%s 에서 취소되면 그대로 던지고 활동 로그가 없다',
    async (method) => {
      const reason = new DOMException('stop', 'AbortError');
      const { result, service, closes } = await interruptedAt(method, reason);
      await expect(result).rejects.toBe(reason);
      expect(rows(service)).toEqual([]);
      // `initialize` 에서 끊기면 세션이 없다.
      expect(closes.map((close) => close.mock.calls.length)).toEqual(
        method === 'initialize' ? [] : [1],
      );
    },
  );
});

describe('MCP 대상 — 클라이언트 없음', () => {
  it('INTEGRATION_SERVICE_UNAVAILABLE 이다', async () => {
    await expect(
      send(new IntegrationOps(), makeMcpIntegration({})),
    ).resolves.toMatchObject({
      kind: 'failed',
      code: 'INTEGRATION_SERVICE_UNAVAILABLE',
      requestSent: false,
    });
  });
});
