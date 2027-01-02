import { inspect } from 'node:util';

import {
  LogMaskBudget,
  MAX_LOG_VALUE_DEPTH,
  LOG_MASK_BUDGET_CHARS,
  maskLogEntry,
  maskLogValue,
  PRINTED_ITEMS,
} from './mask-log-value';

/** `levels` 겹으로 감싼 객체. 가장 안쪽에 `leaf` 가 있다. */
function nested(levels: number, leaf: unknown): unknown {
  let value = leaf;
  for (let i = 0; i < levels; i++) value = { child: value };
  return value;
}

describe('maskLogValue', () => {
  it('자격 증명 필드와 문자열 안의 자격 증명 · 이메일을 가린다', () => {
    expect(
      maskLogValue({
        token: 'fake-1',
        password: ['fake-2'],
        apiKey: 1n,
        note: 'secret=fake-3 user@example.com',
      }),
    ).toEqual({
      token: '***',
      password: '***',
      apiKey: '***',
      note: '*** u***@example.com',
    });
  });

  it('비었거나 숫자 · 참거짓인 자격 증명 필드는 그대로 둔다', () => {
    const value = { token: null, secret: undefined, apiKey: true, password: 0 };
    expect(maskLogValue(value)).toEqual(value);
  });

  it('원본을 바꾸지 않는다', () => {
    const inner = { token: 'fake-1' };
    maskLogValue({ inner });
    expect(inner).toEqual({ token: 'fake-1' });
  });

  it('읽다가 예외가 나면 값 대신 표식을 돌려준다', () => {
    const broken = new Proxy(
      { password: ['fake-1'] },
      {
        ownKeys: () => {
          throw new Error('unreadable');
        },
      },
    );
    expect(maskLogValue(broken)).toBe('***');
    expect(maskLogValue({ broken })).toBe('***');
  });

  it('최대 깊이의 객체까지 옮기고 그보다 깊으면 표식으로 바꾼다', () => {
    const atLimit = nested(MAX_LOG_VALUE_DEPTH - 1, { leaf: 1 });
    expect(maskLogValue(atLimit)).toEqual(atLimit);
    expect(maskLogValue(nested(MAX_LOG_VALUE_DEPTH, { leaf: 1 }))).toEqual(
      nested(MAX_LOG_VALUE_DEPTH, '[Truncated]'),
    );
  });

  it('접근자 속성은 부르지 않고 그대로 옮긴다', () => {
    const getter = jest.fn(() => 'value');
    const masked = maskLogValue(
      Object.defineProperty({}, 'lazy', { get: getter, enumerable: true }),
    ) as object;
    expect(getter).not.toHaveBeenCalled();
    expect(Object.getOwnPropertyDescriptor(masked, 'lazy')?.get).toBe(getter);
  });

  it.each([
    ['Date', new Date(0)],
    ['Buffer', Buffer.from('x')],
    ['자체 inspect', { [inspect.custom]: () => 'own' }],
  ])('%s 는 그대로 돌려준다', (_name, value) => {
    expect(maskLogValue(value)).toBe(value);
  });

  it('순환 참조는 사본에서도 순환한다', () => {
    const loop: Record<string, unknown> = { token: 'fake-1' };
    loop.self = loop;
    const masked = maskLogValue(loop) as Record<string, unknown>;
    expect(masked.self).toBe(masked);
    expect(masked.token).toBe('***');
  });

  describe('찍는 개수를 넘는 묶음', () => {
    const size = PRINTED_ITEMS + 1;

    it('배열은 길이를 유지하고 찍는 만큼만 옮긴다', () => {
      const masked = maskLogValue(
        Array.from({ length: size }, () => 'secret=fake-1'),
      ) as unknown[];
      expect(masked).toHaveLength(size);
      expect(masked[PRINTED_ITEMS - 1]).toBe('***');
      expect(PRINTED_ITEMS in masked).toBe(false);
    });

    it('Map 과 Set 은 옮기지 않은 개수를 적는다', () => {
      const keys = Array.from({ length: size }, (_, i) => `k${i}`);
      const map = maskLogValue(new Map(keys.map((k) => [k, k]))) as Map<
        string,
        unknown
      >;
      const set = maskLogValue(new Set(keys)) as Set<unknown>;
      expect(map.size).toBe(PRINTED_ITEMS);
      expect(map.get('[Truncated]')).toBe('2 more items');
      expect(set.size).toBe(PRINTED_ITEMS);
      expect([...set].at(-1)).toBe('[Truncated] 2 more items');
    });

    it('찍는 개수와 같으면 모두 옮긴다', () => {
      const keys = Array.from({ length: PRINTED_ITEMS }, (_, i) => `k${i}`);
      expect(maskLogValue(new Set(keys))).toEqual(new Set(keys));
      const map = new Map(keys.map((k) => [k, k]));
      expect(maskLogValue(map)).toEqual(map);
    });
  });

  describe('한 번에 읽는 양', () => {
    it('한도를 넘으면 표식을 남기고 나머지 속성은 옮기지 않는다', () => {
      const chunk = 'a'.repeat(10_000);
      const fields = Math.ceil(LOG_MASK_BUDGET_CHARS / chunk.length) + 5;
      const masked = maskLogValue(
        Object.fromEntries(
          Array.from({ length: fields }, (_, i) => [`f${i}`, chunk]),
        ),
      ) as Record<string, string>;
      const values = Object.values(masked);
      expect(values[0]).toBe(chunk);
      expect(values.at(-1)).toBe('[Truncated]');
      expect(values.filter((v) => v === '[Truncated]')).toHaveLength(1);
      expect(values.length).toBeLessThan(fields);
    });

    it('짧은 값이 아주 많아도 멈춘다', () => {
      const masked = maskLogValue(
        Object.fromEntries(Array.from({ length: 50_000 }, (_, i) => [i, i])),
      ) as object;
      expect(Object.keys(masked).length).toBeLessThan(5_000);
    });

    it('한도를 넘긴 뒤에는 더 읽지 않는다', () => {
      const budget = new LogMaskBudget();
      expect(budget.chargeText(LOG_MASK_BUDGET_CHARS + 1)).toBe(false);
      expect(budget.chargeText(1)).toBe(false);
      expect(new LogMaskBudget().chargeText(1)).toBe(true);
    });

    it('안쪽 항목을 셀 몫이 모자란 배열 · 객체는 통째로 표식이 된다', () => {
      for (const value of [[1], { a: 1 }]) {
        const budget = new LogMaskBudget();
        expect(budget.chargeText(LOG_MASK_BUDGET_CHARS)).toBe(true);
        expect(maskLogEntry('value', value, budget)).toBe('[Truncated]');
      }
    });
  });
});
