import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  afterEach,
} from '@jest/globals';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';

import { Integration } from '../src/modules/integrations/entities/integration.entity';
import {
  FLOOD,
  type FakeMcpReply,
  type FakeMcpScript,
  type FakeMcpServer,
  floodReply,
  startFakeMcpServer,
  waitForTransfers,
} from '../src/modules/mcp/__test-utils__/fake-mcp-server';
import { readMcpConnectParams } from '../src/modules/mcp/mcp-connect-params';
import { McpTestConnectionService } from '../src/modules/mcp/mcp-test-connection.service';
import { McpToolListService } from '../src/modules/mcp/mcp-tool-list.service';
import type { SopToolExecutor } from '../src/modules/sop/tool/sop-tool-executor';
import type {
  SopToolCall,
  SopToolResult,
} from '../src/modules/sop/tool/sop-tool.types';
import type { IntegrationOps } from '../src/nodes/integration/_ops/integration-ops';

import { createDbClient, uniqueEmail, uniqueName } from './helpers/db';
import { registerAndLogin, createTeamWorkspace } from './helpers/auth';
import {
  insertNodeExecution,
  insertRunningExecution,
} from './helpers/e2e-workflow-rows';
import {
  SOP_NODE_ID,
  buildMcpClient,
  buildSopToolExecutor,
  openSopToolDataSource,
  sopActionKey,
} from './helpers/sop-tool-executor';
import { createBook, insertApprovedVersion } from './helpers/sop-workflow';
import { createWorkspaceApi } from './helpers/workspace-api';

/**
 * MCP 바인딩을 실제 Postgres · 실제 실행 층 · 가짜 MCP 서버로 확인한다(NERV Task CLE-T-BR5WZN, 스펙
 * CLE-SOP-TOOL-SERVICE-MCP). 밖으로는 아무것도 보내지 않는다.
 *
 * 단위 스펙(`sop-tool-executor-mcp.spec.ts`)은 승인 버전 · 연결 조회 · 호출 기록을 가짜로 둔다. 그래서 다음은 여기서만 본다.
 *
 * - 저장할 때 암호화한 토큰으로 서버에 연결하는지.
 * - 인증 없는(`none`) 통합도 저장되고 연결 테스트 · 도구 목록 · 도구 호출이 되는지(V167).
 * - 같은 실행 키로 다시 부르거나 동시에 불러도 도구를 한 번만 부르는지.
 * - 결과를 알 수 없는 쓰기는 다시 부르지 않고, 도구를 부르기 전에 실패한 쓰기는 같은 실행 키로 다시 부를 수 있는지.
 * - 서버가 인증을 거절하면 통합 상태가 바뀌고, 헤더로 쓸 수 없는 값이 저장돼 있으면 바뀌지 않는지.
 * - 응답이 읽기 한도를 넘으면 쓰기는 결과를 알 수 없음으로 남고 다시 부르지 않는지.
 * - 활동 로그가 한 줄 남고 서버가 돌려준 글과 토큰은 없는지.
 *
 * 가짜 서버는 이 러너 프로세스의 loopback 에 띄운다. http 주소라 이 프로세스가 조립한 MCP 클라이언트만 주소 검사를 끈다.
 * 통합 행도 이 프로세스가 넣고 읽는다.
 */

const BASE_URL = process.env.E2E_BASE_URL ?? 'http://backend-e2e:3011';
const TOKEN = 'mcp-token-e2e-only';
const SERVER_TEXT = 'host db-7 refused kim@example.com';

const GET_SCHEMA = {
  type: 'object',
  properties: { ticket_id: { type: 'string' } },
  required: ['ticket_id'],
};
const CREATE_SCHEMA = {
  type: 'object',
  properties: { title: { type: 'string' } },
  required: ['title'],
};
const SERVER_TOOLS = [
  { name: 'get_ticket', inputSchema: GET_SCHEMA },
  { name: 'create_ticket', inputSchema: CREATE_SCHEMA },
];

const TOOLS = [
  {
    id: 'tickets.get',
    type: 'read',
    access: 'public',
    requiredRoles: [],
    input: { ticketId: { kind: 'string' } },
    output: { status: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'mcp',
      operation: 'get_ticket',
      params: { ticket_id: '$input.ticketId' },
      inputSchema: GET_SCHEMA,
      output: { status: 'status' },
    },
  },
  {
    id: 'tickets.create',
    type: 'create',
    access: 'public',
    requiredRoles: [],
    input: { title: { kind: 'string' } },
    output: { ticketId: { kind: 'string' } },
    returns: 'data',
    binding: {
      service: 'mcp',
      operation: 'create_ticket',
      params: { title: '$input.title' },
      inputSchema: CREATE_SCHEMA,
      output: { ticketId: 'id' },
    },
  },
];

/** 도구 호출에만 정한 답을 준다. */
const onCall =
  (reply: () => FakeMcpReply): FakeMcpScript['respond'] =>
  ({ method }) =>
    method === 'tools/call' ? reply() : undefined;

const structured = (structuredContent: Record<string, unknown>) =>
  onCall(() => ({ result: { content: [], structuredContent } }));

describe('SOP tool executor — MCP bindings (e2e)', () => {
  let db: Client;
  let ds: DataSource;
  let executor: SopToolExecutor;
  let ops: IntegrationOps;
  let workspaceId: string;
  let userId: string;
  let bookVersionId: string;
  let workflowId: string;
  let executionId: string;
  let nodeId: string;
  const closers: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    db = createDbClient();
    await db.connect();
    ds = await openSopToolDataSource();

    const owner = await registerAndLogin(BASE_URL, uniqueEmail('sop-mcp'), db);
    userId = owner.userId;
    workspaceId = await createTeamWorkspace(
      BASE_URL,
      owner.accessToken,
      uniqueName('SOPMCP'),
    );
    const api = createWorkspaceApi(BASE_URL, owner.accessToken, workspaceId);
    const wf = await api.post('/api/workflows', {
      name: uniqueName('sop-mcp-wf'),
    });
    expect(wf.status).toBe(201);
    workflowId = wf.body.data.id as string;
    ({ executionId, nodeId } = await insertRunningExecution(db, workflowId));

    const bookId = await createBook(api, 'sop-mcp');
    await insertApprovedVersion(db, {
      bookId,
      approvedBy: userId,
      compiled: { tools: TOOLS, ontology: { classes: [] } },
    });
    const version = await db.query<{ id: string }>(
      `SELECT id FROM procedure_book_version WHERE procedure_book_id = $1`,
      [bookId],
    );
    bookVersionId = version.rows[0].id;

    ({ executor, ops } = buildSopToolExecutor(ds, {
      mcpClient: buildMcpClient({ allowInsecureUrl: true }),
    }));
  }, 60_000);

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) await close();
  });

  afterAll(async () => {
    ops?.close();
    await ds.destroy();
    await db.end();
  });

  /** 가짜 MCP 서버를 띄우고 그 서버에 연결하는 통합을 저장한다. */
  async function mcpServer(
    script: FakeMcpScript = {},
    authType: 'bearer_token' | 'none' = 'bearer_token',
    credentials: Record<string, unknown> = {},
  ): Promise<{ server: FakeMcpServer; integrationId: string }> {
    const server = await startFakeMcpServer({ tools: SERVER_TOOLS, ...script });
    closers.push(() => server.close());
    const repo = ds.getRepository(Integration);
    const saved = await repo.save(
      repo.create({
        workspaceId,
        serviceType: 'mcp',
        name: uniqueName('sop-mcp'),
        authType,
        credentials: {
          url: server.url,
          ...(authType === 'none' ? {} : { token: TOKEN }),
          ...credentials,
        },
        scope: 'organization',
        status: 'connected',
        createdBy: userId,
      }),
    );
    return { server, integrationId: saved.id };
  }

  async function call(
    integrationId: string,
    pendingActionId: string,
    overrides: Partial<SopToolCall> = {},
  ): Promise<SopToolCall> {
    return {
      workspaceId,
      bookVersionId,
      contractId: 'tickets.create',
      args: { title: { value: 'Late delivery', source: 'user' } },
      principal: null,
      connections: { mcp: { integrationId, fromExpression: false } },
      workflows: {},
      knowledgeBase: null,
      dryRun: false,
      signal: new AbortController().signal,
      nodeExecutionId: await insertNodeExecution(db, executionId, nodeId),
      executionId,
      recursionDepth: 0,
      workflowId,
      nodeId: SOP_NODE_ID,
      actionKey: sopActionKey(executionId, pendingActionId),
      ...overrides,
    };
  }

  const readCall = (
    integrationId: string,
    overrides: Partial<SopToolCall> = {},
  ) =>
    call(integrationId, 'c-read', {
      contractId: 'tickets.get',
      args: { ticketId: { value: 'T-1', source: 'user' } },
      ...overrides,
    });

  /** 이 통합으로 부른 호출의 기록. 시험마다 통합을 새로 만들어서 다른 시험의 기록이 섞이지 않는다. */
  async function ledgerRows(integrationId: string) {
    const rows = await db.query<{
      state: string;
      output: unknown;
      service: string;
      operation: string;
    }>(
      `SELECT state, output, service, operation FROM sop_tool_call WHERE integration_id = $1`,
      [integrationId],
    );
    return rows.rows;
  }

  async function usageRows(integrationId: string) {
    const rows = await db.query<{ status: string; api_label: string }>(
      `SELECT * FROM integration_usage_log WHERE integration_id = $1`,
      [integrationId],
    );
    return rows.rows;
  }

  /** 호출이 통합 행에 남긴 것. `lastError` 는 암호화한 칸이라 엔티티로 읽는다. */
  async function integrationHealth(integrationId: string) {
    const row = await ds
      .getRepository(Integration)
      .findOneByOrFail({ id: integrationId });
    return {
      status: row.status,
      statusReason: row.statusReason,
      lastErrorCode: row.lastError?.code,
    };
  }

  const toolCalls = (server: FakeMcpServer) => server.received('tools/call');

  function codeOf(result: SopToolResult): string {
    return result.ok ? 'ok' : result.code;
  }

  it('reads with the stored token and leaves no call record', async () => {
    const { server, integrationId } = await mcpServer({
      respond: structured({ status: 'open' }),
    });
    const result = await executor.call(await readCall(integrationId));

    expect(result).toMatchObject({ ok: true, output: { status: 'open' } });
    expect(toolCalls(server)).toMatchObject([
      { name: 'get_ticket', arguments: { ticket_id: 'T-1' } },
    ]);
    // 저장할 때 암호화한 토큰을 풀어 모든 요청에 실었다.
    for (const { headers } of server.messages()) {
      expect(headers.authorization).toBe(`Bearer ${TOKEN}`);
    }
    expect(await ledgerRows(integrationId)).toEqual([]);
  });

  it('tests, lists and calls a server that needs no authentication', async () => {
    const { server, integrationId } = await mcpServer(
      { respond: structured({ status: 'open' }) },
      'none',
    );
    const saved = await ds
      .getRepository(Integration)
      .findOneByOrFail({ id: integrationId });
    const params = readMcpConnectParams(saved.authType, saved.credentials);
    if ('problem' in params) throw new Error(params.problem);
    const client = buildMcpClient({ allowInsecureUrl: true });

    const tested = await new McpTestConnectionService(client).test(params);
    expect(tested).toMatchObject({ success: true });
    const listed = await new McpToolListService(client).list(
      saved.authType,
      saved.credentials,
    );
    expect(listed).toMatchObject({ ok: true, items: SERVER_TOOLS });
    const result = await executor.call(await readCall(integrationId));
    expect(result).toMatchObject({ ok: true, output: { status: 'open' } });

    expect(server.messages()).not.toEqual([]);
    for (const { headers } of server.messages()) {
      expect(headers).not.toHaveProperty('authorization');
    }
  });

  it('calls the tool once per action key and replays the recorded output', async () => {
    const { server, integrationId } = await mcpServer({
      respond: structured({ id: 'T-9' }),
    });

    const first = await executor.call(await call(integrationId, 'c-replay'));
    const second = await executor.call(await call(integrationId, 'c-replay'));

    expect(first).toMatchObject({
      ok: true,
      output: { ticketId: 'T-9' },
      replayed: false,
    });
    expect(second).toMatchObject({
      ok: true,
      output: { ticketId: 'T-9' },
      replayed: true,
      calls: [],
    });
    expect(toolCalls(server)).toHaveLength(1);
    expect(await ledgerRows(integrationId)).toEqual([
      {
        state: 'succeeded',
        output: { ticketId: 'T-9' },
        service: 'mcp',
        operation: 'create_ticket',
      },
    ]);
  });

  it('lets only one of two concurrent calls with the same action key through', async () => {
    const { server, integrationId } = await mcpServer({
      respond: structured({ id: 'T-9' }),
    });
    const results = await Promise.all(
      [1, 2].map(async () =>
        executor.call(await call(integrationId, 'c-race')),
      ),
    );
    expect(toolCalls(server)).toHaveLength(1);
    expect(
      results.filter((result) => result.ok && !result.replayed),
    ).toHaveLength(1);
  });

  it('keeps a timed-out write as unknown and does not call it again', async () => {
    const controller = new AbortController();
    const { server, integrationId } = await mcpServer({
      respond: onCall(() => {
        setImmediate(() =>
          controller.abort(new DOMException('deadline', 'TimeoutError')),
        );
        return 'silent';
      }),
    });

    const first = await executor.call(
      await call(integrationId, 'c-timeout', { signal: controller.signal }),
    );
    const again = await executor.call(await call(integrationId, 'c-timeout'));

    expect(codeOf(first)).toBe('SOP_TOOL_UNKNOWN_OUTCOME');
    expect(codeOf(again)).toBe('SOP_TOOL_ALREADY_STARTED');
    expect(toolCalls(server)).toHaveLength(1);
    expect(await ledgerRows(integrationId)).toMatchObject([
      { state: 'unknown', output: null },
    ]);
  });

  /** 도구 결과로 30MB 를 보내는 서버. 받는 쪽이 읽는 만큼만 보낸다. */
  const floodedServer = () =>
    mcpServer({
      respond: (message) =>
        message.method === 'tools/call'
          ? floodReply(
              message,
              { content: [], structuredContent: { status: 'open', id: FLOOD } },
              30 * 1024 * 1024,
            )
          : undefined,
    });

  it('stops reading an oversized write result, keeps it as unknown and does not call it again', async () => {
    const { server, integrationId } = await floodedServer();

    const first = await executor.call(await call(integrationId, 'c-flood'));
    const again = await executor.call(await call(integrationId, 'c-flood'));

    expect(codeOf(first)).toBe('SOP_TOOL_UNKNOWN_OUTCOME');
    expect(codeOf(again)).toBe('SOP_TOOL_ALREADY_STARTED');
    expect(toolCalls(server)).toHaveLength(1);
    expect(await waitForTransfers(server)).toMatchObject([{ state: 'cut' }]);
    expect(await ledgerRows(integrationId)).toMatchObject([
      { state: 'unknown', output: null },
    ]);
    expect(await integrationHealth(integrationId)).toMatchObject({
      status: 'connected',
      lastErrorCode: 'MCP_READ_LIMIT_EXCEEDED',
    });
  }, 30_000);

  it('stops reading an oversized read result and reports an output mismatch', async () => {
    const { server, integrationId } = await floodedServer();
    const result = await executor.call(await readCall(integrationId));
    expect(codeOf(result)).toBe('SOP_TOOL_OUTPUT_MISMATCH');
    expect(await waitForTransfers(server)).toMatchObject([{ state: 'cut' }]);
  }, 30_000);

  it('records a write that failed before the tool call as not executed', async () => {
    // 목록에 도구가 없어서 쓰기를 보내지 않았다.
    const { server, integrationId } = await mcpServer({ tools: [] });
    const result = await executor.call(await call(integrationId, 'c-missing'));
    expect(codeOf(result)).toBe('SOP_TOOL_BINDING_INVALID');
    expect(toolCalls(server)).toEqual([]);
    expect(await ledgerRows(integrationId)).toMatchObject([
      { state: 'not_executed' },
    ]);
    expect(await integrationHealth(integrationId)).toMatchObject({
      status: 'connected',
      lastErrorCode: 'MCP_UNKNOWN_TOOL',
    });
  });

  it('marks the integration when the server rejects the token', async () => {
    const { server, integrationId } = await mcpServer({
      respond: () => ({ status: 401, body: SERVER_TEXT }),
    });
    const result = await executor.call(await call(integrationId, 'c-401'));
    expect(codeOf(result)).toBe('SOP_TOOL_AUTH_FAILED');
    expect(toolCalls(server)).toEqual([]);
    expect(await ledgerRows(integrationId)).toMatchObject([
      { state: 'not_executed' },
    ]);
    expect(await integrationHealth(integrationId)).toEqual({
      status: 'error',
      statusReason: 'auth_failed',
      lastErrorCode: 'MCP_AUTH_FAILED',
    });
  });

  it('keeps the integration connected when a stored default header cannot be sent', async () => {
    const { server, integrationId } = await mcpServer({}, 'bearer_token', {
      default_headers: { 'X-Team': 'cs\r\nX-Injected: 1' },
    });
    const result = await executor.call(
      await call(integrationId, 'c-bad-header'),
    );
    expect(result.ok).toBe(false);
    expect(server.messages()).toEqual([]);
    expect(await ledgerRows(integrationId)).toMatchObject([
      { state: 'not_executed' },
    ]);
    expect(await integrationHealth(integrationId)).toMatchObject({
      status: 'connected',
      lastErrorCode: 'INTEGRATION_INCOMPLETE',
    });
  });

  it('logs one usage row without the token or the server text', async () => {
    const { integrationId } = await mcpServer({
      respond: onCall(() => ({
        result: {
          isError: true,
          content: [{ type: 'text', text: SERVER_TEXT }],
        },
      })),
    });
    const result = await executor.call(await readCall(integrationId));
    expect(codeOf(result)).toBe('SOP_TOOL_REJECTED');
    const rows = await usageRows(integrationId);
    expect(rows).toMatchObject([{ status: 'failed', api_label: 'get_ticket' }]);
    const visible = JSON.stringify([
      rows,
      result,
      await ds
        .getRepository(Integration)
        .findOneByOrFail({ id: integrationId })
        .then(({ lastError }) => lastError),
    ]);
    expect(visible).not.toContain(SERVER_TEXT);
    expect(visible).not.toContain(TOKEN);
  });

  it.each(['write', 'read'])(
    'connects to nothing on a dry-run %s',
    async (effect) => {
      const { server, integrationId } = await mcpServer();
      const result = await executor.call(
        effect === 'read'
          ? await readCall(integrationId, { dryRun: true })
          : await call(integrationId, 'c-dry', { dryRun: true }),
      );
      expect(result).toMatchObject({
        ok: true,
        dryRun: true,
        calls: [{ outcome: 'mocked' }],
      });
      expect(server.messages()).toEqual([]);
      expect(await ledgerRows(integrationId)).toEqual([]);
    },
  );

  it('does not connect to a plain http address without the development flag', async () => {
    const { server, integrationId } = await mcpServer();
    const guarded = buildSopToolExecutor(ds, { mcpClient: buildMcpClient() });
    closers.push(() => Promise.resolve(guarded.ops.close()));
    const result = await guarded.executor.call(await readCall(integrationId));
    expect(codeOf(result)).toBe('SOP_TOOL_AUTH_FAILED');
    expect(server.messages()).toEqual([]);
  });
});
