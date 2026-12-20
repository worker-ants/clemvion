import {
  isSopTraceFieldDropped,
  sanitizeSopTraceData,
} from './sop-trace-sanitize';
import {
  SOP_TRACE_ARRAY_LIMIT,
  SOP_TRACE_DATA_BYTE_LIMIT,
  SOP_TRACE_STRING_LIMIT,
} from './sop-trace-event.types';

/** 저장 크기. 「행 크기 상한」 4 는 UTF-8 JSON 으로 잰다. */
function bytesOf(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8');
}

/** 문자열 상한에 걸리지 않는 ASCII 문자열 여러 개로 대략 `bytes` 바이트가 되는 객체 */
function filler(bytes: number): Record<string, string> {
  const out: Record<string, string> = {};
  let left = bytes;
  for (let index = 0; left > 0; index += 1) {
    const size = Math.min(left, 1500);
    out[`p${index}`] = 'x'.repeat(size);
    left -= size;
  }
  return out;
}

/** `data` 에 ASCII 문자열 필드 `pad` 를 더해 직렬화 크기를 정확히 `bytes` 로 맞춘다. */
function padTo(
  data: Record<string, unknown>,
  bytes: number,
): Record<string, unknown> {
  const base = bytesOf({ ...data, pad: '' });
  const size = bytes - base;
  if (size < 0 || size > SOP_TRACE_STRING_LIMIT) {
    throw new Error(`pad 길이 ${size} 로는 ${bytes} 바이트를 맞출 수 없다`);
  }
  return { ...data, pad: 'x'.repeat(size) };
}

describe('sanitizeSopTraceData — 자르기', () => {
  it('2,000자를 넘는 문자열만 자르고 그 경로를 truncated 에 적는다', () => {
    // 자른 뒤에도 data 가 16 KiB 를 넘지 않게 한글은 한 자리에만 쓴다.
    const long = 'ㄱ'.repeat(SOP_TRACE_STRING_LIMIT + 5);
    const exact = 'n'.repeat(SOP_TRACE_STRING_LIMIT);
    const out = sanitizeSopTraceData({
      input: { kind: 'message', text: long },
      args: { memo: { value: exact, source: 'user' } },
      calls: [
        { operation: 'GET /a' },
        { operation: 'x'.repeat(SOP_TRACE_STRING_LIMIT + 5) },
      ],
    });

    expect((out.input as { text: string }).text).toBe(
      'ㄱ'.repeat(SOP_TRACE_STRING_LIMIT),
    );
    expect((out.args as { memo: { value: string } }).memo.value).toBe(exact);
    expect((out.calls as { operation: string }[])[1].operation).toHaveLength(
      SOP_TRACE_STRING_LIMIT,
    );
    expect(out.truncated).toEqual(['input.text', 'calls[1].operation']);
  });

  it('코드 포인트로 세어 서로게이트 쌍을 가르지 않는다', () => {
    const emoji = '😀'.repeat(SOP_TRACE_STRING_LIMIT + 1);
    const out = sanitizeSopTraceData({ text: emoji });

    const text = out.text as string;
    expect(Array.from(text)).toHaveLength(SOP_TRACE_STRING_LIMIT);
    expect(text).toBe('😀'.repeat(SOP_TRACE_STRING_LIMIT));
    expect(out.truncated).toEqual(['text']);
  });

  it('UTF-16 길이는 한도를 넘어도 코드 포인트가 한도 이하면 자르지 않는다', () => {
    const emoji = '😀'.repeat(SOP_TRACE_STRING_LIMIT);
    const out = sanitizeSopTraceData({ text: emoji });

    expect(out.text).toBe(emoji);
    expect(out).not.toHaveProperty('truncated');
  });

  it('자른 것이 없으면 truncated 를 싣지 않고 입력을 바꾸지 않는다', () => {
    const data = { reason: 'completed', stages: { reply: 3 }, list: [1, 'a'] };
    const before = structuredClone(data);
    const out = sanitizeSopTraceData(data);

    expect(out).toEqual(before);
    expect(out).not.toHaveProperty('truncated');
    expect(data).toEqual(before);
  });

  it('잘라도 입력 객체는 그대로 둔다', () => {
    const data = { text: 'x'.repeat(SOP_TRACE_STRING_LIMIT + 1) };
    sanitizeSopTraceData(data);

    expect(data.text).toHaveLength(SOP_TRACE_STRING_LIMIT + 1);
  });
});

describe('sanitizeSopTraceData — 배열 상한', () => {
  it('항목 50개는 그대로 두고 51개면 앞 50개만 남기고 그 경로를 적는다', () => {
    const fifty = Array.from({ length: SOP_TRACE_ARRAY_LIMIT }, (_, i) => i);
    const fiftyOne = Array.from(
      { length: SOP_TRACE_ARRAY_LIMIT + 1 },
      (_, i) => `v${i}`,
    );
    const out = sanitizeSopTraceData({ shortlist: fifty, offered: fiftyOne });

    expect(out.shortlist).toEqual(fifty);
    expect(out.offered).toEqual(fiftyOne.slice(0, SOP_TRACE_ARRAY_LIMIT));
    expect(out.truncated).toEqual(['offered']);
  });

  it('깊이와 상관없이 모든 배열에 걸고 배열 항목은 [번호] 로 적는다', () => {
    const long = Array.from(
      { length: SOP_TRACE_ARRAY_LIMIT + 10 },
      (_, i) => i,
    );
    const out = sanitizeSopTraceData({
      calls: [{ rows: long }],
      grid: [[1], long],
    });

    expect((out.calls as { rows: number[] }[])[0].rows).toEqual(
      long.slice(0, SOP_TRACE_ARRAY_LIMIT),
    );
    expect((out.grid as number[][])[0]).toEqual([1]);
    expect((out.grid as number[][])[1]).toHaveLength(SOP_TRACE_ARRAY_LIMIT);
    expect(out.truncated).toEqual(['calls[0].rows', 'grid[1]']);
  });

  it('남은 항목 안의 문자열은 자르고 잘라 낸 항목 안의 자리는 적지 않는다', () => {
    const long = 'ㄱ'.repeat(SOP_TRACE_STRING_LIMIT + 1);
    const items = Array.from({ length: SOP_TRACE_ARRAY_LIMIT + 2 }, () => 'a');
    items[1] = long;
    items[SOP_TRACE_ARRAY_LIMIT + 1] = long;
    const out = sanitizeSopTraceData({ items });

    const kept = out.items as string[];
    expect(kept).toHaveLength(SOP_TRACE_ARRAY_LIMIT);
    expect(Array.from(kept[1])).toHaveLength(SOP_TRACE_STRING_LIMIT);
    expect(out.truncated).toEqual(['items', 'items[1]']);
  });

  it('배열을 잘라도 입력 배열은 그대로 둔다', () => {
    const offered = Array.from(
      { length: SOP_TRACE_ARRAY_LIMIT + 1 },
      (_, i) => i,
    );
    sanitizeSopTraceData({ offered });

    expect(offered).toHaveLength(SOP_TRACE_ARRAY_LIMIT + 1);
  });

  it('다른 realm 에서 만든 일반 객체(structuredClone 사본)에도 건다', () => {
    const long = Array.from({ length: SOP_TRACE_ARRAY_LIMIT + 1 }, (_, i) => i);
    const data = structuredClone({ nested: { long } });
    const out = sanitizeSopTraceData(data);

    expect((out.nested as { long: number[] }).long).toHaveLength(
      SOP_TRACE_ARRAY_LIMIT,
    );
    expect(out.truncated).toEqual(['nested.long']);
  });

  it('Date 같은 일반 객체가 아닌 값은 내려가지 않고 그대로 둔다', () => {
    const at = new Date('2026-12-18T00:00:00.000Z');
    const out = sanitizeSopTraceData({ at });

    expect(out.at).toBe(at);
    expect(out).not.toHaveProperty('truncated');
  });
});

describe('sanitizeSopTraceData — data 크기 상한', () => {
  it('직렬화 크기가 정확히 16 KiB 면 지우지 않는다', () => {
    const data = padTo({ a: filler(14_500) }, SOP_TRACE_DATA_BYTE_LIMIT);
    expect(bytesOf(data)).toBe(SOP_TRACE_DATA_BYTE_LIMIT);

    const out = sanitizeSopTraceData(data);

    expect(out).toEqual(data);
    expect(out).not.toHaveProperty('truncated');
  });

  it('1바이트라도 넘으면 가장 큰 최상위 필드를 지우고 그 키를 적는다', () => {
    const data = padTo({ a: filler(14_500) }, SOP_TRACE_DATA_BYTE_LIMIT + 1);
    const before = structuredClone(data);

    const out = sanitizeSopTraceData(data);

    expect(out).toEqual({ pad: data.pad, truncated: ['a'] });
    expect(data).toEqual(before);
  });

  it('상한 아래로 내려갈 때까지 큰 필드부터 되풀이해 지운다', () => {
    // 크기는 z > y > b > a 이고 키 이름 순서와 반대다. 하나만 지우면 아직 상한을 넘는다.
    const data = {
      a: filler(5_700),
      b: filler(5_800),
      y: filler(5_900),
      z: filler(6_000),
    };
    expect(bytesOf({ a: data.a, b: data.b, y: data.y })).toBeGreaterThan(
      SOP_TRACE_DATA_BYTE_LIMIT,
    );

    const out = sanitizeSopTraceData(data);

    expect(out).toEqual({ a: data.a, b: data.b, truncated: ['z', 'y'] });
    expect(bytesOf(out)).toBeLessThanOrEqual(SOP_TRACE_DATA_BYTE_LIMIT);
  });

  it('크기가 같은 필드는 키 이름 순서로 먼저 오는 필드를 지운다', () => {
    const data = { b: filler(9_000), a: filler(9_000), c: 'small' };
    expect(bytesOf(data.a)).toBe(bytesOf(data.b));

    const out = sanitizeSopTraceData(data);

    expect(out).toEqual({ b: data.b, c: 'small', truncated: ['a'] });
  });

  it('크기는 truncated[] 까지 넣어 잰다', () => {
    const cut = 'y'.repeat(SOP_TRACE_STRING_LIMIT);
    // 문자열을 자른 뒤의 data 가 truncated 없이 정확히 상한이 되게 맞춘다.
    const afterCut = padTo(
      { f: filler(12_600), long: cut },
      SOP_TRACE_DATA_BYTE_LIMIT,
    );
    const data = { ...afterCut, long: `${cut}y` };

    const out = sanitizeSopTraceData(data);

    expect(out).toEqual({
      long: cut,
      pad: afterCut.pad,
      truncated: ['long', 'f'],
    });
  });

  it('지운 필드 안에서 자른 자리의 경로는 남기고 truncated[] 는 지우지 않는다', () => {
    const data = {
      big: {
        text: 'z'.repeat(SOP_TRACE_STRING_LIMIT + 1),
        ...filler(16_000),
      },
      small: 'ok',
    };

    const out = sanitizeSopTraceData(data);

    expect(out).toEqual({ small: 'ok', truncated: ['big.text', 'big'] });
  });

  it('최상위 문자열을 자른 뒤 그 필드를 지우면 경로를 한 번만 적는다', () => {
    // 자른 뒤 세 필드는 크기가 같다(6,002바이트). 키 이름 순서로 s 를 지운다.
    const data = {
      s: 'ㄱ'.repeat(SOP_TRACE_STRING_LIMIT + 1),
      t: 'ㄴ'.repeat(SOP_TRACE_STRING_LIMIT),
      u: 'ㄷ'.repeat(SOP_TRACE_STRING_LIMIT),
    };

    const out = sanitizeSopTraceData(data);

    expect(out).toEqual({ t: data.t, u: data.u, truncated: ['s'] });
  });

  it('입력에 truncated 키가 있어도 버리고 이 함수가 줄인 자리만 싣는다', () => {
    const none = sanitizeSopTraceData({ truncated: 'x', a: 1 });
    expect(none).toEqual({ a: 1 });

    const cut = sanitizeSopTraceData({
      truncated: ['남의 값'],
      text: 'x'.repeat(SOP_TRACE_STRING_LIMIT + 1),
    });
    expect(cut).toEqual({
      text: 'x'.repeat(SOP_TRACE_STRING_LIMIT),
      truncated: ['text'],
    });
  });

  it('입력의 큰 truncated 값이 크기 상한을 우회하지 못한다', () => {
    const out = sanitizeSopTraceData({
      truncated: 'x'.repeat(SOP_TRACE_DATA_BYTE_LIMIT * 2),
      big: filler(SOP_TRACE_DATA_BYTE_LIMIT + 100),
    });

    expect(out).toEqual({ truncated: ['big'] });
    expect(bytesOf(out)).toBeLessThanOrEqual(SOP_TRACE_DATA_BYTE_LIMIT);
  });

  it('지울 최상위 필드가 없으면 상한을 넘어도 멈춘다', () => {
    // 긴 키 20개의 값을 모두 자르면 truncated[] 만으로 상한을 넘는다.
    const data: Record<string, string> = {};
    for (let index = 0; index < 20; index += 1) {
      data[`${'k'.repeat(1000)}${index}`] = 'x'.repeat(
        SOP_TRACE_STRING_LIMIT + 1,
      );
    }

    const out = sanitizeSopTraceData(data);

    expect(Object.keys(out)).toEqual(['truncated']);
    expect(new Set(out.truncated as string[])).toEqual(
      new Set(Object.keys(data)),
    );
    expect(out.truncated).toHaveLength(20);
    expect(bytesOf(out)).toBeGreaterThan(SOP_TRACE_DATA_BYTE_LIMIT);
  });
});

describe('sanitizeSopTraceData — 자격 증명 가림', () => {
  it('문자열 속 Bearer 토큰과 자격 증명 이름 키의 값을 가린다', () => {
    const out = sanitizeSopTraceData({
      text: '토큰은 Bearer sk-live-abc123.DEF-456 입니다',
      args: {
        apiKey: { value: 'plain-key-value', source: 'user' },
        orderNo: { value: 'A100', source: 'user' },
      },
    });

    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain('sk-live-abc123.DEF-456');
    expect(serialized).not.toContain('plain-key-value');
    expect((out.args as { orderNo: { value: string } }).orderNo.value).toBe(
      'A100',
    );
  });

  it('도구 실패의 코드 이름은 그대로 두고 자격 증명 모양 값이 오면 가린다', () => {
    const codes = {
      code: 'SOP_TOOL_AUTH_FAILED',
      sourceCode: 'INTEGRATION_NOT_CONNECTED',
    };
    expect(sanitizeSopTraceData({ ok: false, ...codes })).toEqual({
      ok: false,
      ...codes,
    });

    const leaked = sanitizeSopTraceData({
      ok: false,
      sourceCode: 'Bearer sk-live-abc123.DEF-456',
    });
    expect(JSON.stringify(leaked)).not.toContain('sk-live-abc123.DEF-456');
  });

  it('가린 뒤에 자르므로 한도 경계에 걸친 JWT 도 남지 않는다', () => {
    const header = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
    const jwt = `${header}.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U`;
    // 먼저 자르면 페이로드가 5자만 남아 JWT 패턴(각 10자 이상)에 걸리지 않는다.
    const prefix = 'a'.repeat(SOP_TRACE_STRING_LIMIT - header.length - 7) + ' ';
    const out = sanitizeSopTraceData({ text: `${prefix}${jwt} 끝` });

    expect(out.text as string).not.toContain(header);
  });
});

/** 근거: NERV `CLE-SOP-EVAL-TRACE-STORE` 「지운 필드 읽기」, REQ-SOPEVAL-030. */
describe('isSopTraceFieldDropped', () => {
  it('크기 상한으로 지운 최상위 필드만 지운 필드로 본다', () => {
    const out = sanitizeSopTraceData({
      args: filler(SOP_TRACE_DATA_BYTE_LIMIT),
      effect: 'update',
    });

    expect(out.truncated).toEqual(['args']);
    expect(isSopTraceFieldDropped(out, 'args')).toBe(true);
    expect(isSopTraceFieldDropped(out, 'effect')).toBe(false);
    // 지운 표시 없이 없는 필드는 처음부터 값이 없던 것이다.
    expect(isSopTraceFieldDropped(out, 'owner')).toBe(false);
  });

  it('뒷부분만 잘린 문자열 · 배열 · 안쪽 값은 지운 필드가 아니다', () => {
    const out = sanitizeSopTraceData({
      note: 'x'.repeat(SOP_TRACE_STRING_LIMIT + 1),
      items: Array.from({ length: SOP_TRACE_ARRAY_LIMIT + 1 }, (_, i) => i),
      input: { text: 'x'.repeat(SOP_TRACE_STRING_LIMIT + 1) },
    });

    expect(out.truncated).toEqual(['note', 'items', 'input.text']);
    for (const field of ['note', 'items', 'input', 'text']) {
      expect(isSopTraceFieldDropped(out, field)).toBe(false);
    }
  });

  it('뒷부분을 자른 뒤 크기 때문에 지운 필드는 지운 필드다', () => {
    const out = sanitizeSopTraceData({
      items: Array.from({ length: SOP_TRACE_ARRAY_LIMIT + 1 }, () =>
        'x'.repeat(500),
      ),
      ok: true,
    });

    expect(out.truncated).toEqual(['items']);
    expect(out).not.toHaveProperty('items');
    expect(isSopTraceFieldDropped(out, 'items')).toBe(true);
  });

  it.each([{}, { truncated: 'args' }, { truncated: null }])(
    'truncated 가 없거나 배열이 아닌 %j 에서는 지운 필드가 없다',
    (data) => {
      expect(isSopTraceFieldDropped(data, 'args')).toBe(false);
    },
  );
});
