import type { McpConnectParams } from './mcp-client.service';

/** 연결 값을 만들지 못한 까닭. 자격 증명 값은 싣지 않는다. */
export interface McpConnectParamsProblem {
  problem: string;
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * 저장된 MCP 통합의 인증 유형과 자격 증명([CLE-INT-AUTH] 「MCP 서버」)을 연결 값으로 바꾼다. 모자라거나 모르는 유형이면
 * 까닭을 돌려준다. 모르는 유형을 인증 없이 연결하지 않는다. 주소 검사와 헤더 검사는 `McpClientService.connect` 가 한다.
 */
export function readMcpConnectParams(
  authType: string,
  credentials: Record<string, unknown>,
): McpConnectParams | McpConnectParamsProblem {
  const url = textOf(credentials.url);
  if (url === undefined) return { problem: 'MCP integration has no url' };
  const defaultHeaders = headersOf(credentials.default_headers);
  switch (authType) {
    case 'none':
      return { authType, url, defaultHeaders };
    case 'bearer_token': {
      const token = textOf(credentials.token);
      return token === undefined
        ? { problem: 'MCP integration has no token' }
        : { authType, url, token, defaultHeaders };
    }
    case 'api_key': {
      const headerName = textOf(credentials.header_name);
      const value = textOf(credentials.value);
      return headerName === undefined || value === undefined
        ? { problem: 'MCP integration has no header_name or value' }
        : { authType, url, headerName, value, defaultHeaders };
    }
    default:
      return { problem: 'MCP integration uses an unsupported auth type' };
  }
}

/** 값이 글자인지는 연결할 때 본다. */
function headersOf(raw: unknown): Record<string, string> | undefined {
  return typeof raw === 'object' && raw !== null
    ? (raw as Record<string, string>)
    : undefined;
}
