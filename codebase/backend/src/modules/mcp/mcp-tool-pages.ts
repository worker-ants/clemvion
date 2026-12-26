import type { ListToolsResult, McpSession } from './mcp-client.service';
import { MCP_LIST_TIMEOUT_MS } from './mcp-limits';

/** `tools/list` 를 이어 받는 쪽수의 한도. */
export const MCP_MAX_TOOL_PAGES = 20;

/**
 * 도구 목록을 `nextCursor` 를 따라 한 쪽씩 받는다. 한도까지 받았거나 이미 받은 `nextCursor` 가 다시 오면 멈춘다. 멈춘 뒤
 * 마지막 쪽에 `nextCursor` 가 남아 있으면 다 받지 못한 것이다.
 */
export async function* readMcpToolPages(
  session: McpSession,
  signal?: AbortSignal,
): AsyncGenerator<ListToolsResult, void, void> {
  const seen = new Set<string>();
  let cursor: string | undefined;
  for (let page = 0; page < MCP_MAX_TOOL_PAGES; page++) {
    const result = await session.listToolsPage(
      cursor === undefined ? {} : { cursor },
      { timeoutMs: MCP_LIST_TIMEOUT_MS, signal },
    );
    yield result;
    cursor = result.nextCursor;
    if (cursor === undefined || seen.has(cursor)) return;
    seen.add(cursor);
  }
}
