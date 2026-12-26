import type { ListToolsResult, McpSession } from './mcp-client.service';
import { MCP_MAX_TOOL_PAGES, readMcpToolPages } from './mcp-tool-pages';

type Page = Pick<ListToolsResult, 'nextCursor'>;

/** 받은 `cursor` 를 남기고 정한 다음 쪽을 알리는 세션. */
function sessionOf(nextOf: (page: number) => string | undefined) {
  const cursors: Array<string | undefined> = [];
  const session = {
    listToolsPage: jest.fn(({ cursor }: { cursor?: string }) => {
      cursors.push(cursor);
      return Promise.resolve({
        tools: [],
        nextCursor: nextOf(cursors.length - 1),
      });
    }),
  } as unknown as McpSession;
  return { session, cursors };
}

async function drain(session: McpSession, signal?: AbortSignal) {
  const pages: Page[] = [];
  for await (const page of readMcpToolPages(session, signal)) pages.push(page);
  return pages;
}

describe('readMcpToolPages', () => {
  it('첫 쪽은 cursor 없이 받고 nextCursor 를 그대로 이어 보낸다', async () => {
    const { session, cursors } = sessionOf((page) => ['x', 'y'][page]);
    expect(await drain(session)).toHaveLength(3);
    expect(cursors).toEqual([undefined, 'x', 'y']);
  });

  it('빈 글도 다음 쪽이다', async () => {
    const { session, cursors } = sessionOf((page) =>
      page === 0 ? '' : undefined,
    );
    await drain(session);
    expect(cursors).toEqual([undefined, '']);
  });

  it('쪽수 한도에서 멈춘다. 마지막 쪽에 nextCursor 가 남는다', async () => {
    const { session } = sessionOf((page) => String(page));
    const pages = await drain(session);
    expect(pages).toHaveLength(MCP_MAX_TOOL_PAGES);
    expect(pages.at(-1)?.nextCursor).toBeDefined();
  });

  it('이미 받은 nextCursor 가 다시 오면 멈춘다', async () => {
    const { session, cursors } = sessionOf((page) => ['x', 'y', 'x'][page]);
    const pages = await drain(session);
    expect(cursors).toEqual([undefined, 'x', 'y']);
    expect(pages.at(-1)?.nextCursor).toBe('x');
  });

  it('호출자 신호를 요청마다 넘긴다', async () => {
    const { session } = sessionOf((page) => ['x'][page]);
    const { signal } = new AbortController();
    await drain(session, signal);
    const spy = session.listToolsPage as jest.Mock;
    expect(spy.mock.calls.map(([, options]) => options.signal)).toEqual([
      signal,
      signal,
    ]);
  });
});
