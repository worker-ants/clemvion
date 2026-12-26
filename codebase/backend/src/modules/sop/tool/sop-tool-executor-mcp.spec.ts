/**
 * MCP 바인딩 실행(`CLE-SOP-TOOL-SERVICE-MCP`) 단위 테스트. 실행 층과 MCP 클라이언트는 진짜이고 loopback 의 가짜 MCP 서버를
 * 부른다. 승인 버전 · 연결 조회 · 호출 기록만 가짜다.
 */
import { Logger } from '@nestjs/common';
import {
  type FakeMcpReply,
  type FakeMcpScript,
  type FakeMcpServer,
  FLOOD,
  floodErrorReply,
  floodReply,
  startFakeMcpServer,
} from '../../mcp/__test-utils__/fake-mcp-server';
import { McpClientService } from '../../mcp/mcp-client.service';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
} from '../../integrations/__test-utils__/integrations-service.mock';
import type { IntegrationsService } from '../../integrations/integrations.service';
import {
  type FakeWebhookServer,
  startFakeWebhookServer,
} from '../../../nodes/integration/_ops/__test-utils__/fake-webhook-server';
import { makeMcpIntegration } from '../../../nodes/integration/_ops/__test-utils__/message-integrations';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import { makeHttpIntegration } from '../../../nodes/integration/ops-pin/__test-utils__/ops-pin-fixtures';
import { setEnvForEach } from '../../../shared/testing/env';
import type { CompiledProcedureBook, ProcedureBookTool } from '../book';
import { args, makeTool } from './__test-utils__/tool-fixtures';
import type { SopGuideSearch } from './sop-guide-search';
import type { SopKnowledgeSearch } from './sop-knowledge-search';
import type { SopToolContracts } from './sop-tool-contracts';
import { SopToolExecutor } from './sop-tool-executor';
import type { SopToolWorkflows } from './sop-tool-workflows';
import type { SopToolLedger } from './sop-tool-ledger';
import type { SopToolCall, SopToolResult } from './sop-tool.types';

setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: 'true' });

const MCP_ID = 'mcppin0000000001';
const HTTP_ID = 'httppin000000001';
const SERVER_TEXT = 'server says hong@example.com';

const GET_SCHEMA = {
  type: 'object',
  properties: { ticket_id: { type: 'string' } },
  required: ['ticket_id'],
};
const CREATE_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    priority: { type: 'string', enum: ['low', 'high'] },
  },
  required: ['title', 'priority'],
};
const SERVER_TOOLS = [
  { name: 'get_ticket', inputSchema: GET_SCHEMA },
  { name: 'create_ticket', inputSchema: CREATE_SCHEMA },
];

const getTicketBinding = {
  service: 'mcp',
  operation: 'get_ticket',
  params: { ticket_id: '$input.접수번호' },
  inputSchema: GET_SCHEMA,
  output: { 상태: 'status' },
} as const;

const ticketGet = makeTool({
  id: 'tickets.get',
  input: { 접수번호: { kind: 'string' } },
  output: { 상태: { kind: 'string' } },
  binding: getTicketBinding,
} as Partial<ProcedureBookTool>);

const ticketNote = makeTool({
  ...ticketGet,
  id: 'tickets.note',
  output: { 안내: { kind: 'text' } },
  binding: { ...getTicketBinding, output: { 안내: '' } },
} as Partial<ProcedureBookTool>);

const ticketTouch = makeTool({
  ...ticketGet,
  id: 'tickets.touch',
  output: {},
  binding: { ...getTicketBinding, output: undefined },
} as Partial<ProcedureBookTool>);

/** 응답 경로로 소유자를 확인하는 조회. 다른 계약의 사전 조회로도 쓴다. */
const ticketMine = makeTool({
  ...ticketGet,
  id: 'tickets.mine',
  access: 'owner',
  binding: { ...getTicketBinding, owner: { path: 'member' } },
} as Partial<ProcedureBookTool>);

const ticketList = makeTool({
  ...ticketMine,
  id: 'tickets.list',
  output: {},
  rows: { 상태: { kind: 'string' } },
  binding: {
    ...getTicketBinding,
    output: undefined,
    rows: { path: 'items', fields: { 상태: 'status' } },
    owner: { path: 'member' },
  },
} as Partial<ProcedureBookTool>);

const ticketCreate = makeTool({
  id: 'tickets.create',
  type: 'create',
  input: {
    제목: { kind: 'string' },
    긴급도: { kind: 'string' },
  },
  output: {},
  binding: {
    service: 'mcp',
    operation: 'create_ticket',
    params: { title: '$input.제목', priority: '$input.긴급도' },
    inputSchema: CREATE_SCHEMA,
  },
} as Partial<ProcedureBookTool>);

/** MCP 조회로 소유자를 확인한 뒤 HTTP 를 부르는 계약. */
const viaCheck = (
  id: string,
  type: ProcedureBookTool['type'],
  method: 'GET' | 'POST',
) =>
  makeTool({
    id,
    type,
    access: 'owner',
    input: { 접수번호: { kind: 'string' } },
    binding: {
      service: 'http',
      method,
      path: '/tickets/{id}',
      params: { path: { id: '$input.접수번호' } },
      owner: { check: 'tickets.mine', params: { 접수번호: '$input.접수번호' } },
    },
  } as Partial<ProcedureBookTool>);

const TOOLS = [
  ticketGet,
  ticketNote,
  ticketTouch,
  ticketMine,
  ticketList,
  ticketCreate,
  viaCheck('files.get', 'read', 'GET'),
  viaCheck('files.search', 'read', 'POST'),
  viaCheck('files.close', 'update', 'POST'),
];

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  jest.restoreAllMocks();
  for (const close of closers.splice(0).reverse()) await close();
});

async function mcp(script: FakeMcpScript = {}): Promise<FakeMcpServer> {
  const server = await startFakeMcpServer({ tools: SERVER_TOOLS, ...script });
  closers.push(() => server.close());
  return server;
}

/** 도구 호출에만 정한 답을 준다. */
const onCall =
  (reply: FakeMcpReply): FakeMcpScript['respond'] =>
  ({ method }) =>
    method === 'tools/call' ? reply : undefined;

const answer = (result: Record<string, unknown>) =>
  mcp({ respond: onCall({ result: { content: [], ...result } }) });

/** 도구 호출에 `bytes` 만큼 큰 결과를 준다. */
const oversized = (bytes: number) =>
  mcp({
    respond: (message) =>
      message.method === 'tools/call'
        ? floodReply(
            message,
            { content: [], structuredContent: { status: FLOOD } },
            bytes,
          )
        : undefined,
  });

/** SOP 가 읽는 응답의 한도(100KB)를 넘는 크기와 MCP 응답을 읽는 한도(5MB)를 넘는 크기. */
const OVER_RESPONSE_LIMIT = 102_401;
const OVER_READ_LIMIT = 30 * 1024 * 1024;

async function web(): Promise<FakeWebhookServer> {
  const server = await startFakeWebhookServer((res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  closers.push(() => server.close());
  return server;
}

function setup(server: FakeMcpServer, http?: FakeWebhookServer) {
  const compiled = {
    tools: TOOLS,
    ontology: { classes: [] },
    guides: [],
  } as unknown as CompiledProcedureBook;
  const activity = makeIntegrationsServiceMock();
  const settings: Record<string, unknown> = { 'mcp.allowInsecureUrl': true };
  const ops = new IntegrationOps({
    integrationsService: asIntegrationsService(activity),
    mcpClient: new McpClientService({
      get: (key: string) => settings[key],
    } as unknown as ConstructorParameters<typeof McpClientService>[0]),
  });
  closers.push(() => Promise.resolve(ops.close()));
  const connections: Record<string, unknown> = {
    [MCP_ID]: makeMcpIntegration({ url: server.url }),
    [HTTP_ID]: makeHttpIntegration({
      id: HTTP_ID,
      authType: 'bearer_token',
      credentials: { token: 'test-token', base_url: http?.origin },
    }),
  };
  const integrations = {
    getForExecution: jest.fn((id: string) => Promise.resolve(connections[id])),
  };
  const ledger = {
    start: jest.fn().mockResolvedValue({ kind: 'started', id: 'l-1' }),
    finish: jest.fn().mockResolvedValue(undefined),
  };
  const executor = new SopToolExecutor(
    {
      find: jest.fn().mockResolvedValue(compiled),
    } as unknown as SopToolContracts,
    ops,
    integrations as unknown as IntegrationsService,
    ledger as unknown as SopToolLedger,
    { search: jest.fn() } as unknown as SopGuideSearch,
    { search: jest.fn() } as unknown as SopKnowledgeSearch,
    { check: jest.fn() } as unknown as SopToolWorkflows,
  );
  return { executor, integrations, ledger, activity };
}

function call(overrides: Partial<SopToolCall> = {}): SopToolCall {
  return {
    workspaceId: 'ws-1',
    bookVersionId: 'v-1',
    contractId: 'tickets.get',
    args: args({ 접수번호: 'T-1' }),
    principal: { userId: 'member-1', source: null },
    connections: {
      mcp: { integrationId: MCP_ID, fromExpression: false },
      http: { integrationId: HTTP_ID, fromExpression: false },
    },
    workflows: {},
    knowledgeBase: null,
    dryRun: false,
    signal: new AbortController().signal,
    nodeExecutionId: 'ne-1',
    executionId: 'e-1',
    recursionDepth: 0,
    workflowId: 'wf-1',
    nodeId: 'n-1',
    actionKey: {
      executionId: 'e-1',
      nodeId: 'n-1',
      caseId: 'c-1',
      pendingActionId: 'p-1',
    },
    ...overrides,
  };
}

const createCall = (
  priority = 'low',
  overrides: Partial<SopToolCall> = {},
): SopToolCall =>
  call({
    contractId: 'tickets.create',
    args: args({ 제목: '배송 문의', 긴급도: priority }),
    ...overrides,
  });

function failureOf(result: SopToolResult) {
  if (result.ok) throw new Error('expected a failure');
  return { errorClass: result.errorClass, code: result.code };
}

const toolCalls = (server: FakeMcpServer) => server.received('tools/call');

describe('SopToolExecutor — MCP 바인딩', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });

  describe('읽기 계약', () => {
    it('도구를 한 번 부르고 결과를 출력으로 옮긴다', async () => {
      const server = await answer({ structuredContent: { status: 'open' } });
      const { executor, ledger } = setup(server);
      const result = await executor.call(call());
      expect(result).toMatchObject({
        ok: true,
        effect: 'read',
        dryRun: false,
        output: { 상태: 'open' },
        calls: [
          {
            purpose: 'main',
            service: 'mcp',
            operation: 'get_ticket',
            outcome: 'response',
          },
        ],
      });
      // JSON-RPC 결과에는 HTTP 상태 칸이 없다.
      expect(result.calls[0]).not.toHaveProperty('status');
      expect(result.calls[0]).not.toHaveProperty('droppedContent');
      expect(toolCalls(server)).toEqual([
        expect.objectContaining({
          name: 'get_ticket',
          arguments: { ticket_id: 'T-1' },
        }),
      ]);
      expect(ledger.start).not.toHaveBeenCalled();
    });

    it('글로 온 결과도 옮긴다', async () => {
      const json = await answer({
        content: [{ type: 'text', text: '{"status":"open"}' }],
      });
      expect(await setup(json).executor.call(call())).toMatchObject({
        output: { 상태: 'open' },
      });
      const plain = await answer({
        content: [{ type: 'text', text: '처리 중입니다' }],
      });
      expect(
        await setup(plain).executor.call(call({ contractId: 'tickets.note' })),
      ).toMatchObject({ output: { 안내: '처리 중입니다' } });
    });

    it('읽지 않은 content 는 종류와 개수만 호출 기록에 남긴다', async () => {
      const image = { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' };
      const server = await answer({
        content: [image, image, { type: 'text', text: '{"status":"open"}' }],
      });
      const result = await setup(server).executor.call(call());
      expect(result).toMatchObject({
        ok: true,
        calls: [{ outcome: 'response', droppedContent: { image: 2 } }],
      });
      expect(JSON.stringify(result)).not.toContain('aGVsbG8=');
    });

    it('응답에서 읽는 것이 없으면 결과가 무엇이든 성공이다', async () => {
      const server = await answer({
        content: [{ type: 'text', text: 'a'.repeat(102_401) }],
      });
      const result = await setup(server).executor.call(
        call({ contractId: 'tickets.touch' }),
      );
      expect(result).toMatchObject({ ok: true, output: {} });
    });

    it('결과가 크기 한도를 넘으면 자르지 않고 output_mismatch 다', async () => {
      const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      const server = await answer({
        structuredContent: { status: 'a'.repeat(102_401) },
      });
      const result = await setup(server).executor.call(call());
      expect(failureOf(result).code).toBe('SOP_TOOL_OUTPUT_MISMATCH');
      expect(JSON.stringify(warn.mock.calls)).toContain('too_large');
    });

    it.each(['tickets.get', 'tickets.mine', 'tickets.list', 'files.close'])(
      '%s 에서 다 읽고 큰 것을 안 응답과 읽다가 끊은 응답은 같은 실패다',
      async (contractId) => {
        const seen: unknown[] = [];
        for (const bytes of [OVER_RESPONSE_LIMIT, OVER_READ_LIMIT]) {
          const http = await web();
          const server = await oversized(bytes);
          const { executor, ledger } = setup(server, http);
          const result = await executor.call(call({ contractId }));
          seen.push({ ...result, calls: [], durationMs: 0 });
          expect(result.calls).toHaveLength(1);
          expect(toolCalls(server)).toHaveLength(1);
          expect(http.requests()).toEqual([]);
          expect(ledger.start).not.toHaveBeenCalled();
        }
        expect(seen[0]).toMatchObject({
          ok: false,
          code: 'SOP_TOOL_OUTPUT_MISMATCH',
        });
        expect(seen[1]).toEqual(seen[0]);
      },
      30_000,
    );

    it('읽다가 끊은 까닭은 호출 기록과 활동 로그의 코드로 남는다', async () => {
      const { executor, activity } = setup(await oversized(OVER_READ_LIMIT));
      const result = await executor.call(call());
      expect(result).not.toHaveProperty('sourceCode');
      expect(result.calls).toMatchObject([
        { outcome: 'failed', code: 'MCP_READ_LIMIT_EXCEEDED' },
      ]);
      expect(JSON.stringify(activity.logUsage.mock.calls)).toContain(
        'MCP_READ_LIMIT_EXCEEDED',
      );
    }, 30_000);

    it('도구가 에러를 알리면 rejected 이고 서버의 글은 결과와 기록에 없다', async () => {
      const logs = (['log', 'warn', 'error', 'debug'] as const).map((level) =>
        jest.spyOn(Logger.prototype, level).mockImplementation(),
      );
      const server = await answer({
        isError: true,
        content: [{ type: 'text', text: SERVER_TEXT }],
      });
      const { executor, activity } = setup(server);
      const result = await executor.call(call());
      expect(result).toMatchObject({
        ok: false,
        errorClass: 'rejected',
        sourceCode: 'MCP_TOOL_ERROR',
        calls: [{ outcome: 'failed', code: 'MCP_TOOL_ERROR' }],
      });
      const written = JSON.stringify([
        result,
        ...logs.map((log) => log.mock.calls),
        ...Object.values(activity).map((method) =>
          jest.isMockFunction(method) ? method.mock.calls : [],
        ),
      ]);
      expect(written).toContain('MCP_TOOL_ERROR');
      expect(written).not.toContain(SERVER_TEXT);
    });

    it('dry-run 이면 연결하지 않고 모의 응답을 준다', async () => {
      const server = await mcp();
      const { executor, integrations } = setup(server);
      expect(await executor.call(call({ dryRun: true }))).toMatchObject({
        ok: true,
        dryRun: true,
        output: { 상태: 'dry-run' },
        calls: [{ outcome: 'mocked', operation: 'get_ticket' }],
      });
      expect(server.messages()).toEqual([]);
      expect(integrations.getForExecution).not.toHaveBeenCalled();
    });
  });

  describe('소유자 확인', () => {
    it.each([
      ['member-1', { ok: true, output: { 상태: 'open' } }, 'matched'],
      ['member-2', { ok: false, code: 'SOP_TOOL_NOT_FOUND' }, 'mismatched'],
    ])(
      '응답의 소유자가 %s 일 때 결과를 가른다',
      async (member, expected, owner) => {
        const server = await answer({
          structuredContent: { status: 'open', member },
        });
        expect(
          await setup(server).executor.call(
            call({ contractId: 'tickets.mine' }),
          ),
        ).toMatchObject({ ...expected, owner: { result: owner } });
      },
    );

    it.each(['tickets.mine', 'tickets.list'])(
      '%s 에서 도구가 에러를 알리면 없는 대상과 같다',
      async (contractId) => {
        const server = await answer({ isError: true });
        const { executor, activity } = setup(server);
        const result = await executor.call(call({ contractId }));
        expect(result).toMatchObject({
          ok: false,
          errorClass: 'not_found',
          code: 'SOP_TOOL_NOT_FOUND',
          owner: { method: 'path', result: null },
          // 원인은 호출 기록과 활동 로그로 본다.
          calls: [{ outcome: 'failed', code: 'MCP_TOOL_ERROR' }],
        });
        expect(result).not.toHaveProperty('sourceCode');
        expect(JSON.stringify(activity.logUsage.mock.calls)).toContain(
          'MCP_TOOL_ERROR',
        );
      },
    );

    it('조회로 확인하면 주 호출을 보낸다', async () => {
      const http = await web();
      const server = await answer({
        structuredContent: { status: 'open', member: 'member-1' },
      });
      const { executor } = setup(server, http);
      expect(
        await executor.call(call({ contractId: 'files.get' })),
      ).toMatchObject({
        ok: true,
        owner: { method: 'check', result: 'matched' },
        calls: [
          { purpose: 'owner_check', service: 'mcp', outcome: 'response' },
          { purpose: 'main', service: 'http', outcome: 'response' },
        ],
      });
      expect(http.requests()).toHaveLength(1);
    });

    it('조회 도구가 에러를 알리면 not_found 이고 주 호출을 보내지 않는다', async () => {
      const http = await web();
      const server = await answer({ isError: true });
      const { executor, ledger } = setup(server, http);
      expect(
        await executor.call(call({ contractId: 'files.close' })),
      ).toMatchObject({
        ok: false,
        code: 'SOP_TOOL_NOT_FOUND',
        owner: { result: null },
        calls: [{ purpose: 'owner_check', code: 'MCP_TOOL_ERROR' }],
      });
      expect(http.requests()).toEqual([]);
      expect(ledger.start).not.toHaveBeenCalled();
    });

    describe('dry-run 에서 모의로 끝난 조회', () => {
      it.each(['files.close', 'files.search'])(
        '주 호출(%s)도 모의면 확인하지 못한 채 이어 간다',
        async (contractId) => {
          const http = await web();
          const server = await mcp();
          expect(
            await setup(server, http).executor.call(
              call({ contractId, dryRun: true }),
            ),
          ).toMatchObject({
            ok: true,
            dryRun: true,
            owner: { method: 'check', result: null },
            calls: [
              { purpose: 'owner_check', outcome: 'mocked' },
              { purpose: 'main', outcome: 'mocked' },
            ],
          });
          expect([http.requests(), server.messages()]).toEqual([[], []]);
        },
      );

      it('주 호출이 실제로 나갈 조회면 보내지 않고 not_found 다', async () => {
        const http = await web();
        const server = await mcp();
        expect(
          await setup(server, http).executor.call(
            call({ contractId: 'files.get', dryRun: true }),
          ),
        ).toMatchObject({
          ok: false,
          code: 'SOP_TOOL_NOT_FOUND',
          owner: { method: 'check', result: null },
          calls: [{ purpose: 'owner_check', outcome: 'mocked' }],
        });
        expect(http.requests()).toEqual([]);
      });
    });
  });

  describe('쓰기 계약', () => {
    it('한 번 부르고 도구 이름으로 호출 기록을 남긴다', async () => {
      const server = await mcp();
      const { executor, ledger } = setup(server);
      expect(await executor.call(createCall())).toMatchObject({
        ok: true,
        effect: 'create',
      });
      expect(toolCalls(server)).toEqual([
        expect.objectContaining({
          name: 'create_ticket',
          arguments: { title: '배송 문의', priority: 'low' },
        }),
      ]);
      expect(ledger.start).toHaveBeenCalledWith(
        expect.objectContaining({ service: 'mcp', operation: 'create_ticket' }),
      );
      expect(ledger.finish).toHaveBeenCalledWith('l-1', 'succeeded', {
        output: {},
      });
    });

    it.each([false, true])(
      '사본에 맞지 않는 인자면 연결하지 않고 invalid_input 이다(dry-run %s)',
      async (dryRun) => {
        const server = await mcp();
        const { executor, ledger } = setup(server);
        expect(
          failureOf(await executor.call(createCall('urgent', { dryRun }))),
        ).toEqual({
          errorClass: 'invalid_input',
          code: 'SOP_TOOL_INVALID_INPUT',
        });
        expect(server.messages()).toEqual([]);
        if (!dryRun) {
          expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
            errorCode: 'SOP_TOOL_INVALID_INPUT',
          });
        }
      },
    );

    it.each<[string, FakeMcpScript, string, string]>([
      [
        '도구가 없으면',
        { tools: [] },
        'SOP_TOOL_BINDING_INVALID',
        'MCP_UNKNOWN_TOOL',
      ],
      [
        '서버가 필수 인자를 더했으면',
        {
          tools: [
            {
              name: 'create_ticket',
              inputSchema: {
                ...CREATE_SCHEMA,
                required: ['title', 'priority', 'assignee'],
              },
            },
          ],
        },
        'SOP_TOOL_BINDING_INVALID',
        'MCP_TOOL_CHANGED',
      ],
      [
        '연결하지 못하면',
        { respond: () => ({ status: 503 }) },
        'SOP_TOOL_UNAVAILABLE',
        'MCP_CONNECT_FAILED',
      ],
      [
        '자격 증명을 거절당하면',
        { respond: () => ({ status: 401 }) },
        'SOP_TOOL_AUTH_FAILED',
        'MCP_AUTH_FAILED',
      ],
    ])(
      '%s 도구를 부르지 않고 다시 부를 수 있게 둔다',
      async (_label, script, code, sourceCode) => {
        const server = await mcp(script);
        const { executor, ledger } = setup(server);
        expect(await executor.call(createCall())).toMatchObject({
          ok: false,
          code,
          sourceCode,
        });
        expect(toolCalls(server)).toEqual([]);
        expect(ledger.finish).toHaveBeenCalledWith('l-1', 'not_executed', {
          errorCode: code,
        });
      },
    );

    it.each<[string, FakeMcpReply, string]>([
      ['isError', { result: { isError: true, content: [] } }, 'unknown'],
      ['5xx', { status: 500 }, 'unknown'],
      [
        '모르는 JSON-RPC 에러',
        { error: { code: -32000, message: SERVER_TEXT } },
        'unknown',
      ],
      ['끊김', 'drop', 'unknown'],
      ['4xx', { status: 422 }, 'not_executed'],
      ['끝난 세션', { status: 404 }, 'not_executed'],
      [
        '인자 오류(-32602)',
        { error: { code: -32602, message: SERVER_TEXT } },
        'not_executed',
      ],
    ])(
      '부른 뒤의 %s 는 다시 부르지 않고 기록을 나눈다',
      async (_label, reply, state) => {
        const server = await mcp({ respond: onCall(reply) });
        const { executor, ledger } = setup(server);
        const result = await executor.call(createCall());
        expect(failureOf(result).errorClass === 'unknown_outcome').toBe(
          state === 'unknown',
        );
        expect(JSON.stringify(result)).not.toContain(SERVER_TEXT);
        expect(toolCalls(server)).toHaveLength(1);
        expect(ledger.finish).toHaveBeenCalledWith(
          'l-1',
          state,
          expect.anything(),
        );
      },
    );

    it('결과를 읽다가 끊으면 다시 부르지 않고 unknown_outcome 이다', async () => {
      const server = await mcp({
        respond: (message) =>
          message.method === 'tools/call'
            ? floodReply(message, { content: [], note: FLOOD }, OVER_READ_LIMIT)
            : undefined,
      });
      const { executor, ledger } = setup(server);
      expect(failureOf(await executor.call(createCall())).errorClass).toBe(
        'unknown_outcome',
      );
      expect(toolCalls(server)).toHaveLength(1);
      expect(ledger.finish).toHaveBeenCalledWith(
        'l-1',
        'unknown',
        expect.anything(),
      );
    }, 30_000);

    it.each([
      [422, 'rejected', 'not_executed'],
      [500, 'unknown_outcome', 'unknown'],
    ])(
      '본문이 읽기 한도를 넘은 HTTP %i 는 상태 코드로 나눈다',
      async (status, errorClass, state) => {
        const server = await mcp({
          respond: onCall(floodErrorReply(status, OVER_READ_LIMIT)),
        });
        const { executor, ledger } = setup(server);
        expect(failureOf(await executor.call(createCall())).errorClass).toBe(
          errorClass,
        );
        expect(ledger.finish).toHaveBeenCalledWith(
          'l-1',
          state,
          expect.anything(),
        );
      },
      30_000,
    );

    it('부른 뒤 시한이 지나면 unknown_outcome 이고 연결 중에 지나면 다시 부를 수 있다', async () => {
      for (const [stage, errorClass, state] of [
        ['tools/call', 'unknown_outcome', 'unknown'],
        ['initialize', 'unavailable', 'not_executed'],
      ] as const) {
        const controller = new AbortController();
        const server = await mcp({
          respond: ({ method }) => {
            if (method !== stage) return undefined;
            setImmediate(() =>
              controller.abort(new DOMException('deadline', 'TimeoutError')),
            );
            return 'silent';
          },
        });
        const { executor, ledger } = setup(server);
        const result = await executor.call(
          createCall('low', { signal: controller.signal }),
        );
        expect(failureOf(result).errorClass).toBe(errorClass);
        expect(ledger.finish).toHaveBeenCalledWith(
          'l-1',
          state,
          expect.anything(),
        );
      }
    });
  });
});
