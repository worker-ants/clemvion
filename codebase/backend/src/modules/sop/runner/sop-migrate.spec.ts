import type { CompiledProcedure } from '../book';
import { needsRerun, needsShapeChanged } from './sop-migrate';
import type { SopCase } from './sop-runner.types';

const procedure = (needs: Record<string, unknown>) =>
  ({ id: 'p', needs }) as unknown as CompiledProcedure;

const caseWith = (status: SopCase['status']) => ({ status }) as SopCase;

describe('needsShapeChanged', () => {
  it('옛 버전 절차를 읽지 못하면 바뀐 것으로 본다', () => {
    expect(needsShapeChanged(undefined, procedure({}))).toBe(true);
  });

  it('값이 같으면 객체 키 순서가 달라도 바뀌지 않은 것으로 본다', () => {
    const before = procedure({
      주문번호: { type: { kind: 'string' }, grounding: 'strict' },
    });
    const after = procedure({
      주문번호: { grounding: 'strict', type: { kind: 'string' } },
    });
    expect(needsShapeChanged(before, after)).toBe(false);
  });

  it('필요 값이 더해지거나 규격이 달라지면 바뀐 것이다', () => {
    const before = procedure({ a: { type: { kind: 'string' } } });
    expect(
      needsShapeChanged(
        before,
        procedure({ a: { type: { kind: 'string' } }, b: {} }),
      ),
    ).toBe(true);
    expect(
      needsShapeChanged(before, procedure({ a: { type: { kind: 'number' } } })),
    ).toBe(true);
  });
});

describe('needsRerun', () => {
  it('카드나 선택지를 다시 만들면 상태와 무관하게 다시 진행한다', () => {
    expect(needsRerun(['recompute_card'], caseWith('idle'))).toBe(true);
    expect(needsRerun(['rebuild_choice'], caseWith('pending'))).toBe(true);
  });

  it('다시 고르는 건은 진행 중일 때만 다시 진행한다', () => {
    expect(needsRerun(['reselect'], caseWith('active'))).toBe(true);
    expect(needsRerun(['reselect'], caseWith('idle'))).toBe(false);
    expect(needsRerun(['reselect'], caseWith('pending'))).toBe(false);
  });

  it('검증만 다시 하면 다시 진행하지 않는다', () => {
    expect(needsRerun(['revalidate'], caseWith('active'))).toBe(false);
  });
});
