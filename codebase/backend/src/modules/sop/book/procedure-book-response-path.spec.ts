import {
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
