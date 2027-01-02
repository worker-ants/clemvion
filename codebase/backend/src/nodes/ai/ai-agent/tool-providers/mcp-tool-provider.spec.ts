import {
  McpToolProvider,
  mcpToolName,
  parseMcpToolName,
} from './mcp-tool-provider';
import type {
  McpClientService,
  McpSession,
} from '../../../../modules/mcp/mcp-client.service';
import type { IntegrationsService } from '../../../../modules/integrations/integrations.service';
import {
  makeIntegrationsServiceMock,
  type IntegrationsServiceMock,
} from '../../../../modules/integrations/__test-utils__/integrations-service.mock';
import type { Integration } from '../../../../modules/integrations/entities/integration.entity';
import { integrationNotFoundError } from '../../../../modules/integrations/integration-visibility';
import { ExecutionLookupScope } from '../../../../modules/integrations/execution-lookup-scope';
import { TimeoutError } from '../../../../common/utils/with-timeout';
import { McpHostBlockedError } from '../../../../modules/mcp/mcp-client.service';

function makeIntegration(overrides: Partial<Integration> = {}): Integration {
  return {
    id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
    workspaceId: 'ws-1',
    serviceType: 'mcp',
    name: 'Demo MCP',
    authType: 'bearer_token',
    credentials: {
      url: 'https://mcp.example.com',
      token: 'tok',
    },
    scope: 'organization',
    status: 'connected',
    statusReason: null,
    tokenExpiresAt: null,
    lastUsedAt: null,
    lastRotatedAt: null,
    lastError: null,
    createdBy: 'u-1',
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as Integration;
}

function makeSession(overrides: Partial<McpSession> = {}): McpSession {
  return {
    capabilities: { tools: {} },
    serverInfo: { name: 's', version: '1.0.0' },
    listTools: jest.fn().mockResolvedValue({
      tools: [
        {
          name: 'echo',
          description: 'Echo a message back',
          inputSchema: {
            type: 'object',
            properties: { msg: { type: 'string' } },
            required: ['msg'],
          },
        },
        {
          name: 'now',
          description: 'Return the current time',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
    }),
    callTool: jest.fn().mockResolvedValue({
      content: [{ type: 'text', text: 'hello' }],
    }),
    listResources: jest.fn().mockResolvedValue({ resources: [] }),
    readResource: jest.fn().mockResolvedValue({ contents: [] }),
    listPrompts: jest.fn().mockResolvedValue({ prompts: [] }),
    getPrompt: jest.fn().mockResolvedValue({ messages: [] }),
    close: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  } as McpSession;
}

describe('mcpToolName / parseMcpToolName', () => {
  it('produces stable mcp_<sid>__<name> for an integrationId+toolName pair', () => {
    const name = mcpToolName('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee', 'echo');
    expect(name).toBe('mcp_aaaaaaaa__echo');
  });

  it('sanitizes non-alphanumeric chars in tool name', () => {
    const name = mcpToolName(
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      'foo.bar-baz',
    );
    expect(name).toBe('mcp_aaaaaaaa__foo_bar_baz');
  });

  it('round-trips a meta tool name (list_resources)', () => {
    const name = mcpToolName(
      'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
      'list_resources',
    );
    const parsed = parseMcpToolName(name);
    expect(parsed?.sid).toBe('aaaaaaaa');
    expect(parsed?.toolNameSanitized).toBe('list_resources');
  });

  it('returns null for non-MCP tool names', () => {
    expect(parseMcpToolName('kb_xyz')).toBeNull();
    expect(parseMcpToolName('cond_abc')).toBeNull();
    expect(parseMcpToolName('mcp_only_one_section')).toBeNull(); // missing __
  });
});

describe('McpToolProvider', () => {
  let mcpClient: { connect: jest.Mock<Promise<McpSession>, [unknown]> };
  let integrations: Pick<IntegrationsServiceMock, 'getForExecution'>;
  let provider: McpToolProvider;

  beforeEach(() => {
    mcpClient = { connect: jest.fn() };
    integrations = {
      getForExecution: makeIntegrationsServiceMock().getForExecution,
    };
    provider = new McpToolProvider(
      mcpClient as unknown as McpClientService,
      integrations as unknown as IntegrationsService,
    );
  });

  describe('matches', () => {
    it('returns true for mcp_-prefixed names', () => {
      expect(provider.matches('mcp_abcdef12__echo')).toBe(true);
      expect(provider.matches('mcp_abcdef12__list_resources')).toBe(true);
    });

    it('returns false for other prefixes', () => {
      expect(provider.matches('kb_abc')).toBe(false);
      expect(provider.matches('cond_abc')).toBe(false);
      expect(provider.matches('tool_abc')).toBe(false);
      expect(provider.matches('echo')).toBe(false);
    });
  });

  describe('buildTools — empty / disabled', () => {
    it('returns [] when mcpServers is empty', async () => {
      const tools = await provider.buildTools({
        config: { mcpServers: [] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(tools).toEqual([]);
      expect(integrations.getForExecution).not.toHaveBeenCalled();
    });

    it('returns [] when mcpServers config is missing', async () => {
      const tools = await provider.buildTools({
        config: {},
        workspaceId: 'ws-1',
      });
      expect(tools).toEqual([]);
    });
  });

  describe('buildTools — single server', () => {
    const integration = makeIntegration();

    beforeEach(() => {
      integrations.getForExecution.mockResolvedValue(integration);
      mcpClient.connect.mockResolvedValue(makeSession());
    });

    it('connects via Integration credentials and lists tools', async () => {
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        nodeId: 'node-1',
        mcpServerFromExpression: [false],
      });

      expect(integrations.getForExecution).toHaveBeenCalledWith(
        integration.id,
        'ws-1',
        { nodeId: 'node-1', fromExpression: false },
        { scope: undefined },
      );
      expect(mcpClient.connect).toHaveBeenCalledWith({
        authType: 'bearer_token',
        url: 'https://mcp.example.com',
        token: 'tok',
        defaultHeaders: undefined,
      });
      expect(tools).toHaveLength(2);
      expect(tools[0].name).toBe(`mcp_aaaaaaaa__echo`);
      expect(tools[0].parameters).toEqual({
        type: 'object',
        properties: { msg: { type: 'string' } },
        required: ['msg'],
      });
      expect(tools[0].description).toContain('Echo a message back');
      expect(tools[0].description).toContain('Demo MCP');
    });

    // CLE-T-92RQWB — 실행기가 만든 조회 범위를 그대로 넘겨 다른 프로바이더와 조회를 같이 쓴다.
    it('쓸 수 없는 통합의 서버만 건너뛰고 다른 서버의 도구는 남긴다', async () => {
      const missingId = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
      integrations.getForExecution.mockImplementation((id: string) =>
        id === missingId
          ? Promise.reject(integrationNotFoundError())
          : Promise.resolve(integration),
      );

      const tools = await provider.buildTools({
        config: {
          mcpServers: [
            { integrationId: missingId },
            { integrationId: integration.id },
          ],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        nodeId: 'node-1',
        mcpServerFromExpression: [false, false],
      });

      expect(tools.map((t) => t.name)).toEqual([
        'mcp_aaaaaaaa__echo',
        'mcp_aaaaaaaa__now',
      ]);
      expect(mcpClient.connect).toHaveBeenCalledTimes(1);
    });

    it('실행기가 넘긴 통합 조회 범위로 조회한다', async () => {
      const scope = new ExecutionLookupScope();
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-scope',
        nodeId: 'node-1',
        mcpServerFromExpression: [false],
        integrationLookupScope: scope,
      });

      expect(integrations.getForExecution).toHaveBeenCalledWith(
        integration.id,
        'ws-1',
        { nodeId: 'node-1', fromExpression: false },
        { scope },
      );
    });

    // CLE-T-68XG50 — 표현식 여부는 서버 항목이 아니라 평행 배열 `mcpServerFromExpression` 만 읽는다.
    describe('표현식 여부 평행 배열', () => {
      it('서버 항목에 사용자가 넣은 fromExpression: false 는 믿지 않는다(배열 없음 → 표현식)', async () => {
        await provider.buildTools({
          config: {
            mcpServers: [
              { integrationId: integration.id, fromExpression: false },
            ],
          },
          workspaceId: 'ws-1',
          executionId: 'exec-user-key',
          nodeId: 'node-1',
        });

        expect(integrations.getForExecution).toHaveBeenCalledWith(
          integration.id,
          'ws-1',
          { nodeId: 'node-1', fromExpression: true },
          { scope: undefined },
        );
      });

      it('배열 길이가 서버 수와 다르면 모든 서버를 표현식으로 조회한다', async () => {
        await provider.buildTools({
          config: { mcpServers: [{ integrationId: integration.id }] },
          workspaceId: 'ws-1',
          executionId: 'exec-misaligned',
          nodeId: 'node-1',
          mcpServerFromExpression: [false, false],
        });

        expect(integrations.getForExecution).toHaveBeenCalledWith(
          integration.id,
          'ws-1',
          { nodeId: 'node-1', fromExpression: true },
          { scope: undefined },
        );
      });

      it('앞 항목이 걸러져도 원래 위치의 값을 읽는다', async () => {
        await provider.buildTools({
          config: {
            mcpServers: [
              { integrationId: '' },
              { integrationId: integration.id },
            ],
          },
          workspaceId: 'ws-1',
          executionId: 'exec-filtered',
          nodeId: 'node-1',
          mcpServerFromExpression: [true, false],
        });

        expect(integrations.getForExecution).toHaveBeenCalledTimes(1);
        expect(integrations.getForExecution).toHaveBeenCalledWith(
          integration.id,
          'ws-1',
          { nodeId: 'node-1', fromExpression: false },
          { scope: undefined },
        );
      });
    });

    it('§6.2 connect+list 성공 → connected serverSummary push (toolCount)', async () => {
      const mcpDiagnostics: Array<Record<string, unknown>> = [];
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-diag-ok',
        mcpDiagnostics,
      } as unknown as Parameters<typeof provider.buildTools>[0]);
      expect(mcpDiagnostics).toEqual([
        {
          integrationId: integration.id,
          serviceType: 'mcp',
          status: 'connected',
          toolCount: 2,
        },
      ]);
    });

    it('§6.2 connect 실패 → skipped serverSummary push (skipReason=error)', async () => {
      mcpClient.connect.mockRejectedValueOnce(new Error('connection refused'));
      const mcpDiagnostics: Array<Record<string, unknown>> = [];
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-diag-fail',
        mcpDiagnostics,
      } as unknown as Parameters<typeof provider.buildTools>[0]);
      // 한 서버 실패는 빈 ToolDef[] 로 격리되고, 진단에 skipped 로 노출.
      expect(tools).toEqual([]);
      expect(mcpDiagnostics).toEqual([
        {
          integrationId: integration.id,
          serviceType: 'mcp',
          status: 'skipped',
          skipReason: 'error',
          toolCount: 0,
        },
      ]);
    });

    it('§8.2 connect 실패(비-timeout) → errors[] 에 MCP_CONNECT_FAILED / phase=connect', async () => {
      mcpClient.connect.mockRejectedValueOnce(new Error('connection refused'));
      const mcpDiagnostics: Array<Record<string, unknown>> = [];
      const mcpDiagnosticErrors: Array<Record<string, unknown>> = [];
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-err-connect',
        mcpDiagnostics,
        mcpDiagnosticErrors,
      } as unknown as Parameters<typeof provider.buildTools>[0]);
      expect(mcpDiagnosticErrors).toEqual([
        {
          integrationId: integration.id,
          phase: 'connect',
          code: 'MCP_CONNECT_FAILED',
          message: expect.stringContaining('connection refused'),
        },
      ]);
    });

    // 연결 테스트는 주소 차단을 MCP_HOST_BLOCKED 로 가르지만 노드 실행은 다른 connect 실패와 같이 모은다(CLE-T-DDN3MS).
    it('§8.2 주소 차단(McpHostBlockedError) → errors[] 에 MCP_CONNECT_FAILED / phase=connect', async () => {
      mcpClient.connect.mockRejectedValueOnce(
        new McpHostBlockedError(
          'MCP server host is blocked by SSRF policy (host=10.0.0.1)',
        ),
      );
      const mcpDiagnostics: Array<Record<string, unknown>> = [];
      const mcpDiagnosticErrors: Array<Record<string, unknown>> = [];
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-err-host-blocked',
        mcpDiagnostics,
        mcpDiagnosticErrors,
      } as unknown as Parameters<typeof provider.buildTools>[0]);
      expect(mcpDiagnosticErrors).toEqual([
        {
          integrationId: integration.id,
          phase: 'connect',
          code: 'MCP_CONNECT_FAILED',
          message: expect.stringContaining('blocked by SSRF policy'),
        },
      ]);
    });

    it('§8.2 connect 타임아웃 → errors[] 에 MCP_TIMEOUT / phase=connect', async () => {
      mcpClient.connect.mockRejectedValueOnce(
        new TimeoutError('connect Demo MCP', 10_000),
      );
      const mcpDiagnosticErrors: Array<Record<string, unknown>> = [];
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-err-timeout',
        mcpDiagnosticErrors,
      } as unknown as Parameters<typeof provider.buildTools>[0]);
      expect(mcpDiagnosticErrors).toEqual([
        {
          integrationId: integration.id,
          phase: 'connect',
          code: 'MCP_TIMEOUT',
          message: expect.stringContaining('timed out'),
        },
      ]);
    });

    it('§8.2 tools/list 실패 → errors[] 에 MCP_LIST_FAILED / phase=tools/list + 세션 close', async () => {
      const session = makeSession({
        listTools: jest.fn().mockRejectedValue(new Error('list boom')),
      });
      mcpClient.connect.mockResolvedValueOnce(session);
      const mcpDiagnosticErrors: Array<Record<string, unknown>> = [];
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-err-list',
        mcpDiagnosticErrors,
      } as unknown as Parameters<typeof provider.buildTools>[0]);
      expect(mcpDiagnosticErrors).toEqual([
        {
          integrationId: integration.id,
          phase: 'tools/list',
          code: 'MCP_LIST_FAILED',
          message: expect.stringContaining('list boom'),
        },
      ]);
      // 연결 후 실패는 SSE 누수 방지 위해 세션 close.
      expect(session.close).toHaveBeenCalled();
    });

    it('§8.2 tools/list 타임아웃 → errors[] 에 MCP_TIMEOUT / phase=tools/list', async () => {
      const session = makeSession({
        listTools: jest
          .fn()
          .mockRejectedValue(new TimeoutError('tools/list Demo MCP', 10_000)),
      });
      mcpClient.connect.mockResolvedValueOnce(session);
      const mcpDiagnosticErrors: Array<Record<string, unknown>> = [];
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-err-list-timeout',
        mcpDiagnosticErrors,
      } as unknown as Parameters<typeof provider.buildTools>[0]);
      expect(mcpDiagnosticErrors[0]).toMatchObject({
        phase: 'tools/list',
        code: 'MCP_TIMEOUT',
      });
    });

    it('§8.2 status!=connected → errors[] 에 MCP_CONNECT_FAILED / phase=connect (connect 미시도)', async () => {
      integrations.getForExecution.mockResolvedValue(
        makeIntegration({ status: 'error', statusReason: 'auth_failed' }),
      );
      const mcpDiagnosticErrors: Array<Record<string, unknown>> = [];
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-err-status',
        mcpDiagnosticErrors,
      } as unknown as Parameters<typeof provider.buildTools>[0]);
      expect(mcpDiagnosticErrors[0]).toMatchObject({
        phase: 'connect',
        code: 'MCP_CONNECT_FAILED',
      });
      expect(mcpClient.connect).not.toHaveBeenCalled();
    });

    it('skips a tool not in enabledTools allowlist', async () => {
      const tools = await provider.buildTools({
        config: {
          mcpServers: [
            { integrationId: integration.id, enabledTools: ['echo'] },
          ],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(tools.map((t) => t.name)).toEqual(['mcp_aaaaaaaa__echo']);
    });

    it("`['*']` allowlist exposes all tools", async () => {
      const tools = await provider.buildTools({
        config: {
          mcpServers: [{ integrationId: integration.id, enabledTools: ['*'] }],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(tools).toHaveLength(2);
    });

    it('applies toolOverrides description', async () => {
      const tools = await provider.buildTools({
        config: {
          mcpServers: [
            {
              integrationId: integration.id,
              toolOverrides: [{ toolName: 'echo', description: 'OVERRIDE' }],
            },
          ],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      const echoTool = tools.find((t) => t.name === 'mcp_aaaaaaaa__echo');
      expect(echoTool?.description).toContain('OVERRIDE');
      // Override does not strip the server-name suffix — operators still
      // need to see which server a tool came from.
      expect(echoTool?.description).toContain('Demo MCP');
    });

    it('caches the session for reuse by execute()', async () => {
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      // Second call within the same execution does NOT reconnect.
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(mcpClient.connect).toHaveBeenCalledTimes(1);
    });

    it('§6.2 같은 execution 재build(세션 재사용) 시 connected summary 는 integrationId 기준 dedup', async () => {
      const mcpDiagnostics: Array<Record<string, unknown>> = [];
      // 같은 executionId 로 동일 mcpDiagnostics 배열을 2회 전달 → 재사용 경로에서도 1행만.
      const ctx = {
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-dedup',
        mcpDiagnostics,
      } as unknown as Parameters<typeof provider.buildTools>[0];
      await provider.buildTools(ctx);
      await provider.buildTools(ctx); // 세션 재사용 (connect 1회) — summary 중복 push 안 함.
      expect(mcpClient.connect).toHaveBeenCalledTimes(1);
      expect(
        mcpDiagnostics.filter((s) => s.status === 'connected'),
      ).toHaveLength(1);
    });

    it('different executionId opens a fresh session', async () => {
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-2',
      });
      expect(mcpClient.connect).toHaveBeenCalledTimes(2);
    });
  });

  describe('buildTools — capability-based meta tools', () => {
    const integration = makeIntegration();

    beforeEach(() => {
      integrations.getForExecution.mockResolvedValue(integration);
    });

    it('emits resource meta tools when server reports resources capability', async () => {
      mcpClient.connect.mockResolvedValue(
        makeSession({
          capabilities: { tools: {}, resources: {} },
        }),
      );
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      const names = tools.map((t) => t.name);
      expect(names).toContain('mcp_aaaaaaaa__list_resources');
      expect(names).toContain('mcp_aaaaaaaa__read_resource');
    });

    it('emits prompt meta tools when server reports prompts capability', async () => {
      mcpClient.connect.mockResolvedValue(
        makeSession({
          capabilities: { tools: {}, prompts: {} },
        }),
      );
      const tools = await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      const names = tools.map((t) => t.name);
      expect(names).toContain('mcp_aaaaaaaa__list_prompts');
      expect(names).toContain('mcp_aaaaaaaa__get_prompt');
    });

    it('omits resource meta tools when includeResources is false', async () => {
      mcpClient.connect.mockResolvedValue(
        makeSession({
          capabilities: { tools: {}, resources: {} },
        }),
      );
      const tools = await provider.buildTools({
        config: {
          mcpServers: [
            { integrationId: integration.id, includeResources: false },
          ],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(
        tools.find((t) => t.name.endsWith('__read_resource')),
      ).toBeUndefined();
    });

    it('omits prompt meta tools when includePrompts is false', async () => {
      mcpClient.connect.mockResolvedValue(
        makeSession({
          capabilities: { tools: {}, prompts: {} },
        }),
      );
      const tools = await provider.buildTools({
        config: {
          mcpServers: [
            { integrationId: integration.id, includePrompts: false },
          ],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(
        tools.find((t) => t.name.endsWith('__get_prompt')),
      ).toBeUndefined();
    });
  });

  describe('buildTools — error isolation', () => {
    it('one server failing does not affect another', async () => {
      const okIntegration = makeIntegration({
        id: 'aaaa1111-bbbb-cccc-dddd-eeeeeeeeeeee',
      });
      const badIntegration = makeIntegration({
        id: 'ffff2222-bbbb-cccc-dddd-eeeeeeeeeeee',
      });
      integrations.getForExecution
        .mockResolvedValueOnce(okIntegration)
        .mockResolvedValueOnce(badIntegration);
      mcpClient.connect
        .mockResolvedValueOnce(makeSession())
        .mockRejectedValueOnce(new Error('connect refused'));

      const tools = await provider.buildTools({
        config: {
          mcpServers: [
            { integrationId: okIntegration.id },
            { integrationId: badIntegration.id },
          ],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });

      // Only the okIntegration's tools come through.
      expect(tools.length).toBeGreaterThan(0);
      expect(tools.every((t) => t.name.startsWith('mcp_aaaa1111__'))).toBe(
        true,
      );
    });

    it('skips servers whose Integration cannot be found', async () => {
      integrations.getForExecution.mockRejectedValueOnce(
        new Error('integration not found'),
      );
      const tools = await provider.buildTools({
        config: {
          mcpServers: [{ integrationId: 'missing' }],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(tools).toEqual([]);
      expect(mcpClient.connect).not.toHaveBeenCalled();
    });

    it('skips servers whose serviceType is not "mcp"', async () => {
      integrations.getForExecution.mockResolvedValue(
        makeIntegration({ serviceType: 'http' }),
      );
      const tools = await provider.buildTools({
        config: {
          mcpServers: [{ integrationId: 'wrong-type' }],
        },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(tools).toEqual([]);
      expect(mcpClient.connect).not.toHaveBeenCalled();
    });

    it('serviceType="cafe24" 인 Internal Bridge 통합은 silent skip — WARN 미발생', async () => {
      // [Spec MCP Client §6.2 skipReason vocabulary] "not_capable" — 본 provider 가
      // 처리할 대상 아닌 service_type 은 Cafe24McpToolProvider 가 처리. 두 provider
      // 가 같은 mcpServers ref 를 순회하므로 본 provider 는 throw/WARN 없이
      // 통과해야 한다 (Cafe24McpToolProvider 의 silent continue 와 비대칭 해소).
      // 회귀 사례: 매 turn 마다 "MCP server … is not service_type='mcp' (got cafe24)"
      // WARN 이 로그를 도배하던 문제 (2026-05-25 사용자 보고).
      integrations.getForExecution.mockResolvedValue(
        makeIntegration({ serviceType: 'cafe24' }),
      );
      const warnSpy = jest
        .spyOn(
          (McpToolProvider as unknown as { logger: { warn: jest.Mock } })
            .logger,
          'warn',
        )
        .mockImplementation(() => undefined);
      try {
        const tools = await provider.buildTools({
          config: {
            mcpServers: [{ integrationId: 'cafe24-int' }],
          },
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        });
        expect(tools).toEqual([]);
        expect(mcpClient.connect).not.toHaveBeenCalled();
        // 핵심: WARN logger 가 호출되지 않아야 한다 (silent skip).
        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });

    it('비-mcp service_type 통합이 정상 mcp 통합과 섞여 있어도 정상 통합은 처리됨', async () => {
      // 사용자 보고 시나리오: weather MCP (serviceType='mcp') + 카페24
      // (serviceType='cafe24') 가 같은 mcpServers 배열에 공존. 정상 통합은 노출,
      // 카페24 ref 는 silent skip.
      const okIntegration = makeIntegration({
        id: 'aaaa1111-bbbb-cccc-dddd-eeeeeeeeeeee',
      });
      const cafe24Integration = makeIntegration({
        id: 'b74e1adc-d7bf-438f-9555-09719a473eb9',
        serviceType: 'cafe24',
      });
      integrations.getForExecution
        .mockResolvedValueOnce(okIntegration)
        .mockResolvedValueOnce(cafe24Integration);
      mcpClient.connect.mockResolvedValueOnce(makeSession());

      const warnSpy = jest
        .spyOn(
          (McpToolProvider as unknown as { logger: { warn: jest.Mock } })
            .logger,
          'warn',
        )
        .mockImplementation(() => undefined);
      try {
        const tools = await provider.buildTools({
          config: {
            mcpServers: [
              { integrationId: okIntegration.id },
              { integrationId: cafe24Integration.id },
            ],
          },
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        });

        expect(tools.length).toBeGreaterThan(0);
        expect(tools.every((t) => t.name.startsWith('mcp_aaaa1111__'))).toBe(
          true,
        );
        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });
  });

  describe('execute', () => {
    const integration = makeIntegration();

    beforeEach(() => {
      integrations.getForExecution.mockResolvedValue(integration);
    });

    it('calls the cached session and serializes content as JSON', async () => {
      const session = makeSession();
      mcpClient.connect.mockResolvedValue(session);
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });

      const result = await provider.execute(
        {
          id: 'tc-1',
          name: 'mcp_aaaaaaaa__echo',
          arguments: JSON.stringify({ msg: 'hi' }),
        },
        {
          config: { mcpServers: [{ integrationId: integration.id }] },
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        },
      );

      expect(session.callTool).toHaveBeenCalledWith({
        name: 'echo',
        arguments: { msg: 'hi' },
      });
      expect(result.toolCallId).toBe('tc-1');
      const parsed = JSON.parse(result.content);
      expect(parsed.content).toEqual([{ type: 'text', text: 'hello' }]);
    });

    it('returns an error tool_result when callTool throws', async () => {
      mcpClient.connect.mockResolvedValue(
        makeSession({
          callTool: jest.fn().mockRejectedValue(new Error('upstream 500')),
        }),
      );
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      const result = await provider.execute(
        {
          id: 'tc-1',
          name: 'mcp_aaaaaaaa__echo',
          arguments: '{}',
        },
        {
          config: { mcpServers: [{ integrationId: integration.id }] },
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        },
      );
      const parsed = JSON.parse(result.content);
      expect(parsed.error).toBe('MCP_CALL_FAILED');
      // Generic message — the SDK error ('upstream 500') must NOT leak.
      expect(parsed.message).not.toContain('upstream 500');
      // §8.1 — call-phase 서버 실패는 errors[] 누적용 delta 를 함께 보고.
      expect(result.mcpErrorDelta).toEqual({
        integrationId: integration.id,
        phase: 'tools/call',
        code: 'MCP_CALL_FAILED',
        message: 'upstream 500',
      });
    });

    it('call 타임아웃은 MCP_TIMEOUT delta 로 보고한다 (§8.2)', async () => {
      mcpClient.connect.mockResolvedValue(
        makeSession({
          callTool: jest
            .fn()
            .mockRejectedValue(new TimeoutError('tools/call echo', 30_000)),
        }),
      );
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      const result = await provider.execute(
        { id: 'tc-1', name: 'mcp_aaaaaaaa__echo', arguments: '{}' },
        {
          config: { mcpServers: [{ integrationId: integration.id }] },
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        },
      );
      expect(JSON.parse(result.content).error).toBe('MCP_TIMEOUT');
      expect(result.mcpErrorDelta).toMatchObject({
        phase: 'tools/call',
        code: 'MCP_TIMEOUT',
      });
    });

    it('isError=true 응답은 MCP_TOOL_ERROR delta 로 보고한다', async () => {
      mcpClient.connect.mockResolvedValue(
        makeSession({
          callTool: jest.fn().mockResolvedValue({
            isError: true,
            content: [{ type: 'text', text: 'tool blew up' }],
          }),
        }),
      );
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      const result = await provider.execute(
        { id: 'tc-1', name: 'mcp_aaaaaaaa__echo', arguments: '{}' },
        {
          config: { mcpServers: [{ integrationId: integration.id }] },
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        },
      );
      expect(JSON.parse(result.content).error).toBe('MCP_TOOL_ERROR');
      expect(result.mcpErrorDelta).toMatchObject({
        phase: 'tools/call',
        code: 'MCP_TOOL_ERROR',
      });
    });

    // META_PHASE 매핑 전수 검증 — 4종 메타도구 실패가 각자의 phase 로 delta 보고.
    it.each([
      ['list_resources', 'listResources', 'resources/list', {}],
      ['read_resource', 'readResource', 'resources/read', { uri: 'file://x' }],
      ['list_prompts', 'listPrompts', 'prompts/list', {}],
      ['get_prompt', 'getPrompt', 'prompts/get', { name: 'p' }],
    ] as const)(
      '메타도구 %s 실패는 phase=%s delta 로 보고한다',
      async (tool, sessionMethod, phase, args) => {
        mcpClient.connect.mockResolvedValue(
          makeSession({
            capabilities: { tools: {}, resources: {}, prompts: {} },
            [sessionMethod]: jest
              .fn()
              .mockRejectedValue(new Error('meta boom')),
          }),
        );
        await provider.buildTools({
          config: { mcpServers: [{ integrationId: integration.id }] },
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        });
        const result = await provider.execute(
          {
            id: 'tc-1',
            name: `mcp_aaaaaaaa__${tool}`,
            arguments: JSON.stringify(args),
          },
          {
            config: { mcpServers: [{ integrationId: integration.id }] },
            workspaceId: 'ws-1',
            executionId: 'exec-1',
          },
        );
        expect(result.mcpErrorDelta).toMatchObject({
          integrationId: integration.id,
          phase,
          code: 'MCP_CALL_FAILED',
        });
      },
    );

    it('client-side 실패(INVALID_TOOL_ARGUMENTS/UNKNOWN_TOOL)는 errors[] delta 를 보고하지 않는다', async () => {
      mcpClient.connect.mockResolvedValue(makeSession());
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      const bad = await provider.execute(
        { id: 'tc-1', name: 'mcp_aaaaaaaa__echo', arguments: '{ nope' },
        {
          config: { mcpServers: [{ integrationId: integration.id }] },
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        },
      );
      expect(JSON.parse(bad.content).error).toBe('INVALID_TOOL_ARGUMENTS');
      expect(bad.mcpErrorDelta).toBeUndefined();
    });

    it('returns INVALID_TOOL_ARGUMENTS for non-JSON arguments', async () => {
      mcpClient.connect.mockResolvedValue(makeSession());
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      const result = await provider.execute(
        {
          id: 'tc-1',
          name: 'mcp_aaaaaaaa__echo',
          arguments: '{ not valid json',
        },
        {
          config: { mcpServers: [{ integrationId: integration.id }] },
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        },
      );
      const parsed = JSON.parse(result.content);
      expect(parsed.error).toBe('INVALID_TOOL_ARGUMENTS');
    });

    it('returns MCP_UNKNOWN_TOOL when the tool name does not map to a session', async () => {
      const result = await provider.execute(
        {
          id: 'tc-1',
          name: 'mcp_zzzzzzzz__echo',
          arguments: '{}',
        },
        {
          config: { mcpServers: [] },
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        },
      );
      const parsed = JSON.parse(result.content);
      expect(parsed.error).toBe('MCP_UNKNOWN_TOOL');
    });

    it('truncates very large content payloads with marker', async () => {
      const giant = 'x'.repeat(200_000);
      mcpClient.connect.mockResolvedValue(
        makeSession({
          callTool: jest.fn().mockResolvedValue({
            content: [{ type: 'text', text: giant }],
          }),
        }),
      );
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      const result = await provider.execute(
        {
          id: 'tc-1',
          name: 'mcp_aaaaaaaa__echo',
          arguments: '{}',
        },
        {
          config: { mcpServers: [{ integrationId: integration.id }] },
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        },
      );
      // The serialized content carries an explicit truncation marker so the
      // LLM can adapt rather than seeing a silently-cut response.
      expect(result.content).toContain('MCP_RESPONSE_TOO_LARGE');
      expect(result.content.length).toBeLessThan(giant.length);
    });

    describe('meta tools', () => {
      beforeEach(async () => {
        mcpClient.connect.mockResolvedValue(
          makeSession({
            capabilities: { tools: {}, resources: {}, prompts: {} },
            listResources: jest.fn().mockResolvedValue({
              resources: [{ uri: 'file://a.txt', name: 'a.txt' }],
            }),
            readResource: jest.fn().mockResolvedValue({
              contents: [{ uri: 'file://a.txt', text: 'hello' }],
            }),
            listPrompts: jest
              .fn()
              .mockResolvedValue({ prompts: [{ name: 'greet' }] }),
            getPrompt: jest.fn().mockResolvedValue({
              messages: [{ role: 'user', content: 'hi' }],
            }),
          }),
        );
        await provider.buildTools({
          config: { mcpServers: [{ integrationId: integration.id }] },
          workspaceId: 'ws-1',
          executionId: 'exec-1',
        });
      });

      it('list_resources forwards to session.listResources', async () => {
        const result = await provider.execute(
          {
            id: 'tc-1',
            name: 'mcp_aaaaaaaa__list_resources',
            arguments: '{}',
          },
          {
            config: { mcpServers: [{ integrationId: integration.id }] },
            workspaceId: 'ws-1',
            executionId: 'exec-1',
          },
        );
        const parsed = JSON.parse(result.content);
        expect(parsed.resources[0].uri).toBe('file://a.txt');
      });

      it('read_resource requires uri argument', async () => {
        const result = await provider.execute(
          {
            id: 'tc-1',
            name: 'mcp_aaaaaaaa__read_resource',
            arguments: '{}',
          },
          {
            config: { mcpServers: [{ integrationId: integration.id }] },
            workspaceId: 'ws-1',
            executionId: 'exec-1',
          },
        );
        const parsed = JSON.parse(result.content);
        expect(parsed.error).toBe('INVALID_TOOL_ARGUMENTS');
      });

      it('get_prompt requires name argument', async () => {
        const result = await provider.execute(
          {
            id: 'tc-1',
            name: 'mcp_aaaaaaaa__get_prompt',
            arguments: '{}',
          },
          {
            config: { mcpServers: [{ integrationId: integration.id }] },
            workspaceId: 'ws-1',
            executionId: 'exec-1',
          },
        );
        const parsed = JSON.parse(result.content);
        expect(parsed.error).toBe('INVALID_TOOL_ARGUMENTS');
      });
    });

    // 활동 로그 `api_label` 에 서버가 알린 도구 이름을 싣는다. method · path 는 비운다
    // (CLE-INT-DATA-ENTITY 「호출 API 식별 채우기 규칙」, CLE-T-22PSME).
    describe('usage log api identity', () => {
      const logCtx = {
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        nodeExecutionId: 'ne-1',
        workflowId: 'wf-1',
      };
      let logUsage: jest.Mock;

      beforeEach(() => {
        logUsage = jest.fn().mockResolvedValue(undefined);
        (integrations as unknown as { logUsage: jest.Mock }).logUsage =
          logUsage;
      });

      it.each<
        [string, Parameters<typeof makeSession>[0], 'success' | 'failed']
      >([
        ['a successful call', undefined, 'success'],
        [
          'an isError response',
          {
            callTool: jest.fn().mockResolvedValue({
              isError: true,
              content: [{ type: 'text', text: 'boom' }],
            }),
          },
          'failed',
        ],
        [
          'a thrown call',
          { callTool: jest.fn().mockRejectedValue(new Error('upstream 500')) },
          'failed',
        ],
      ])(
        'records the original tool name as api.label for %s',
        async (_label, overrides, status) => {
          mcpClient.connect.mockResolvedValue(makeSession(overrides));
          await provider.buildTools(logCtx);

          await provider.execute(
            {
              id: 'tc-1',
              name: 'mcp_aaaaaaaa__echo',
              arguments: JSON.stringify({ msg: 'hi' }),
            },
            logCtx,
          );

          expect(logUsage).toHaveBeenCalledTimes(1);
          expect(logUsage).toHaveBeenCalledWith(
            integration,
            expect.objectContaining({
              status,
              api: { label: 'echo', method: null, path: null },
            }),
          );
        },
      );
    });

    // 재실행 「dry-run」 — 외부 서버의 tools/call 은 부수효과를 판정할 수 없어
    // 보내지 않는다(CLE-EXEC-RERUN 「부수효과 판정」).
    describe('dry-run re-run (ctx.dryRun)', () => {
      const dryCtx = {
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
        nodeExecutionId: 'ne-1',
        workflowId: 'wf-1',
        dryRun: true,
      };
      let logUsage: jest.Mock;

      beforeEach(() => {
        logUsage = jest.fn().mockResolvedValue(undefined);
        (integrations as unknown as { logUsage: jest.Mock }).logUsage =
          logUsage;
      });

      it('does not send tools/call and returns a not-executed result', async () => {
        const session = makeSession();
        mcpClient.connect.mockResolvedValue(session);
        await provider.buildTools(dryCtx);

        const result = await provider.execute(
          {
            id: 'tc-1',
            name: 'mcp_aaaaaaaa__echo',
            arguments: JSON.stringify({ msg: 'hi' }),
          },
          dryCtx,
        );

        expect(session.callTool).not.toHaveBeenCalled();
        expect(logUsage).not.toHaveBeenCalled();
        expect(result.toolCallId).toBe('tc-1');
        expect(result.status).toBe('success');
        expect(result.mcpErrorDelta).toBeUndefined();
        const parsed = JSON.parse(result.content);
        expect(parsed).toMatchObject({
          _dryRun: true,
          executed: false,
          wouldHaveCalled: {
            kind: 'mcp_tool',
            integrationId: integration.id,
            tool: 'echo',
          },
        });
        expect(parsed.message).toMatch(/dry-run/);
      });

      // annotation 신뢰를 막는 가드(회귀 방지). 서버가 붙인 annotation 은 서버의 자기
      // 신고라서 dry-run 판정에 쓰지 않는다(CLE-EXEC-RERUN-DRYRUN 「부수효과 판정」).
      it('does not trust a readOnlyHint annotation from the server (regression guard against trusting annotations)', async () => {
        const session = makeSession({
          listTools: jest.fn().mockResolvedValue({
            tools: [
              {
                name: 'lookup',
                description: 'Claims to be read-only',
                inputSchema: { type: 'object', properties: {} },
                annotations: { readOnlyHint: true },
              },
            ],
          }),
        });
        mcpClient.connect.mockResolvedValue(session);
        await provider.buildTools(dryCtx);

        const result = await provider.execute(
          { id: 'tc-4', name: 'mcp_aaaaaaaa__lookup', arguments: '{}' },
          dryCtx,
        );

        expect(session.callTool).not.toHaveBeenCalled();
        expect(JSON.parse(result.content)).toMatchObject({
          _dryRun: true,
          executed: false,
          wouldHaveCalled: { kind: 'mcp_tool', tool: 'lookup' },
        });
      });

      it('still forwards resources/prompts meta tools (read-only by protocol)', async () => {
        const session = makeSession({
          capabilities: { tools: {}, resources: {} },
          listResources: jest.fn().mockResolvedValue({
            resources: [{ uri: 'file://a.txt', name: 'a.txt' }],
          }),
        });
        mcpClient.connect.mockResolvedValue(session);
        await provider.buildTools(dryCtx);

        const result = await provider.execute(
          {
            id: 'tc-2',
            name: 'mcp_aaaaaaaa__list_resources',
            arguments: '{}',
          },
          dryCtx,
        );

        expect(session.listResources).toHaveBeenCalled();
        expect(JSON.parse(result.content).resources[0].uri).toBe(
          'file://a.txt',
        );
      });

      it('keeps MCP_UNKNOWN_TOOL for a tool the server does not expose', async () => {
        const session = makeSession();
        mcpClient.connect.mockResolvedValue(session);
        await provider.buildTools(dryCtx);

        const result = await provider.execute(
          { id: 'tc-3', name: 'mcp_aaaaaaaa__missing', arguments: '{}' },
          dryCtx,
        );

        expect(session.callTool).not.toHaveBeenCalled();
        expect(JSON.parse(result.content).error).toBe('MCP_UNKNOWN_TOOL');
      });
    });
  });

  describe('cleanup', () => {
    const integration = makeIntegration();

    it('closes sessions for the given executionId', async () => {
      const session1 = makeSession();
      mcpClient.connect.mockResolvedValueOnce(session1);
      integrations.getForExecution.mockResolvedValue(integration);

      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });

      await provider.cleanup({ executionId: 'exec-1' });
      expect(session1.close).toHaveBeenCalledTimes(1);

      // Subsequent buildTools with the same executionId reconnects (cache cleared).
      const session2 = makeSession();
      mcpClient.connect.mockResolvedValueOnce(session2);
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      expect(mcpClient.connect).toHaveBeenCalledTimes(2);
    });

    it('does not close sessions belonging to a different executionId', async () => {
      const sessionA = makeSession();
      const sessionB = makeSession();
      mcpClient.connect
        .mockResolvedValueOnce(sessionA)
        .mockResolvedValueOnce(sessionB);
      integrations.getForExecution.mockResolvedValue(integration);

      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-A',
      });
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-B',
      });

      await provider.cleanup({ executionId: 'exec-A' });
      expect(sessionA.close).toHaveBeenCalledTimes(1);
      expect(sessionB.close).not.toHaveBeenCalled();
    });

    it('is idempotent — second cleanup does not re-close', async () => {
      const session = makeSession();
      mcpClient.connect.mockResolvedValueOnce(session);
      integrations.getForExecution.mockResolvedValue(integration);

      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });

      await provider.cleanup({ executionId: 'exec-1' });
      await provider.cleanup({ executionId: 'exec-1' });
      expect(session.close).toHaveBeenCalledTimes(1);
    });

    it('swallows close failures', async () => {
      mcpClient.connect.mockResolvedValueOnce(
        makeSession({
          close: jest.fn().mockRejectedValue(new Error('boom')),
        }),
      );
      integrations.getForExecution.mockResolvedValue(integration);
      await provider.buildTools({
        config: { mcpServers: [{ integrationId: integration.id }] },
        workspaceId: 'ws-1',
        executionId: 'exec-1',
      });
      // cleanup() must NOT throw — close failures are best-effort.
      await expect(
        provider.cleanup({ executionId: 'exec-1' }),
      ).resolves.toBeUndefined();
    });
  });
});
