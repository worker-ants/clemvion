import type {
  SopCaseValue,
  SopConfirmCard,
  SopPendingActionParam,
} from './sop-runner.types';
import type { SopTurnRuntime } from './sop-turn-runtime';
import { NUMBER_TEXT_CASES } from './__tests__/number-text-cases';
import {
  acceptsSource,
  cardActionParams,
  checkNeedSchema,
  hasValue,
  isComposedText,
  isCustomerStated,
  isDerivableFromSpan,
  llmActionParams,
  llmCaseValue,
  locateQuote,
  rawValue,
  rawValues,
  readResponsePath,
  visibleReferencedValues,
} from './sop-values';

describe('readResponsePath', () => {
  const output = {
    order: { id: 'A1001', items: [{ sku: 'X' }, { sku: 'Y' }] },
    rows: [[1, 2]],
  };

  it('점과 [n] 으로 읽고 빈 경로는 전체다', () => {
    expect(readResponsePath(output, 'order.id')).toBe('A1001');
    expect(readResponsePath(output, 'order.items[1].sku')).toBe('Y');
    expect(readResponsePath(output, 'rows[0][1]')).toBe(2);
    expect(readResponsePath(output, '')).toBe(output);
  });

  it('없는 경로와 프로토타입 키는 undefined 다', () => {
    expect(readResponsePath(output, 'order.missing')).toBeUndefined();
    expect(readResponsePath(output, 'order.items[5].sku')).toBeUndefined();
    expect(readResponsePath(output, 'order.toString')).toBeUndefined();
    expect(readResponsePath(output, 'order[0]')).toBeUndefined();
  });
});

describe('checkNeedSchema', () => {
  it('수는 숫자 문자열도 받아 수로 바꾼다', () => {
    expect(checkNeedSchema({ type: { kind: 'number' } }, '30,000')).toEqual({
      ok: true,
      value: 30000,
    });
    expect(checkNeedSchema({ type: { kind: 'number' } }, 'abc').ok).toBe(false);
  });

  it.each(['', '  ', ',', ' , ', ',,,', ', ,'])(
    '쉼표와 공백을 빼면 남는 것이 없는 글(%j)은 0 으로 읽지 않는다',
    (given) => {
      expect(checkNeedSchema({ type: { kind: 'number' } }, given)).toEqual({
        ok: false,
        reason: 'type',
      });
    },
  );

  it.each(NUMBER_TEXT_CASES.accepted)(
    '글 %j 은 수 %d 로 읽는다',
    (given, value) => {
      expect(checkNeedSchema({ type: { kind: 'number' } }, given)).toEqual({
        ok: true,
        value,
      });
    },
  );

  it.each([
    ...NUMBER_TEXT_CASES.rejected,
    // 규칙에 맞게 적었지만 유한한 수로 읽지 못한다.
    '9'.repeat(400),
  ])('글 %j 은 수로 읽지 않는다', (given) => {
    expect(checkNeedSchema({ type: { kind: 'number' } }, given)).toEqual({
      ok: false,
      reason: 'type',
    });
  });

  it('수로 온 값은 표기를 알 수 없어 유한한지만 본다', () => {
    const need = { type: { kind: 'number' as const } };
    for (const given of [16, 1e3, -0.5]) {
      expect(checkNeedSchema(need, given)).toEqual({ ok: true, value: given });
    }
    for (const given of [NaN, Infinity, -Infinity]) {
      expect(checkNeedSchema(need, given)).toEqual({
        ok: false,
        reason: 'type',
      });
    }
  });

  it('0 은 수로 받는다', () => {
    for (const given of [0, '0', ' 0 ']) {
      expect(checkNeedSchema({ type: { kind: 'number' } }, given)).toEqual({
        ok: true,
        value: 0,
      });
    }
  });

  it('열거는 등록한 값만 받는다', () => {
    const need = { type: { kind: 'enum' as const, values: ['불량', '변심'] } };
    expect(checkNeedSchema(need, '불량').ok).toBe(true);
    expect(checkNeedSchema(need, '기타').ok).toBe(false);
  });

  it('글은 빈 문자열을 받지 않고 불리언은 문자열 표기도 받는다', () => {
    expect(checkNeedSchema({ type: { kind: 'text' } }, '  ').ok).toBe(false);
    expect(checkNeedSchema({ type: { kind: 'boolean' } }, 'false')).toEqual({
      ok: true,
      value: false,
    });
  });
});

describe('acceptsSource · hasValue', () => {
  it('엄격한 참조값은 user · api · previous-output 만 받는다', () => {
    const strict = { grounding: 'strict' as const };
    expect(acceptsSource(strict, 'user')).toBe(true);
    expect(acceptsSource(strict, 'previous-output')).toBe(true);
    expect(acceptsSource(strict, 'llm-composed')).toBe(false);
    expect(acceptsSource(strict, 'default')).toBe(false);
    expect(acceptsSource({ grounding: 'loose' }, 'llm-composed')).toBe(true);
  });

  it('null 값은 채워지지 않은 것이다', () => {
    expect(hasValue({ value: null, source: 'user' })).toBe(false);
    expect(hasValue(undefined)).toBe(false);
    expect(hasValue({ value: 0, source: 'user' })).toBe(true);
  });

  it('채워지지 않은 값도 출처를 읽을 수 있다 (타입 — build 의 타입체크 ratchet 이 본다)', () => {
    const sourceIfEmpty = (entry: SopCaseValue | undefined) =>
      hasValue(entry) ? null : entry?.source;
    expect(sourceIfEmpty({ value: null, source: 'user' })).toBe('user');
    expect(sourceIfEmpty(undefined)).toBeUndefined();
  });
});

describe('isDerivableFromSpan', () => {
  it('글은 공백 · 대소문자를 무시하고 구간 안에서 찾는다', () => {
    expect(isDerivableFromSpan('A1001', '주문 a 1001 이요')).toBe(true);
    expect(isDerivableFromSpan('A1002', '주문 A1001')).toBe(false);
  });

  it('수는 숫자열과 한국어 단위 표기를 읽는다', () => {
    expect(isDerivableFromSpan(30000, '3만원')).toBe(true);
    expect(isDerivableFromSpan(35000, '3만 5천원')).toBe(true);
    expect(isDerivableFromSpan(120000000, '1억 2천만')).toBe(true);
    expect(isDerivableFromSpan(1500, '1,500원')).toBe(true);
    expect(isDerivableFromSpan(40000, '3만원')).toBe(false);
  });

  // 고객이 쓴 글, 글에서 읽는 수, 읽지 않는 수
  it.each<[string, number[], number[]]>([
    // 쉼표가 모두 천 단위 자리에 맞으면 수 하나다.
    ['1,500원', [1500], [1, 500]],
    ['12,345,678원이요', [12345678], [12, 345, 678]],
    ['1,500.5', [1500.5], [15005]],
    ['1,500만원', [1500, 15_000_000], [5_000_000]],
    ['1억 2,000만', [120_000_000], []],
    ['3만5,000원', [35000], []],
    // 하나라도 맞지 않으면 그 묶음의 쉼표마다 나눈다.
    ['1,5개 주세요', [1, 5], [15, 1.5]],
    ['3,5번 상품이요', [3, 5], [35, 3.5]],
    ['1,2,3번이요', [1, 2, 3], [12, 23, 123]],
    ['1,0000원', [1, 0], [10000]],
    ['12345,678', [12345, 678], [12345678]],
    ['1,500,5', [1, 500, 5], [1500, 15005]],
    ['1,5.5', [1, 5.5], [15.5, 1.5]],
    ['1.5,200', [1.5, 200], [1.52]],
    // 한국어 단위 묶음도 같은 규칙으로 나눈다.
    ['3,5만원', [3, 5, 50000], [35, 35000, 350000]],
    ['3만 5,6천원', [30005, 6000], [86000, 36000]],
    // 끝에 붙은 쉼표는 수에 넣지 않는다.
    ['3, 그리고요', [3], []],
    ['1,500, 2개', [1500, 2], [1, 500, 15002]],
    // 소수에 붙은 한국어 단위는 소수까지 한 수로 읽는다. 소수나 점 뒤의 숫자를 따로 읽지 않는다.
    ['1.5만원이요', [15000], [1.5, 1, 5, 50000]],
    ['2.5천원', [2500], [2.5, 5000]],
    ['1.5억', [150_000_000], [1.5, 500_000_000]],
    ['2.5천만원', [25_000_000], [2.5, 2500, 50_000_000]],
    ['1.5만 3천원', [18000, 3], [1.5, 15000, 53000]],
    ['1억 2.5천만', [125_000_000, 1], [2.5, 150_000_000]],
    ['3만 500.5원', [30500.5, 3, 500.5], [30500]],
    ['1.25천원', [1250], [1.25, 25000]],
    ['1.2345천', [1234.5], [1.2345]],
    // 띄어 쓰면 다음 낱말의 첫 글자일 수 있어 소수도 읽는다.
    ['1.5 만원', [15000, 1.5], [50000]],
    // 「만족」 의 「만」 도 단위로 보아 45000 까지 읽는 것은 알고 두는 비용이다.
    ['별점 4.5 만족해요', [4.5, 45000], [5, 50000]],
    // 부동소수점으로 곱하면 오차가 남는 소수
    ['1.1만', [11000], [1.1]],
    ['2.3만', [23000], [2.3]],
    ['1.15억', [115_000_000], [1.15]],
    ['0.07만', [700], [0.07]],
    // 정수에 붙은 단위는 앞의 숫자도 따로 읽는다.
    ['1만 5천원', [15000, 1, 5], [10000, 5000]],
    // 앞에 나온 것과 같거나 더 큰 단위가 다시 나오면 거기서 새 수를 읽는다.
    ['3만 5만원', [30000, 50000, 3, 5], [80000]],
    ['3만5만원', [30000, 50000], [80000]],
    ['1.5만 2.5만', [15000, 25000], [40000, 1.5, 2.5]],
    ['1만 2만 3만', [10000, 20000, 30000], [60000, 30001]],
    ['3만 5만 2천원', [30000, 52000], [80000, 82000]],
    ['3만 5천 2천원', [35000, 2000], [37000, 5000]],
    ['5백 3천원', [500, 3000], [3500]],
    ['1만 2억', [10000, 200_000_000], [200_010_000]],
    ['5만 3천만원', [50000, 30_000_000], [30_050_000]],
    // 만 · 억은 바로 앞의 천 · 백 · 십까지 함께 곱한다. 되풀이가 아니다.
    ['3천 5백만원', [35_000_000], [3000, 5_000_000]],
    ['1천 200만원', [12_000_000], [1000, 2_000_000]],
    ['2억 3천만 5천원', [230_005_000], [200_000_000, 30_000_000]],
    // 부호는 처음 · 공백 · 여는 괄호 뒤에서 숫자에 바로 붙었을 때만 부호다.
    ['-3도', [-3], [3]],
    ['온도는 -3도요', [-3], [3]],
    ['잔액(-3)', [-3], [3]],
    ['「-3」', [-3], [3]],
    ['+3', [3], [-3]],
    ['-1,500원', [-1500], [1500, 500, -1, 1]],
    ['-1,5', [-1, 5], [1, -5, -15]],
    ['-1.5만원', [-15000], [15000, -1.5, 1.5]],
    ['-3만 5천원', [-35000, -3, 5], [35000, 3, -30000, -5]],
    ['-3만 5만원', [-30000, 50000, -3, 5], [30000, -50000, 20000, -80000]],
    ['3만 -5천원', [30000, -5000, 3, -5], [25000, 35000, 5000, 5]],
    ['1,500.5만', [15_005_000], [1500.5, 1500, 50000]],
    ['3-5개', [3, 5], [-5, -3]],
    ['3만-5만원', [30000, 50000, 3, 5], [-50000, -5, 80000]],
    ['010-1234-5678', [10, 1234, 5678], [-1234, -5678]],
    ['A-3', [3], [-3]],
    ['2026-12-25', [2026, 12, 25], [-12, -25]],
    ['- 3개', [3], [-3]],
    ['--3', [3], [-3]],
    ['−3도', [3], [-3]],
  ])('「%s」에서 수 %j 을 읽고 %j 은 읽지 않는다', (span, read, notRead) => {
    const derivable = (value: number) => isDerivableFromSpan(value, span);
    expect(read.filter((value) => !derivable(value))).toEqual([]);
    expect(notRead.filter(derivable)).toEqual([]);
  });

  // 고객이 쓴 글, 근거로 받은 구간, 읽는 수, 읽지 않는 수
  it.each<[string, string, number[], number[]]>([
    // 구간이 붙여 쓴 수의 가운데를 자르면 그 수 전체를 읽는다.
    ['-3도예요', '3도', [-3], [3]],
    ['잔액(-3)이요', '3', [-3], [3]],
    ['15개 주세요', '5개', [15], [5]],
    ['15개 주세요', '1', [15], [1]],
    ['1,500원이요', '500원', [1500], [500]],
    ['12.5cm요', '5cm', [12.5], [5]],
    ['1.5만원이요', '5만원', [15000], [5, 50000]],
    ['1.5만원이요', '1.5', [15000], [1.5]],
    ['3만5천원이요', '5천원', [35000, 5], [5000]],
    ['15개에서 25개로', '5개에서 2', [15, 25], [5, 2]],
    // 구간의 처음에 있는 붙임표도 앞 글자를 보고 부호인지 가린다.
    ['3-5개 주세요', '-5개', [5], [-5, 3]],
    ['A-3이요', '-3', [3], [-3]],
    ['온도는 -3도요', '-3도', [-3], [3]],
    // 자르지 않은 구간은 그대로 읽는다. 띄어 쓴 옆의 수는 읽지 않는다.
    ['3-5개 주세요', '5개', [5], [-5, 3]],
    ['5만 2개 주세요', '5만', [50000, 5], [2, 50002]],
    ['3만 5천원이요', '5천원', [5000, 5], [3, 35000]],
    ['3개, 5개 주세요', '3개', [3], [5]],
  ])(
    '「%s」의 「%s」에서 수 %j 을 읽고 %j 은 읽지 않는다',
    (text, quote, read, notRead) => {
      const start = text.indexOf(quote);
      const derivable = (value: number) =>
        isDerivableFromSpan(value, text, start, start + quote.length);
      expect(read.filter((value) => !derivable(value))).toEqual([]);
      expect(notRead.filter(derivable)).toEqual([]);
    },
  );

  // 근거 구간은 고객 메시지 전체일 수 있다. 시간은 부하에 따라 흔들려서 수로 바꾼 글자 수를 센다. 한 수의 조각이 많아야
  // 열둘이라 소수부를 맞춰 늘린 글자까지 글 길이의 13배를 넘지 않는다. 되풀이를 한 수로 읽으면 천 배가 넘는다.
  // 구간을 넓히고 쉼표를 지우는 정규식의 비용은 여기서 세지 않는다.
  it.each([
    [
      '되풀이되는 단위와 긴 소수부',
      '1만'.repeat(2_000) + `1.${'1'.repeat(4_000)}`,
    ],
    [
      '되풀이되는 작은 단위와 긴 소수부',
      '1천'.repeat(2_000) + `1.${'1'.repeat(4_000)}`,
    ],
    [
      '가장 긴 묶음과 긴 소수부의 되풀이',
      `1천1백1십1억1천1백1십1만1천1백1십1.${'1'.repeat(75)} `.repeat(80),
    ],
    ['소수의 되풀이', '1.1만'.repeat(2_000)],
    ['긴 숫자', '1'.repeat(8_000)],
  ])('%s: 수로 바꾸는 글자 수가 글 길이에 비례한다', (_shape, text) => {
    const realNumber = globalThis.Number;
    let converted = 0;
    globalThis.Number = new Proxy(realNumber, {
      apply(target, self, args: unknown[]) {
        converted += String(args[0]).length;
        return Reflect.apply(target, self, args) as unknown;
      },
    });
    try {
      isDerivableFromSpan(-1, text);
    } finally {
      globalThis.Number = realNumber;
    }
    // 하나도 세지 않았으면 세는 방법이 구현과 어긋난 것이다.
    expect(converted).toBeGreaterThan(0);
    expect(converted).toBeLessThanOrEqual(13 * text.length);
  });

  it('날짜는 그 문자열이나 월 · 일 숫자로 확인한다', () => {
    expect(isDerivableFromSpan('2026-11-29', '11월 29일에 샀어요')).toBe(true);
    expect(isDerivableFromSpan('2026-11-29', '어제 샀어요')).toBe(false);
  });

  it('빈 구간은 근거가 아니다', () => {
    expect(isDerivableFromSpan(true, ' ')).toBe(false);
    expect(isDerivableFromSpan(true, '네')).toBe(true);
  });
});

describe('locateQuote', () => {
  // 자리를 고르는 규칙은 `sop-llm.output.spec.ts` 의 `readExtract` 가 본다. 여기서는 메시지에서 읽은 글자 수만 본다.
  // `indexOf` 와 `matchAll` 은 훑은 글자를, 자리로 읽기는 한 글자씩 센다. 셀 수 없는 방법으로 읽으면 실패한다.
  // 상한 5배는 처음 자리 찾기 1배, 수 찾기 1배, 되풀이되는 자리 찾기 3배다.
  it.each([
    ['긴 숫자에서 한 글자', '1'.repeat(8_000), '1'],
    ['긴 숫자에서 절반', '1'.repeat(8_000), '1'.repeat(4_000)],
    ['되풀이되는 수에서 한 글자', '11 '.repeat(2_500), '1'],
    [
      '되풀이되는 수에서 앞뒤 수를 자른 절반',
      '11 '.repeat(2_500),
      `1 ${'11 '.repeat(1_250)}1`,
    ],
  ])('%s: 읽는 글자 수가 글 길이에 비례한다', (_shape, text, quote) => {
    let read = 0;
    const readers: Record<PropertyKey, unknown> = {
      length: text.length,
      indexOf: (needle: string, from = 0) => {
        const at = text.indexOf(needle, from);
        read += at < 0 ? text.length - from : at - from + needle.length;
        return at;
      },
      matchAll: (pattern: RegExp) => {
        read += text.length;
        return text.matchAll(pattern);
      },
    };
    const counted = new Proxy(Object(text) as object, {
      get(_target, key) {
        if (typeof key === 'string' && /^\d+$/.test(key)) {
          read++;
          return text[Number(key)];
        }
        if (Object.hasOwn(readers, key)) return readers[key];
        throw new Error(`읽은 글자를 셀 수 없다: ${String(key)}`);
      },
    }) as unknown as string;

    expect(locateQuote(counted, quote)).toEqual(locateQuote(text, quote));
    expect(read).toBeLessThanOrEqual(5 * text.length);
  });
});

describe('visibleReferencedValues', () => {
  const values = {
    상태: { value: '결제완료', source: 'api' as const },
    메모: { value: '보류', source: 'api' as const, internal: true },
  };

  it('조건이 참조한 값 가운데 내부용 값을 뺀다', () => {
    expect(
      visibleReferencedValues({ 상태: '결제완료', 메모: '보류' }, values),
    ).toEqual({ 상태: '결제완료' });
  });

  it('요청 건 값에 없는 이름은 내부용인지 모르므로 싣지 않는다', () => {
    expect(
      visibleReferencedValues({ 상태: '결제완료', 사유: '단순 변심' }, values),
    ).toEqual({ 상태: '결제완료' });
    expect(visibleReferencedValues({ toString: 'x' }, values)).toEqual({});
  });
});

/**
 * 확인 카드 · LLM 입력에 싣는 보류 action 값. 목록에서 고른 내부용 값은 그 자리에 고른 행을 싣는다.
 * 근거: NERV `CLE-SOP-TURN-HITL-CARD` 「고른 행 표시」, Task `CLE-T-SKZ5C5`.
 */
describe('cardActionParams · llmActionParams', () => {
  const param = (
    value: unknown,
    extra: Partial<SopPendingActionParam> = {},
  ): SopPendingActionParam => ({
    value,
    source: 'api',
    label: 'itemCode',
    aiGenerated: false,
    needsReview: false,
    ...extra,
  });

  it('보이는 값은 그대로 두고 고른 행이 있는 내부용 값은 그 행으로 바꾼다', () => {
    const params = {
      orderNo: param('A100', { label: 'orderNo', source: 'user' }),
      itemCode: param('ITEM-2', {
        internal: true,
        pickedRow: { 상품명: '울 양말', 옵션: '블랙', 수량: 2 },
      }),
    };

    expect(cardActionParams(params)).toEqual({
      orderNo: params.orderNo,
      itemCode: param('울 양말 · 블랙 · 2'),
    });
    expect(llmActionParams(params)).toEqual({
      orderNo: params.orderNo,
      itemCode: param({ 상품명: '울 양말', 옵션: '블랙', 수량: 2 }),
    });
  });

  it('필드 순서대로 잇고 빈 값(null · 빈 문자열)은 건너뛰며 객체는 JSON 으로 쓴다', () => {
    const params = {
      itemCode: param('ITEM-2', {
        internal: true,
        pickedRow: {
          상품명: '울 양말',
          옵션: null,
          메모: '',
          수량: 0,
          선물: false,
          meta: { size: 'F' },
        },
      }),
    };

    expect(cardActionParams(params).itemCode.value).toBe(
      '울 양말 · 0 · false · {"size":"F"}',
    );
  });

  it('고른 행이 없거나 이을 값이 없는 내부용 값은 뺀다', () => {
    const params = {
      noRow: param('ITEM-1', { internal: true }),
      emptyRow: param('ITEM-2', {
        internal: true,
        pickedRow: { 상품명: '', 옵션: null },
      }),
    };

    expect(cardActionParams(params)).toEqual({});
    expect(llmActionParams(params)).toEqual({});
  });

  it('내부용 값의 원래 값은 어느 쪽에도 남지 않는다', () => {
    const params = {
      itemCode: param('ITEM-2', {
        internal: true,
        pickedRow: { 상품명: '울 양말' },
      }),
    };

    const text = JSON.stringify([
      cardActionParams(params),
      llmActionParams(params),
    ]);
    expect(text).not.toContain('ITEM-2');
    expect(text).not.toContain('internal');
    expect(text).not.toContain('pickedRow');
  });
});

/**
 * 응답 작성 재료의 요청 건 값 · 작성 단계의 재료에 싣는 값. 목록에서 고른 내부용 값은 그 자리에 고른 행을 싣는다.
 * 근거: NERV `CLE-SOP-TURN-VALID-ACCESS` 「LLM 에 넘기는 데이터」, `CLE-SOP-TURN-HITL-CARD` 「고른 행 표시」, Task `CLE-T-DVWQR3`.
 */
describe('llmCaseValue', () => {
  const value = (
    raw: unknown,
    extra: Partial<SopCaseValue> = {},
  ): SopCaseValue => ({ value: raw, source: 'api', ...extra });

  it('내부용이 아닌 값은 값 그대로 싣는다', () => {
    expect(llmCaseValue(value('A100', { source: 'user' }))).toBe('A100');
    expect(llmCaseValue(value({ qty: 2 }))).toEqual({ qty: 2 });
  });

  it('고른 행이 있는 내부용 값은 원래 값 대신 고른 행을 싣는다', () => {
    const row = { 상품명: '울 양말', 옵션: '블랙', 수량: 2 };
    const shown = llmCaseValue(
      value('ITEM-2', { internal: true, pickedRow: row }),
    );

    expect(shown).toEqual(row);
    expect(JSON.stringify(shown)).not.toContain('ITEM-2');
  });

  it('고른 행이 없거나 이을 값이 없는 내부용 값은 싣지 않는다', () => {
    expect(llmCaseValue(value('ITEM-1', { internal: true }))).toBeUndefined();
    expect(
      llmCaseValue(
        value('ITEM-2', {
          internal: true,
          pickedRow: { 상품명: '', 옵션: null },
        }),
      ),
    ).toBeUndefined();
  });

  it('값이 없으면 고른 행이 있어도 싣지 않는다', () => {
    expect(llmCaseValue(undefined)).toBeUndefined();
    expect(llmCaseValue(value(null))).toBeUndefined();
    expect(
      llmCaseValue(
        value(null, { internal: true, pickedRow: { 상품명: '울 양말' } }),
      ),
    ).toBeUndefined();
  });
});

/**
 * 내부용 값은 실행에만 쓰고 화면 · LLM 입력으로 보내지 않는다. 거르지 않고 보내는 코드는 타입이 막는다.
 * 근거: NERV `CLE-SOP-TURN-VALID-ACCESS` 「LLM 에 넘기는 데이터」, Task `CLE-T-3JF029`.
 *
 * jest 는 타입을 지우므로 `@ts-expect-error` 단언은 build 단계의 타입체크 ratchet(`tsconfig.json` 이 spec 을 포함한다)이
 * 본다. 타입이 느슨해지면 그 지시어가 «쓰이지 않는 지시어»(TS2578)가 되어 ratchet 이 늘어난다.
 */
describe('내부용 값을 읽는 길', () => {
  const internal = {
    value: 'ITEM-2',
    source: 'api',
    internal: true,
    label: 'itemCode',
    aiGenerated: false,
    needsReview: false,
  } as const;
  const params: Record<string, SopPendingActionParam> = { itemCode: internal };
  const values: Record<string, SopCaseValue> = { 품목코드: internal };

  it('실행 인자 모양에는 내부용 값도 그대로 싣고 값과 출처만 남긴다', () => {
    expect(rawValue(params.itemCode)).toBe('ITEM-2');
    expect(rawValues(params)).toEqual({
      itemCode: { value: 'ITEM-2', source: 'api' },
    });
    expect(rawValues(values)).toEqual({
      품목코드: { value: 'ITEM-2', source: 'api' },
    });
  });

  it('내부용인지 보지 않고 값을 읽을 수 없다 (타입 — build 의 타입체크 ratchet 이 본다)', () => {
    // @ts-expect-error — 보류 action 값은 내부용일 수 있다
    expect(params.itemCode.value).toBe('ITEM-2');
    // @ts-expect-error — 요청 건 값은 내부용일 수 있다
    expect(values.품목코드.value).toBe('ITEM-2');
  });

  it('거르지 않은 보류 action 값은 확인 카드에 실을 수 없다 (타입 — build 의 타입체크 ratchet 이 본다)', () => {
    // @ts-expect-error — `cardActionParams` 로 거른 값만 싣는다
    const leaked: SopConfirmCard['params'] = params;
    const shown: SopConfirmCard['params'] = cardActionParams(params);
    expect(Object.keys(leaked)).toEqual(['itemCode']);
    expect(shown).toEqual({});
  });

  it('거르지 않은 값은 LLM 판정 · 작성 재료에 실을 수 없다 (타입 — build 의 타입체크 ratchet 이 본다)', () => {
    const judge = jest.fn();
    const compose = jest.fn();
    const rt = { judge, compose } as unknown as SopTurnRuntime;
    const asked = {
      question: '',
      utterance: '',
      history: [],
      focus: {} as Parameters<SopTurnRuntime['judge']>[0]['focus'],
    };
    const written = { history: [], lastCustomerMessage: null };

    // @ts-expect-error — `llmActionParams` 로 거른 값만 싣는다
    void rt.judge({ ...asked, purpose: 'intent', value: params }, null);
    void rt.judge(
      { ...asked, purpose: 'intent', value: llmActionParams(params) },
      null,
    );
    void rt.compose(
      // @ts-expect-error — 재료 안쪽에 있어도 같다
      { ...written, purpose: 'card_summary', materials: { values: params } },
      null,
    );
    void rt.compose(
      // @ts-expect-error — 요청 건 값은 `llmCaseValue` 로 거른 값만 싣는다
      { ...written, purpose: 'need_text', materials: { from: values } },
      null,
    );
    void rt.compose(
      {
        ...written,
        purpose: 'need_text',
        materials: { from: { 품목코드: llmCaseValue(values.품목코드) } },
      },
      null,
    );
    expect(judge).toHaveBeenCalledTimes(2);
    expect(compose).toHaveBeenCalledTimes(3);
  });
});

const SOURCES: SopCaseValue['source'][] = [
  'user',
  'user-classified',
  'api',
  'previous-output',
  'llm-composed',
  'default',
];

describe('isComposedText', () => {
  it.each(SOURCES)(
    '출처가 %s 이고 근거 칸이 없으면 작성 글인지는 출처만 본다',
    (source) => {
      expect(isComposedText({ source })).toBe(source === 'llm-composed');
    },
  );

  it.each(SOURCES)(
    '출처가 %s 이고 근거 칸이 있으면 작성 글이 아니다',
    (source) => {
      expect(isComposedText({ source, evidence: { start: 0, end: 4 } })).toBe(
        false,
      );
    },
  );
});

describe('isCustomerStated', () => {
  it('고객이 말한 값과 고객의 말을 분류한 값만 고객의 말에서 읽은 값이다', () => {
    expect(SOURCES.filter((source) => isCustomerStated({ source }))).toEqual([
      'user',
      'user-classified',
    ]);
  });

  it.each([null, { start: 0, end: 4 }])(
    '근거 칸(%j)이 있는 llm-composed 값은 낮춘 추출 값이라 고객의 말에서 읽은 값이다',
    (evidence) => {
      expect(isCustomerStated({ source: 'llm-composed', evidence })).toBe(true);
    },
  );
});
