import { ExecutionEngineService } from './execution-engine.service';
import {
  CREDENTIAL_CONTEXT_FIELDS,
  resumeCheckpointSchema,
} from './utils/resume-state.schema';
import { NodeHandlerRegistry } from '../../nodes/core/node-handler.registry';
import type {
  ExecutionContext,
  NodeHandler,
} from '../../nodes/core/node-handler.interface';
import {
  NodeExecution,
  NodeExecutionStatus,
} from '../node-executions/entities/node-execution.entity';
import { ExecutionStatus } from '../executions/entities/execution.entity';
import { Node, NodeCategory } from '../nodes/entities/node.entity';
import { EdgeType } from '../edges/entities/edge.entity';
import {
  type EngineServiceHarness,
  createEngineServiceHarness,
  executionId,
  flushPromises,
  workflowId,
} from './__test-utils__/engine-service-harness';
import { armSlowPathResume } from './__test-utils__/engine-service-resume-drive';
import { SopAgentHandler } from '../../nodes/ai/sop-agent/sop-agent.handler';
import { SOP_CHECKPOINT_KEYS } from '../../nodes/ai/sop-agent/sop-agent-checkpoint';
import type {
  SopNodeRuntimePort,
  SopNodeTurnRequest,
} from '../sop/node/sop-node-runtime';
import {
  SOP_RUNNER_STATE_VERSION,
  createInitialSopRunnerState,
  type SopCase,
  type SopTurnResult,
} from '../sop/runner';
import { FormValidationError } from './workflow-errors';
import { PARK_RELEASED } from '../../shared/execution-resume/process-turn-result';
import type { ExpressionContext as EngineContext } from '@workflow/expression-engine';

/**
 * ExecutionEngineService 단위 테스트: SOP 에이전트 노드의 principal · identity 전달 · 재개 체크포인트 · 재개 재구성.
 *
 * 근거: [실행 맥락 「노드 핸들러 맥락」](CLE-EXEC-CONTEXT), [SOP 노드 「재개 체크포인트」 · 「턴 처리」](CLE-NODE-SOP-EXEC).
 * 서비스 구성과 mock 레포지토리는 `__test-utils__/engine-service-harness.ts` 공용 하네스가 만든다.
 */

const BOOK_ID = '11111111-1111-4111-8111-111111111111';
const SOP_NODE_ID = 'node-sop';

const VERIFIED_IDENTITY = {
  userId: 'member-1',
  verified: true,
  method: 'hmac',
  source: { service: 'cafe24', mallId: 'shop1' },
};
const PRINCIPAL = {
  userId: 'member-1',
  method: 'hmac',
  source: { service: 'cafe24', mallId: 'shop1' },
};
/** 서명 검증에 실패한 결과. principal 은 없고 identity 는 사유까지 그대로 넘어간다. */
const FAILED_IDENTITY = {
  userId: null,
  verified: false,
  method: null,
  source: null,
  reason: 'bad_signature',
};
/** 웹채팅 시작처럼 웹훅 어댑터가 검증 결과를 실은 실행 입력 */
const WEBHOOK_INPUT = {
  __triggerSource: 'webhook',
  body: { message: 'hi' },
  identity: VERIFIED_IDENTITY,
};

type CheckpointSubject = {
  buildResumeCheckpoint: (
    s: Record<string, unknown> | undefined,
  ) => Record<string, unknown> | undefined;
  buildRetryReentryState: (
    execution: unknown,
    node: unknown,
    context: unknown,
    retryState: Record<string, unknown>,
    opts?: {
      resumeMode?: boolean;
      nodeExecutionId?: string;
      outOfScopePortConnected?: boolean;
    },
  ) => { resumeState: Record<string, unknown>; initialAction: unknown };
  contextService: {
    createContext: (
      id: string,
      wf: string,
      opts?: {
        initialVariables?: Record<string, unknown>;
        triggerData?: Record<string, unknown>;
        recursionDepth?: number;
      },
    ) => unknown;
  };
};

function sopCheckpointFields(): Record<string, unknown> {
  return {
    sopStateVersion: SOP_RUNNER_STATE_VERSION,
    state: createInitialSopRunnerState(),
    sessionId: 'sess-1',
    tokens: { input: 1, output: 2, total: 3, thinking: 0 },
    turnDebugHistory: [{ turnIndex: 1, totalDurationMs: 5 }],
  };
}

function turnResult(): SopTurnResult {
  const state = createInitialSopRunnerState();
  return {
    state: { ...state, counters: { ...state.counters, turns: 1 } },
    reply: { text: '무엇을 도와드릴까요?', cards: [], choices: [], asking: [] },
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
  };
}

describe('ExecutionEngineService — SOP 에이전트 노드', () => {
  let h: EngineServiceHarness;
  let service: ExecutionEngineService;
  let handlerRegistry: NodeHandlerRegistry;
  let mockNodeExecutionRepo: Record<string, jest.Mock>;
  let mockNodeRepo: Record<string, jest.Mock>;
  let mockEdgeRepo: Record<string, jest.Mock>;

  beforeEach(async () => {
    h = await createEngineServiceHarness();
    ({
      service,
      handlerRegistry,
      mockNodeExecutionRepo,
      mockNodeRepo,
      mockEdgeRepo,
    } = h);
  });

  const subject = () => service as unknown as CheckpointSubject;

  describe('buildResumeCheckpoint', () => {
    it('SOP 필드를 싣고 메모리 전용 principal · 평가한 설정은 뺀다', () => {
      const checkpoint = subject().buildResumeCheckpoint({
        ...sopCheckpointFields(),
        messages: [{ role: 'user', content: 'hi' }],
        turnCount: 1,
        principal: PRINCIPAL,
        sopNodeConfig: { procedureBookId: BOOK_ID },
        workspaceId: 'ws-1',
        rawConfig: { procedureBookId: BOOK_ID },
      });
      expect(checkpoint).toBeDefined();
      for (const key of SOP_CHECKPOINT_KEYS) {
        expect(checkpoint).toHaveProperty(key);
      }
      expect(checkpoint?.state).toEqual(createInitialSopRunnerState());
      // 열거한 키 밖의 값이 섞이면 strict 파싱이 실패한다.
      expect(
        resumeCheckpointSchema.strict().safeParse(checkpoint).success,
      ).toBe(true);
      for (const field of CREDENTIAL_CONTEXT_FIELDS) {
        expect(checkpoint).not.toHaveProperty(field);
      }
      expect(CREDENTIAL_CONTEXT_FIELDS).toEqual(
        expect.arrayContaining(['principal', 'sopNodeConfig']),
      );
    });

    it('runner 상태 형식 버전이 없으면(ai_agent · IE) SOP 필드를 싣지 않는다', () => {
      const checkpoint = subject().buildResumeCheckpoint({
        messages: [],
        turnCount: 1,
        sessionId: 'not-sop',
        tokens: { input: 1, output: 1, total: 2, thinking: 0 },
      });
      expect(checkpoint).not.toHaveProperty('sessionId');
      expect(checkpoint).not.toHaveProperty('tokens');
      expect(checkpoint).not.toHaveProperty('sopStateVersion');
    });
  });

  describe('buildRetryReentryState', () => {
    function reenter(
      checkpoint: Record<string, unknown>,
      triggerData?: Record<string, unknown>,
      type = 'sop_agent',
      opts: { outOfScopePortConnected?: boolean } = {},
      recursionDepth?: number,
    ): Record<string, unknown> {
      const cp = subject();
      const ctx = cp.contextService.createContext('exec-sop-1', 'wf-1', {
        initialVariables: { __workspaceId: 'ws-1' },
        ...(triggerData ? { triggerData } : {}),
        ...(recursionDepth === undefined ? {} : { recursionDepth }),
      });
      return cp.buildRetryReentryState(
        { id: 'exec-sop-1', workflowId: 'wf-1', startedAt: new Date() },
        {
          id: SOP_NODE_ID,
          type,
          config: { procedureBookId: BOOK_ID, maxTurns: 5 },
        },
        ctx,
        { schemaVersion: 1, messages: [], turnCount: 1, ...checkpoint },
        { resumeMode: true, nodeExecutionId: 'ne-sop', ...opts },
      ).resumeState;
    }

    it('실행 입력의 검증 결과로 principal 을, 노드 설정으로 평가한 설정을 다시 만든다', () => {
      const resume = reenter(sopCheckpointFields(), {
        identity: VERIFIED_IDENTITY,
      });
      expect(resume).toMatchObject({
        principal: PRINCIPAL,
        identity: VERIFIED_IDENTITY,
        sopNodeConfig: { procedureBookId: BOOK_ID, maxTurns: 5 },
        sopStateVersion: SOP_RUNNER_STATE_VERSION,
        sessionId: 'sess-1',
        workspaceId: 'ws-1',
        nodeExecutionId: 'ne-sop',
        executionId: 'exec-sop-1',
      });
    });

    // 근거: CLE-SOP-TURN-RESIL. 고객 메시지가 없는 턴이라 결정을 저장된 요청에서 다시 읽게 요청 ID 만 넘긴다.
    it('담당자의 결정을 반영하던 턴을 다시 돌릴 때는 요청 ID 로 시작한다', () => {
      const cp = subject();
      const warnSpy = jest.spyOn(
        (service as unknown as { logger: { warn: jest.Mock } }).logger,
        'warn',
      );

      const { resumeState, initialAction } = cp.buildRetryReentryState(
        { id: 'exec-sop-1', workflowId: 'wf-1', startedAt: new Date() },
        { id: SOP_NODE_ID, type: 'sop_agent', config: {} },
        cp.contextService.createContext('exec-sop-1', 'wf-1'),
        {
          messages: [],
          turnCount: 2,
          ...sopCheckpointFields(),
          approval: { approvalRequestId: 'apr-1' },
          retriedNodeExecutionId: 'ne-failed',
          callDepth: 1,
        },
      );

      expect(initialAction).toEqual({
        type: 'sop_approval',
        approvalRequestId: 'apr-1',
      });
      // 재시도에만 쓰는 값은 이어 갈 상태에 남기지 않는다.
      expect(resumeState).not.toHaveProperty('approval');
      expect(resumeState).not.toHaveProperty('retriedNodeExecutionId');
      expect(resumeState).not.toHaveProperty('callDepth');
      expect(warnSpy).not.toHaveBeenCalledWith(
        expect.stringContaining('no lastUserMessage'),
      );
    });

    // 근거: CLE-NODE-SOP-EXEC 「턴 맥락」. identity 는 실행 입력의 값을 바꾸지 않고 넘긴다.
    it('검증에 실패한 identity 도 사유까지 그대로 넘기고 principal 은 null 이다', () => {
      const resume = reenter(sopCheckpointFields(), {
        identity: FAILED_IDENTITY,
      });
      expect(resume.identity).toEqual(FAILED_IDENTITY);
      expect(resume.principal).toBeNull();
    });

    it('실행 입력에 identity 가 없거나 모양이 아니면 identity 는 null 이다', () => {
      expect(reenter(sopCheckpointFields()).identity).toBeNull();
      expect(
        reenter(sopCheckpointFields(), {
          identity: { userId: 'member-1', verified: 'yes' },
        }).identity,
      ).toBeNull();
    });

    it('검증된 고객이 없으면 principal 은 null 이다', () => {
      expect(reenter(sopCheckpointFields()).principal).toBeNull();
      expect(
        reenter(sopCheckpointFields(), {
          identity: { ...VERIFIED_IDENTITY, verified: false, userId: null },
        }).principal,
      ).toBeNull();
    });

    it.each([
      ['형식 버전이 다름', { sopStateVersion: SOP_RUNNER_STATE_VERSION + 1 }],
      ['형식 버전이 없음', { sopStateVersion: undefined }],
      ['상태를 읽을 수 없음', { state: 'broken' }],
    ])('SOP 체크포인트를 읽을 수 없으면 던진다: %s', (_name, patch) => {
      expect(() => reenter({ ...sopCheckpointFields(), ...patch })).toThrow(
        'SOP resume state is unreadable',
      );
    });

    // 근거: CLE-NODE-SOP-EXEC 「턴 맥락」. 연결 여부는 저장하지 않고 재개할 때마다 엔진이 그 턴의 그래프에서 다시 본다.
    it.each([
      ['이어졌다', { outOfScopePortConnected: true }, true],
      ['이어지지 않았다', { outOfScopePortConnected: false }, false],
      ['넘기지 않았다', {}, false],
    ])(
      'out_of_scope 포트 연결 여부를 넘긴 값대로 넣는다: %s',
      (_name, opts, expected) => {
        const resume = reenter(
          // 저장된 값이 남아 있어도 쓰지 않는다.
          { ...sopCheckpointFields(), outOfScopePortConnected: true },
          undefined,
          'sop_agent',
          opts,
        );
        expect(resume.outOfScopePortConnected).toBe(expected);
      },
    );

    // 근거: CLE-SOP-TOOL-SERVICE-WF 「부르기 전」. 깊이가 빠지면 서로 부르는 워크플로우가 한도에 걸리지 않고 끝없이 돈다.
    it('재귀 깊이를 실행 맥락에서 다시 넣는다. 저장된 값은 쓰지 않는다', () => {
      const resume = reenter(
        { ...sopCheckpointFields(), recursionDepth: 0 },
        undefined,
        'sop_agent',
        {},
        6,
      );
      expect(resume.recursionDepth).toBe(6);
    });

    it('다른 노드 타입의 재개 상태에는 재귀 깊이를 넣지 않는다', () => {
      expect(reenter({}, undefined, 'ai_agent', {}, 6)).not.toHaveProperty(
        'recursionDepth',
      );
    });

    it('다른 노드 타입의 재개 상태에는 연결 여부를 넣지 않는다', () => {
      const resume = reenter({}, undefined, 'ai_agent', {
        outOfScopePortConnected: true,
      });
      expect(resume).not.toHaveProperty('outOfScopePortConnected');
    });

    it('다른 노드 타입에는 principal 을 넣지 않는다', () => {
      const resume = reenter({}, { identity: VERIFIED_IDENTITY }, 'ai_agent');
      expect(resume).not.toHaveProperty('principal');
      expect(resume).not.toHaveProperty('identity');
      expect(resume).not.toHaveProperty('sopNodeConfig');
    });
  });

  describe('실행 흐름', () => {
    const sopNode: Partial<Node> = {
      id: SOP_NODE_ID,
      workflowId,
      type: 'sop_agent',
      category: NodeCategory.AI,
      label: 'SOP',
      config: {
        procedureBookId: BOOK_ID,
        llmConfigId: '44444444-4444-4444-8444-444444444444',
      },
      isDisabled: false,
      containerId: undefined,
      toolOwnerId: undefined,
    };

    function fakeRuntime(): jest.Mocked<SopNodeRuntimePort> {
      return {
        check: jest.fn().mockResolvedValue({
          ok: true,
          connections: {},
          workflows: {},
          version: 1,
        }),
        runTurn: jest.fn().mockResolvedValue(turnResult()),
      };
    }

    function savedRows(nodeId: string): Partial<NodeExecution>[] {
      return mockNodeExecutionRepo.save.mock.calls
        .map((call: unknown[]) => call[0] as Partial<NodeExecution>)
        .filter((row) => row?.nodeId === nodeId);
    }

    function useWebhookInput(): void {
      h.mockExecutionRepo.create.mockReturnValue({
        id: executionId,
        workflowId,
        status: ExecutionStatus.PENDING,
        inputData: WEBHOOK_INPUT,
        startedAt: new Date(),
      });
    }

    it('첫 진입에 검증된 고객을 넘기고 대기 체크포인트에는 SOP 필드만 남긴다', async () => {
      useWebhookInput();
      mockNodeRepo.findBy.mockResolvedValue([sopNode]);
      mockEdgeRepo.findBy.mockResolvedValue([]);
      const runtime = fakeRuntime();
      const handler = new SopAgentHandler(runtime);
      const execute = jest.spyOn(handler, 'execute');
      handlerRegistry.register('sop_agent', handler as unknown as NodeHandler);

      await service.execute(workflowId, WEBHOOK_INPUT, {
        workspaceId: 'ws-1',
      });
      await flushPromises();

      expect(runtime.check).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: 'ws-1',
          procedureBookId: BOOK_ID,
        }),
      );
      const waiting = savedRows(SOP_NODE_ID).filter(
        (row) => row.status === NodeExecutionStatus.WAITING_FOR_INPUT,
      );
      expect(waiting.length).toBeGreaterThanOrEqual(1);
      const outputData = waiting[waiting.length - 1].outputData as Record<
        string,
        unknown
      >;
      expect(
        (outputData.output as { result: Record<string, unknown> }).result
          .principal,
      ).toEqual(PRINCIPAL);
      // 핸들러 맥락에는 실행 입력의 identity 를 바꾸지 않은 사본이 들어간다(CLE-NODE-SOP-EXEC 「턴 맥락」).
      const entryCtx = execute.mock.calls[0][2] as unknown as Record<
        string,
        unknown
      >;
      expect(entryCtx.principal).toEqual(PRINCIPAL);
      expect(entryCtx.identity).toEqual(VERIFIED_IDENTITY);
      expect(entryCtx.identity).not.toBe(WEBHOOK_INPUT.identity);
      expect(
        (outputData.output as { result: Record<string, unknown> }).result,
      ).not.toHaveProperty('identity');
      const checkpoint = outputData._resumeCheckpoint as Record<
        string,
        unknown
      >;
      for (const key of SOP_CHECKPOINT_KEYS) {
        expect(checkpoint).toHaveProperty(key);
      }
      expect(checkpoint).not.toHaveProperty('principal');
      expect(checkpoint).not.toHaveProperty('identity');
      expect(checkpoint).not.toHaveProperty('sopNodeConfig');
      expect(
        resumeCheckpointSchema.strict().safeParse(checkpoint).success,
      ).toBe(true);
      expect(outputData).not.toHaveProperty('_resumeState');
    });

    it('재개 턴은 실행 입력에서 principal · identity 를 다시 만들어 runner 턴 맥락에 넣는다', async () => {
      useWebhookInput();
      mockNodeRepo.findBy.mockResolvedValue([sopNode]);
      mockEdgeRepo.findBy.mockResolvedValue([]);
      const runtime = fakeRuntime();
      handlerRegistry.register(
        'sop_agent',
        new SopAgentHandler(runtime) as unknown as NodeHandler,
      );
      await service.execute(workflowId, WEBHOOK_INPUT, {
        workspaceId: 'ws-1',
      });
      await flushPromises();

      armSlowPathResume(h, SOP_NODE_ID, sopNode);
      // 재수화는 실행 행의 입력에서 $trigger 를 다시 만든다. 무장한 실행 행에 웹훅 입력을 싣는다.
      const armed = h.mockExecutionRepo.findOneBy;
      h.mockExecutionRepo.findOneBy = jest.fn(async (...args: unknown[]) => {
        const row = (await armed(...args)) as Record<string, unknown> | null;
        return row ? { ...row, inputData: WEBHOOK_INPUT } : row;
      });
      mockNodeExecutionRepo.save.mockClear();

      await service.continueAiConversation(executionId, '안녕하세요');

      expect(runtime.runTurn).toHaveBeenCalledTimes(1);
      const request = runtime.runTurn.mock.calls[0][0] as SopNodeTurnRequest;
      expect(request.input).toEqual({ kind: 'message', text: '안녕하세요' });
      expect(request.ctx.principal).toEqual(PRINCIPAL);
      // runner 는 이 값을 turn_start.identity 에 싣는다(CLE-SOP-EVAL-TRACE 「이벤트 종류와 필드」).
      expect(request.ctx.identity).toEqual(VERIFIED_IDENTITY);
      expect(request.ctx.workspaceId).toBe('ws-1');
      const rows = savedRows(SOP_NODE_ID);
      const last = rows[rows.length - 1];
      expect(last.status).toBe(NodeExecutionStatus.WAITING_FOR_INPUT);
      const checkpoint = (last.outputData as Record<string, unknown>)
        ._resumeCheckpoint as Record<string, unknown>;
      expect(checkpoint).toMatchObject({
        turnCount: 1,
        sessionId: expect.any(String),
      });
      expect(checkpoint).not.toHaveProperty('principal');
      expect(checkpoint).not.toHaveProperty('identity');
    });

    // 근거: CLE-SOP-TOOL-SERVICE-WF 「부르기 전」. 자식 실행 안의 SOP 노드가 다시 부르는 워크플로우의 깊이는 그 실행의 깊이에서 센다.
    it('실행 행의 재귀 깊이를 재개 턴의 맥락에 넣고 체크포인트에는 남기지 않는다', async () => {
      const atDepth = (row: Record<string, unknown> | null) =>
        row ? { ...row, recursionDepth: 9 } : row;
      h.mockExecutionRepo.create.mockReturnValue(
        atDepth({
          id: executionId,
          workflowId,
          status: ExecutionStatus.PENDING,
          inputData: WEBHOOK_INPUT,
          startedAt: new Date(),
        }),
      );
      mockNodeRepo.findBy.mockResolvedValue([sopNode]);
      mockEdgeRepo.findBy.mockResolvedValue([]);
      const runtime = fakeRuntime();
      handlerRegistry.register(
        'sop_agent',
        new SopAgentHandler(runtime) as unknown as NodeHandler,
      );
      await service.execute(workflowId, WEBHOOK_INPUT, { workspaceId: 'ws-1' });
      await flushPromises();
      armSlowPathResume(h, SOP_NODE_ID, sopNode);
      const armed = h.mockExecutionRepo.findOneBy;
      h.mockExecutionRepo.findOneBy = jest.fn(async (...args: unknown[]) =>
        atDepth((await armed(...args)) as Record<string, unknown> | null),
      );
      mockNodeExecutionRepo.save.mockClear();

      await service.continueAiConversation(executionId, '안녕하세요');

      const request = runtime.runTurn.mock.calls[0][0] as SopNodeTurnRequest;
      expect(request.ctx.recursionDepth).toBe(9);
      const rows = savedRows(SOP_NODE_ID);
      expect(
        (rows[rows.length - 1].outputData as Record<string, unknown>)
          ._resumeCheckpoint,
      ).not.toHaveProperty('recursionDepth');
    });

    // CLE-WEBCHAT-IDENTITY 「트리거 출력 identity」. 단일 노드 실행은 이전 실행의 앞 노드 출력을 되살리므로 웹채팅
    // 실행의 검증 결과가 $input · $node 에 있다. 고객 식별은 실행 입력에서만 읽어 소유자 도구가 옛 고객으로 돌지 않는다.
    it('단일 노드 실행은 되살린 앞 노드 출력의 identity 로 principal 을 만들지 않는다', async () => {
      const triggerNode: Partial<Node> = {
        ...sopNode,
        id: 'node-trigger',
        type: 'manual_trigger',
        category: NodeCategory.TRIGGER,
        label: '트리거',
        config: {},
      };
      const manualInput = { __triggerSource: 'manual' };
      h.mockExecutionRepo.create.mockImplementation(
        (entity: Record<string, unknown>) => ({
          id: executionId,
          workflowId,
          status: ExecutionStatus.PENDING,
          startedAt: new Date(),
          ...entity,
        }),
      );
      mockNodeRepo.findBy.mockResolvedValue([triggerNode, sopNode]);
      mockEdgeRepo.findBy.mockResolvedValue([
        {
          id: 'edge-1',
          workflowId,
          sourceNodeId: 'node-trigger',
          sourcePort: 'out',
          targetNodeId: SOP_NODE_ID,
          targetPort: 'in',
          type: EdgeType.DATA,
        },
      ]);
      // 웹채팅으로 시작한 이전 실행의 트리거 노드 출력이다.
      mockNodeExecutionRepo.find.mockResolvedValueOnce([
        {
          id: 'ne-prev-trigger',
          executionId: 'prev-exec',
          nodeId: 'node-trigger',
          status: NodeExecutionStatus.COMPLETED,
          outputData: {
            config: {},
            output: { body: { message: 'hi' }, identity: VERIFIED_IDENTITY },
          },
          finishedAt: new Date(),
        },
      ]);
      const handler = new SopAgentHandler(fakeRuntime());
      const seen: Array<{ expression: EngineContext; ctx: ExecutionContext }> =
        [];
      const originalExecute = handler.execute.bind(handler);
      jest
        .spyOn(handler, 'execute')
        .mockImplementation((input, config, ctx) => {
          seen.push({
            expression: service['expressionResolver'].buildExpressionContext(
              input,
              ctx,
              new Map([['node-trigger', triggerNode as Node]]),
            ),
            ctx,
          });
          return originalExecute(input, config, ctx);
        });
      handlerRegistry.register('sop_agent', handler as unknown as NodeHandler);

      await service.execute(workflowId, manualInput, {
        workspaceId: 'ws-1',
        executedBy: 'u1',
        singleNodeId: SOP_NODE_ID,
        previousExecutionId: 'prev-exec',
      });
      await flushPromises();
      await flushPromises();

      expect(seen).toHaveLength(1);
      const { expression, ctx } = seen[0];
      // 이전 실행의 값은 앞 노드 출력으로만 보인다.
      expect(expression.$input).toHaveProperty('identity', VERIFIED_IDENTITY);
      expect(expression.$node).toHaveProperty(
        ['트리거', 'output', 'identity'],
        VERIFIED_IDENTITY,
      );
      expect(expression.$trigger).not.toHaveProperty('identity');
      expect(ctx).toMatchObject({ principal: null, identity: null });
    });

    it('다른 노드 타입의 핸들러 맥락에는 principal · identity 가 없다', async () => {
      useWebhookInput();
      const plainNode: Partial<Node> = {
        ...sopNode,
        id: 'node-plain',
        type: 'plain_probe',
        category: NodeCategory.DATA,
        config: {},
      };
      mockNodeRepo.findBy.mockResolvedValue([plainNode]);
      mockEdgeRepo.findBy.mockResolvedValue([]);
      const seen: ExecutionContext[] = [];
      handlerRegistry.register('plain_probe', {
        validate: () => ({ valid: true, errors: [] }),
        execute: jest.fn(
          async (_i: unknown, _c: unknown, ctx: ExecutionContext) => {
            seen.push(ctx);
            return { config: {}, output: {}, meta: {}, status: 'completed' };
          },
        ),
      } as unknown as NodeHandler);

      await service.execute(workflowId, WEBHOOK_INPUT, {
        workspaceId: 'ws-1',
      });
      await flushPromises();

      expect(seen).toHaveLength(1);
      expect(seen[0].triggerData?.identity).toEqual(VERIFIED_IDENTITY);
      expect(seen[0]).not.toHaveProperty('principal');
      expect(seen[0]).not.toHaveProperty('identity');
    });

    // 근거: CLE-NODE-SOP-EXEC 「턴 맥락」 · 「실시간 이벤트」. 연결 여부는 그 턴 뒤에 따라갈 그래프에서 본다.
    describe('범위 밖 문의 포트의 연결 여부', () => {
      const oosNode: Partial<Node> = {
        ...sopNode,
        config: { ...sopNode.config, outOfScopePort: true },
      };
      const nextNode: Partial<Node> = {
        ...sopNode,
        id: 'node-next',
        type: 'next_step',
        category: NodeCategory.DATA,
        label: '다음',
        config: {},
      };

      function edge(
        sourceNodeId: string,
        sourcePort: string,
        targetNodeId: string,
      ): Record<string, unknown> {
        return {
          id: `${sourceNodeId}-${sourcePort}-${targetNodeId}`,
          workflowId,
          sourceNodeId,
          sourcePort,
          targetNodeId,
          targetPort: 'in',
          type: EdgeType.DATA,
        };
      }

      function registerHandlers(runtime: SopNodeRuntimePort): {
        sop: jest.SpyInstance;
        next: jest.Mock;
      } {
        const handler = new SopAgentHandler(runtime);
        const sop = jest.spyOn(handler, 'execute');
        const next = jest.fn().mockResolvedValue({ config: {}, output: {} });
        handlerRegistry.register(
          'sop_agent',
          handler as unknown as NodeHandler,
        );
        handlerRegistry.register('next_step', {
          validate: jest.fn().mockReturnValue({ valid: true, errors: [] }),
          execute: next,
        } as unknown as NodeHandler);
        return { sop, next };
      }

      async function start(
        nodes: Partial<Node>[],
        edges: Record<string, unknown>[],
      ): Promise<void> {
        useWebhookInput();
        mockNodeRepo.findBy.mockResolvedValue(nodes);
        mockEdgeRepo.findBy.mockResolvedValue(edges);
        await service.execute(workflowId, WEBHOOK_INPUT, {
          workspaceId: 'ws-1',
        });
        await flushPromises();
      }

      function contextFieldOf(spy: jest.SpyInstance | jest.Mock): unknown {
        return (spy.mock.calls[0][2] as Record<string, unknown>)
          .outOfScopePortConnected;
      }

      it.each([
        [
          '이어진 포트',
          [edge(SOP_NODE_ID, 'out_of_scope', 'node-next')],
          [oosNode, nextNode],
          true,
        ],
        [
          '다른 포트만 이어짐',
          [edge(SOP_NODE_ID, 'completed', 'node-next')],
          [oosNode, nextNode],
          false,
        ],
        ['연결선 없음', [], [oosNode], false],
        [
          '비활성 노드로만 이어짐(연결선이 있으면 이어진 것이다)',
          [edge(SOP_NODE_ID, 'out_of_scope', 'node-next')],
          [oosNode, { ...nextNode, isDisabled: true }],
          true,
        ],
      ])(
        '첫 진입의 노드 맥락에 싣는다: %s',
        async (_name, edges, nodes, expected) => {
          const { sop } = registerHandlers(fakeRuntime());
          await start(nodes, edges);
          expect(sop).toHaveBeenCalledTimes(1);
          expect(contextFieldOf(sop)).toBe(expected);
        },
      );

      it('앞 노드로 되돌아가는 연결선도 이어진 것으로 본다', async () => {
        const { sop, next } = registerHandlers(fakeRuntime());
        await start(
          [nextNode, oosNode],
          [
            edge('node-next', 'out', SOP_NODE_ID),
            edge(SOP_NODE_ID, 'out_of_scope', 'node-next'),
          ],
        );
        expect(next).toHaveBeenCalledTimes(1);
        expect(contextFieldOf(sop)).toBe(true);
        // 다른 노드의 맥락에는 이 필드가 없다.
        expect(next.mock.calls[0][2]).not.toHaveProperty(
          'outOfScopePortConnected',
        );
      });

      it.each([
        [
          '대기하는 동안 이었으면 이어진 것으로 돈다',
          [],
          [edge(SOP_NODE_ID, 'out_of_scope', 'node-next')],
          true,
        ],
        [
          '대기하는 동안 끊었으면 이어지지 않은 것으로 돈다',
          [edge(SOP_NODE_ID, 'out_of_scope', 'node-next')],
          [],
          undefined,
        ],
      ])(
        '재개할 때마다 그래프에서 다시 본다: %s',
        async (_name, before, after, expected) => {
          const runtime = fakeRuntime();
          registerHandlers(runtime);
          await start([oosNode, nextNode], before);
          armSlowPathResume(h, SOP_NODE_ID, oosNode);
          mockEdgeRepo.findBy.mockResolvedValue(after);

          await service.continueAiConversation(executionId, '안녕하세요');

          expect(runtime.runTurn).toHaveBeenCalledTimes(1);
          const request = runtime.runTurn.mock
            .calls[0][0] as SopNodeTurnRequest;
          expect(request.ctx.outOfScopeAllowed).toBe(expected);
          // 저장하는 체크포인트에는 남기지 않는다.
          const rows = savedRows(SOP_NODE_ID);
          expect(
            (rows[rows.length - 1].outputData as Record<string, unknown>)
              ._resumeCheckpoint,
          ).not.toHaveProperty('outOfScopePortConnected');
        },
      );

      it('서브 워크플로우 안에서 재개하면 서브 워크플로우의 그래프에서 본다', async () => {
        const SUB_WORKFLOW_ID = 'wf-sub';
        const subNode = {
          ...oosNode,
          workflowId: SUB_WORKFLOW_ID,
        } as Node;
        mockNodeRepo.findBy.mockImplementation(
          async (where: { workflowId: string }) =>
            where.workflowId === SUB_WORKFLOW_ID ? [subNode, nextNode] : [],
        );
        mockEdgeRepo.findBy.mockImplementation(
          async (where: { workflowId: string }) =>
            where.workflowId === SUB_WORKFLOW_ID
              ? [edge(SOP_NODE_ID, 'out_of_scope', 'node-next')]
              : [],
        );
        const nested = service as unknown as {
          driveCallStackResume: (
            execution: unknown,
            context: unknown,
            opts: Record<string, unknown>,
          ) => Promise<void>;
          dispatchResumeTurn: (
            ctx: Record<string, unknown>,
          ) => Promise<unknown>;
        };
        const dispatch = jest
          .spyOn(nested, 'dispatchResumeTurn')
          .mockResolvedValue(PARK_RELEASED);

        await nested.driveCallStackResume(
          { id: executionId, workflowId, status: ExecutionStatus.RUNNING },
          subject().contextService.createContext(executionId, workflowId),
          {
            node: subNode,
            nodeExec: { id: 'ne-sub', parentNodeExecutionId: 'ne-call' },
            callStack: {
              version: 1,
              frames: [
                {
                  workflowId: SUB_WORKFLOW_ID,
                  invokerNodeId: 'node-call',
                  recursionDepth: 1,
                },
              ],
            },
            isAiConversation: true,
          },
        );

        expect(dispatch.mock.calls[0][0]).toMatchObject({
          outOfScopePortConnected: true,
        });
      });

      it('out_of_scope 로 끝난 턴은 응답 이벤트를 보내지 않고 이어진 노드를 실행한다', async () => {
        const runtime = fakeRuntime();
        const { next } = registerHandlers(runtime);
        await start(
          [oosNode, nextNode],
          [edge(SOP_NODE_ID, 'out_of_scope', 'node-next')],
        );
        armSlowPathResume(h, SOP_NODE_ID, oosNode);
        h.mockWebsocketService.emitExecutionEvent.mockClear();
        const base = turnResult();
        runtime.runTurn.mockResolvedValue({
          ...base,
          outcome: 'out_of_scope',
          reply: { ...base.reply, text: '' },
          customerMessage: '매장은 어디예요?\n주차되나요?',
        });

        await service.continueAiConversation(executionId, '주차되나요?');

        const types = h.mockWebsocketService.emitExecutionEvent.mock.calls.map(
          (call: unknown[]) => call[1],
        );
        expect(types).toContain('execution.user_message');
        expect(types).not.toContain('execution.ai_message');
        const rows = savedRows(SOP_NODE_ID);
        expect(rows[rows.length - 1]).toMatchObject({
          status: NodeExecutionStatus.COMPLETED,
          outputData: {
            port: 'out_of_scope',
            output: {
              result: {
                endReason: 'out_of_scope',
                customerMessage: '매장은 어디예요?\n주차되나요?',
              },
            },
          },
        });
        expect(next).toHaveBeenCalledTimes(1);
      });

      it('응답이 있는 종료 턴은 전처럼 응답 이벤트를 보낸다', async () => {
        const runtime = fakeRuntime();
        registerHandlers(runtime);
        await start([oosNode], []);
        armSlowPathResume(h, SOP_NODE_ID, oosNode);
        h.mockWebsocketService.emitExecutionEvent.mockClear();
        runtime.runTurn.mockResolvedValue({
          ...turnResult(),
          outcome: 'completed',
        });

        await service.continueAiConversation(executionId, '감사합니다');

        const replies =
          h.mockWebsocketService.emitExecutionEvent.mock.calls.filter(
            (call: unknown[]) => call[1] === 'execution.ai_message',
          );
        expect(replies).toHaveLength(1);
        expect(replies[0][2]).toMatchObject({
          message: '무엇을 도와드릴까요?',
        });
      });
    });

    describe('확인 카드 · 선택지 대기 (CLE-NODE-SOP-CARD 「확인 카드」 · 「선택지」)', () => {
      const PARAMS = {
        orderId: {
          value: 'O-1',
          source: 'api' as const,
          label: '주문 번호',
          aiGenerated: false,
          needsReview: false,
        },
      };

      function cardCase(): SopCase {
        return {
          id: 'case-1',
          concept: 'order_cancel',
          dependsOn: null,
          origin: { turn: 1, text: '주문 취소해 주세요' },
          procedureId: 'cancel_order',
          completedProcedureId: null,
          requested: null,
          stated: null,
          values: {},
          path: [],
          status: 'awaiting_confirm',
          counters: { reentries: 0, reasks: {}, retries: 0, actionSeq: 1 },
          asking: null,
          pendingChoice: null,
          actions: [],
          handoff: null,
          pendingAction: {
            id: 'act-1',
            procedureId: 'cancel_order',
            toolContractId: 'cafe24.order.cancel',
            effect: 'update',
            params: PARAMS,
            level: 'confirm',
            raisedBy: null,
            version: 3,
            checks: [],
            summary: '주문 O-1 을 취소합니다.',
            summaryMissing: false,
            targetKey: ['O-1'],
          },
        };
      }

      function cardTurn(): SopTurnResult {
        const base = turnResult();
        return {
          ...base,
          state: { ...base.state, cases: [cardCase()] },
          outcome: 'awaiting_confirm',
          reply: {
            text: '주문 O-1 을 취소할까요?',
            cards: [
              {
                caseId: 'case-1',
                actionId: 'act-1',
                version: 3,
                procedureId: 'cancel_order',
                procedureLabel: '주문 취소',
                toolContractId: 'cafe24.order.cancel',
                effect: 'update',
                level: 'confirm',
                raisedBy: null,
                params: PARAMS,
                summary: '주문 O-1 을 취소합니다.',
                summaryMissing: false,
                lines: [],
              },
            ],
            choices: [],
            asking: [],
          },
        };
      }

      function choiceTurn(): SopTurnResult {
        const base = turnResult();
        return {
          ...base,
          outcome: 'awaiting_choice',
          reply: {
            text: '어떤 걸 도와드릴까요?',
            cards: [],
            choices: [
              {
                caseId: 'case-1',
                options: [
                  { procedureId: 'cancel_order', label: '주문 취소' },
                  { procedureId: 'refund', label: '환불' },
                ],
              },
            ],
            asking: [],
          },
        };
      }

      /** 첫 진입 → 재개 턴 하나(`first` 결과)를 지나 그 턴의 대기 행을 다음 재개용으로 무장한다. */
      async function afterResumeTurn(
        runtime: jest.Mocked<SopNodeRuntimePort>,
        first: SopTurnResult,
      ): Promise<void> {
        useWebhookInput();
        mockNodeRepo.findBy.mockResolvedValue([sopNode]);
        mockEdgeRepo.findBy.mockResolvedValue([]);
        handlerRegistry.register(
          'sop_agent',
          new SopAgentHandler(runtime) as unknown as NodeHandler,
        );
        await service.execute(workflowId, WEBHOOK_INPUT, {
          workspaceId: 'ws-1',
        });
        await flushPromises();
        armSlowPathResume(h, SOP_NODE_ID, sopNode);
        mockNodeExecutionRepo.save.mockClear();
        h.mockWebsocketService.emitExecutionEvent.mockClear();
        runtime.runTurn.mockResolvedValueOnce(first);
        await service.continueAiConversation(executionId, '주문 취소해 주세요');
      }

      function lastWaitingOutput(): Record<string, unknown> {
        const rows = savedRows(SOP_NODE_ID).filter(
          (row) => row.status === NodeExecutionStatus.WAITING_FOR_INPUT,
        );
        return rows[rows.length - 1].outputData as Record<string, unknown>;
      }

      function waitingEvents(): Record<string, unknown>[] {
        return h.mockWebsocketService.emitExecutionEvent.mock.calls
          .filter(
            (call: unknown[]) => call[1] === 'execution.waiting_for_input',
          )
          .map((call: unknown[]) => call[2] as Record<string, unknown>);
      }

      it('카드를 보인 턴은 sop_confirmation 으로 저장하고 카드를 저장 출력 · 대기 이벤트의 conversationConfig 에 싣는다', async () => {
        const runtime = fakeRuntime();
        await afterResumeTurn(runtime, cardTurn());

        const outputData = lastWaitingOutput();
        expect(outputData.meta).toMatchObject({
          interactionType: 'sop_confirmation',
        });
        expect(outputData.conversationConfig).toEqual({
          pendingConfirmations: [
            expect.objectContaining({
              caseId: 'case-1',
              actionId: 'act-1',
              version: 3,
              procedureName: '주문 취소',
              actionKind: 'update',
            }),
          ],
        });
        expect(outputData._resumeCheckpoint).not.toHaveProperty(
          'pendingConfirmations',
        );
        const [event] = waitingEvents();
        expect(event.interactionType).toBe('sop_confirmation');
        const nodeOutput = event.nodeOutput as Record<string, unknown>;
        expect(nodeOutput.interactionType).toBe('sop_confirmation');
        expect(nodeOutput.conversationConfig).toMatchObject({
          message: '주문 O-1 을 취소할까요?',
          pendingConfirmations: [
            expect.objectContaining({ actionId: 'act-1' }),
          ],
        });
        expect(nodeOutput.conversationConfig).not.toHaveProperty(
          'pendingChoices',
        );
      });

      it('카드가 없는 대기는 ai_conversation 으로 저장하고 conversationConfig 를 만들지 않는다', async () => {
        const runtime = fakeRuntime();
        await afterResumeTurn(runtime, turnResult());

        const outputData = lastWaitingOutput();
        expect(outputData.meta).toMatchObject({
          interactionType: 'ai_conversation',
        });
        expect(outputData).not.toHaveProperty('conversationConfig');
        const [event] = waitingEvents();
        expect(event.interactionType).toBe('ai_conversation');
      });

      it('다음 재개 턴은 직전 대기의 선택지를 이어 받아 같은 문구를 고르기 응답으로 넘긴다', async () => {
        const runtime = fakeRuntime();
        await afterResumeTurn(runtime, choiceTurn());
        expect(lastWaitingOutput().conversationConfig).toEqual({
          pendingChoices: [
            {
              caseId: 'case-1',
              options: [
                { procedureId: 'cancel_order', label: '주문 취소' },
                { procedureId: 'refund', label: '환불' },
              ],
            },
          ],
        });

        armSlowPathResume(h, SOP_NODE_ID, sopNode);
        mockNodeExecutionRepo.save.mockClear();
        runtime.runTurn.mockClear();
        await service.continueAiConversation(executionId, '환불');

        expect(runtime.runTurn).toHaveBeenCalledTimes(1);
        const request = runtime.runTurn.mock.calls[0][0] as SopNodeTurnRequest;
        expect(request.input).toEqual({
          kind: 'choice',
          caseId: 'case-1',
          procedureId: 'refund',
        });
      });

      it('카드 응답 턴의 재개 스냅샷은 via: sop_confirmation 을 싣는다', async () => {
        const runtime = fakeRuntime();
        await afterResumeTurn(runtime, cardTurn());
        armSlowPathResume(h, SOP_NODE_ID, sopNode);
        h.mockNodeExecutionRepo.findOne = jest.fn().mockResolvedValue({
          id: `ne-${SOP_NODE_ID}`,
          nodeId: SOP_NODE_ID,
        });
        const update = jest.fn().mockResolvedValue({ affected: 1 });
        h.mockNodeExecutionRepo.update = update;
        runtime.runTurn.mockClear();
        const formData = {
          decision: 'confirm',
          caseId: 'case-1',
          actionId: 'act-1',
          version: 3,
        };

        await service.continueExecution(executionId, formData);

        expect(runtime.runTurn).toHaveBeenCalledTimes(1);
        expect(
          (runtime.runTurn.mock.calls[0][0] as SopNodeTurnRequest).input,
        ).toEqual({ kind: 'confirmation', ...formData });
        const resumed = update.mock.calls
          .map(
            (call: unknown[]) =>
              (call[1] as { outputData?: Record<string, unknown> })?.outputData,
          )
          .find((data) => data?.status === 'resumed');
        expect(
          (resumed?.output as Record<string, unknown>).interaction,
        ).toEqual({
          type: 'form_submitted',
          data: { ...formData, via: 'sop_confirmation' },
          receivedAt: expect.any(String),
        });
        // 카드 대기에서 재개해도 재개 스냅샷은 ai_conversation 이다(CLE-EXEC-STATE-RESUME 「AI 대화 재개 턴」).
        expect(resumed?.meta).toMatchObject({
          interactionType: 'ai_conversation',
        });
      });
    });

    describe('카드 응답 명령 경계 검증 (REQ-SOPNODE-029)', () => {
      afterEach(() => {
        jest.restoreAllMocks();
      });

      function armWaitingSop(interactionType: string): void {
        h.waitingRawRows = [
          {
            id: `ne-${SOP_NODE_ID}`,
            nodeId: SOP_NODE_ID,
            nodeType: 'sop_agent',
            metaInteractionType: interactionType,
            flatInteractionType: null,
          },
        ];
        h.mockNodeExecutionRepo.findOne = jest.fn().mockResolvedValue({
          id: `ne-${SOP_NODE_ID}`,
          nodeId: SOP_NODE_ID,
        });
        mockNodeRepo.findOneBy = jest.fn().mockResolvedValue(sopNode);
      }

      it.each(['sop_confirmation', 'ai_conversation'])(
        '%s 대기에서 형식이 틀린 카드 응답은 publish 전에 VALIDATION_ERROR 로 거부한다',
        async (interactionType) => {
          armWaitingSop(interactionType);
          const publish = jest
            .spyOn(
              (
                service as unknown as {
                  continuationBus: { publish: () => Promise<string> };
                }
              ).continuationBus,
              'publish',
            )
            .mockResolvedValue('job-0');

          const err = (await service
            .continueExecution(executionId, {
              decision: 'confirm',
              caseId: 'case-1',
              actionId: 'act-1',
              version: '3',
            })
            .catch((err_: unknown) => err_)) as FormValidationError;

          expect(err).toBeInstanceOf(FormValidationError);
          expect(err.code).toBe('VALIDATION_ERROR');
          expect(err.field).toBe('version');
          expect(publish).not.toHaveBeenCalled();
        },
      );

      it('형식이 맞으면 지금 카드와 키가 달라도 publish 한다 (REQ-SOPNODE-030)', async () => {
        armWaitingSop('sop_confirmation');
        const publish = jest
          .spyOn(
            (
              service as unknown as {
                continuationBus: { publish: () => Promise<string> };
              }
            ).continuationBus,
            'publish',
          )
          .mockResolvedValue('job-1');

        await service.continueExecution(executionId, {
          decision: 'cancel',
          caseId: 'case-9',
          actionId: 'old',
          version: 1,
        });

        expect(publish).toHaveBeenCalledTimes(1);
      });
    });
  });
});
