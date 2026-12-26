import { gzipSync } from 'node:zlib';
import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import {
  FLOOD,
  type FakeMcpReply,
  type FakeMcpScript,
  type FakeMcpServer,
  type ReceivedMcpMessage,
  floodErrorReply,
  floodReply,
  startFakeMcpServer,
  waitForTransfers,
} from './__test-utils__/fake-mcp-server';
import { McpClientService, type McpSession } from './mcp-client.service';
import { limitReads } from './mcp-read-limit';

/**
 * 응답을 읽는 단계의 한도([CLE-INT-MCP-CONN] 「응답 읽기 한도」)를 실제 SDK 와 loopback 가짜 서버로 본다(NERV Task
 * `CLE-T-D5AEF6`). 가짜 서버는 받는 쪽이 읽는 만큼만 보내므로 보낸 바이트로 어디서 읽기를 멈췄는지 안다.
 */

const MB = 1024 * 1024;
/** `MCP_MAX_READ_BYTES` 의 기본값. */
const READ_LIMIT = 5 * MB;
const FLOOD_BYTES = 30 * MB;
/** 읽기를 멈춘 뒤에도 소켓 버퍼만큼은 더 나간다. */
const SOCKET_SLACK = 10 * MB;
const EXCEEDED = { code: 'MCP_READ_LIMIT_EXCEEDED' };

const CAPABILITIES = { tools: {}, resources: {}, prompts: {} };
const OPTIONS = { timeoutMs: 20_000 };

/** 읽기 요청마다의 정상 결과. {@link FLOOD} 자리가 커진다. */
const RESULTS: Record<string, Record<string, unknown>> = {
  initialize: {
    protocolVersion: '2025-06-18',
    capabilities: CAPABILITIES,
    serverInfo: { name: FLOOD, version: '1.0.0' },
  },
  'tools/list': {
    tools: [
      { name: 'echo', description: FLOOD, inputSchema: { type: 'object' } },
    ],
  },
  'tools/call': { content: [{ type: 'text', text: FLOOD }] },
  'resources/list': { resources: [{ uri: 'a://1', name: FLOOD }] },
  'resources/read': { contents: [{ uri: 'a://1', text: FLOOD }] },
  'prompts/list': { prompts: [{ name: 'p', description: FLOOD }] },
  'prompts/get': {
    messages: [{ role: 'user', content: { type: 'text', text: FLOOD } }],
  },
};

const REQUESTS: Array<
  [string, string, (session: McpSession) => Promise<unknown>]
> = [
  ['listTools', 'tools/list', (s) => s.listTools()],
  ['listToolsPage', 'tools/list', (s) => s.listToolsPage({}, OPTIONS)],
  ['callTool', 'tools/call', (s) => s.callTool({ name: 'echo' })],
  ['invokeTool', 'tools/call', (s) => s.invokeTool({ name: 'echo' }, OPTIONS)],
  ['listResources', 'resources/list', (s) => s.listResources()],
  ['readResource', 'resources/read', (s) => s.readResource({ uri: 'a://1' })],
  ['listPrompts', 'prompts/list', (s) => s.listPrompts()],
  ['getPrompt', 'prompts/get', (s) => s.getPrompt({ name: 'p' })],
];

const closers: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const close of closers.splice(0).reverse()) await close();
});

async function start(script: FakeMcpScript = {}): Promise<FakeMcpServer> {
  const server = await startFakeMcpServer({
    tools: [{ name: 'echo' }],
    ...script,
    respond: (message) =>
      script.respond?.(message) ??
      (message.method === 'initialize'
        ? {
            result: {
              protocolVersion: message.params.protocolVersion,
              capabilities: CAPABILITIES,
              serverInfo: { name: 'fake-mcp', version: '1.0.0' },
            },
          }
        : undefined),
  });
  closers.push(() => server.close());
  return server;
}

async function connectTo(server: FakeMcpServer): Promise<McpSession> {
  const service = new McpClientService({
    get: (key: string) => key === 'mcp.allowInsecureUrl' || undefined,
  } as never);
  const session = await service.connect({ url: server.url, authType: 'none' });
  closers.push(() => session.close());
  return session;
}

/** `method` 의 첫 요청에만 `bytes` 만큼 큰 결과를 준다. 그다음부터는 기본 답이다. */
function floodOnce(
  method: string,
  bytes: number,
  options?: Parameters<typeof floodReply>[3],
): (message: ReceivedMcpMessage) => FakeMcpReply | undefined {
  let sent = false;
  return (message) => {
    if (message.method !== method || sent) return undefined;
    sent = true;
    return floodReply(message, RESULTS[method], bytes, options);
  };
}

const caught = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => 'resolved',
    (err: unknown) => err,
  );

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('MCP 응답 읽기 한도', () => {
  describe.each(['json', 'sse'] as const)('%s 응답', (format) => {
    it('30MB initialize 응답은 한도에서 끊고 연결을 닫는다', async () => {
      const server = await start({
        respond: floodOnce('initialize', FLOOD_BYTES, { format }),
      });
      expect(await caught(connectTo(server))).toMatchObject(EXCEEDED);
      const [transfer] = await waitForTransfers(server);
      expect(transfer.state).toBe('cut');
      expect(transfer.sentBytes).toBeGreaterThan(READ_LIMIT);
      expect(transfer.sentBytes).toBeLessThan(READ_LIMIT + SOCKET_SLACK);
      // MCP 규격은 initialize 요청의 취소 통지를 금지한다.
      expect(server.received('notifications/cancelled')).toEqual([]);
    }, 30_000);

    it.each(REQUESTS)(
      '%s 의 30MB 응답은 한도에서 끊고 세션은 남긴다',
      async (_name, method, request) => {
        const server = await start({
          respond: floodOnce(method, FLOOD_BYTES, { format }),
        });
        const session = await connectTo(server);
        expect(await caught(request(session))).toMatchObject(EXCEEDED);
        const [transfer] = await waitForTransfers(server);
        expect(transfer).toMatchObject({ method, state: 'cut' });
        expect(transfer.sentBytes).toBeGreaterThan(READ_LIMIT);
        expect(transfer.sentBytes).toBeLessThan(READ_LIMIT + SOCKET_SLACK);
        await expect(
          session.invokeTool({ name: 'echo' }, OPTIONS),
        ).resolves.toEqual({ content: [{ type: 'text', text: 'ok' }] });
      },
      30_000,
    );

    it('한도 안의 응답은 MCP_MAX_RESPONSE_BYTES 보다 커도 그대로 준다', async () => {
      const server = await start({
        respond: floodOnce('tools/call', 4 * MB, { format }),
      });
      const session = await connectTo(server);
      const { content } = await session.invokeTool({ name: 'echo' }, OPTIONS);
      expect((content[0].text as string).length).toBe(4 * MB);
      expect(await waitForTransfers(server)).toMatchObject([
        { state: 'finished' },
      ]);
    }, 30_000);

    it('함께 보낸 다른 요청은 끝까지 간다', async () => {
      let release = () => {};
      const released = new Promise<void>((resolve) => (release = resolve));
      const server = await start({
        respond: (message) => {
          if (message.method !== 'tools/call') return undefined;
          if (message.params.name === 'big') {
            return floodReply(message, RESULTS['tools/call'], FLOOD_BYTES, {
              format,
            });
          }
          const body = JSON.stringify({
            jsonrpc: '2.0',
            id: message.id,
            result: { content: [{ type: 'text', text: 'small' }] },
          });
          return {
            headers: { 'content-type': 'application/json' },
            chunks: (async function* () {
              yield body.slice(0, 10);
              await released;
              yield body.slice(10);
            })(),
          };
        },
      });
      const session = await connectTo(server);
      const small = session.callTool({ name: 'small' });
      expect(await caught(session.callTool({ name: 'big' }))).toMatchObject(
        EXCEEDED,
      );
      release();
      await expect(small).resolves.toMatchObject({
        content: [{ text: 'small' }],
      });
    }, 30_000);
  });

  it('압축을 푼 크기로 센다', async () => {
    const server = await start({
      respond: (message) =>
        message.method === 'tools/call'
          ? {
              headers: {
                'content-type': 'application/json',
                'content-encoding': 'gzip',
              },
              chunks: [
                gzipSync(
                  JSON.stringify({
                    jsonrpc: '2.0',
                    id: message.id,
                    result: {
                      content: [
                        { type: 'text', text: 'x'.repeat(FLOOD_BYTES) },
                      ],
                    },
                  }),
                ),
              ],
            }
          : undefined,
    });
    const session = await connectTo(server);
    expect(
      await caught(session.invokeTool({ name: 'echo' }, OPTIONS)),
    ).toMatchObject(EXCEEDED);
    expect(server.transfers()[0].sentBytes).toBeLessThan(MB);
  }, 30_000);

  it.each<[string, number, FakeMcpReply]>([
    ['글', 401, floodErrorReply(401, FLOOD_BYTES)],
    ['글', 404, floodErrorReply(404, FLOOD_BYTES)],
    ['글', 500, floodErrorReply(500, FLOOD_BYTES)],
    // SDK 는 2xx 가 아니면 형식을 보지 않고 본문을 한꺼번에 읽는다. 메시지마다 세면 총량에 한도가 없다.
    [
      '메시지 여러 개로 나뉜 SSE',
      500,
      {
        status: 500,
        headers: { 'content-type': 'text/event-stream' },
        chunks: Array.from(
          { length: FLOOD_BYTES / MB },
          () => `data: ${'x'.repeat(MB)}\n\n`,
        ),
      },
    ],
  ])(
    '본문이 30MB %s 인 HTTP %i 는 상태 코드의 실패다',
    async (_name, status, reply) => {
      const server = await start({
        respond: ({ method }) => (method === 'tools/call' ? reply : undefined),
      });
      const session = await connectTo(server);
      const err = await caught(session.invokeTool({ name: 'echo' }, OPTIONS));
      expect(err).toBeInstanceOf(StreamableHTTPError);
      expect(err).toMatchObject({ code: status });
      const [transfer] = await waitForTransfers(server);
      expect(transfer.state).toBe('cut');
      expect(transfer.sentBytes).toBeLessThan(READ_LIMIT + SOCKET_SLACK);
    },
    30_000,
  );

  describe('SSE 스트림', () => {
    it('메시지마다 센다. 한 스트림에서 받은 합이 한도를 넘어도 끊지 않는다', async () => {
      const notice = `data: ${JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/message',
        params: { level: 'info', data: 'x'.repeat(2 * MB) },
      })}\r\n\r\n`;
      const server = await start({
        respond: floodOnce('tools/call', 2 * MB, {
          format: 'sse',
          before: notice.repeat(6),
        }),
      });
      const session = await connectTo(server);
      const { content } = await session.invokeTool({ name: 'echo' }, OPTIONS);
      expect((content[0].text as string).length).toBe(2 * MB);
    }, 30_000);

    it('이어 받기를 알린 스트림도 한도에서 끊으면 다시 열지 않는다', async () => {
      const server = await start({
        respond: floodOnce('tools/call', FLOOD_BYTES, {
          format: 'sse',
          before: 'id: 7\nretry: 10\ndata:\n\n',
        }),
      });
      const session = await connectTo(server);
      expect(
        await caught(session.invokeTool({ name: 'echo' }, OPTIONS)),
      ).toMatchObject(EXCEEDED);
      await pause(200);
      expect(
        server.gets().filter((headers) => headers['last-event-id'] === '7'),
      ).toEqual([]);
    }, 30_000);

    it('알림 스트림이 넘으면 그 스트림만 끊고 다시 열지 않는다', async () => {
      const server = await start({
        respondToGet: () => ({
          headers: { 'content-type': 'text/event-stream' },
          chunks: (function* () {
            yield 'retry: 10\n\n';
            yield 'data: ';
            for (let sent = 0; sent < FLOOD_BYTES; sent += MB) {
              yield 'x'.repeat(MB);
            }
            yield '\n\n';
          })(),
        }),
      });
      const session = await connectTo(server);
      while (server.transfers().length === 0) await pause(5);
      const [transfer] = await waitForTransfers(server);
      expect(transfer).toMatchObject({ method: 'GET', state: 'cut' });
      await pause(200);
      expect(server.gets()).toHaveLength(1);
      await expect(
        session.invokeTool({ name: 'echo' }, OPTIONS),
      ).resolves.toMatchObject({ content: [{ text: 'ok' }] });
    }, 30_000);
  });

  it('상태 코드 · 헤더 · 주소는 받은 그대로 넘긴다', async () => {
    const server = await start({
      respondToGet: () => ({
        status: 404,
        headers: { 'content-type': 'text/plain', 'x-trace': 'abc' },
        body: 'missing',
      }),
    });
    const response = await limitReads(fetch)(server.url, { method: 'GET' });
    expect(response).toMatchObject({ status: 404, url: server.url });
    expect(response.headers.get('x-trace')).toBe('abc');
    await expect(response.text()).resolves.toBe('missing');
  });

  describe('SSE 메시지의 크기', () => {
    /** 조각을 그대로 흘려보내고 받은 바이트 수나 오류를 돌려준다. */
    async function receive(chunks: string[]): Promise<unknown> {
      const encoder = new TextEncoder();
      const source = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
          controller.close();
        },
      });
      const response = await limitReads(() =>
        Promise.resolve(
          new Response(source, {
            headers: { 'content-type': 'text/event-stream; charset=utf-8' },
          }),
        ),
      )('http://mcp.test');
      return response.arrayBuffer().then(
        (body) => body.byteLength,
        (err: unknown) => err,
      );
    }
    const sizeOf = (chunks: string[]) => chunks.join('').length;
    /** `data:` 한 줄. 줄 끝은 붙이지 않는다. */
    const line = (bytes: number) => `data: ${'x'.repeat(bytes - 6)}`;

    describe.each<[string, string[]]>([
      ['LF', ['\n']],
      ['CR', ['\r']],
      ['CRLF', ['\r\n']],
      ['조각이 나뉜 CRLF', ['\r', '\n']],
    ])('줄 끝이 %s 일 때', (_name, eol) => {
      it('여러 줄에 걸친 메시지는 줄을 모두 더한다', async () => {
        const chunks = Array.from({ length: 6 }, () => [line(MB), ...eol]);
        expect(await receive([...chunks.flat(), ...eol])).toMatchObject(
          EXCEEDED,
        );
      });

      it('빈 줄로 나뉜 메시지는 더하지 않는다', async () => {
        const chunks = Array.from({ length: 6 }, () => [
          line(MB),
          ...eol,
          line(MB),
          ...eol,
          ...eol,
        ]).flat();
        expect(await receive(chunks)).toBe(sizeOf(chunks));
      });
    });

    it('한도와 같은 크기까지 받는다', async () => {
      const fits = [line(READ_LIMIT - 2), '\n\n'];
      expect(await receive(fits)).toBe(READ_LIMIT);
      expect(await receive([line(READ_LIMIT - 1), '\n\n'])).toMatchObject(
        EXCEEDED,
      );
    });
  });
});
