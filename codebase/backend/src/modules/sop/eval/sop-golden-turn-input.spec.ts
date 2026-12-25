import type { SopCase } from '../runner/sop-runner.types';
import { sopDecisionInput } from './sop-golden-turn-input';

function makeCase(overrides: Partial<SopCase>): SopCase {
  return {
    id: 'c1',
    concept: 'inq.delivery',
    status: 'active',
    pendingChoice: null,
    pendingAction: null,
    ...overrides,
  } as unknown as SopCase;
}

const card = {
  id: 'pa-1',
  version: 3,
  toolContractId: 'orders.cancel',
} as unknown as NonNullable<SopCase['pendingAction']>;

describe('결정 턴을 runner 입력으로 바꾸기', () => {
  it('확인과 취소는 그 개념의 확인 카드에 답한다', () => {
    const other = makeCase({ id: 'c1' });
    const target = makeCase({
      id: 'c2',
      concept: 'req.cancel',
      status: 'awaiting_confirm',
      pendingAction: card,
    });

    for (const decision of ['confirm', 'cancel'] as const) {
      expect(
        sopDecisionInput({ concept: 'req.cancel', decision }, [other, target]),
      ).toEqual({
        ok: true,
        target,
        input: {
          kind: 'confirmation',
          caseId: 'c2',
          actionId: 'pa-1',
          version: 3,
          decision,
        },
      });
    }
  });

  it('카드에서 고친 값을 함께 넘긴다', () => {
    const target = makeCase({ pendingAction: card });
    const converted = sopDecisionInput(
      { concept: null, decision: 'confirm', changes: { 수량: 2 } },
      [target],
    );
    expect(converted).toMatchObject({
      ok: true,
      input: { changes: { 수량: 2 } },
    });
  });

  it('선택은 고른 절차를 넘긴다', () => {
    const target = makeCase({
      pendingChoice: { options: ['p1', 'p2'], excluded: [], version: 1 },
    });
    expect(
      sopDecisionInput(
        { concept: null, decision: 'choose', procedureId: 'p2' },
        [target],
      ),
    ).toEqual({
      ok: true,
      target,
      input: { kind: 'choice', caseId: 'c1', procedureId: 'p2' },
    });
  });

  it('요청 건이 없으면 찾은 개념과 있는 개념을 알린다', () => {
    expect(
      sopDecisionInput({ concept: 'req.cancel', decision: 'confirm' }, [
        makeCase({}),
      ]),
    ).toEqual({
      ok: false,
      failure: {
        path: 'decision.case',
        expected: 'req.cancel',
        actual: ['inq.delivery'],
      },
    });
  });

  it('확인 카드가 없으면 요청 건 상태를 알린다', () => {
    expect(
      sopDecisionInput({ concept: null, decision: 'confirm' }, [
        makeCase({ status: 'asking' }),
      ]),
    ).toEqual({
      ok: false,
      failure: {
        path: 'decision.pendingAction',
        expected: '확인 카드',
        actual: 'asking',
      },
    });
  });
});
