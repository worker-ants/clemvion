import { TimeoutError } from '../../common/utils/with-timeout';
import {
  McpAuthError,
  McpHostBlockedError,
  McpHttpsRequiredError,
  McpInvalidHeaderError,
} from './mcp-client.service';
import { MCP_ERROR_CODES } from './mcp-error-codes';
import { McpReadLimitExceededError } from './mcp-read-limit';
import { mcpHttpStatusOf } from './mcp-sdk-error';

/**
 * 도구를 부르기 전 단계(연결 · `tools/list`)의 실패 분류. SOP 의 MCP 호출([CLE-NODE-INT-COMMON-OPS-MCP] 「실패 분류」)과
 * 도구 목록 조회 API([CLE-INT-MCP-CONN] 「도구 목록 조회」)가 함께 쓴다. 문구는 모두 우리가 정한 글이다. 서버가 돌려준 글과
 * 해석된 주소는 싣지 않는다.
 *
 * 연결 테스트는 401 · 403 을 `MCP_CONNECT_FAILED` 로 내므로 이 분류를 쓰지 않고 문구만 함께 쓴다.
 */

export const GENERIC_TIMEOUT_MESSAGE =
  'The MCP server did not respond within the allotted time. Verify the URL is reachable and the server is healthy.';
export const GENERIC_CONNECT_FAILURE_MESSAGE =
  'Failed to connect to the MCP server. Verify the URL is reachable and the credentials are correct.';
export const GENERIC_LIST_FAILURE_MESSAGE =
  'Connected to the MCP server but failed to list tools.';
export const GENERIC_READ_LIMIT_MESSAGE =
  'The MCP server response was too large to read.';
const GENERIC_AUTH_FAILURE_MESSAGE = 'The MCP server rejected the credentials.';

export type McpReachStage = 'connect' | 'list';

export type McpReachFailureCode =
  | typeof MCP_ERROR_CODES.HTTPS_REQUIRED
  | typeof MCP_ERROR_CODES.HOST_BLOCKED
  | typeof MCP_ERROR_CODES.AUTH_FAILED
  | typeof MCP_ERROR_CODES.CONNECT_FAILED
  | typeof MCP_ERROR_CODES.LIST_FAILED
  | typeof MCP_ERROR_CODES.TIMEOUT
  | typeof MCP_ERROR_CODES.READ_LIMIT_EXCEEDED;

export interface McpReachFailure {
  code: McpReachFailureCode;
  message: string;
}

export function classifyMcpReachError(
  err: unknown,
  stage: McpReachStage,
): McpReachFailure {
  if (
    err instanceof McpHttpsRequiredError ||
    err instanceof McpHostBlockedError ||
    err instanceof McpAuthError ||
    err instanceof McpInvalidHeaderError
  ) {
    return { code: err.code, message: err.message };
  }
  if (err instanceof TimeoutError) {
    return { code: MCP_ERROR_CODES.TIMEOUT, message: GENERIC_TIMEOUT_MESSAGE };
  }
  if (err instanceof McpReadLimitExceededError) {
    return { code: err.code, message: GENERIC_READ_LIMIT_MESSAGE };
  }
  const status = mcpHttpStatusOf(err);
  if (status === 401 || status === 403) {
    return {
      code: MCP_ERROR_CODES.AUTH_FAILED,
      message: GENERIC_AUTH_FAILURE_MESSAGE,
    };
  }
  return stage === 'connect'
    ? {
        code: MCP_ERROR_CODES.CONNECT_FAILED,
        message: GENERIC_CONNECT_FAILURE_MESSAGE,
      }
    : {
        code: MCP_ERROR_CODES.LIST_FAILED,
        message: GENERIC_LIST_FAILURE_MESSAGE,
      };
}
