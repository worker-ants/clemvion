import { checkMcpArguments, readMcpInputShape } from './mcp-input-schema';

const TICKET = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    priority: { type: 'string', enum: ['low', 'high'] },
    count: { type: 'integer' },
    tags: { type: 'array', items: { type: 'string' } },
    meta: { type: 'object' },
    due: { type: ['string', 'null'] },
  },
  required: ['title'],
};

describe('checkMcpArguments', () => {
  it('규격과 맞는 인자는 걸리는 것이 없다', () => {
    expect(
      checkMcpArguments(TICKET, {
        title: '배송 문의',
        priority: 'low',
        count: 2,
        tags: ['a'],
        meta: { a: 1 },
        due: null,
      }),
    ).toEqual([]);
  });

  it('필수 인자가 없거나 undefined 면 missing 이다', () => {
    const missing = [{ reason: 'missing', name: 'title' }];
    expect(checkMcpArguments(TICKET, {})).toEqual(missing);
    expect(checkMcpArguments(TICKET, { title: undefined })).toEqual(missing);
  });

  it('additionalProperties 가 false 일 때만 모르는 인자를 막는다', () => {
    const args = { title: 'a', extra: 1 };
    expect(checkMcpArguments(TICKET, args)).toEqual([]);
    expect(
      checkMcpArguments(
        { ...TICKET, additionalProperties: { type: 'string' } },
        args,
      ),
    ).toEqual([]);
    expect(
      checkMcpArguments({ ...TICKET, additionalProperties: false }, args),
    ).toEqual([{ reason: 'unknown', name: 'extra' }]);
  });

  it.each([
    ['string 에 숫자', { title: 1 }, 'title'],
    ['integer 에 소수', { title: 'a', count: 1.5 }, 'count'],
    ['integer 에 숫자 글', { title: 'a', count: '1' }, 'count'],
    ['array 에 객체', { title: 'a', tags: {} }, 'tags'],
    ['object 에 배열', { title: 'a', meta: [] }, 'meta'],
    ['object 에 null', { title: 'a', meta: null }, 'meta'],
    ['종류 배열에 없는 종류', { title: 'a', due: 3 }, 'due'],
  ])('종류가 틀리면 type 이다: %s', (_label, args, name) => {
    expect(checkMcpArguments(TICKET, args)).toEqual([{ reason: 'type', name }]);
  });

  it('선택지에 없는 단일 값은 enum 이고 배열 · 객체 값은 보지 않는다', () => {
    expect(
      checkMcpArguments(TICKET, { title: 'a', priority: 'urgent' }),
    ).toEqual([{ reason: 'enum', name: 'priority' }]);
    const list = { properties: { ids: { enum: [['a']] } } };
    expect(checkMcpArguments(list, { ids: ['b'] })).toEqual([]);
  });

  it.each(['$ref', 'anyOf', 'oneOf', 'allOf'])(
    '%s 가 있는 인자는 종류와 선택지를 보지 않는다',
    (key) => {
      const schema = {
        properties: { a: { [key]: [], type: 'string', enum: ['x'] } },
        additionalProperties: false,
        required: ['a'],
      };
      expect(checkMcpArguments(schema, { a: 1 })).toEqual([]);
      expect(checkMcpArguments(schema, {})).toEqual([
        { reason: 'missing', name: 'a' },
      ]);
    },
  );

  it('pattern 과 원소 규격은 보지 않는다', () => {
    const schema = {
      properties: {
        code: { type: 'string', pattern: '(a+)+$' },
        tags: { type: 'array', items: { type: 'number' } },
      },
    };
    const code = `${'a'.repeat(200_000)}!`;
    expect(checkMcpArguments(schema, { code, tags: ['x'] })).toEqual([]);
  });

  it('Object.prototype 의 이름도 모르는 인자로 본다', () => {
    const schema = { properties: {}, additionalProperties: false };
    expect(checkMcpArguments(schema, { constructor: 'x' })).toEqual([
      { reason: 'unknown', name: 'constructor' },
    ]);
  });
});

describe('readMcpInputShape', () => {
  it('모양이 틀린 항목은 보지 않는 것으로 읽는다', () => {
    const shape = readMcpInputShape({
      required: 'title',
      properties: {
        a: true,
        b: { type: 'text' },
        c: { type: [] },
        d: { type: ['string', 'x'], enum: 'x' },
      },
    });
    expect(shape.required).toEqual([]);
    expect(shape.closed).toBe(false);
    for (const spec of shape.properties.values()) {
      expect(spec).toEqual({ types: null, choices: null });
    }
    expect(readMcpInputShape({ properties: [] }).properties.size).toBe(0);
  });
});
