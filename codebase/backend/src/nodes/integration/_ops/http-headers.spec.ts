import { mergeHeaders, omitHeader } from './http-headers';

describe('mergeHeaders', () => {
  it('이름이 대소문자만 다르면 뒤 출처의 이름과 값만 남긴다', () => {
    expect(
      mergeHeaders(
        { authorization: 'default', 'X-Trace': 't' },
        { AUTHORIZATION: 'node', Accept: 'a' },
        { Authorization: 'cred' },
      ),
    ).toEqual({ Authorization: 'cred', 'X-Trace': 't', Accept: 'a' });
  });

  it('한 출처 안에서 겹쳐도 뒤에 적은 것만 남긴다', () => {
    expect(mergeHeaders({ 'X-A': '1', 'x-a': '2' })).toEqual({ 'x-a': '2' });
  });

  it('없는 출처는 건너뛰고 입력은 바꾸지 않는다', () => {
    const first = { 'X-A': '1' };
    const merged = mergeHeaders(undefined, first, undefined, { 'x-a': '2' });
    expect(merged).toEqual({ 'x-a': '2' });
    expect(first).toEqual({ 'X-A': '1' });
    expect(mergeHeaders()).toEqual({});
  });
});

describe('omitHeader', () => {
  it('대소문자가 다른 이름도 빼고 입력은 바꾸지 않는다', () => {
    const headers = { 'content-type': 'a', 'CONTENT-TYPE': 'b', Accept: 'c' };
    expect(omitHeader(headers, 'Content-Type')).toEqual({ Accept: 'c' });
    expect(Object.keys(headers)).toHaveLength(3);
  });
});
