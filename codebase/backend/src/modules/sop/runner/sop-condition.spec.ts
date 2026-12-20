import {
  conditionReadsAny,
  evaluateSopCondition,
  type SopConditionInput,
} from './sop-condition';
import type { SopCaseValue } from './sop-runner.types';

const NOW = new Date('2026-12-06T09:00:00.000Z');

function input(
  values: Record<string, unknown> = {},
  extra: Partial<SopConditionInput> = {},
): SopConditionInput {
  const caseValues: Record<string, SopCaseValue> = {};
  for (const [name, value] of Object.entries(values)) {
    caseValues[name] = { value, source: 'user' };
  }
  return { values: caseValues, principal: null, now: NOW, ...extra };
}

describe('evaluateSopCondition — 3값 판정 (CLE-SOP-TURN-CASE 「조건식 변수」)', () => {
  it('조건이 없으면 참이다', () => {
    expect(evaluateSopCondition(undefined, input()).verdict).toBe('true');
    expect(evaluateSopCondition(null, input()).verdict).toBe('true');
  });

  it('collected.<이름> 과 접두어 없는 이름은 같은 필요 값을 읽는다', () => {
    const values = input({ 상태: '배송중' });
    expect(
      evaluateSopCondition(
        { '==': [{ var: 'collected.상태' }, '배송중'] },
        values,
      ).verdict,
    ).toBe('true');
    expect(
      evaluateSopCondition({ '==': [{ var: '상태' }, '배송완료'] }, values)
        .verdict,
    ).toBe('false');
  });

  it('읽는 collected 값이 하나라도 없으면 미확정이고 없는 이름을 돌려준다', () => {
    const result = evaluateSopCondition(
      {
        and: [
          { '==': [{ var: 'collected.상태' }, '배송중'] },
          { '>': [{ var: '금액' }, 1000] },
        ],
      },
      input({ 상태: '배송완료' }),
    );
    expect(result.verdict).toBe('undecided');
    expect(result.missing).toEqual(['금액']);
  });

  it('값이 null 이어도 없는 값으로 본다', () => {
    const result = evaluateSopCondition(
      { '==': [{ var: '상태' }, null] },
      input({ 상태: null }),
    );
    expect(result.verdict).toBe('undecided');
  });

  it('has · missing 은 값이 없어도 참이나 거짓을 낸다', () => {
    expect(
      evaluateSopCondition({ has: 'collected.주문번호' }, input()).verdict,
    ).toBe('false');
    expect(
      evaluateSopCondition({ has: '주문번호' }, input({ 주문번호: 'O-1' }))
        .verdict,
    ).toBe('true');
    expect(
      evaluateSopCondition({ missing: ['주문번호', '사유'] }, input()).verdict,
    ).toBe('true');
    expect(
      evaluateSopCondition(
        { missing: ['collected.주문번호'] },
        input({ 주문번호: 'O-1' }),
      ).verdict,
    ).toBe('false');
  });

  it('hasSource 는 값의 출처를 보고, 값이 없으면 미확정이다', () => {
    const values: SopConditionInput = {
      ...input(),
      values: { 주문번호: { value: 'O-1', source: 'api' } },
    };
    expect(
      evaluateSopCondition({ hasSource: ['주문번호', 'api'] }, values).verdict,
    ).toBe('true');
    expect(
      evaluateSopCondition({ hasSource: ['주문번호', 'user'] }, values).verdict,
    ).toBe('false');
    expect(
      evaluateSopCondition({ hasSource: ['사유', 'user'] }, values).verdict,
    ).toBe('undecided');
  });

  it('숫자로 적은 이름은 글자로 적은 이름과 같은 필요 값을 읽는다', () => {
    const filled = input({ 1: '값' });
    const empty = input();
    const pairs: [unknown, unknown][] = [
      [{ '!!': { var: 1 } }, { '!!': { var: '1' } }],
      [{ has: [1] }, { has: ['1'] }],
      [{ hasSource: [1, 'user'] }, { hasSource: ['1', 'user'] }],
      [{ missing: [1] }, { missing: ['1'] }],
    ];
    expect(
      pairs.map(([number]) => evaluateSopCondition(number, filled).verdict),
    ).toEqual(['true', 'true', 'true', 'false']);
    for (const [number, text] of pairs) {
      for (const values of [filled, empty]) {
        expect(evaluateSopCondition(number, values)).toEqual(
          evaluateSopCondition(text, values),
        );
      }
    }
  });

  it('daysSince 의 오늘은 넘긴 시각이다', () => {
    const values = input({ 구매일: '2026-11-29' });
    expect(
      evaluateSopCondition(
        { '<=': [{ daysSince: { var: '구매일' } }, 7] },
        values,
      ).verdict,
    ).toBe('true');
    expect(
      evaluateSopCondition(
        { '<=': [{ daysSince: { var: '구매일' } }, 7] },
        { ...values, now: new Date('2026-12-08T09:00:00.000Z') },
      ).verdict,
    ).toBe('false');
  });

  it('daysSince 가 날짜로 읽을 수 없는 값을 받으면 미확정이다', () => {
    expect(
      evaluateSopCondition(
        { '<=': [{ daysSince: { var: '구매일' } }, 7] },
        input({ 구매일: '어제' }),
      ).verdict,
    ).toBe('undecided');
  });

  it('output.<필드> 는 넘긴 조회 출력을 읽고, 없으면 null 이다', () => {
    const output = { 상태: 'RETURN_REQUESTED' };
    expect(
      evaluateSopCondition(
        { '==': [{ var: 'output.상태' }, 'RETURN_REQUESTED'] },
        input({}, { output }),
      ).verdict,
    ).toBe('true');
    expect(
      evaluateSopCondition(
        { '==': [{ var: 'output.사유' }, null] },
        input({}, { output }),
      ).verdict,
    ).toBe('true');
  });

  it('principal 변수는 턴 맥락의 principal 을 읽고 없으면 null 이다', () => {
    expect(
      evaluateSopCondition({ '!!': { var: 'principal' } }, input()).verdict,
    ).toBe('false');
    expect(
      evaluateSopCondition(
        { '==': [{ var: 'principal.userId' }, 'm_1'] },
        input({}, { principal: { userId: 'm_1', source: null } }),
      ).verdict,
    ).toBe('true');
  });

  it('JSONLogic 연산자를 계산한다', () => {
    const values = input({ 금액: 30000, 사유: '단순 변심', 품목: ['a', 'b'] });
    const cases: [unknown, 'true' | 'false'][] = [
      [
        {
          or: [
            { '>': [{ var: '금액' }, 50000] },
            { in: ['변심', { var: '사유' }] },
          ],
        },
        'true',
      ],
      [{ if: [{ '<': [{ var: '금액' }, 10000] }, false, true] }, 'true'],
      [{ '<': [10000, { var: '금액' }, 50000] }, 'true'],
      [{ '<=': [30000, { var: '금액' }, 20000] }, 'false'],
      [{ '===': [{ '+': [{ var: '금액' }, '1000'] }, 31000] }, 'true'],
      [{ '==': [{ '-': [{ var: '금액' }] }, -30000] }, 'true'],
      [{ '==': [{ '%': [{ var: '금액' }, 7] }, 30000 % 7] }, 'true'],
      [{ '==': [{ '/': [{ '*': [{ var: '금액' }, 2] }, 4] }, 15000] }, 'true'],
      [
        { '==': [{ cat: ['사유:', { var: '사유' }] }, '사유:단순 변심'] },
        'true',
      ],
      [{ '==': [{ length: { var: '품목' } }, 2] }, 'true'],
      [{ in: ['c', { var: '품목' }] }, 'false'],
      [{ '!==': [{ var: '금액' }, '30000'] }, 'true'],
      [{ '!=': [{ var: '금액' }, '30000'] }, 'false'],
      [{ '!': { var: '품목' } }, 'false'],
    ];
    for (const [rule, expected] of cases) {
      expect([rule, evaluateSopCondition(rule, values).verdict]).toEqual([
        rule,
        expected,
      ]);
    }
  });

  it('빈 배열은 거짓으로 본다', () => {
    expect(
      evaluateSopCondition({ '!!': { var: '품목' } }, input({ 품목: [] }))
        .verdict,
    ).toBe('false');
  });

  it('조건이 참조한 실제 값을 돌려준다', () => {
    const result = evaluateSopCondition(
      {
        and: [{ '<=': [{ daysSince: { var: '구매일' } }, 7] }, { has: '사유' }],
      },
      input({ 구매일: '2026-11-01' }),
    );
    expect(result.verdict).toBe('false');
    expect(result.referenced).toEqual({ 구매일: '2026-11-01' });
  });

  it('내부용 값도 판정에 쓰고 참조한 값으로 돌려준다', () => {
    const values = input({ 상태: '결제완료' });
    const memo = { value: '보류', source: 'api', internal: true } as const;
    values.values.메모 = memo;
    const rule = {
      and: [
        { '==': [{ var: '상태' }, '결제완료'] },
        { '==': [{ var: 'collected.메모' }, '취소 가능'] },
      ],
    };

    const result = evaluateSopCondition(rule, values);

    expect(result.verdict).toBe('false');
    expect(result.referenced).toEqual({ 상태: '결제완료', 메모: '보류' });
  });

  it('모르는 연산자는 미확정으로 다룬다', () => {
    expect(evaluateSopCondition({ regex: ['a', 'b'] }, input()).verdict).toBe(
      'undecided',
    );
  });
});

describe('conditionReadsAny — 조건이 그 필요 값을 읽는가', () => {
  it.each<[string, unknown]>([
    ['var', { '==': [{ var: '상태' }, '결제완료'] }],
    ['collected 접두어', { '!!': { var: 'collected.상태' } }],
    ['기본값이 있는 var', { var: ['상태', '결제완료'] }],
    ['has', { and: [{ '==': [1, 1] }, { has: '상태' }] }],
    ['hasSource', { hasSource: ['상태', 'api'] }],
    ['missing', { '!': { missing: ['주문번호', '상태'] } }],
    ['missing 의 배열 인자', { missing: [['상태']] }],
    ['daysSince 안쪽', { '<=': [{ daysSince: { var: '상태' } }, 7] }],
    ['숫자 이름', { var: 1 }],
    ['missing 의 숫자 이름', { missing: [1] }],
    ['missing 인자 안의 중첩 연산자', { missing: [{ var: '상태' }] }],
  ])('%s 로 읽으면 참이다', (_label, rule) => {
    expect(conditionReadsAny(rule, ['사유', '상태', '1'])).toBe(true);
  });

  it.each<[string, unknown]>([
    ['조건 없음', undefined],
    ['다른 값', { has: '주문번호' }],
    ['비교하는 글이 이름과 같음', { '==': [{ var: '주문번호' }, '상태'] }],
    ['출력 필드', { '==': [{ var: 'output.상태' }, '취소'] }],
    ['principal', { '!!': { var: 'principal.상태' } }],
  ])('%s 이면 거짓이다', (_label, rule) => {
    expect(conditionReadsAny(rule, ['상태'])).toBe(false);
  });

  it('이름이 빈 글자이면 같은 빈 이름을 찾아도 읽지 않는다', () => {
    expect(conditionReadsAny({ has: '' }, [''])).toBe(false);
    expect(conditionReadsAny({ var: '' }, [''])).toBe(false);
    expect(conditionReadsAny({ missing: [''] }, [''])).toBe(false);
  });

  it('이름이 없으면 거짓이다', () => {
    expect(conditionReadsAny({ has: '상태' }, [])).toBe(false);
  });
});
