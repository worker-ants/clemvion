import { isTokenRefreshAuthFailure } from './token-refresh-failure.util';

describe('isTokenRefreshAuthFailure', () => {
  it.each([401, 403])('%i 는 본문과 상관없이 인증 실패다', (status) => {
    expect(isTokenRefreshAuthFailure(status, null)).toBe(true);
    expect(isTokenRefreshAuthFailure(status, { error: 'server_error' })).toBe(
      true,
    );
  });

  it('400 이고 본문 error 가 invalid_grant 면 인증 실패다', () => {
    expect(
      isTokenRefreshAuthFailure(400, {
        error: 'invalid_grant',
        error_description: 'expired',
      }),
    ).toBe(true);
  });

  it.each<[number, unknown]>([
    [400, { error: 'invalid_request' }],
    [400, { error: 'invalid_client' }],
    [400, { error: 'INVALID_GRANT' }],
    [400, 'invalid_grant'],
    [400, null],
    [400, { message: 'invalid_grant' }],
    [400, ['invalid_grant']],
    [429, { error: 'invalid_grant' }],
    [500, { error: 'invalid_grant' }],
  ])('%i %j 는 인증 실패가 아니다', (status, body) => {
    expect(isTokenRefreshAuthFailure(status, body)).toBe(false);
  });
});
