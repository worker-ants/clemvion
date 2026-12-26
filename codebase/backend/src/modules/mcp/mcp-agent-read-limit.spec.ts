import { Logger } from '@nestjs/common';

import type { McpDiagnosticError } from '../../nodes/ai/ai-agent/tool-providers/mcp-diagnostics';
import { McpToolProvider } from '../../nodes/ai/ai-agent/tool-providers/mcp-tool-provider';
import { makeIntegrationsServiceMock } from '../integrations/__test-utils__/integrations-service.mock';
import type { Integration } from '../integrations/entities/integration.entity';
import type { IntegrationsService } from '../integrations/integrations.service';
import {
  FLOOD,
  type FakeMcpServer,
  floodReply,
  startFakeMcpServer,
  waitForTransfers,
} from './__test-utils__/fake-mcp-server';
import { McpClientService } from './mcp-client.service';
import { MCP_MAX_READ_BYTES, MCP_MAX_RESPONSE_BYTES } from './mcp-limits';

/**
 * AI 에이전트 노드가 쓰는 도구 제공자도 응답 읽기 한도에서 끊기는지 실제 클라이언트와 loopback 가짜 서버로 본다(NERV Task
 * `CLE-T-D5AEF6`). 노드는 읽기 한도 초과를 따로 가르지 않고 단계마다의 실패 코드로 남긴다.
 */

const MB = 1024 * 1024;
const INTEGRATION_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const EXECUTION = {
  config: { mcpServers: [{ integrationId: INTEGRATION_ID }] },
  workspaceId: 'ws-1',
  executionId: 'exec-1',
};

const RESULTS: Record<string, Record<string, unknown>> = {
  initialize: {
    protocolVersion: '2025-06-18',
    capabilities: { tools: {} },
    serverInfo: { name: FLOOD, version: '1.0.0' },
  },
  'tools/list': {
    tools: [
      { name: 'echo', description: FLOOD, inputSchema: { type: 'object' } },
    ],
  },
  'tools/call': { content: [{ type: 'text', text: FLOOD }] },
};

const closers: Array<() => Promise<void>> = [];

beforeEach(() => {
  jest.spyOn(Logger.prototype, 'warn').mockImplementation();
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
});

/** `method` 의 답만 `bytes` 만큼 크게 주는 서버와 그 서버를 쓰는 제공자. */
async function build(method: string, bytes: number) {
  const server: FakeMcpServer = await startFakeMcpServer({
    tools: [{ name: 'echo' }],
    respond: (message) =>
      message.method === method
        ? floodReply(message, RESULTS[method], bytes)
        : undefined,
  });
  closers.push(() => server.close());
  const integrations = makeIntegrationsServiceMock();
  integrations.getForExecution.mockResolvedValue({
    id: INTEGRATION_ID,
    workspaceId: 'ws-1',
    serviceType: 'mcp',
    name: 'Demo MCP',
    authType: 'none',
    credentials: { url: server.url },
    scope: 'organization',
    status: 'connected',
  } as unknown as Integration);
  const provider = new McpToolProvider(
    new McpClientService({
      get: (key: string) => key === 'mcp.allowInsecureUrl' || undefined,
    } as never),
    integrations as unknown as IntegrationsService,
  );
  closers.push(() => provider.cleanup(EXECUTION));
  const errors: McpDiagnosticError[] = [];
  const tools = await provider.buildTools({
    ...EXECUTION,
    mcpDiagnosticErrors: errors,
  });
  return { server, provider, tools, errors };
}

async function expectCut(server: FakeMcpServer, method: string) {
  const transfers = await waitForTransfers(server);
  expect(transfers).toMatchObject([{ method, state: 'cut' }]);
  expect(transfers[0].sentBytes).toBeGreaterThan(MCP_MAX_READ_BYTES);
  expect(transfers[0].sentBytes).toBeLessThan(MCP_MAX_READ_BYTES + 10 * MB);
}

describe('AI 에이전트의 MCP 응답 읽기 한도', () => {
  it.each([
    ['initialize', 'MCP_CONNECT_FAILED'],
    ['tools/list', 'MCP_LIST_FAILED'],
  ])(
    '30MB %s 응답은 한도에서 끊고 그 서버를 %s 로 건너뛴다',
    async (method, code) => {
      const { server, tools, errors } = await build(method, 30 * MB);
      expect(tools).toEqual([]);
      expect(errors).toMatchObject([{ integrationId: INTEGRATION_ID, code }]);
      await expectCut(server, method);
    },
    30_000,
  );

  it('30MB 도구 결과는 한도에서 끊고 MCP_CALL_FAILED 로 돌려준다', async () => {
    const { server, provider, tools } = await build('tools/call', 30 * MB);
    const result = await provider.execute(
      { id: 'call-1', name: tools[0].name, arguments: '{}' },
      EXECUTION,
    );
    expect(result.mcpErrorDelta).toMatchObject({
      phase: 'tools/call',
      code: 'MCP_CALL_FAILED',
    });
    await expectCut(server, 'tools/call');
  }, 30_000);

  it('읽기 한도 안의 큰 결과는 지금처럼 MCP_MAX_RESPONSE_BYTES 까지 잘라 준다', async () => {
    const { server, provider, tools } = await build('tools/call', MB);
    const result = await provider.execute(
      { id: 'call-1', name: tools[0].name, arguments: '{}' },
      EXECUTION,
    );
    expect(result.mcpErrorDelta).toBeUndefined();
    const content = JSON.parse(result.content) as {
      error: string;
      originalSizeBytes: number;
      previewBase64: string;
    };
    expect(content.error).toBe('MCP_RESPONSE_TOO_LARGE');
    expect(content.originalSizeBytes).toBeGreaterThan(MB);
    expect(Buffer.from(content.previewBase64, 'base64')).toHaveLength(
      MCP_MAX_RESPONSE_BYTES,
    );
    expect(await waitForTransfers(server)).toMatchObject([
      { state: 'finished' },
    ]);
  });
});
