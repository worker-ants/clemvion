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

/** 다 읽은 도구 결과 하나의 크기 한도(바이트). 응답을 읽는 단계의 한도는 {@link MCP_MAX_READ_BYTES} 다. */
export const MCP_MAX_RESPONSE_BYTES =
  Number(process.env.MCP_MAX_RESPONSE_BYTES) || 102_400;

const requestedReadBytes =
  Number(process.env.MCP_MAX_READ_BYTES) || 5 * 1024 * 1024;

/**
 * 서버의 응답을 읽는 단계의 한도(바이트). JSON 응답은 본문 전체, SSE 응답은 메시지 하나, 도구 목록은 여러 쪽의 합에 건다.
 * {@link MCP_MAX_RESPONSE_BYTES} 보다 작으면 그 한도 안의 결과도 읽다가 끊기므로 큰 쪽을 쓴다.
 */
export const MCP_MAX_READ_BYTES = Math.max(
  requestedReadBytes,
  MCP_MAX_RESPONSE_BYTES,
);

/** 읽기 한도를 큰 쪽으로 바꿔 쓸 때 부팅 로그에 남기는 경고. */
export const MCP_READ_LIMIT_WARNING =
  requestedReadBytes < MCP_MAX_RESPONSE_BYTES
    ? `MCP_MAX_READ_BYTES (${requestedReadBytes}) is smaller than MCP_MAX_RESPONSE_BYTES (${MCP_MAX_RESPONSE_BYTES}). Using ${MCP_MAX_RESPONSE_BYTES}.`
    : undefined;
