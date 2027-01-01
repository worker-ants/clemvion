import { ExecutionEngineService } from './execution-engine.service';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import type {
  ExecutionContext,
  NodeHandler,
} from '../../nodes/core/node-handler.interface';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import {
  Execution,
  ExecutionStatus,
} from '../executions/entities/execution.entity';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import { Edge } from '../edges/entities/edge.entity';
import {
  type EngineServiceHarness,
  createEngineServiceHarness,
  executionId,
  flushPromises,
  workflowId,
} from './__test-utils__/engine-service-harness';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import { mockOutput } from './__test__/mock-output';
import { ExecutionEventType } from '../websocket/websocket-events.types';
import { WebsocketService } from '../websocket/websocket.service';
import { redactStoredFieldsForResponse } from '../../shared/utils/redact-stored-error';
import { ForEachHandler } from '../../nodes/logic/foreach/foreach.handler';
import { ParallelHandler } from '../../nodes/logic/parallel/parallel.handler';
import { WorkflowHandler } from '../../nodes/flow/workflow/workflow.handler';
import { AiAgentHandler } from '../../nodes/ai/ai-agent/ai-agent.handler';
import { SopAgentHandler } from '../../nodes/ai/sop-agent/sop-agent.handler';
import type {
  SopNodeRuntimePort,
  SopNodeTurnRequest,
} from '../sop/node/sop-node-runtime';
import type { SopTurnResult } from '../sop/runner';
import { builtinNodeComponents } from '../../nodes/core/__test-utils__/builtin-node-components';
import { createEmptyConversationThread } from '../../shared/conversation-thread/conversation-thread.types';
import type { BackgroundExecutionJob } from './queues/background-execution.queue';

/**
 * ExecutionEngineService 단위 테스트: 앞 노드가 넘긴 고객 메시지로 대기 없이 도는 첫 턴.
 *
 * 근거: `CLE-NODE-SOP-CARRY` 「첫 턴」 · 「크래시와 재시도」, `CLE-NODE-AGENT-CARRY`, `CLE-NODE-ERROR` 「재개한 턴의 에러」.
 * 메시지를 넘기는 AI 에이전트 자리에는 조건 포트로 나간 출력을 돌려주는 가짜 핸들러를 둔다. 이어받는 자리에는 진짜 핸들러를
 * 둔다. SOP 에이전트에는 가짜 runner 를, AI 에이전트에는 가짜 LLM 을 넣는다.
 */

const AGENT = 'node-agent';
const SOP = 'node-sop';
const NEXT = 'node-next';
const ON_ERROR = 'node-on-error';
const MESSAGE = '주문을 취소해 주세요';
const REPLY = '주문 번호를 알려 주세요.';

type Json = Record<string, unknown>;

describe('ExecutionEngineService — 이어받은 고객 메시지로 도는 첫 턴', () => {
  let h: EngineServiceHarness;
  let service: ExecutionEngineService;
  let handlerRegistry: NodeHandlerRegistry;

  /** 저장 · 이벤트 · 턴의 순서. 상태를 함께 적는다 */
  let steps: string[];
  /** 저장한 순간의 노드 실행 행 */
  let rows: Partial<NodeExecution>[];
  /** 엔진이 만든 실행 맥락 */
  let threadOf: () => [string, string][];
  let runtime: jest.Mocked<SopNodeRuntimePort>;
  let next: jest.Mock;
  let onError: jest.Mock;
  let cancelled: boolean;
  /** 앞 노드가 돌았으면 true. 서브 워크플로우가 다시 읽는 실행 행은 그때부터 `running` 이다 */
  let started: boolean;

  const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

  const agentNode = graphNode(AGENT, 'ai_agent', {}, { label: '상담' });
  const sopConfig = {
    procedureBookId: '11111111-1111-4111-8111-111111111111',
    llmConfigId: '44444444-4444-4444-8444-444444444444',
    carryOverMessage: true,
  };
  const sopNode = graphNode(SOP, 'sop_agent', sopConfig, {
    category: NodeCategory.AI,
    label: 'SOP',
  });
  const nextNode = graphNode(NEXT, 'next_step');
  const errorNode = graphNode(ON_ERROR, 'error_step');

  const NODES = [agentNode, sopNode, nextNode, errorNode];
  const EDGES = [
    graphEdge(AGENT, 'cond-1', SOP),
    graphEdge(SOP, 'completed', NEXT),
    graphEdge(SOP, 'error', ON_ERROR),
  ];

  function turnResult(
    request: SopNodeTurnRequest,
    over: Partial<SopTurnResult> = {},
  ): SopTurnResult {
    const { state } = request;
    return {
      state: {
        ...state,
        counters: { ...state.counters, turns: state.counters.turns + 1 },
      },
      reply: { text: REPLY, cards: [], choices: [], asking: [] },
      outcome: 'answered',
      trace: [],
      handoff: null,
      error: null,
      timings: {
        totalMs: 10,
        stages: {},
        llmMs: 0,
        llmCalls: 0,
        toolMs: 0,
        toolCalls: 0,
      },
      ...over,
    };
  }

  const answers = (over: Partial<SopTurnResult> = {}) =>
    runtime.runTurn.mockImplementation((request) => {
      const { input } = request;
      steps.push(`턴: ${input.kind === 'message' ? input.text : input.kind}`);
      return Promise.resolve(turnResult(request, over));
    });

  const register = (type: string, execute: NodeHandler['execute']): void => {
    handlerRegistry.register(type, {
      validate: () => ({ valid: true, errors: [] }),
      execute,
    });
  };

  /** 고객 메시지를 대화 스레드에 쌓고 조건 포트로 나가는 AI 에이전트 */
  const agentLeaves = (text = MESSAGE, type = 'ai_agent'): void =>
    register(type, (_input, _config, context) => {
      const engineContext = context as ExecutionContext;
      started = true;
      threadOf = () =>
        engineContext.conversationThread!.turns.map((turn) => [
          turn.source,
          turn.text,
        ]);
      h.conversationThreadService.appendAiUserMessage(engineContext as never, {
        node: { id: AGENT, label: '상담', type: 'ai_agent', config: {} },
        content: text,
      });
      return Promise.resolve({
        config: { mode: 'multi_turn' },
        output: {
          result: {
            response: '',
            messages: [{ role: 'user', content: text }],
            turnCount: 1,
            endReason: 'condition',
          },
        },
        meta: { interactionType: 'ai_conversation' },
        port: 'cond-1',
        status: 'ended',
      });
    });

  const armGraphs = (
    graphs: Record<string, { nodes: Partial<Node>[]; edges: Partial<Edge>[] }>,
  ): void => {
    h.mockNodeRepo.findBy.mockImplementation(
      ({ workflowId: wf }: { workflowId: string }) =>
        Promise.resolve(graphs[wf]?.nodes ?? []),
    );
    h.mockEdgeRepo.findBy.mockImplementation(
      ({ workflowId: wf }: { workflowId: string }) =>
        Promise.resolve(graphs[wf]?.edges ?? []),
    );
  };

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) await flushPromises();
  };

  const run = async (
    nodes: Partial<Node>[] = NODES,
    edges: Partial<Edge>[] = EDGES,
  ): Promise<void> => {
    armGraphs({ [workflowId]: { nodes, edges } });
    await service.execute(workflowId, {}, { workspaceId: 'ws-1' });
    await settle();
  };

  const rowsOf = (nodeId: string): Partial<NodeExecution>[] =>
    rows.filter((row) => row.nodeId === nodeId);
  const lastRowOf = (nodeId: string): Partial<NodeExecution> =>
    rowsOf(nodeId).at(-1)!;
  const outputOf = (nodeId: string): Json =>
    lastRowOf(nodeId).outputData as Json;
  const resultOf = (output: Json): Json =>
    (output.output as { result: Json }).result;
  const statusesOf = (nodeId: string): unknown[] =>
    rowsOf(nodeId).map((row) => row.status);
  const eventsOf = (type: ExecutionEventType): Json[] =>
    h.mockWebsocketService.emitExecutionEvent.mock.calls
      .filter((call: unknown[]) => call[1] === type)
      .map((call: unknown[]) => call[2] as Json);
  /** 상태를 바꾸지 않고 대화만 저장한 UPDATE 의 값 */
  let savedConversations: Json[];
  /** 그 UPDATE 에 건 조건 */
  let savedConversationConditions: unknown[][];
  /** 실행을 끝낸 상태 전이 UPDATE 의 값 */
  const finalUpdate = (status: ExecutionStatus): string => {
    const calls = h.mockExecutionRepo.query.mock.calls as [string, unknown[]][];
    const [sql, params] = calls.at(-1)!;
    expect(sql).toMatch(/UPDATE\s+"?execution"?\b/i);
    expect(params).toContain(status);
    return JSON.stringify(params);
  };

  const CARRIED = { seq: 0, text: MESSAGE };
  const customerTurns = () =>
    threadOf().filter(([source]) => source === 'ai_user');

  /** 저장된 값만 남기고 워커를 새로 띄운다 */
  const restart = (
    node: Partial<Node>,
    over: Partial<Execution>,
  ): Execution => {
    h.contextService.deleteContext(executionId);
    const createContext = h.contextService.createContext.bind(h.contextService);
    jest
      .spyOn(h.contextService, 'createContext')
      .mockImplementation((...args) => {
        const context = createContext(...args);
        threadOf = () =>
          context.conversationThread.turns.map((turn) => [
            turn.source,
            turn.text,
          ]);
        return context;
      });
    h.mockNodeRepo.findOneBy.mockResolvedValue(node);
    h.mockWebsocketService.emitExecutionEvent.mockClear();
    return {
      id: executionId,
      workflowId,
      startedAt: new Date(),
      recursionDepth: 0,
      inputData: {},
      conversationThread: savedConversations[0].conversationThread,
      userVariables: {},
      resumeCallStack: null,
      ...over,
    } as unknown as Execution;
  };

  /** 노드가 턴을 돌리다 죽은 실행을 다시 띄운다. 저장된 것은 마지막 재개 스냅샷이다 */
  const replayCrashed = async (node: Partial<Node>): Promise<boolean> => {
    const [[, { outputData }]] = h.mockNodeExecutionRepo.update.mock.calls as [
      [unknown, { outputData: Json }],
    ];
    const execution = restart(node, { status: ExecutionStatus.RUNNING });
    h.dbExecutionStatus = ExecutionStatus.RUNNING;
    h.mockNodeExecutionRepo.find.mockImplementation(
      ({ where }: { where: { status?: unknown } }) =>
        Promise.resolve(
          where.status === NodeExecutionStatus.RUNNING
            ? [
                {
                  id: 'ne-crashed',
                  executionId,
                  nodeId: node.id,
                  status: NodeExecutionStatus.RUNNING,
                  parentNodeExecutionId: null,
                  inputData: {},
                  outputData: copy(outputData),
                },
              ]
            : [],
        ),
    );
    const replayed = await (
      service as unknown as {
        tryReplayCrashedAiTurn(execution: Execution): Promise<boolean>;
      }
    ).tryReplayCrashedAiTurn(execution);
    await settle();
    return replayed;
  };

  /** 에러로 끝난 노드의 마지막 턴을 다시 돌린다 */
  const retryFailed = async (node: Partial<Node>): Promise<void> => {
    const retryState = copy(outputOf(node.id!)._retryState) as Json;
    const execution = restart(node, { status: ExecutionStatus.FAILED });
    h.dbExecutionStatus = ExecutionStatus.FAILED;
    h.mockExecutionRepo.findOneBy.mockResolvedValue(execution);
    const spawned = {
      id: 'ne-retry',
      executionId,
      nodeId: node.id,
      status: NodeExecutionStatus.RUNNING,
      startedAt: new Date(),
      inputData: { _retryState: retryState },
    };
    h.mockNodeExecutionRepo.findOneBy = jest.fn().mockResolvedValue(spawned);
    await h.retryTurnService.applyRetryLastTurn(executionId, spawned.id);
    await settle();
  };

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    ({ service, handlerRegistry } = h);
    steps = [];
    rows = [];
    savedConversations = [];
    savedConversationConditions = [];
    cancelled = false;
    started = false;

    const findExecution =
      h.mockExecutionRepo.findOneBy.getMockImplementation()!;
    h.mockExecutionRepo.findOneBy.mockImplementation(async (where: unknown) => {
      const execution = (await findExecution(where)) as Partial<Execution>;
      return started
        ? { ...execution, status: ExecutionStatus.RUNNING }
        : execution;
    });
    const saveRow = h.mockNodeExecutionRepo.save.getMockImplementation()!;
    h.mockNodeExecutionRepo.save.mockImplementation(
      (row: Partial<NodeExecution>) => {
        rows.push(copy(row));
        steps.push(`행 ${String(row.nodeId)}: ${String(row.status)}`);
        return saveRow(row) as unknown;
      },
    );
    h.mockNodeExecutionRepo.update = jest.fn(
      (_where: unknown, { outputData }: { outputData: Json }) => {
        steps.push(`스냅샷: ${String(outputData.status)}`);
        return Promise.resolve({ affected: 1 });
      },
    );
    const queryBuilder =
      h.mockExecutionRepo.createQueryBuilder.getMockImplementation()!;
    h.mockExecutionRepo.createQueryBuilder.mockImplementation(() => {
      const builder = queryBuilder() as Record<string, jest.Mock>;
      builder.set = jest.fn((values: Json) => {
        if (values && 'conversationThread' in values) {
          savedConversations.push(copy(values));
          const collect = (...args: unknown[]) => {
            savedConversationConditions.push(args);
            return builder;
          };
          builder.where = jest.fn(collect);
          builder.andWhere = jest.fn(collect);
          steps.push('대화 저장');
        }
        return builder;
      });
      return builder;
    });
    h.mockExecutionRepo.findOne.mockImplementation(() =>
      Promise.resolve({
        id: executionId,
        status: cancelled ? ExecutionStatus.CANCELLED : ExecutionStatus.RUNNING,
      }),
    );

    runtime = {
      check: jest.fn().mockResolvedValue({
        ok: true,
        connections: {},
        workflows: {},
        version: 1,
      }),
      runTurn: jest.fn(),
    };
    answers();
    handlerRegistry.register(
      'sop_agent',
      new SopAgentHandler(
        runtime,
        h.conversationThreadService,
      ) as unknown as NodeHandler,
    );
    next = jest.fn().mockResolvedValue(mockOutput({ next: true }));
    onError = jest.fn().mockResolvedValue(mockOutput({ handled: true }));
    register('next_step', next);
    register('error_step', onError);
    agentLeaves();
  });

  describe('대기 없이 첫 턴을 돌린다', () => {
    it('고객이 다시 적지 않아도 넘긴 메시지로 턴을 한 번 돌리고 대기한다', async () => {
      await run();

      expect(runtime.runTurn).toHaveBeenCalledTimes(1);
      expect(runtime.runTurn.mock.calls[0][0].input).toMatchObject({
        text: MESSAGE,
      });
      expect(
        statusesOf(SOP).filter(
          (status) => status === NodeExecutionStatus.WAITING_FOR_INPUT,
        ),
      ).toHaveLength(1);
      expect(resultOf(outputOf(SOP))).toMatchObject({
        message: REPLY,
        turnCount: 1,
      });
      expect(next).not.toHaveBeenCalled();
    });

    it('대화는 그 실행이 아직 실행 중일 때만 저장한다', async () => {
      await run();

      expect(savedConversationConditions).toEqual([
        ['id = :id', { id: executionId }],
        ['status = :status', { status: ExecutionStatus.RUNNING }],
      ]);
    });

    it('대화 · 재개 스냅샷을 턴보다 먼저 저장한다', async () => {
      await run();

      const at = (step: string) => steps.indexOf(step);
      expect(at('대화 저장')).toBeGreaterThan(-1);
      expect(at('스냅샷: resumed')).toBeGreaterThan(at('대화 저장'));
      expect(at(`턴: ${MESSAGE}`)).toBeGreaterThan(at('스냅샷: resumed'));
      expect(at(`행 ${SOP}: waiting_for_input`)).toBeGreaterThan(
        at(`턴: ${MESSAGE}`),
      );
      expect(savedConversations).toEqual([
        {
          conversationThread: expect.objectContaining({
            turns: [expect.objectContaining({ text: MESSAGE })],
          }),
          userVariables: {},
          resumeCallStack: null,
        },
      ]);
    });

    it('고객 메시지를 다시 쌓지도 다시 알리지도 않고 응답만 더한다', async () => {
      await run();

      expect(threadOf()).toEqual([
        ['ai_user', MESSAGE],
        ['ai_assistant', REPLY],
      ]);
      expect(eventsOf(ExecutionEventType.USER_MESSAGE)).toHaveLength(0);
      expect(eventsOf(ExecutionEventType.AI_MESSAGE)).toHaveLength(1);
      expect(
        eventsOf(ExecutionEventType.EXECUTION_WAITING_FOR_INPUT),
      ).toHaveLength(1);
    });

    it('대기 체크포인트에는 이어받은 메시지만 남는다. 첫 턴의 입력과 표지는 남지 않는다', async () => {
      await run();

      const checkpoint = outputOf(SOP)._resumeCheckpoint as Json;
      expect(checkpoint.carriedMessage).toEqual({ seq: 0, text: MESSAGE });
      expect(checkpoint).not.toHaveProperty('carriedOver');
      expect(JSON.stringify(outputOf(SOP))).not.toContain('firstTurnInput');
    });

    it('재개 스냅샷의 체크포인트에는 이어받는 중이라는 표지가 있다', async () => {
      await run();

      const [[, { outputData }]] = h.mockNodeExecutionRepo.update.mock
        .calls as [[unknown, { outputData: Json }]];
      expect(outputData).toMatchObject({
        status: 'resumed',
        _resumeCheckpoint: {
          carriedOver: true,
          carriedMessage: { seq: 0, text: MESSAGE },
        },
        output: {
          interaction: {
            type: 'message_received',
            data: { content: MESSAGE, role: 'user' },
          },
        },
      });
      expect(JSON.stringify(outputData)).not.toContain('firstTurnInput');
    });

    it('턴이 포트로 끝나면 대기 없이 다음 노드를 돌리고 실행을 끝낸다', async () => {
      answers({ outcome: 'completed' });

      await run();

      expect(statusesOf(SOP)).not.toContain(
        NodeExecutionStatus.WAITING_FOR_INPUT,
      );
      expect(lastRowOf(SOP).status).toBe(NodeExecutionStatus.COMPLETED);
      expect(resultOf(outputOf(SOP)).carriedMessage).toEqual({
        seq: 0,
        text: MESSAGE,
      });
      expect(next).toHaveBeenCalledTimes(1);
      expect(eventsOf(ExecutionEventType.EXECUTION_COMPLETED)).toHaveLength(1);
      expect(
        eventsOf(ExecutionEventType.EXECUTION_WAITING_FOR_INPUT),
      ).toHaveLength(0);
    });

    it.each([
      ['설정을 끄면', { ...sopConfig, carryOverMessage: false }],
      ['설정이 없으면', { ...sopConfig, carryOverMessage: undefined }],
    ])('%s 지금처럼 고객 메시지를 기다린다', async (_name, config) => {
      await run([agentNode, { ...sopNode, config }, nextNode, errorNode]);

      expect(runtime.runTurn).not.toHaveBeenCalled();
      expect(lastRowOf(SOP).status).toBe(NodeExecutionStatus.WAITING_FOR_INPUT);
      expect(savedConversations).toHaveLength(0);
      expect(outputOf(SOP)._resumeCheckpoint).not.toHaveProperty(
        'carriedMessage',
      );
    });

    it('앞 노드가 넘긴 메시지가 없으면 설정을 켜도 기다린다', async () => {
      await run([sopNode], []);

      expect(runtime.runTurn).not.toHaveBeenCalled();
      expect(lastRowOf(SOP).status).toBe(NodeExecutionStatus.WAITING_FOR_INPUT);
    });
  });

  describe('취소와 시간 한도', () => {
    it('첫 턴에 들어가기 전에 취소됐으면 턴을 돌리지 않고 노드를 취소로 남긴다', async () => {
      // 첫 진입 확인이 끝난 뒤 취소가 들어온다. 노드 경계 검사는 이미 지났다.
      runtime.check.mockImplementation(() => {
        cancelled = true;
        return Promise.resolve({
          ok: true,
          connections: {},
          workflows: {},
          version: 1,
        });
      });

      await run();

      expect(runtime.runTurn).not.toHaveBeenCalled();
      expect(lastRowOf(SOP).status).toBe(NodeExecutionStatus.CANCELLED);
      expect(next).not.toHaveBeenCalled();
    });

    it('턴을 돌리는 동안 취소되면 턴은 끝까지 돌고 다음 노드는 돌지 않는다', async () => {
      runtime.runTurn.mockImplementation((request) => {
        cancelled = true;
        return Promise.resolve(turnResult(request, { outcome: 'completed' }));
      });

      await run();

      expect(runtime.runTurn).toHaveBeenCalledTimes(1);
      expect(next).not.toHaveBeenCalled();
    });

    it('실행 시간 한도는 진행 중인 턴을 끊지 않고 다음 노드로 넘어가기 전에 본다', async () => {
      const limits = service as unknown as { maxActiveRunningMs: number };
      runtime.runTurn.mockImplementation((request) => {
        limits.maxActiveRunningMs = 1;
        return new Promise((resolve) => {
          setTimeout(
            () => resolve(turnResult(request, { outcome: 'completed' })),
            10,
          );
        });
      });

      await run();
      await new Promise((resolve) => setTimeout(resolve, 30));
      await settle();

      expect(lastRowOf(SOP).status).toBe(NodeExecutionStatus.COMPLETED);
      expect(next).not.toHaveBeenCalled();
      expect(eventsOf(ExecutionEventType.EXECUTION_FAILED)).toEqual([
        expect.objectContaining({
          error: expect.objectContaining({
            code: 'EXECUTION_TIME_LIMIT_EXCEEDED',
          }),
        }),
      ]);
    });

    it('실행 신호를 턴에 넘기지 않는다', async () => {
      await run();

      expect(JSON.stringify(runtime.runTurn.mock.calls[0][0])).not.toContain(
        'abortSignal',
      );
      expect(runtime.runTurn.mock.calls[0][0]).not.toHaveProperty('signal');
    });
  });

  describe('첫 턴의 에러', () => {
    const failure = () =>
      runtime.runTurn.mockImplementation((request) =>
        Promise.resolve(
          turnResult(request, {
            outcome: 'error',
            error: { kind: 'unavailable' },
          } as unknown as Partial<SopTurnResult>),
        ),
      );

    it('error 포트에 연결선이 있어도 실행을 failed 로 끝내고 재시도할 상태를 남긴다', async () => {
      failure();

      await run();

      expect(lastRowOf(SOP).status).toBe(NodeExecutionStatus.FAILED);
      expect(onError).not.toHaveBeenCalled();
      expect(eventsOf(ExecutionEventType.EXECUTION_FAILED)).toHaveLength(1);
      expect(outputOf(SOP)._retryState).toMatchObject({
        lastUserMessage: MESSAGE,
        carriedOver: true,
        carriedMessage: { seq: 0, text: MESSAGE },
      });
    });

    it('이어받지 않은 첫 진입의 에러는 지금처럼 error 포트로 나간다', async () => {
      runtime.check.mockResolvedValue({
        ok: false,
        failure: { code: 'SOP_BOOK_NOT_APPROVED' },
      } as never);

      await run();

      expect(runtime.runTurn).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledTimes(1);
      expect(eventsOf(ExecutionEventType.EXECUTION_FAILED)).toHaveLength(0);
    });
  });

  describe('크래시와 재시도', () => {
    it('턴을 돌리다 죽으면 재개 스냅샷에서 같은 메시지로 한 번 더 돌린다', async () => {
      runtime.runTurn.mockImplementation(() => new Promise(() => {}));
      await run();
      runtime.runTurn.mockClear();
      answers();

      const replayed = await replayCrashed(sopNode);

      expect(replayed).toBe(true);
      expect(runtime.runTurn).toHaveBeenCalledTimes(1);
      expect(runtime.runTurn.mock.calls[0][0].input).toMatchObject({
        text: MESSAGE,
      });
      expect(threadOf()).toEqual([
        ['ai_user', MESSAGE],
        ['ai_assistant', REPLY],
      ]);
      expect(eventsOf(ExecutionEventType.USER_MESSAGE)).toHaveLength(0);
      const checkpoint = outputOf(SOP)._resumeCheckpoint as Json;
      expect(checkpoint.carriedMessage).toEqual(CARRIED);
      expect(checkpoint).not.toHaveProperty('carriedOver');
    });

    it('실패한 첫 턴을 재시도해도 고객 메시지를 다시 쌓지도 알리지도 않는다', async () => {
      runtime.runTurn.mockImplementation((request) =>
        Promise.resolve(
          turnResult(request, {
            outcome: 'error',
            error: { kind: 'unavailable' },
          } as unknown as Partial<SopTurnResult>),
        ),
      );
      await run();
      runtime.runTurn.mockClear();
      answers();

      await retryFailed(sopNode);

      expect(runtime.runTurn).toHaveBeenCalledTimes(1);
      expect(runtime.runTurn.mock.calls[0][0].input).toMatchObject({
        text: MESSAGE,
      });
      expect(customerTurns()).toEqual([['ai_user', MESSAGE]]);
      expect(eventsOf(ExecutionEventType.USER_MESSAGE)).toHaveLength(0);
      expect(eventsOf(ExecutionEventType.AI_MESSAGE)).toHaveLength(1);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.WAITING_FOR_INPUT);
    });
  });

  describe('이어받은 메시지의 비밀값', () => {
    const SECRET = 'fake-token-for-masking-test';

    it('저장하는 출력은 원문이고 실행 기록 응답과 실시간 이벤트에서는 가린다', async () => {
      const text = `키는 Bearer ${SECRET} 입니다`;
      agentLeaves(text);
      answers({ outcome: 'out_of_scope', customerMessage: text });

      await run(NODES, EDGES.concat(graphEdge(SOP, 'out_of_scope', NEXT)));

      const row = lastRowOf(SOP);
      const result = resultOf(row.outputData as Json);
      expect(result.carriedMessage).toEqual({ seq: 0, text });
      expect(result.customerMessage).toBe(text);

      const response = JSON.stringify(
        redactStoredFieldsForResponse(row as never),
      );
      expect(response).toContain('carriedMessage');
      expect(response).toContain('customerMessage');
      expect(response).not.toContain(SECRET);

      const broadcast = jest.fn();
      const websocket = new WebsocketService(
        { broadcastToChannel: broadcast } as never,
        { next: () => Promise.resolve(1) } as never,
        builtinNodeComponents as never,
      );
      const fanout: unknown[] = [];
      websocket.executionEvents$.subscribe((event) => fanout.push(event));
      for (const [id, node, type, payload] of h.mockWebsocketService
        .emitNodeEvent.mock.calls as [string, string, never, Json][]) {
        await websocket.emitNodeEvent(id, node, type, payload);
      }
      const wire = JSON.stringify(broadcast.mock.calls);
      expect(wire).toContain('carriedMessage');
      expect(wire).not.toContain(SECRET);
      expect(fanout.length).toBeGreaterThan(0);
      expect(JSON.stringify(fanout)).not.toContain(SECRET);
    });
  });

  describe('고객의 답을 받을 수 없는 자리', () => {
    it('ForEach 본문에서는 첫 턴을 돌리기 전에 같은 에러로 막는다', async () => {
      handlerRegistry.register('foreach', new ForEachHandler(), {
        kind: 'container',
      });
      register('src_step', () => Promise.resolve(mockOutput({ items: [1] })));

      await run(
        [
          graphNode('src', 'src_step'),
          agentNode,
          graphNode('each', 'foreach', {
            arrayField: '{{ $node["src"].output.items }}',
          }),
          { ...sopNode, containerId: 'each' },
        ],
        [
          graphEdge('src', 'out', AGENT),
          graphEdge(AGENT, 'cond-1', 'each'),
          graphEdge('each', 'body', SOP),
          graphEdge(SOP, 'completed', 'each', { targetPort: 'emit' }),
        ],
      );

      expect(runtime.runTurn).not.toHaveBeenCalled();
      expect(JSON.stringify(rows)).toContain(
        'CONTAINER_INVALID_CHILD: Blocking node',
      );
      expect(JSON.stringify(rows)).toContain(
        'inside container \\"each\\" is not supported',
      );
    });

    it('Parallel 분기에서는 첫 턴을 돌리기 전에 같은 에러로 막는다', async () => {
      handlerRegistry.register('parallel', new ParallelHandler(), {
        kind: 'parallel' as never,
      });

      await run(
        [
          agentNode,
          graphNode('par', 'parallel', { branchCount: 2 }),
          sopNode,
          graphNode('other', 'next_step'),
        ],
        [
          graphEdge(AGENT, 'cond-1', 'par'),
          graphEdge('par', 'branch_0', SOP),
          graphEdge('par', 'branch_1', 'other'),
        ],
      );

      expect(runtime.runTurn).not.toHaveBeenCalled();
      expect(JSON.stringify(rows)).toContain('PARALLEL_INVALID_CHILD');
    });

    it('Background 본문에서는 첫 턴을 돌리지 않고 에러 없이 끝난다', async () => {
      armGraphs({
        [workflowId]: {
          nodes: [graphNode('bg', 'background'), ...NODES],
          edges: EDGES,
        },
      });
      h.dbExecutionStatus = ExecutionStatus.RUNNING;
      h.mockExecutionRepo.findOneBy.mockImplementation(() =>
        Promise.resolve({
          id: executionId,
          workflowId,
          status: ExecutionStatus.RUNNING,
          startedAt: new Date(),
        }),
      );

      await service.executeBackgroundSubgraph({
        executionId,
        parentNodeExecutionId: 'bg-row-1',
        backgroundRunId: 'bg-run-1',
        workspaceId: 'ws-1',
        workflowId,
        bodyEntryNodeIds: [AGENT],
        input: {},
        variables: { __workspaceId: 'ws-1' },
        nodeOutputCache: {},
        expressionContext: {},
        conversationThread: createEmptyConversationThread(),
        config: { notifyOnFailure: false, maxDurationMs: 0 },
      } as BackgroundExecutionJob);
      await settle();

      expect(rowsOf(SOP).length).toBeGreaterThan(0);
      expect(runtime.runTurn).not.toHaveBeenCalled();
      expect(savedConversations).toHaveLength(0);
      expect(next).not.toHaveBeenCalled();
      expect(statusesOf(SOP)).not.toContain(NodeExecutionStatus.FAILED);
    });
  });

  describe('동기로 부른 서브 워크플로우', () => {
    const SUB_WF = 'sub-wf';
    const inSub = <T extends Partial<Node> | Partial<Edge>>(items: T[]): T[] =>
      items.map((item) => ({ ...item, workflowId: SUB_WF }));
    const call = (id = 'call', over: Partial<Node> = {}) =>
      graphNode(
        id,
        'workflow',
        { workflowId: SUB_WF, mode: 'sync' },
        { category: NodeCategory.LOGIC, ...over },
      );
    const subGraph = () => ({
      nodes: inSub([
        graphNode(
          'trig',
          'manual_trigger',
          {},
          { category: NodeCategory.TRIGGER },
        ),
        sopNode,
        nextNode,
      ]),
      edges: inSub([
        graphEdge('trig', 'out', SOP),
        graphEdge(SOP, 'completed', NEXT),
      ]),
    });

    const runCall = async (): Promise<void> => {
      handlerRegistry.register('workflow', new WorkflowHandler(service));
      register('manual_trigger', () => Promise.resolve(mockOutput({})));
      armGraphs({
        [workflowId]: {
          nodes: [agentNode, call(), errorNode],
          edges: [
            graphEdge(AGENT, 'cond-1', 'call'),
            graphEdge('call', 'error', ON_ERROR),
          ],
        },
        [SUB_WF]: subGraph(),
      });
      await service.execute(workflowId, {}, { workspaceId: 'ws-1' });
      await settle();
    };

    it('턴보다 먼저 호출 체인까지 저장한다', async () => {
      await runCall();

      expect(runtime.runTurn).toHaveBeenCalledTimes(1);
      expect(savedConversations).toHaveLength(1);
      expect(savedConversations[0].resumeCallStack).toMatchObject({
        frames: [{ workflowId: SUB_WF, invokerNodeId: 'call' }],
      });
      expect(lastRowOf(SOP).status).toBe(NodeExecutionStatus.WAITING_FOR_INPUT);
    });

    it('포트로 끝나면 이어서 돌고 끝난 실행에 호출 체인을 남기지 않는다', async () => {
      answers({ outcome: 'completed' });

      await runCall();

      expect(next).toHaveBeenCalledTimes(1);
      expect(eventsOf(ExecutionEventType.EXECUTION_COMPLETED)).toHaveLength(1);
      expect(finalUpdate(ExecutionStatus.COMPLETED)).not.toContain(SUB_WF);
    });

    it('첫 턴의 에러는 호출 노드의 error 포트로 나간다', async () => {
      runtime.runTurn.mockRejectedValue(new Error('boom'));

      await runCall();

      expect(lastRowOf(SOP).status).toBe(NodeExecutionStatus.FAILED);
      expect(onError).toHaveBeenCalledTimes(1);
      expect(finalUpdate(ExecutionStatus.COMPLETED)).not.toContain('frames');
    });

    it('ForEach 본문에서 부른 서브 워크플로우 안에서도 첫 턴을 돌리지 않는다', async () => {
      handlerRegistry.register('foreach', new ForEachHandler(), {
        kind: 'container',
      });
      handlerRegistry.register('workflow', new WorkflowHandler(service));
      register('manual_trigger', () => Promise.resolve(mockOutput({})));
      register('src_step', () => Promise.resolve(mockOutput({ items: [1] })));
      armGraphs({
        [workflowId]: {
          nodes: [
            graphNode('src', 'src_step'),
            agentNode,
            graphNode('each', 'foreach', {
              arrayField: '{{ $node["src"].output.items }}',
            }),
            call('call', { containerId: 'each' }),
          ],
          edges: [
            graphEdge('src', 'out', AGENT),
            graphEdge(AGENT, 'cond-1', 'each'),
            graphEdge('each', 'body', 'call'),
            graphEdge('call', 'out', 'each', { targetPort: 'emit' }),
          ],
        },
        [SUB_WF]: subGraph(),
      });
      await service.execute(workflowId, {}, { workspaceId: 'ws-1' });
      await settle();

      expect(rowsOf(SOP).length).toBeGreaterThan(0);
      expect(runtime.runTurn).not.toHaveBeenCalled();
    });
  });

  describe('AI 에이전트가 이어받은 첫 턴', () => {
    const B = 'node-agent-b';
    const C = 'node-agent-c';
    const chat = jest.fn();
    const resolveConfig = jest.fn();

    const agentConfig: Json = {
      mode: 'multi_turn',
      model: 'gpt-4o',
      systemPrompt: '도와준다',
      conditions: [{ id: 'refund', label: '환불', prompt: '환불을 원하면' }],
      carryOverMessage: true,
    };
    const from = graphNode(AGENT, 'from_agent');
    const agent = (id: string, config: Json = agentConfig) =>
      graphNode(id, 'ai_agent', config, { category: NodeCategory.AI });
    const PASS = [
      graphEdge(AGENT, 'cond-1', B),
      graphEdge(B, 'refund', NEXT),
      graphEdge(B, 'error', ON_ERROR),
    ];
    const runAgent = (config?: Json): Promise<void> =>
      run([from, agent(B, config), nextNode, errorNode], PASS);

    const usage = { inputTokens: 7, outputTokens: 3, totalTokens: 10 };
    const says = (content = REPLY) => ({
      content,
      usage,
      model: 'gpt-4o',
      finishReason: 'stop',
    });
    /** 조건 포트로 나가는 응답 */
    const leaves = {
      ...says(''),
      finishReason: 'tool_calls',
      toolCalls: [{ id: 'c1', name: 'cond_refund', arguments: '{}' }],
    };
    const waitingsOf = (nodeId: string): number =>
      statusesOf(nodeId).filter(
        (status) => status === NodeExecutionStatus.WAITING_FOR_INPUT,
      ).length;

    beforeEach(() => {
      chat.mockReset().mockResolvedValue(says());
      resolveConfig.mockReset().mockResolvedValue({
        id: 'cfg-1',
        provider: 'openai',
        defaultModel: 'gpt-4o',
      });
      agentLeaves(MESSAGE, 'from_agent');
      handlerRegistry.register(
        'ai_agent',
        new AiAgentHandler(
          { chat, resolveConfig, embed: jest.fn() } as never,
          [],
          undefined,
          h.conversationThreadService,
        ),
      );
    });

    it('고객이 다시 적지 않아도 답하고 대기한다', async () => {
      await runAgent();

      expect(chat).toHaveBeenCalledTimes(1);
      expect(waitingsOf(B)).toBe(1);
      expect(resultOf(outputOf(B))).toMatchObject({
        message: REPLY,
        turnCount: 1,
      });
      expect(threadOf()).toEqual([
        ['ai_user', MESSAGE],
        ['ai_assistant', REPLY],
      ]);
      expect(eventsOf(ExecutionEventType.USER_MESSAGE)).toHaveLength(0);
      expect(eventsOf(ExecutionEventType.AI_MESSAGE)).toHaveLength(1);
      expect(
        eventsOf(ExecutionEventType.EXECUTION_WAITING_FOR_INPUT),
      ).toHaveLength(1);
    });

    it('재개 스냅샷에는 이어받는 중이라는 표지가 있고 대기 체크포인트에는 메시지만 남는다', async () => {
      await runAgent();

      const [[, { outputData }]] = h.mockNodeExecutionRepo.update.mock
        .calls as [[unknown, { outputData: Json }]];
      expect(outputData).toMatchObject({
        status: 'resumed',
        _resumeCheckpoint: { carriedOver: true, carriedMessage: CARRIED },
      });
      const checkpoint = outputOf(B)._resumeCheckpoint as Json;
      expect(checkpoint.carriedMessage).toEqual(CARRIED);
      expect(checkpoint).not.toHaveProperty('carriedOver');
      expect(JSON.stringify(outputOf(B))).not.toContain('firstTurnInput');
    });

    it('조건 포트로 나가면 대기 없이 다음 노드를 돌린다', async () => {
      chat.mockResolvedValue(leaves);

      await runAgent();

      expect(waitingsOf(B)).toBe(0);
      expect(resultOf(outputOf(B)).carriedMessage).toEqual(CARRIED);
      expect(next).toHaveBeenCalledTimes(1);
      expect(eventsOf(ExecutionEventType.EXECUTION_COMPLETED)).toHaveLength(1);
    });

    it.each([
      ['설정을 끄면', { ...agentConfig, carryOverMessage: false }],
      ['설정이 없으면', { ...agentConfig, carryOverMessage: undefined }],
    ])('%s 고객 메시지를 기다린다', async (_name, config) => {
      await runAgent(config);

      expect(chat).not.toHaveBeenCalled();
      expect(waitingsOf(B)).toBe(1);
      const checkpoint = outputOf(B)._resumeCheckpoint;
      expect(checkpoint).not.toHaveProperty('carriedOver');
      expect(checkpoint).not.toHaveProperty('carriedMessage');
    });

    it('서로 넘기는 두 에이전트는 고객 메시지 하나로 한 번만 넘긴다', async () => {
      chat.mockResolvedValue(leaves);

      await run(
        [from, agent(B), agent(C)],
        [
          graphEdge(AGENT, 'cond-1', B),
          graphEdge(B, 'refund', C),
          graphEdge(C, 'refund', B),
        ],
      );

      expect(chat).toHaveBeenCalledTimes(1);
      expect(waitingsOf(B)).toBe(0);
      expect(waitingsOf(C)).toBe(1);
      expect(rowsOf(AGENT).at(-1)!.status).toBe(NodeExecutionStatus.COMPLETED);
    });

    it('첫 턴에 들어가기 전에 취소됐으면 LLM 을 부르지 않는다', async () => {
      resolveConfig.mockImplementation(() => {
        cancelled = true;
        return Promise.resolve({ id: 'cfg-1', defaultModel: 'gpt-4o' });
      });

      await runAgent();

      expect(chat).not.toHaveBeenCalled();
      expect(lastRowOf(B).status).toBe(NodeExecutionStatus.CANCELLED);
      expect(next).not.toHaveBeenCalled();
    });

    it('턴을 돌리는 동안 취소되면 다음 노드를 돌리지 않는다', async () => {
      chat.mockImplementation(() => {
        cancelled = true;
        return Promise.resolve(leaves);
      });

      await runAgent();

      expect(chat).toHaveBeenCalledTimes(1);
      expect(next).not.toHaveBeenCalled();
    });

    it('턴을 돌리다 죽으면 재개 스냅샷에서 같은 메시지로 한 번 더 돌린다', async () => {
      chat.mockImplementation(() => new Promise(() => {}));
      await runAgent();
      chat.mockReset().mockResolvedValue(says());

      expect(await replayCrashed(agent(B))).toBe(true);

      expect(chat).toHaveBeenCalledTimes(1);
      expect(threadOf()).toEqual([
        ['ai_user', MESSAGE],
        ['ai_assistant', REPLY],
      ]);
      expect(eventsOf(ExecutionEventType.USER_MESSAGE)).toHaveLength(0);
      const checkpoint = outputOf(B)._resumeCheckpoint as Json;
      expect(checkpoint.carriedMessage).toEqual(CARRIED);
      expect(checkpoint).not.toHaveProperty('carriedOver');
    });

    it('첫 턴의 에러는 보통 턴과 같이 실행을 끝내고 재시도하면 이어서 답한다', async () => {
      chat.mockRejectedValue(
        Object.assign(new Error('Service Unavailable'), { status: 503 }),
      );
      await runAgent();

      expect(lastRowOf(B).status).toBe(NodeExecutionStatus.FAILED);
      expect(onError).not.toHaveBeenCalled();
      expect(eventsOf(ExecutionEventType.EXECUTION_FAILED)).toHaveLength(1);
      expect(outputOf(B)._retryState).toMatchObject({
        lastUserMessage: MESSAGE,
        carriedOver: true,
        carriedMessage: CARRIED,
      });

      chat.mockReset().mockResolvedValue(says());
      await retryFailed(agent(B));

      expect(chat).toHaveBeenCalledTimes(1);
      expect(customerTurns()).toEqual([['ai_user', MESSAGE]]);
      expect(eventsOf(ExecutionEventType.USER_MESSAGE)).toHaveLength(0);
      expect(eventsOf(ExecutionEventType.AI_MESSAGE)).toHaveLength(1);
      expect(h.dbExecutionStatus).toBe(ExecutionStatus.WAITING_FOR_INPUT);
    });

    it('이어받을 수 없는 자리(ForEach 본문)에서는 첫 턴을 돌리지 않는다', async () => {
      handlerRegistry.register('foreach', new ForEachHandler(), {
        kind: 'container',
      });
      register('src_step', () => Promise.resolve(mockOutput({ items: [1] })));

      await run(
        [
          graphNode('src', 'src_step'),
          from,
          graphNode('each', 'foreach', {
            arrayField: '{{ $node["src"].output.items }}',
          }),
          { ...agent(B), containerId: 'each' },
        ],
        [
          graphEdge('src', 'out', AGENT),
          graphEdge(AGENT, 'cond-1', 'each'),
          graphEdge('each', 'body', B),
          graphEdge(B, 'refund', 'each', { targetPort: 'emit' }),
        ],
      );

      expect(rowsOf(B).length).toBeGreaterThan(0);
      expect(chat).not.toHaveBeenCalled();
    });
  });
});
