import { ExecutionEngineService } from './execution-engine.service';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import { ExecutionStatus } from '../executions/entities/execution.entity';
import {
  ExecutionEventType,
  NodeEventType,
} from '../websocket/websocket-events.types';
import { NodeHandler } from '../../nodes/core/node-handler.interface';
import type { NodeTypeMetadata } from '../../nodes/core/node-type-metadata';
import { PARK_RELEASED } from '../../shared/execution-resume/process-turn-result';
import { WorkflowHandler } from '../../nodes/flow/workflow/workflow.handler';
import { ForEachHandler } from '../../nodes/logic/foreach/foreach.handler';
import { BackgroundHandler } from '../../nodes/logic/background/background.handler';
import { ParallelHandler } from '../../nodes/logic/parallel/parallel.handler';
import type { BackgroundExecutionJob } from './queues/background-execution.queue';
import { mockOutput } from './__test__/mock-output';
import {
  type Graph,
  armGraphs,
  nodeEventsOf,
  registerHandler,
} from './__test-utils__/engine-spec-helpers';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import { latestRowInCall } from './utils/node-execution-rows';
import {
  type EngineServiceHarness,
  createEngineServiceHarness,
  executionId,
  flushPromises,
  workflowId,
} from './__test-utils__/engine-service-harness';

/**
 * 컨테이너 본문이나 병렬 분기에서 동기로 부른 서브 워크플로우 안에서는 입력을 기다릴 수 없다(CLE-T-AMTCYH).
 * 정본은 `CLE-EXEC-CONTAINER` 「본문에 입력 대기 노드를 두지 않는다」 · REQ-PARALLEL-032 다.
 */
describe('컨테이너 본문 · 병렬 분기에서 부른 서브 워크플로우의 입력 대기', () => {
  const SUB_WF = 'sub-wf';
  const MID_WF = 'mid-wf';

  let h: EngineServiceHarness;
  let service: ExecutionEngineService;
  let handlerRegistry: NodeHandlerRegistry;
  let park: jest.SpyInstance;
  let wait: jest.Mock;
  let sink: jest.Mock;

  const register = (
    type: string,
    execute: NodeHandler['execute'],
    metadata?: NodeTypeMetadata,
  ): jest.Mock => registerHandler(handlerRegistry, type, execute, metadata);

  const trigger = (id: string) =>
    graphNode(
      id,
      'manual_trigger',
      {},
      { category: NodeCategory.TRIGGER, workflowId: SUB_WF },
    );
  const source = () =>
    graphNode('src', 'src', {}, { category: NodeCategory.TRIGGER });
  const call = (id: string, target: string, over: Partial<Node> = {}) =>
    graphNode(id, 'workflow', { workflowId: target, mode: 'sync' }, over);

  /** `wait` 노드 하나를 둔 서브 워크플로우. */
  const waitingGraph = (): Graph => ({
    nodes: [
      trigger('trig'),
      graphNode('w', 'wait', {}, { label: '문의 받기' }),
    ],
    edges: [graphEdge('trig', 'out', 'w')],
  });

  const forEachGraph = (errorPolicy: string, target = SUB_WF): Graph => ({
    nodes: [
      source(),
      graphNode(
        'box',
        'foreach',
        { arrayField: 'items', errorPolicy },
        { label: '바깥' },
      ),
      call('call', target, { containerId: 'box' }),
      graphNode('sink', 'sink'),
    ],
    edges: [
      graphEdge('src', 'out', 'box'),
      graphEdge('box', 'body', 'call'),
      graphEdge('call', 'out', 'box', { targetPort: 'emit' }),
      graphEdge('box', 'done', 'sink'),
    ],
  });

  const parallelGraph = (errorPolicy: string, target = SUB_WF): Graph => ({
    nodes: [
      source(),
      graphNode(
        'box',
        'parallel',
        { branchCount: 2, errorPolicy },
        { label: '바깥' },
      ),
      call('call', target),
      graphNode('other', 'src'),
      graphNode('sink', 'sink'),
    ],
    edges: [
      graphEdge('src', 'out', 'box'),
      graphEdge('box', 'branch_0', 'call'),
      graphEdge('box', 'branch_1', 'other'),
      graphEdge('box', 'done', 'sink'),
    ],
  });

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 20; i++) await flushPromises();
  };

  const run = async (graphs: Record<string, Graph>): Promise<void> => {
    armGraphs(h, graphs);
    await service.execute(workflowId, {}, { workspaceId: 'ws-1' });
    await settle();
  };

  const nodeEvents = (type: NodeEventType, nodeId: string) =>
    nodeEventsOf(h, type, nodeId);
  const executionEvents = (): unknown[] =>
    h.mockWebsocketService.emitExecutionEvent.mock.calls.map(
      (c: unknown[]) => c[1],
    );

  /** 대기 흔적이 하나도 없다. */
  const expectNoWaitLeft = (): void => {
    expect(park).not.toHaveBeenCalled();
    expect(executionEvents()).not.toContain(
      ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
    );
    for (const [row] of h.mockExecutionRepo.save.mock.calls as [
      Record<string, unknown>,
    ][]) {
      expect(row.status).not.toBe(ExecutionStatus.WAITING_FOR_INPUT);
      expect(row.resumeCallStack ?? null).toBeNull();
      expect(row.conversationThread ?? null).toBeNull();
    }
    for (const [row] of h.mockNodeExecutionRepo.save.mock.calls as [
      Record<string, unknown>,
    ][]) {
      expect(row.status).not.toBe(NodeExecutionStatus.WAITING_FOR_INPUT);
      expect(JSON.stringify(row.outputData ?? {})).not.toMatch(
        /_retryState|_resumeCheckpoint/,
      );
    }
  };

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    ({ service, handlerRegistry } = h);
    handlerRegistry.register('foreach', new ForEachHandler(), {
      kind: 'container',
    });
    handlerRegistry.register('parallel', new ParallelHandler(), {
      kind: 'parallel',
    });
    handlerRegistry.register('workflow', new WorkflowHandler(service));
    register('src', () => Promise.resolve(mockOutput({ items: [1, 2] })));
    register('manual_trigger', () => Promise.resolve(mockOutput({})));
    wait = register('wait', () =>
      Promise.resolve(mockOutput({}, { status: 'waiting_for_input' })),
    );
    sink = register('sink', (input) => Promise.resolve(mockOutput(input)));
    park = jest
      .spyOn(
        service as unknown as { dispatchParkEntry: () => Promise<unknown> },
        'dispatchParkEntry',
      )
      .mockResolvedValue(PARK_RELEASED);
  });

  const BOXES = [
    ['ForEach 본문', forEachGraph, 'CONTAINER_INVALID_CHILD: ', 2],
    ['병렬 분기', parallelGraph, 'PARALLEL_INVALID_CHILD: ', 1],
  ] as const;

  describe.each(BOXES)('%s', (_name, graphOf, prefix, attempts) => {
    it('errorPolicy=stop 이면 대기에 들어가지 않고 실행이 실패로 끝난다', async () => {
      await run({ [workflowId]: graphOf('stop'), [SUB_WF]: waitingGraph() });

      expectNoWaitLeft();
      expect(wait).toHaveBeenCalledTimes(1);
      const [failedWait] = nodeEvents(NodeEventType.NODE_FAILED, 'w');
      expect(failedWait.error).toEqual(expect.stringContaining(prefix));
      expect(failedWait.error).toEqual(expect.stringContaining('"문의 받기"'));
      expect(failedWait.error).toEqual(expect.stringContaining('"바깥"'));
      const [failedCall] = nodeEvents(NodeEventType.NODE_FAILED, 'call');
      expect(failedCall.output).toMatchObject({
        port: 'error',
        output: {
          error: {
            code: 'SUB_WORKFLOW_FAILED',
            message: failedWait.error,
          },
        },
      });
      expect(nodeEvents(NodeEventType.NODE_FAILED, 'box')).toHaveLength(1);
      expect(sink).not.toHaveBeenCalled();
      expect(executionEvents()).toContain(ExecutionEventType.EXECUTION_FAILED);
    });

    it('errorPolicy=continue 면 그 항목만 실패로 모으고 이어 간다', async () => {
      await run({
        [workflowId]: graphOf('continue'),
        [SUB_WF]: waitingGraph(),
      });

      expectNoWaitLeft();
      expect(nodeEvents(NodeEventType.NODE_FAILED, 'w')).toHaveLength(attempts);
      expect(sink).toHaveBeenCalledTimes(1);
      const { skipped } = sink.mock.calls[0][0] as {
        skipped: { index: number; error: { message: string } }[];
      };
      expect(skipped).toHaveLength(attempts);
      expect(skipped[0].error.message).toContain(prefix);
      expect(executionEvents()).toContain(
        ExecutionEventType.EXECUTION_COMPLETED,
      );
    });

    it('종류만 보고 대기를 알 수 있는 노드는 핸들러를 부르지 않고 막는다', async () => {
      const form = register(
        'form_like',
        () => Promise.resolve(mockOutput({}, { status: 'waiting_for_input' })),
        { kind: 'blocking', interaction: 'form' },
      );
      const sub = waitingGraph();
      sub.nodes[1] = { ...sub.nodes[1], type: 'form_like' };

      await run({ [workflowId]: graphOf('stop'), [SUB_WF]: sub });

      expect(form).not.toHaveBeenCalled();
      expectNoWaitLeft();
      expect(nodeEvents(NodeEventType.NODE_FAILED, 'w')).toHaveLength(1);
    });

    it.each([
      ['skip_node', NodeExecutionStatus.SKIPPED],
      ['use_default_output', NodeExecutionStatus.COMPLETED],
    ])(
      '막힌 노드의 에러 처리 정책이 %s 면 호출 노드는 실패하지 않는다',
      async (policy, status) => {
        const sub = waitingGraph();
        sub.nodes[1] = {
          ...sub.nodes[1],
          config: { errorHandling: { policy, defaultOutput: { a: 1 } } },
        };

        await run({ [workflowId]: graphOf('stop'), [SUB_WF]: sub });

        expectNoWaitLeft();
        expect(wait).toHaveBeenCalledTimes(attempts);
        const blocked = (
          h.mockNodeExecutionRepo.save.mock.calls as [Partial<NodeExecution>][]
        ).filter(([row]) => row.nodeId === 'w');
        expect(blocked.at(-1)?.[0].status).toBe(status);
        expect(nodeEvents(NodeEventType.NODE_FAILED, 'w')).toHaveLength(0);
        expect(nodeEvents(NodeEventType.NODE_FAILED, 'call')).toHaveLength(0);
        expect(nodeEvents(NodeEventType.NODE_COMPLETED, 'call')).toHaveLength(
          attempts,
        );
        expect(executionEvents()).toContain(
          ExecutionEventType.EXECUTION_COMPLETED,
        );
      },
    );

    it('막힌 노드의 에러 처리 정책이 retry 여도 다시 실행하지 않고 실패한다', async () => {
      const sub = waitingGraph();
      sub.nodes[1] = {
        ...sub.nodes[1],
        config: {
          errorHandling: {
            policy: 'retry',
            retryConfig: {
              maxRetries: 2,
              retryInterval: 1,
              backoffMultiplier: 1,
            },
          },
        },
      };

      await run({ [workflowId]: graphOf('stop'), [SUB_WF]: sub });

      expectNoWaitLeft();
      expect(wait).toHaveBeenCalledTimes(1);
      expect(nodeEvents(NodeEventType.NODE_FAILED, 'w')).toHaveLength(1);
      expect(nodeEvents(NodeEventType.NODE_FAILED, 'call')).toHaveLength(1);
    });

    it('막힌 노드가 에러 포트로 라우팅하면 서브 워크플로우 안에서 처리한다', async () => {
      const handled = register('handled', (input) =>
        Promise.resolve(mockOutput(input)),
      );
      const sub = waitingGraph();
      sub.nodes[1] = {
        ...sub.nodes[1],
        config: { errorHandling: { policy: 'route_to_error_port' } },
      };
      sub.nodes.push(graphNode('handled', 'handled'));
      sub.edges.push(graphEdge('w', 'error', 'handled'));

      await run({ [workflowId]: graphOf('stop'), [SUB_WF]: sub });

      expectNoWaitLeft();
      expect(handled).toHaveBeenCalledTimes(attempts);
      expect(JSON.stringify(handled.mock.calls[0][0])).toContain(prefix);
      expect(nodeEvents(NodeEventType.NODE_FAILED, 'call')).toHaveLength(0);
    });

    it('막힌 노드에 에러 포트로 라우팅하라고 했어도 이어진 연결선이 없으면 호출 노드까지 실패한다', async () => {
      const sub = waitingGraph();
      sub.nodes[1] = {
        ...sub.nodes[1],
        config: { errorHandling: { policy: 'route_to_error_port' } },
      };

      await run({ [workflowId]: graphOf('stop'), [SUB_WF]: sub });

      expectNoWaitLeft();
      expect(nodeEvents(NodeEventType.NODE_FAILED, 'w')).toHaveLength(1);
      const [failedCall] = nodeEvents(NodeEventType.NODE_FAILED, 'call');
      expect(failedCall.error).toEqual(expect.stringContaining(prefix));
      expect(executionEvents()).toContain(ExecutionEventType.EXECUTION_FAILED);
    });

    it('핸들러를 부르기 전에 막은 노드에도 skip_node 를 적용한다', async () => {
      const form = register(
        'form_like',
        () => Promise.resolve(mockOutput({}, { status: 'waiting_for_input' })),
        { kind: 'blocking', interaction: 'form' },
      );
      const sub = waitingGraph();
      sub.nodes[1] = {
        ...sub.nodes[1],
        type: 'form_like',
        config: { errorHandling: { policy: 'skip_node' } },
      };

      await run({ [workflowId]: graphOf('stop'), [SUB_WF]: sub });

      expect(form).not.toHaveBeenCalled();
      expectNoWaitLeft();
      const rowsOfW = (
        h.mockNodeExecutionRepo.save.mock.calls as [Partial<NodeExecution>][]
      ).filter(([row]) => row.nodeId === 'w');
      expect(rowsOfW.at(-1)?.[0].status).toBe(NodeExecutionStatus.SKIPPED);
      expect(nodeEvents(NodeEventType.NODE_COMPLETED, 'call')).toHaveLength(
        attempts,
      );
    });

    it.each([
      ['평범한 객체', { answer: '나중에' }],
      ['입력 대기 모양', { status: 'waiting_for_input', answer: '나중에' }],
      ['고른 포트가 든 모양', { _selectedPort: 'x', answer: '나중에' }],
    ])(
      'use_default_output 의 기본 출력이 %s 이어도 다음 노드의 입력이 된다',
      async (_n, defaultOutput) => {
        const next = register('next', (input) =>
          Promise.resolve(mockOutput(input)),
        );
        const sub = waitingGraph();
        sub.nodes[1] = {
          ...sub.nodes[1],
          config: {
            errorHandling: {
              policy: 'use_default_output',
              defaultOutput,
            },
          },
        };
        sub.nodes.push(graphNode('next', 'next'));
        sub.edges.push(graphEdge('w', 'out', 'next'));

        await run({ [workflowId]: graphOf('stop'), [SUB_WF]: sub });

        expectNoWaitLeft();
        expect(next).toHaveBeenCalledTimes(attempts);
        expect(JSON.stringify(next.mock.calls[0][0])).toContain('나중에');
      },
    );

    it('본문이나 분기에 바로 놓인 노드의 기본 출력이 입력 대기 모양이어도 막지 않는다', async () => {
      register('boom', () => Promise.reject(new Error('실패')));
      const graph = graphOf('stop');
      graph.nodes = graph.nodes.map((n) =>
        n.id === 'call'
          ? {
              ...n,
              type: 'boom',
              config: {
                errorHandling: {
                  policy: 'use_default_output',
                  defaultOutput: { status: 'waiting_for_input' },
                },
              },
            }
          : n,
      );

      await run({ [workflowId]: graph });

      expectNoWaitLeft();
      expect(nodeEvents(NodeEventType.NODE_COMPLETED, 'call')).toHaveLength(
        attempts,
      );
      expect(sink).toHaveBeenCalledTimes(1);
      expect(executionEvents()).toContain(
        ExecutionEventType.EXECUTION_COMPLETED,
      );
    });

    it('본문이나 분기에 바로 놓인 노드에는 에러 처리 정책을 적용하지 않는다', async () => {
      const graph = graphOf('stop');
      graph.nodes = graph.nodes.map((n) =>
        n.id === 'call'
          ? {
              ...n,
              type: 'wait',
              config: { errorHandling: { policy: 'skip_node' } },
            }
          : n,
      );

      await run({ [workflowId]: graph });

      expectNoWaitLeft();
      expect(nodeEvents(NodeEventType.NODE_FAILED, 'box')).toHaveLength(1);
      expect(sink).not.toHaveBeenCalled();
      expect(executionEvents()).toContain(ExecutionEventType.EXECUTION_FAILED);
    });

    it('서브 워크플로우가 부른 서브 워크플로우 안에서도 막는다', async () => {
      await run({
        [workflowId]: graphOf('stop', MID_WF),
        [MID_WF]: {
          nodes: [trigger('mid-trig'), call('mid-call', SUB_WF)],
          edges: [graphEdge('mid-trig', 'out', 'mid-call')],
        },
        [SUB_WF]: waitingGraph(),
      });

      expectNoWaitLeft();
      const [failedCall] = nodeEvents(NodeEventType.NODE_FAILED, 'call');
      expect(failedCall.error).toEqual(expect.stringContaining(prefix));
      expect(failedCall.error).toEqual(expect.stringContaining('"바깥"'));
    });

    it('뒤에서 부른 서브 워크플로우는 그대로 대기한다', async () => {
      const graph = graphOf('stop', MID_WF);
      await run({
        [workflowId]: {
          nodes: [...graph.nodes, call('after', SUB_WF)],
          edges: [...graph.edges, graphEdge('sink', 'out', 'after')],
        },
        [MID_WF]: {
          nodes: [trigger('mid-trig'), graphNode('mid', 'sink')],
          edges: [graphEdge('mid-trig', 'out', 'mid')],
        },
        [SUB_WF]: waitingGraph(),
      });

      expect(park).toHaveBeenCalledTimes(1);
      expect(nodeEvents(NodeEventType.NODE_FAILED, 'w')).toHaveLength(0);
    });
  });

  // 지금은 `executeNode` 가 행을 늘 열어 두어 이 조회에 닿지 않는다. 열어 두지 않게 바꿔도 메인과 Background 본문이 같은
  // 서브 워크플로우를 부를 때 상대의 행을 고르지 않아야 한다.
  it.each(BOXES)(
    '%s: 서브 워크플로우 안에서 열린 행이 없으면 같은 호출이 만든 행만 찾는다',
    async (_name, graphOf) => {
      jest
        .spyOn(
          service as unknown as { completesAfterEngineOverride: () => boolean },
          'completesAfterEngineOverride',
        )
        .mockReturnValue(false);
      const sub = graphOf('stop', MID_WF);
      sub.nodes[0] = { ...sub.nodes[0], type: 'manual_trigger' };
      register('manual_trigger', () =>
        Promise.resolve(mockOutput({ items: [1, 2] })),
      );

      await run({
        [workflowId]: {
          nodes: [trigger('main-trig'), call('main-call', SUB_WF)],
          edges: [graphEdge('main-trig', 'out', 'main-call')],
        },
        [SUB_WF]: sub,
        [MID_WF]: waitingGraph(),
      });

      const box = (
        h.mockNodeExecutionRepo.save.mock.calls as [Partial<NodeExecution>][]
      ).find(([row]) => row.nodeId === 'box')?.[0];
      expect(box?.parentNodeExecutionId).toEqual(expect.any(String));
      expect(h.mockNodeExecutionRepo.findOne).toHaveBeenCalledWith(
        latestRowInCall(executionId, 'box', {
          parentNodeExecutionId: box!.parentNodeExecutionId!,
        }),
      );
    },
  );

  it('호출 노드에 에러 연결선이 있으면 그 병렬 분기는 이어서 돈다', async () => {
    const recover = register('recover', () => Promise.resolve(mockOutput({})));
    const graph = parallelGraph('stop');
    await run({
      [workflowId]: {
        nodes: [...graph.nodes, graphNode('rec', 'recover')],
        edges: [...graph.edges, graphEdge('call', 'error', 'rec')],
      },
      [SUB_WF]: waitingGraph(),
    });

    expectNoWaitLeft();
    expect(nodeEvents(NodeEventType.NODE_FAILED, 'call')).toHaveLength(1);
    expect(recover).toHaveBeenCalledTimes(1);
    expect(nodeEvents(NodeEventType.NODE_FAILED, 'box')).toHaveLength(0);
    expect(sink).toHaveBeenCalledTimes(1);
    expect(executionEvents()).toContain(ExecutionEventType.EXECUTION_COMPLETED);
  });

  it('ForEach 를 감싼 Parallel 이면 가장 가까운 ForEach 이름으로 알린다', async () => {
    const inner = forEachGraph('stop');
    await run({
      [workflowId]: {
        nodes: [
          source(),
          graphNode('par', 'parallel', { branchCount: 2, errorPolicy: 'stop' }),
          graphNode('list', 'src'),
          ...inner.nodes.filter((n) => n.id === 'box' || n.id === 'call'),
          graphNode('other', 'src'),
        ],
        edges: [
          graphEdge('src', 'out', 'par'),
          graphEdge('par', 'branch_0', 'list'),
          graphEdge('par', 'branch_1', 'other'),
          graphEdge('list', 'out', 'box'),
          ...inner.edges.filter(
            (e) => e.sourceNodeId === 'call' || e.targetNodeId === 'call',
          ),
        ],
      },
      [SUB_WF]: waitingGraph(),
    });

    expectNoWaitLeft();
    const [failedWait] = nodeEvents(NodeEventType.NODE_FAILED, 'w');
    expect(failedWait.error).toEqual(
      expect.stringMatching(/^CONTAINER_INVALID_CHILD: .*"바깥"/),
    );
  });

  it('본문 안쪽 ForEach 가 끝난 뒤에 부른 서브 워크플로우는 바깥 ForEach 이름으로 막는다', async () => {
    const outer = forEachGraph('stop');
    await run({
      [workflowId]: {
        nodes: [
          ...outer.nodes,
          graphNode(
            'inner',
            'foreach',
            { arrayField: 'items', errorPolicy: 'stop' },
            { label: '안쪽', containerId: 'box' },
          ),
          graphNode('list', 'src', {}, { containerId: 'box' }),
          graphNode('leaf', 'src', {}, { containerId: 'inner' }),
        ],
        edges: [
          ...outer.edges.filter((e) => e.targetNodeId !== 'call'),
          graphEdge('box', 'body', 'list'),
          graphEdge('list', 'out', 'inner'),
          graphEdge('inner', 'body', 'leaf'),
          graphEdge('leaf', 'out', 'inner', { targetPort: 'emit' }),
          graphEdge('inner', 'done', 'call'),
        ],
      },
      [SUB_WF]: waitingGraph(),
    });

    expect(nodeEvents(NodeEventType.NODE_COMPLETED, 'inner')).toHaveLength(1);
    expectNoWaitLeft();
    const [failedWait] = nodeEvents(NodeEventType.NODE_FAILED, 'w');
    expect(failedWait.error).toEqual(
      expect.stringMatching(/^CONTAINER_INVALID_CHILD: .*"바깥"/),
    );
  });

  // 본문은 워커가 새 맥락에서 돌린다. 거기서 입력 대기에 닿으면 REQ-BGRUN-010 대로 본문이 에러 없이 끝난다.
  it('부른 서브 워크플로우 안 Background 의 본문은 이 규칙으로 막지 않는다', async () => {
    handlerRegistry.register('background', new BackgroundHandler(), {
      kind: 'background',
    });
    const backgroundQueueAdd = (
      service as unknown as { backgroundQueue: { add: jest.Mock } }
    ).backgroundQueue.add;
    backgroundQueueAdd.mockClear();
    const forEach = forEachGraph('stop');
    await run({
      [workflowId]: forEach,
      [SUB_WF]: {
        nodes: [
          trigger('trig'),
          graphNode(
            'bg',
            'background',
            { maxDurationMs: 0 },
            { workflowId: SUB_WF },
          ),
          graphNode('w', 'wait'),
        ],
        edges: [
          graphEdge('trig', 'out', 'bg'),
          graphEdge('bg', 'background', 'w'),
        ],
      },
    });
    const job = backgroundQueueAdd.mock.calls[0][1] as BackgroundExecutionJob;
    expect(JSON.stringify(job)).not.toContain('INVALID_CHILD');
    expect(wait).not.toHaveBeenCalled();

    h.dbExecutionStatus = ExecutionStatus.RUNNING;
    h.mockExecutionRepo.findOneBy.mockResolvedValue({
      id: executionId,
      workflowId,
      status: ExecutionStatus.RUNNING,
      startedAt: new Date(),
    });
    await service.executeBackgroundSubgraph(job);
    await settle();

    expect(wait).toHaveBeenCalledTimes(1);
    expectNoWaitLeft();
    expect(nodeEvents(NodeEventType.NODE_FAILED, 'w')).toHaveLength(0);
    expect(nodeEvents(NodeEventType.NODE_SKIPPED, 'w')).toHaveLength(1);
  });
});
