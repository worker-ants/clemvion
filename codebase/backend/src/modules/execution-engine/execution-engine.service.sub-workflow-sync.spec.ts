import { ExecutionEngineService } from './execution-engine.service';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import { ExecutionContextService } from './context/execution-context.service';
import {
  Execution,
  ExecutionStatus,
} from '../executions/entities/execution.entity';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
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
import { RehydrationError } from './ai-conversation-helpers';
import { WorkflowHandler } from '../../nodes/flow/workflow/workflow.handler';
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

  /** 재개 경로의 상태 전이(guarded UPDATE)가 한 행을 바꾼 것처럼 답하게 한다. */
  const armStatusQueryBuilders = () => {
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
  };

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
      armStatusQueryBuilders();

      const context = newContext();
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
  // 재개 중 실패 — REQ-SUBWF-018
  // ──────────────────────────────────────────────────────────────────────
  describe('재개 중 실패 (REQ-SUBWF-018)', () => {
    const MID_WF = 'mid-wf';
    const BOOM = 'inner node blew up';

    type ResumeSubject = {
      driveCallStackResume: (
        savedExecution: unknown,
        context: ExecutionContext,
        opts: Record<string, unknown>,
      ) => Promise<void>;
      dispatchResumeTurn: (ctx: {
        context: ExecutionContext;
      }) => Promise<unknown>;
      finalizeResumedExecutionOutcome: (
        execution: unknown,
        err: unknown,
      ) => Promise<void>;
      markExecutionCancelled: (
        executionId: string,
        code: string,
      ) => Promise<void>;
    };

    type Graph = { nodes: Partial<Node>[]; edges: Partial<Edge>[] };

    const workflowCall = (id: string, target: string, parentWf: string) =>
      graphNode(
        id,
        'workflow',
        { workflowId: target, mode: 'sync' },
        { workflowId: parentWf },
      );

    // 대기 노드가 있는 서브 워크플로우: trig → gate → boom (boom 은 빼도 된다)
    const subGraph = (opts: { boom: boolean } = { boom: true }) =>
      inWorkflow(
        SUB_WF,
        [
          trigger(),
          graphNode('gate', 'f_gate'),
          ...(opts.boom ? [graphNode('boom', 'f_boom')] : []),
        ],
        [
          graphEdge('trig', 'out', 'gate'),
          ...(opts.boom ? [graphEdge('gate', 'out', 'boom')] : []),
        ],
      );

    // 가운데 워크플로우: mid-trig → wf-mid(SUB_WF 호출) → mid-after. wf-mid 에는 에러 연결선이 없다.
    const midGraph = (afterType: 'f_leaf' | 'f_boom') =>
      inWorkflow(
        MID_WF,
        [
          trigger('mid-trig'),
          workflowCall('wf-mid', SUB_WF, MID_WF),
          graphNode('mid-after', afterType),
        ],
        [
          graphEdge('mid-trig', 'out', 'wf-mid'),
          graphEdge('wf-mid', 'out', 'mid-after'),
        ],
      );

    // 맨 바깥 워크플로우: wf-top ─out→ top-ok
    //                           └error→ top-err (errorEdge 일 때만)
    const topGraph = (callTarget: string, errorEdge: boolean) =>
      inWorkflow(
        TOP_WF,
        [
          workflowCall('wf-top', callTarget, TOP_WF),
          graphNode('top-ok', 'f_leaf'),
          graphNode('top-err', 'f_leaf'),
        ],
        [
          graphEdge('wf-top', 'out', 'top-ok'),
          ...(errorEdge ? [graphEdge('wf-top', 'error', 'top-err')] : []),
        ],
      );

    const ONE_FRAME = [
      { workflowId: SUB_WF, invokerNodeId: 'wf-top', recursionDepth: 1 },
    ];
    const TWO_FRAMES = [
      { workflowId: MID_WF, invokerNodeId: 'wf-top', recursionDepth: 1 },
      { workflowId: SUB_WF, invokerNodeId: 'wf-mid', recursionDepth: 2 },
    ];

    /** 실행한 f_leaf 노드 ID. */
    let ran: string[];
    /**
     * 노드 실행 행 표. 호출 노드 행은 park 때 RUNNING 으로 남아 있다. mock `save` 가 받은 객체를 그대로
     * 돌려주므로 엔진이 바꾼 행 상태를 이 표의 객체로 단언한다.
     */
    let rows: Map<string, Partial<NodeExecution>>;

    const addRow = (
      id: string,
      nodeId: string,
      parentNodeExecutionId: string | null,
      startedAt = new Date(1_000),
    ) => {
      const row: Partial<NodeExecution> = {
        id,
        executionId,
        nodeId,
        status: NodeExecutionStatus.RUNNING,
        parentNodeExecutionId,
        startedAt,
      };
      rows.set(id, row);
      return row;
    };

    beforeEach(() => {
      ran = [];
      rows = new Map();
      register('f_gate', async () => mockOutput({ gate: 'passed' }));
      register('f_boom', async () => {
        throw new Error(BOOM);
      });
      register('f_leaf', async (_input, _config, context) => {
        ran.push(context.nodeId as string);
        return mockOutput({ ran: context.nodeId });
      });
      // 대기 없이 도는 중첩 호출(liveCallOutput)이 진짜 Workflow 핸들러를 지나게 한다.
      handlerRegistry.register('workflow', new WorkflowHandler(service));
      // id 로 찾으면 표에서, 노드 ID 로 찾으면 그 노드의 가장 늦게 시작한 행을 돌려준다(order startedAt DESC).
      // 표에 없는 노드는 하네스 기본값(RUNNING 행)이다.
      const defaultFindOne =
        h.mockNodeExecutionRepo.findOne.getMockImplementation();
      h.mockNodeExecutionRepo.findOne.mockImplementation(
        (args: { where: Partial<NodeExecution> }) => {
          const { where } = args;
          if (where.id !== undefined) {
            return Promise.resolve(rows.get(where.id) ?? null);
          }
          const latest = [...rows.values()]
            .filter(
              (r) =>
                r.nodeId === where.nodeId &&
                (where.status === undefined || r.status === where.status),
            )
            .sort((a, b) => b.startedAt!.getTime() - a.startedAt!.getTime())[0];
          return latest ? Promise.resolve(latest) : defaultFindOne?.(args);
        },
      );
    });

    const armResumeGraphs = (graphs: Record<string, Graph>) => {
      armGraphs(graphs);
      const byId = new Map(
        Object.values(graphs)
          .flatMap((g) => g.nodes)
          .map((n) => [n.id, n]),
      );
      h.mockNodeRepo.findOneBy.mockImplementation(({ id }: { id: string }) =>
        Promise.resolve(byId.get(id) ?? null),
      );
    };

    /** 같은 호출을 대기 없이 돌렸을 때 Workflow 노드 핸들러가 돌려주는 출력. */
    const liveCallOutput = async (callNode: Partial<Node>) => {
      const context = newContext();
      const output = await new WorkflowHandler(service).execute(
        {},
        callNode.config ?? {},
        {
          ...context,
          nodeId: callNode.id,
          nodeExecutionId: `ne-live-${callNode.id}`,
          rawConfig: callNode.config,
        },
      );
      // 대기 없이 돈 호출이 낸 노드 이벤트는 아래 재개 단언에 섞이지 않게 지운다.
      h.mockWebsocketService.emitNodeEvent.mockClear();
      ran = [];
      return output;
    };

    const nodeFailedEvents = () =>
      h.mockWebsocketService.emitNodeEvent.mock.calls
        .filter((c: unknown[]) => c[2] === 'execution.node.failed')
        .map((c: unknown[]) => c[3] as Record<string, unknown>);

    /** 노드 실행 순서 로그에 남은 노드 ID. 남긴 순서대로다. */
    const loggedNodes = () =>
      h.mockExecutionNodeLogRepo.insert.mock.calls.map(
        (c: unknown[]) => (c[0] as { nodeId: string }).nodeId,
      );

    /**
     * gate 에서 대기했다가 재개해 호출 스택을 끝까지 구동한다. 재개 턴은 gate 출력을 쓰고 이어 가며,
     * `turnError` 를 주면 그 에러로 실패한다. `gateParent` 는 대기 노드 행의 부모 행(가장 안쪽 호출 노드 행)이다.
     */
    const resume = async (
      frames: typeof ONE_FRAME,
      opts: { turnError?: Error; gateParent?: string } = {},
    ) => {
      const svc = service as unknown as ResumeSubject;
      jest
        .spyOn(svc, 'dispatchResumeTurn')
        .mockImplementation(async ({ context }) => {
          if (opts.turnError) throw opts.turnError;
          contextService.setNodeOutputs(
            service.contextKeyOf(context),
            'gate',
            { config: {}, output: { gate: 'passed' } },
            { gate: 'passed' },
          );
          return undefined;
        });
      const finalize = jest
        .spyOn(svc, 'finalizeResumedExecutionOutcome')
        .mockResolvedValue(undefined);
      const cancel = jest
        .spyOn(svc, 'markExecutionCancelled')
        .mockResolvedValue(undefined);
      armStatusQueryBuilders();

      const context = newContext();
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
          parentNodeExecutionId: opts.gateParent ?? null,
        },
        callStack: { version: CALL_STACK_SCHEMA_VERSION, frames },
        persistedInteractionType: 'form',
        isAiConversation: false,
        resumeCheckpoint: undefined,
        cachedOutput: undefined,
        payload: {},
      });
      return {
        context,
        savedExecution,
        finalize,
        cancel,
        failure: finalize.mock.calls[0]?.[1],
      };
    };

    it('재개한 서브 워크플로우 안의 노드가 실패하면 Workflow 노드가 대기 없이 실패한 호출과 같은 에러 출력을 받는다', async () => {
      const graphs = {
        [SUB_WF]: subGraph(),
        [TOP_WF]: topGraph(SUB_WF, true),
      };
      armResumeGraphs(graphs);
      const live = await liveCallOutput(graphs[TOP_WF].nodes[0]);
      addRow('ne-wf-top', 'wf-top', null);

      const { context } = await resume(ONE_FRAME, { gateParent: 'ne-wf-top' });

      expect(live).toMatchObject({
        output: {
          error: {
            code: 'SUB_WORKFLOW_FAILED',
            message: BOOM,
            details: { workflowId: SUB_WF, mode: 'sync' },
          },
        },
        port: 'error',
      });
      expect(context.structuredOutputCache['wf-top']).toEqual(live);
      expect(context.nodeOutputCache['wf-top']).toMatchObject({
        _selectedPort: 'error',
      });
    });

    it('에러 연결선이 있으면 Workflow 노드 행을 실패로 닫고 바깥 그래프의 에러 분기를 이어 가 실행을 끝낸다', async () => {
      armResumeGraphs({
        [SUB_WF]: subGraph(),
        [TOP_WF]: topGraph(SUB_WF, true),
      });
      const row = addRow('ne-wf-top', 'wf-top', null);

      const { finalize, savedExecution } = await resume(ONE_FRAME, {
        gateParent: 'ne-wf-top',
      });

      expect(finalize).not.toHaveBeenCalled();
      expect(ran).toEqual(['top-err']);
      // 실행을 completed 로 마감할 때만 호출 스택을 비운다.
      expect(savedExecution.resumeCallStack).toBeNull();
      expect(row).toMatchObject({
        status: NodeExecutionStatus.FAILED,
        error: { code: 'SUB_WORKFLOW_FAILED', message: BOOM },
      });
      expect(nodeFailedEvents()).toContainEqual(
        expect.objectContaining({ nodeExecutionId: 'ne-wf-top' }),
      );
      // 대기 없이 실패한 호출 노드처럼 실행 순서 로그에 남고, 에러 분기 노드가 그 뒤에 온다.
      expect(loggedNodes()).toEqual(['wf-top', 'top-err']);
    });

    it('에러 연결선이 없으면 ERROR_PORT_FALLBACK 으로 실행을 실패로 마감한다', async () => {
      armResumeGraphs({
        [SUB_WF]: subGraph(),
        [TOP_WF]: topGraph(SUB_WF, false),
      });
      const row = addRow('ne-wf-top', 'wf-top', null);

      // 대기 노드 행에 부모 행 연결이 없다(옛 행). 호출 노드 행은 그 노드의 RUNNING 행에서 찾는다.
      const { failure } = await resume(ONE_FRAME);

      expect(failure).toMatchObject({
        code: 'ERROR_PORT_FALLBACK',
        message: BOOM,
      });
      expect(ran).toEqual([]);
      expect(row.status).toBe(NodeExecutionStatus.FAILED);
      expect(loggedNodes()).toEqual(['wf-top']);
    });

    it('호출 노드 행을 찾지 못해도 같은 에러 출력을 넣고 연결선이 없으면 ERROR_PORT_FALLBACK 으로 마감한다', async () => {
      armResumeGraphs({
        [SUB_WF]: subGraph(),
        [TOP_WF]: topGraph(SUB_WF, false),
      });
      // 데이터 손실: 부모 행 연결로도, 노드 ID 로도 행이 나오지 않는다.
      h.mockNodeExecutionRepo.findOne.mockResolvedValue(null);

      const { context, failure } = await resume(ONE_FRAME, {
        gateParent: 'ne-wf-top',
      });

      expect(context.structuredOutputCache['wf-top']).toMatchObject({
        port: 'error',
        output: { error: { code: 'SUB_WORKFLOW_FAILED', message: BOOM } },
      });
      expect(failure).toMatchObject({
        code: 'ERROR_PORT_FALLBACK',
        message: BOOM,
      });
      const wfTopFailed =
        h.mockWebsocketService.emitNodeEvent.mock.calls.filter(
          (c: unknown[]) =>
            c[1] === 'wf-top' && c[2] === 'execution.node.failed',
        );
      expect(wfTopFailed).toHaveLength(0);
    });

    it('호출 노드 행을 찾지 못해도 에러 연결선이 있으면 바깥 그래프의 에러 분기를 이어 가 실행을 끝낸다', async () => {
      armResumeGraphs({
        [SUB_WF]: subGraph(),
        [TOP_WF]: topGraph(SUB_WF, true),
      });
      // 데이터 손실: 부모 행 연결로도, 노드 ID 로도 행이 나오지 않는다.
      h.mockNodeExecutionRepo.findOne.mockResolvedValue(null);

      const { context, finalize, savedExecution } = await resume(ONE_FRAME, {
        gateParent: 'ne-wf-top',
      });

      expect(context.structuredOutputCache['wf-top']).toMatchObject({
        port: 'error',
        output: { error: { code: 'SUB_WORKFLOW_FAILED', message: BOOM } },
      });
      expect(finalize).not.toHaveBeenCalled();
      expect(ran).toEqual(['top-err']);
      expect(loggedNodes()).toEqual(['wf-top', 'top-err']);
      expect(savedExecution.resumeCallStack).toBeNull();
      // 닫을 행이 없으니 행 마감과 노드 실패 이벤트는 생략한다.
      const wfTopFailed =
        h.mockWebsocketService.emitNodeEvent.mock.calls.filter(
          (c: unknown[]) =>
            c[1] === 'wf-top' && c[2] === 'execution.node.failed',
        );
      expect(wfTopFailed).toHaveLength(0);
    });

    it('재개 턴이 일반 에러로 실패해도 Workflow 노드의 에러 포트로 보낸다', async () => {
      armResumeGraphs({
        [SUB_WF]: subGraph(),
        [TOP_WF]: topGraph(SUB_WF, true),
      });
      addRow('ne-wf-top', 'wf-top', null);

      const { context, finalize } = await resume(ONE_FRAME, {
        gateParent: 'ne-wf-top',
        turnError: new Error('AI Agent turn failed'),
      });

      expect(finalize).not.toHaveBeenCalled();
      expect(context.structuredOutputCache['wf-top']).toMatchObject({
        port: 'error',
        output: {
          error: {
            code: 'SUB_WORKFLOW_FAILED',
            message: 'AI Agent turn failed',
          },
        },
      });
      expect(ran).toEqual(['top-err']);
    });

    const abortError = () => {
      const err = new Error('The operation was aborted');
      err.name = 'AbortError';
      return err;
    };

    it.each([
      ['사용자 실행 중지', () => new ExecutionCancelledError('user stop')],
      ['서버 쪽 중단', () => new ServerShutdownInterruptedError()],
      ['노드 취소(AbortError)', abortError],
    ])(
      '%s 는 에러 포트로 보내지 않고 실행 마감으로 그대로 넘긴다',
      async (_label, make) => {
        armResumeGraphs({
          [SUB_WF]: subGraph(),
          [TOP_WF]: topGraph(SUB_WF, true),
        });
        const row = addRow('ne-wf-top', 'wf-top', null);
        const err = make();

        const { context, failure } = await resume(ONE_FRAME, {
          gateParent: 'ne-wf-top',
          turnError: err,
        });

        expect(failure).toBe(err);
        expect(context.structuredOutputCache['wf-top']).toBeUndefined();
        expect(row.status).toBe(NodeExecutionStatus.RUNNING);
        expect(ran).toEqual([]);
      },
    );

    it('재개 절차 실패(RehydrationError)는 에러 포트로 보내지 않고 RESUME_* 로 취소 마감한다', async () => {
      armResumeGraphs({
        [SUB_WF]: subGraph(),
        [TOP_WF]: topGraph(SUB_WF, true),
      });
      const row = addRow('ne-wf-top', 'wf-top', null);

      const { cancel, finalize, context } = await resume(ONE_FRAME, {
        gateParent: 'ne-wf-top',
        turnError: new RehydrationError(
          'RESUME_INCOMPATIBLE_STATE',
          'checkpoint drift',
        ),
      });

      expect(cancel).toHaveBeenCalledWith(
        executionId,
        'RESUME_INCOMPATIBLE_STATE',
      );
      expect(finalize).not.toHaveBeenCalled();
      expect(context.structuredOutputCache['wf-top']).toBeUndefined();
      expect(row.status).toBe(NodeExecutionStatus.RUNNING);
    });

    it('안쪽 호출 노드에 에러 연결선이 없으면 그 실패가 바깥 Workflow 노드의 에러 출력이 되고 대기 없이 실패한 호출과 같다', async () => {
      const graphs = {
        [SUB_WF]: subGraph(),
        [MID_WF]: midGraph('f_leaf'),
        [TOP_WF]: topGraph(MID_WF, true),
      };
      armResumeGraphs(graphs);
      const live = await liveCallOutput(graphs[TOP_WF].nodes[0]);
      const topRow = addRow('ne-wf-top', 'wf-top', null);
      const midRow = addRow('ne-wf-mid', 'wf-mid', 'ne-wf-top');

      const { context, finalize } = await resume(TWO_FRAMES, {
        gateParent: 'ne-wf-mid',
      });

      expect(live).toMatchObject({
        output: {
          error: {
            code: 'SUB_WORKFLOW_FAILED',
            message: BOOM,
            details: { workflowId: MID_WF, mode: 'sync' },
          },
        },
        port: 'error',
      });
      expect(context.structuredOutputCache['wf-top']).toEqual(live);
      expect(midRow).toMatchObject({
        status: NodeExecutionStatus.FAILED,
        error: { code: 'SUB_WORKFLOW_FAILED', message: BOOM },
      });
      expect(topRow.status).toBe(NodeExecutionStatus.FAILED);
      // 안쪽 호출 노드의 실패 이벤트는 그 행의 부모(바깥 호출 노드 행) 아래로 묶인다.
      expect(nodeFailedEvents()).toContainEqual(
        expect.objectContaining({
          nodeExecutionId: 'ne-wf-mid',
          parentNodeExecutionId: 'ne-wf-top',
        }),
      );
      expect(ran).toEqual(['top-err']);
      expect(finalize).not.toHaveBeenCalled();
    });

    it('안쪽 호출이 끝난 뒤 바깥 frame 이 실패하면 부모 행 연결로 찾은 바깥 호출 노드 행에 에러를 남긴다', async () => {
      armResumeGraphs({
        [SUB_WF]: subGraph({ boom: false }),
        [MID_WF]: midGraph('f_boom'),
        [TOP_WF]: topGraph(MID_WF, true),
      });
      const topRow = addRow('ne-wf-top', 'wf-top', null);
      addRow('ne-wf-mid', 'wf-mid', 'ne-wf-top');
      // 재귀 호출이 남긴 같은 노드의 RUNNING 행. 더 늦게 시작해서 노드 ID 로 최신 행을 찾으면 이 행이 걸린다.
      const leftover = addRow('ne-wf-top-2', 'wf-top', null, new Date(2_000));

      const { context, finalize } = await resume(TWO_FRAMES, {
        gateParent: 'ne-wf-mid',
      });

      expect(context.structuredOutputCache['wf-top']).toMatchObject({
        port: 'error',
        output: {
          error: {
            code: 'SUB_WORKFLOW_FAILED',
            message: BOOM,
            details: { workflowId: MID_WF, mode: 'sync' },
          },
        },
      });
      expect(topRow.status).toBe(NodeExecutionStatus.FAILED);
      expect(leftover.status).toBe(NodeExecutionStatus.RUNNING);
      expect(ran).toEqual(['top-err']);
      expect(finalize).not.toHaveBeenCalled();
    });

    describe('호출 노드 행 연결이 맞지 않을 때 노드 ID 로 찾는다', () => {
      const setupSingle = () =>
        armResumeGraphs({
          [SUB_WF]: subGraph(),
          [TOP_WF]: topGraph(SUB_WF, true),
        });

      it('부모 행 연결이 가리키는 행이 다른 노드의 행이면 그 노드의 RUNNING 행에 에러를 남기고 연결된 행은 건드리지 않는다', async () => {
        setupSingle();
        const topRow = addRow('ne-wf-top', 'wf-top', null);
        const other = addRow('ne-other', 'some-other-node', null);

        const { context, finalize } = await resume(ONE_FRAME, {
          gateParent: 'ne-other',
        });

        expect(context.structuredOutputCache['wf-top']).toMatchObject({
          port: 'error',
        });
        expect(topRow.status).toBe(NodeExecutionStatus.FAILED);
        expect(other.status).toBe(NodeExecutionStatus.RUNNING);
        expect(ran).toEqual(['top-err']);
        expect(finalize).not.toHaveBeenCalled();
      });

      it('부모 행 연결이 가리키는 행이 이미 FAILED 면 그 노드의 RUNNING 행에 에러를 남긴다', async () => {
        setupSingle();
        const closed = addRow('ne-wf-top', 'wf-top', null);
        closed.status = NodeExecutionStatus.FAILED;
        const running = addRow('ne-wf-top-2', 'wf-top', null, new Date(2_000));

        const { finalize } = await resume(ONE_FRAME, {
          gateParent: 'ne-wf-top',
        });

        expect(running.status).toBe(NodeExecutionStatus.FAILED);
        expect(ran).toEqual(['top-err']);
        expect(finalize).not.toHaveBeenCalled();
      });
    });

    it('호출 스택이 세 단이어도 각 호출 노드 행을 부모 행 연결로 찾아 실패를 바깥으로 넘긴다', async () => {
      const MID2_WF = 'mid2-wf';
      const FRAMES3 = [
        { workflowId: MID_WF, invokerNodeId: 'wf-top', recursionDepth: 1 },
        { workflowId: MID2_WF, invokerNodeId: 'wf-mid', recursionDepth: 2 },
        { workflowId: SUB_WF, invokerNodeId: 'wf-mid2', recursionDepth: 3 },
      ];
      armResumeGraphs({
        [SUB_WF]: subGraph(),
        [MID2_WF]: inWorkflow(
          MID2_WF,
          [
            trigger('mid2-trig'),
            workflowCall('wf-mid2', SUB_WF, MID2_WF),
            graphNode('mid2-after', 'f_leaf'),
          ],
          [
            graphEdge('mid2-trig', 'out', 'wf-mid2'),
            graphEdge('wf-mid2', 'out', 'mid2-after'),
          ],
        ),
        [MID_WF]: inWorkflow(
          MID_WF,
          [
            trigger('mid-trig'),
            workflowCall('wf-mid', MID2_WF, MID_WF),
            graphNode('mid-after', 'f_leaf'),
          ],
          [
            graphEdge('mid-trig', 'out', 'wf-mid'),
            graphEdge('wf-mid', 'out', 'mid-after'),
          ],
        ),
        [TOP_WF]: topGraph(MID_WF, true),
      });
      const topRow = addRow('ne-wf-top', 'wf-top', null);
      const midRow = addRow('ne-wf-mid', 'wf-mid', 'ne-wf-top');
      const mid2Row = addRow('ne-wf-mid2', 'wf-mid2', 'ne-wf-mid');
      // 노드 ID 로 최신 행을 찾으면 걸리는 행. 연결을 따라 올라가는 횟수가 틀리면 이 행이 바뀐다.
      const decoys = [
        addRow('d-top', 'wf-top', null, new Date(2_000)),
        addRow('d-mid', 'wf-mid', null, new Date(2_000)),
        addRow('d-mid2', 'wf-mid2', null, new Date(2_000)),
      ];

      const { context, finalize } = await resume(FRAMES3 as never, {
        gateParent: 'ne-wf-mid2',
      });

      expect(context.structuredOutputCache['wf-top']).toMatchObject({
        port: 'error',
        output: { error: { code: 'SUB_WORKFLOW_FAILED', message: BOOM } },
      });
      for (const row of [topRow, midRow, mid2Row]) {
        expect(row.status).toBe(NodeExecutionStatus.FAILED);
      }
      for (const d of decoys) {
        expect(d.status).toBe(NodeExecutionStatus.RUNNING);
      }
      expect(ran).toEqual(['top-err']);
      expect(finalize).not.toHaveBeenCalled();
    });

    it('재개 중 ParkReleaseSignal 은 에러 포트로 보내지 않고 그대로 넘긴다', async () => {
      armResumeGraphs({
        [SUB_WF]: subGraph(),
        [TOP_WF]: topGraph(SUB_WF, true),
      });
      const row = addRow('ne-wf-top', 'wf-top', null);
      const err = new ParkReleaseSignal();

      const { context, finalize, cancel } = await resume(ONE_FRAME, {
        gateParent: 'ne-wf-top',
        turnError: err,
      });

      // park 신호는 바깥 catch 가 정상 park 로 받는다(실행 마감도 취소도 아님).
      expect(finalize).not.toHaveBeenCalled();
      expect(cancel).not.toHaveBeenCalled();
      expect(context.structuredOutputCache['wf-top']).toBeUndefined();
      expect(row.status).toBe(NodeExecutionStatus.RUNNING);
      expect(ran).toEqual([]);
    });

    it('재개 중 호출 시간 한도 초과(SubWorkflowTimeoutError)는 에러 포트로 보내 대기 없이 실패한 호출과 같은 코드를 쓴다', async () => {
      armResumeGraphs({
        [SUB_WF]: subGraph(),
        [TOP_WF]: topGraph(SUB_WF, true),
      });
      const row = addRow('ne-wf-top', 'wf-top', null);

      const { context, finalize } = await resume(ONE_FRAME, {
        gateParent: 'ne-wf-top',
        turnError: new SubWorkflowTimeoutError(5_000),
      });

      expect(context.structuredOutputCache['wf-top']).toMatchObject({
        port: 'error',
        output: { error: { code: 'SUB_WORKFLOW_TIMEOUT' } },
      });
      expect(row.status).toBe(NodeExecutionStatus.FAILED);
      expect(ran).toEqual(['top-err']);
      expect(finalize).not.toHaveBeenCalled();
    });

    // 재개가 성공으로 끝난 호출도 대기 없이 끝난 호출(`executeNode`)과 같은 행 · 이벤트 · 실행 순서 기록을 남긴다.
    describe('재개가 성공으로 끝난 호출 (CLE-T-RWBCH5)', () => {
      const nodeEvents = (event: string) =>
        h.mockWebsocketService.emitNodeEvent.mock.calls
          .filter((c: unknown[]) => c[2] === event)
          .map((c: unknown[]) => ({
            nodeId: c[1] as string,
            ...(c[3] as { parentNodeExecutionId?: string }),
          }));
      const loggedPath = () =>
        h.mockExecutionNodeLogRepo.insert.mock.calls.map(
          (c: unknown[]) => (c[0] as { nodeId: string }).nodeId,
        );
      /** 재개 뒤 엔진이 새로 만든 행의 부모 행. */
      const createdParents = () =>
        Object.fromEntries(
          h.mockNodeExecutionRepo.create.mock.calls.map((c: unknown[]) => {
            const row = c[0] as Partial<NodeExecution>;
            return [row.nodeId, row.parentNodeExecutionId];
          }),
        );
      const succeedingGraphs = () => ({
        [SUB_WF]: subGraph({ boom: false }),
        [TOP_WF]: topGraph(SUB_WF, false),
      });
      const nestedGraphs = () => ({
        [SUB_WF]: subGraph({ boom: false }),
        [MID_WF]: midGraph('f_leaf'),
        [TOP_WF]: topGraph(MID_WF, false),
      });

      it('호출 노드 행을 COMPLETED 로 닫고 대기 없이 끝난 호출과 같은 모양의 출력을 남긴다', async () => {
        const graphs = succeedingGraphs();
        armResumeGraphs(graphs);
        const live = await liveCallOutput(graphs[TOP_WF].nodes[0]);
        const row = addRow('ne-wf-top', 'wf-top', null);

        const { context, finalize } = await resume(ONE_FRAME, {
          gateParent: 'ne-wf-top',
        });

        expect(finalize).not.toHaveBeenCalled();
        expect(ran).toEqual(['top-ok']);
        expect(live).toEqual({
          config: expect.objectContaining({ workflowId: SUB_WF, mode: 'sync' }),
          output: { result: { gate: 'passed' } },
          meta: { durationMs: expect.any(Number) },
        });
        const expected = {
          ...live,
          meta: { durationMs: expect.any(Number) },
        };
        expect(context.structuredOutputCache['wf-top']).toEqual(expected);
        expect(row).toMatchObject({
          status: NodeExecutionStatus.COMPLETED,
          outputData: expected,
          finishedAt: expect.any(Date),
        });
      });

      it('호출의 실행 시간은 호출 노드 행이 시작된 때부터 잰다', async () => {
        armResumeGraphs(succeedingGraphs());
        const startedAt = new Date(Date.now() - 60_000);
        const row = addRow('ne-wf-top', 'wf-top', null, startedAt);

        await resume(ONE_FRAME, { gateParent: 'ne-wf-top' });

        const { meta } = row.outputData as { meta: { durationMs: number } };
        expect(meta.durationMs).toBeGreaterThanOrEqual(60_000);
        expect(meta.durationMs).toBeLessThanOrEqual(row.durationMs!);
      });

      it('execution.node.completed 를 보내고 실행 순서에 호출 노드를 하류 노드보다 먼저 남긴다', async () => {
        armResumeGraphs(succeedingGraphs());
        addRow('ne-wf-top', 'wf-top', null);

        await resume(ONE_FRAME, { gateParent: 'ne-wf-top' });

        const completed = nodeEvents('execution.node.completed');
        expect(completed.map((e) => e.nodeId)).toEqual(['wf-top', 'top-ok']);
        expect(completed[0]).toMatchObject({
          nodeExecutionId: 'ne-wf-top',
          status: NodeExecutionStatus.COMPLETED,
        });
        expect(loggedPath()).toEqual(['wf-top', 'top-ok']);
      });

      it('두 단이면 바깥 호출 노드 행과 바깥 frame 의 새 노드 행을 그 frame 의 부모 아래에 둔다', async () => {
        armResumeGraphs(nestedGraphs());
        const topRow = addRow('ne-wf-top', 'wf-top', null);
        const midRow = addRow('ne-wf-mid', 'wf-mid', 'ne-wf-top');

        await resume(TWO_FRAMES, { gateParent: 'ne-wf-mid' });

        expect(midRow.status).toBe(NodeExecutionStatus.COMPLETED);
        expect(topRow.status).toBe(NodeExecutionStatus.COMPLETED);
        expect(createdParents()).toEqual({
          'mid-after': 'ne-wf-top',
          'top-ok': null,
        });
        expect(
          nodeEvents('execution.node.completed').map((e) => [
            e.nodeId,
            e.parentNodeExecutionId,
          ]),
        ).toEqual([
          ['wf-mid', 'ne-wf-top'],
          ['mid-after', 'ne-wf-top'],
          ['wf-top', undefined],
          ['top-ok', undefined],
        ]);
        expect(
          nodeEvents('execution.node.started').map((e) => [
            e.nodeId,
            e.parentNodeExecutionId,
          ]),
        ).toEqual([
          ['mid-after', 'ne-wf-top'],
          ['top-ok', undefined],
        ]);
      });

      it('안쪽 호출이 실패해 에러 연결선으로 이어 갈 때도 새 노드 행을 그 frame 의 부모 아래에 둔다', async () => {
        const mid = midGraph('f_leaf');
        armResumeGraphs({
          [SUB_WF]: subGraph(),
          [MID_WF]: {
            nodes: mid.nodes,
            edges: [
              ...mid.edges,
              ...inWorkflow(
                MID_WF,
                [],
                [graphEdge('wf-mid', 'error', 'mid-after')],
              ).edges,
            ],
          },
          [TOP_WF]: topGraph(MID_WF, false),
        });
        addRow('ne-wf-top', 'wf-top', null);
        const midRow = addRow('ne-wf-mid', 'wf-mid', 'ne-wf-top');

        await resume(TWO_FRAMES, { gateParent: 'ne-wf-mid' });

        expect(midRow.status).toBe(NodeExecutionStatus.FAILED);
        expect(createdParents()).toEqual({
          boom: 'ne-wf-mid',
          'mid-after': 'ne-wf-top',
          'top-ok': null,
        });
      });

      it('호출 노드 행을 찾지 못하면 출력만 넣고 이어 간다', async () => {
        armResumeGraphs(succeedingGraphs());
        h.mockNodeExecutionRepo.findOne.mockResolvedValue(null);

        const { context, finalize } = await resume(ONE_FRAME, {
          gateParent: 'ne-wf-top',
        });

        expect(finalize).not.toHaveBeenCalled();
        expect(context.structuredOutputCache['wf-top']).toMatchObject({
          output: { result: { gate: 'passed' } },
        });
        expect(ran).toEqual(['top-ok']);
        expect(
          nodeEvents('execution.node.completed').map((e) => e.nodeId),
        ).toEqual(['top-ok']);
        expect(loggedPath()).toEqual(['wf-top', 'top-ok']);
      });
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

  describe('같은 서브 워크플로우를 대기 없이 두 번 부른다', () => {
    // trig → pick ─a→ onA ─┐
    //             └b→ onB ─┴→ merge
    it('두 번째 호출의 합류 노드가 첫 번째 호출에서만 돈 노드의 출력을 받지 않는다', async () => {
      armGraphs({
        [SUB_WF]: inWorkflow(
          SUB_WF,
          [
            trigger(),
            graphNode('pick', 'pick'),
            graphNode('onA', 'leaf'),
            graphNode('onB', 'leaf'),
            graphNode('merge', 'join'),
          ],
          [
            graphEdge('trig', 'out', 'pick'),
            graphEdge('pick', 'a', 'onA'),
            graphEdge('pick', 'b', 'onB'),
            graphEdge('onA', 'out', 'merge'),
            graphEdge('onB', 'out', 'merge'),
          ],
        ),
      });
      const ports = ['a', 'b'];
      register('pick', async () => mockOutput({}, { port: ports.shift() }));
      register('leaf', async (_input, _config, context) =>
        mockOutput({ from: context.nodeId }),
      );
      const joined: unknown[] = [];
      register('join', async (input) => {
        joined.push(input);
        return mockOutput({});
      });

      const context = newContext();
      const handler = new WorkflowHandler(service);
      const config = { workflowId: SUB_WF, mode: 'sync' };
      for (const nodeId of ['call-1', 'call-2']) {
        context.nodeId = nodeId;
        await handler.execute({}, config, context);
      }

      expect(JSON.stringify(joined[0])).toContain('onA');
      expect(JSON.stringify(joined[1])).toContain('onB');
      expect(JSON.stringify(joined[1])).not.toContain('onA');
    });
  });
});
