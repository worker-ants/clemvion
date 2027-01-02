import type { ExecutionContext } from '../../nodes/core/node-handler.interface';
import {
  CALL_STACK_SCHEMA_VERSION,
  type ResumeCallStack,
  type ResumeCallStackFrame,
} from '../../shared/execution-resume/resume-call-stack.types';
import {
  PARK_RELEASED,
  type ProcessTurnResult,
} from '../../shared/execution-resume/process-turn-result';
import {
  type Execution,
  ExecutionStatus,
} from '../executions/entities/execution.entity';
import {
  type NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import type { Node } from '../nodes/entities/node.entity';
import {
  ExecutionEventType,
  NodeEventType,
} from '../websocket/websocket-events.types';
import { mockOutput } from './__test__/mock-output';
import {
  executionId,
  flushPromises,
  withWorkspace,
  workflowId,
} from './__test-utils__/engine-service-harness';
import {
  type Graph,
  nodeEventsOf,
  registerHandler,
} from './__test-utils__/engine-spec-helpers';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import {
  type StoredRowsHarness,
  SUB_WF,
  createStoredRowsHarness,
  trigger,
} from './__test-utils__/stored-rows-harness';
import { RehydrationError } from './ai-conversation-helpers';
import { ServerAbortReason } from './server-abort';
import {
  ExecutionCancelledError,
  ServerShutdownInterruptedError,
} from './workflow-errors';

const MID_WF = 'mid-wf';
const OUTER_WF = 'outer-wf';
const DEEP_WF = 'deep-wf';
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 동기 서브 워크플로우 호출의 시간 한도(REQ-SUBWF-012)가 입력을 기다리다 재개한 구간에도 걸리는지 본다
 * (CLE-NODE-SUBWF-TIMEOUT). 한도는 실제로 돈 시간으로 재고 기다린 시간은 뺀다.
 *
 * 시계는 가짜다. `work` 노드는 `durations` 에 적은 만큼 돌고 신호가 끊기면 `AbortError` 로 끝난다.
 */
describe('ExecutionEngineService — 재개한 동기 서브 워크플로우의 시간 한도 (REQ-SUBWF-012)', () => {
  let s: StoredRowsHarness;
  /** `work` 노드가 도는 시간(ms). 적지 않은 노드는 바로 끝난다. */
  let durations: Record<string, number>;
  /** 신호를 보지 않는 `work` 노드. */
  let deaf: Set<string>;
  /** 다 돈 뒤 일반 에러로 끝나는 `work` 노드. */
  let failing: Set<string>;
  /** 끝까지 돈 `work` · `step` 노드. */
  const finished = () => s.ran;
  /** DB 에 저장된 호출 스택. */
  let storedCallStack: ResumeCallStack | null;

  const rowsOf = (nodeId: string): NodeExecution[] =>
    s.rows.filter((r) => r.nodeId === nodeId);
  const lastRowOf = (nodeId: string): NodeExecution => rowsOf(nodeId).at(-1)!;
  const emitted = () =>
    s.h.mockWebsocketService.emitExecutionEvent.mock.calls.map(
      (c: unknown[]) => c[1],
    );
  const abortError = () =>
    Object.assign(new Error('The operation was aborted'), {
      name: 'AbortError',
    });

  const inWf = (
    wf: string,
    id: string,
    type: string,
    config: Record<string, unknown> = {},
  ): Partial<Node> => graphNode(id, type, config, { workflowId: wf });
  const callNode = (
    wf: string,
    id: string,
    target: string,
    timeout: number,
  ): Partial<Node> =>
    inWf(wf, id, 'workflow', { workflowId: target, mode: 'sync', timeout });

  /** sub-t → ask → work → ask2 → work2. */
  const subGraph = () => ({
    nodes: [
      trigger('sub-t', SUB_WF),
      inWf(SUB_WF, 'ask', 'form'),
      inWf(SUB_WF, 'work', 'work'),
      inWf(SUB_WF, 'ask2', 'form'),
      inWf(SUB_WF, 'work2', 'work'),
    ],
    edges: [
      graphEdge('sub-t', 'out', 'ask'),
      graphEdge('ask', 'out', 'work'),
      graphEdge('work', 'out', 'ask2'),
      graphEdge('ask2', 'out', 'work2'),
    ],
  });
  /** sub-t → ask → work. 대기가 한 번뿐인 서브 워크플로우다. */
  const shortSubGraph = () => ({
    nodes: subGraph().nodes.slice(0, 3),
    edges: subGraph().edges.slice(0, 2),
  });
  /** mid-t → wf-mid ─out→ mid-work, └error→ mid-err */
  const midGraph = (timeout = 0) => ({
    nodes: [
      trigger('mid-t', MID_WF),
      callNode(MID_WF, 'wf-mid', SUB_WF, timeout),
      inWf(MID_WF, 'mid-work', 'work'),
      inWf(MID_WF, 'mid-err', 'step'),
    ],
    edges: [
      graphEdge('mid-t', 'out', 'wf-mid'),
      graphEdge('wf-mid', 'out', 'mid-work'),
      graphEdge('wf-mid', 'error', 'mid-err'),
    ],
  });
  /** outer-t → wf-outer ─out→ outer-ok, └error→ outer-err */
  const outerGraph = () => ({
    nodes: [
      trigger('outer-t', OUTER_WF),
      callNode(OUTER_WF, 'wf-outer', MID_WF, 0),
      inWf(OUTER_WF, 'outer-ok', 'step'),
      inWf(OUTER_WF, 'outer-err', 'step'),
    ],
    edges: [
      graphEdge('outer-t', 'out', 'wf-outer'),
      graphEdge('wf-outer', 'out', 'outer-ok'),
      graphEdge('wf-outer', 'error', 'outer-err'),
    ],
  });
  /** t → wf-top ─out→ top-ok, └error→ top-err */
  const topGraph = (target: string, timeout = 0) => ({
    nodes: [
      trigger('t', workflowId),
      callNode(workflowId, 'wf-top', target, timeout),
      inWf(workflowId, 'top-ok', 'step'),
      inWf(workflowId, 'top-err', 'step'),
    ],
    edges: [
      graphEdge('t', 'out', 'wf-top'),
      graphEdge('wf-top', 'out', 'top-ok'),
      graphEdge('wf-top', 'error', 'top-err'),
    ],
  });

  type FrameTimes = Pick<ResumeCallStackFrame, 'timeoutMs' | 'activeRunningMs'>;
  const oneFrame = (times: object): ResumeCallStack => ({
    version: CALL_STACK_SCHEMA_VERSION,
    frames: [
      {
        workflowId: SUB_WF,
        invokerNodeId: 'wf-top',
        recursionDepth: 1,
        ...times,
      },
    ],
  });
  const twoFrames = (outer: object, inner: object): ResumeCallStack => ({
    version: CALL_STACK_SCHEMA_VERSION,
    frames: [
      {
        workflowId: MID_WF,
        invokerNodeId: 'wf-top',
        recursionDepth: 1,
        ...outer,
      },
      {
        workflowId: SUB_WF,
        invokerNodeId: 'wf-mid',
        recursionDepth: 2,
        ...inner,
      },
    ],
  });
  const threeFrames = (
    outermost: object,
    middle: object,
    inner: object,
  ): ResumeCallStack => ({
    version: CALL_STACK_SCHEMA_VERSION,
    frames: [
      {
        workflowId: OUTER_WF,
        invokerNodeId: 'wf-top',
        recursionDepth: 1,
        ...outermost,
      },
      {
        workflowId: MID_WF,
        invokerNodeId: 'wf-outer',
        recursionDepth: 2,
        ...middle,
      },
      {
        workflowId: SUB_WF,
        invokerNodeId: 'wf-mid',
        recursionDepth: 3,
        ...inner,
      },
    ],
  });
  const storedTimes = (): FrameTimes[] =>
    (storedCallStack?.frames ?? []).map(({ timeoutMs, activeRunningMs }) => ({
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(activeRunningMs === undefined ? {} : { activeRunningMs }),
    }));

  /** 행을 새로 만들고 저장하면 표에 들어가고, 실행 상태를 저장할 때마다 호출 스택도 저장된다. */
  const armStore = (): void => {
    // 대기로 바꿀 때는 실행 행을 통째로 저장하고 그 밖의 전이는 UPDATE 로 저장한다.
    s.h.mockExecutionRepo.save.mockImplementation(
      (entity: Partial<Execution>) => {
        if (entity.status) s.h.dbExecutionStatus = entity.status;
        storedCallStack = JSON.parse(
          JSON.stringify(entity.resumeCallStack ?? null),
        ) as ResumeCallStack | null;
        return Promise.resolve(entity);
      },
    );
    let created = 0;
    s.h.mockNodeExecutionRepo.create.mockImplementation(
      (data: Partial<NodeExecution>) => {
        created += 1;
        return {
          id: `new-${data.nodeId}-${created}`,
          startedAt: new Date(),
          parentNodeExecutionId: null,
          ...data,
        };
      },
    );
    s.h.mockNodeExecutionRepo.save.mockImplementation(
      (entity: NodeExecution) => {
        if (!s.rows.includes(entity)) s.rows.push(entity);
        return Promise.resolve(entity);
      },
    );
    s.h.mockExecutionRepo.query.mockImplementation(
      (_sql: string, params: unknown[]) => {
        s.h.dbExecutionStatus = params[1] as ExecutionStatus;
        storedCallStack = params[6]
          ? (JSON.parse(params[6] as string) as ResumeCallStack)
          : null;
        return Promise.resolve([{ id: executionId }]);
      },
    );
  };

  /** `run` 이 끝날 때까지 가짜 시계를 `ms` 만큼 돌린다. */
  const settle = async <T>(run: Promise<T>, ms: number): Promise<T> => {
    let ended = false;
    const end = () => {
      ended = true;
    };
    run.then(end, end);
    await jest.advanceTimersByTimeAsync(ms);
    for (let i = 0; i < 20 && !ended; i++) await flushPromises();
    if (!ended) throw new Error(`${ms}ms 안에 끝나지 않았다`);
    return run;
  };

  /** `rowId` 에서 기다리는 실행에 입력을 보내고 `ms` 동안 돌린다. */
  const answer = async (
    rowId: string,
    callStack: ResumeCallStack | null,
    ms: number,
  ): Promise<void> => {
    await settle(
      s.send(
        rowId,
        { type: 'form_submitted', formData: { ok: true } },
        callStack,
      ),
      ms,
    );
  };

  beforeEach(async () => {
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    s = await createStoredRowsHarness();
    durations = {};
    deaf = new Set();
    failing = new Set();
    storedCallStack = null;
    registerHandler(
      s.h.handlerRegistry,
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
    registerHandler(s.h.handlerRegistry, 'work', (_input, _config, context) => {
      const nodeId = context.nodeId as string;
      const signal = deaf.has(nodeId) ? undefined : context.abortSignal;
      return new Promise((resolve, reject) => {
        const done = setTimeout(() => {
          if (failing.has(nodeId)) return reject(new Error('boom'));
          s.ran.push(nodeId);
          resolve(mockOutput({ by: nodeId }));
        }, durations[nodeId] ?? 0);
        signal?.addEventListener(
          'abort',
          () => {
            clearTimeout(done);
            reject(abortError());
          },
          { once: true },
        );
      });
    });
    armStore();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  /** 메인 → SUB 에서 `ask` 가 기다리는 실행. */
  const waitInSub = (
    graph: Graph = shortSubGraph(),
    called: Record<string, Graph> = {},
  ): void => {
    s.armNodes({
      [workflowId]: topGraph(SUB_WF),
      [SUB_WF]: graph,
      ...called,
    });
    s.row('row-t', 't');
    runningInvokerRow('row-top', 'wf-top');
    s.row('row-sub-t', 'sub-t', { parentNodeExecutionId: 'row-top' });
    s.waitingRow('row-ask', 'ask', { parentNodeExecutionId: 'row-top' });
  };
  /** 안쪽이 끝나기를 기다리는 호출 노드의 행. */
  const runningInvokerRow = (
    id: string,
    nodeId: string,
    parentNodeExecutionId: string | null = null,
  ): void =>
    s.row(id, nodeId, {
      status: NodeExecutionStatus.RUNNING,
      outputData: null as never,
      parentNodeExecutionId: parentNodeExecutionId as never,
    });
  /** 메인 → MID → SUB 에서 `ask` 가 기다리는 실행. */
  const waitInNestedSub = (mid: Graph = midGraph()): void => {
    s.armNodes({
      [workflowId]: topGraph(MID_WF),
      [MID_WF]: mid,
      [SUB_WF]: shortSubGraph(),
    });
    s.row('row-t', 't');
    runningInvokerRow('row-top', 'wf-top');
    runningInvokerRow('row-mid', 'wf-mid', 'row-top');
    s.waitingRow('row-ask', 'ask', { parentNodeExecutionId: 'row-mid' });
  };
  /** 메인 → OUTER → MID → SUB 에서 `ask` 가 기다리는 실행. */
  const waitInThreeCalls = (): void => {
    s.armNodes({
      [workflowId]: topGraph(OUTER_WF),
      [OUTER_WF]: outerGraph(),
      [MID_WF]: midGraph(),
      [SUB_WF]: shortSubGraph(),
    });
    s.row('row-t', 't');
    runningInvokerRow('row-top', 'wf-top');
    runningInvokerRow('row-outer', 'wf-outer', 'row-top');
    runningInvokerRow('row-mid', 'wf-mid', 'row-outer');
    s.waitingRow('row-ask', 'ask', { parentNodeExecutionId: 'row-mid' });
  };
  const TIMED_OUT = {
    port: 'error',
    output: { error: { code: 'SUB_WORKFLOW_TIMEOUT' } },
  };

  describe('실행하다 기다리고 재개하기를 되풀이한다', () => {
    /** 처음부터 돌려 `ask` 에서 기다리게 한다. */
    const start = async (ms: number): Promise<void> => {
      s.armExecution(ExecutionStatus.PENDING);
      s.h.mockExecutionRepo.create.mockImplementation(
        (data: Partial<Execution>) => ({ ...data, id: executionId }),
      );
      // 실행 슬롯을 얻으면 DB 상태가 running 이 된다.
      (
        s.h.mockExecutionRepo.manager as unknown as { transaction: jest.Mock }
      ).transaction.mockImplementation(
        (cb: (m: { query: jest.Mock }) => unknown) => {
          s.h.dbExecutionStatus = ExecutionStatus.RUNNING;
          return cb({ query: jest.fn().mockResolvedValue([{ id: 'x' }]) });
        },
      );
      const run = s.h.service.execute(workflowId, {}, { workspaceId: 'ws-1' });
      for (let i = 0; i < 20; i++) await flushPromises();
      await settle(run, ms);
      for (let i = 0; i < 20; i++) await flushPromises();
      expect(s.h.dbExecutionStatus).toBe(ExecutionStatus.WAITING_FOR_INPUT);
    };
    /** sub-t → warmup → ask → work → ask2 → work2. */
    const cyclingGraph = () => {
      const { nodes, edges } = subGraph();
      return {
        nodes: [...nodes, inWf(SUB_WF, 'warmup', 'work')],
        edges: [
          graphEdge('sub-t', 'out', 'warmup'),
          graphEdge('warmup', 'out', 'ask'),
          ...edges.slice(1),
        ],
      };
    };

    it('돈 시간만 더해 저장하고 기다린 시간은 빼며, 더한 시간이 한도에 닿으면 에러 포트로 보낸다', async () => {
      s.armNodes({
        [workflowId]: topGraph(SUB_WF, 10),
        [SUB_WF]: cyclingGraph(),
      });
      durations = { warmup: 3_000, work: 4_000, work2: 3_001 };

      await start(3_000);
      expect(storedTimes()).toEqual([
        { timeoutMs: 10_000, activeRunningMs: 3_000 },
      ]);

      // 하루를 기다려도 더해지지 않는다.
      jest.setSystemTime(Date.now() + DAY_MS);
      await answer(lastRowOf('ask').id, storedCallStack, 4_000);
      expect(finished()).toContain('work');
      expect(storedTimes()).toEqual([
        { timeoutMs: 10_000, activeRunningMs: 7_000 },
      ]);

      // 남은 3초를 넘기면 끊긴다.
      jest.setSystemTime(Date.now() + DAY_MS);
      await answer(lastRowOf('ask2').id, storedCallStack, 3_000);
      expect(finished()).not.toContain('work2');
      expect(lastRowOf('work2').status).toBe(NodeExecutionStatus.CANCELLED);
      expect(lastRowOf('wf-top')).toMatchObject({
        status: NodeExecutionStatus.FAILED,
        outputData: TIMED_OUT,
      });
      expect(finished().at(-1)).toBe('top-err');
      expect(emitted()).toContain(ExecutionEventType.EXECUTION_COMPLETED);
    });

    it('더한 시간이 한도 안이면 끝까지 돌고 성공 포트로 나간다', async () => {
      s.armNodes({
        [workflowId]: topGraph(SUB_WF, 10),
        [SUB_WF]: cyclingGraph(),
      });
      durations = { warmup: 3_000, work: 4_000, work2: 2_999 };

      await start(3_000);
      jest.setSystemTime(Date.now() + DAY_MS);
      await answer(lastRowOf('ask').id, storedCallStack, 4_000);
      jest.setSystemTime(Date.now() + DAY_MS);
      await answer(lastRowOf('ask2').id, storedCallStack, 2_999);

      expect(finished()).toContain('work2');
      expect(finished().at(-1)).toBe('top-ok');
      expect(lastRowOf('wf-top').status).toBe(NodeExecutionStatus.COMPLETED);
    });

    it('한도가 0 인 호출의 프레임에는 두 값을 남기지 않는다', async () => {
      s.armNodes({
        [workflowId]: topGraph(SUB_WF, 0),
        [SUB_WF]: cyclingGraph(),
      });
      durations = { warmup: 3_000 };

      await start(3_000);

      expect(storedCallStack).toEqual(oneFrame({}));
    });

    it('겹친 호출이면 안쪽이 돈 시간을 바깥 프레임에도 더한다', async () => {
      s.armNodes({
        [workflowId]: topGraph(MID_WF, 60),
        [MID_WF]: {
          nodes: [...midGraph(20).nodes, inWf(MID_WF, 'mid-warmup', 'work')],
          edges: [
            graphEdge('mid-t', 'out', 'mid-warmup'),
            graphEdge('mid-warmup', 'out', 'wf-mid'),
            ...midGraph().edges.slice(1),
          ],
        },
        [SUB_WF]: cyclingGraph(),
      });
      durations = { 'mid-warmup': 1_000, warmup: 3_000, work: 4_000 };

      await start(4_000);
      expect(storedTimes()).toEqual([
        { timeoutMs: 60_000, activeRunningMs: 4_000 },
        { timeoutMs: 20_000, activeRunningMs: 3_000 },
      ]);

      jest.setSystemTime(Date.now() + DAY_MS);
      await answer(lastRowOf('ask').id, storedCallStack, 4_000);
      expect(storedTimes()).toEqual([
        { timeoutMs: 60_000, activeRunningMs: 8_000 },
        { timeoutMs: 20_000, activeRunningMs: 7_000 },
      ]);
    });
  });

  describe('호출 하나를 재개한다', () => {
    it('남은 한도에서 진행 중인 노드를 끊고 설정한 한도로 에러를 남긴다', async () => {
      waitInSub();
      durations = { work: 60_000 };

      const run = answer(
        'row-ask',
        oneFrame({ timeoutMs: 5_000, activeRunningMs: 3_000 }),
        2_000,
      );
      await run;

      expect(lastRowOf('work')).toMatchObject({
        status: NodeExecutionStatus.CANCELLED,
        error: { code: 'AbortError' },
      });
      const { outputData } = s.rowOf('row-top');
      expect(outputData).toMatchObject(TIMED_OUT);
      expect(JSON.stringify(outputData)).toContain('5000ms');
      expect(s.rowOf('row-top').status).toBe(NodeExecutionStatus.FAILED);
      expect(finished()).toEqual(['top-err']);
    });

    it('남은 한도 전에 끝나면 결과를 성공 포트로 보내고 타이머를 남기지 않는다', async () => {
      waitInSub();
      durations = { work: 1_999 };

      await answer(
        'row-ask',
        oneFrame({ timeoutMs: 5_000, activeRunningMs: 3_000 }),
        1_999,
      );

      expect(finished()).toEqual(['work', 'top-ok']);
      expect(s.rowOf('row-top')).toMatchObject({
        status: NodeExecutionStatus.COMPLETED,
        outputData: { output: { result: { by: 'work' } } },
      });
      expect(jest.getTimerCount()).toBe(0);
    });

    it('신호를 보지 않는 마지막 노드가 한도를 넘겨 끝나도 에러 포트로 보낸다', async () => {
      waitInSub();
      durations = { work: 6_000 };
      deaf.add('work');

      await answer(
        'row-ask',
        oneFrame({ timeoutMs: 5_000, activeRunningMs: 0 }),
        6_000,
      );

      expect(lastRowOf('work').status).toBe(NodeExecutionStatus.COMPLETED);
      expect(s.rowOf('row-top').outputData).toMatchObject(TIMED_OUT);
      expect(finished()).toEqual(['work', 'top-err']);
    });

    it('타이머로 잴 수 없게 긴 한도는 노드 경계에서 지난 시간으로 확인한다', async () => {
      const { nodes, edges } = shortSubGraph();
      waitInSub({
        nodes: [...nodes, inWf(SUB_WF, 'last', 'step')],
        edges: [...edges, graphEdge('work', 'out', 'last')],
      });
      durations = { work: 1_000 };
      // 실행 전체의 시간 한도가 먼저 걸리지 않게 끈다.
      (
        s.h.service as unknown as { maxActiveRunningMs: number }
      ).maxActiveRunningMs = 0;
      const timeoutMs = 3_000_000_000;

      const run = s.send(
        'row-ask',
        { type: 'form_submitted', formData: {} },
        oneFrame({ timeoutMs, activeRunningMs: 0 }),
      );
      await jest.advanceTimersByTimeAsync(0);
      // 이 길이는 타이머로 기다릴 수 없어 시계만 옮긴다.
      jest.setSystemTime(Date.now() + timeoutMs);
      await settle(run, 1_000);

      // `last` 전의 노드 경계에서 끝난다.
      expect(finished()).toEqual(['work', 'top-err']);
      expect(s.rowOf('row-top').outputData).toMatchObject(TIMED_OUT);
    });

    it.each([
      ['두 값이 없다', {}],
      ['누적 실행 시간이 없다', { timeoutMs: 1_000 }],
      ['한도가 없다', { activeRunningMs: 1_000 }],
      ['한도가 숫자가 아니다', { timeoutMs: '1000', activeRunningMs: 0 }],
      ['누적 실행 시간이 음수다', { timeoutMs: 1_000, activeRunningMs: -1 }],
      [
        '누적 실행 시간이 null 이다',
        { timeoutMs: 1_000, activeRunningMs: null },
      ],
    ])(
      '프레임에서 한도를 읽을 수 없으면 한도 없이 끝까지 돈다: %s',
      async (_name, times) => {
        waitInSub();
        durations = { work: DAY_MS / 1_000 };

        await answer('row-ask', oneFrame(times), DAY_MS / 1_000);

        expect(finished()).toEqual(['work', 'top-ok']);
      },
    );

    it('한도를 읽을 수 없던 프레임은 다시 기다릴 때도 두 값을 남기지 않는다', async () => {
      waitInSub(subGraph());

      await answer('row-ask', oneFrame({ timeoutMs: 1_000 }), 0);

      expect(storedCallStack).toEqual(oneFrame({}));
    });

    it('이미 한도를 넘긴 호출도 받은 입력은 처리하고 그 뒤에 에러 포트로 보낸다', async () => {
      waitInSub();

      await answer(
        'row-ask',
        oneFrame({ timeoutMs: 5_000, activeRunningMs: 7_000 }),
        10,
      );

      const ask = s.rowOf('row-ask');
      expect(ask.status).toBe(NodeExecutionStatus.COMPLETED);
      expect(JSON.stringify(ask.outputData)).toContain('"ok":true');
      expect(rowsOf('work')).toEqual([]);
      expect(s.rowOf('row-top').outputData).toMatchObject(TIMED_OUT);
      expect(finished()).toEqual(['top-err']);
    });
  });

  describe('겹친 호출을 재개한다', () => {
    it('안쪽 한도만 지나면 안쪽 호출 노드의 에러 포트로 가고 바깥은 남은 한도로 계속 돈다', async () => {
      waitInNestedSub();
      durations = { work: 60_000 };

      await answer(
        'row-ask',
        twoFrames(
          { timeoutMs: 60_000, activeRunningMs: 0 },
          { timeoutMs: 5_000, activeRunningMs: 3_000 },
        ),
        2_000,
      );

      expect(s.rowOf('row-mid')).toMatchObject({
        status: NodeExecutionStatus.FAILED,
        outputData: TIMED_OUT,
      });
      expect(s.rowOf('row-top').status).toBe(NodeExecutionStatus.COMPLETED);
      expect(finished()).toEqual(['mid-err', 'top-ok']);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('바깥 한도만 지나면 안쪽 호출 노드를 cancelled 로 닫고 바깥 호출 노드의 에러 포트로 간다', async () => {
      waitInNestedSub();
      durations = { work: 60_000 };

      await answer(
        'row-ask',
        twoFrames(
          { timeoutMs: 5_000, activeRunningMs: 3_000 },
          { timeoutMs: 60_000, activeRunningMs: 0 },
        ),
        2_000,
      );

      expect(lastRowOf('work').status).toBe(NodeExecutionStatus.CANCELLED);
      expect(s.rowOf('row-mid')).toMatchObject({
        status: NodeExecutionStatus.CANCELLED,
        outputData: null,
        error: { code: 'AbortError' },
      });
      expect(nodeEventsOf(s.h, NodeEventType.NODE_CANCELLED, 'wf-mid')).toEqual(
        [
          expect.objectContaining({
            nodeExecutionId: 'row-mid',
            parentNodeExecutionId: 'row-top',
            error: expect.objectContaining({ code: 'AbortError' }) as unknown,
          }),
        ],
      );
      expect(s.rowOf('row-top')).toMatchObject({
        status: NodeExecutionStatus.FAILED,
        outputData: TIMED_OUT,
      });
      expect(JSON.stringify(s.rowOf('row-top').outputData)).toContain('5000ms');
      // 안쪽 호출 노드의 에러 포트(mid-err)로는 가지 않는다.
      expect(finished()).toEqual(['top-err']);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('두 한도가 모두 지났으면 두 호출 노드를 모두 failed 로 닫는다', async () => {
      waitInNestedSub();

      await answer(
        'row-ask',
        twoFrames(
          { timeoutMs: 5_000, activeRunningMs: 6_000 },
          { timeoutMs: 4_000, activeRunningMs: 6_000 },
        ),
        10,
      );

      for (const id of ['row-mid', 'row-top']) {
        expect(s.rowOf(id)).toMatchObject({
          status: NodeExecutionStatus.FAILED,
          outputData: TIMED_OUT,
        });
      }
      // 바깥 호출도 한도를 넘겼으므로 안쪽 호출 노드의 에러 포트 뒤는 돌지 않는다.
      expect(finished()).toEqual(['top-err']);
    });

    it('안쪽 호출이 끝난 뒤 바깥 서브 워크플로우의 노드가 바깥의 남은 한도에서 끊긴다', async () => {
      waitInNestedSub();
      durations = { work: 1_000, 'mid-work': 60_000 };

      await answer(
        'row-ask',
        twoFrames(
          { timeoutMs: 5_000, activeRunningMs: 2_000 },
          // 안쪽 한도는 안쪽 호출이 끝나면 풀린다.
          { timeoutMs: 2_000, activeRunningMs: 0 },
        ),
        3_000,
      );

      expect(s.rowOf('row-mid').status).toBe(NodeExecutionStatus.COMPLETED);
      expect(lastRowOf('mid-work').status).toBe(NodeExecutionStatus.CANCELLED);
      expect(s.rowOf('row-top').outputData).toMatchObject(TIMED_OUT);
      expect(finished()).toEqual(['work', 'top-err']);
    });

    it('안쪽 호출이 끝난 뒤 바깥 서브 워크플로우에서 다시 기다리면 그때까지 돈 시간을 바깥 프레임에 더한다', async () => {
      const { nodes, edges } = midGraph();
      waitInNestedSub({
        nodes: [...nodes, inWf(MID_WF, 'mid-ask', 'form')],
        edges: [...edges, graphEdge('mid-work', 'out', 'mid-ask')],
      });
      durations = { work: 1_000, 'mid-work': 2_000 };

      await answer(
        'row-ask',
        twoFrames(
          { timeoutMs: 60_000, activeRunningMs: 500 },
          { timeoutMs: 20_000, activeRunningMs: 300 },
        ),
        3_000,
      );

      expect(lastRowOf('mid-ask').status).toBe(
        NodeExecutionStatus.WAITING_FOR_INPUT,
      );
      expect(storedTimes()).toEqual([
        { timeoutMs: 60_000, activeRunningMs: 3_500 },
      ]);
    });

    it('재개한 호출에서 새로 부른 호출이 기다리면 두 호출의 시간을 각각 남긴다', async () => {
      waitInSub(
        {
          nodes: [
            ...subGraph().nodes.slice(0, 2),
            callNode(SUB_WF, 'wf-sub', DEEP_WF, 20),
          ],
          edges: [
            graphEdge('sub-t', 'out', 'ask'),
            graphEdge('ask', 'out', 'wf-sub'),
          ],
        },
        {
          [DEEP_WF]: {
            nodes: [
              trigger('deep-t', DEEP_WF),
              inWf(DEEP_WF, 'deep-work', 'work'),
              inWf(DEEP_WF, 'deep-ask', 'form'),
            ],
            edges: [
              graphEdge('deep-t', 'out', 'deep-work'),
              graphEdge('deep-work', 'out', 'deep-ask'),
            ],
          },
        },
      );
      durations = { 'deep-work': 2_000 };

      await answer(
        'row-ask',
        oneFrame({ timeoutMs: 60_000, activeRunningMs: 1_000 }),
        2_000,
      );

      expect(lastRowOf('deep-ask').status).toBe(
        NodeExecutionStatus.WAITING_FOR_INPUT,
      );
      expect(storedCallStack?.frames.map((f) => f.workflowId)).toEqual([
        SUB_WF,
        DEEP_WF,
      ]);
      expect(storedTimes()).toEqual([
        { timeoutMs: 60_000, activeRunningMs: 3_000 },
        { timeoutMs: 20_000, activeRunningMs: 2_000 },
      ]);
    });

    it('바깥 한도만 지났는데 신호를 보지 않는 마지막 노드까지 돌아 안쪽 호출이 끝났으면 안쪽 호출 노드는 completed 다', async () => {
      waitInNestedSub();
      durations = { work: 3_000 };
      deaf.add('work');

      await answer(
        'row-ask',
        twoFrames(
          { timeoutMs: 5_000, activeRunningMs: 3_000 },
          { timeoutMs: 60_000, activeRunningMs: 0 },
        ),
        3_000,
      );

      expect(s.rowOf('row-mid').status).toBe(NodeExecutionStatus.COMPLETED);
      expect(s.rowOf('row-top').outputData).toMatchObject(TIMED_OUT);
      expect(finished()).toEqual(['work', 'top-err']);
    });

    it('바깥 한도만 지난 뒤 안쪽 호출이 일반 에러로 실패하면 안쪽 호출 노드는 그 에러로 failed 이고 뒤 노드는 돌지 않는다', async () => {
      waitInNestedSub();
      durations = { work: 3_000 };
      deaf.add('work');
      failing.add('work');

      await answer(
        'row-ask',
        twoFrames(
          { timeoutMs: 5_000, activeRunningMs: 3_000 },
          { timeoutMs: 60_000, activeRunningMs: 0 },
        ),
        3_000,
      );

      expect(s.rowOf('row-mid')).toMatchObject({
        status: NodeExecutionStatus.FAILED,
        outputData: {
          port: 'error',
          output: { error: { code: 'SUB_WORKFLOW_FAILED' } },
        },
      });
      expect(s.rowOf('row-top').outputData).toMatchObject(TIMED_OUT);
      expect(finished()).toEqual(['top-err']);
    });

    it('끊긴 안쪽 호출 노드의 행이 없어도 취소를 바깥으로 넘기고 맨 바깥 호출은 한도 초과로 끝난다', async () => {
      waitInThreeCalls();
      s.rows.splice(s.rows.indexOf(s.rowOf('row-mid')), 1);
      durations = { work: 60_000 };

      await answer(
        'row-ask',
        threeFrames(
          { timeoutMs: 5_000, activeRunningMs: 3_000 },
          { timeoutMs: 60_000, activeRunningMs: 0 },
          { timeoutMs: 60_000, activeRunningMs: 0 },
        ),
        2_000,
      );

      expect(nodeEventsOf(s.h, NodeEventType.NODE_CANCELLED, 'wf-mid')).toEqual(
        [],
      );
      expect(s.rowOf('row-outer').status).toBe(NodeExecutionStatus.CANCELLED);
      expect(s.rowOf('row-top').outputData).toMatchObject(TIMED_OUT);
      expect(finished()).toEqual(['top-err']);
    });

    it('호출 셋이 겹쳤을 때 맨 바깥 한도만 지나면 안쪽 호출 노드 둘을 모두 cancelled 로 닫는다', async () => {
      waitInThreeCalls();
      durations = { work: 60_000 };

      await answer(
        'row-ask',
        threeFrames(
          { timeoutMs: 5_000, activeRunningMs: 3_000 },
          { timeoutMs: 60_000, activeRunningMs: 0 },
          { timeoutMs: 60_000, activeRunningMs: 0 },
        ),
        2_000,
      );

      for (const id of ['row-mid', 'row-outer']) {
        expect(s.rowOf(id)).toMatchObject({
          status: NodeExecutionStatus.CANCELLED,
          error: { code: 'AbortError' },
        });
      }
      expect(s.rowOf('row-top')).toMatchObject({
        status: NodeExecutionStatus.FAILED,
        outputData: TIMED_OUT,
      });
      expect(finished()).toEqual(['top-err']);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('호출 셋이 겹쳤을 때 가운데 한도만 지나면 그 호출 노드의 에러 포트로 가고 맨 바깥은 계속 돈다', async () => {
      waitInThreeCalls();
      durations = { work: 60_000 };

      await answer(
        'row-ask',
        threeFrames(
          { timeoutMs: 60_000, activeRunningMs: 0 },
          { timeoutMs: 5_000, activeRunningMs: 3_000 },
          { timeoutMs: 60_000, activeRunningMs: 0 },
        ),
        2_000,
      );

      expect(lastRowOf('work').status).toBe(NodeExecutionStatus.CANCELLED);
      expect(s.rowOf('row-mid')).toMatchObject({
        status: NodeExecutionStatus.CANCELLED,
        error: { code: 'AbortError' },
      });
      expect(s.rowOf('row-outer')).toMatchObject({
        status: NodeExecutionStatus.FAILED,
        outputData: TIMED_OUT,
      });
      expect(JSON.stringify(s.rowOf('row-outer').outputData)).toContain(
        '5000ms',
      );
      expect(s.rowOf('row-top').status).toBe(NodeExecutionStatus.COMPLETED);
      expect(finished()).toEqual(['outer-err', 'top-ok']);
      expect(jest.getTimerCount()).toBe(0);
    });

    it('한도가 없는 안쪽 호출도 바깥 한도가 지나면 끊고 안쪽 호출 노드를 cancelled 로 닫는다', async () => {
      waitInNestedSub();
      durations = { work: 60_000 };

      await answer(
        'row-ask',
        twoFrames({ timeoutMs: 5_000, activeRunningMs: 3_000 }, {}),
        2_000,
      );

      expect(lastRowOf('work').status).toBe(NodeExecutionStatus.CANCELLED);
      expect(s.rowOf('row-mid')).toMatchObject({
        status: NodeExecutionStatus.CANCELLED,
        error: { code: 'AbortError' },
      });
      expect(s.rowOf('row-top')).toMatchObject({
        status: NodeExecutionStatus.FAILED,
        outputData: TIMED_OUT,
      });
      expect(finished()).toEqual(['top-err']);
      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('재개한 턴', () => {
    const contextOf = (): ExecutionContext => {
      const { contextService } = s.h;
      return withWorkspace(
        contextService.createContext(executionId, workflowId),
      );
    };
    /** `ask` 의 턴을 `runTurn` 으로 바꿔 호출 체인을 끝까지 돌린다. */
    const drive = (
      callStack: ResumeCallStack,
      context: ExecutionContext,
      runTurn: () => Promise<ProcessTurnResult>,
    ) => {
      s.armExecution(ExecutionStatus.RUNNING);
      const savedExecution = {
        id: executionId,
        workflowId,
        status: ExecutionStatus.RUNNING,
        startedAt: new Date(),
        recursionDepth: 0,
        inputData: {},
      } as Execution;
      const run = s.h.service.driveCalledFrames(savedExecution, context, {
        frames: callStack.frames,
        node: inWf(SUB_WF, 'ask', 'form') as Node,
        nodeExec: s.rowOf('row-ask'),
        runTurn,
        workflowInput: {},
      });
      return { run, savedExecution };
    };
    const turnOf = (ms: number, result?: typeof PARK_RELEASED) => () =>
      new Promise<ProcessTurnResult>((resolve) => {
        setTimeout(() => resolve(result), ms);
      });

    it('턴이 도는 시간도 세고, 턴은 끊지 않고 끝난 뒤 첫 노드 경계에서 한도를 확인한다', async () => {
      waitInSub();
      let turnEnded = false;
      const { run } = drive(
        oneFrame({ timeoutMs: 5_000, activeRunningMs: 3_000 }),
        contextOf(),
        async () => {
          await turnOf(9_000)();
          turnEnded = true;
          return undefined;
        },
      );

      await settle(run, 9_010);

      expect(turnEnded).toBe(true);
      expect(rowsOf('work')).toEqual([]);
      expect(finished()).toEqual(['top-err']);
    });

    it('서브 워크플로우의 마지막 노드인 턴이 한도를 넘겨 끝나도 에러 포트로 보낸다', async () => {
      const { nodes, edges } = subGraph();
      waitInSub({ nodes: nodes.slice(0, 2), edges: edges.slice(0, 1) });
      const { run } = drive(
        oneFrame({ timeoutMs: 5_000, activeRunningMs: 3_000 }),
        contextOf(),
        turnOf(2_000),
      );

      await settle(run, 2_010);

      expect(s.rowOf('row-top').outputData).toMatchObject(TIMED_OUT);
      expect(finished()).toEqual(['top-err']);
    });

    it('한도를 넘긴 턴이 다시 입력을 기다리면 에러로 끝내지 않고 누적 실행 시간을 프레임에 남긴다', async () => {
      waitInSub();
      const context = contextOf();
      const before = context.abortSignal;
      const snapshot = {} as Execution;
      const { run } = drive(
        oneFrame({ timeoutMs: 5_000, activeRunningMs: 3_000 }),
        context,
        async () => {
          await turnOf(9_000)();
          s.h.service.stageDurableResumeSnapshot(snapshot, context);
          return PARK_RELEASED;
        },
      );

      await expect(settle(run, 9_000)).resolves.toMatchObject({ parked: true });

      expect(snapshot.resumeCallStack).toEqual(
        oneFrame({ timeoutMs: 5_000, activeRunningMs: 12_000 }),
      );
      expect(s.rowOf('row-top').status).toBe(NodeExecutionStatus.RUNNING);
      expect(finished()).toEqual([]);
      // 대기에 들어가면 타이머와 신호를 모두 푼다.
      expect(jest.getTimerCount()).toBe(0);
      expect(context.abortSignal).toBe(before);
    });

    it('호출 셋이 겹친 채 다시 기다려도 타이머와 신호를 모두 푼다', async () => {
      waitInThreeCalls();
      const context = contextOf();
      const segment = new AbortController();
      context.abortSignal = segment.signal;
      const times = { timeoutMs: 5_000, activeRunningMs: 0 };
      const { run } = drive(
        threeFrames(times, times, times),
        context,
        turnOf(1_000, PARK_RELEASED),
      );

      await expect(settle(run, 1_000)).resolves.toMatchObject({ parked: true });

      expect(jest.getTimerCount()).toBe(0);
      expect(context.abortSignal).toBe(segment.signal);
    });

    it('한도를 넘긴 뒤 턴이 일반 에러로 실패하면 한도 초과로 바꾼다', async () => {
      waitInSub();
      const { run } = drive(
        oneFrame({ timeoutMs: 5_000, activeRunningMs: 3_000 }),
        contextOf(),
        async () => {
          await turnOf(2_000)();
          throw new Error('llm failed');
        },
      );

      await settle(run, 2_000);

      expect(s.rowOf('row-top').outputData).toMatchObject(TIMED_OUT);
    });

    it('한도 전에 턴이 실패하면 그 실패를 그대로 에러 포트로 보낸다', async () => {
      waitInSub();
      const { run } = drive(
        oneFrame({ timeoutMs: 5_000, activeRunningMs: 3_000 }),
        contextOf(),
        async () => {
          await turnOf(1_999)();
          throw new Error('llm failed');
        },
      );

      await settle(run, 1_999);

      expect(s.rowOf('row-top').outputData).toMatchObject({
        port: 'error',
        output: { error: { code: 'SUB_WORKFLOW_FAILED' } },
      });
    });

    it.each([
      ['사용자 실행 중지', () => new ExecutionCancelledError(executionId)],
      ['서버 쪽 중단', () => new ServerShutdownInterruptedError()],
      [
        '재개 절차의 실패',
        () => new RehydrationError('RESUME_CHECKPOINT_MISSING', 'gone'),
      ],
    ])(
      '한도를 넘긴 뒤에 난 %s 는 한도 초과로 바꾸지 않고 그대로 던진다',
      async (_name, makeError) => {
        waitInNestedSub();
        const error = makeError();
        const { run } = drive(
          twoFrames(
            { timeoutMs: 5_000, activeRunningMs: 5_000 },
            { timeoutMs: 5_000, activeRunningMs: 5_000 },
          ),
          contextOf(),
          () => Promise.reject(error),
        );

        await expect(settle(run, 10)).rejects.toBe(error);

        expect(s.rowOf('row-mid').status).toBe(NodeExecutionStatus.RUNNING);
        expect(s.rowOf('row-top').status).toBe(NodeExecutionStatus.RUNNING);
        expect(jest.getTimerCount()).toBe(0);
      },
    );

    it('한도를 넘긴 호출이 없으면 노드 취소는 지금처럼 그대로 던진다', async () => {
      waitInNestedSub();
      const error = abortError();
      const { run } = drive(
        twoFrames(
          { timeoutMs: 5_000, activeRunningMs: 0 },
          { timeoutMs: 5_000, activeRunningMs: 0 },
        ),
        contextOf(),
        () => Promise.reject(error),
      );

      await expect(settle(run, 10)).rejects.toBe(error);

      expect(s.rowOf('row-mid').status).toBe(NodeExecutionStatus.RUNNING);
      expect(s.rowOf('row-top').status).toBe(NodeExecutionStatus.RUNNING);
    });

    it('겹친 호출의 노드가 도는 중에 서버 쪽 중단이 오면 한도를 넘겼어도 그 중단으로 끝난다', async () => {
      waitInNestedSub();
      durations = { work: 60_000 };
      const context = contextOf();
      const server = new AbortController();
      context.abortSignal = server.signal;
      const interruption = new ServerShutdownInterruptedError();
      const { run } = drive(
        twoFrames(
          { timeoutMs: 5_000, activeRunningMs: 0 },
          { timeoutMs: 5_000, activeRunningMs: 0 },
        ),
        context,
        turnOf(0),
      );
      run.catch(() => undefined);
      await jest.advanceTimersByTimeAsync(1_000);

      server.abort(new ServerAbortReason(interruption));

      await expect(settle(run, 10)).rejects.toBe(interruption);
      expect(lastRowOf('work').status).toBe(NodeExecutionStatus.FAILED);
      expect(context.abortSignal).toBe(server.signal);
      expect(jest.getTimerCount()).toBe(0);
    });
  });
});
