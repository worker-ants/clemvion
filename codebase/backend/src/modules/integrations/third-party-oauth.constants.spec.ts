import { extractRawQuery } from './third-party-oauth.constants';

describe('extractRawQuery', () => {
  it('첫 `?` 뒤를 모두 돌려준다', () => {
    expect(extractRawQuery('/x?a=1&b=2')).toBe('a=1&b=2');
  });

  it('값 안에 `?` 가 또 있어도 자르지 않는다', () => {
    // `split('?', 2)` 는 `["/x", "a=1"]` 을 돌려 뒤를 버렸다.
    expect(extractRawQuery('/x?a=1?b=2&c=3')).toBe('a=1?b=2&c=3');
  });

  it('`?` 가 없으면 빈 문자열이다', () => {
    expect(extractRawQuery('/x')).toBe('');
  });

  it('`?` 로 끝나면 빈 문자열이다', () => {
    expect(extractRawQuery('/x?')).toBe('');
  });
});
