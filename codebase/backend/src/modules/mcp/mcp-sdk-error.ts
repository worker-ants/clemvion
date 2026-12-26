import { StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpError } from '@modelcontextprotocol/sdk/types.js';

/**
 * SDK 가 던진 오류에서 서버가 답한 사실만 읽는다. SDK 오류의 `message` 에는 서버가 돌려준 글이 들어 있어 밖으로 내보내지 않는다.
 */

/** 2xx 밖의 HTTP 응답이면 그 상태. SDK 는 HTTP 상태가 아닌 실패(다른 content-type 등)에 -1 을 쓴다. */
export function mcpHttpStatusOf(err: unknown): number | undefined {
  if (!(err instanceof StreamableHTTPError)) return undefined;
  const { code } = err;
  return code !== undefined && code >= 100 && code <= 599 ? code : undefined;
}

/** JSON-RPC 에러 응답이면 그 코드. */
export function mcpRpcCodeOf(err: unknown): number | undefined {
  return err instanceof McpError ? err.code : undefined;
}

/** 실패 문구 뒤에 붙일 단서. 상태 번호와 코드만 쓴다. */
export function mcpErrorHint(err: unknown): string {
  const status = mcpHttpStatusOf(err);
  if (status !== undefined) return ` (HTTP ${status})`;
  const rpcCode = mcpRpcCodeOf(err);
  return rpcCode !== undefined ? ` (JSON-RPC ${rpcCode})` : '';
}
