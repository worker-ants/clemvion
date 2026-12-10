import { isInProgress, isLive, isSelecting } from './sop-case-state';
import type { SopCase } from './sop-runner.types';

const item = (patch: Partial<SopCase>) =>
  ({
    status: 'active',
    procedureId: null,
    completedProcedureId: null,
    ...patch,
  }) as SopCase;

describe('요청 건 상태 술어', () => {
  it.each(['done', 'cancelled', 'handed_off'] as const)(
    '%s 는 끝난 건이다',
    (status) => {
      expect(isLive(item({ status }))).toBe(false);
      expect(isInProgress(item({ status }))).toBe(false);
    },
  );

  it('idle 은 살아 있지만 진행 중이 아니다', () => {
    expect(isLive(item({ status: 'idle' }))).toBe(true);
    expect(isInProgress(item({ status: 'idle' }))).toBe(false);
  });

  it.each(['pending', 'active', 'asking', 'awaiting_confirm'] as const)(
    '%s 는 살아 있다',
    (status) => {
      expect(isLive(item({ status }))).toBe(true);
    },
  );

  it('절차를 고르지 않았거나 마친 절차에 머물면 선택 단계다', () => {
    expect(isSelecting(item({ procedureId: null }))).toBe(true);
    expect(
      isSelecting(item({ procedureId: 'p', completedProcedureId: 'p' })),
    ).toBe(true);
    expect(
      isSelecting(item({ procedureId: 'p', completedProcedureId: null })),
    ).toBe(false);
  });
});
