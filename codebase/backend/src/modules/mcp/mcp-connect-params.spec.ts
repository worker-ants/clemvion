import { readMcpConnectParams } from './mcp-connect-params';

const URL = 'https://mcp.example.com';

describe('readMcpConnectParams', () => {
  it.each([
    ['none', { url: URL }, { authType: 'none', url: URL }],
    [
      'bearer_token',
      { url: URL, token: 't' },
      { authType: 'bearer_token', url: URL, token: 't' },
    ],
    [
      'api_key',
      { url: URL, header_name: 'X-Key', value: 'v' },
      { authType: 'api_key', url: URL, headerName: 'X-Key', value: 'v' },
    ],
  ])('%s', (authType, credentials, expected) => {
    expect(readMcpConnectParams(authType, credentials)).toEqual(expected);
    const headers = { 'X-Tenant': 'a' };
    expect(
      readMcpConnectParams(authType, {
        ...credentials,
        default_headers: headers,
      }),
    ).toEqual({ ...expected, defaultHeaders: headers });
  });

  it.each([
    ['none', {}],
    ['none', { url: '' }],
    ['none', { url: 1 }],
    ['bearer_token', { url: URL }],
    ['bearer_token', { url: URL, token: '' }],
    ['api_key', { url: URL, value: 'secret' }],
    ['api_key', { url: URL, header_name: 'X-Key' }],
    // 모르는 유형을 인증 없이 연결하지 않는다.
    ['oauth2', { url: URL, token: 'secret' }],
  ])('%s %o 은 까닭을 돌려준다', (authType, credentials) => {
    const result = readMcpConnectParams(authType, credentials);
    expect(result).toEqual({ problem: expect.any(String) as string });
    expect(JSON.stringify(result)).not.toContain('secret');
  });
});
