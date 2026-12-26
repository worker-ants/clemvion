import {
  SubWorkflowRecursionLimitError,
  WorkflowForbiddenWorkspaceError,
  WorkflowNotFoundError,
} from '../../../modules/execution-engine/workflow-errors';
import { ExecutionStatus } from '../../../modules/executions/entities/execution.entity';
import type { SopWorkflowRun } from '../../../modules/sop/tool/sop-workflow-runner.port';
import type { WorkflowExecutor } from '../../core/workflow-executor.interface';
import { WorkflowExecutorSopRunner } from './sop-workflow-runner';

// 근거: [워크플로우 바인딩 「실패」 · 「시한과 취소」](CLE-SOP-TOOL-SERVICE-WF)
const WORKFLOW_ID = '44444444-4444-4444-8444-444444444444';

function request(overrides: Partial<SopWorkflowRun> = {}): SopWorkflowRun {
  return {
    workspaceId: 'ws-1',
    workflowId: WORKFLOW_ID,
    input: { parameters: { orderId: 'A100' } },
    parentExecutionId: 'exec-1',
    callerNodeExecutionId: 'ne-1',
    recursionDepth: 3,
    signal: new AbortController().signal,
    ...overrides,
  };
}

function runnerWith(executeSync: jest.Mock): WorkflowExecutorSopRunner {
  return new WorkflowExecutorSopRunner({
    executeSync,
  } as unknown as WorkflowExecutor);
}

describe('WorkflowExecutorSopRunner', () => {
  it('부른 실행 · 노드 실행 · 워크스페이스 · 깊이 · 신호를 그대로 넘긴다', async () => {
    const executeSync = jest.fn().mockResolvedValue({
      executionId: 'child-1',
      status: ExecutionStatus.COMPLETED,
      output: { ok: true },
      callerStopped: false,
    });
    const run = request();

    await expect(runnerWith(executeSync).run(run)).resolves.toEqual({
      kind: 'ended',
      executionId: 'child-1',
      completed: true,
      output: { ok: true },
      callerStopped: false,
    });
    expect(executeSync).toHaveBeenCalledTimes(1);
    expect(executeSync).toHaveBeenCalledWith(WORKFLOW_ID, run.input, {
      parentExecutionId: 'exec-1',
      parentWorkspaceId: 'ws-1',
      callerNodeExecutionId: 'ne-1',
      recursionDepth: 3,
      signal: run.signal,
    });
  });

  it.each([
    ExecutionStatus.FAILED,
    ExecutionStatus.CANCELLED,
    ExecutionStatus.RUNNING,
    ExecutionStatus.WAITING_FOR_INPUT,
  ])('자식이 %s 로 끝나면 성공이 아니고 에러 코드를 옮긴다', async (status) => {
    const result = await runnerWith(
      jest.fn().mockResolvedValue({
        executionId: 'child-1',
        status,
        output: null,
        errorCode: 'CALLER_WAIT_TIMEOUT',
        callerStopped: true,
      }),
    ).run(request());
    expect(result).toEqual({
      kind: 'ended',
      executionId: 'child-1',
      completed: false,
      output: null,
      errorCode: 'CALLER_WAIT_TIMEOUT',
      callerStopped: true,
    });
  });

  it('지워진 워크플로우와 다른 워크스페이스의 워크플로우를 가르지 않는다', async () => {
    const results = await Promise.all(
      [
        new WorkflowNotFoundError(WORKFLOW_ID),
        new WorkflowForbiddenWorkspaceError(WORKFLOW_ID, 'ws-1'),
      ].map((error) =>
        runnerWith(jest.fn().mockRejectedValue(error)).run(request()),
      ),
    );
    expect(results).toEqual([
      { kind: 'not_started', reason: 'not_found' },
      { kind: 'not_started', reason: 'not_found' },
    ]);
  });

  it('깊이 한도에 걸리면 too_deep 이다', async () => {
    await expect(
      runnerWith(
        jest.fn().mockRejectedValue(new SubWorkflowRecursionLimitError(11, 10)),
      ).run(request({ recursionDepth: 11 })),
    ).resolves.toEqual({ kind: 'not_started', reason: 'too_deep' });
  });

  it('그 밖의 예외는 자식을 만들지 못한 일시 실패로 돌려주고 던지지 않는다', async () => {
    await expect(
      runnerWith(jest.fn().mockRejectedValue(new Error('db down'))).run(
        request(),
      ),
    ).resolves.toEqual({ kind: 'not_started', reason: 'unavailable' });
  });

  it('동기 예외도 던지지 않는다', async () => {
    await expect(
      runnerWith(
        jest.fn(() => {
          throw new Error('boom');
        }),
      ).run(request()),
    ).resolves.toEqual({ kind: 'not_started', reason: 'unavailable' });
  });
});
