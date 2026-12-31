import { NUMBER_TEXT_CASES } from '../runner/__tests__/number-text-cases';
import { checkNeedSchema } from './procedure-book-need-value';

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
