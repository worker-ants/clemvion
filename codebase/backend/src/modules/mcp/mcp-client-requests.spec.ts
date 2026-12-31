import { TimeoutError } from '../../common/utils/with-timeout';
import {
  type FakeMcpScript,
  type FakeMcpServer,
  startFakeMcpServer,
  waitForNoConnections,
} from './__test-utils__/fake-mcp-server';
import { McpClientService } from './mcp-client.service';

/**
 * 연결 · 목록 · 도구 호출이 한도와 호출자 신호를 따르는지 실제 SDK 와 loopback 가짜 서버로 본다(NERV Task `CLE-T-BR5WZN`).
 *
 * `mcp-client.service.spec.ts` 는 SDK 를 가짜로 바꾼다. 가짜 transport 는 `requestInit.signal` 을 듣지만 실제 SDK 는 그
 * 값을 자기 신호로 덮어써서, 응답 없는 서버에 연결 한도가 걸리지 않는 결함이 거기서는 보이지 않았다.
 */
describe('McpClientService against a real server', () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of closers.splice(0)) await close();
  });

  async function start(script?: FakeMcpScript): Promise<FakeMcpServer> {
    const server = await startFakeMcpServer(script);
    closers.push(() => server.close());
    return server;
  }

  function client(config: Record<string, unknown> = {}): McpClientService {
    const values: Record<string, unknown> = {
      'mcp.allowInsecureUrl': true,
      ...config,
    };
    return new McpClientService({
      get: (key: string) => values[key],
    } as never);
  }

  const caught = (promise: Promise<unknown>): Promise<unknown> =>
    promise.then(
      () => 'resolved',
      (err: unknown) => err,
    );

  const silentOn = (method: string): FakeMcpScript => ({
    tools: [{ name: 'echo' }],
    respond: (message) => (message.method === method ? 'silent' : undefined),
  });

  describe('connect', () => {
    const CONNECT_TIMEOUT_MS = 80;

    /**
     * 서버가 `method` 를 받은 뒤에만 연결 한도의 시간을 흘린다. 실제 시간으로 재면 느린 기계에서는 요청이 닿기 전에
     * 한도가 지난다.
     */
    async function connectUntilTimeout(
      method: string,
    ): Promise<{ server: FakeMcpServer; err: unknown }> {
      let markReceived = (): void => undefined;
      const received = new Promise<void>((resolve) => {
        markReceived = resolve;
      });
      const server = await start({
        respond: (message) => {
          if (message.method !== method) return undefined;
          markReceived();
          return 'silent';
        },
      });
      jest.useFakeTimers({
        doNotFake: ['nextTick', 'queueMicrotask', 'setImmediate'],
      });
      try {
        const settled = jest.fn();
        const outcome = caught(
          client({ 'mcp.connectTimeoutMs': CONNECT_TIMEOUT_MS }).connect({
            url: server.url,
            authType: 'none',
          }),
        );
        void outcome.then(settled);
        // 요청을 보내기 전에 실패하면 `received` 가 끝나지 않는다. 그때도 아래에서 실패하고 타이머를 되돌린다.
        await Promise.race([received, outcome]);
        await jest.advanceTimersByTimeAsync(CONNECT_TIMEOUT_MS - 1);
        expect(settled).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        return { server, err: await outcome };
      } finally {
        jest.useRealTimers();
      }
    }

    it('답하지 않는 서버는 연결 한도에서 TimeoutError 로 끊고 연결을 닫는다', async () => {
      const { server, err } = await connectUntilTimeout('initialize');
      expect(err).toBeInstanceOf(TimeoutError);
      expect(server.received('initialize')).toHaveLength(1);
      // MCP 규격은 initialize 요청의 취소 통지를 금지한다. 통지 없이 연결만 닫는다.
      expect(server.received('notifications/cancelled')).toEqual([]);
      await expect(waitForNoConnections(server)).resolves.toBe(0);
    }, 5_000);

    it('initialized 통지에 답하지 않아도 연결 한도에서 끊는다', async () => {
      const { err } = await connectUntilTimeout('notifications/initialized');
      expect(err).toBeInstanceOf(TimeoutError);
    }, 5_000);

    it('호출자 신호로 끊으면 신호의 이유를 그대로 던진다', async () => {
      const server = await start(silentOn('initialize'));
      const controller = new AbortController();
      const reason = new DOMException('deadline', 'TimeoutError');
      const pending = caught(
        client().connect(
          { url: server.url, authType: 'none' },
          { signal: controller.signal },
        ),
      );
      setTimeout(() => controller.abort(reason), 50);
      expect(await pending).toBe(reason);
      await expect(waitForNoConnections(server)).resolves.toBe(0);
    }, 5_000);

    it('이미 끊긴 신호면 서버에 닿지 않는다', async () => {
      const server = await start();
      const reason = new DOMException('deadline', 'TimeoutError');
      const err = await caught(
        client().connect(
          { url: server.url, authType: 'none' },
          { signal: AbortSignal.abort(reason) },
        ),
      );
      expect(err).toBe(reason);
      expect(server.messages()).toEqual([]);
    });

    it('동시 연결 수 제한에 걸려 기다리는 동안에도 신호로 끊는다', async () => {
      const server = await start(silentOn('initialize'));
      const service = client({
        'mcp.maxConcurrentConnections': 1,
        'mcp.connectTimeoutMs': 300,
      });
      const first = caught(
        service.connect({ url: server.url, authType: 'none' }),
      );
      const controller = new AbortController();
      const reason = new DOMException('deadline', 'TimeoutError');
      const second = caught(
        service.connect(
          { url: server.url, authType: 'none' },
          { signal: controller.signal },
        ),
      );
      setTimeout(() => controller.abort(reason), 30);
      expect(await second).toBe(reason);
      expect(await first).toBeInstanceOf(TimeoutError);
      // 자리가 난 뒤에도 끊긴 호출은 연결하지 않는다.
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(server.received('initialize')).toHaveLength(1);
    }, 5_000);
  });

  describe('listToolsPage', () => {
    it('쪽 하나를 받고 다음 쪽 표시를 돌려준다', async () => {
      const server = await start({
        pages: [[{ name: 'a' }], [{ name: 'b' }]],
      });
      const session = await client().connect({
        url: server.url,
        authType: 'none',
      });
      const first = await session.listToolsPage({}, { timeoutMs: 1_000 });
      const second = await session.listToolsPage(
        { cursor: first.nextCursor },
        { timeoutMs: 1_000 },
      );
      await session.close();
      expect(first).toMatchObject({ tools: [{ name: 'a' }], nextCursor: '1' });
      expect(second.tools.map((tool) => tool.name)).toEqual(['b']);
      expect(second.nextCursor).toBeUndefined();
    });

    it('한도를 넘기면 TimeoutError 다', async () => {
      const server = await start(silentOn('tools/list'));
      const session = await client().connect({
        url: server.url,
        authType: 'none',
      });
      const err = await caught(session.listToolsPage({}, { timeoutMs: 50 }));
      await session.close();
      expect(err).toBeInstanceOf(TimeoutError);
    }, 5_000);
  });

  describe('invokeTool', () => {
    it('서버가 돌려준 값을 outputSchema 로 검사하지 않고 그대로 준다', async () => {
      const server = await start({
        tools: [
          {
            name: 'echo',
            outputSchema: {
              type: 'object',
              properties: { n: { type: 'number' } },
              required: ['n'],
            },
          },
        ],
        respond: ({ method }) =>
          method === 'tools/call'
            ? { result: { content: [], structuredContent: { n: 'x' } } }
            : undefined,
      });
      const session = await client().connect({
        url: server.url,
        authType: 'none',
      });
      await session.listToolsPage({}, { timeoutMs: 1_000 });
      const result = await session.invokeTool(
        { name: 'echo', arguments: { a: 1 } },
        { timeoutMs: 1_000 },
      );
      await session.close();
      expect(result.structuredContent).toEqual({ n: 'x' });
      expect(server.received('tools/call')).toMatchObject([
        { name: 'echo', arguments: { a: 1 } },
      ]);
    });

    it('한도를 넘기면 TimeoutError 이고 서버에 취소를 알린다', async () => {
      const server = await start(silentOn('tools/call'));
      const session = await client().connect({
        url: server.url,
        authType: 'none',
      });
      const err = await caught(
        session.invokeTool({ name: 'echo' }, { timeoutMs: 50 }),
      );
      // 끊은 직후에 닫아도 취소 통지는 나간다.
      await session.close();
      expect(err).toBeInstanceOf(TimeoutError);
      expect(server.received('notifications/cancelled')).toHaveLength(1);
    }, 5_000);

    it('호출자 신호로 끊으면 신호의 이유를 던지고 서버에 취소를 알린다', async () => {
      const server = await start(silentOn('tools/call'));
      const session = await client().connect({
        url: server.url,
        authType: 'none',
      });
      const controller = new AbortController();
      const reason = new DOMException('stopped', 'AbortError');
      const pending = caught(
        session.invokeTool(
          { name: 'echo' },
          { timeoutMs: 2_000, signal: controller.signal },
        ),
      );
      setTimeout(() => controller.abort(reason), 50);
      expect(await pending).toBe(reason);
      await session.close();
      expect(server.received('notifications/cancelled')).toHaveLength(1);
    }, 5_000);
  });
});
