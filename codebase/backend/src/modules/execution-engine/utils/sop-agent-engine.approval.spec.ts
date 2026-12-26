import {
  approvedSignal,
  makeSopApprovalManager,
} from '../__test-utils__/sop-approval-manager';
import {
  sopApprovalReadyToApply,
  sopApprovalTurnInputOf,
} from './sop-agent-engine';

const APPLIED = new Date('2026-12-26T00:01:00.000Z');
const TARGET = { executionId: 'exec-1', nodeId: 'node-sop' };

describe('sopApprovalReadyToApply — 재개 claim 안의 확인', () => {
  const target = { executionId: 'exec-1', nodeExecutionId: 'ne-1' };
  const ready = (signal: Parameters<typeof makeSopApprovalManager>[0]) =>
    sopApprovalReadyToApply(
      makeSopApprovalManager(signal) as never,
      'apr-1',
      target,
    );

  it.each(['approved', 'rejected', 'expired'] as const)(
    '이 대기의 반영하지 않은 결정이면 참: %s',
    async (status) => {
      await expect(ready(approvedSignal({ status }))).resolves.toBe(true);
    },
  );

  it.each([
    ['행 없음', null],
    ['다른 노드 실행', approvedSignal({ nodeExecutionId: 'ne-0' })],
    ['다른 실행', approvedSignal({ executionId: 'exec-0' })],
    ['이미 반영', approvedSignal({ appliedAt: APPLIED, result: 'executed' })],
    ['반영하지 않고 닫힘', approvedSignal({ result: 'not_applied' })],
    ['결정 전', approvedSignal({ status: 'pending' })],
    ['닫힘', approvedSignal({ status: 'closed' })],
  ])('반영할 것이 없으면 거짓: %s', async (_label, signal) => {
    await expect(ready(signal)).resolves.toBe(false);
  });
});

describe('sopApprovalTurnInputOf — 결정 턴의 입력', () => {
  it('저장된 결정과 고객에게 보일 안내만 싣는다', () => {
    expect(
      sopApprovalTurnInputOf(
        approvedSignal({
          status: 'rejected',
          customerMessage: '기간이 지났습니다',
        }),
        { ...TARGET, isRetry: false },
      ),
    ).toEqual({
      approvalRequestId: 'apr-1',
      decision: 'rejected',
      customerMessage: '기간이 지났습니다',
    });
    expect(
      sopApprovalTurnInputOf(approvedSignal({ status: 'expired' }), {
        ...TARGET,
        isRetry: false,
      }),
    ).toEqual({ approvalRequestId: 'apr-1', decision: 'expired' });
  });

  it('멈춘 턴을 다시 돌릴 때는 요청이 옛 노드 실행을 가리켜도 받는다', () => {
    expect(
      sopApprovalTurnInputOf(approvedSignal({ nodeExecutionId: 'ne-old' }), {
        ...TARGET,
        isRetry: false,
      }),
    ).not.toBeNull();
  });

  it.each([
    [
      '이미 반영한 결정',
      approvedSignal({ appliedAt: APPLIED, result: 'executed' }),
    ],
    ['결과가 아직 없는 반영', approvedSignal({ appliedAt: APPLIED })],
  ])('재시도만 이미 반영한 결정을 받는다: %s', (_label, row) => {
    expect(sopApprovalTurnInputOf(row, { ...TARGET, isRetry: true })).toEqual({
      approvalRequestId: 'apr-1',
      decision: 'approved',
    });
    expect(
      sopApprovalTurnInputOf(row, { ...TARGET, isRetry: false }),
    ).toBeNull();
  });

  it.each([
    ['행 없음', null],
    ['다른 노드', approvedSignal({ nodeId: 'node-other' })],
    ['다른 실행', approvedSignal({ executionId: 'exec-0' })],
    ['결정 전', approvedSignal({ status: 'pending' })],
    ['닫힘', approvedSignal({ status: 'closed' })],
    // 담당자에게 이미 실행하지 않았다고 보였다.
    ['반영하지 않고 닫힘', approvedSignal({ result: 'not_applied' })],
  ])('재시도여도 받지 않는다: %s', (_label, row) => {
    expect(
      sopApprovalTurnInputOf(row, { ...TARGET, isRetry: true }),
    ).toBeNull();
  });
});
