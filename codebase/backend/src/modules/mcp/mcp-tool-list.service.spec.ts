import { Logger } from '@nestjs/common';

import { setEnvForEach } from '../../shared/testing/env';
import {
  type FakeMcpReply,
  type FakeMcpScript,
  type FakeMcpServer,
  type FakeMcpTool,
  FLOOD,
  floodReply,
  startFakeMcpServer,
  waitForNoConnections,
  waitForTransfers,
} from './__test-utils__/fake-mcp-server';
import { McpClientService, type McpRequestOptions } from './mcp-client.service';
import { MCP_CALL_TIMEOUT_MS, MCP_LIST_TIMEOUT_MS } from './mcp-limits';
import {
  MCP_MAX_LISTED_TOOLS,
  McpToolListService,
} from './mcp-tool-list.service';

setEnvForEach({ ALLOW_PRIVATE_HOST_TARGETS: 'true' });

const MB = 1024 * 1024;
const SERVER_TEXT = 'internal host db-7 refused hong@example.com';
const servers: FakeMcpServer[] = [];
/** 이번 시험이 연 세션의 `close`. */
let opened: jest.SpyInstance[];
let warn: jest.SpyInstance;

beforeEach(() => {
  opened = [];
  warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
});

afterEach(async () => {
  jest.restoreAllMocks();
  for (const server of servers.splice(0)) await server.close();
});

async function start(script: FakeMcpScript = {}): Promise<FakeMcpServer> {
  const server = await startFakeMcpServer(script);
  servers.push(server);
  return server;
}

function setup(settings: Record<string, unknown> = {}) {
  const values: Record<string, unknown> = {
    'mcp.allowInsecureUrl': true,
    ...settings,
  };
  const client = new McpClientService({
    get: (key: string) => values[key],
  } as unknown as ConstructorParameters<typeof McpClientService>[0]);
  // 끝난 세션의 소켓은 fetch 의 유휴 연결로 잠시 남는다. 그래서 세션을 닫았는지를 본다.
  const connect = client.connect.bind(client);
  jest.spyOn(client, 'connect').mockImplementation(async (...args) => {
    const session = await connect(...args);
    opened.push(jest.spyOn(session, 'close'));
    return session;
  });
  return new McpToolListService(client);
}

const on =
  (method: string, reply: FakeMcpReply): FakeMcpScript['respond'] =>
  (message) =>
    message.method === method ? reply : undefined;

const toolsNamed = (prefix: string, count: number): FakeMcpTool[] =>
  Array.from({ length: count }, (_, index) => ({ name: `${prefix}-${index}` }));

describe('McpToolListService', () => {
  it('저장된 자격 증명으로 연결해 목록을 읽고 도구를 부르지 않은 채 연결을 닫는다', async () => {
    const server = await start({
      tools: [
        {
          name: 'create_ticket',
          title: '티켓 만들기',
          description: '접수한다',
          inputSchema: {
            type: 'object',
            properties: { title: { type: 'string' } },
          },
          outputSchema: { type: 'object' },
          annotations: { readOnlyHint: true },
        },
        { name: 'bare' },
      ],
    });
    const result = await setup().list('bearer_token', {
      url: server.url,
      token: 'secret-token',
    });
    // 바인딩에 쓰는 키만 싣는다. 서버가 알리지 않은 `title` · `description` 은 키도 없다.
    expect(result).toEqual({
      ok: true,
      items: [
        {
          name: 'create_ticket',
          title: '티켓 만들기',
          description: '접수한다',
          inputSchema: {
            type: 'object',
            properties: { title: { type: 'string' } },
          },
        },
        { name: 'bare', inputSchema: { type: 'object' } },
      ],
      truncated: false,
    });
    expect(server.messages()[0].headers.authorization).toBe(
      'Bearer secret-token',
    );
    expect(server.received('tools/call')).toEqual([]);
    expect(opened).toHaveLength(1);
    expect(opened[0]).toHaveBeenCalledTimes(1);
  });

  describe('여러 쪽', () => {
    it('nextCursor 를 따라 이어 읽는다', async () => {
      const server = await start({
        pages: [[{ name: 'a' }], [{ name: 'b' }], [{ name: 'c' }]],
      });
      const result = await setup().list('none', { url: server.url });
      expect(result).toMatchObject({
        items: [{ name: 'a' }, { name: 'b' }, { name: 'c' }],
        truncated: false,
      });
    });

    it('도구 500개에서 멈추고 더 있으면 알린다', async () => {
      const exact = await start({ tools: toolsNamed('t', 500) });
      expect(await setup().list('none', { url: exact.url })).toMatchObject({
        truncated: false,
      });

      const more = await start({
        pages: [toolsNamed('a', 300), toolsNamed('b', 300), toolsNamed('c', 1)],
      });
      const result = await setup().list('none', { url: more.url });
      if (!result.ok) throw new Error(result.code);
      expect(result.items).toHaveLength(MCP_MAX_LISTED_TOOLS);
      expect(result.items.at(-1)?.name).toBe('b-199');
      expect(result.truncated).toBe(true);
      // 한도를 채우면 다음 쪽을 부르지 않는다.
      expect(more.received('tools/list')).toHaveLength(2);
    });

    it('한도와 같은 개수에서 다음 쪽이 남아 있으면 알린다', async () => {
      const server = await start({
        pages: [toolsNamed('a', 500), toolsNamed('b', 1)],
      });
      expect(await setup().list('none', { url: server.url })).toMatchObject({
        truncated: true,
      });
    });

    it('20쪽에서 멈추고 더 있으면 알린다', async () => {
      const server = await start({
        pages: Array.from({ length: 21 }, (_, page) => [{ name: `p${page}` }]),
      });
      const result = await setup().list('none', { url: server.url });
      if (!result.ok) throw new Error(result.code);
      expect(result.items).toHaveLength(20);
      expect(result.truncated).toBe(true);
    });

    // 쪽마다 한도(5MB) 안이어도 스무 쪽을 다 받으면 100MB 가 된다.
    it('받은 쪽의 합이 읽기 한도를 넘으면 넘긴 쪽을 버리고 멈춘다', async () => {
      const server = await start({
        pages: Array.from({ length: 5 }, (_, page) => [
          { name: `p${page}`, description: 'x'.repeat(2 * MB) },
        ]),
      });
      const result = await setup().list('none', { url: server.url });
      if (!result.ok) throw new Error(result.code);
      expect(result.items.map(({ name }) => name)).toEqual(['p0', 'p1']);
      expect(result.truncated).toBe(true);
      expect(server.received('tools/list')).toHaveLength(3);
    });
  });

  describe('실패', () => {
    it.each([
      [
        '연결 401',
        on('initialize', { status: 401, body: SERVER_TEXT }),
        'MCP_AUTH_FAILED',
      ],
      [
        '연결 500',
        on('initialize', { status: 500, body: SERVER_TEXT }),
        'MCP_CONNECT_FAILED',
      ],
      [
        '목록 403',
        on('tools/list', { status: 403, body: SERVER_TEXT }),
        'MCP_AUTH_FAILED',
      ],
      [
        '목록 500',
        on('tools/list', { status: 500, body: SERVER_TEXT }),
        'MCP_LIST_FAILED',
      ],
      [
        '목록 JSON-RPC 에러',
        on('tools/list', { error: { code: -32603, message: SERVER_TEXT } }),
        'MCP_LIST_FAILED',
      ],
      [
        '형식이 틀린 목록',
        on('tools/list', { result: { tools: [{ name: 1 }] } }),
        'MCP_LIST_FAILED',
      ],
    ])('%s', async (name, respond, code) => {
      const server = await start({ respond });
      const result = await setup().list('none', { url: server.url });
      expect(result).toEqual({
        ok: false,
        code,
        message: expect.any(String) as string,
      });
      // 서버가 돌려준 글은 응답에도 서버 로그에도 없다.
      const visible = JSON.stringify([result, warn.mock.calls]);
      expect(visible).not.toContain('db-7');
      expect(visible).not.toContain(server.url);
      for (const close of opened) expect(close).toHaveBeenCalledTimes(1);
      expect(opened).toHaveLength(name.startsWith('연결') ? 0 : 1);
    });

    it.each(['initialize', 'tools/list'])(
      '%s 의 30MB 응답은 MCP_READ_LIMIT_EXCEEDED 다',
      async (method) => {
        const server = await start({
          respond: (message) =>
            message.method === method
              ? floodReply(message, { tools: [], note: FLOOD }, 30 * MB)
              : undefined,
        });
        const result = await setup().list('none', { url: server.url });
        expect(result).toEqual({
          ok: false,
          code: 'MCP_READ_LIMIT_EXCEEDED',
          message: expect.any(String) as string,
        });
        const [transfer] = await waitForTransfers(server);
        expect(transfer.state).toBe('cut');
        for (const close of opened) expect(close).toHaveBeenCalledTimes(1);
      },
      30_000,
    );

    it('두 번째 쪽에서 실패하면 앞 쪽만 돌려주지 않는다', async () => {
      const server = await start({
        pages: [[{ name: 'a' }], [{ name: 'b' }]],
        respond: ({ method, params }) =>
          method === 'tools/list' && params.cursor === '1'
            ? { status: 500 }
            : undefined,
      });
      expect(await setup().list('none', { url: server.url })).toMatchObject({
        ok: false,
        code: 'MCP_LIST_FAILED',
      });
    });

    it('답하지 않는 서버에는 연결 한도까지만 기다린다', async () => {
      const server = await start({ respond: () => 'silent' });
      const result = await setup({ 'mcp.connectTimeoutMs': 100 }).list('none', {
        url: server.url,
      });
      expect(result).toMatchObject({ ok: false, code: 'MCP_TIMEOUT' });
      expect(await waitForNoConnections(server)).toBe(0);
    });

    it('쪽마다 한도 안에 답해도 전체 한도에서 끊고 세션을 닫는다', async () => {
      jest.useFakeTimers();
      try {
        const close = jest.fn().mockResolvedValue(undefined);
        let pages = 0;
        // 쪽 하나에 9초씩 걸리는 서버. 쪽 한도(10초)에는 걸리지 않는다.
        const listToolsPage = jest.fn(
          (_params: unknown, { signal }: McpRequestOptions) =>
            new Promise((resolve, reject) => {
              const timer = setTimeout(
                () => resolve({ tools: [], nextCursor: String(++pages) }),
                MCP_LIST_TIMEOUT_MS - 1_000,
              );
              signal?.addEventListener('abort', () => {
                clearTimeout(timer);
                reject(signal.reason as Error);
              });
            }),
        );
        const client = {
          connect: jest.fn().mockResolvedValue({ listToolsPage, close }),
        };
        const pending = new McpToolListService(client as never).list('none', {
          url: 'https://mcp.example.com',
        });
        await jest.advanceTimersByTimeAsync(MCP_CALL_TIMEOUT_MS - 1);
        expect(close).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(await pending).toMatchObject({ ok: false, code: 'MCP_TIMEOUT' });
        expect(listToolsPage).toHaveBeenCalledTimes(4);
        expect(close).toHaveBeenCalledTimes(1);
      } finally {
        jest.useRealTimers();
      }
    });

    it.each([
      ['주소가 없다', 'none', {}],
      ['토큰이 없다', 'bearer_token', { url: 'https://mcp.example.com' }],
      ['모르는 인증 유형', 'oauth2', { url: 'https://mcp.example.com' }],
    ])(
      '저장된 값이 모자라면 연결하지 않는다: %s',
      async (_name, auth, creds) => {
        expect(await setup().list(auth, creds)).toMatchObject({
          ok: false,
          code: 'MCP_AUTH_FAILED',
        });
      },
    );

    it('쓸 수 없는 주소는 연결하기 전에 거절한다', async () => {
      const server = await start();
      expect(
        await setup({ 'mcp.allowInsecureUrl': false }).list('none', {
          url: server.url,
        }),
      ).toMatchObject({ ok: false, code: 'MCP_HTTPS_REQUIRED' });
      expect(server.messages()).toEqual([]);
    });
  });
});
