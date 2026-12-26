import { describeSearchError } from './describe-search-error.util';

class QueryFailedError extends Error {
  readonly code = '22000';
}

describe('describeSearchError', () => {
  it('오류의 종류와 코드를 싣고 원문은 싣지 않는다', () => {
    const text = describeSearchError(
      new QueryFailedError('SELECT 환불 규정 FROM postgres://user:pw@db/prod'),
    );
    expect(text).toMatch(/^QueryFailedError\(22000\) /);
    expect(text).not.toContain('환불');
    expect(text).not.toContain('postgres://');
  });

  it('제공자 오류의 키를 싣지 않는다', () => {
    const text = describeSearchError(
      new Error('401 Incorrect API key provided: sk-secret-1234567890ab'),
    );
    expect(text).toBe(
      'Error Authentication failed. Please check your API key.',
    );
  });

  it.each([
    ['공백이 든 값', 'key sk-secret'],
    ['너무 긴 값', 'a'.repeat(41)],
    ['문자열이 아닌 값', 401],
  ])('코드로 볼 수 없는 값은 버린다: %s', (_label, code) => {
    const text = describeSearchError(
      Object.assign(new Error('boom'), { code }),
    );
    expect(text).toMatch(/^Error Connection test failed/);
  });

  it.each([
    [undefined, 'undefined'],
    [null, 'object'],
    ['timeout', 'string'],
  ])('Error 가 아닌 값도 받는다: %p', (value, kind) => {
    expect(describeSearchError(value).startsWith(`${kind} `)).toBe(true);
  });
});
