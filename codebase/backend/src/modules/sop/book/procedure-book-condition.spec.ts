import {
  PROCEDURE_BOOK_CONDITION_OPERATORS,
  procedureBookConditionFields,
  validateProcedureBookCondition,
} from './procedure-book-condition';

describe('validateProcedureBookCondition', () => {
  it('없는 조건식은 문제가 없다', () => {
    expect(validateProcedureBookCondition(undefined)).toEqual([]);
    expect(validateProcedureBookCondition(null)).toEqual([]);
  });

  it('리터럴과 쓸 수 있는 연산자만 쓴 식은 문제가 없다', () => {
    expect(
      validateProcedureBookCondition({
        and: [
          { '==': [{ var: 'collected.상태' }, '배송중'] },
          { '!!': { var: 'principal.userId' } },
          { has: 'collected.주문번호' },
          { hasSource: ['주문번호', 'api'] },
          { '<=': [{ daysSince: { var: '구매일' } }, 7] },
          { in: ['카드', { var: '결제수단' }] },
        ],
      }),
    ).toEqual([]);
    expect(validateProcedureBookCondition(true)).toEqual([]);
    expect(validateProcedureBookCondition('text')).toEqual([]);
  });

  it('표의 연산자는 모두 받는다', () => {
    for (const operator of PROCEDURE_BOOK_CONDITION_OPERATORS) {
      const args =
        operator === 'hasSource'
          ? ['x', 'user']
          : operator === 'var'
            ? 'x'
            : ['x'];
      expect(validateProcedureBookCondition({ [operator]: args })).toEqual([]);
    }
  });

  it('모르는 연산자는 위치와 함께 알린다', () => {
    expect(
      validateProcedureBookCondition(
        { and: [{ regex: ['a', 'b'] }] },
        'condition',
      ),
    ).toEqual(["condition.and[0]: 알 수 없는 연산자입니다 ('regex')"]);
  });

  it('키가 둘 이상이거나 없는 연산자 객체는 알린다', () => {
    expect(validateProcedureBookCondition({ var: 'a', has: 'b' })).toEqual([
      '$: 연산자 객체에는 키가 하나만 있어야 합니다 (받은 키: var, has)',
    ]);
    expect(validateProcedureBookCondition({})).toEqual([
      '$: 연산자 객체에는 키가 하나만 있어야 합니다 (받은 키: 없음)',
    ]);
  });

  it('인자 수가 틀린 연산자를 알린다', () => {
    expect(validateProcedureBookCondition({ has: ['a', 'b'] })).toEqual([
      "$: 'has' 연산자의 인자는 1~1개여야 합니다 (받은 개수: 2)",
    ]);
    expect(validateProcedureBookCondition({ hasSource: ['a'] })).toEqual([
      "$: 'hasSource' 연산자의 인자는 2~2개여야 합니다 (받은 개수: 1)",
    ]);
  });

  it('hasSource 의 둘째 인자는 값 출처 태그여야 한다', () => {
    expect(
      validateProcedureBookCondition({ hasSource: ['a', 'guess'] }),
    ).toEqual([
      '$: hasSource 의 두 번째 인자는 값 출처 태그여야 합니다 (받은 값: guess)',
    ]);
  });

  it('배열 최상위의 원소도 본다', () => {
    expect(validateProcedureBookCondition([{ nope: 1 }], 'terminal')).toEqual([
      "terminal[0]: 알 수 없는 연산자입니다 ('nope')",
    ]);
  });
});

describe('procedureBookConditionFields', () => {
  it('var · has · hasSource 의 이름을 모으고 collected. 접두어를 뗀다', () => {
    expect(
      procedureBookConditionFields({
        or: [
          { var: 'collected.주문번호' },
          { has: '상태' },
          { hasSource: ['금액', 'api'] },
          { '==': [{ var: ['수량', 0] }, 1] },
        ],
      }),
    ).toEqual(new Set(['주문번호', '상태', '금액', '수량']));
  });

  it('principal 변수는 필요한 값이 아니라서 뺀다', () => {
    expect(
      procedureBookConditionFields({
        and: [
          { var: 'principal' },
          { var: 'principal.userId' },
          { var: 'principalName' },
        ],
      }),
    ).toEqual(new Set(['principalName']));
  });

  it('숫자로 적은 이름도 글자 이름으로 모은다', () => {
    expect(
      procedureBookConditionFields({
        and: [{ var: 1 }, { has: [2] }, { hasSource: [3, 'user'] }],
      }),
    ).toEqual(new Set(['1', '2', '3']));
  });

  it('missing 은 모든 인자의 이름을 모은다', () => {
    expect(
      procedureBookConditionFields({
        or: [
          { missing: ['collected.주문번호', 1] },
          { missing: [['상태', 'principal.userId']] },
          { missing: '금액' },
        ],
      }),
    ).toEqual(new Set(['주문번호', '1', '상태', '금액']));
  });

  it('빈 이름도 모은다. 필요한 값에 없어서 경고로 드러난다', () => {
    expect(procedureBookConditionFields({ var: '' })).toEqual(new Set(['']));
  });

  it('이름이 아닌 첫 인자와 키가 여럿인 객체는 건너뛴다', () => {
    expect(procedureBookConditionFields({ var: true })).toEqual(new Set());
    expect(procedureBookConditionFields({ has: [null] })).toEqual(new Set());
    expect(procedureBookConditionFields({ missing: [] })).toEqual(new Set());
    expect(procedureBookConditionFields({ var: 'a', has: 'b' })).toEqual(
      new Set(),
    );
    expect(procedureBookConditionFields(undefined)).toEqual(new Set());
  });

  it('이름을 식으로 적으면 그 식이 읽는 값을 모은다', () => {
    expect(procedureBookConditionFields({ has: [{ var: '어느값' }] })).toEqual(
      new Set(['어느값']),
    );
  });
});
