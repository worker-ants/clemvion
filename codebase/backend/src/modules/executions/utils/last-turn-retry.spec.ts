import { ExecutionStatus } from '../entities/execution.entity';
import { isRetryingLastTurn, retryingLastTurnSql } from './last-turn-retry';

describe('isRetryingLastTurn', () => {
  it('failed 이고 끝난 시각이 없으면 재시도 중이다', () => {
    expect(
      isRetryingLastTurn({ status: ExecutionStatus.FAILED, finishedAt: null }),
    ).toBe(true);
  });

  it('failed 이고 끝난 시각이 있으면 끝난 실행이다', () => {
    expect(
      isRetryingLastTurn({
        status: ExecutionStatus.FAILED,
        finishedAt: new Date(),
      }),
    ).toBe(false);
  });

  it.each(
    Object.values(ExecutionStatus).filter((s) => s !== ExecutionStatus.FAILED),
  )('%s 는 끝난 시각이 없어도 재시도 중이 아니다', (status) => {
    expect(isRetryingLastTurn({ status, finishedAt: null })).toBe(false);
  });
});

describe('retryingLastTurnSql', () => {
  it('별칭을 주면 두 컬럼에 모두 붙인다', () => {
    expect(retryingLastTurnSql('e')).toBe(
      "(e.status = 'failed' AND e.finished_at IS NULL)",
    );
  });

  it('별칭이 없으면 컬럼 이름만 쓴다', () => {
    expect(retryingLastTurnSql()).toBe(
      "(status = 'failed' AND finished_at IS NULL)",
    );
  });
});
