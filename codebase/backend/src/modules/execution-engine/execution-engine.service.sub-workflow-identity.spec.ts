import {
  Execution,
  ExecutionStatus,
} from '../executions/entities/execution.entity';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import { Edge } from '../edges/entities/edge.entity';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import { NodeHandler } from '../../nodes/core/node-handler.interface';
import {
  CALL_STACK_SCHEMA_VERSION,
  type ResumeCallStack,
} from '../../shared/execution-resume/resume-call-stack.types';
import {
  SOP_RUNNER_STATE_VERSION,
  createInitialSopRunnerState,
} from '../sop/runner';
import { mockOutput } from './__test__/mock-output';
import { graphEdge, graphNode } from './__test-utils__/graph-fixtures';
import {
  type EngineServiceHarness,
  createEngineServiceHarness,
  executionId,
} from './__test-utils__/engine-service-harness';

/**
 * 서브 워크플로우 안의 SOP 노드가 대기한 뒤 이어질 때도 바깥 실행의 고객 식별을 보이지 않는다(REQ-SUBWF-032).
 *
 * 재개 상태의 `principal` · `identity` 와 평가한 노드 설정은 체크포인트에 없어 턴마다 실행 입력에서 다시 만든다. 엔진은
 * `context.recursionDepth` 로 가릴지 정하므로 재개 상태를 만들기 전에 깊이를 서브 워크플로우의 값으로 올려야 한다.
 * 첫 진입은 `execution-engine.service.sub-workflow.spec.ts`, 마지막 턴 재시도는
 * `execution-engine.service.retry-sub-workflow.spec.ts` 가 본다.
 *
 * 엔진 메서드는 바꿔치지 않고 끝까지 돌린다. 저장소만 하네스의 mock 이다.
 */
describe('대기한 뒤 이어지는 SOP 노드의 고객 식별', () => {
  const TOP_WF = 'top-wf';
  const MID_WF = 'mid-wf';
  const SUB_WF = 'sub-wf';
  const WAITING_ROW = 'ne-sop';

  const IDENTITY = {
    userId: 'member-1',
    verified: true,
    method: 'hmac',
    source: { service: 'cafe24', mallId: 'shop1' },
  };

  type Frames = ResumeCallStack['frames'];
  type Internals = {
    rehydrateAndResume: (
      executionId: string,
      nodeExecutionId: string,
      payload: unknown,
    ) => Promise<void>;
    redriveStuckExecution: (executionId: string) => Promise<void>;
  };

  const ONE_FRAME: Frames = [
    { workflowId: SUB_WF, invokerNodeId: 'wf-top', recursionDepth: 1 },
  ];
  const TWO_FRAMES: Frames = [
    { workflowId: MID_WF, invokerNodeId: 'wf-top', recursionDepth: 1 },
    { workflowId: SUB_WF, invokerNodeId: 'wf-mid', recursionDepth: 2 },
  ];

  let h: EngineServiceHarness;
  let sopHandler: { processMultiTurnMessage: jest.Mock };

  const chain = (wf: string, nodes: Partial<Node>[]) => ({
    nodes: nodes.map((n) => ({ ...n, workflowId: wf })),
    edges: nodes
      .slice(1)
      .map((n, i) =>
        graphEdge(
          nodes[i].id as string,
          nodes[i].type === 'sop_agent' ? 'user_ended' : 'out',
          n.id as string,
          { workflowId: wf },
        ),
      ),
  });
  const sopNode = () =>
    graphNode(
      'sop',
      'sop_agent',
      { note: 'member={{ $trigger.identity.userId }}' },
      { category: NodeCategory.AI },
    );
  const call = (id: string, target: string) =>
    graphNode(id, 'workflow', { workflowId: target, mode: 'sync' });
  const leaf = (id: string) => graphNode(id, 'f_leaf');

  const armGraphs = (
    ...graphs: { nodes: Partial<Node>[]; edges: Partial<Edge>[] }[]
  ) => {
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

  /** 대기 봉투. `resumed` 면 고객의 답을 받고 턴을 돌리던 중의 스냅샷이다. */
  const sopEnvelope = (status: 'waiting_for_input' | 'resumed') => ({
    config: {},
    output: {
      result: {
        messages: [
          { role: 'assistant', content: 'ack' },
          ...(status === 'resumed' ? [{ role: 'user', content: 'reply' }] : []),
        ],
      },
      ...(status === 'resumed'
        ? {
            interaction: {
              type: 'message_received',
              data: { content: 'reply', role: 'user' },
              receivedAt: 'now',
            },
          }
        : {}),
    },
    meta: { interactionType: 'ai_conversation' },
    status,
    _resumeCheckpoint: {
      sopStateVersion: SOP_RUNNER_STATE_VERSION,
      state: createInitialSopRunnerState(),
      sessionId: 'sess-1',
      tokens: { input: 1, output: 2, total: 3, thinking: 0 },
      turnDebugHistory: [],
      messages: [{ role: 'assistant', content: 'ack' }],
      turnCount: 1,
    },
  });

  /** 실행 행과 노드 실행 행을 심는다. 호출 노드 행은 안쪽이 대기하는 동안 `running` 이다. */
  const seed = (
    frames: Frames,
    executionStatus: ExecutionStatus,
    sopRow: Partial<NodeExecution>,
  ) => {
    armGraphs(
      chain(SUB_WF, [sopNode(), leaf('sub-after')]),
      chain(MID_WF, [call('wf-mid', SUB_WF), leaf('mid-after')]),
      frames.length > 0
        ? chain(TOP_WF, [
            call('wf-top', frames[0].workflowId),
            leaf('top-after'),
          ])
        : chain(TOP_WF, [sopNode(), leaf('top-after')]),
    );
    const execution: Partial<Execution> = {
      id: executionId,
      workflowId: TOP_WF,
      status: executionStatus,
      startedAt: new Date(),
      recursionDepth: 0,
      inputData: {
        __triggerSource: 'webhook',
        body: { message: 'hi' },
        identity: IDENTITY,
      },
      resumeCallStack:
        frames.length > 0
          ? { version: CALL_STACK_SCHEMA_VERSION, frames }
          : null,
    };
    h.dbExecutionStatus = executionStatus;
    h.mockExecutionRepo.findOneBy.mockImplementation(() =>
      Promise.resolve({ ...execution, status: h.dbExecutionStatus }),
    );

    const rows = frames.map((frame, i): Partial<NodeExecution> => ({
      id: `ne-${frame.invokerNodeId}`,
      executionId,
      nodeId: frame.invokerNodeId,
      status: NodeExecutionStatus.RUNNING,
      parentNodeExecutionId:
        i === 0 ? null : `ne-${frames[i - 1].invokerNodeId}`,
      startedAt: new Date(),
    }));
    rows.push({
      id: WAITING_ROW,
      executionId,
      nodeId: 'sop',
      parentNodeExecutionId: rows.at(-1)?.id ?? null,
      inputData: {},
      startedAt: new Date(),
      ...sopRow,
    });
    h.mockNodeExecutionRepo.findOneBy = jest.fn(({ id }: { id: string }) =>
      Promise.resolve(rows.find((r) => r.id === id) ?? null),
    );
    h.mockNodeExecutionRepo.find.mockImplementation(
      ({ where }: { where: Partial<NodeExecution> }) =>
        Promise.resolve(rows.filter((r) => r.status === where.status)),
    );
    h.mockNodeExecutionRepo.update = jest
      .fn()
      .mockResolvedValue({ affected: 1 });
  };

  /** 대기 중인 노드에 고객이 답한다. */
  const answer = async (frames: Frames) => {
    seed(frames, ExecutionStatus.WAITING_FOR_INPUT, {
      status: NodeExecutionStatus.WAITING_FOR_INPUT,
      outputData: sopEnvelope('waiting_for_input'),
    });
    await (h.service as unknown as Internals).rehydrateAndResume(
      executionId,
      WAITING_ROW,
      { type: 'ai_message', message: 'reply' },
    );
  };

  /** 답을 받고 턴을 돌리던 서버가 죽은 뒤 부팅 복구가 그 턴을 다시 돌린다. */
  const recover = async (frames: Frames) => {
    seed(frames, ExecutionStatus.RUNNING, {
      status: NodeExecutionStatus.RUNNING,
      outputData: sopEnvelope('resumed'),
    });
    await (h.service as unknown as Internals).redriveStuckExecution(
      executionId,
    );
  };

  /** 이어진 턴이 받은 재개 상태 */
  const resumedState = () => {
    expect(sopHandler.processMultiTurnMessage).toHaveBeenCalledTimes(1);
    const [message, state] = sopHandler.processMultiTurnMessage.mock
      .calls[0] as [string, Record<string, unknown>];
    expect(message).toBe('reply');
    return state;
  };

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    const handler = {
      validate: () => ({ valid: true, errors: [] }),
      // 부팅 복구가 턴을 다시 돌리지 않고 노드를 처음부터 돌리면 여기로 온다.
      execute: jest.fn(() => Promise.reject(new Error('must not restart'))),
      processMultiTurnMessage: jest.fn(() =>
        Promise.resolve({
          config: {},
          output: {
            result: { messages: [], turnCount: 2, endReason: 'user_ended' },
          },
          meta: { interactionType: 'ai_conversation' },
          port: 'user_ended',
          status: 'ended',
        }),
      ),
      endMultiTurnConversation: jest.fn(),
    };
    sopHandler = handler;
    h.handlerRegistry.register('sop_agent', handler as unknown as NodeHandler);
    h.handlerRegistry.register('f_leaf', {
      validate: () => ({ valid: true, errors: [] }),
      execute: jest.fn(() => Promise.resolve(mockOutput({ ran: true }))),
    });
  });

  describe.each([
    ['고객이 답해 재개한 턴', answer],
    ['부팅 복구가 다시 돌린 턴', recover],
  ])('%s', (_name, drive) => {
    it.each([
      ['한 단계', ONE_FRAME],
      ['두 단계', TWO_FRAMES],
    ])(
      '서브 워크플로우(%s) 안의 SOP 노드에는 고객 식별을 보이지 않는다',
      async (_depth, frames) => {
        await drive(frames);

        const state = resumedState();
        expect(state).toMatchObject({ principal: null, identity: null });
        expect(JSON.stringify(state.sopNodeConfig)).not.toContain(
          IDENTITY.userId,
        );
      },
    );

    it('맨 바깥 그래프의 SOP 노드에는 그대로 보인다', async () => {
      await drive([]);

      expect(resumedState()).toMatchObject({
        principal: {
          userId: IDENTITY.userId,
          method: IDENTITY.method,
          source: IDENTITY.source,
        },
        identity: IDENTITY,
        sopNodeConfig: { note: 'member=member-1' },
      });
    });
  });
});
