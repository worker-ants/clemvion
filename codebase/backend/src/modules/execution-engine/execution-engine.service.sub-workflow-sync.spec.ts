import { ExecutionEngineService } from './execution-engine.service';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import { ExecutionContextService } from './context/execution-context.service';
import {
  Execution,
  ExecutionStatus,
} from '../executions/entities/execution.entity';
import { NodeExecutionStatus } from '../node-executions/entities/node-execution.entity';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import { Edge } from '../edges/entities/edge.entity';
import {
  ExecutionContext,
  NodeHandler,
} from '../../nodes/core/node-handler.interface';
import { CALL_STACK_SCHEMA_VERSION } from '../../shared/execution-resume/resume-call-stack.types';
import { ParkReleaseSignal } from '../../shared/execution-resume/park-release-signal';
import { PARK_RELEASED } from '../../shared/execution-resume/process-turn-result';
import {
  ExecutionCancelledError,
  ExecutionInterruptedError,
  ServerShutdownInterruptedError,
  SubWorkflowTimeoutError,
} from './workflow-errors';
import { ServerAbortReason } from './server-abort';
import { mockOutput } from './__test__/mock-output';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import {
  type EngineServiceHarness,
  createEngineServiceHarness,
  executionId,
  withWorkspace,
  workflowId,
} from './__test-utils__/engine-service-harness';

/**
 * ExecutionEngineService 단위 테스트: 동기 서브 워크플로우의 결과 기준과 시간 한도.
 *
 * - 결과 기준(CLE-NODE-SUBWF 「최종 노드 출력」): 대기 없이 끝난 호출(`executeInline`)과 대기 뒤
 *   재개한 호출(`driveCallStackResume` → `driveResumeFrame`)이 같은 자식 워크플로우에서 같은 결과를 낸다.
 * - 시간 한도(REQ-SUBWF-012): `executeInline` 이 `timeoutMs` 를 넘긴 호출을 `SubWorkflowTimeoutError` 로 끝낸다.
 *
 * 서비스 구성과 mock 레포지토리는 `__test-utils__/engine-service-harness.ts` 공용 하네스가 만든다.
 */
describe('ExecutionEngineService — 동기 서브 워크플로우', () => {
  let h: EngineServiceHarness;
  let service: ExecutionEngineService;
  let handlerRegistry: NodeHandlerRegistry;
  let contextService: ExecutionContextService;

  const SUB_WF = 'sub-wf';
  const TOP_WF = 'top-wf';

  const inWorkflow = (
    wf: string,
    nodes: Partial<Node>[],
    edges: Partial<Edge>[],
  ) => ({
    nodes: nodes.map((n) => ({ ...n, workflowId: wf })),
    edges: edges.map((e) => ({ ...e, workflowId: wf })),
  });

  /** 워크플로우 ID 별 그래프를 노드 · 연결선 레포지토리에 건다. */
  const armGraphs = (
    graphs: Record<string, { nodes: Partial<Node>[]; edges: Partial<Edge>[] }>,
  ) => {
    h.mockNodeRepo.findBy.mockImplementation(
      ({ workflowId: wf }: { workflowId: string }) =>
        Promise.resolve(graphs[wf]?.nodes ?? []),
    );
    h.mockEdgeRepo.findBy.mockImplementation(
      ({ workflowId: wf }: { workflowId: string }) =>
        Promise.resolve(graphs[wf]?.edges ?? []),
    );
  };

  const trigger = (id = 'trig') =>
    graphNode(id, 'manual_trigger', {}, { category: NodeCategory.TRIGGER });

  const register = (
    type: string,
    execute: NodeHandler['execute'],
  ): NodeHandler => {
    const handler: NodeHandler = {
      validate: () => ({ valid: true, errors: [] }),
      execute: jest.fn(execute),
    };
    handlerRegistry.register(type, handler);
    return handler;
  };

  const newContext = (): ExecutionContext =>
    withWorkspace(contextService.createContext(executionId, workflowId));

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    ({ service, handlerRegistry } = h);
    contextService = (
      service as unknown as { contextService: ExecutionContextService }
    ).contextService;
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  // ──────────────────────────────────────────────────────────────────────
  // 결과 기준 — 대기 없이 vs 대기 뒤 재개
  // ──────────────────────────────────────────────────────────────────────
  describe('결과 기준 (CLE-NODE-SUBWF 최종 노드 출력)', () => {
    // trig → gate → router ─a→ n-a
    //                      └b→ n-b → n-b2
    // 정렬 순서가 trig, gate, router, n-a, n-b, n-b2 라 정렬상 마지막 노드(n-b2)는 router 가 a 포트를 고르면
    // 실행되지 않는다. 마지막으로 실행한 노드는 n-a 다.
    const subGraph = () =>
      inWorkflow(
        SUB_WF,
        [
          trigger(),
          graphNode('gate', 'r_gate'),
          graphNode('router', 'r_router'),
          graphNode('n-a', 'r_leaf_a'),
          graphNode('n-b', 'r_leaf_b'),
          graphNode('n-b2', 'r_leaf_b'),
        ],
        [
          graphEdge('trig', 'out', 'gate'),
          graphEdge('gate', 'out', 'router'),
          graphEdge('router', 'a', 'n-a'),
          graphEdge('router', 'b', 'n-b'),
          graphEdge('n-b', 'out', 'n-b2'),
        ],
      );
    const invokerNode = graphNode(
      'wf-node',
      'workflow',
      { workflowId: SUB_WF, mode: 'sync' },
      { workflowId: TOP_WF },
    );

    beforeEach(() => {
      register('r_gate', async () => mockOutput({ gate: 'passed' }));
      register('r_router', async () =>
        mockOutput({ routed: 'a' }, { port: 'a' }),
      );
      register('r_leaf_a', async () => mockOutput({ from: 'A' }));
      register('r_leaf_b', async () => mockOutput({ from: 'B' }));
      armGraphs({
        [SUB_WF]: subGraph(),
        [TOP_WF]: inWorkflow(TOP_WF, [invokerNode], []),
      });
    });

    type ResumeSubject = {
      driveCallStackResume: (
        savedExecution: unknown,
        context: ExecutionContext,
        opts: Record<string, unknown>,
      ) => Promise<void>;
      dispatchResumeTurn: (ctx: {
        context: ExecutionContext;
      }) => Promise<unknown>;
      injectInvokerOutput: (
        context: ExecutionContext,
        node: unknown,
        subOutput: unknown,
      ) => void;
      finalizeResumedExecutionOutcome: (
        execution: unknown,
        err: unknown,
      ) => Promise<void>;
    };

    /**
     * gate 에서 대기했다가 재개해 서브 워크플로우 frame 하나를 끝까지 돈다. 주입된 결과를 돌려준다.
     * `gatePort` 를 주면 재개 턴의 gate 출력이 그 포트를 고른다.
     */
    const resumeAtGate = async (gatePort?: string) => {
      const svc = service as unknown as ResumeSubject;
      // 재개 턴은 gate 의 출력만 쓰고 계속 진행한다(PARK_RELEASED 아님).
      jest
        .spyOn(svc, 'dispatchResumeTurn')
        .mockImplementation(async ({ context }) => {
          contextService.setNodeOutputs(
            service.contextKeyOf(context),
            'gate',
            {
              config: {},
              output: { gate: 'passed' },
              ...(gatePort ? { port: gatePort } : {}),
            },
            {
              gate: 'passed',
              ...(gatePort ? { _selectedPort: gatePort } : {}),
            },
          );
          return undefined;
        });
      const injectSpy = jest.spyOn(svc, 'injectInvokerOutput');
      // 재개 경로의 catch 는 에러를 실행 실패로 삼킨다. 테스트에서는 원인이 보이게 다시 던진다.
      jest
        .spyOn(svc, 'finalizeResumedExecutionOutcome')
        .mockImplementation(async (_execution, err) => {
          throw err;
        });
      h.mockNodeRepo.findOneBy.mockResolvedValue(invokerNode);
      const chain = () => {
        const c: Record<string, jest.Mock> = {};
        for (const k of [
          'update',
          'set',
          'setParameter',
          'where',
          'andWhere',
          'returning',
        ]) {
          c[k] = jest.fn(() => c);
        }
        c.execute = jest
          .fn()
          .mockResolvedValue({ affected: 1, raw: [{ duration_ms: 1 }] });
        return c;
      };
      h.mockExecutionRepo.createQueryBuilder = jest.fn(chain);
      h.mockNodeExecutionRepo.createQueryBuilder = jest.fn(chain);

      const context = newContext();
      // rehydration 이 복원한 상태: 트리거는 대기 전에 끝났다.
      context._executedNodes = new Set(['trig']);
      const savedExecution: Partial<Execution> = {
        id: executionId,
        workflowId: TOP_WF,
        status: ExecutionStatus.WAITING_FOR_INPUT,
        startedAt: new Date(),
        recursionDepth: 0,
        inputData: {},
      };
      await svc.driveCallStackResume(savedExecution, context, {
        node: subGraph().nodes.find((n) => n.id === 'gate'),
        nodeExec: {
          id: 'ne-gate',
          nodeId: 'gate',
          executionId,
          status: NodeExecutionStatus.WAITING_FOR_INPUT,
          parentNodeExecutionId: undefined,
        },
        callStack: {
          version: CALL_STACK_SCHEMA_VERSION,
          frames: [
            { workflowId: SUB_WF, invokerNodeId: 'wf-node', recursionDepth: 1 },
          ],
        },
        persistedInteractionType: 'form',
        isAiConversation: false,
        resumeCheckpoint: undefined,
        cachedOutput: undefined,
        payload: {},
      });
      expect(injectSpy).toHaveBeenCalledTimes(1);
      return { injected: injectSpy.mock.calls[0][2], savedExecution };
    };

    it('대기 없이 끝난 호출은 마지막으로 실행한 노드(n-a)의 출력을 돌려준다', async () => {
      const result = await service.executeInline(
        SUB_WF,
        { seed: 1 },
        {
          executionId,
          context: newContext(),
          executedNodes: new Set<string>(),
          recursionDepth: 1,
          invokerNodeId: 'wf-node',
        },
      );
      expect(result).toEqual({ from: 'A' });
    });

    it('대기 뒤 재개한 호출도 같은 자식 워크플로우에서 같은 결과(n-a 출력)를 Workflow 노드에 주입한다', async () => {
      const live = await service.executeInline(
        SUB_WF,
        { seed: 1 },
        {
          executionId,
          context: newContext(),
          executedNodes: new Set<string>(),
          recursionDepth: 1,
          invokerNodeId: 'wf-node',
        },
      );

      const { injected, savedExecution } = await resumeAtGate();

      expect(injected).toEqual(live);
      expect(injected).toEqual({ from: 'A' });
      // 맨 바깥 실행 결과(`Execution.outputData`)는 그대로 실행 결과 규칙을 따른다. 바깥 그래프는 Workflow
      // 노드 하나라 그 노드의 출력이다.
      expect(savedExecution.outputData).toEqual({ result: { from: 'A' } });
    });

    it('재개한 대기 노드 뒤로 실행할 노드가 없으면 그 대기 노드의 출력이 결과다', async () => {
      // 재개 턴의 gate 가 연결선이 없는 포트를 골라 gate 뒤로는 아무것도 돌지 않는다.
      const { injected } = await resumeAtGate('done');

      expect(injected).toEqual({ gate: 'passed' });
    });

    // 맨 바깥 frame 은 정렬상 마지막 노드, 서브 워크플로우 frame 은 마지막으로 실행한 노드가 결과다.
    // 바깥 그래프에 Workflow 노드 뒤 분기를 둬서 두 기준이 다른 값을 내게 한다.
    //   wf-node → top-router ─a→ top-a
    //                         └b→ top-b      (정렬상 마지막 top-b 는 router 가 a 를 골라 실행되지 않는다)
    it('맨 바깥 frame 은 정렬상 마지막 노드를 결과 기준으로 쓰고 서브 워크플로우 frame 은 마지막 실행 노드를 쓴다', async () => {
      register('top_router', async () =>
        mockOutput({ routed: 'a' }, { port: 'a' }),
      );
      register('top_leaf_a', async () => mockOutput({ from: 'TOP-A' }));
      register('top_leaf_b', async () => mockOutput({ from: 'TOP-B' }));
      armGraphs({
        [SUB_WF]: subGraph(),
        [TOP_WF]: inWorkflow(
          TOP_WF,
          [
            invokerNode,
            graphNode('top-router', 'top_router'),
            graphNode('top-a', 'top_leaf_a'),
            graphNode('top-b', 'top_leaf_b'),
          ],
          [
            graphEdge('wf-node', 'out', 'top-router'),
            graphEdge('top-router', 'a', 'top-a'),
            graphEdge('top-router', 'b', 'top-b'),
          ],
        ),
      });

      const { injected, savedExecution } = await resumeAtGate();

      // 서브 워크플로우 frame: 마지막 실행 노드(n-a).
      expect(injected).toEqual({ from: 'A' });
      // 맨 바깥 frame: 정렬상 마지막 노드(top-b)의 출력. 실행되지 않았으므로 결과가 비어 `{}` 가 된다.
      // 마지막 실행 노드(top-a)를 쓰면 `{ from: 'TOP-A' }` 가 되어 이 단언이 깨진다.
      expect(savedExecution.outputData).toEqual({});
    });
  });

  // ──────────────────────────────────────────────────────────────────────
  // runNodeDispatchLoop — lastExecutedNodeId
  // ──────────────────────────────────────────────────────────────────────
  describe('runNodeDispatchLoop lastExecutedNodeId', () => {
    type LoopSubject = {
      loadAndBuildGraph: (wf: string) => Promise<{
        sortedNodeIds: string[];
        nodeMap: Map<string, Node>;
        forwardEdges: unknown;
      }>;
      graphTraversal: {
        seedInitialReachability: (
          ids: string[],
          nodeMap: Map<string, Node>,
          forwardEdges: unknown,
        ) => Set<string>;
      };
      runNodeDispatchLoop: (
        params: Record<string, unknown>,
      ) => Promise<{ parked: boolean; lastExecutedNodeId?: string }>;
    };

    const runLoop = async (pointerOf: (ids: string[]) => number) => {
      const svc = service as unknown as LoopSubject;
      const graphState = await svc.loadAndBuildGraph(SUB_WF);
      const reachable = svc.graphTraversal.seedInitialReachability(
        graphState.sortedNodeIds,
        graphState.nodeMap,
        graphState.forwardEdges,
      );
      return svc.runNodeDispatchLoop({
        executionId,
        savedExecution: {
          id: executionId,
          workflowId: SUB_WF,
          status: ExecutionStatus.RUNNING,
          startedAt: new Date(),
        },
        context: newContext(),
        graphState,
        executedNodes: new Set<string>(),
        reachable,
        nodeExecutionCount: new Map<string, number>(),
        pointer: pointerOf(graphState.sortedNodeIds),
        input: {},
        dispatchMeta: { startedAt: new Date().toISOString(), mode: 'manual' },
      });
    };

    beforeEach(() => {
      register('manual_trigger', async () => mockOutput({}));
      register('r_gate', async () => mockOutput({ gate: 'passed' }));
      register('r_router', async () =>
        mockOutput({ routed: 'a' }, { port: 'a' }),
      );
      register('r_leaf_a', async () => mockOutput({ from: 'A' }));
      register('r_leaf_b', async () => mockOutput({ from: 'B' }));
      armGraphs({
        [SUB_WF]: inWorkflow(
          SUB_WF,
          [
            trigger(),
            graphNode('gate', 'r_gate'),
            graphNode('router', 'r_router'),
            graphNode('n-a', 'r_leaf_a'),
            graphNode('n-b', 'r_leaf_b'),
            graphNode('n-b2', 'r_leaf_b'),
          ],
          [
            graphEdge('trig', 'out', 'gate'),
            graphEdge('gate', 'out', 'router'),
            graphEdge('router', 'a', 'n-a'),
            graphEdge('router', 'b', 'n-b'),
            graphEdge('n-b', 'out', 'n-b2'),
          ],
        ),
      });
    });

    it('꺼진 분기 노드는 세지 않고 마지막으로 실행한 노드(n-a)를 돌려준다', async () => {
      const result = await runLoop(() => 0);
      expect(result).toEqual({ parked: false, lastExecutedNodeId: 'n-a' });
    });

    it('노드를 하나도 실행하지 않았으면 lastExecutedNodeId 가 비어 있다', async () => {
      const result = await runLoop((ids) => ids.length);
      expect(result).toEqual({ parked: false, lastExecutedNodeId: undefined });
    });
  });

  // ──────────────────────────────────────────────────────────────────────
  // 시간 한도 — REQ-SUBWF-012
  // ──────────────────────────────────────────────────────────────────────
  describe('시간 한도 (REQ-SUBWF-012)', () => {
    // trig → slow → after
    const slowGraph = () =>
      inWorkflow(
        SUB_WF,
        [trigger(), graphNode('slow', 't_slow'), graphNode('after', 't_after')],
        [graphEdge('trig', 'out', 'slow'), graphEdge('slow', 'out', 'after')],
      );

    let slowStarted: Promise<AbortSignal | undefined>;
    let finishSlow: () => void;
    let afterHandler: NodeHandler;

    /** slow 노드는 신호가 abort 되면 `AbortError` 로, `finishSlow()` 를 부르면 정상으로 끝난다. */
    const registerSlow = (opts: { honorsSignal: boolean }) => {
      let markStarted!: (signal: AbortSignal | undefined) => void;
      slowStarted = new Promise((resolve) => {
        markStarted = resolve;
      });
      register('t_slow', (_input, _config, context) => {
        markStarted(context.abortSignal);
        return new Promise((resolve, reject) => {
          finishSlow = () => resolve(mockOutput({ slow: 'done' }));
          if (!opts.honorsSignal) return;
          context.abortSignal?.addEventListener(
            'abort',
            () => {
              const err = new Error('The operation was aborted');
              err.name = 'AbortError';
              reject(err);
            },
            { once: true },
          );
        });
      });
      afterHandler = register('t_after', async () =>
        mockOutput({ after: 'ran' }),
      );
      armGraphs({ [SUB_WF]: slowGraph() });
    };

    const runInline = (context: ExecutionContext, timeoutMs: number) =>
      service.executeInline(
        SUB_WF,
        {},
        {
          executionId,
          context,
          executedNodes: new Set<string>(),
          recursionDepth: 1,
          invokerNodeId: 'wf-node',
          timeoutMs,
        },
      );

    beforeEach(() => {
      jest.useFakeTimers({
        doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
      });
    });

    it('진행 중 노드가 한도를 넘기면 그 노드를 끊고 SubWorkflowTimeoutError 로 끝내며 뒤 노드를 돌리지 않는다', async () => {
      registerSlow({ honorsSignal: true });
      const run = runInline(newContext(), 5_000);
      const outcome = run.then(
        () => 'resolved',
        (err: unknown) => err,
      );

      await slowStarted;
      await jest.advanceTimersByTimeAsync(5_000);

      const err = await outcome;
      expect(err).toBeInstanceOf(SubWorkflowTimeoutError);
      expect((err as SubWorkflowTimeoutError).timeoutMs).toBe(5_000);
      expect(afterHandler.execute).not.toHaveBeenCalled();
    });

    it('한도 전에 끝난 호출은 결과를 그대로 돌려주고 타이머 · 신호를 남기지 않는다', async () => {
      registerSlow({ honorsSignal: true });
      const context = newContext();
      const before = context.abortSignal;
      const run = runInline(context, 5_000);

      await slowStarted;
      await jest.advanceTimersByTimeAsync(4_000);
      finishSlow();

      await expect(run).resolves.toEqual({ after: 'ran' });
      expect(jest.getTimerCount()).toBe(0);
      expect(context.abortSignal).toBe(before);
    });

    it('timeoutMs 가 0 이면 한도를 걸지 않는다', async () => {
      registerSlow({ honorsSignal: true });
      const run = runInline(newContext(), 0);

      const signal = await slowStarted;
      await jest.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(signal?.aborted ?? false).toBe(false);
      finishSlow();

      await expect(run).resolves.toEqual({ after: 'ran' });
    });

    it('신호를 보지 않는 노드가 한도를 넘겨 끝나면 다음 노드 경계에서 SubWorkflowTimeoutError 로 끝난다', async () => {
      registerSlow({ honorsSignal: false });
      const run = runInline(newContext(), 5_000);
      const outcome = run.then(
        () => 'resolved',
        (err: unknown) => err,
      );

      await slowStarted;
      await jest.advanceTimersByTimeAsync(6_000);
      finishSlow();

      expect(await outcome).toBeInstanceOf(SubWorkflowTimeoutError);
      expect(afterHandler.execute).not.toHaveBeenCalled();
    });

    it('신호를 보지 않는 마지막 노드가 한도를 넘겨 끝나도 결과 대신 SubWorkflowTimeoutError 로 끝난다', async () => {
      registerSlow({ honorsSignal: false });
      // trig → slow 만 남겨 slow 가 마지막 노드다. 다음 노드 경계가 없어 루프 뒤 확인만 남는다.
      armGraphs({
        [SUB_WF]: inWorkflow(
          SUB_WF,
          [trigger(), graphNode('slow', 't_slow')],
          [graphEdge('trig', 'out', 'slow')],
        ),
      });
      const run = runInline(newContext(), 5_000);
      const outcome = run.then(
        () => 'resolved',
        (err: unknown) => err,
      );

      await slowStarted;
      await jest.advanceTimersByTimeAsync(6_000);
      finishSlow();

      expect(await outcome).toBeInstanceOf(SubWorkflowTimeoutError);
    });

    it('바깥 신호가 서버 쪽 중단으로 abort 되면 한도 초과가 아니라 그 중단 에러로 끝난다', async () => {
      registerSlow({ honorsSignal: true });
      const parent = new AbortController();
      const context = newContext();
      context.abortSignal = parent.signal;
      const run = runInline(context, 5_000);
      const outcome = run.then(
        () => 'resolved',
        (err: unknown) => err,
      );

      await slowStarted;
      parent.abort(new ServerAbortReason(new ServerShutdownInterruptedError()));

      const err = await outcome;
      expect(err).toBeInstanceOf(ExecutionInterruptedError);
      expect(err).not.toBeInstanceOf(SubWorkflowTimeoutError);
      expect(context.abortSignal).toBe(parent.signal);
    });

    /** slow 노드가 abort 되면 `rejectWith` 가 만든 에러로 끝나는 노드를 건다. */
    const registerSlowRejecting = (rejectWith: () => Error) => {
      let markStarted!: () => void;
      slowStarted = new Promise((resolve) => {
        markStarted = () => resolve(undefined);
      });
      register('t_slow', (_input, _config, context) => {
        markStarted();
        return new Promise((_resolve, reject) => {
          finishSlow = () => reject(rejectWith());
          context.abortSignal?.addEventListener(
            'abort',
            () => reject(rejectWith()),
            { once: true },
          );
        });
      });
      afterHandler = register('t_after', async () =>
        mockOutput({ after: 'ran' }),
      );
      armGraphs({ [SUB_WF]: slowGraph() });
    };

    it('한도를 넘긴 뒤 난 일반 에러는 한도 초과(SubWorkflowTimeoutError)로 바뀐다', async () => {
      registerSlowRejecting(() => new Error('inner node blew up'));
      const run = runInline(newContext(), 5_000);
      const outcome = run.then(
        () => 'resolved',
        (err: unknown) => err,
      );

      await slowStarted;
      await jest.advanceTimersByTimeAsync(5_000);

      expect(await outcome).toBeInstanceOf(SubWorkflowTimeoutError);
    });

    it('한도를 넘긴 뒤 난 ExecutionCancelledError 는 한도 초과로 바꾸지 않고 그대로 던진다', async () => {
      registerSlowRejecting(() => new ExecutionCancelledError('user stop'));
      const run = runInline(newContext(), 5_000);
      const outcome = run.then(
        () => 'resolved',
        (err: unknown) => err,
      );

      await slowStarted;
      await jest.advanceTimersByTimeAsync(5_000);

      const err = await outcome;
      expect(err).toBeInstanceOf(ExecutionCancelledError);
      expect(err).not.toBeInstanceOf(SubWorkflowTimeoutError);
    });

    it('한도 전에 난 일반 에러는 한도 초과로 바꾸지 않고 그대로 던진다', async () => {
      const boom = new Error('inner node blew up');
      registerSlowRejecting(() => boom);
      const run = runInline(newContext(), 5_000);
      const outcome = run.then(
        () => 'resolved',
        (err: unknown) => err,
      );

      await slowStarted;
      await jest.advanceTimersByTimeAsync(1_000);
      finishSlow();

      const err = await outcome;
      expect(err).not.toBeInstanceOf(SubWorkflowTimeoutError);
      expect((err as Error).message).toContain('inner node blew up');
    });

    it('안쪽 노드가 대기로 park 하면 ParkReleaseSignal 을 그대로 던지고 타이머 · 신호를 풀어 둔다', async () => {
      register('t_wait', async () =>
        mockOutput({}, { status: 'waiting_for_input' }),
      );
      armGraphs({
        [SUB_WF]: inWorkflow(
          SUB_WF,
          [trigger(), graphNode('wait', 't_wait')],
          [graphEdge('trig', 'out', 'wait')],
        ),
      });
      jest
        .spyOn(
          service as unknown as { dispatchParkEntry: () => Promise<unknown> },
          'dispatchParkEntry',
        )
        .mockResolvedValue(PARK_RELEASED);
      const context = newContext();
      const before = context.abortSignal;

      await expect(runInline(context, 5_000)).rejects.toBeInstanceOf(
        ParkReleaseSignal,
      );
      expect(jest.getTimerCount()).toBe(0);
      expect(context.abortSignal).toBe(before);
    });
  });
});
