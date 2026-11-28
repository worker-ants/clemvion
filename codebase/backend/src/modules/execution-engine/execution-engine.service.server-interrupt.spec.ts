import { ExecutionEngineService } from './execution-engine.service';
import {
  ExecutionStatus,
  type Execution,
} from '../executions/entities/execution.entity';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import type {
  ExecutionContext,
  NodeHandler,
} from '../../nodes/core/node-handler.interface';
import { EngineErrorCode, ErrorCode } from '../../nodes/core/error-codes';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import {
  ExecutionTimeLimitError,
  ServerShutdownInterruptedError,
} from './workflow-errors';
import { ServerAbortReason } from './server-abort';
import { mockOutput } from './__test__/mock-output';
import {
  type EngineServiceHarness,
  createEngineServiceHarness,
  executionId,
  flushPromises,
  mockHandler,
  workflowId,
} from './__test-utils__/engine-service-harness';

/**
 * ExecutionEngineService 단위 테스트: 서버 쪽 중단(시간 한도 · 안전 종료)이 돌고 있는 노드를 끊는다.
 *
 * [노드 취소] 규칙 23 · CLE-T-6WSCPE · CLE-T-ST51H4. 선형 세그먼트마다 실행 신호를 만들고 생산자 태그를 실어
 * abort 한다. 노드 실행과 실행은 `cancelled` 가 아니라 `failed` + 코드로 마감한다.
 */
describe('ExecutionEngineService — 서버 쪽 중단', () => {
  let h: EngineServiceHarness;
  let service: ExecutionEngineService;
  let handlerRegistry: NodeHandlerRegistry;
  let mockExecutionRepo: Record<string, jest.Mock>;
  let mockNodeExecutionRepo: Record<string, jest.Mock>;

  type EnginePrivate = {
    maxActiveRunningMs: number;
    segmentAbortControllers: Map<string, AbortController>;
    shutdownState: { onInterrupted: jest.Mock };
    finalizeFailedExecution: (e: Execution, err: unknown) => Promise<void>;
  };
  const priv = () => service as unknown as EnginePrivate;

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    ({ service, handlerRegistry, mockExecutionRepo, mockNodeExecutionRepo } =
      h);
    (mockHandler.execute as jest.Mock).mockClear();
  });

  const lastNodeExecSave = (nodeId: string) =>
    mockNodeExecutionRepo.save.mock.calls
      .map((c) => c[0] as Partial<NodeExecution>)
      .filter((n) => n.nodeId === nodeId)
      .pop();

  /** 실행 신호가 abort 될 때까지 기다렸다가 fetch 처럼 `signal.reason` 을 던지는 핸들러. */
  const waitForAbort = (onStart?: (ctx: ExecutionContext) => void) =>
    jest.fn(
      (_input: unknown, _config: unknown, ctx: ExecutionContext) =>
        new Promise((_resolve, reject) => {
          const signal = ctx.abortSignal;
          if (!signal) {
            reject(new Error('no abort signal on the linear path'));
            return;
          }
          // fetch 처럼 `signal.reason` 을 그대로 던진다.
          signal.addEventListener(
            'abort',
            () => reject(signal.reason as Error),
            { once: true },
          );
          onStart?.(ctx);
        }),
    );

  const useHandler = (execute: jest.Mock) => {
    const handler: NodeHandler = {
      validate: () => ({ valid: true, errors: [] }),
      execute,
    };
    handlerRegistry.register('test_node', handler);
  };

  const runAndSettle = async (waitMs = 0) => {
    const finalize = jest.spyOn(
      priv() as unknown as {
        finalizeFailedExecution: (e: Execution, err: unknown) => Promise<void>;
      },
      'finalizeFailedExecution',
    );
    await service.execute(workflowId, {}, { workspaceId: 'ws-1' });
    if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
    await flushPromises();
    await flushPromises();
    return finalize;
  };

  it('시간 한도에 닿으면 돌고 있는 노드를 끊고 노드 실행 · 실행을 failed + EXECUTION_TIME_LIMIT_EXCEEDED 로 마감한다', async () => {
    priv().maxActiveRunningMs = 40;
    const execute = waitForAbort();
    useHandler(execute);

    const finalize = await runAndSettle(120);

    expect(execute).toHaveBeenCalledTimes(1);
    const ne = lastNodeExecSave('node-1');
    expect(ne?.status).toBe(NodeExecutionStatus.FAILED);
    expect(ne?.error).toEqual(
      expect.objectContaining({
        code: ErrorCode.EXECUTION_TIME_LIMIT_EXCEEDED,
      }),
    );
    expect(finalize).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(ExecutionTimeLimitError),
    );
    const saved = finalize.mock.calls[0][0];
    expect(saved.error).toEqual(
      expect.objectContaining({
        code: ErrorCode.EXECUTION_TIME_LIMIT_EXCEEDED,
      }),
    );
    expect(priv().segmentAbortControllers.size).toBe(0);
  });

  it('안전 종료가 실행을 끊으면 돌고 있는 노드를 failed + SERVER_INTERRUPTED 로 마감하고 하류를 dispatch 하지 않는다', async () => {
    priv().maxActiveRunningMs = 0;
    const unsubscribe = jest.fn();
    let interrupt: (() => void) | undefined;
    priv().shutdownState.onInterrupted.mockImplementation(
      (id: string, handler: () => void) => {
        if (id === executionId) interrupt = handler;
        return unsubscribe;
      },
    );
    const execute = waitForAbort(() => interrupt?.());
    useHandler(execute);

    const finalize = await runAndSettle();

    expect(execute).toHaveBeenCalledTimes(1);
    const ne = lastNodeExecSave('node-1');
    expect(ne?.status).toBe(NodeExecutionStatus.FAILED);
    expect(ne?.error).toEqual(
      expect.objectContaining({ code: EngineErrorCode.SERVER_INTERRUPTED }),
    );
    expect(finalize).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(ServerShutdownInterruptedError),
    );
    expect(unsubscribe).toHaveBeenCalled();
    expect(priv().segmentAbortControllers.size).toBe(0);
  });

  it('태그 없는 AbortError 는 지금처럼 취소로 분류한다(규칙 18 · 19 유지)', async () => {
    priv().maxActiveRunningMs = 0;
    useHandler(
      jest.fn(() =>
        Promise.reject(
          Object.assign(new Error('aborted'), { name: 'AbortError' }),
        ),
      ),
    );

    const finalize = await runAndSettle();

    expect(lastNodeExecSave('node-1')?.status).toBe(
      NodeExecutionStatus.CANCELLED,
    );
    expect(finalize).not.toHaveBeenCalledWith(
      expect.anything(),
      expect.any(ServerShutdownInterruptedError),
    );
  });

  describe('노드 경계 가드', () => {
    const failedRow = (code: string) => ({
      id: executionId,
      workflowId,
      status: ExecutionStatus.FAILED,
      error: { code, message: 'x' },
    });

    it('다른 인스턴스의 안전 종료가 실행 행을 failed + SERVER_INTERRUPTED 로 표시하면 다음 노드를 dispatch 하지 않는다', async () => {
      let calls = 0;
      (mockHandler.execute as jest.Mock).mockImplementation(() => {
        calls++;
        if (calls === 1) {
          mockExecutionRepo.findOneBy.mockImplementation(() =>
            Promise.resolve(failedRow(EngineErrorCode.SERVER_INTERRUPTED)),
          );
        }
        return Promise.resolve(mockOutput({ ok: true }));
      });
      handlerRegistry.register('test_node', mockHandler);

      const finalize = await runAndSettle();

      expect(mockHandler.execute).toHaveBeenCalledTimes(1);
      expect(finalize).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(ServerShutdownInterruptedError),
      );
    });

    it('다른 사유의 failed 행은 dispatch 를 멈추지 않는다(백그라운드 본문이 부모 실패에 끊기지 않게)', async () => {
      let calls = 0;
      (mockHandler.execute as jest.Mock).mockImplementation(() => {
        calls++;
        if (calls === 1) {
          mockExecutionRepo.findOneBy.mockImplementation(() =>
            Promise.resolve(failedRow('SOME_NODE_ERROR')),
          );
        }
        return Promise.resolve(mockOutput({ ok: true }));
      });
      handlerRegistry.register('test_node', mockHandler);

      await runAndSettle();

      expect(mockHandler.execute).toHaveBeenCalledTimes(3);
    });

    it('실행 신호가 서버 태그로 이미 abort 됐으면 DB 를 읽기 전에 중단 에러를 던진다', async () => {
      const controller = new AbortController();
      controller.abort(
        new ServerAbortReason(new ServerShutdownInterruptedError()),
      );
      mockExecutionRepo.findOne.mockClear();
      const boundary = (
        service as unknown as {
          assertNodeBoundary: (
            id: string,
            signal: AbortSignal | undefined,
          ) => Promise<void>;
        }
      ).assertNodeBoundary.bind(service);

      await expect(
        boundary(executionId, controller.signal),
      ).rejects.toBeInstanceOf(ServerShutdownInterruptedError);
      expect(mockExecutionRepo.findOne).not.toHaveBeenCalled();
    });

    it('assertExecutionNotCancelled(턴 경계)는 failed 행을 관측하지 않는다', async () => {
      mockExecutionRepo.findOneBy.mockImplementation(() =>
        Promise.resolve(failedRow(EngineErrorCode.SERVER_INTERRUPTED)),
      );
      await expect(
        service.assertExecutionNotCancelled(executionId),
      ).resolves.toBeUndefined();
    });
  });
});
