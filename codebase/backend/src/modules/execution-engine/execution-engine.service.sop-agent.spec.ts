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
  type SopTurnResult,
} from '../sop/runner';

/**
 * ExecutionEngineService 단위 테스트: SOP 에이전트 노드의 principal 전달 · 재개 체크포인트 · 재개 재구성.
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
    opts?: { resumeMode?: boolean; nodeExecutionId?: string },
  ) => { resumeState: Record<string, unknown>; initialAction: unknown };
  contextService: {
    createContext: (
      id: string,
      wf: string,
      opts?: {
        initialVariables?: Record<string, unknown>;
        triggerData?: Record<string, unknown>;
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
    ): Record<string, unknown> {
      const cp = subject();
      const ctx = cp.contextService.createContext('exec-sop-1', 'wf-1', {
        initialVariables: { __workspaceId: 'ws-1' },
        ...(triggerData ? { triggerData } : {}),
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
        { resumeMode: true, nodeExecutionId: 'ne-sop' },
      ).resumeState;
    }

    it('실행 입력의 검증 결과로 principal 을, 노드 설정으로 평가한 설정을 다시 만든다', () => {
      const resume = reenter(sopCheckpointFields(), {
        identity: VERIFIED_IDENTITY,
      });
      expect(resume).toMatchObject({
        principal: PRINCIPAL,
        sopNodeConfig: { procedureBookId: BOOK_ID, maxTurns: 5 },
        sopStateVersion: SOP_RUNNER_STATE_VERSION,
        sessionId: 'sess-1',
        workspaceId: 'ws-1',
        nodeExecutionId: 'ne-sop',
        executionId: 'exec-sop-1',
      });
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

    it('다른 노드 타입에는 principal 을 넣지 않는다', () => {
      const resume = reenter({}, { identity: VERIFIED_IDENTITY }, 'ai_agent');
      expect(resume).not.toHaveProperty('principal');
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
        check: jest
          .fn()
          .mockResolvedValue({ ok: true, connections: {}, version: 1 }),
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
      handlerRegistry.register(
        'sop_agent',
        new SopAgentHandler(runtime) as unknown as NodeHandler,
      );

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
      const checkpoint = outputData._resumeCheckpoint as Record<
        string,
        unknown
      >;
      for (const key of SOP_CHECKPOINT_KEYS) {
        expect(checkpoint).toHaveProperty(key);
      }
      expect(checkpoint).not.toHaveProperty('principal');
      expect(checkpoint).not.toHaveProperty('sopNodeConfig');
      expect(
        resumeCheckpointSchema.strict().safeParse(checkpoint).success,
      ).toBe(true);
      expect(outputData).not.toHaveProperty('_resumeState');
    });

    it('재개 턴은 실행 입력에서 principal 을 다시 만들어 runner 턴 맥락에 넣는다', async () => {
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
    });

    it('다른 노드 타입의 핸들러 맥락에는 principal 이 없다', async () => {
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
    });
  });
});
