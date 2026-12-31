import { In } from 'typeorm';
import {
  approvedSignal,
  makeSopApprovalManager,
} from '../__test-utils__/sop-approval-manager';
import type { GraphEdge } from '../graph/graph-builder';
import {
  closeRestartedSopApprovals,
  loadOutOfScopePortFields,
  sopApprovalReadyToApply,
  sopApprovalTurnInputOf,
  sopResumeInputOf,
  sopRetryClaimWriteOf,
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

describe('sopResumeInputOf — 결정 신호로 돌릴 턴의 입력', () => {
  const SOP_NODE = { id: 'node-sop', type: 'sop_agent' };
  const SIGNAL = { type: 'sop_approval', approvalRequestId: 'apr-1' } as const;
  const target = { executionId: 'exec-1', isRetry: false };

  it('저장된 결정을 요청 ID 와 함께 싣는다', async () => {
    await expect(
      sopResumeInputOf(
        makeSopApprovalManager(approvedSignal()) as never,
        SOP_NODE,
        SIGNAL,
        target,
      ),
    ).resolves.toEqual({
      source: 'sop_approval',
      message: 'apr-1',
      approval: { approvalRequestId: 'apr-1', decision: 'approved' },
    });
  });

  it('반영할 수 없는 결정이면 결정 없이 턴의 입력만 돌려준다', async () => {
    const applied = approvedSignal({ appliedAt: APPLIED, result: 'executed' });
    const inputOf = (isRetry: boolean) =>
      sopResumeInputOf(
        makeSopApprovalManager(applied) as never,
        SOP_NODE,
        SIGNAL,
        { ...target, isRetry },
      );

    await expect(inputOf(false)).resolves.toEqual({
      source: 'sop_approval',
      message: 'apr-1',
    });
    await expect(inputOf(true)).resolves.toHaveProperty('approval');
  });

  it.each([
    ['다른 노드', { ...SOP_NODE, type: 'ai_agent' }, SIGNAL],
    ['다른 신호', SOP_NODE, { type: 'button_click', buttonId: 'b1' } as const],
  ])('%s 면 조회하지 않고 null 이다', async (_label, node, action) => {
    const manager = makeSopApprovalManager(approvedSignal());

    await expect(
      sopResumeInputOf(manager as never, node, action, target),
    ).resolves.toBeNull();
    expect(manager.query).not.toHaveBeenCalled();
  });
});

describe('closeRestartedSopApprovals — 처음부터 다시 돌릴 때 닫기', () => {
  function restartDb(sopNodeIds: string[]) {
    const manager = makeSopApprovalManager(null);
    const findBy = jest
      .fn()
      .mockResolvedValue(sopNodeIds.map((id) => ({ id })));
    const transaction = jest.fn((run: (m: unknown) => Promise<void>) =>
      run(manager),
    );
    const db = { nodes: { findBy }, dataSource: { transaction } } as never;
    return { db, manager, findBy, transaction };
  }

  it('SOP 노드마다 한 트랜잭션에서 닫는다', async () => {
    const { db, manager, findBy, transaction } = restartDb(['n-1', 'n-2']);

    await closeRestartedSopApprovals(db, 'exec-1', ['n-1', 'n-2', 'n-3']);

    expect(findBy).toHaveBeenCalledWith({
      id: In(['n-1', 'n-2', 'n-3']),
      type: 'sop_agent',
    });
    expect(transaction).toHaveBeenCalledTimes(1);
    expect(manager.closed()).toEqual([
      ['exec-1', 'n-1', 'execution_ended'],
      ['exec-1', 'n-2', 'execution_ended'],
    ]);
  });

  it('SOP 노드가 없으면 트랜잭션을 열지 않고 노드가 없으면 조회도 하지 않는다', async () => {
    const { db, findBy, transaction } = restartDb([]);

    await closeRestartedSopApprovals(db, 'exec-1', []);
    expect(findBy).not.toHaveBeenCalled();

    await closeRestartedSopApprovals(db, 'exec-1', ['n-3']);
    expect(findBy).toHaveBeenCalledTimes(1);
    expect(transaction).not.toHaveBeenCalled();
  });
});

describe('sopRetryClaimWriteOf — 재시도가 다시 열 요청', () => {
  it('실패한 행의 요청을 새 행으로 옮겨 연다', async () => {
    const manager = makeSopApprovalManager(null);

    await sopRetryClaimWriteOf('sop_agent', {
      fromNodeExecutionId: 'ne-failed',
      toNodeExecutionId: 'ne-new',
    })?.(manager as never);

    expect(manager.query.mock.calls.length).toBeGreaterThan(0);
    for (const [, params] of manager.query.mock.calls) {
      expect(params).toEqual(['ne-failed', 'ne-new']);
    }
  });

  it.each([
    ['다른 노드', 'ai_agent', 'ne-failed'],
    ['실패한 행의 ID 가 없는 옛 재시도', 'sop_agent', undefined],
  ])('%s 면 없다', (_label, nodeType, fromNodeExecutionId) => {
    expect(
      sopRetryClaimWriteOf(nodeType, {
        fromNodeExecutionId,
        toNodeExecutionId: 'ne-new',
      }),
    ).toBeUndefined();
  });
});

describe('loadOutOfScopePortFields', () => {
  const loadEdges = jest.fn(async () => new Map<string, GraphEdge[]>());
  beforeEach(() => loadEdges.mockClear());

  it('SOP 에이전트 노드만 연결선을 읽는다', async () => {
    await expect(
      loadOutOfScopePortFields({ id: 'n', type: 'ai_agent' }, loadEdges),
    ).resolves.toEqual({});
    expect(loadEdges).not.toHaveBeenCalled();

    await expect(
      loadOutOfScopePortFields({ id: 'n', type: 'sop_agent' }, loadEdges),
    ).resolves.toEqual({ outOfScopePortConnected: false });
    expect(loadEdges).toHaveBeenCalledTimes(1);
  });

  it('`out_of_scope` 포트에서 나가는 연결선이 있으면 이어졌다고 돌려준다', async () => {
    const edge = {
      sourceNodeId: 'n',
      sourcePort: 'out_of_scope',
      targetNodeId: 'm',
      targetPort: 'input',
    };
    loadEdges.mockResolvedValueOnce(new Map([['n', [edge]]]));

    await expect(
      loadOutOfScopePortFields({ id: 'n', type: 'sop_agent' }, loadEdges),
    ).resolves.toEqual({ outOfScopePortConnected: true });
  });
});
