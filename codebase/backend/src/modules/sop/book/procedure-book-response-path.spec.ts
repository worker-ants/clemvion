import {
  collectBindingResponsePaths,
  findResponsePath,
  joinResponsePath,
  stripResponsePathIndexes,
} from './procedure-book-response-path';

describe('findResponsePath', () => {
  const example = {
    order: { id: 1, memo: null, items: [{ sku: 'a' }, { sku: 'b' }] },
    matrix: [[1, 2], [3]],
    name: 'x',
  };

  it.each<[string, boolean, unknown]>([
    ['', true, example],
    ['order.id', true, 1],
    ['order.memo', true, null],
    ['order.items[1].sku', true, 'b'],
    ['matrix[0][1]', true, 2],
    ['matrix[1][0]', true, 3],
  ])('경로 %s 는 찾는다', (path, found, value) => {
    expect(findResponsePath(example, path)).toEqual({ found, value });
  });

  it.each([
    'order.nope',
    'order.items[2]',
    'matrix[0][2]',
    'matrix[1][1]',
    'name.length',
    'order.memo.x',
    'order.id.x',
    'order.items.sku',
    'order[0]',
  ])('경로 %s 는 찾지 못한다', (path) => {
    expect(findResponsePath(example, path)).toEqual({ found: false });
  });

  it.each(['toString', '__proto__', 'constructor', 'hasOwnProperty'])(
    '프로토타입 키 %s 는 {} 예시에서 찾지 못한다',
    (path) => {
      expect(findResponsePath({}, path)).toEqual({ found: false });
    },
  );

  it('문법이 틀린 경로는 throw 한다', () => {
    expect(() => findResponsePath(example, 'a..b')).toThrow('응답 경로 문법');
    expect(() => findResponsePath(example, 'a[x]')).toThrow('응답 경로 문법');
  });
});

describe('stripResponsePathIndexes', () => {
  it('배열 첨자를 모두 지운다', () => {
    expect(stripResponsePathIndexes('a[0].b[12][3].c')).toBe('a.b.c');
    expect(stripResponsePathIndexes('a.b')).toBe('a.b');
    expect(stripResponsePathIndexes('')).toBe('');
  });
});

describe('joinResponsePath', () => {
  it('한쪽이 비면 다른 쪽이 그대로 결과다', () => {
    expect(joinResponsePath('', 'a.b')).toBe('a.b');
    expect(joinResponsePath('a', '')).toBe('a');
    expect(joinResponsePath('', '')).toBe('');
    expect(joinResponsePath('a[0]', 'b')).toBe('a[0].b');
  });
});

describe('collectBindingResponsePaths', () => {
  it('행이 없으면 출력 경로 뒤에 소유자 경로를 응답 기준으로 둔다', () => {
    expect(
      collectBindingResponsePaths({
        output: { 주문번호: 'order.order_id', 주문일: 'order.order_date' },
        owner: { path: 'order.member_id' },
      }),
    ).toEqual([
      {
        at: 'binding.output.주문번호',
        path: 'order.order_id',
        base: 'response',
      },
      {
        at: 'binding.output.주문일',
        path: 'order.order_date',
        base: 'response',
      },
      { at: 'binding.owner.path', path: 'order.member_id', base: 'response' },
    ]);
  });

  it('행이 있으면 목록 경로 · 행 필드 · 소유자 경로 순이고 소유자 경로는 항목 기준이다', () => {
    expect(
      collectBindingResponsePaths({
        output: { 합계: 'total' },
        rows: { path: 'orders', fields: { 번호: 'order_id', 날짜: 'date' } },
        owner: { path: 'member_id' },
      }),
    ).toEqual([
      { at: 'binding.output.합계', path: 'total', base: 'response' },
      { at: 'binding.rows.path', path: 'orders', base: 'list' },
      { at: 'binding.rows.fields.번호', path: 'order_id', base: 'item' },
      { at: 'binding.rows.fields.날짜', path: 'date', base: 'item' },
      { at: 'binding.owner.path', path: 'member_id', base: 'item' },
    ]);
  });

  it('사전 조회 소유자 확인과 빈 바인딩은 경로를 더하지 않는다', () => {
    expect(
      collectBindingResponsePaths({ owner: { check: 'orders.get' } }),
    ).toEqual([]);
    expect(collectBindingResponsePaths({})).toEqual([]);
  });
});
