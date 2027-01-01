import { RetryTurnService } from './retry-turn.service';
import {
  Execution,
  ExecutionStatus,
} from '../executions/entities/execution.entity';
import type { ResumeCallStack } from '../../shared/execution-resume/resume-call-stack.types';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import { Edge } from '../edges/entities/edge.entity';
import { NodeHandler } from '../../nodes/core/node-handler.interface';
import { WorkflowHandler } from '../../nodes/flow/workflow/workflow.handler';
import { CALL_STACK_SCHEMA_VERSION } from '../../shared/execution-resume/resume-call-stack.types';
import {
  SOP_RUNNER_STATE_VERSION,
  createInitialSopRunnerState,
} from '../sop/runner';
import { ExecutionCancelledError } from './workflow-errors';
import { mockOutput } from './__test__/mock-output';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import { makeUpdateQb } from './__test-utils__/update-query-builder.mock';
import {
  type EngineServiceHarness,
  createEngineServiceHarness,
  executionId,
  flushPromises,
} from './__test-utils__/engine-service-harness';

/**
 * 서브 워크플로우 안의 노드에서 마지막 턴을 재시도한다(CLE-T-AMTCYH 1번).
 *
 * 재시도한 노드가 끝나면 그 서브 워크플로우의 나머지 노드가 돌고, 결과가 호출 노드로 올라가 바깥 워크플로우가 이어진다.
 * 호출 노드마다 새 행을 만들고 옛 `failed` 행은 그대로 둔다.
 *
 * `RetryTurnService` 와 진짜 엔진을 함께 돌린다. 노드 실행 행과 실행 행은 이 파일의 표가 대신한다.
 */
describe('마지막 턴 재시도 — 서브 워크플로우 안의 노드', () => {
  const TOP_WF = 'top-wf';
  const MID_WF = 'mid-wf';
  const SUB_WF = 'sub-wf';
  const SPAWNED = 'ne-ai-new';

  type Graph = { nodes: Partial<Node>[]; edges: Partial<Edge>[] };

  let h: EngineServiceHarness;
  let retryTurnService: RetryTurnService;

  /** 실행한 leaf 노드 ID(돈 순서). */
  let ran: string[];
  /** 노드 실행 행 표. 엔진이 받아 가는 객체를 그대로 두어 상태를 여기서 읽는다. */
  let rows: Map<string, Partial<NodeExecution>>;
  let rowUpdates: Array<{
    set: Record<string, unknown>;
    where: Record<string, unknown>;
  }>;
  /** 실행 행에 저장된 값. 상태는 하네스의 `dbExecutionStatus` 다. */
  let executionRow: Partial<Execution>;

  const inWorkflow = (
    wf: string,
    nodes: Partial<Node>[],
    edges: Partial<Edge>[],
  ): Graph => ({
    nodes: nodes.map((n) => ({ ...n, workflowId: wf })),
    edges: edges.map((e) => ({ ...e, workflowId: wf })),
  });

  const trigger = (id: string) =>
    graphNode(id, 'manual_trigger', {}, { category: NodeCategory.TRIGGER });
  const workflowCall = (id: string, target: string, timeout?: number) =>
    graphNode(id, 'workflow', {
      workflowId: target,
      mode: 'sync',
      ...(timeout === undefined ? {} : { timeout }),
    });
  /** 시간 한도를 정하지 않은 호출의 프레임에 남는 값. 한도는 기본값(300초)이다. */
  const defaultLimit = {
    timeoutMs: 300_000,
    activeRunningMs: expect.any(Number) as number,
  };
  const agent = (id = 'ai') =>
    graphNode(
      id,
      'ai_agent',
      { mode: 'multi_turn', llmConfigId: 'cfg-1', maxTurns: 20 },
      { category: NodeCategory.AI },
    );

  // sub-trig → ai → sub-after
  const subGraph = (
    after: 'f_leaf' | 'f_boom' = 'f_leaf',
    agentNode = agent(),
  ) =>
    inWorkflow(
      SUB_WF,
      [trigger('sub-trig'), agentNode, graphNode('sub-after', after)],
      [
        graphEdge('sub-trig', 'out', 'ai'),
        graphEdge('ai', 'user_ended', 'sub-after'),
      ],
    );
  // mid-trig → wf-mid(SUB_WF 호출) → mid-after. wf-mid 에는 에러 연결선이 없다.
  const midGraph = (after: 'f_leaf' | 'f_wait' = 'f_leaf') =>
    inWorkflow(
      MID_WF,
      [
        trigger('mid-trig'),
        workflowCall('wf-mid', SUB_WF),
        graphNode('mid-after', after),
      ],
      [
        graphEdge('mid-trig', 'out', 'wf-mid'),
        graphEdge('wf-mid', 'out', 'mid-after'),
      ],
    );
  // top-trig → wf-top ─out→ top-ok
  //                   └error→ top-err (errorEdge 일 때만)
  const topGraph = (
    target: string,
    {
      errorEdge = false,
      extra = [] as Partial<Node>[],
      timeout = undefined as number | undefined,
    } = {},
  ) =>
    inWorkflow(
      TOP_WF,
      [
        trigger('top-trig'),
        workflowCall('wf-top', target, timeout),
        graphNode('top-ok', 'f_leaf'),
        graphNode('top-err', 'f_leaf'),
        ...extra,
      ],
      [
        graphEdge('top-trig', 'out', 'wf-top'),
        graphEdge('wf-top', 'out', 'top-ok'),
        ...(errorEdge ? [graphEdge('wf-top', 'error', 'top-err')] : []),
      ],
    );

  const armGraphs = (...graphs: Graph[]) => {
    const nodes = graphs.flatMap((g) => g.nodes);
    const edges = graphs.flatMap((g) => g.edges);
    h.mockNodeRepo.findBy.mockImplementation(
      ({ workflowId: wf }: { workflowId: string }) =>
        Promise.resolve(nodes.filter((n) => n.workflowId === wf)),
    );
    h.mockEdgeRepo.findBy.mockImplementation(
      ({ workflowId: wf }: { workflowId: string }) =>
        Promise.resolve(edges.filter((e) => e.workflowId === wf)),
    );
    h.mockNodeRepo.findOneBy.mockImplementation(({ id }: { id: string }) =>
      Promise.resolve(nodes.find((n) => n.id === id) ?? null),
    );
  };

  const addRow = (
    id: string,
    nodeId: string,
    status: NodeExecutionStatus,
    parentNodeExecutionId: string | null,
    inputData: Record<string, unknown> = {},
  ) => {
    const row: Partial<NodeExecution> = {
      id,
      executionId,
      nodeId,
      status,
      parentNodeExecutionId,
      inputData,
      startedAt: new Date(Date.now() - 60_000),
    };
    rows.set(id, row);
    return row;
  };

  /** 실패한 턴이 저장하는 다시 시도할 상태. */
  const savedRetryState = () => ({
    messages: [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'first' },
      { role: 'assistant', content: 'ack' },
    ],
    turnCount: 1,
    totalInputTokens: 10,
    totalOutputTokens: 5,
    toolCalls: 0,
    model: 'test-model',
    expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
  });

  /** 재시도 명령이 만든 새 행. 부모는 옛 행에서 옮긴 값이다. */
  const addSpawnedRow = (
    parentNodeExecutionId: string | null,
    retryState: Record<string, unknown> = {},
  ) =>
    addRow(SPAWNED, 'ai', NodeExecutionStatus.RUNNING, parentNodeExecutionId, {
      _retryState: {
        ...savedRetryState(),
        lastUserMessage: 'please retry me',
        lastUserMessageSource: 'ai_message',
        ...retryState,
      },
    });

  /** 한 단계 중첩의 실패 기록과 새 행. wf-top 이 부른 SUB_WF 안에서 ai 가 실패했다. */
  const seedOneLevel = () => {
    const oldTop = addRow(
      'ne-top-old',
      'wf-top',
      NodeExecutionStatus.FAILED,
      null,
      { q: 'top-input' },
    );
    addRow('ne-ai-old', 'ai', NodeExecutionStatus.FAILED, 'ne-top-old');
    const spawned = addSpawnedRow('ne-top-old');
    return { oldTop, spawned };
  };

  /** 두 단계 중첩의 실패 기록과 새 행. wf-top → wf-mid → ai. */
  const seedTwoLevels = () => {
    addRow('ne-top-old', 'wf-top', NodeExecutionStatus.FAILED, null);
    addRow('ne-mid-old', 'wf-mid', NodeExecutionStatus.FAILED, 'ne-top-old');
    return { spawned: addSpawnedRow('ne-mid-old') };
  };

  /** 재시도가 만든 호출 노드의 새 행. */
  const newRowsOf = (nodeId: string) =>
    [...rows.values()].filter(
      (r) => r.nodeId === nodeId && !String(r.id).endsWith('-old'),
    );
  const runningRows = () =>
    [...rows.values()].filter((r) => r.status === NodeExecutionStatus.RUNNING);

  const nodeEvents = (type: string) =>
    h.mockWebsocketService.emitNodeEvent.mock.calls
      .filter((c: unknown[]) => c[2] === `execution.node.${type}`)
      .map((c: unknown[]) => c[3] as Record<string, unknown>);
  const executionEvents = () =>
    h.mockWebsocketService.emitExecutionEvent.mock.calls.map(
      (c: unknown[]) => c[1],
    );

  const executionPayloads = (type: string) =>
    h.mockWebsocketService.emitExecutionEvent.mock.calls
      .filter((c: unknown[]) => c[1] === type)
      .map((c: unknown[]) => c[2] as Record<string, unknown>);

  const registerAgent = (turn: () => unknown, type = 'ai_agent') => {
    const handler = {
      validate: () => ({ valid: true, errors: [] }),
      execute: jest.fn(),
      processMultiTurnMessage: jest.fn(async () => turn()),
      // 턴이 던지면 엔진이 이 출력으로 노드를 `failed` 로 마감한다. AI 에이전트처럼 다시 시도할 상태를 싣는다.
      endMultiTurnConversation: jest.fn(
        (
          _state: unknown,
          _endReason: string,
          _error: unknown,
          lastUserMessage: string,
          lastUserMessageSource: string,
        ) => ({
          config: { mode: 'multi_turn' },
          output: {
            error: {
              code: 'LLM_RATE_LIMIT',
              message: '429',
              details: { retryable: true },
            },
          },
          meta: { interactionType: 'ai_conversation', model: 'test-model' },
          port: 'error',
          status: 'ended',
          _retryState: {
            ...savedRetryState(),
            lastUserMessage,
            lastUserMessageSource,
          },
        }),
      ),
    } as unknown as NodeHandler & {
      execute: jest.Mock;
      processMultiTurnMessage: jest.Mock;
    };
    h.handlerRegistry.register(type, handler);
    return handler;
  };

  const turnMessages = [
    { role: 'user', content: 'please retry me' },
    { role: 'assistant', content: 'retried OK' },
  ];
  const endedTurn = () => ({
    config: { mode: 'multi_turn' },
    output: {
      result: {
        messages: turnMessages,
        message: 'retried OK',
        turnCount: 2,
        endReason: 'user_ended',
      },
    },
    meta: { interactionType: 'ai_conversation', model: 'test-model' },
    port: 'user_ended',
    status: 'ended',
  });
  const waitingTurn = () => ({
    config: { mode: 'multi_turn' },
    output: {
      result: { messages: turnMessages, message: 'retried OK', turnCount: 2 },
    },
    meta: { interactionType: 'ai_conversation', model: 'test-model' },
    status: 'waiting_for_input',
    _resumeState: {
      messages: turnMessages,
      turnCount: 2,
      totalInputTokens: 20,
      totalOutputTokens: 10,
      toolCalls: 0,
      model: 'test-model',
    },
  });
  const failedTurn = () => {
    throw Object.assign(new Error('429'), { status: 429 });
  };

  const retry = async () => {
    await retryTurnService.applyRetryLastTurn(executionId, SPAWNED);
    await flushPromises();
  };

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    ({ retryTurnService } = h);
    ran = [];
    rows = new Map();
    rowUpdates = [];

    const register = (type: string, execute: NodeHandler['execute']) =>
      h.handlerRegistry.register(type, {
        validate: () => ({ valid: true, errors: [] }),
        execute: jest.fn(execute),
      });
    register('f_leaf', async (_input, _config, context) => {
      ran.push(context.nodeId as string);
      return mockOutput({ ran: context.nodeId });
    });
    register('f_boom', async () => {
      throw new Error('inner node blew up');
    });

    // 실행 행: 실패로 끝난 실행. 상태 전이 UPDATE 는 SQL 의 상태 목록과 지금 상태를 대조한다.
    executionRow = {
      id: executionId,
      workflowId: TOP_WF,
      startedAt: new Date(Date.now() - 120_000),
      finishedAt: new Date(Date.now() - 30_000),
      recursionDepth: 0,
      inputData: { parameters: { from: 'execution' } },
    };
    h.dbExecutionStatus = ExecutionStatus.FAILED;
    h.mockExecutionRepo.findOneBy.mockImplementation(() =>
      Promise.resolve({ ...executionRow, status: h.dbExecutionStatus }),
    );
    h.mockExecutionRepo.save.mockImplementation(
      (entity: Partial<Execution>) => {
        Object.assign(executionRow, entity);
        if (entity.status) h.dbExecutionStatus = entity.status;
        return Promise.resolve(entity);
      },
    );
    h.mockExecutionRepo.query.mockImplementation(
      (sql: string, params: unknown[]) => {
        if (!sql.includes(`'${h.dbExecutionStatus}'`)) {
          return Promise.resolve([]);
        }
        h.dbExecutionStatus = params[1] as ExecutionStatus;
        executionRow.outputData = params[5]
          ? (JSON.parse(params[5] as string) as Record<string, unknown>)
          : undefined;
        executionRow.resumeCallStack = params[6]
          ? (JSON.parse(params[6] as string) as ResumeCallStack)
          : null;
        return Promise.resolve([{ id: executionId }]);
      },
    );

    // 노드 실행 행 표
    let created = 0;
    h.mockNodeExecutionRepo.create.mockImplementation(
      (data: Partial<NodeExecution>) => {
        created += 1;
        return {
          id: `ne-${data.nodeId}-new-${created}`,
          startedAt: new Date(),
          ...data,
        };
      },
    );
    h.mockNodeExecutionRepo.save.mockImplementation(
      (entity: Partial<NodeExecution>) => {
        rows.set(entity.id as string, entity);
        return Promise.resolve(entity);
      },
    );
    h.mockNodeExecutionRepo.findOneBy = jest.fn(({ id }: { id: string }) =>
      Promise.resolve(rows.get(id) ?? null),
    );
    h.mockNodeExecutionRepo.findOne.mockImplementation(
      ({ where }: { where: Partial<NodeExecution> }) =>
        Promise.resolve(
          where.id !== undefined
            ? (rows.get(where.id) ?? null)
            : ([...rows.values()]
                .filter(
                  (r) =>
                    r.nodeId === where.nodeId &&
                    (where.status === undefined || r.status === where.status),
                )
                .at(-1) ?? null),
        ),
    );
    // 조건부 UPDATE: 행 ID 와 상태 조건을 표에 대조하고 적용한다.
    h.mockNodeExecutionRepo.createQueryBuilder.mockImplementation(() => {
      const where: Record<string, unknown> = {};
      let set: Record<string, unknown> = {};
      const collect = (_sql: string, params?: Record<string, unknown>) =>
        Object.assign(where, params);
      return makeUpdateQb({
        set: (values: Record<string, unknown>) => {
          set = values;
        },
        where: collect,
        andWhere: collect,
        execute: jest.fn(() => {
          rowUpdates.push({ set, where });
          const row = rows.get(where.id as string);
          const applies =
            row !== undefined &&
            (where.running === undefined || row.status === where.running);
          if (applies) {
            Object.assign(
              row,
              Object.fromEntries(
                Object.entries(set).filter(([, v]) => typeof v !== 'function'),
              ),
            );
          }
          return Promise.resolve({ affected: applies ? 1 : 0 });
        }),
      });
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('재시도한 턴이 대화를 끝냈다', () => {
    it('서브 워크플로우의 나머지 노드와 바깥 노드를 이어서 돌리고 실행을 완료한다', async () => {
      armGraphs(subGraph(), topGraph(SUB_WF));
      seedOneLevel();
      registerAgent(endedTurn);
      // 이 규칙이 생기기 전에 실패로 끝난 실행에는 마지막 대기의 호출 스택이 남아 있다.
      executionRow.resumeCallStack = {
        version: 1,
        frames: [
          { workflowId: SUB_WF, invokerNodeId: 'wf-top', recursionDepth: 1 },
        ],
      };

      await retry();

      expect(ran).toEqual(['sub-after', 'top-ok']);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.COMPLETED);
      expect(executionRow.resumeCallStack).toBeNull();
      // 실행 결과는 맨 바깥 그래프에서 읽는다.
      expect(executionRow.outputData).toEqual({ ran: 'top-ok' });
      expect(
        executionEvents().filter((e) => e === 'execution.completed'),
      ).toHaveLength(1);
      expect(runningRows()).toEqual([]);
    });

    it('호출 노드의 새 행을 만들어 completed 로 닫고 옛 failed 행은 그대로 둔다', async () => {
      armGraphs(subGraph(), topGraph(SUB_WF));
      const { oldTop, spawned } = seedOneLevel();
      const oldBefore = { ...oldTop };
      registerAgent(endedTurn);

      await retry();

      const [newTop, ...others] = newRowsOf('wf-top');
      expect(others).toEqual([]);
      expect(newTop).toMatchObject({
        executionId,
        status: NodeExecutionStatus.COMPLETED,
        parentNodeExecutionId: null,
        inputData: { q: 'top-input' },
        outputData: expect.objectContaining({
          output: { result: { ran: 'sub-after' } },
        }) as unknown,
      });
      expect(oldTop).toEqual(oldBefore);
      // 재시도한 노드와 그 뒤 노드는 새 호출 노드 행 아래에 묶인다.
      expect(spawned.parentNodeExecutionId).toBe(newTop.id);
      expect(newRowsOf('sub-after')[0].parentNodeExecutionId).toBe(newTop.id);
      expect(newRowsOf('top-ok')[0].parentNodeExecutionId).toBeNull();
      // 그사이 다른 경로가 새 행을 닫았으면 부모를 바꾸지 않는다.
      expect(
        rowUpdates.filter(({ set }) => 'parentNodeExecutionId' in set),
      ).toEqual([
        {
          set: { parentNodeExecutionId: newTop.id },
          where: { id: SPAWNED, running: NodeExecutionStatus.RUNNING },
        },
      ]);
    });

    it('호출 입력을 알 수 없으면 실행이 처음 받은 입력을 대신 넣지 않는다', async () => {
      // 끝난 노드의 기록이 없어 서브 워크플로우가 받은 입력을 되살릴 수 없다. 트리거의 출력도 받는 노드로 확인한다.
      const sub = subGraph();
      sub.edges.push({
        ...graphEdge('sub-trig', 'out', 'sub-after'),
        workflowId: SUB_WF,
      });
      armGraphs(sub, topGraph(SUB_WF));
      seedOneLevel();
      registerAgent(endedTurn);

      await retry();

      expect(executionRow.inputData).not.toEqual({});
      expect(newRowsOf('sub-after')).toEqual([
        expect.objectContaining({
          inputData: expect.objectContaining({ 'sub-trig': {} }) as unknown,
        }),
      ]);
    });

    it('바깥 호출 노드부터 node.started 를 보낸다', async () => {
      armGraphs(subGraph(), midGraph(), topGraph(MID_WF));
      seedTwoLevels();
      registerAgent(endedTurn);

      await retry();

      const [newTop] = newRowsOf('wf-top');
      const [newMid] = newRowsOf('wf-mid');
      expect(nodeEvents('started').slice(0, 3)).toEqual([
        expect.objectContaining({
          nodeExecutionId: newTop.id,
          parentNodeExecutionId: undefined,
          nodeType: 'workflow',
          nodeLabel: 'wf-top',
        }),
        expect.objectContaining({
          nodeExecutionId: newMid.id,
          parentNodeExecutionId: newTop.id,
        }),
        expect.objectContaining({
          nodeExecutionId: SPAWNED,
          parentNodeExecutionId: newMid.id,
        }),
      ]);
    });

    it('두 단계 중첩이면 안쪽부터 차례로 올라간다', async () => {
      armGraphs(subGraph(), midGraph(), topGraph(MID_WF));
      seedTwoLevels();
      registerAgent(endedTurn);

      await retry();

      expect(ran).toEqual(['sub-after', 'mid-after', 'top-ok']);
      expect(newRowsOf('wf-mid')).toEqual([
        expect.objectContaining({
          status: NodeExecutionStatus.COMPLETED,
          parentNodeExecutionId: newRowsOf('wf-top')[0].id,
        }),
      ]);
      expect(newRowsOf('wf-top')).toEqual([
        expect.objectContaining({
          status: NodeExecutionStatus.COMPLETED,
          parentNodeExecutionId: null,
        }),
      ]);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.COMPLETED);
    });

    it('뒤에 온 서브 워크플로우 노드가 실패하면 호출 노드의 에러 포트로 간다', async () => {
      armGraphs(subGraph('f_boom'), topGraph(SUB_WF, { errorEdge: true }));
      seedOneLevel();
      registerAgent(endedTurn);

      await retry();

      expect(ran).toEqual(['top-err']);
      expect(newRowsOf('wf-top')).toEqual([
        expect.objectContaining({ status: NodeExecutionStatus.FAILED }),
      ]);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.COMPLETED);
    });
  });

  describe('재시도한 턴이 다시 기다린다', () => {
    it('호출 스택을 저장하고 새 호출 노드 행을 running 으로 둔다', async () => {
      armGraphs(subGraph(), midGraph(), topGraph(MID_WF));
      const { spawned } = seedTwoLevels();
      registerAgent(waitingTurn);

      await retry();

      expect(ran).toEqual([]);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.WAITING_FOR_INPUT);
      expect(spawned.status).toBe(NodeExecutionStatus.WAITING_FOR_INPUT);
      expect(executionRow.resumeCallStack).toEqual({
        version: CALL_STACK_SCHEMA_VERSION,
        frames: [
          {
            workflowId: MID_WF,
            invokerNodeId: 'wf-top',
            recursionDepth: 1,
            ...defaultLimit,
          },
          {
            workflowId: SUB_WF,
            invokerNodeId: 'wf-mid',
            recursionDepth: 2,
            ...defaultLimit,
          },
        ],
      });
      // 다음 재개는 대기 행의 부모를 따라 이 행들을 찾아 닫는다.
      expect(newRowsOf('wf-top')[0].status).toBe(NodeExecutionStatus.RUNNING);
      expect(newRowsOf('wf-mid')[0].status).toBe(NodeExecutionStatus.RUNNING);
      expect(spawned.parentNodeExecutionId).toBe(newRowsOf('wf-mid')[0].id);
    });

    it('저장한 호출 스택이 처음부터 돌다가 같은 자리에서 대기할 때와 같다', async () => {
      // 재시도는 호출 스택을 노드 실행 행에서 다시 만들고, 처음 실행은 `executeInline` 이 쌓는다. 두 코드가 어긋나면
      // 다음 재개가 다른 자리로 들어간다.
      armGraphs(subGraph(), midGraph(), topGraph(MID_WF));
      seedTwoLevels();
      registerAgent(waitingTurn);
      await retry();
      const afterRetry = executionRow.resumeCallStack;

      executionRow.resumeCallStack = null;
      executionRow.finishedAt = undefined;
      h.dbExecutionStatus = ExecutionStatus.PENDING;
      rows.clear();
      registerAgent(waitingTurn).execute.mockImplementation(() =>
        Promise.resolve(waitingTurn()),
      );
      h.handlerRegistry.register('workflow', new WorkflowHandler(h.service));
      h.handlerRegistry.register('manual_trigger', {
        validate: () => ({ valid: true, errors: [] }),
        execute: () => Promise.resolve(mockOutput({})),
      });
      h.mockExecutionRepo.create.mockImplementation(
        (data: Partial<Execution>) => ({ ...data, id: executionId }),
      );
      // 실행 슬롯을 얻으면 DB 상태가 running 이 된다.
      (
        h.mockExecutionRepo.manager as unknown as { transaction: jest.Mock }
      ).transaction.mockImplementation(
        (cb: (m: { query: jest.Mock }) => unknown) => {
          h.dbExecutionStatus = ExecutionStatus.RUNNING;
          return cb({ query: jest.fn().mockResolvedValue([{ id: 'x' }]) });
        },
      );
      await h.service.execute(TOP_WF, {}, { workspaceId: 'ws-1' });
      for (let i = 0; i < 20; i++) await flushPromises();

      expect(h.dbExecutionStatus).toBe(ExecutionStatus.WAITING_FOR_INPUT);
      expect(afterRetry?.frames).toHaveLength(2);
      // 누적 실행 시간은 실행마다 다르므로 나머지 필드만 대조한다.
      expect(executionRow.resumeCallStack).toEqual({
        ...afterRetry,
        frames: afterRetry?.frames.map((frame) => ({
          ...frame,
          activeRunningMs: expect.any(Number) as number,
        })),
      });
    });

    it('턴이 끝난 뒤 바깥 서브 워크플로우의 노드가 기다리면 거기까지의 호출 노드 행만 닫는다', async () => {
      armGraphs(subGraph(), midGraph('f_wait'), topGraph(MID_WF));
      seedTwoLevels();
      registerAgent(endedTurn);
      h.handlerRegistry.register(
        'f_wait',
        {
          validate: () => ({ valid: true, errors: [] }),
          execute: () =>
            Promise.resolve(
              mockOutput(
                {},
                {
                  status: 'waiting_for_input',
                  meta: { interactionType: 'form' },
                },
              ),
            ),
        },
        { kind: 'blocking', interaction: 'form' },
      );

      await retry();

      expect(ran).toEqual(['sub-after']);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.WAITING_FOR_INPUT);
      // 끝난 호출(wf-mid)은 스택에서 빠지고 행이 닫힌다. 기다리는 노드를 부른 wf-top 은 열려 있다.
      expect(executionRow.resumeCallStack?.frames).toEqual([
        {
          workflowId: MID_WF,
          invokerNodeId: 'wf-top',
          recursionDepth: 1,
          ...defaultLimit,
        },
      ]);
      const [newTop] = newRowsOf('wf-top');
      expect(newTop.status).toBe(NodeExecutionStatus.RUNNING);
      expect(newRowsOf('wf-mid')).toEqual([
        expect.objectContaining({ status: NodeExecutionStatus.COMPLETED }),
      ]);
      expect(newRowsOf('mid-after')).toEqual([
        expect.objectContaining({
          status: NodeExecutionStatus.WAITING_FOR_INPUT,
          parentNodeExecutionId: newTop.id,
        }),
      ]);
    });
  });

  // 재시도는 호출마다 새 시도라 시간 한도를 처음부터 센다(CLE-NODE-SUBWF-TIMEOUT 「마지막 턴 재시도」).
  describe('호출에 시간 한도가 있다 (REQ-SUBWF-012)', () => {
    let skippedMs: number;
    /** 실제로 기다리지 않고 시계만 옮기는 턴. */
    const turnTaking = (ms: number, turn: () => unknown) => () => {
      skippedMs += ms;
      return turn();
    };

    beforeEach(() => {
      const realNow = Date.now.bind(Date);
      skippedMs = 0;
      jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skippedMs);
    });

    it('재시도한 턴이 돈 시간부터 세어 지금 노드 설정의 한도와 함께 저장한다', async () => {
      armGraphs(subGraph(), topGraph(SUB_WF, { timeout: 100 }));
      seedOneLevel();
      registerAgent(turnTaking(4_000, waitingTurn));

      await retry();

      const frame = executionRow.resumeCallStack?.frames[0];
      expect(frame?.timeoutMs).toBe(100_000);
      expect(frame?.activeRunningMs).toBeGreaterThanOrEqual(4_000);
      // 실패한 시도가 돈 시간(실행 행의 시작 · 종료 시각 차이 90초)은 더하지 않는다.
      expect(frame?.activeRunningMs).toBeLessThan(90_000);
    });

    it('재시도한 턴이 한도를 넘기면 호출 노드의 에러 포트로 이어 간다', async () => {
      armGraphs(
        subGraph(),
        topGraph(SUB_WF, { timeout: 100, errorEdge: true }),
      );
      const { spawned } = seedOneLevel();
      registerAgent(turnTaking(100_000, endedTurn));

      await retry();

      expect(spawned.status).toBe(NodeExecutionStatus.COMPLETED);
      expect(ran).toEqual(['top-err']);
      expect(newRowsOf('wf-top')).toEqual([
        expect.objectContaining({
          status: NodeExecutionStatus.FAILED,
          outputData: expect.objectContaining({
            port: 'error',
            output: {
              error: expect.objectContaining({
                code: 'SUB_WORKFLOW_TIMEOUT',
              }) as unknown,
            },
          }) as unknown,
        }),
      ]);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.COMPLETED);
    });
  });

  describe('재시도한 턴이 다시 실패한다', () => {
    it('호출 노드의 에러 포트에 연결선이 있으면 그쪽으로 이어 간다', async () => {
      armGraphs(subGraph(), topGraph(SUB_WF, { errorEdge: true }));
      const { spawned } = seedOneLevel();
      registerAgent(failedTurn);

      await retry();

      expect(ran).toEqual(['top-err']);
      expect(spawned.status).toBe(NodeExecutionStatus.FAILED);
      expect(newRowsOf('wf-top')).toEqual([
        expect.objectContaining({ status: NodeExecutionStatus.FAILED }),
      ]);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.COMPLETED);
      expect(executionEvents()).not.toContain('execution.failed');
    });

    // 이 실패는 에러 포트로 흡수돼 `applyRetryLastTurn` 의 catch 까지 오지 않는다.
    it('턴이 새 행을 마감하지 못하고 던졌으면 새 행을 failed 로 닫고 에러 포트로 이어 간다', async () => {
      armGraphs(subGraph(), topGraph(SUB_WF, { errorEdge: true }));
      const { spawned } = seedOneLevel();
      registerAgent(endedTurn);
      jest
        .spyOn(h.aiTurnOrchestrator, 'processAiResumeTurn')
        .mockRejectedValue(new Error('row not closed'));

      await retry();

      expect(ran).toEqual(['top-err']);
      expect(spawned.status).toBe(NodeExecutionStatus.FAILED);
      expect(runningRows()).toEqual([]);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.COMPLETED);
    });

    it('연결선이 없으면 새 호출 노드 행을 모두 failed 로 닫고 실행을 실패로 끝낸다', async () => {
      armGraphs(subGraph(), midGraph(), topGraph(MID_WF));
      const { spawned } = seedTwoLevels();
      registerAgent(failedTurn);

      await retry();

      expect(ran).toEqual([]);
      expect(spawned.status).toBe(NodeExecutionStatus.FAILED);
      for (const nodeId of ['wf-top', 'wf-mid']) {
        expect(newRowsOf(nodeId)).toEqual([
          expect.objectContaining({ status: NodeExecutionStatus.FAILED }),
        ]);
      }
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.FAILED);
      // 대기 뒤 재개와 같은 코드를 남긴다(CLE-NODE-ERROR 「에러 포트에 연결선이 없으면」).
      expect(executionPayloads('execution.failed')).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({
            code: 'ERROR_PORT_FALLBACK',
          }) as unknown,
        }),
      ]);
    });

    // 호출 깊이가 새 호출 경로와 어긋나면 이 뒤로는 그 노드를 다시 시도할 수 없다.
    it('새 실패 기록에도 호출 깊이를 적어 한 번 더 다시 시도할 수 있다', async () => {
      armGraphs(subGraph(), midGraph(), topGraph(MID_WF));
      const { spawned } = seedTwoLevels();
      registerAgent(failedTurn);
      await retry();
      const { _retryState: retryState } = spawned.outputData as {
        _retryState?: Record<string, unknown>;
      };
      expect(retryState).toMatchObject({
        callDepth: 2,
        lastUserMessage: 'please retry me',
      });

      const second = addRow(
        'ne-second',
        'ai',
        NodeExecutionStatus.RUNNING,
        spawned.parentNodeExecutionId as string,
        { _retryState: retryState },
      );
      const handler = registerAgent(endedTurn);
      await retryTurnService.applyRetryLastTurn(executionId, 'ne-second');
      await flushPromises();

      expect(handler.processMultiTurnMessage).toHaveBeenCalledTimes(1);
      expect(second.status).toBe(NodeExecutionStatus.COMPLETED);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.COMPLETED);
    });

    it('턴이 실패한 뒤 실행이 중지됐으면 호출 노드의 에러 포트로 이어 가지 않는다', async () => {
      armGraphs(subGraph(), topGraph(SUB_WF, { errorEdge: true }));
      seedOneLevel();
      registerAgent(failedTurn);
      // 재시도한 노드의 실패를 알린 뒤, 바깥 그래프로 올라가기 전에 중지가 커밋된다.
      h.mockWebsocketService.emitNodeEvent.mockImplementation(
        (_id: string, nodeId: string, type: string) => {
          if (nodeId === 'ai' && type === 'execution.node.failed') {
            h.dbExecutionStatus = ExecutionStatus.CANCELLED;
          }
        },
      );

      await retry();

      expect(ran).toEqual([]);
      expect(newRowsOf('wf-top')).toEqual([
        expect.objectContaining({ status: NodeExecutionStatus.CANCELLED }),
      ]);
      expect(runningRows()).toEqual([]);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.CANCELLED);
      expect(executionEvents()).not.toContain('execution.failed');
      expect(executionEvents()).not.toContain('execution.completed');
    });
  });

  // 근거: REQ-SUBWF-032. 처음 돌 때와 대기 뒤 재개는 `executeInline` · `driveCalledFrames` 가 깊이를 먼저 올린다.
  describe('바깥 실행에 검증된 고객이 있다', () => {
    const IDENTITY = {
      userId: 'member-1',
      verified: true,
      method: 'hmac',
      source: { service: 'cafe24', mallId: 'shop1' },
    };
    const SOP_RETRY_STATE = {
      sopStateVersion: SOP_RUNNER_STATE_VERSION,
      state: createInitialSopRunnerState(),
      sessionId: 'sess-1',
      tokens: { input: 1, output: 2, total: 3, thinking: 0 },
      turnDebugHistory: [],
    };
    const sopAgent = () =>
      graphNode(
        'ai',
        'sop_agent',
        { note: 'member={{ $trigger.identity.userId }}' },
        { category: NodeCategory.AI },
      );

    /** 재시도한 턴이 받은 재개 상태 */
    const retriedState = async () => {
      executionRow.inputData = {
        __triggerSource: 'webhook',
        body: { message: 'hi' },
        identity: IDENTITY,
      };
      const handler = registerAgent(endedTurn, 'sop_agent');
      await retry();
      expect(handler.processMultiTurnMessage).toHaveBeenCalledTimes(1);
      return (
        handler.processMultiTurnMessage.mock.calls as unknown[][]
      )[0][1] as Record<string, unknown>;
    };

    it.each([
      [
        '한 단계',
        () => {
          armGraphs(topGraph(SUB_WF), subGraph('f_leaf', sopAgent()));
          addRow('ne-top-old', 'wf-top', NodeExecutionStatus.FAILED, null);
          addSpawnedRow('ne-top-old', SOP_RETRY_STATE);
        },
      ],
      [
        '두 단계',
        () => {
          armGraphs(
            topGraph(MID_WF),
            midGraph(),
            subGraph('f_leaf', sopAgent()),
          );
          addRow('ne-top-old', 'wf-top', NodeExecutionStatus.FAILED, null);
          addRow(
            'ne-mid-old',
            'wf-mid',
            NodeExecutionStatus.FAILED,
            'ne-top-old',
          );
          addSpawnedRow('ne-mid-old', SOP_RETRY_STATE);
        },
      ],
    ])(
      '서브 워크플로우(%s) 안의 SOP 노드에는 고객 식별을 보이지 않는다',
      async (_name, seed) => {
        seed();

        const state = await retriedState();

        expect(state).toMatchObject({ principal: null, identity: null });
        expect(JSON.stringify(state.sopNodeConfig)).not.toContain(
          IDENTITY.userId,
        );
      },
    );

    it('맨 바깥 그래프의 SOP 노드에는 그대로 보인다', async () => {
      armGraphs(topGraph(SUB_WF, { extra: [sopAgent()] }), subGraph());
      addSpawnedRow(null, SOP_RETRY_STATE);

      const state = await retriedState();

      expect(state).toMatchObject({
        principal: {
          userId: 'member-1',
          method: 'hmac',
          source: IDENTITY.source,
        },
        identity: IDENTITY,
        sopNodeConfig: { note: 'member=member-1' },
      });
    });
  });

  describe('재시도가 도중에 끝난다', () => {
    it('실행 중지로 끝나면 새 호출 노드 행을 cancelled 로 닫는다', async () => {
      armGraphs(subGraph(), midGraph(), topGraph(MID_WF));
      seedTwoLevels();
      registerAgent(endedTurn);
      jest
        .spyOn(h.aiTurnOrchestrator, 'processAiResumeTurn')
        .mockImplementation(() => {
          h.dbExecutionStatus = ExecutionStatus.CANCELLED;
          return Promise.reject(new ExecutionCancelledError(executionId));
        });

      await retry();

      for (const nodeId of ['wf-top', 'wf-mid']) {
        expect(newRowsOf(nodeId)).toEqual([
          expect.objectContaining({ status: NodeExecutionStatus.CANCELLED }),
        ]);
      }
      expect(runningRows()).toEqual([]);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.CANCELLED);
      // 안쪽 노드가 끝나야 그 노드를 부른 호출 노드도 끝난다.
      expect(
        h.mockWebsocketService.emitNodeEvent.mock.calls
          .filter((c: unknown[]) => c[2] === 'execution.node.cancelled')
          .map((c: unknown[]) => c[1]),
      ).toEqual(['ai', 'wf-mid', 'wf-top']);
    });

    // 거절 판정은 턴보다 먼저 끝난다. 그 뒤에 지워진 호출 노드는 그래프를 이어 갈 때 알게 된다.
    it('턴이 도는 사이 호출 노드가 지워지면 고정 문구로 실패하고 노드 ID 를 드러내지 않는다', async () => {
      armGraphs(subGraph(), topGraph(SUB_WF));
      seedOneLevel();
      registerAgent(() => {
        const top = topGraph(SUB_WF);
        top.nodes = top.nodes.filter((n) => n.id !== 'wf-top');
        armGraphs(subGraph(), top);
        return endedTurn();
      });

      await retry();

      const error = {
        message: 'Retry re-entry failed: caller nodes could not be resumed',
      };
      expect(newRowsOf('wf-top')).toEqual([
        expect.objectContaining({ status: NodeExecutionStatus.FAILED, error }),
      ]);
      expect(runningRows()).toEqual([]);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.FAILED);
      const failed = h.mockWebsocketService.emitExecutionEvent.mock.calls.find(
        (call) => call[1] === 'execution.failed',
      );
      expect(JSON.stringify(failed)).toContain(error.message);
      expect(JSON.stringify(failed)).not.toContain('invoker');
    });

    it('호출 노드 행을 만들다 예외가 나면 앞서 만든 행을 닫고 실행을 실패로 끝낸다', async () => {
      armGraphs(subGraph(), midGraph(), topGraph(MID_WF));
      const { spawned } = seedTwoLevels();
      const handler = registerAgent(endedTurn);
      const save = h.mockNodeExecutionRepo.save.getMockImplementation();
      h.mockNodeExecutionRepo.save.mockImplementation(
        (entity: Partial<NodeExecution>) =>
          entity.nodeId === 'wf-mid'
            ? Promise.reject(new Error('db down'))
            : save?.(entity),
      );

      await retry();

      expect(handler.processMultiTurnMessage).not.toHaveBeenCalled();
      // 저장소가 낸 에러 문구는 행에도 이벤트에도 싣지 않는다.
      const error = {
        message:
          'Retry re-entry failed: execution context could not be restored',
      };
      expect(newRowsOf('wf-top')).toEqual([
        expect.objectContaining({ status: NodeExecutionStatus.FAILED, error }),
      ]);
      expect(spawned).toMatchObject({
        status: NodeExecutionStatus.FAILED,
        error,
      });
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.FAILED);
      expect(executionEvents()).toContain('execution.failed');
      expect(
        JSON.stringify([
          h.mockWebsocketService.emitNodeEvent.mock.calls,
          h.mockWebsocketService.emitExecutionEvent.mock.calls,
        ]),
      ).not.toContain('db down');
    });
  });

  describe('재진입을 거절한다', () => {
    /** 새 행만 failed 로 닫히고 호출 노드 행 · 턴 · 실행 행에는 아무 일도 없다. */
    const expectRejected = async (reason: RegExp) => {
      const handler = registerAgent(endedTurn);
      const callRows = () =>
        [...rows.values()].filter((r) => String(r.nodeId).startsWith('wf-'));
      const before = callRows().map((r) => ({ ...r }));

      await retry();

      expect(rows.get(SPAWNED)).toMatchObject({
        status: NodeExecutionStatus.FAILED,
        error: { message: expect.stringMatching(reason) as unknown },
      });
      expect(handler.processMultiTurnMessage).not.toHaveBeenCalled();
      expect(ran).toEqual([]);
      expect(callRows()).toEqual(before);
      expect(executionRow.finishedAt).toBeInstanceOf(Date);
      expect(executionEvents()).toEqual([]);
    };

    it('실행이 이미 failed 가 아니면 호출 노드 행을 만들지 않는다', async () => {
      armGraphs(subGraph(), topGraph(SUB_WF));
      seedOneLevel();
      h.dbExecutionStatus = ExecutionStatus.RUNNING;

      await expectRejected(/no longer failed/);
    });

    it('부모 사슬에 Workflow 노드가 아닌 행이 끼어 있으면 거절한다', async () => {
      // 병렬 분기에서 부른 서브 워크플로우 안의 노드다. 분기 한가운데로는 되돌아갈 수 없다.
      armGraphs(
        subGraph(),
        topGraph(SUB_WF, { extra: [graphNode('par', 'parallel')] }),
      );
      addRow('ne-par', 'par', NodeExecutionStatus.FAILED, null);
      addRow('ne-top-old', 'wf-top', NodeExecutionStatus.FAILED, 'ne-par');
      addSpawnedRow('ne-top-old');

      await expectRejected(/call path/);
    });

    it('호출 노드가 컨테이너 본문에 있으면 거절한다', async () => {
      const top = topGraph(SUB_WF);
      const invoker = top.nodes.find((n) => n.id === 'wf-top');
      Object.assign(invoker!, { containerId: 'loop-1' });
      armGraphs(subGraph(), top);
      seedOneLevel();

      await expectRejected(/call path/);
    });

    it('호출 노드 행이 없으면 거절한다', async () => {
      armGraphs(subGraph(), midGraph(), topGraph(MID_WF));
      addRow('ne-mid-old', 'wf-mid', NodeExecutionStatus.FAILED, 'ne-gone');
      addSpawnedRow('ne-mid-old');

      await expectRejected(/call path/);
    });

    it('부모 행이 서로를 가리키면 끝없이 따라가지 않고 거절한다', async () => {
      armGraphs(subGraph(), midGraph(), topGraph(MID_WF));
      addRow('ne-top-old', 'wf-top', NodeExecutionStatus.FAILED, 'ne-mid-old');
      addRow('ne-mid-old', 'wf-mid', NodeExecutionStatus.FAILED, 'ne-top-old');
      addSpawnedRow('ne-mid-old');
      // 고리를 끊지 못하면 시험이 멈추지 않도록 읽는 횟수를 제한한다. 그때의 에러 문구는 아래 문구와 다르다.
      let reads = 0;
      h.mockNodeExecutionRepo.findOneBy = jest.fn(({ id }: { id: string }) => {
        reads += 1;
        return reads > 20
          ? Promise.reject(new Error('부모 행을 너무 많이 읽었다'))
          : Promise.resolve(rows.get(id) ?? null);
      });

      await expectRejected(/call path of this node cannot be resumed/);
    });

    it('호출 노드 정의가 지워졌으면 거절한다', async () => {
      const top = topGraph(SUB_WF);
      top.nodes = top.nodes.filter((n) => n.id !== 'wf-top');
      armGraphs(subGraph(), top);
      seedOneLevel();

      await expectRejected(/call path/);
    });

    it('자기 자신을 부른 워크플로우에서 호출 노드가 지워졌으면 거절한다', async () => {
      // 호출 노드를 지우면 새 행의 부모가 NULL 이 된다. 노드가 실행의 워크플로우에 있어 깊이로만 가려낼 수 있다.
      armGraphs(topGraph(TOP_WF, { extra: [agent()] }));
      addSpawnedRow(null, { callDepth: 1 });

      await expectRejected(/call path/);
    });

    it('다른 워크플로우의 노드인데 부모 행이 없으면 거절한다', async () => {
      // 부모 행을 남기기 전에 만든 옛 행이다. 어느 호출에서 돌았는지 알 수 없다.
      armGraphs(subGraph(), topGraph(SUB_WF));
      addSpawnedRow(null);

      await expectRejected(/call path/);
    });
  });

  it.each([
    ['맨 바깥에서 돌던 노드', { callDepth: 0 }],
    ['호출 깊이를 적기 전에 실패한 노드', {}],
  ])('%s는 부모 행이 없어도 이어 간다', async (_name, retryState) => {
    armGraphs(topGraph(SUB_WF, { extra: [agent()] }), subGraph());
    addSpawnedRow(null, retryState);
    const handler = registerAgent(endedTurn);

    await retry();

    expect(handler.processMultiTurnMessage).toHaveBeenCalledTimes(1);
    expect(rows.get(SPAWNED)).toMatchObject({
      status: NodeExecutionStatus.COMPLETED,
    });
  });

  it('부모가 Background 노드 행뿐이면 종전처럼 실행의 그래프로 이어 간다', async () => {
    // Background 본문의 입력 대기는 CLE-T-SPW8MA 가 정한다. 이 수정은 그 동작을 바꾸지 않는다.
    armGraphs(
      inWorkflow(
        TOP_WF,
        [
          graphNode('bg', 'background'),
          agent(),
          graphNode('bg-after', 'f_leaf'),
        ],
        [
          graphEdge('bg', 'background', 'ai'),
          graphEdge('ai', 'user_ended', 'bg-after'),
        ],
      ),
    );
    addRow('ne-bg', 'bg', NodeExecutionStatus.COMPLETED, null);
    addSpawnedRow('ne-bg');
    registerAgent(endedTurn);

    await retry();

    expect(ran).toEqual(['bg-after']);
    expect(newRowsOf('bg').map((r) => r.id)).toEqual(['ne-bg']);
    // 이어서 돈 노드도 같은 Background 행 아래에 놓인다.
    expect(newRowsOf('bg-after')).toEqual([
      expect.objectContaining({ parentNodeExecutionId: 'ne-bg' }),
    ]);
    expect(h.dbExecutionStatus).toBe(ExecutionStatus.COMPLETED);
  });
});
