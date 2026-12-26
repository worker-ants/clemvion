/**
 * MCP 호출의 한도. 기본값의 정본은 [MCP 연결](CLE-INT-MCP-CONN) 「타임아웃」과 [MCP 클라이언트](CLE-INT-MCP)다. 연결 한도는
 * `McpClientService` 가 설정(`mcp.connectTimeoutMs`)에서 읽는다.
 */

/** `tools/list` 요청 하나의 한도. */
export const MCP_LIST_TIMEOUT_MS =
  Number(process.env.MCP_LIST_TIMEOUT_MS) || 10_000;

/** `tools/call` · 리소스 · 프롬프트 요청 하나의 한도. 통합의 도구 목록 조회 전체(`McpToolListService`)에도 쓴다. */
export const MCP_CALL_TIMEOUT_MS =
  Number(process.env.MCP_CALL_TIMEOUT_MS) || 30_000;

/** 도구 결과 하나의 크기 한도(바이트). */
export const MCP_MAX_RESPONSE_BYTES =
  Number(process.env.MCP_MAX_RESPONSE_BYTES) || 102_400;
