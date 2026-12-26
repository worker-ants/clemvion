import { TimeoutError } from '../../../common/utils/with-timeout.js';
import {
  McpHostBlockedError,
  McpInvalidHeaderError,
} from '../../../modules/mcp/mcp-client.service.js';
import { MCP_ERROR_CODES } from '../../../modules/mcp/mcp-error-codes.js';
import {
  GENERIC_READ_LIMIT_MESSAGE,
  GENERIC_TIMEOUT_MESSAGE,
  type McpReachStage,
  classifyMcpReachError,
} from '../../../modules/mcp/mcp-reach-failure.js';
import { McpReadLimitExceededError } from '../../../modules/mcp/mcp-read-limit.js';
import {
  mcpErrorHint,
  mcpHttpStatusOf,
  mcpRpcCodeOf,
} from '../../../modules/mcp/mcp-sdk-error.js';
import { IntegrationError } from '../_base/integration-error.js';
import { type OpFailureInput, notSent } from './message-op-call.js';

/**
 * MCP 호출의 실패 분류([CLE-NODE-INT-COMMON-OPS-MCP] 「실패 분류」). 문구에는 상태 번호와 JSON-RPC 코드만 덧붙이고 서버가
 * 돌려준 글은 싣지 않는다.
 */

/** 도구를 실행하기 전에 돌려주는 JSON-RPC 코드. 메서드 없음과 인자 오류다. */
const REFUSED_RPC_CODES = new Set([-32601, -32602]);

/** 연결 · 목록 조회의 실패. 도구를 부르기 전이라 요청은 나가지 않았다. */
export function mcpReachFailure(
  err: unknown,
  stage: McpReachStage,
): OpFailureInput {
  // 통합에 저장된 값이 틀렸고 서버는 자격 증명을 본 적이 없다. `MCP_AUTH_FAILED` 로 내면 통합의 상태까지 바뀐다.
  if (err instanceof McpInvalidHeaderError) {
    return notSent(new IntegrationError('INTEGRATION_INCOMPLETE', err.message));
  }
  const { code, message } = classifyMcpReachError(err, stage);
  return {
    code,
    message: `${message}${mcpErrorHint(err)}`,
    requestSent: false,
  };
}

/** `tools/call` 의 실패. */
export function mcpCallFailure(err: unknown): OpFailureInput {
  // 연결할 때의 주소 판정이 막았으면 요청은 나가지 않았다.
  if (err instanceof McpHostBlockedError) {
    return { code: err.code, message: err.message, requestSent: false };
  }
  if (err instanceof TimeoutError) {
    return {
      code: MCP_ERROR_CODES.TIMEOUT,
      message: GENERIC_TIMEOUT_MESSAGE,
      requestSent: true,
    };
  }
  // 2xx 응답을 읽다가 끊었다. 서버는 이미 도구를 실행했을 수 있다. 2xx 는 실패가 아니므로 `status` 로 싣지 않는다.
  if (err instanceof McpReadLimitExceededError) {
    return {
      code: err.code,
      message: GENERIC_READ_LIMIT_MESSAGE,
      requestSent: true,
    };
  }
  const failed: OpFailureInput = {
    code: MCP_ERROR_CODES.CALL_FAILED,
    message: `The MCP tool call failed.${mcpErrorHint(err)}`,
    requestSent: true,
  };
  const status = mcpHttpStatusOf(err);
  if (status === 401 || status === 403) {
    return { ...failed, code: MCP_ERROR_CODES.AUTH_FAILED, status };
  }
  // MCP 규격은 끝난 세션에 404 로 답하게 한다. 대상이 없다는 뜻이 아니므로 `status` 로 싣지 않는다.
  if (status === 404) return { ...failed, refused: 'temporary' };
  if (status !== undefined) return { ...failed, status };
  const rpcCode = mcpRpcCodeOf(err);
  return rpcCode !== undefined && REFUSED_RPC_CODES.has(rpcCode)
    ? { ...failed, refused: 'permanent' }
    : failed;
}

/** 결과가 `isError: true` 다. 서버가 적은 까닭은 싣지 않는다. */
export const MCP_TOOL_ERROR_FAILURE: OpFailureInput = {
  code: MCP_ERROR_CODES.TOOL_ERROR,
  message: 'The MCP tool reported an error.',
  requestSent: true,
};
