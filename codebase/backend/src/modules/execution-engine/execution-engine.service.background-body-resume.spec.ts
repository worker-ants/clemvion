import { FindOperator } from 'typeorm';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import { ExecutionStatus } from '../executions/entities/execution.entity';
import { ExecutionEventType } from '../websocket/websocket-events.types';
import { CALL_STACK_SCHEMA_VERSION } from '../../shared/execution-resume/resume-call-stack.types';
import { WorkflowHandler } from '../../nodes/flow/workflow/workflow.handler';
import { mockOutput } from './__test__/mock-output';
import {
  type Graph,
  armGraphs,
  registerHandler,
} from './__test-utils__/engine-spec-helpers';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import {
  type EngineServiceHarness,
  createEngineServiceHarness,
  executionId,
  workflowId,
} from './__test-utils__/engine-service-harness';

/**
 * 메인이 입력을 기다리는 동안 Background 본문이 같은 `executionId` 로 행을 남긴 뒤 메인을 재개한다.
 * 본문의 결과는 메인에 돌려주지 않는다(`CLE-NODE-BACKGROUND` 「격리 계약」).
 */
describe('Background 본문이 행을 남긴 뒤 메인을 재개한다', () => {
  const SUB_WF = 'sub-wf';

  let h: EngineServiceHarness;
  let rows: NodeExecution[];
  /** 재개한 뒤 핸들러가 불린 노드. */
  let ran: string[];

  const row = (
    id: string,
    nodeId: string,
    over: Partial<NodeExecution> & { port?: string } = {},
  ): void => {
    const { port, ...rest } = over;
    rows.push({
      id,
      executionId,
      nodeId,
      parentNodeExecutionId: null,
      status: NodeExecutionStatus.COMPLETED,
      // 뒤에 넣은 행이 더 늦다.
      startedAt: new Date(Date.UTC(2026, 0, 1) + rows.length * 1000),
      outputData: {
        config: {},
        output: { by: id },
        ...(port ? { port } : {}),
      },
      ...rest,
    } as unknown as NodeExecution);
  };
  const waitingRow = (
    id: string,
    nodeId: string,
    over: Partial<NodeExecution> = {},
  ): void =>
    row(id, nodeId, {
      status: NodeExecutionStatus.WAITING_FOR_INPUT,
      outputData: {
        config: {},
        output: {},
        status: 'waiting_for_input',
        meta: { interactionType: 'form' },
      },
      ...over,
    });
  const rowOf = (id: string): NodeExecution =>
    rows.find((r) => r.id === id) as NodeExecution;

  /** 조회 조건을 `rows` 에 그대로 적용한다. 값 하나 · `In` · `IsNull` 을 읽는다. */
  const armRows = (): void => {
    const matches = (value: unknown, condition: unknown): boolean => {
      if (!(condition instanceof FindOperator)) return value === condition;
      if (condition.type === 'isNull') return value === null;
      if (condition.type === 'in')
        return (condition.value as unknown[]).includes(value);
      throw new Error(`처리하지 않는 조건: ${condition.type}`);
    };
    const select = (where: Record<string, unknown>): NodeExecution[] =>
      rows
        .filter((r) =>
          Object.entries(where).every(([key, condition]) =>
            matches(r[key as keyof NodeExecution], condition),
          ),
        )
        .sort((a, b) => b.startedAt.getTime() - a.startedAt.getTime());
    type Query = { where: Record<string, unknown> };
    h.mockNodeExecutionRepo.find.mockImplementation(({ where }: Query) =>
      Promise.resolve(select(where)),
    );
    h.mockNodeExecutionRepo.findOne.mockImplementation(({ where }: Query) =>
      Promise.resolve(select(where)[0] ?? null),
    );
    h.mockNodeExecutionRepo.findOneBy = jest.fn(
      (where: Record<string, unknown>) =>
        Promise.resolve(select(where)[0] ?? null),
    );
    h.mockExecutionNodeLogRepo.find.mockResolvedValue(
      rows
        .filter((r) => r.status === NodeExecutionStatus.COMPLETED)
        .map((r, i) => ({ id: i, nodeId: r.nodeId })),
    );
  };

  const armNodes = (graphs: Record<string, Graph>): void => {
    armGraphs(h, graphs);
    const nodes = Object.values(graphs).flatMap((g) => g.nodes);
    h.mockNodeRepo.findOneBy.mockImplementation(({ id }: { id: string }) =>
      Promise.resolve(nodes.find((n) => n.id === id) ?? null),
    );
    h.mockNodeRepo.find.mockImplementation(
      ({ where }: { where: { id: FindOperator<string>; type: string } }) =>
        Promise.resolve(
          nodes.filter(
            (n) =>
              (where.id.value as unknown as string[]).includes(
                n.id as string,
              ) && n.type === where.type,
          ),
        ),
    );
  };

  /** 메인이 `waitingId` 행에서 기다리는 실행을 재개한다. */
  const resume = async (
    waitingId: string,
    payload: unknown = { type: 'form_submitted', formData: { ok: true } },
    resumeCallStack: unknown = null,
  ): Promise<void> => {
    armRows();
    h.dbExecutionStatus = ExecutionStatus.WAITING_FOR_INPUT;
    h.mockExecutionRepo.findOneBy.mockImplementation(() =>
      Promise.resolve({
        id: executionId,
        workflowId,
        status: h.dbExecutionStatus,
        startedAt: new Date(),
        recursionDepth: 0,
        inputData: {},
        resumeCallStack,
      }),
    );
    await h.service.applyContinuation(executionId, waitingId, payload);
    expect(
      h.mockWebsocketService.emitExecutionEvent.mock.calls.map(
        (c: unknown[]) => c[1],
      ),
    ).toContain(ExecutionEventType.EXECUTION_COMPLETED);
  };

  const trigger = (id: string, wf: string): Partial<Node> =>
    graphNode(
      id,
      'manual_trigger',
      {},
      { category: NodeCategory.TRIGGER, workflowId: wf },
    );
  const call = (id: string): Partial<Node> =>
    graphNode(id, 'workflow', { workflowId: SUB_WF, mode: 'sync' });
  const inSub = (id: string, type: string): Partial<Node> =>
    graphNode(id, type, {}, { workflowId: SUB_WF });

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    rows = [];
    ran = [];
    for (const type of ['manual_trigger', 'background', 'route', 'step']) {
      registerHandler(h.handlerRegistry, type, (_input, _config, context) => {
        ran.push(context.nodeId as string);
        return Promise.resolve(mockOutput({}));
      });
    }
    h.handlerRegistry.register('workflow', new WorkflowHandler(h.service));
    const rerun = () =>
      Promise.reject(new Error('재개한 대기 노드는 다시 실행하지 않는다'));
    registerHandler(h.handlerRegistry, 'form', rerun, {
      kind: 'blocking',
      interaction: 'form',
    });
    registerHandler(h.handlerRegistry, 'buttons', rerun);
  });

  it('메인 워크플로우의 본문이 지나간 노드를 메인이 다시 실행하지 않는다', async () => {
    armNodes({
      [workflowId]: {
        nodes: [
          trigger('t', workflowId),
          graphNode('bg', 'background'),
          graphNode('wait', 'form'),
          graphNode('after', 'step'),
          ...['b1', 'b2', 'b3'].map((id) => graphNode(id, 'step')),
        ],
        edges: [
          graphEdge('t', 'out', 'bg'),
          graphEdge('bg', 'main', 'wait'),
          graphEdge('wait', 'out', 'after'),
          graphEdge('bg', 'background', 'b1'),
          graphEdge('b1', 'out', 'b2'),
          graphEdge('b2', 'out', 'b3'),
        ],
      },
    });
    row('row-t', 't');
    row('row-bg', 'bg', { port: 'main' });
    waitingRow('row-wait', 'wait');
    for (const id of ['b1', 'b2', 'b3']) {
      row(`row-${id}`, id, { parentNodeExecutionId: 'row-bg' });
    }

    await resume('row-wait');

    expect(ran).toEqual(['after']);
  });

  describe('메인과 본문이 같은 서브 워크플로우를 부른다', () => {
    const callStack = {
      version: CALL_STACK_SCHEMA_VERSION,
      frames: [
        { workflowId: SUB_WF, invokerNodeId: 'call-main', recursionDepth: 1 },
      ],
    };

    let waitNode: Partial<Node>;

    beforeEach(() => {
      waitNode = inSub('wait', 'form');
      armNodes({
        [workflowId]: {
          nodes: [
            trigger('t', workflowId),
            graphNode('bg', 'background'),
            call('call-main'),
            call('call-body'),
          ],
          edges: [
            graphEdge('t', 'out', 'bg'),
            graphEdge('bg', 'main', 'call-main'),
            graphEdge('bg', 'background', 'call-body'),
          ],
        },
        [SUB_WF]: {
          nodes: [
            trigger('st', SUB_WF),
            inSub('route', 'route'),
            waitNode,
            inSub('after', 'step'),
            inSub('o1', 'step'),
            inSub('o2', 'step'),
          ],
          edges: [
            graphEdge('st', 'out', 'route'),
            graphEdge('route', 'ask', 'wait'),
            graphEdge('wait', 'out', 'after'),
            graphEdge('wait', 'b1', 'after'),
            graphEdge('route', 'other', 'o1'),
            graphEdge('o1', 'out', 'o2'),
          ],
        },
      });
      row('row-t', 't');
      row('row-bg', 'bg', { port: 'main' });
      row('row-call-main', 'call-main', {
        status: NodeExecutionStatus.RUNNING,
      });
      const inMain = { parentNodeExecutionId: 'row-call-main' };
      row('row-st', 'st', inMain);
      row('row-route', 'route', { ...inMain, port: 'ask' });
      waitingRow('row-wait', 'wait', inMain);
    });

    it('본문이 다른 갈래로 간 노드를 메인이 이어서 실행하지 않는다', async () => {
      row('row-call-body', 'call-body', { parentNodeExecutionId: 'row-bg' });
      const inBody = { parentNodeExecutionId: 'row-call-body' };
      row('body-st', 'st', inBody);
      row('body-route', 'route', { ...inBody, port: 'other' });
      row('body-o1', 'o1', inBody);
      row('body-o2', 'o2', inBody);

      await resume('row-wait', undefined, callStack);

      expect(ran).toEqual(['after']);
    });

    it.each([
      [
        '폼',
        'form',
        { interactionType: 'form' },
        { type: 'form_submitted', formData: { ok: true } },
      ],
      [
        '버튼',
        'buttons',
        { interactionType: 'buttons' },
        { type: 'button_click', buttonId: 'b1' },
      ],
    ])(
      '본문이 같은 %s에서 끝난 더 늦은 행을 두고 메인의 대기 행을 닫는다',
      async (_name, type, meta, payload) => {
        waitNode.type = type;
        const closed = {
          status: NodeExecutionStatus.SKIPPED,
          error: { code: 'BACKGROUND_BODY_INPUT_WAIT', message: '본문 끝' },
        };
        rowOf('row-wait').outputData = {
          config: {
            buttonConfig: {
              buttons: [{ id: 'b1', type: 'port', label: '예' }],
            },
          },
          output: {},
          status: 'waiting_for_input',
          meta,
        };
        row('row-call-body', 'call-body', {
          ...closed,
          parentNodeExecutionId: 'row-bg',
        });
        const inBody = { parentNodeExecutionId: 'row-call-body' };
        row('body-st', 'st', inBody);
        row('body-route', 'route', { ...inBody, port: 'ask' });
        row('body-wait', 'wait', { ...closed, ...inBody });

        await resume('row-wait', payload, callStack);

        expect(rowOf('row-wait').status).toBe(NodeExecutionStatus.COMPLETED);
        expect(rowOf('body-wait')).toMatchObject(closed);
        expect(ran).toEqual(['after']);
      },
    );
  });
});
