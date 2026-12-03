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
import { SubWorkflowTimeoutAbortReason } from './sub-workflow-timeout';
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
    armSegmentAbort: (
      execution: Pick<Execution, 'id' | 'activeRunningMs'>,
      context: ExecutionContext,
    ) => () => void;
    executeWithRetry: (
      handler: NodeHandler,
      input: unknown,
      config: Record<string, unknown>,
      context: ExecutionContext,
      node: unknown,
      nodeExecution: unknown,
    ) => Promise<unknown>;
    runNodeDispatchLoop: (params: unknown) => Promise<{ parked: boolean }>;
  };
  const priv = () => service as unknown as EnginePrivate;

  const CLOCK_START = Date.UTC(2026, 11, 3, 0, 0, 0);

  // setImmediate 는 flushPromises 가 쓰므로 가짜로 만들지 않는다.
  beforeEach(async () => {
    jest.useFakeTimers({
      now: CLOCK_START,
      doNotFake: [
        'setImmediate',
        'nextTick',
        'queueMicrotask',
        'hrtime',
        'performance',
      ],
    });
    h = await createEngineServiceHarness();
    ({ service, handlerRegistry, mockExecutionRepo, mockNodeExecutionRepo } =
      h);
    (mockHandler.execute as jest.Mock).mockClear();
  });

  afterEach(() => {
    jest.useRealTimers();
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
    await flushPromises();
    // 가짜 시계를 밀어 시간 한도 타이머를 발화시킨다(`Date.now()` 도 함께 간다).
    if (waitMs > 0) await jest.advanceTimersByTimeAsync(waitMs);
    await flushPromises();
    await flushPromises();
    return finalize;
  };

  it('시간 한도에 닿으면 돌고 있는 노드를 끊고 노드 실행 · 실행을 failed + EXECUTION_TIME_LIMIT_EXCEEDED 로 마감한다', async () => {
    priv().maxActiveRunningMs = 40;
    const execute = waitForAbort();
    useHandler(execute);

    const finalize = await runAndSettle(40);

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

  const ctx = (abortSignal?: AbortSignal) =>
    ({ abortSignal }) as unknown as ExecutionContext;

  describe('armSegmentAbort', () => {
    const exec = (activeRunningMs = 0) =>
      ({ id: executionId, activeRunningMs }) as Pick<
        Execution,
        'id' | 'activeRunningMs'
      >;

    it('이미 컨트롤러가 있으면(재진입) 신호를 바꾸지 않고, 돌려준 해제 함수도 바깥 세그먼트를 건드리지 않는다', () => {
      priv().maxActiveRunningMs = 0;
      const context = ctx();
      const outer = priv().armSegmentAbort(exec(), context);
      const outerSignal = context.abortSignal;
      const inner = priv().armSegmentAbort(exec(), context);
      expect(context.abortSignal).toBe(outerSignal);
      inner();
      expect(context.abortSignal).toBe(outerSignal);
      expect(priv().segmentAbortControllers.size).toBe(1);
      outer();
      expect(priv().segmentAbortControllers.size).toBe(0);
    });

    it('이전 신호가 이미 abort 됐으면 reason 을 이어 받아 즉시 abort 한다', () => {
      priv().maxActiveRunningMs = 0;
      const previous = new AbortController();
      const reason = new ServerAbortReason(
        new ServerShutdownInterruptedError(),
      );
      previous.abort(reason);
      const context = ctx(previous.signal);
      const disarm = priv().armSegmentAbort(exec(), context);
      expect(context.abortSignal?.aborted).toBe(true);
      expect(context.abortSignal?.reason).toBe(reason);
      disarm();
    });

    it('이전 신호가 나중에 abort 되면 reason 을 이어 받고, 해제하면 이전 신호를 되돌린다', () => {
      priv().maxActiveRunningMs = 0;
      const previous = new AbortController();
      const context = ctx(previous.signal);
      const disarm = priv().armSegmentAbort(exec(), context);
      expect(context.abortSignal).not.toBe(previous.signal);
      previous.abort('later');
      expect(context.abortSignal?.reason).toBe('later');
      disarm();
      expect(context.abortSignal).toBe(previous.signal);
    });

    it('다른 세그먼트가 컨텍스트 신호를 이미 덮어썼으면 해제해도 그 신호를 지우지 않는다', () => {
      priv().maxActiveRunningMs = 0;
      const context = ctx();
      const disarm = priv().armSegmentAbort(exec(), context);
      const other = new AbortController().signal;
      context.abortSignal = other;
      disarm();
      expect(context.abortSignal).toBe(other);
      expect(priv().segmentAbortControllers.size).toBe(0);
    });

    it('남은 시간이 타이머 상한(2^31-1ms)을 넘으면 타이머를 걸지 않는다', async () => {
      priv().maxActiveRunningMs = 2 ** 31 + 1000;
      const context = ctx();
      const disarm = priv().armSegmentAbort(exec(), context);
      expect(jest.getTimerCount()).toBe(0);
      await jest.advanceTimersByTimeAsync(1000);
      expect(context.abortSignal?.aborted).toBe(false);
      disarm();
    });

    it('누적 시간이 이미 한도를 넘었으면 남은 시간을 0 으로 보고 바로 시간 한도 태그로 abort 한다', async () => {
      priv().maxActiveRunningMs = 40;
      const context = ctx();
      const disarm = priv().armSegmentAbort(exec(100), context);
      expect(context.abortSignal?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(0);
      expect(context.abortSignal?.aborted).toBe(true);
      expect(context.abortSignal?.reason).toBeInstanceOf(ServerAbortReason);
      expect(
        (context.abortSignal?.reason as ServerAbortReason).interruption,
      ).toBeInstanceOf(ExecutionTimeLimitError);
      disarm();
    });

    it('해제하면 타이머를 지운다', () => {
      priv().maxActiveRunningMs = 40;
      const disarm = priv().armSegmentAbort(exec(), ctx());
      expect(jest.getTimerCount()).toBe(1);
      disarm();
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('재시도 루프 · 재개 경로', () => {
    it('재시도 정책이 있는 노드도 서버 쪽 중단은 재시도하지 않고 바로 다시 던진다', async () => {
      const execute = jest.fn(() =>
        Promise.reject(new ServerShutdownInterruptedError()),
      );
      const node = {
        id: 'node-1',
        type: 'test_node',
        config: {
          errorPolicy: {
            policy: 'retry',
            retryConfig: {
              maxRetries: 3,
              retryInterval: 1000,
              backoffMultiplier: 2,
            },
          },
        },
      };
      const nodeExecution = { retryCount: 0 };
      await expect(
        priv().executeWithRetry(
          { validate: () => ({ valid: true, errors: [] }), execute },
          {},
          {},
          { abortSignal: undefined } as unknown as ExecutionContext,
          node,
          nodeExecution,
        ),
      ).rejects.toBeInstanceOf(ServerShutdownInterruptedError);
      expect(execute).toHaveBeenCalledTimes(1);
    });

    it('재개 경로(runNodeDispatchLoop)는 끝나면 세그먼트 신호를 해제한다', async () => {
      priv().maxActiveRunningMs = 0;
      const context = ctx();
      await priv().runNodeDispatchLoop({
        executionId,
        savedExecution: { id: executionId, activeRunningMs: 0 },
        context,
        graphState: { sortedNodeIds: [], nodeMap: new Map() },
        executedNodes: new Set(),
        reachable: new Set(),
        nodeExecutionCount: new Map(),
        input: {},
        pointer: 0,
      });
      expect(priv().segmentAbortControllers.size).toBe(0);
      expect(context.abortSignal).toBeUndefined();
    });

    it('재개 경로가 던져도 세그먼트 신호를 해제한다', async () => {
      priv().maxActiveRunningMs = 0;
      const context = ctx();
      await expect(
        priv().runNodeDispatchLoop({
          executionId,
          savedExecution: { id: executionId, activeRunningMs: 0 },
          context: Object.assign(context, {
            abortSignal: undefined,
          }),
          // sortedNodeIds 가 없어서 루프 진입 즉시 던진다.
          graphState: {},
          executedNodes: new Set(),
          reachable: new Set(),
          nodeExecutionCount: new Map(),
          input: {},
          pointer: 0,
        }),
      ).rejects.toBeDefined();
      expect(priv().segmentAbortControllers.size).toBe(0);
    });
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

    // REQ-SUBWF-012 — 컨테이너 본문의 아이템 경계도 노드 경계라서, 동기 서브 워크플로우 시간 한도가 지난 뒤에는
    // 신호를 보지 않는 노드만 있는 본문이라도 다음 아이템으로 넘어가지 않는다.
    it('실행 신호가 동기 서브 워크플로우 시간 한도로 abort 됐으면 DB 를 읽기 전에 그 이유를 던진다', async () => {
      const controller = new AbortController();
      const reason = new SubWorkflowTimeoutAbortReason(1_000);
      controller.abort(reason);
      mockExecutionRepo.findOne.mockClear();
      const boundary = (
        service as unknown as {
          assertNodeBoundary: (
            id: string,
            signal: AbortSignal | undefined,
          ) => Promise<void>;
        }
      ).assertNodeBoundary.bind(service);

      await expect(boundary(executionId, controller.signal)).rejects.toBe(
        reason,
      );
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
