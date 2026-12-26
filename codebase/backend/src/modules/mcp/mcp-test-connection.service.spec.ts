import { Logger } from '@nestjs/common';
import {
  McpTestConnectionService,
  TestConnectionResult,
} from './mcp-test-connection.service';
import {
  McpAuthError,
  McpHostBlockedError,
  McpClientService,
  McpHttpsRequiredError,
  McpSession,
} from './mcp-client.service';
import { TimeoutError } from '../../common/utils/with-timeout';
import {
  FLOOD,
  floodReply,
  startFakeMcpServer,
  waitForTransfers,
} from './__test-utils__/fake-mcp-server';

function makeSession(overrides: Partial<McpSession> = {}): McpSession {
  return {
    capabilities: { tools: {}, resources: {}, prompts: {} },
    serverInfo: { name: 'sample', version: '1.0.0' },
    listTools: jest.fn().mockResolvedValue({
      tools: [
        { name: 'a', description: 'A', inputSchema: {} },
        { name: 'b', description: 'B', inputSchema: {} },
      ],
    }),
    callTool: jest.fn(),
    listResources: jest.fn(),
    readResource: jest.fn(),
    listPrompts: jest.fn(),
    getPrompt: jest.fn(),
    close: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as McpSession;
}

describe('McpTestConnectionService', () => {
  let connect: jest.Mock<Promise<McpSession>, [unknown]>;
  let service: McpTestConnectionService;

  beforeEach(() => {
    connect = jest.fn();
    service = new McpTestConnectionService({ connect } as never);
  });

  it('reports success with capability preview when initialize succeeds', async () => {
    const session = makeSession();
    connect.mockResolvedValueOnce(session);

    const result = await service.test({
      url: 'https://mcp.example.com',
      authType: 'bearer_token',
      token: 'abc',
    });

    expect(result.success).toBe(true);
    expect(result.capabilities).toEqual({
      tools: {},
      resources: {},
      prompts: {},
    });
    expect(result.serverInfo).toEqual({ name: 'sample', version: '1.0.0' });
    expect(result.preview).toEqual({
      toolCount: 2,
      resourceSupported: true,
      promptSupported: true,
    });
    // Always disconnects to keep the session count bounded.
    expect(session.close).toHaveBeenCalledTimes(1);
  });

  it('omits toolCount when server does not expose tools capability', async () => {
    const session = makeSession({
      capabilities: { resources: {} },
      listTools: jest.fn().mockResolvedValue({ tools: [] }),
    });
    connect.mockResolvedValueOnce(session);

    const result = await service.test({
      url: 'https://mcp.example.com',
      authType: 'none',
    });

    expect(result.success).toBe(true);
    expect(result.preview.toolCount).toBeUndefined();
    expect(result.preview.resourceSupported).toBe(true);
    expect(result.preview.promptSupported).toBe(false);
  });

  it('translates McpHttpsRequiredError to MCP_HTTPS_REQUIRED', async () => {
    connect.mockRejectedValueOnce(
      new McpHttpsRequiredError('http://insecure.example.com'),
    );
    const result = await service.test({
      url: 'http://insecure.example.com',
      authType: 'none',
    });
    expectFailure(result, 'MCP_HTTPS_REQUIRED');
  });

  it('translates McpHostBlockedError to MCP_HOST_BLOCKED', async () => {
    connect.mockRejectedValueOnce(
      new McpHostBlockedError(
        'MCP server host is blocked by SSRF policy (host=127.0.0.1)',
      ),
    );
    const result = await service.test({
      url: 'https://127.0.0.1/mcp',
      authType: 'none',
    });
    expectFailure(result, 'MCP_HOST_BLOCKED');
    expect(result.message).toBe(
      'MCP server host is blocked by SSRF policy (host=127.0.0.1)',
    );
  });

  it('translates McpAuthError to MCP_AUTH_FAILED', async () => {
    connect.mockRejectedValueOnce(
      new McpAuthError('bearer_token credential requires a non-empty token'),
    );
    const result = await service.test({
      url: 'https://mcp.example.com',
      authType: 'bearer_token',
    });
    expectFailure(result, 'MCP_AUTH_FAILED');
  });

  it('translates network errors to MCP_CONNECT_FAILED with sanitized message', async () => {
    connect.mockRejectedValueOnce(
      // Internal SDK errors often include resolved IPs (e.g.
      // "ECONNREFUSED 10.0.0.5:8080") — those must NOT reach the API
      // response. The classifier replaces such messages with a generic one
      // so internal network detail isn't leaked to workspace members.
      Object.assign(new Error('ECONNREFUSED 10.0.0.5:8080'), {
        code: 'ECONNREFUSED',
      }),
    );
    // logInternal 이 NestJS Logger.warn 로 진단 로그를 남기는지 검증.
    // 응답은 sanitize 되지만(아래), 내부 로그에는 원본 detail 이 포함된다.
    const warnSpy = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const result = await service.test({
      url: 'https://mcp.example.com',
      authType: 'none',
    });
    expectFailure(result, 'MCP_CONNECT_FAILED');
    expect(result.message).not.toContain('10.0.0.5');
    expect(result.message).not.toContain('ECONNREFUSED');
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('[mcp:test] MCP_CONNECT_FAILED'),
    );
    warnSpy.mockRestore();
  });

  it('translates initialize-time tools/list failure to MCP_LIST_FAILED', async () => {
    const session = makeSession({
      listTools: jest.fn().mockRejectedValue(new Error('boom')),
    });
    connect.mockResolvedValueOnce(session);

    const result = await service.test({
      url: 'https://mcp.example.com',
      authType: 'none',
    });

    expectFailure(result, 'MCP_LIST_FAILED');
    // Even when listTools fails, the session must still be closed.
    expect(session.close).toHaveBeenCalledTimes(1);
  });

  it('translates connect TimeoutError to MCP_TIMEOUT (§8.2/§9)', async () => {
    connect.mockRejectedValueOnce(
      new TimeoutError('connect mcp.example.com', 10_000),
    );

    const result = await service.test({
      url: 'https://mcp.example.com',
      authType: 'none',
    });

    expectFailure(result, 'MCP_TIMEOUT');
  });

  it('translates tools/list TimeoutError to MCP_TIMEOUT (not MCP_LIST_FAILED)', async () => {
    const session = makeSession({
      listTools: jest
        .fn()
        .mockRejectedValue(new TimeoutError('tools/list', 10_000)),
    });
    connect.mockResolvedValueOnce(session);

    const result = await service.test({
      url: 'https://mcp.example.com',
      authType: 'none',
    });

    expectFailure(result, 'MCP_TIMEOUT');
    expect(session.close).toHaveBeenCalledTimes(1);
  });

  it.each(['initialize', 'tools/list'])(
    'cuts off an oversized %s response with MCP_READ_LIMIT_EXCEEDED',
    async (method) => {
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      const server = await startFakeMcpServer({
        respond: (message) =>
          message.method === method
            ? floodReply(message, { tools: [], note: FLOOD }, 30 * 1024 * 1024)
            : undefined,
      });
      try {
        const client = new McpClientService({
          get: (key: string) => key === 'mcp.allowInsecureUrl' || undefined,
        } as never);
        const result = await new McpTestConnectionService(client).test({
          url: server.url,
          authType: 'none',
        });
        expectFailure(result, 'MCP_READ_LIMIT_EXCEEDED');
        expect(await waitForTransfers(server)).toMatchObject([
          { method, state: 'cut' },
        ]);
      } finally {
        jest.restoreAllMocks();
        await server.close();
      }
    },
    30_000,
  );

  it('passes through credentials structure into McpClientService.connect', async () => {
    connect.mockResolvedValueOnce(makeSession());
    await service.test({
      url: 'https://mcp.example.com',
      authType: 'api_key',
      headerName: 'X-Api-Key',
      value: 'k',
      defaultHeaders: { 'X-Tenant': 'acme' },
    });
    expect(connect).toHaveBeenCalledWith({
      url: 'https://mcp.example.com',
      authType: 'api_key',
      headerName: 'X-Api-Key',
      value: 'k',
      defaultHeaders: { 'X-Tenant': 'acme' },
    });
  });
});

function expectFailure(result: TestConnectionResult, code: string): void {
  expect(result.success).toBe(false);
  expect(result.code).toBe(code);
  expect(result.message).toBeDefined();
}
