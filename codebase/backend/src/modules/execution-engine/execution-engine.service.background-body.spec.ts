import { ExecutionEngineService } from './execution-engine.service';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import { NodeExecutionStatus } from '../node-executions/entities/node-execution.entity';
import { ExecutionStatus } from '../executions/entities/execution.entity';
import {
  ExecutionEventType,
  NodeEventType,
} from '../websocket/websocket-events.types';
import { NodeHandler } from '../../nodes/core/node-handler.interface';
import type { NodeTypeMetadata } from '../../nodes/core/node-type-metadata';
import { EngineErrorCode } from '../../nodes/core/error-codes';
import { SUB_WORKFLOW_MAX_RECURSION_DEPTH } from '../../nodes/core/node-types.constants';
import { WorkflowHandler } from '../../nodes/flow/workflow/workflow.handler';
import { ForEachHandler } from '../../nodes/logic/foreach/foreach.handler';
import { BackgroundHandler } from '../../nodes/logic/background/background.handler';
import { ParallelHandler } from '../../nodes/logic/parallel/parallel.handler';
import type { BackgroundExecutionJob } from './queues/background-execution.queue';
import { latestRowInCall } from './utils/node-execution-rows';
import { mockOutput } from './__test__/mock-output';
import {
  type Graph,
  armGraphs,
  nodeEventsOf,
  registerHandler,
} from './__test-utils__/engine-spec-helpers';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import {
  type EngineServiceHarness,
  createEngineServiceHarness,
  executionId,
  flushPromises,
  workflowId,
} from './__test-utils__/engine-service-harness';

/**
 * Background 본문이 입력 대기에 닿거나 서브 워크플로우를 부를 때의 동작.
 * 정본은 `CLE-NODE-BACKGROUND` REQ-BGRUN-010 · 011 · 013 이다(CLE-T-SPW8MA · CLE-T-5649E5).
 */
describe('Background 본문의 입력 대기와 서브 워크플로우 호출', () => {
  const SUB_WF = 'sub-wf';
  const MID_WF = 'mid-wf';

  let h: EngineServiceHarness;
  let service: ExecutionEngineService;
  let handlerRegistry: NodeHandlerRegistry;
  let after: jest.Mock;
  let form: jest.Mock;
  let recover: jest.Mock;

  const register = (
    type: string,
    execute: NodeHandler['execute'],
    metadata?: NodeTypeMetadata,
  ): jest.Mock => registerHandler(handlerRegistry, type, execute, metadata);

  /** 부모 실행 행을 그 상태로 둔다. 상태 전이 잠금 mock 도 같은 상태를 읽는다. */
  const armParent = (status: ExecutionStatus): void => {
    h.dbExecutionStatus = status;
    h.mockExecutionRepo.findOneBy.mockImplementation(() =>
      Promise.resolve({
        id: executionId,
        workflowId,
        status,
        startedAt: new Date(),
      }),
    );
  };

  const job = (
    bodyEntry: string,
    over: Partial<BackgroundExecutionJob> = {},
  ): BackgroundExecutionJob => ({
    executionId,
    parentNodeExecutionId: 'ne-bg',
    backgroundRunId: 'bg-run-1',
    workspaceId: 'ws-1',
    workflowId,
    bodyEntryNodeIds: [bodyEntry],
    input: { from: 'main' },
    variables: { __workspaceId: 'ws-1' },
    nodeOutputCache: {},
    structuredOutputCache: {},
    expressionContext: {},
    config: { notifyOnFailure: true, maxDurationMs: 0 },
    ...over,
  });

  const trigger = (wf: string): Partial<Node> =>
    graphNode(
      `trig-${wf}`,
      'manual_trigger',
      {},
      { category: NodeCategory.TRIGGER, workflowId: wf },
    );
  const call = (
    id: string,
    target: string,
    config: Record<string, unknown> = {},
    over: Partial<Node> = {},
  ): Partial<Node> =>
    graphNode(
      id,
      'workflow',
      { workflowId: target, mode: 'sync', ...config },
      over,
    );
  /** 트리거 뒤에 노드들을 한 줄로 이은 서브 워크플로우. */
  const chain = (wf: string, ...nodes: Partial<Node>[]): Graph => {
    const all = [trigger(wf), ...nodes.map((n) => ({ ...n, workflowId: wf }))];
    return {
      nodes: all,
      edges: all
        .slice(1)
        .map((n, i) => graphEdge(all[i].id as string, 'out', n.id as string)),
    };
  };

  type Closed = {
    id: string;
    status: NodeExecutionStatus;
    error: { code: string; message: string };
    finishedAt: Date;
    durationMs: number;
  };
  /** 상태를 보고 닫은 노드 행. 쓰기마다 `running` 조건이 붙었는지도 여기서 본다. */
  const closedRows = (): Closed[] =>
    h.retryClaimQb.set.mock.calls.map(([values]: unknown[], i: number) => {
      expect(h.retryClaimQb.andWhere.mock.calls[i]).toEqual([
        'status = :running',
        { running: NodeExecutionStatus.RUNNING },
      ]);
      const where = h.retryClaimQb.where.mock.calls[i] as [
        string,
        { id: string },
      ];
      expect(where[0]).toBe('id = :id');
      return { ...(values as Omit<Closed, 'id'>), id: where[1].id };
    });
  const waitReason = (label: string): string =>
    `The Background body ended at "${label}" because that node needs user input and a Background body cannot wait for it.`;
  /** 안쪽 대기 노드부터 바깥 호출 노드까지 차례로 `skipped` 로 닫혔다. */
  const expectClosedAsSkipped = (nodeIds: string[], label: string): void => {
    const rows = closedRows();
    expect(rows.map((r) => r.id)).toEqual(nodeIds.map((id) => `ne-${id}`));
    for (const row of rows) {
      expect(row).toEqual({
        id: row.id,
        status: NodeExecutionStatus.SKIPPED,
        error: {
          code: EngineErrorCode.BACKGROUND_BODY_INPUT_WAIT,
          message: waitReason(label),
        },
        finishedAt: expect.any(Date),
        durationMs: expect.any(Number),
      });
    }
    for (const id of nodeIds) {
      expect(nodeEvents(NodeEventType.NODE_SKIPPED, id)).toEqual([
        expect.objectContaining({
          nodeExecutionId: `ne-${id}`,
          status: NodeExecutionStatus.SKIPPED,
          error: waitReason(label),
          finishedAt: expect.any(String),
        }),
      ]);
      expect(nodeEvents(NodeEventType.NODE_FAILED, id)).toEqual([]);
      expect(nodeEvents(NodeEventType.NODE_COMPLETED, id)).toEqual([]);
    }
  };
  /** 저장한 노드 행 어디에도 대기 상태나 대기 출력이 없다. */
  const expectNoWaitSaved = (): void => {
    for (const [row] of h.mockNodeExecutionRepo.save.mock.calls as [
      Record<string, unknown>,
    ][]) {
      expect(row.status).not.toBe(NodeExecutionStatus.WAITING_FOR_INPUT);
      expect(JSON.stringify(row.outputData ?? {})).not.toMatch(
        /_resumeState|_resumeCheckpoint|waiting_for_input/,
      );
    }
  };

  const nodeEvents = (type: NodeEventType, nodeId: string) =>
    nodeEventsOf(h, type, nodeId);

  /** 부모 실행 행을 쓰지 않았고 부모의 실행 이벤트도 내지 않았다. */
  const expectParentUntouched = (): void => {
    expect(h.mockExecutionRepo.save).not.toHaveBeenCalled();
    const statusWrites = h.mockExecutionRepo.query.mock.calls.filter(
      ([sql]: unknown[]) => /UPDATE execution/.test(String(sql)),
    );
    expect(statusWrites).toHaveLength(0);
    expect(
      h.mockWebsocketService.emitExecutionEvent.mock.calls.map(
        (c: unknown[]) => c[1],
      ),
    ).not.toContain(ExecutionEventType.EXECUTION_WAITING_FOR_INPUT);
  };

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    ({ service, handlerRegistry } = h);
    handlerRegistry.register('workflow', new WorkflowHandler(service));
    register('manual_trigger', () => Promise.resolve(mockOutput({})));
    form = register(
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
          {
            status: 'waiting_for_input',
            meta: { interactionType: 'buttons' },
          },
        ),
        config: { buttonConfig: { buttons: [{ id: 'b1', label: '예' }] } },
      }),
    );
    register('ai', () =>
      Promise.resolve({
        ...mockOutput(
          {},
          {
            status: 'waiting_for_input',
            meta: { interactionType: 'ai_conversation' },
          },
        ),
        _resumeState: { messages: [], turnCount: 1 },
      }),
    );
    after = register('after', (input) => Promise.resolve(mockOutput(input)));
    register('step', () => Promise.resolve(mockOutput({})));
    recover = register('recover', () => Promise.resolve(mockOutput({})));
  });

  const WAITING_NODES = [
    ['폼', 'form'],
    ['버튼', 'buttons'],
    ['AI 대화', 'ai'],
  ] as const;
  const PARENTS = [
    ['도는 중', ExecutionStatus.RUNNING],
    ['입력을 기다리는 중', ExecutionStatus.WAITING_FOR_INPUT],
    ['끝남', ExecutionStatus.COMPLETED],
  ] as const;

  describe.each(PARENTS)('부모 실행이 %s 일 때', (_name, parentStatus) => {
    it.each(WAITING_NODES)(
      '본문의 %s 노드가 기다리면 부모를 바꾸지 않고 본문을 에러 없이 끝낸다',
      async (_label, type) => {
        armGraphs(h, {
          [workflowId]: {
            nodes: [graphNode('w', type), graphNode('next', 'after')],
            edges: [graphEdge('w', 'out', 'next')],
          },
        });
        armParent(parentStatus);

        await expect(
          service.executeBackgroundSubgraph(job('w')),
        ).resolves.toBeUndefined();

        expectParentUntouched();
        expect(after).not.toHaveBeenCalled();
        expect(nodeEvents(NodeEventType.NODE_STARTED, 'w')).toHaveLength(1);
        expectClosedAsSkipped(['w'], 'w');
        expectNoWaitSaved();
      },
    );

    it('본문이 부른 서브 워크플로우 안에서 기다리면 호출 노드까지 닫고 본문을 에러 없이 끝낸다', async () => {
      armGraphs(h, {
        [workflowId]: {
          nodes: [call('call', SUB_WF), graphNode('next', 'after')],
          edges: [graphEdge('call', 'out', 'next')],
        },
        [SUB_WF]: chain(
          SUB_WF,
          graphNode('done', 'step'),
          graphNode('w', 'form', {}, { label: '문의 받기' }),
          graphNode('tail', 'after'),
        ),
      });
      armParent(parentStatus);

      await expect(
        service.executeBackgroundSubgraph(job('call')),
      ).resolves.toBeUndefined();

      expectParentUntouched();
      expect(after).not.toHaveBeenCalled();
      expectClosedAsSkipped(['w', 'call'], '문의 받기');
      expectNoWaitSaved();
      // 먼저 끝난 노드의 결과는 그대로다.
      expect(nodeEvents(NodeEventType.NODE_COMPLETED, 'done')).toHaveLength(1);
      expect(nodeEvents(NodeEventType.NODE_SKIPPED, 'done')).toEqual([]);
    });
  });

  describe('본문을 돌리던 서버가 죽어 같은 작업이 다시 왔다', () => {
    beforeEach(() => {
      armGraphs(h, {
        [workflowId]: { nodes: [graphNode('src', 'after')], edges: [] },
      });
      armParent(ExecutionStatus.RUNNING);
    });

    it('앞서 돌던 본문이 남긴 실행 중 행을 닫고 처음부터 다시 돈다', async () => {
      const running = [
        { id: 'old-call', parent: 'ne-bg' },
        { id: 'old-inner', parent: 'old-call' },
        { id: 'main-row', parent: null },
        { id: 'other-body', parent: 'ne-bg-2' },
      ];
      h.mockNodeExecutionRepo.find.mockImplementation(({ where }) =>
        Promise.resolve(
          where.status === NodeExecutionStatus.RUNNING
            ? running.filter(({ parent }) =>
                where.parentNodeExecutionId.value.includes(parent),
              )
            : [],
        ),
      );

      await service.executeBackgroundSubgraph(job('src'));

      expect(h.retryClaimQb.set.mock.calls[0][0]).toEqual({
        status: NodeExecutionStatus.FAILED,
        error: {
          code: 'SERVER_INTERRUPTED',
          message:
            'Node run interrupted: the server running the background body stopped',
        },
        finishedAt: expect.any(Date),
      });
      expect(h.retryClaimQb.andWhere.mock.calls.slice(0, 2)).toEqual([
        ['status = :running', { running: NodeExecutionStatus.RUNNING }],
        ['id IN (:...ids)', { ids: ['old-call', 'old-inner'] }],
      ]);
      expect(after).toHaveBeenCalledTimes(1);
    });

    it('남은 행이 없으면 아무 행도 닫지 않는다', async () => {
      await service.executeBackgroundSubgraph(job('src'));
      expect(h.retryClaimQb.set).not.toHaveBeenCalled();
      expect(after).toHaveBeenCalledTimes(1);
    });
  });

  describe('본문이 부른 서브 워크플로우 안의 입력 대기', () => {
    /** 본문 `call` → 가운데 워크플로우 `mid` → 서브 워크플로우의 대기 노드 `w`. */
    const armNested = (callConfig: Record<string, unknown> = {}): void => {
      armGraphs(h, {
        [workflowId]: {
          nodes: [
            call('call', MID_WF, callConfig),
            graphNode('next', 'after'),
            graphNode('onError', 'recover'),
          ],
          edges: [
            graphEdge('call', 'out', 'next'),
            graphEdge('call', 'error', 'onError'),
          ],
        },
        [MID_WF]: chain(MID_WF, call('mid', SUB_WF, callConfig)),
        [SUB_WF]: chain(
          SUB_WF,
          graphNode('w', 'form', callConfig, { label: '문의 받기' }),
        ),
      });
      armParent(ExecutionStatus.RUNNING);
    };

    it('중첩이면 거쳐 온 호출 노드를 모두 닫는다', async () => {
      armNested();
      await service.executeBackgroundSubgraph(job('call'));

      expectParentUntouched();
      expectClosedAsSkipped(['w', 'mid', 'call'], '문의 받기');
    });

    it.each([
      'skip_node',
      'use_default_output',
      'route_to_error_port',
      'retry',
    ])(
      '노드 에러 처리가 %s 여도 그 정책을 타지 않고 한 번만 돌고 끝난다',
      async (policy) => {
        armNested({
          errorHandling: {
            policy,
            defaultOutput: { a: 1 },
            retryConfig: {
              maxRetries: 2,
              retryInterval: 1,
              backoffMultiplier: 1,
            },
          },
        });
        await service.executeBackgroundSubgraph(job('call'));

        expectClosedAsSkipped(['w', 'mid', 'call'], '문의 받기');
        expect(form).toHaveBeenCalledTimes(1);
        expect(after).not.toHaveBeenCalled();
        expect(recover).not.toHaveBeenCalled();
      },
    );

    it('그 사이 다른 쪽이 마감한 행은 그대로 두고 이벤트도 보내지 않는다', async () => {
      armNested();
      h.retryClaimQb.execute.mockResolvedValue({ affected: 0 });

      await expect(
        service.executeBackgroundSubgraph(job('call')),
      ).resolves.toBeUndefined();

      expect(closedRows()).toHaveLength(3);
      for (const id of ['w', 'mid', 'call']) {
        expect(nodeEvents(NodeEventType.NODE_SKIPPED, id)).toEqual([]);
      }
    });

    it('행을 닫지 못해도 에러 포트로 새지 않고 본문을 끝낸다', async () => {
      armNested();
      h.retryClaimQb.execute.mockRejectedValue(new Error('db down'));

      await expect(
        service.executeBackgroundSubgraph(job('call')),
      ).resolves.toBeUndefined();

      expect(recover).not.toHaveBeenCalled();
      expect(after).not.toHaveBeenCalled();
      expect(nodeEvents(NodeEventType.NODE_FAILED, 'call')).toEqual([]);
    });
  });

  // 이 자리는 본문이 아니라 컨테이너 · Parallel 의 규칙이 정한다(CLE-T-AMTCYH). 대기 전에 실패한다.
  describe('본문 안 컨테이너 본문과 병렬 분기', () => {
    const boxed = (
      kind: 'foreach' | 'parallel',
      inner: Partial<Node>,
    ): Graph => {
      const id = inner.id as string;
      return kind === 'foreach'
        ? {
            nodes: [
              graphNode('src', 'items'),
              graphNode('box', 'foreach', {
                arrayField: 'items',
                errorPolicy: 'stop',
              }),
              { ...inner, containerId: 'box' },
            ],
            edges: [
              graphEdge('src', 'out', 'box'),
              graphEdge('box', 'body', id),
              graphEdge(id, 'out', 'box', { targetPort: 'emit' }),
            ],
          }
        : {
            nodes: [
              graphNode('src', 'items'),
              graphNode('box', 'parallel', {
                branchCount: 2,
                errorPolicy: 'stop',
              }),
              inner,
              graphNode('other', 'after'),
            ],
            edges: [
              graphEdge('src', 'out', 'box'),
              graphEdge('box', 'branch_0', id),
              graphEdge('box', 'branch_1', 'other'),
            ],
          };
    };

    beforeEach(() => {
      handlerRegistry.register('foreach', new ForEachHandler(), {
        kind: 'container',
      });
      handlerRegistry.register('parallel', new ParallelHandler(), {
        kind: 'parallel',
      });
      register('items', () => Promise.resolve(mockOutput({ items: [1] })));
      armParent(ExecutionStatus.RUNNING);
    });

    // 대기 여부를 실행해 봐야 아는 노드를 쓴다. 폼처럼 정해진 노드는 시작 전 구조 검사가 막는다.
    it.each(['foreach', 'parallel'] as const)(
      '%s 에 바로 놓인 대기 노드는 기다리지 못해 본문이 실패로 끝난다',
      async (kind) => {
        armGraphs(h, { [workflowId]: boxed(kind, graphNode('w', 'buttons')) });

        await expect(
          service.executeBackgroundSubgraph(job('src')),
        ).rejects.toThrow(/is not supported/);

        expectParentUntouched();
        expect(closedRows()).toEqual([]);
        expect(nodeEvents(NodeEventType.NODE_SKIPPED, 'w')).toEqual([]);
      },
    );

    // 폼은 실행 전에, 버튼은 실행해 보고 나서 막힌다. 두 자리 모두 본문을 조용히 끝내는 규칙보다 먼저다.
    it.each([
      ['foreach', 'form'],
      ['foreach', 'buttons'],
      ['parallel', 'form'],
      ['parallel', 'buttons'],
    ] as const)(
      '%s 에서 부른 서브 워크플로우의 대기 노드(%s)는 기다리지 못해 본문이 실패로 끝난다',
      async (kind, type) => {
        armGraphs(h, {
          [workflowId]: boxed(kind, call('call', SUB_WF)),
          [SUB_WF]: chain(SUB_WF, graphNode('w', type)),
        });

        await expect(
          service.executeBackgroundSubgraph(job('src')),
        ).rejects.toThrow();

        expectParentUntouched();
        expect(closedRows()).toEqual([]);
        expect(nodeEvents(NodeEventType.NODE_FAILED, 'w')).toEqual([
          expect.objectContaining({
            error: expect.stringMatching(/INVALID_CHILD/),
          }),
        ]);
        expect(nodeEvents(NodeEventType.NODE_FAILED, 'call')).toHaveLength(1);
      },
    );
  });

  // 본문 노드도 컨테이너에 속하지만 컨테이너의 금지 규칙은 컨테이너가 직접 돌리는 노드에만 걸린다.
  it.each(['form', 'buttons'] as const)(
    '컨테이너 안에 둔 Background 의 본문에서 기다리면(%s) 본문을 에러 없이 끝낸다',
    async (type) => {
      const inBox = { containerId: 'box' };
      armGraphs(h, {
        [workflowId]: {
          nodes: [
            graphNode('box', 'foreach'),
            graphNode('bg', 'background', {}, inBox),
            graphNode('w', type, {}, inBox),
            graphNode('next', 'after', {}, inBox),
          ],
          edges: [
            graphEdge('box', 'body', 'bg'),
            graphEdge('bg', 'main', 'box', { targetPort: 'emit' }),
            graphEdge('bg', 'background', 'w'),
            graphEdge('w', 'out', 'next'),
          ],
        },
      });
      armParent(ExecutionStatus.RUNNING);

      await expect(
        service.executeBackgroundSubgraph({
          ...job('w'),
          containerScopeId: 'box',
        }),
      ).resolves.toBeUndefined();

      expectParentUntouched();
      expect(after).not.toHaveBeenCalled();
      expectClosedAsSkipped(['w'], 'w');
    },
  );

  it('본문의 동기 Workflow 노드가 서브 워크플로우를 돌리고 결과를 다음 노드에 넘긴다', async () => {
    const subBody = register('sub_body', () =>
      Promise.resolve(mockOutput({ answer: 42 })),
    );
    armGraphs(h, {
      [workflowId]: {
        nodes: [
          graphNode('call', 'workflow', { workflowId: SUB_WF, mode: 'sync' }),
          graphNode('next', 'after'),
        ],
        edges: [graphEdge('call', 'out', 'next')],
      },
      [SUB_WF]: {
        nodes: [
          graphNode(
            'trig',
            'manual_trigger',
            {},
            { category: NodeCategory.TRIGGER, workflowId: SUB_WF },
          ),
          graphNode('inner', 'sub_body', {}, { workflowId: SUB_WF }),
        ],
        edges: [graphEdge('trig', 'out', 'inner')],
      },
    });
    armParent(ExecutionStatus.RUNNING);

    await service.executeBackgroundSubgraph(job('call'));

    expect(nodeEvents(NodeEventType.NODE_FAILED, 'call')).toEqual([]);
    expect(subBody).toHaveBeenCalledTimes(1);
    expect(after).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(after.mock.calls[0][0])).toContain('42');
  });

  describe('큐에 넣은 작업을 그대로 돌린 본문', () => {
    let add: jest.Mock;
    /** BullMQ 처럼 JSON 을 거친 작업. */
    const queued = (): BackgroundExecutionJob[] =>
      add.mock.calls.map(
        (c: unknown[]) =>
          JSON.parse(JSON.stringify(c[1])) as BackgroundExecutionJob,
      );
    const settle = async (): Promise<void> => {
      for (let i = 0; i < 20; i++) await flushPromises();
    };
    const start = async (
      input: Record<string, unknown> = {},
    ): Promise<BackgroundExecutionJob> => {
      await service.execute(workflowId, input, { workspaceId: 'ws-1' });
      await settle();
      expect(add).toHaveBeenCalledTimes(1);
      armParent(ExecutionStatus.RUNNING);
      return queued()[0];
    };
    /** 트리거 → Background, `background` 포트 뒤에 본문 노드 하나. */
    const bg = (wf: string, body: Partial<Node>): Graph => ({
      nodes: [
        trigger(wf),
        graphNode('bg', 'background', { maxDurationMs: 0 }, { workflowId: wf }),
        { ...body, workflowId: wf },
      ],
      edges: [
        graphEdge(`trig-${wf}`, 'out', 'bg'),
        graphEdge('bg', 'background', body.id as string),
      ],
    });

    beforeEach(() => {
      handlerRegistry.register('background', new BackgroundHandler(), {
        kind: 'background',
      });
      add = (service as unknown as { backgroundQueue: { add: jest.Mock } })
        .backgroundQueue.add;
      add.mockClear();
    });

    it('맨 바깥 Background 의 작업에는 깊이와 본문 워크플로우를 싣지 않는다', async () => {
      armGraphs(h, {
        [workflowId]: bg(workflowId, graphNode('body', 'after')),
      });

      const first = await start();
      expect(first).not.toHaveProperty('recursionDepth');
      expect(first).not.toHaveProperty('bodyWorkflowId');

      await service.executeBackgroundSubgraph(first);
      expect(after).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['한 겹', 1],
      ['두 겹', 2],
    ])(
      '동기로 부른 서브 워크플로우(%s) 안 Background 의 본문이 돌고 그 깊이를 이어받는다',
      async (_name, depth) => {
        armGraphs(h, {
          [workflowId]: chain(
            workflowId,
            call('call', depth === 1 ? SUB_WF : MID_WF),
          ),
          [MID_WF]: chain(MID_WF, call('mid-call', SUB_WF)),
          [SUB_WF]: bg(SUB_WF, graphNode('body', 'after')),
        });

        const first = await start();
        // 실패 알림은 맨 바깥 워크플로우를 가리켜야 하므로 `workflowId` 는 그대로다.
        expect(first).toMatchObject({
          workflowId,
          bodyWorkflowId: SUB_WF,
          recursionDepth: depth,
        });
        expect(after).not.toHaveBeenCalled();
        // 메인과 본문이 같은 서브 워크플로우를 부르면 같은 Background 노드의 행이 둘이다. 자기 호출의 행을 고른다.
        expect(h.mockNodeExecutionRepo.findOne).toHaveBeenCalledWith(
          latestRowInCall(executionId, first.parentNodeExecutionId.slice(3), {
            parentNodeExecutionId: depth === 1 ? 'ne-call' : 'ne-mid-call',
          }),
        );

        await service.executeBackgroundSubgraph(first);
        expect(after).toHaveBeenCalledTimes(1);
        const context = after.mock.calls[0][2] as { recursionDepth: number };
        expect(context.recursionDepth).toBe(depth);
      },
    );

    it('컨테이너 본문에 놓인 서브 워크플로우 안 Background 의 본문도 돈다', async () => {
      handlerRegistry.register('foreach', new ForEachHandler(), {
        kind: 'container',
      });
      register('items', () => Promise.resolve(mockOutput({ items: [1] })));
      const inBox = { containerId: 'box', workflowId: SUB_WF };
      armGraphs(h, {
        [workflowId]: chain(workflowId, call('call', SUB_WF)),
        [SUB_WF]: {
          nodes: [
            trigger(SUB_WF),
            graphNode('src', 'items', {}, { workflowId: SUB_WF }),
            graphNode(
              'box',
              'foreach',
              { arrayField: 'items' },
              { workflowId: SUB_WF },
            ),
            graphNode('bg', 'background', { maxDurationMs: 0 }, inBox),
            graphNode('body', 'after', {}, inBox),
          ],
          edges: [
            graphEdge(`trig-${SUB_WF}`, 'out', 'src'),
            graphEdge('src', 'out', 'box'),
            graphEdge('box', 'body', 'bg'),
            graphEdge('bg', 'main', 'box', { targetPort: 'emit' }),
            graphEdge('bg', 'background', 'body'),
          ],
        },
      });

      const first = await start();
      expect(first).toMatchObject({
        bodyWorkflowId: SUB_WF,
        containerScopeId: 'box',
      });
      // 진입 노드는 컨테이너 단계의 그래프에 있다. 맨 위 단계만 보면 없다고 잘못 경고한다.
      const warn = jest.spyOn(service['logger'], 'warn');
      await service.executeBackgroundSubgraph(first);
      expect(after).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalledWith(
        expect.stringContaining('body entry node'),
      );
    });

    // 이어받지 않으면 본문마다 0 부터 다시 세어 새 작업을 끝없이 만든다.
    it.each(['sync', 'async'])(
      '본문이 자기 워크플로우를 %s 로 부르면 재귀 한도에서 멈춘다',
      async (mode) => {
        // 하네스의 `create` 는 고정된 행을 돌려준다. 비동기 자식 실행의 깊이가 행에 남도록 받은 값을 얹는다.
        const create = h.mockExecutionRepo.create.getMockImplementation();
        h.mockExecutionRepo.create.mockImplementation((row: object) => ({
          ...create?.(row),
          ...row,
        }));
        armGraphs(h, {
          [workflowId]: bg(workflowId, call('self', workflowId, { mode })),
        });
        await start();

        const outcomes: string[] = [];
        while (
          queued().length > outcomes.length &&
          outcomes.length <= SUB_WORKFLOW_MAX_RECURSION_DEPTH + 3
        ) {
          const next = queued()[outcomes.length];
          outcomes.push(
            await service.executeBackgroundSubgraph(next).then(
              () => 'ok',
              (err: Error) => err.message,
            ),
          );
          await settle();
        }

        expect(queued().map((j) => j.recursionDepth ?? 0)).toEqual(
          Array.from(
            { length: SUB_WORKFLOW_MAX_RECURSION_DEPTH + 1 },
            (_, i) => i,
          ),
        );
        expect(outcomes.slice(0, -1).every((o) => o === 'ok')).toBe(true);
        expect(outcomes.at(-1)).toMatch(/Maximum recursion depth exceeded/);
      },
    );

    it('서브 워크플로우 안 Background 의 본문 노드에는 바깥 실행의 고객 식별이 보이지 않는다', async () => {
      const identity = {
        userId: 'member-1',
        verified: true,
        method: 'hmac',
        source: { service: 'cafe24', mallId: 'shop1' },
      };
      const sop = register('sop_agent', () => Promise.resolve(mockOutput({})));
      armGraphs(h, {
        [workflowId]: chain(workflowId, call('call', SUB_WF)),
        [SUB_WF]: bg(
          SUB_WF,
          graphNode(
            'body',
            'sop_agent',
            { note: 'member={{ $trigger.identity?.userId }}' },
            { category: NodeCategory.AI },
          ),
        ),
      });

      const first = await start({
        __triggerSource: 'webhook',
        body: { message: 'hi' },
        identity,
      });
      await service.executeBackgroundSubgraph(first);

      expect(sop).toHaveBeenCalledTimes(1);
      const [input, config, context] = sop.mock.calls[0] as [
        unknown,
        Record<string, unknown>,
        Record<string, unknown>,
      ];
      expect(config).toHaveProperty('note');
      expect(JSON.stringify([input, config])).not.toContain(identity.userId);
      expect(context.triggerData).toBeUndefined();
      expect(context.principal ?? null).toBeNull();
      expect(context.identity ?? null).toBeNull();
    });

    it.each([
      ['워크플로우에 노드가 없을 때', []],
      ['다른 노드만 있을 때', [graphNode('other', 'after')]],
    ])(
      '본문 진입 노드를 찾지 못하면(%s) 경고를 남기고 에러 없이 끝난다',
      async (_name, nodes) => {
        const warn = jest.spyOn(service['logger'], 'warn');
        armGraphs(h, { [workflowId]: { nodes, edges: [] } });
        armParent(ExecutionStatus.RUNNING);

        await service.executeBackgroundSubgraph(job('gone'));

        expect(after).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
          expect.stringMatching(/body entry node.*gone/),
        );
      },
    );

    it('진입 노드가 있으면 그 경고를 남기지 않는다', async () => {
      const warn = jest.spyOn(service['logger'], 'warn');
      armGraphs(h, {
        [workflowId]: { nodes: [graphNode('body', 'after')], edges: [] },
      });
      armParent(ExecutionStatus.RUNNING);

      await service.executeBackgroundSubgraph(job('body'));

      expect(after).toHaveBeenCalledTimes(1);
      expect(warn).not.toHaveBeenCalledWith(
        expect.stringContaining('body entry node'),
      );
    });
  });
});
