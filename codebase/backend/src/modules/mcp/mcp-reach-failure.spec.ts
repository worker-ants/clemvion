import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';

import { TimeoutError } from '../../common/utils/with-timeout';
import {
  McpAuthError,
  McpHostBlockedError,
  McpHttpsRequiredError,
  McpInvalidHeaderError,
} from './mcp-client.service';
import { classifyMcpReachError } from './mcp-reach-failure';
import { McpReadLimitExceededError } from './mcp-read-limit';
import { mcpErrorHint, mcpHttpStatusOf, mcpRpcCodeOf } from './mcp-sdk-error';

const SERVER_TEXT = 'db-7 refused';

describe('classifyMcpReachError', () => {
  it.each([
    [new McpHttpsRequiredError('x'), 'MCP_HTTPS_REQUIRED'],
    [new McpHostBlockedError('x'), 'MCP_HOST_BLOCKED'],
    [new McpAuthError('x'), 'MCP_AUTH_FAILED'],
    [new McpInvalidHeaderError('x'), 'MCP_AUTH_FAILED'],
    [new TimeoutError('connect', 10), 'MCP_TIMEOUT'],
    [new McpReadLimitExceededError(), 'MCP_READ_LIMIT_EXCEEDED'],
    [new StreamableHTTPError(401, SERVER_TEXT), 'MCP_AUTH_FAILED'],
    [new StreamableHTTPError(403, SERVER_TEXT), 'MCP_AUTH_FAILED'],
  ])('%s 은 단계와 무관하게 %s', (err, code) => {
    for (const stage of ['connect', 'list'] as const) {
      expect(classifyMcpReachError(err, stage).code).toBe(code);
    }
  });

  it.each([
    new StreamableHTTPError(500, SERVER_TEXT),
    new StreamableHTTPError(-1, SERVER_TEXT),
    new McpError(-32603, SERVER_TEXT),
    new Error(SERVER_TEXT),
    'text',
  ])('그 밖의 실패는 단계의 코드이고 서버 글을 싣지 않는다: %s', (err) => {
    const connect = classifyMcpReachError(err, 'connect');
    const list = classifyMcpReachError(err, 'list');
    expect(connect.code).toBe('MCP_CONNECT_FAILED');
    expect(list.code).toBe('MCP_LIST_FAILED');
    expect(connect.message + list.message).not.toContain('db-7');
  });
});

describe('SDK 오류에서 읽는 사실', () => {
  it('HTTP 상태와 JSON-RPC 코드를 가른다', () => {
    const http = new StreamableHTTPError(503, SERVER_TEXT);
    const rpc = new McpError(-32602, SERVER_TEXT);
    expect([mcpHttpStatusOf(http), mcpRpcCodeOf(http)]).toEqual([
      503,
      undefined,
    ]);
    expect([mcpHttpStatusOf(rpc), mcpRpcCodeOf(rpc)]).toEqual([
      undefined,
      -32602,
    ]);
    // 다른 content-type 은 HTTP 상태가 아닌 -1 이다.
    expect(
      mcpHttpStatusOf(new StreamableHTTPError(-1, SERVER_TEXT)),
    ).toBeUndefined();
  });

  it('단서에는 숫자만 있다', () => {
    expect(mcpErrorHint(new StreamableHTTPError(503, SERVER_TEXT))).toBe(
      ' (HTTP 503)',
    );
    expect(mcpErrorHint(new McpError(-32602, SERVER_TEXT))).toBe(
      ' (JSON-RPC -32602)',
    );
    expect(mcpErrorHint(new Error(SERVER_TEXT))).toBe('');
  });
});
