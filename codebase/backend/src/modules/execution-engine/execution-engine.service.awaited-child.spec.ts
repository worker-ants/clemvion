import { EngineErrorCode } from '../../nodes/core/error-codes';
import type {
  ExecutionContext,
  NodeHandler,
} from '../../nodes/core/node-handler.interface';
import type { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import type { NodeTypeMetadata } from '../../nodes/core/node-type-metadata';
import { SUB_WORKFLOW_MAX_RECURSION_DEPTH } from '../../nodes/core/node-types.constants';
import { WorkflowHandler } from '../../nodes/flow/workflow/workflow.handler';
import { ForEachHandler } from '../../nodes/logic/foreach/foreach.handler';
import { ParallelHandler } from '../../nodes/logic/parallel/parallel.handler';
import {
  type Execution,
  ExecutionStatus,
} from '../executions/entities/execution.entity';
import { NodeExecutionStatus } from '../node-executions/entities/node-execution.entity';
import { type Node, NodeCategory } from '../nodes/entities/node.entity';
import {
  ExecutionEventType,
  NodeEventType,
} from '../websocket/websocket-events.types';
import { mockOutput } from './__test__/mock-output';
import {
  type EngineServiceHarness,
  createEngineServiceHarness,
  flushPromises,
  workflowId,
} from './__test-utils__/engine-service-harness';
import {
  type Graph,
  armGraphs,
  nodeEventsOf,
  registerHandler,
} from './__test-utils__/engine-spec-helpers';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import type { AwaitedChildOptions } from '../../nodes/core/workflow-executor.interface';
import { CALLER_POLL_INTERVAL_MS, awaitedChildAbortOf } from './awaited-child';
import type { ExecutionEngineService } from './execution-engine.service';
import { ServerAbortReason } from './server-abort';
import {
  ServerShutdownInterruptedError,
  SubWorkflowRecursionLimitError,
  WorkflowForbiddenWorkspaceError,
  WorkflowNotFoundError,
} from './workflow-errors';

/**
 * 결과를 기다리는 자식 실행(`executeSync`). 정본은 CLE-EXEC-AWAIT 다(CLE-T-H04HYM).
 *
 * 실행 행은 메모리 표({@link rows})가 대신한다. 상태를 조건으로 건 UPDATE 가 끝난 행을 바꾸지 않는 것까지 흉내 낸다.
 */
describe('executeSync — 결과를 기다리는 자식 실행', () => {
  const PARENT = 'parent-1';
  const CHILD = 'child-1';
  const CALLER_NODE_EXEC = 'ne-caller';
  const SUB_WF = 'sub-wf';

  type Row = Partial<Execution> & { id: string };

  let h: EngineServiceHarness;
  let service: ExecutionEngineService;
  let handlerRegistry: NodeHandlerRegistry;
  let rows: Map<string, Row>;
  let after: jest.Mock;

  const isEnded = (row: Row): boolean =>
    [
      ExecutionStatus.COMPLETED,
      ExecutionStatus.FAILED,
      ExecutionStatus.CANCELLED,
    ].includes(row.status as ExecutionStatus);

  /** 메모리 실행 표를 저장소 mock 에 붙인다. */
  const armRows = (): void => {
    rows = new Map<string, Row>([
      [
        PARENT,
        {
          id: PARENT,
          workflowId: 'caller-wf',
          status: ExecutionStatus.RUNNING,
          startedAt: new Date(),
        },
      ],
    ]);
    const read = (id: string) => {
      const row = rows.get(id);
      return Promise.resolve(row ? { ...row } : null);
    };
    h.mockExecutionRepo.create.mockImplementation(
      (data: Partial<Execution>) => ({
        id: CHILD,
        startedAt: new Date(),
        ...data,
      }),
    );
    h.mockExecutionRepo.save.mockImplementation((entity: Row) => {
      rows.set(entity.id, { ...rows.get(entity.id), ...entity });
      return Promise.resolve({ ...entity });
    });
    h.mockExecutionRepo.findOneBy.mockImplementation(({ id }: { id: string }) =>
      read(id),
    );
    h.mockExecutionRepo.query.mockImplementation(
      (sql: string, params: unknown[]) => {
        if (!/SET status = \$2/.test(sql)) return Promise.resolve([]);
        const row = rows.get(params[0] as string);
        const allowed = /status IN \(([^)]*)\)/.exec(sql)?.[1] ?? '';
        if (!row || !allowed.includes(`'${row.status}'`)) {
          return Promise.resolve([]);
        }
        const json = (v: unknown): unknown =>
          typeof v === 'string' ? JSON.parse(v) : v;
        rows.set(row.id, {
          ...row,
          status: params[1] as ExecutionStatus,
          finishedAt: params[3] as Date,
          outputData: json(params[5]) as Execution['outputData'],
          error: json(params[7]) as Execution['error'],
        });
        return Promise.resolve([{ id: row.id }]);
      },
    );
  };

  const register = (
    type: string,
    execute: NodeHandler['execute'],
    metadata?: NodeTypeMetadata,
  ): jest.Mock => registerHandler(handlerRegistry, type, execute, metadata);

  const chain = (wf: string, ...nodes: Partial<Node>[]): Graph => {
    const all = [
      graphNode(
        `trig-${wf}`,
        'manual_trigger',
        {},
        { category: NodeCategory.TRIGGER },
      ),
      ...nodes,
    ].map((n) => ({ ...n, workflowId: wf }));
    return {
      nodes: all,
      edges: all
        .slice(1)
        .map((n, i) => graphEdge(all[i].id as string, 'out', n.id as string)),
    };
  };

  const run = (over: Partial<AwaitedChildOptions> = {}, input: unknown = {}) =>
    service.executeSync(workflowId, input, {
      parentExecutionId: PARENT,
      parentWorkspaceId: 'ws-1',
      callerNodeExecutionId: CALLER_NODE_EXEC,
      recursionDepth: 1,
      ...over,
    });

  const executionEvents = (type: ExecutionEventType) =>
    h.mockWebsocketService.emitExecutionEvent.mock.calls
      .filter((c: unknown[]) => c[0] === CHILD && c[1] === type)
      .map((c: unknown[]) => c[2] as Record<string, unknown>);

  /** 자식이 「실행 중」이나 「입력 대기」로 남지 않았다. */
  const expectChildEnded = (): void => {
    expect(isEnded(rows.get(CHILD) as Row)).toBe(true);
    const saved = (
      h.mockNodeExecutionRepo.save.mock.calls as [{ status?: string }][]
    ).map(([row]) => row.status);
    expect(saved).not.toContain(NodeExecutionStatus.WAITING_FOR_INPUT);
    expect(
      executionEvents(ExecutionEventType.EXECUTION_WAITING_FOR_INPUT),
    ).toEqual([]);
  };

  /** 신호가 끊길 때까지 도는 핸들러. `fetch` 처럼 신호의 이유를 던진다. */
  const untilAborted =
    (onStart: (ctx: ExecutionContext) => void = () => undefined) =>
    (_input: unknown, _config: unknown, ctx: ExecutionContext) =>
      new Promise<never>((_resolve, reject) => {
        ctx.abortSignal?.addEventListener(
          'abort',
          () => reject(ctx.abortSignal?.reason as Error),
          { once: true },
        );
        onStart(ctx);
      });

  const nodeSaves = (nodeId: string) =>
    (
      h.mockNodeExecutionRepo.save.mock.calls as [
        {
          nodeId?: string;
          status?: NodeExecutionStatus;
          error?: { code?: string };
        },
      ][]
    )
      .map(([row]) => row)
      .filter((row) => row.nodeId === nodeId);

  /** 상태를 보고 닫은 노드 행의 `id → { status, code }`. */
  const closedNodeRows = (): Record<string, unknown> =>
    Object.fromEntries(
      h.retryClaimQb.set.mock.calls.map(([values]: unknown[], i: number) => {
        const { status, error } = values as {
          status: string;
          error: { code: string };
        };
        const { id } = (
          h.retryClaimQb.where.mock.calls[i] as [string, { id: string }]
        )[1];
        return [id, { status, code: error.code }];
      }),
    );

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    ({ service, handlerRegistry } = h);
    armRows();
    handlerRegistry.register('workflow', new WorkflowHandler(service));
    handlerRegistry.register('foreach', new ForEachHandler(), {
      kind: 'container',
    });
    handlerRegistry.register('parallel', new ParallelHandler(), {
      kind: 'parallel',
    });
    register('items', () => Promise.resolve(mockOutput({ items: [1, 2, 3] })));
    register('manual_trigger', (input) => Promise.resolve(mockOutput(input)));
    register('answer', () =>
      Promise.resolve(mockOutput({ ok: true, memberId: 'm1' })),
    );
    register('boom', () => Promise.reject(new Error('재고 서버 오류')));
    register(
      'form',
      () =>
        Promise.resolve(
          mockOutput(
            {},
            { status: 'waiting_for_input', meta: { interactionType: 'form' } },
          ),
        ),
      { kind: 'blocking', interaction: 'form' },
    );
    register('buttons', () =>
      Promise.resolve({
        ...mockOutput(
          {},
          { status: 'waiting_for_input', meta: { interactionType: 'buttons' } },
        ),
        config: { buttonConfig: { buttons: [{ id: 'b1', label: '예' }] } },
      }),
    );
    after = register('after', (input) => Promise.resolve(mockOutput(input)));
  });

  describe('자식이 끝나면', () => {
    it('completed 와 마지막으로 실행한 노드의 출력을 돌려주고 같은 값을 행에 남긴다', async () => {
      armGraphs(h, {
        [workflowId]: chain(workflowId, graphNode('a', 'answer')),
      });

      const result = await run({}, { parameters: { orderId: 'O-1' } });

      expect(result).toEqual({
        executionId: CHILD,
        status: ExecutionStatus.COMPLETED,
        output: { ok: true, memberId: 'm1' },
        callerStopped: false,
      });
      expect(rows.get(CHILD)).toMatchObject({
        status: ExecutionStatus.COMPLETED,
        outputData: { ok: true, memberId: 'm1' },
        parentExecutionId: PARENT,
        callerNodeExecutionId: CALLER_NODE_EXEC,
        recursionDepth: 1,
        inputData: { parameters: { orderId: 'O-1' } },
      });
      expect(
        executionEvents(ExecutionEventType.EXECUTION_COMPLETED),
      ).toHaveLength(1);
    });

    it('위상 정렬의 마지막 노드가 아니라 실제로 실행한 마지막 노드의 출력이다', async () => {
      // `route` 가 `yes` 만 고른다. 닿지 않은 `no` 가 그래프의 마지막 노드다.
      register('route', () =>
        Promise.resolve(mockOutput({ routed: true }, { port: 'yes' })),
      );
      const graph = chain(workflowId, graphNode('route', 'route'));
      graph.nodes.push(
        { ...graphNode('yes', 'answer'), workflowId },
        { ...graphNode('no', 'after'), workflowId },
      );
      graph.edges.push(
        graphEdge('route', 'yes', 'yes'),
        graphEdge('route', 'no', 'no'),
      );
      armGraphs(h, { [workflowId]: graph });

      const result = await run();

      expect(after).not.toHaveBeenCalled();
      expect(result.output).toEqual({ ok: true, memberId: 'm1' });
    });

    it('failed 도 예외를 던지지 않고 상태로 알린다', async () => {
      armGraphs(h, { [workflowId]: chain(workflowId, graphNode('b', 'boom')) });

      const result = await run();

      expect(result.status).toBe(ExecutionStatus.FAILED);
      expect(result.errorCode).toBeUndefined();
      expect(rows.get(CHILD)?.error).toMatchObject({
        message: '재고 서버 오류',
      });
      expectChildEnded();
    });

    it('행을 닫지 못한 채 던져졌으면 뒤처리로 failed 로 닫는다', async () => {
      armGraphs(h, {
        [workflowId]: chain(workflowId, graphNode('a', 'answer')),
      });
      h.mockWorkflowRepo.findOne.mockRejectedValueOnce(new Error('db down'));

      const result = await run();

      expect(result.status).toBe(ExecutionStatus.FAILED);
      expectChildEnded();
    });

    it('결과 행을 읽지 못해도 던지지 않고 자식 실행 ID 를 돌려준다', async () => {
      armGraphs(h, {
        [workflowId]: chain(workflowId, graphNode('a', 'answer')),
      });
      const read = h.mockExecutionRepo.findOneBy.getMockImplementation()!;
      h.mockExecutionRepo.findOneBy.mockImplementation(
        (where: { id: string }) =>
          where.id === CHILD && isEnded(rows.get(CHILD) as Row)
            ? Promise.reject(new Error('db down'))
            : (read(where) as unknown),
      );

      await expect(run()).resolves.toEqual({
        executionId: CHILD,
        status: ExecutionStatus.FAILED,
        output: null,
        callerStopped: false,
      });
    });
  });

  describe('자식을 만들기 전에 걸리면 던지고 행을 남기지 않는다', () => {
    afterEach(() => {
      expect(h.mockExecutionRepo.save).not.toHaveBeenCalled();
      expect(rows.has(CHILD)).toBe(false);
    });

    it('한도를 넘는 재귀 깊이', async () => {
      await expect(
        run({ recursionDepth: SUB_WORKFLOW_MAX_RECURSION_DEPTH + 1 }),
      ).rejects.toBeInstanceOf(SubWorkflowRecursionLimitError);
    });

    it('없는 워크플로우', async () => {
      h.mockWorkflowRepo.findOneBy.mockResolvedValueOnce(null);
      await expect(run()).rejects.toBeInstanceOf(WorkflowNotFoundError);
    });

    it('다른 워크스페이스의 워크플로우', async () => {
      await expect(run({ parentWorkspaceId: 'ws-2' })).rejects.toBeInstanceOf(
        WorkflowForbiddenWorkspaceError,
      );
    });
  });

  it('한도와 같은 재귀 깊이는 부른다', async () => {
    armGraphs(h, { [workflowId]: chain(workflowId, graphNode('a', 'answer')) });

    const result = await run({
      recursionDepth: SUB_WORKFLOW_MAX_RECURSION_DEPTH,
    });

    expect(result.status).toBe(ExecutionStatus.COMPLETED);
    expect(rows.get(CHILD)?.recursionDepth).toBe(
      SUB_WORKFLOW_MAX_RECURSION_DEPTH,
    );
  });

  describe('부른 쪽이 그만 기다리면', () => {
    type Stop = [
      label: string,
      stop: (caller: AbortController) => void,
      expected: { code: string | null; cancelledBy: string },
    ];
    const timeoutReason = Object.assign(new Error('timed out'), {
      name: 'TimeoutError',
    });
    const endParent = (row: Partial<Row>) => () => {
      rows.set(PARENT, { ...(rows.get(PARENT) as Row), ...row });
    };
    const STOPS: Stop[] = [
      [
        '시한이 지나면',
        (caller) => caller.abort(timeoutReason),
        { code: EngineErrorCode.CALLER_WAIT_TIMEOUT, cancelledBy: 'timeout' },
      ],
      [
        '부른 쪽의 신호가 다른 이유로 끊기면',
        (caller) => caller.abort(),
        { code: EngineErrorCode.CALLER_ENDED, cancelledBy: 'system' },
      ],
      [
        '부른 실행을 사용자가 취소하면',
        endParent({ status: ExecutionStatus.CANCELLED, error: null }),
        { code: null, cancelledBy: 'user' },
      ],
      [
        '부른 실행이 실패로 끝나면',
        endParent({
          status: ExecutionStatus.FAILED,
          error: { message: 'time limit' },
          finishedAt: new Date(),
        }),
        { code: EngineErrorCode.CALLER_ENDED, cancelledBy: 'system' },
      ],
      [
        '부른 실행이 시스템 취소로 끝나면',
        endParent({
          status: ExecutionStatus.CANCELLED,
          error: { code: 'EXECUTION_QUEUE_WAIT_TIMEOUT' },
        }),
        { code: EngineErrorCode.CALLER_ENDED, cancelledBy: 'system' },
      ],
    ];

    beforeEach(() => {
      jest.useFakeTimers({
        doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
      });
    });
    afterEach(() => jest.useRealTimers());

    const settle = async (): Promise<void> => {
      await jest.advanceTimersByTimeAsync(CALLER_POLL_INTERVAL_MS);
      await flushPromises();
      await flushPromises();
    };

    it.each(STOPS)(
      '%s 자식을 cancelled 로 닫고 도는 노드의 신호를 끊는다',
      async (_label, stop, { code, cancelledBy }) => {
        let nodeSignal: AbortSignal | undefined;
        const statusAtAbort: unknown[] = [];
        register(
          'slow',
          untilAborted((ctx) => {
            nodeSignal = ctx.abortSignal;
            nodeSignal?.addEventListener('abort', () =>
              statusAtAbort.push(rows.get(CHILD)?.status),
            );
          }),
        );
        armGraphs(h, {
          [workflowId]: chain(
            workflowId,
            graphNode('slow', 'slow'),
            graphNode('next', 'after'),
          ),
        });
        const caller = new AbortController();
        const pending = run({ signal: caller.signal });
        await flushPromises();
        await flushPromises();
        expect(nodeSignal).toBeDefined();

        stop(caller);
        await settle();

        await expect(pending).resolves.toEqual({
          executionId: CHILD,
          status: ExecutionStatus.CANCELLED,
          output: null,
          callerStopped: true,
          ...(code ? { errorCode: code } : {}),
        });
        const error = rows.get(CHILD)?.error;
        if (code) {
          expect(error).toEqual({ code, message: expect.any(String) });
        } else {
          expect(error).toBeNull();
        }
        // 행을 먼저 닫고 그다음 신호를 끊는다.
        expect(statusAtAbort).toEqual([ExecutionStatus.CANCELLED]);
        expect(after).not.toHaveBeenCalled();
        expect(nodeSaves('slow').pop()).toMatchObject({
          status: NodeExecutionStatus.CANCELLED,
        });
        // 취소 이벤트는 한 번이고 실패 이벤트는 없다.
        const cancelled = executionEvents(
          ExecutionEventType.EXECUTION_CANCELLED,
        );
        expect(cancelled).toHaveLength(1);
        expect(cancelled[0]).toMatchObject({ result: { cancelledBy } });
        expect(executionEvents(ExecutionEventType.EXECUTION_FAILED)).toEqual(
          [],
        );
        expectChildEnded();
      },
    );

    it('신호를 받지 않는 노드가 끝나지 않아도 바로 돌아가고, 노드가 끝나면 다음 노드를 돌지 않는다', async () => {
      let finishNode: () => void = () => undefined;
      register(
        'stubborn',
        () =>
          new Promise((resolve) => {
            finishNode = () => resolve(mockOutput({ late: true }));
          }),
      );
      armGraphs(h, {
        [workflowId]: chain(
          workflowId,
          graphNode('s', 'stubborn'),
          graphNode('next', 'after'),
        ),
      });
      const caller = new AbortController();
      const pending = run({ signal: caller.signal });
      await flushPromises();
      await flushPromises();

      caller.abort(timeoutReason);
      await expect(pending).resolves.toMatchObject({
        status: ExecutionStatus.CANCELLED,
        errorCode: EngineErrorCode.CALLER_WAIT_TIMEOUT,
      });

      finishNode();
      await flushPromises();
      await flushPromises();
      expect(after).not.toHaveBeenCalled();
      expect(rows.get(CHILD)).toMatchObject({
        status: ExecutionStatus.CANCELLED,
        error: { code: EngineErrorCode.CALLER_WAIT_TIMEOUT },
      });
      expect(
        executionEvents(ExecutionEventType.EXECUTION_CANCELLED),
      ).toHaveLength(1);
    });

    it.each(STOPS)(
      '%s 자식 행을 cancelled 로 닫지 못해도 끊은 까닭을 돌려주고 자식은 스스로 마감한다',
      async (_label, stop, { code, cancelledBy }) => {
        let finishNode: () => void = () => undefined;
        register(
          'stubborn',
          () =>
            new Promise((resolve) => {
              finishNode = () => resolve(mockOutput({ late: true }));
            }),
        );
        armGraphs(h, {
          [workflowId]: chain(
            workflowId,
            graphNode('s', 'stubborn'),
            graphNode('next', 'after'),
          ),
        });
        const update = h.mockExecutionRepo.query.getMockImplementation()!;
        let rejected = false;
        h.mockExecutionRepo.query.mockImplementation(
          (sql: string, params: unknown[]) => {
            if (!rejected && params[1] === ExecutionStatus.CANCELLED) {
              rejected = true;
              return Promise.reject(new Error('connection reset'));
            }
            return update(sql, params) as unknown;
          },
        );
        const caller = new AbortController();
        const pending = run({ signal: caller.signal });
        await flushPromises();
        await flushPromises();

        stop(caller);
        await settle();
        await expect(pending).resolves.toEqual({
          executionId: CHILD,
          status: ExecutionStatus.FAILED,
          output: null,
          callerStopped: true,
          ...(code ? { errorCode: code } : {}),
        });
        expect(rejected).toBe(true);

        finishNode();
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(after).not.toHaveBeenCalled();
        expect(rows.get(CHILD)).toMatchObject({
          status: ExecutionStatus.CANCELLED,
          error: code ? { code } : null,
        });
        const cancelled = executionEvents(
          ExecutionEventType.EXECUTION_CANCELLED,
        );
        expect(cancelled).toHaveLength(1);
        expect(cancelled[0]).toMatchObject({
          result: { cancelledBy },
        });
        expect(executionEvents(ExecutionEventType.EXECUTION_FAILED)).toEqual(
          [],
        );
        expectChildEnded();
      },
    );

    it('닫기 직전에 자식이 끝났으면 자식의 결과를 돌려주고 취소 이벤트를 내지 않는다', async () => {
      armGraphs(h, {
        [workflowId]: chain(workflowId, graphNode('a', 'answer')),
      });
      const caller = new AbortController();
      const update = h.mockExecutionRepo.query.getMockImplementation()!;
      h.mockExecutionRepo.query.mockImplementation(
        (sql: string, params: unknown[]) => {
          // 자식이 completed 를 쓴 바로 그 순간에 시한이 지난다.
          const written = update(sql, params) as unknown;
          if (params[1] === ExecutionStatus.COMPLETED) {
            caller.abort(timeoutReason);
          }
          return written;
        },
      );

      await expect(run({ signal: caller.signal })).resolves.toMatchObject({
        status: ExecutionStatus.COMPLETED,
        output: { ok: true, memberId: 'm1' },
        callerStopped: false,
      });
      await flushPromises();
      expect(executionEvents(ExecutionEventType.EXECUTION_CANCELLED)).toEqual(
        [],
      );
    });

    it('시작하기 전에 이미 끊겨 있으면 노드를 돌지 않고 시작 이벤트도 내지 않는다', async () => {
      armGraphs(h, {
        [workflowId]: chain(workflowId, graphNode('a', 'after')),
      });
      const caller = new AbortController();
      caller.abort(timeoutReason);
      // 자식의 시작 UPDATE 를 부른 쪽의 취소 UPDATE 뒤로 미룬다.
      const update = h.mockExecutionRepo.query.getMockImplementation()!;
      h.mockExecutionRepo.query.mockImplementation(
        async (sql: string, params: unknown[]) => {
          if (params[1] === ExecutionStatus.RUNNING) {
            await flushPromises();
            await flushPromises();
          }
          return update(sql, params) as unknown;
        },
      );

      await expect(run({ signal: caller.signal })).resolves.toMatchObject({
        status: ExecutionStatus.CANCELLED,
        errorCode: EngineErrorCode.CALLER_WAIT_TIMEOUT,
      });
      await flushPromises();
      await flushPromises();
      await flushPromises();

      expect(after).not.toHaveBeenCalled();
      expect(executionEvents(ExecutionEventType.EXECUTION_STARTED)).toEqual([]);
      expect(
        executionEvents(ExecutionEventType.EXECUTION_CANCELLED),
      ).toHaveLength(1);
    });

    it('부른 실행을 읽지 못하는 동안에는 자식을 끊지 않는다', async () => {
      let finishNode: () => void = () => undefined;
      register(
        'slow',
        () =>
          new Promise((resolve) => {
            finishNode = () => resolve(mockOutput({ done: true }));
          }),
      );
      armGraphs(h, { [workflowId]: chain(workflowId, graphNode('s', 'slow')) });
      const read = h.mockExecutionRepo.findOneBy.getMockImplementation()!;
      h.mockExecutionRepo.findOneBy.mockImplementation(
        (where: { id: string }) =>
          where.id === PARENT
            ? Promise.reject(new Error('connection reset'))
            : (read(where) as unknown),
      );
      const pending = run();
      await flushPromises();
      await settle();
      await settle();
      expect(rows.get(CHILD)?.status).toBe(ExecutionStatus.RUNNING);

      finishNode();
      await expect(pending).resolves.toMatchObject({
        status: ExecutionStatus.COMPLETED,
        output: { done: true },
      });
    });

    it('안전 종료로 부른 쪽이 끊기면 자식은 failed + SERVER_INTERRUPTED 다', async () => {
      register('slow', untilAborted());
      armGraphs(h, { [workflowId]: chain(workflowId, graphNode('s', 'slow')) });
      const caller = new AbortController();
      const pending = run({ signal: caller.signal });
      await flushPromises();
      await flushPromises();

      caller.abort(new ServerAbortReason(new ServerShutdownInterruptedError()));

      await expect(pending).resolves.toMatchObject({
        status: ExecutionStatus.FAILED,
        errorCode: 'SERVER_INTERRUPTED',
        callerStopped: true,
      });
      expect(executionEvents(ExecutionEventType.EXECUTION_CANCELLED)).toEqual(
        [],
      );
    });

    describe('항목 에러 정책이 취소를 흡수하지 않는다', () => {
      const stopDuringItem = async (graph: Graph) => {
        const started: ExecutionContext[] = [];
        const slow = register(
          'slow',
          untilAborted((ctx) => started.push(ctx)),
        );
        armGraphs(h, { [workflowId]: graph });
        const caller = new AbortController();
        const pending = run({ signal: caller.signal });
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(started.length).toBeGreaterThan(0);

        caller.abort(timeoutReason);
        const result = await pending;
        for (let i = 0; i < 5; i++) await flushPromises();
        expect(awaitedChildAbortOf(started[0].abortSignal)).toBeDefined();
        return { slow, result };
      };

      it('ForEach continue 는 남은 아이템을 돌지 않는다', async () => {
        const graph = chain(
          workflowId,
          graphNode('src', 'items'),
          graphNode('each', 'foreach', {
            arrayField: 'items',
            errorPolicy: 'continue',
          }),
          graphNode('next', 'after'),
        );
        graph.nodes.push({
          ...graphNode('body', 'slow', {}, { containerId: 'each' }),
          workflowId,
        });
        graph.edges = [
          graphEdge(`trig-${workflowId}`, 'out', 'src'),
          graphEdge('src', 'out', 'each'),
          graphEdge('each', 'body', 'body'),
          graphEdge('body', 'out', 'each', { targetPort: 'emit' }),
          graphEdge('each', 'done', 'next'),
        ];

        const { slow, result } = await stopDuringItem(graph);

        expect(result.status).toBe(ExecutionStatus.CANCELLED);
        expect(slow).toHaveBeenCalledTimes(1);
        expect(after).not.toHaveBeenCalled();
      });

      it('Parallel continue 는 뒤 노드를 돌지 않는다', async () => {
        const graph = chain(
          workflowId,
          graphNode('p', 'parallel', {
            branchCount: 2,
            errorPolicy: 'continue',
          }),
        );
        graph.nodes.push(
          { ...graphNode('b0', 'slow'), workflowId },
          { ...graphNode('b1', 'slow'), workflowId },
          { ...graphNode('next', 'after'), workflowId },
        );
        graph.edges.push(
          graphEdge('p', 'branch_0', 'b0'),
          graphEdge('p', 'branch_1', 'b1'),
          graphEdge('p', 'done', 'next'),
        );

        const { result } = await stopDuringItem(graph);

        expect(result.status).toBe(ExecutionStatus.CANCELLED);
        expect(after).not.toHaveBeenCalled();
      });
    });
  });

  describe('입력 대기를 허용하지 않는다', () => {
    const MESSAGE =
      'This workflow was called for a result and cannot wait for user input.';
    const SKIPPED = {
      status: NodeExecutionStatus.SKIPPED,
      code: EngineErrorCode.CALLED_EXECUTION_INPUT_WAIT,
    };

    const expectInputWaitEnd = (
      result: Awaited<ReturnType<typeof run>>,
      skipped: string[],
    ): void => {
      expect(result).toMatchObject({
        status: ExecutionStatus.FAILED,
        errorCode: EngineErrorCode.CALLED_EXECUTION_INPUT_WAIT,
        callerStopped: false,
      });
      expect(rows.get(CHILD)?.error).toEqual({
        code: EngineErrorCode.CALLED_EXECUTION_INPUT_WAIT,
        message: MESSAGE,
      });
      expect(closedNodeRows()).toEqual(
        Object.fromEntries(skipped.map((id) => [`ne-${id}`, SKIPPED])),
      );
      expect(after).not.toHaveBeenCalled();
      expectChildEnded();
    };

    const POLICIES = [
      ['정책 없음', {}],
      ['skip', { errorHandling: { policy: 'skip' } }],
      [
        'use_default_output',
        { errorHandling: { policy: 'use_default_output', defaultOutput: {} } },
      ],
      ['retry', { errorHandling: { policy: 'retry', maxRetries: 2 } }],
    ] as const;

    it.each(['form', 'buttons'])(
      '%s 노드가 기다리려 하면 노드는 skipped, 자식은 failed + CALLED_EXECUTION_INPUT_WAIT 다',
      async (type) => {
        armGraphs(h, {
          [workflowId]: chain(
            workflowId,
            graphNode('w', type),
            graphNode('next', 'after'),
          ),
        });

        expectInputWaitEnd(await run(), ['w']);
        expect(nodeEventsOf(h, NodeEventType.NODE_FAILED, 'w')).toEqual([]);
      },
    );

    it.each(POLICIES)(
      '노드의 에러 처리 정책(%s)이 이 끝을 바꾸지 못한다',
      async (_label, config) => {
        armGraphs(h, {
          [workflowId]: chain(
            workflowId,
            graphNode('w', 'buttons', config),
            graphNode('next', 'after'),
          ),
        });

        expectInputWaitEnd(await run(), ['w']);
      },
    );

    it('동기로 부른 서브 워크플로우 안의 대기도 같고 호출 노드까지 닫는다', async () => {
      armGraphs(h, {
        [workflowId]: chain(
          workflowId,
          graphNode('call', 'workflow', { workflowId: SUB_WF, mode: 'sync' }),
          graphNode('next', 'after'),
        ),
        [SUB_WF]: chain(SUB_WF, graphNode('w', 'form')),
      });

      expectInputWaitEnd(await run(), ['w', 'call']);
    });

    it('ForEach continue 가 흡수하지 않는다', async () => {
      const graph = chain(
        workflowId,
        graphNode('src', 'items'),
        graphNode('each', 'foreach', {
          arrayField: 'items',
          errorPolicy: 'continue',
        }),
        graphNode('next', 'after'),
      );
      graph.nodes.push({
        ...graphNode('w', 'buttons', {}, { containerId: 'each' }),
        workflowId,
      });
      graph.edges = [
        graphEdge(`trig-${workflowId}`, 'out', 'src'),
        graphEdge('src', 'out', 'each'),
        graphEdge('each', 'body', 'w'),
        graphEdge('w', 'out', 'each', { targetPort: 'emit' }),
        graphEdge('each', 'done', 'next'),
      ];
      armGraphs(h, { [workflowId]: graph });

      expectInputWaitEnd(await run(), ['w', 'each']);
    });

    it('Parallel continue 가 흡수하지 않는다', async () => {
      const graph = chain(
        workflowId,
        graphNode('p', 'parallel', { branchCount: 2, errorPolicy: 'continue' }),
      );
      graph.nodes.push(
        { ...graphNode('w', 'buttons'), workflowId },
        { ...graphNode('b1', 'answer'), workflowId },
        { ...graphNode('next', 'after'), workflowId },
      );
      graph.edges.push(
        graphEdge('p', 'branch_0', 'w'),
        graphEdge('p', 'branch_1', 'b1'),
        graphEdge('p', 'done', 'next'),
      );
      armGraphs(h, { [workflowId]: graph });

      expectInputWaitEnd(await run(), ['w', 'p']);
    });
  });
});
