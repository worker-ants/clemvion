import {
  acceptsSource,
  checkNeedSchema,
  hasValue,
  isDerivableFromSpan,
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

  it('날짜는 그 문자열이나 월 · 일 숫자로 확인한다', () => {
    expect(isDerivableFromSpan('2026-11-29', '11월 29일에 샀어요')).toBe(true);
    expect(isDerivableFromSpan('2026-11-29', '어제 샀어요')).toBe(false);
  });

  it('빈 구간은 근거가 아니다', () => {
    expect(isDerivableFromSpan(true, ' ')).toBe(false);
    expect(isDerivableFromSpan(true, '네')).toBe(true);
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
