import { SopAgentHandler, toTurnInput } from './sop-agent.handler';
import { sopAgentNodeComponent } from './sop-agent.component';
import { AI_COMPONENTS } from '../index';
import type {
  ExecutionContext,
  NodeHandlerOutput,
  ResumableNodeHandlerOutput,
} from '../../core/node-handler.interface';
import type {
  SopNodeCheckResult,
  SopNodeRuntimePort,
  SopNodeTurnRequest,
} from '../../../modules/sop/node/sop-node-runtime';
import {
  SOP_PROVIDER_ERROR_TEXT,
  SOP_RUNNER_DEFAULT_LIMITS,
  SOP_RUNNER_STATE_VERSION,
  SopNoApprovedVersionError,
  SopTurnAbortedError,
  createInitialSopRunnerState,
  type SopCase,
  type SopRunnerState,
  type SopTraceEvent,
  type SopTurnResult,
} from '../../../modules/sop/runner';
import { cardActionParams } from '../../../modules/sop/runner/sop-values';
import { setEnvForEach } from '../../../shared/testing/env';
import type { SopTraceEventInsert } from '../../../modules/sop/trace';
import { SOP_CHECKPOINT_KEYS, readSopCheckpoint } from './sop-agent-checkpoint';
import { SopNodeError } from './sop-agent-errors';
import { SOP_TURN_SKIPPED_FIELD } from './sop-agent-prompts';
import {
  turnErrorOutputOf,
  type TurnErrorOutput,
} from '../../core/turn-error-output';
import type { ConversationThreadService } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';

const BOOK_ID = '11111111-1111-4111-8111-111111111111';
const CAFE24_ID = '22222222-2222-4222-8222-222222222222';
const PRINCIPAL = {
  userId: 'member-1',
  method: 'hmac' as const,
  source: { service: 'cafe24' as const, mallId: 'shop1' },
};

/** 엔진이 실행 입력의 최상위 `identity` 를 바꾸지 않고 넘긴 값(CLE-NODE-SOP-EXEC 「턴 맥락」). */
const IDENTITY = {
  userId: 'member-1',
  verified: true,
  method: 'hmac' as const,
  source: { service: 'cafe24' as const, mallId: 'shop1' },
};

/** 서명 검증에 실패한 identity. principal 은 없지만 identity 는 사유까지 그대로 넘어온다. */
const FAILED_IDENTITY = {
  userId: null,
  verified: false,
  method: null,
  source: null,
  reason: 'bad_signature' as const,
};

const CONFIG = {
  procedureBookId: BOOK_ID,
  connections: { cafe24: CAFE24_ID },
  llmConfigId: 'llm-1',
  model: 'judge-model',
};

const OK_CHECK: SopNodeCheckResult = {
  ok: true,
  connections: {
    cafe24: {
      integrationId: CAFE24_ID,
      fromExpression: false,
      mallId: 'shop1',
    },
  },
  workflows: {},
  version: 3,
};

function makeCase(overrides: Partial<SopCase> = {}): SopCase {
  return {
    id: 'case-1',
    concept: 'order_cancel',
    dependsOn: null,
    origin: { turn: 1, text: '주문 취소해 주세요' },
    procedureId: 'cancel_order',
    completedProcedureId: null,
    requested: null,
    stated: null,
    values: {
      orderId: { value: 'O-1', source: 'user', evidence: { start: 0, end: 3 } },
    },
    path: [],
    status: 'asking',
    counters: { reentries: 0, reasks: {}, retries: 0, actionSeq: 0 },
    asking: null,
    pendingChoice: null,
    pendingAction: null,
    actions: [],
    handoff: null,
    ...overrides,
  };
}

function stateWith(cases: SopCase[], turns: number): SopRunnerState {
  const state = createInitialSopRunnerState();
  return {
    ...state,
    lastVersion: 3,
    cases,
    counters: { ...state.counters, turns },
  };
}

function llmEvent(
  role: 'judgment' | 'compose',
  usage: { input: number; output: number; thinking?: number },
  model: string,
): SopTraceEvent {
  return {
    type: 'llm',
    executionId: 'exec-1',
    nodeId: 'node-1',
    nodeExecutionId: 'ne-1',
    turnIndex: 1,
    caseId: null,
    bookId: BOOK_ID,
    bookVersion: 3,
    at: '2026-12-10T00:00:00.000Z',
    data: { op: 'classify', role, usage, model, durationMs: 5, callIndex: 0 },
  };
}

function turnResult(overrides: Partial<SopTurnResult>): SopTurnResult {
  return {
    state: stateWith([makeCase()], 1),
    reply: {
      text: '주문 번호를 알려 주세요.',
      cards: [],
      choices: [],
      asking: [],
    },
    outcome: 'asking',
    trace: [],
    handoff: null,
    error: null,
    timings: {
      totalMs: 120,
      stages: {},
      llmMs: 100,
      llmCalls: 1,
      toolMs: 0,
      toolCalls: 0,
    },
    ...overrides,
  };
}

function fakeRuntime(
  check: SopNodeCheckResult = OK_CHECK,
): jest.Mocked<SopNodeRuntimePort> {
  return {
    check: jest.fn().mockResolvedValue(check),
    runTurn: jest.fn().mockResolvedValue(turnResult({})),
  };
}

function context(overrides: Partial<ExecutionContext> = {}): ExecutionContext {
  return {
    executionId: 'exec-1',
    workflowId: 'wf-1',
    nodeId: 'node-1',
    nodeExecutionId: 'ne-1',
    variables: { __workspaceId: 'ws-1' },
    nodeOutputs: {},
    rawConfig: { ...CONFIG, unrelated: 'x' },
    principal: PRINCIPAL,
    identity: IDENTITY,
    ...overrides,
  } as unknown as ExecutionContext;
}

async function firstEntry(
  handler: SopAgentHandler,
  ctx: ExecutionContext = context(),
): Promise<ResumableNodeHandlerOutput> {
  return (await handler.execute({}, CONFIG, ctx)) as ResumableNodeHandlerOutput;
}

function resultOf(output: unknown): Record<string, unknown> {
  return (output as { output: { result: Record<string, unknown> } }).output
    .result;
}

const CARD_REPLY = '주문 O-1 을 취소할까요?';

/** 확인 카드를 기다리는 요청 건 */
function cardCase(overrides: Partial<SopCase> = {}): SopCase {
  return makeCase({
    status: 'awaiting_confirm',
    pendingAction: {
      id: 'act-1',
      procedureId: 'cancel_order',
      toolContractId: 'cafe24.order.cancel',
      effect: 'update',
      params: {
        orderId: {
          value: 'O-1',
          source: 'api',
          label: '주문 번호',
          aiGenerated: false,
          needsReview: false,
        },
        reason: {
          value: '단순 변심',
          source: 'llm-composed',
          label: '취소 사유',
          aiGenerated: true,
          needsReview: true,
        },
      },
      level: 'confirm',
      raisedBy: null,
      version: 3,
      checks: [],
      summary: '주문 O-1 을 취소합니다.',
      summaryMissing: false,
      targetKey: ['O-1'],
    },
    ...overrides,
  });
}

/** 확인 카드를 보인 턴 결과 */
function cardTurnResult(): SopTurnResult {
  return turnResult({
    outcome: 'awaiting_confirm',
    state: stateWith([cardCase()], 1),
    reply: {
      text: CARD_REPLY,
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
          params: cardActionParams(cardCase().pendingAction!.params),
          summary: '주문 O-1 을 취소합니다.',
          summaryMissing: false,
          lines: [],
        },
      ],
      choices: [],
      asking: [],
    },
  });
}

/** 확인 카드 대기에 들어간 재개 상태. 첫 진입 → 카드를 보인 턴 하나를 지난다. */
async function cardWaitingState(
  runtime = fakeRuntime(),
): Promise<Record<string, unknown>> {
  const handler = new SopAgentHandler(runtime);
  const first = await firstEntry(handler);
  runtime.runTurn.mockResolvedValueOnce(cardTurnResult());
  const out = (await handler.processMultiTurnMessage(
    '주문 취소해 주세요',
    first._resumeState as Record<string, unknown>,
    { source: 'ai_message' },
  )) as ResumableNodeHandlerOutput;
  return out._resumeState as Record<string, unknown>;
}

describe('SopAgentHandler 설정 검증', () => {
  const handler = new SopAgentHandler();

  it('절차집이 비면 실행 전 검증에서 막는다 (REQ-SOPNODE-009)', () => {
    const result = handler.validate({});
    expect(result.valid).toBe(false);
    expect(result.errors).toContain('Procedure book must be selected.');
  });

  it('설정 모양이 어긋나도 실행 전 검증에서 막는다', () => {
    const result = handler.validate({
      procedureBookId: BOOK_ID,
      maxTurns: 999,
    });
    expect(result.valid).toBe(false);
    expect(result.errors.some((e) => e.startsWith('maxTurns:'))).toBe(true);
  });

  it('절차집을 고르고 모양이 맞으면 검증을 통과한다', () => {
    expect(handler.validate({ procedureBookId: BOOK_ID })).toEqual({
      valid: true,
      errors: [],
    });
  });

  it('런타임이 배선되지 않으면 분명한 에러로 끝난다', async () => {
    await expect(handler.execute({}, CONFIG, context())).rejects.toThrow(
      'SOP Agent node runtime is not wired.',
    );
  });
});

describe('SopAgentHandler 첫 진입', () => {
  it('확인을 통과하면 LLM 없이 ai_conversation 대기에 들어간다', async () => {
    const runtime = fakeRuntime();
    const out = await firstEntry(new SopAgentHandler(runtime));

    expect(runtime.check).toHaveBeenCalledWith({
      workspaceId: 'ws-1',
      procedureBookId: BOOK_ID,
      connections: { cafe24: CAFE24_ID },
      workflows: {},
    });
    expect(runtime.runTurn).not.toHaveBeenCalled();
    expect(out.status).toBe('waiting_for_input');
    expect(out.port).toBeUndefined();
    expect(out.meta).toMatchObject({
      interactionType: 'ai_conversation',
      model: 'judge-model',
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      thinkingTokens: 0,
      durationMs: 0,
      turnDebug: [],
    });
    const result = resultOf(out);
    expect(result).toEqual({
      sessionId: expect.stringMatching(
        /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      ),
      endReason: null,
      definitionVersion: null,
      turnCount: 0,
      message: '',
      messages: [],
      cases: [],
      handoff: null,
      principal: PRINCIPAL,
    });
  });

  it('설정 에코는 원본 설정의 정한 키만 싣고 한도 기본값을 채운다', async () => {
    const out = await firstEntry(new SopAgentHandler(fakeRuntime()));
    expect(out.config).toEqual({
      procedureBookId: BOOK_ID,
      connections: { cafe24: CAFE24_ID },
      llmConfigId: 'llm-1',
      model: 'judge-model',
      maxTransitionsPerTurn: 10,
      maxTurns: 30,
      toolTimeoutSec: 30,
      ragThreshold: 0.7,
    });
  });

  it('재개 상태에 SOP 체크포인트 필드와 메모리 전용 principal · 평가한 설정을 싣는다', async () => {
    const out = await firstEntry(new SopAgentHandler(fakeRuntime()));
    const resume = out._resumeState as Record<string, unknown>;
    for (const key of SOP_CHECKPOINT_KEYS) {
      expect(resume).toHaveProperty(key);
    }
    expect(resume).toMatchObject({
      sopStateVersion: SOP_RUNNER_STATE_VERSION,
      sessionId: resultOf(out).sessionId,
      tokens: { input: 0, output: 0, total: 0, thinking: 0 },
      turnDebugHistory: [],
      messages: [],
      turnCount: 0,
      principal: PRINCIPAL,
      sopNodeConfig: CONFIG,
      workspaceId: 'ws-1',
      executionId: 'exec-1',
      nodeExecutionId: 'ne-1',
      dryRun: false,
    });
    expect(resume.state).toEqual(createInitialSopRunnerState());
  });

  it('검증된 고객이 없으면 principal 은 null 이다', async () => {
    const out = await firstEntry(
      new SopAgentHandler(fakeRuntime()),
      context({ principal: null } as Partial<ExecutionContext>),
    );
    expect(resultOf(out).principal).toBeNull();
  });

  // 근거: CLE-NODE-SOP-EXEC 「턴 맥락」 · 「재개 체크포인트」. identity 는 추적 전용이라 출력과 체크포인트에 싣지 않는다.
  it('엔진이 넘긴 identity 를 재개 상태에만 싣고 출력 · 체크포인트 필드에는 싣지 않는다', async () => {
    const out = await firstEntry(new SopAgentHandler(fakeRuntime()));
    const resume = out._resumeState as Record<string, unknown>;
    expect(resume.identity).toEqual(IDENTITY);
    expect(resultOf(out)).not.toHaveProperty('identity');
    expect(SOP_CHECKPOINT_KEYS).not.toContain('identity');
  });

  it('identity 가 없으면 재개 상태의 identity 는 null 이다', async () => {
    const out = await firstEntry(
      new SopAgentHandler(fakeRuntime()),
      context({
        principal: null,
        identity: undefined,
      } as Partial<ExecutionContext>),
    );
    expect((out._resumeState as Record<string, unknown>).identity).toBeNull();
  });

  it.each([
    ['SOP_BOOK_NOT_FOUND', { code: 'SOP_BOOK_NOT_FOUND' as const }, {}],
    ['SOP_BOOK_NOT_APPROVED', { code: 'SOP_BOOK_NOT_APPROVED' as const }, {}],
    [
      'SOP_CONNECTION_MISSING',
      {
        code: 'SOP_CONNECTION_MISSING' as const,
        service: 'cafe24',
        cause: 'not_found' as const,
      },
      { service: 'cafe24', cause: 'not_found' },
    ],
    [
      'SOP_WORKFLOW_MISSING',
      {
        code: 'SOP_WORKFLOW_MISSING' as const,
        workflow: '교환 접수',
        cause: 'not_set' as const,
      },
      { workflow: '교환 접수', cause: 'not_set' },
    ],
  ])(
    '확인이 실패하면(%s) 대기 없이 error 포트로 끝난다',
    async (code, failure, details) => {
      const runtime = fakeRuntime({ ok: false, failure });
      const out = (await new SopAgentHandler(runtime).execute(
        {},
        CONFIG,
        context(),
      )) as NodeHandlerOutput;
      expect(out.port).toBe('error');
      expect(out.status).toBe('ended');
      expect(out).not.toHaveProperty('_resumeState');
      expect(out.output).toEqual({
        error: {
          code,
          message: expect.any(String),
          details: { ...details, retryable: false },
        },
        result: { cases: [], turnCount: 0 },
      });
      expect(out.config).toMatchObject({ maxTurns: 30 });
    },
  );
});

describe('SopAgentHandler 재개 턴', () => {
  async function waitingState(
    runtime = fakeRuntime(),
  ): Promise<Record<string, unknown>> {
    const out = await firstEntry(new SopAgentHandler(runtime));
    return out._resumeState as Record<string, unknown>;
  }

  // 근거: CLE-NODE-SOP-EXEC 「턴 맥락」, CLE-SOP-EVAL-TRACE 「turn_start」. runner 는 ctx.identity 를 turn_start 에 싣는다.
  describe('턴 맥락의 identity', () => {
    async function ctxIdentityFor(identity: unknown): Promise<unknown> {
      const runtime = fakeRuntime();
      const state = { ...(await waitingState(runtime)), identity };
      await new SopAgentHandler(runtime).processMultiTurnMessage(
        '안녕',
        state,
        {
          source: 'ai_message',
        },
      );
      return runtime.runTurn.mock.calls[0][0].ctx.identity;
    }

    it('검증된 identity 는 값을 바꾸지 않은 사본으로 넘긴다', async () => {
      const runtime = fakeRuntime();
      const state = await waitingState(runtime);
      await new SopAgentHandler(runtime).processMultiTurnMessage(
        '안녕',
        state,
        {
          source: 'ai_message',
        },
      );
      const passed = runtime.runTurn.mock.calls[0][0].ctx.identity;
      expect(passed).toEqual(IDENTITY);
      expect(passed).not.toBe(state.identity);
    });

    it('검증에 실패한 identity 도 사유까지 그대로 넘긴다', async () => {
      await expect(ctxIdentityFor(FAILED_IDENTITY)).resolves.toEqual(
        FAILED_IDENTITY,
      );
    });

    it.each([
      ['없음', undefined],
      ['null', null],
      ['모양이 아님', { userId: 'member-1', verified: 'true' }],
    ])('identity 가 %s 이면 null 로 넘긴다', async (_name, identity) => {
      await expect(ctxIdentityFor(identity)).resolves.toBeNull();
    });
  });

  it('메시지 턴은 체크포인트 상태 · 턴 맥락으로 runner 를 한 번 부르고 대기로 돌아간다', async () => {
    const runtime = fakeRuntime();
    const state = await waitingState(runtime);
    runtime.runTurn.mockImplementation(async (req: SopNodeTurnRequest) => {
      req.onCallRecord?.({
        turnIndex: 1,
        callIndex: 1,
        record: { durationMs: 7 },
      });
      req.onCallRecord?.({
        turnIndex: 1,
        callIndex: 0,
        record: { durationMs: 5 },
      });
      return turnResult({
        trace: [
          llmEvent(
            'judgment',
            { input: 10, output: 4, thinking: 1 },
            'judge-v2',
          ),
          llmEvent('compose', { input: 6, output: 3 }, 'reply-model'),
        ],
      });
    });
    const handler = new SopAgentHandler(runtime);

    const out = (await handler.processMultiTurnMessage('주문 취소', state, {
      source: 'ai_message',
    })) as ResumableNodeHandlerOutput;

    expect(runtime.runTurn).toHaveBeenCalledTimes(1);
    const req = runtime.runTurn.mock.calls[0][0];
    expect(req.input).toEqual({ kind: 'message', text: '주문 취소' });
    expect(req.state).toEqual(createInitialSopRunnerState());
    expect(req.procedureBookId).toBe(BOOK_ID);
    expect(req.ctx).toMatchObject({
      nodeId: 'node-1',
      nodeExecutionId: 'ne-1',
      workflowId: 'wf-1',
      executionId: 'exec-1',
      workspaceId: 'ws-1',
      dryRun: false,
      principal: PRINCIPAL,
      identity: IDENTITY,
      connections: OK_CHECK.ok ? OK_CHECK.connections : {},
      limits: { maxTransitionsPerTurn: 10, maxTurns: 30, toolTimeoutSec: 30 },
    });
    expect(req.models).toEqual({
      judgment: { llmConfigId: 'llm-1', model: 'judge-model' },
      reply: null,
    });

    expect(out.status).toBe('waiting_for_input');
    const result = resultOf(out);
    expect(result).toMatchObject({
      endReason: null,
      definitionVersion: 3,
      turnCount: 1,
      message: '주문 번호를 알려 주세요.',
      messages: [
        { role: 'user', content: '주문 취소' },
        { role: 'assistant', content: '주문 번호를 알려 주세요.' },
      ],
      cases: [
        {
          caseId: 'case-1',
          concept: 'order_cancel',
          procedure: 'cancel_order',
          status: 'asking',
          actions: [],
          values: { orderId: { value: 'O-1', source: 'user' } },
        },
      ],
      handoff: null,
    });
    expect(out.meta).toMatchObject({
      model: 'judge-v2',
      inputTokens: 16,
      outputTokens: 7,
      totalTokens: 23,
      thinkingTokens: 1,
      durationMs: 120,
      turnDebug: [
        {
          turnIndex: 1,
          llmCalls: [{ durationMs: 5 }, { durationMs: 7 }],
          totalDurationMs: 120,
        },
      ],
    });
    const next = out._resumeState as Record<string, unknown>;
    expect(next).toMatchObject({
      turnCount: 1,
      tokens: { input: 16, output: 7, total: 23, thinking: 1 },
      sessionId: state.sessionId,
    });
  });

  it('토큰과 턴 디버그는 턴마다 쌓이고 턴 디버그는 50개까지만 남긴다', async () => {
    const runtime = fakeRuntime();
    const state = await waitingState(runtime);
    state.turnDebugHistory = Array.from({ length: 50 }, (_, i) => ({
      turnIndex: i + 1,
      totalDurationMs: 1,
    }));
    state.tokens = { input: 100, output: 50, total: 150, thinking: 0 };
    runtime.runTurn.mockResolvedValue(
      turnResult({
        trace: [llmEvent('judgment', { input: 1, output: 1 }, 'judge-model')],
      }),
    );
    const out = (await new SopAgentHandler(runtime).processMultiTurnMessage(
      'x',
      state,
      { source: 'ai_message' },
    )) as ResumableNodeHandlerOutput;
    const history = (out._resumeState as Record<string, unknown>)
      .turnDebugHistory as Array<{ turnIndex: number }>;
    expect(history).toHaveLength(50);
    expect(history[0].turnIndex).toBe(2);
    expect(out.meta).toMatchObject({ inputTokens: 101, totalTokens: 152 });
  });

  it.each([
    ['고르지 않으면 null 을', {}, null],
    [
      '고르면 ID 와 기본 하한 0.7 을',
      { knowledgeBaseId: 'kb-1' },
      { id: 'kb-1', threshold: 0.7 },
    ],
    [
      '하한이 0 이면 0 을 그대로',
      { knowledgeBaseId: 'kb-1', ragThreshold: 0 },
      { id: 'kb-1', threshold: 0 },
    ],
  ])(
    '지식 저장소를 %s 턴마다 노드 설정에서 읽어 넘긴다 (REQ-SOPNODE-050)',
    async (_name, extra, expected) => {
      const runtime = fakeRuntime();
      // 첫 진입 때와 재개할 때의 설정이 다르면 재개할 때의 값을 쓴다.
      const state = await waitingState(runtime);
      state.sopNodeConfig = { ...CONFIG, ...extra };
      await new SopAgentHandler(runtime).processMultiTurnMessage('x', state, {
        source: 'ai_message',
      });
      expect(runtime.runTurn.mock.calls[0][0].ctx.knowledgeBase).toEqual(
        expected,
      );
    },
  );

  it('지식 저장소를 고르지 않아도 첫 진입과 턴을 막지 않고 사전 확인에 넘기지 않는다 (REQ-SOPNODE-050)', async () => {
    const runtime = fakeRuntime();
    const state = await waitingState(runtime);
    await new SopAgentHandler(runtime).processMultiTurnMessage('x', state, {
      source: 'ai_message',
    });
    expect(runtime.runTurn).toHaveBeenCalledTimes(1);
    for (const [input] of runtime.check.mock.calls) {
      expect(input).not.toHaveProperty('knowledgeBase');
      expect(input).not.toHaveProperty('knowledgeBaseId');
    }
  });

  it('응답 작성 모델을 설정하면 runner 에 넘긴다', async () => {
    const runtime = fakeRuntime();
    const state = await waitingState(runtime);
    state.sopNodeConfig = {
      ...CONFIG,
      replyLlmConfigId: 'llm-2',
      replyModel: 'reply-model',
      maxTurns: 0,
    };
    await new SopAgentHandler(runtime).processMultiTurnMessage('x', state, {
      source: 'ai_message',
    });
    const req = runtime.runTurn.mock.calls[0][0];
    expect(req.models.reply).toEqual({
      llmConfigId: 'llm-2',
      model: 'reply-model',
    });
    expect(req.ctx.limits).toMatchObject({ maxTurns: 0 });
  });

  // 근거: CLE-SOP-TURN-RESIL 「서버 설정의 값」. runner 는 환경 변수를 읽지 않으므로 노드가 넘긴 값만 쓴다.
  describe('턴 맥락의 서버 설정 한도', () => {
    const SERVER_LIMITS = [
      ['SOP_MAX_LLM_CALLS_PER_TURN', 'maxLlmCallsPerTurn'],
      ['SOP_MAX_LLM_CALLS_PER_SESSION', 'maxLlmCallsPerSession'],
      ['SOP_MAX_REENTRIES', 'maxReentries'],
      ['SOP_MAX_REASKS', 'maxReasks'],
      ['SOP_MAX_ACTIVE_CASES', 'maxActiveCases'],
      ['SOP_CANDIDATE_CLASSIFY_LIMIT', 'candidateClassifyLimit'],
      ['SOP_RELATION_MAX_HOPS', 'relationMaxHops'],
      ['SOP_HISTORY_MESSAGES', 'historyMessages'],
    ] as const;
    setEnvForEach(
      Object.fromEntries(SERVER_LIMITS.map(([name]) => [name, undefined])),
    );

    async function limitsOfTurn() {
      const runtime = fakeRuntime();
      const state = await waitingState(runtime);
      await new SopAgentHandler(runtime).processMultiTurnMessage('x', state, {
        source: 'ai_message',
      });
      return runtime.runTurn.mock.calls[0][0].ctx.limits;
    }

    it('환경 변수가 없으면 runner 기본값과 같은 한도를 빠짐없이 넘긴다', async () => {
      await expect(limitsOfTurn()).resolves.toEqual(SOP_RUNNER_DEFAULT_LIMITS);
    });

    it.each(SERVER_LIMITS)('%s 를 바꾸면 %s 로 넘긴다', async (name, limit) => {
      process.env[name] = '7';
      await expect(limitsOfTurn()).resolves.toEqual({
        ...SOP_RUNNER_DEFAULT_LIMITS,
        [limit]: 7,
      });
    });
  });

  it.each([
    ['completed', 'completed'],
    ['user_ended', 'user_ended'],
    ['max_turns', 'max_turns'],
  ] as const)(
    '턴 결과 %s 는 같은 이름의 포트로 나가고 idle 요청 건은 done 이 된다',
    async (outcome, port) => {
      const runtime = fakeRuntime();
      const state = await waitingState(runtime);
      runtime.runTurn.mockResolvedValue(
        turnResult({
          outcome,
          state: stateWith(
            [
              makeCase({
                status: 'idle',
                procedureId: null,
                completedProcedureId: 'cancel_order',
              }),
              makeCase({ id: 'case-2', status: 'cancelled' }),
            ],
            1,
          ),
          reply: { text: '처리했습니다.', cards: [], choices: [], asking: [] },
        }),
      );
      const out = (await new SopAgentHandler(runtime).processMultiTurnMessage(
        'x',
        state,
        { source: 'ai_message' },
      )) as NodeHandlerOutput;
      expect(out.port).toBe(port);
      expect(out.status).toBe('ended');
      expect(out).not.toHaveProperty('_resumeState');
      const result = resultOf(out);
      expect(result.endReason).toBe(port);
      expect(result.message).toBe('처리했습니다.');
      expect(result.cases).toEqual([
        expect.objectContaining({
          caseId: 'case-1',
          procedure: 'cancel_order',
          status: 'done',
        }),
        expect.objectContaining({ caseId: 'case-2', status: 'cancelled' }),
      ]);
    },
  );

  it('handoff 결과는 넘김 출력으로 옮기고 요청 건은 다시 싣지 않는다', async () => {
    const runtime = fakeRuntime();
    const state = await waitingState(runtime);
    runtime.runTurn.mockResolvedValue(
      turnResult({
        outcome: 'handoff',
        state: stateWith([makeCase({ status: 'handed_off' })], 1),
        reply: {
          text: '상담원에게 연결합니다.',
          cards: [],
          choices: [],
          asking: [],
        },
        handoff: {
          reason: 'approval_required',
          caseId: 'case-1',
          cases: [makeCase()],
          values: { orderId: { value: 'O-1', source: 'user' } },
          pendingAction: {
            id: 'act-1',
            procedureId: 'cancel_order',
            toolContractId: 'cafe24.order.cancel',
            effect: 'update',
            params: {
              orderId: {
                value: 'O-1',
                source: 'user',
                label: '주문 번호',
                aiGenerated: false,
                needsReview: false,
              },
            },
            level: 'approve',
            raisedBy: null,
            version: 1,
            checks: [],
            summary: null,
            summaryMissing: false,
            targetKey: [],
            api: 'cafe24 orders_cancel',
          },
          detail: { note: 'x' },
        },
      }),
    );
    const out = (await new SopAgentHandler(runtime).processMultiTurnMessage(
      'x',
      state,
      { source: 'ai_message' },
    )) as NodeHandlerOutput;
    expect(out.port).toBe('handoff');
    const result = resultOf(out);
    expect(result.handoff).toEqual({
      reason: 'approval_required',
      caseId: 'case-1',
      values: { orderId: { value: 'O-1', source: 'user' } },
      pendingAction: {
        tool: 'cafe24.order.cancel',
        api: 'cafe24 orders_cancel',
        args: { orderId: { value: 'O-1', source: 'user' } },
        level: 'approve',
      },
      detail: { note: 'x' },
    });
    expect(result.cases).toEqual([
      expect.objectContaining({ caseId: 'case-1', status: 'handed_off' }),
    ]);
  });

  it.each([
    ['rate_limit', 'LLM_RATE_LIMIT'],
    ['timeout', 'LLM_CALL_FAILED'],
    ['empty_reply', 'LLM_RESPONSE_INVALID'],
    ['auth', 'LLM_CALL_FAILED'],
  ] as const)(
    'error 턴(%s)은 %s 로 던져 엔진 턴 에러 처리에 넘긴다',
    async (kind, code) => {
      const runtime = fakeRuntime();
      const state = await waitingState(runtime);
      runtime.runTurn.mockResolvedValue(
        turnResult({ outcome: 'error', error: { kind } }),
      );
      const err = await new SopAgentHandler(runtime)
        .processMultiTurnMessage('x', state, { source: 'ai_message' })
        .catch((err_: unknown) => err_);
      expect(err).toBeInstanceOf(SopNodeError);
      expect(err).toMatchObject({ code, details: { llmErrorClass: kind } });
    },
  );

  it('승인 버전이 사라지면 SOP_BOOK_NOT_APPROVED 로 던진다', async () => {
    const runtime = fakeRuntime();
    const state = await waitingState(runtime);
    runtime.runTurn.mockRejectedValue(new SopNoApprovedVersionError());
    await expect(
      new SopAgentHandler(runtime).processMultiTurnMessage('x', state, {
        source: 'ai_message',
      }),
    ).rejects.toMatchObject({ code: 'SOP_BOOK_NOT_APPROVED' });
  });

  it('분류되지 않은 runner 예외는 원문을 싣지 않고 SOP_TURN_FAILED 로 던진다', async () => {
    const runtime = fakeRuntime();
    const state = await waitingState(runtime);
    runtime.runTurn.mockRejectedValue(new Error('secret internal detail'));
    const handler = new SopAgentHandler(runtime);
    const logSpy = jest
      .spyOn(
        (handler as unknown as { logger: { error: () => void } }).logger,
        'error',
      )
      .mockImplementation(() => undefined);
    const err = (await handler
      .processMultiTurnMessage('x', state, { source: 'ai_message' })
      .catch((err_: unknown) => err_)) as SopNodeError;
    expect(err.code).toBe('SOP_TURN_FAILED');
    expect(err.message).not.toContain('secret');
    expect(err.details).toEqual({});
    expect(logSpy).toHaveBeenCalledTimes(1);
  });

  it('턴마다 절차집 · 연결을 다시 확인하고 실패하면 runner 를 부르지 않는다', async () => {
    const runtime = fakeRuntime();
    const state = await waitingState(runtime);
    runtime.check.mockResolvedValue({
      ok: false,
      failure: {
        code: 'SOP_CONNECTION_MISSING',
        service: 'cafe24',
        cause: 'type_mismatch',
      },
    });
    await expect(
      new SopAgentHandler(runtime).processMultiTurnMessage('x', state, {
        source: 'ai_message',
      }),
    ).rejects.toMatchObject({
      code: 'SOP_CONNECTION_MISSING',
      details: { service: 'cafe24', cause: 'type_mismatch' },
    });
    expect(runtime.runTurn).not.toHaveBeenCalled();
  });

  it('읽을 수 없는 재개 상태는 턴을 돌리지 않고 던진다', async () => {
    const runtime = fakeRuntime();
    const state = await waitingState(runtime);
    await expect(
      new SopAgentHandler(runtime).processMultiTurnMessage(
        'x',
        { ...state, sopStateVersion: 99 },
        { source: 'ai_message' },
      ),
    ).rejects.toMatchObject({ code: 'SOP_TURN_FAILED' });
    expect(runtime.runTurn).not.toHaveBeenCalled();
  });

  it('확인 카드 응답(form_submitted)은 confirmation 입력으로 넘기고 버튼 문구를 대화에 남긴다', async () => {
    const runtime = fakeRuntime();
    const state = await cardWaitingState(runtime);
    runtime.runTurn.mockClear();
    const out = await new SopAgentHandler(runtime).processMultiTurnMessage(
      JSON.stringify({
        decision: 'confirm',
        caseId: 'case-1',
        actionId: 'act-1',
        version: 2,
      }),
      state,
      { source: 'form_submitted' },
    );
    expect(runtime.runTurn.mock.calls[0][0].input).toEqual({
      kind: 'confirmation',
      caseId: 'case-1',
      actionId: 'act-1',
      version: 2,
      decision: 'confirm',
    });
    expect(resultOf(out).messages).toEqual([
      { role: 'user', content: '주문 취소해 주세요' },
      { role: 'assistant', content: CARD_REPLY },
      { role: 'user', content: '확정' },
      { role: 'assistant', content: '주문 번호를 알려 주세요.' },
    ]);
  });

  it('형식이 맞지 않는 카드 응답은 턴을 돌리지 않고 지금 대기를 그대로 둔다', async () => {
    const runtime = fakeRuntime();
    const state = await waitingState(runtime);
    const out = (await new SopAgentHandler(runtime).processMultiTurnMessage(
      '{"decision":"maybe"}',
      state,
      { source: 'form_submitted' },
    )) as ResumableNodeHandlerOutput;
    expect(runtime.runTurn).not.toHaveBeenCalled();
    expect(runtime.check).toHaveBeenCalledTimes(1);
    expect(out.status).toBe('waiting_for_input');
    expect(out._resumeState).toMatchObject({
      sessionId: state.sessionId,
      turnCount: 0,
      turnDebugHistory: [],
    });
  });

  it('대화 스레드가 있으면 고객 입력과 응답을 쌓는다', async () => {
    const runtime = fakeRuntime();
    const state = await waitingState(runtime);
    const thread = { turns: [] };
    state.conversationThreadRef = thread;
    const threadService = {
      appendAiUserMessage: jest.fn(),
      appendAiAssistantMessage: jest.fn(),
    } as unknown as jest.Mocked<ConversationThreadService>;
    await new SopAgentHandler(runtime, threadService).processMultiTurnMessage(
      '안녕하세요',
      state,
      { source: 'ai_message' },
    );
    const node = {
      id: 'node-1',
      label: 'node-1',
      type: 'sop_agent',
      config: expect.objectContaining({ procedureBookId: BOOK_ID }),
    };
    expect(threadService.appendAiUserMessage).toHaveBeenCalledWith(
      { conversationThread: thread },
      { node, content: '안녕하세요' },
    );
    expect(threadService.appendAiAssistantMessage).toHaveBeenCalledWith(
      { conversationThread: thread },
      { node, content: '주문 번호를 알려 주세요.' },
    );
  });
});

describe('SopAgentHandler 범위 밖 문의 포트 (CLE-NODE-SOP-EXEC 「턴 맥락」, CLE-NODE-SOP-OUTPUT 「출력 케이스」)', () => {
  const OOS_CONFIG = { ...CONFIG, outOfScopePort: true };
  const ASKED = '이 신발 발볼이 넓은가요?';
  const AGAIN = '그럼 매장은 어디 있어요?';

  function outOfScopeResult(): SopTurnResult {
    return turnResult({
      outcome: 'out_of_scope',
      state: stateWith([makeCase({ status: 'idle' })], 2),
      reply: { text: '', cards: [], choices: [], asking: [] },
      customerMessage: `${ASKED}\n${AGAIN}`,
    });
  }

  async function enter(
    runtime: SopNodeRuntimePort,
    config: Record<string, unknown>,
    overrides: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const out = (await new SopAgentHandler(runtime).execute(
      {},
      config,
      context({ rawConfig: config, ...overrides }),
    )) as ResumableNodeHandlerOutput;
    return out._resumeState as Record<string, unknown>;
  }

  async function turnContextFor(
    config: Record<string, unknown>,
    overrides: Record<string, unknown>,
  ): Promise<SopNodeTurnRequest['ctx']> {
    const runtime = fakeRuntime();
    const state = await enter(runtime, config, overrides);
    await new SopAgentHandler(runtime).processMultiTurnMessage(ASKED, state, {
      source: 'ai_message',
    });
    return runtime.runTurn.mock.calls[0][0].ctx;
  }

  async function lastTurn(
    result: SopTurnResult,
    threadService?: ConversationThreadService,
  ): Promise<NodeHandlerOutput> {
    const runtime = fakeRuntime();
    const state = await enter(runtime, OOS_CONFIG, {
      outOfScopePortConnected: true,
    });
    state.messages = [
      { role: 'user', content: ASKED },
      { role: 'assistant', content: '무엇을 도와드릴까요?' },
    ];
    if (threadService) state.conversationThreadRef = { turns: [] };
    runtime.runTurn.mockResolvedValue(result);
    return (await new SopAgentHandler(
      runtime,
      threadService,
    ).processMultiTurnMessage(AGAIN, state, {
      source: 'ai_message',
    })) as NodeHandlerOutput;
  }

  describe('턴 맥락', () => {
    it('설정을 켜고 포트가 이어졌으면 runner 에 outOfScopeAllowed 를 넘긴다', async () => {
      const ctx = await turnContextFor(OOS_CONFIG, {
        outOfScopePortConnected: true,
      });
      expect(ctx.outOfScopeAllowed).toBe(true);
    });

    it.each([
      ['설정을 끔', CONFIG, { outOfScopePortConnected: true }],
      [
        '설정이 false',
        { ...CONFIG, outOfScopePort: false },
        { outOfScopePortConnected: true },
      ],
      ['포트가 이어지지 않음', OOS_CONFIG, { outOfScopePortConnected: false }],
      ['엔진이 연결 여부를 넘기지 않음', OOS_CONFIG, {}],
      [
        '연결 여부가 참 · 거짓이 아님',
        OOS_CONFIG,
        { outOfScopePortConnected: 'yes' },
      ],
      [
        '노드 설정에 적은 연결 여부는 쓰지 않음',
        { ...OOS_CONFIG, outOfScopePortConnected: true },
        {},
      ],
    ])('%s이면 넘기지 않는다', async (_name, config, overrides) => {
      const ctx = await turnContextFor(config, overrides);
      expect(ctx).not.toHaveProperty('outOfScopeAllowed');
    });

    it('재개할 때 엔진이 다시 넣은 연결 여부를 쓴다', async () => {
      const runtime = fakeRuntime();
      const state = await enter(runtime, OOS_CONFIG, {
        outOfScopePortConnected: true,
      });
      await new SopAgentHandler(runtime).processMultiTurnMessage(
        ASKED,
        { ...state, outOfScopePortConnected: false },
        { source: 'ai_message' },
      );
      expect(runtime.runTurn.mock.calls[0][0].ctx).not.toHaveProperty(
        'outOfScopeAllowed',
      );
    });
  });

  describe('포트로 나가는 턴', () => {
    it('응답 없이 out_of_scope 포트로 끝나고 이어진 고객 메시지를 싣는다', async () => {
      const out = await lastTurn(outOfScopeResult());

      expect(out.port).toBe('out_of_scope');
      expect(out.status).toBe('ended');
      const result = resultOf(out);
      expect(result).toMatchObject({
        endReason: 'out_of_scope',
        message: '',
        customerMessage: `${ASKED}\n${AGAIN}`,
        handoff: null,
        cases: [expect.objectContaining({ caseId: 'case-1', status: 'done' })],
      });
      expect(out).not.toHaveProperty('_resumeState');
    });

    it('messages 에 빈 응답을 넣지 않는다', async () => {
      const out = await lastTurn(outOfScopeResult());
      expect(resultOf(out).messages).toEqual([
        { role: 'user', content: ASKED },
        { role: 'assistant', content: '무엇을 도와드릴까요?' },
        { role: 'user', content: AGAIN },
      ]);
    });

    it('대화 스레드에는 고객 메시지만 쌓는다', async () => {
      const threadService = {
        appendAiUserMessage: jest.fn(),
        appendAiAssistantMessage: jest.fn(),
      } as unknown as jest.Mocked<ConversationThreadService>;
      await lastTurn(outOfScopeResult(), threadService);
      expect(threadService.appendAiUserMessage).toHaveBeenCalledTimes(1);
      expect(threadService.appendAiUserMessage).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ content: AGAIN }),
      );
      expect(threadService.appendAiAssistantMessage).not.toHaveBeenCalled();
    });

    it('추적 node_end 의 포트가 out_of_scope 다', async () => {
      const out = await lastTurn(outOfScopeResult());
      const rows = (out as unknown as { _sopTraceRows: SopTraceEventInsert[] })
        ._sopTraceRows;
      expect(rows[rows.length - 1]).toMatchObject({
        type: 'node_end',
        data: { port: 'out_of_scope', turns: 2 },
      });
      expect(rows[rows.length - 1].data).not.toHaveProperty('handoffReason');
    });
  });

  it.each(['completed', 'handoff', 'user_ended', 'max_turns'] as const)(
    '%s 로 끝난 출력에는 customerMessage 가 없다',
    async (outcome) => {
      const out = await lastTurn(
        turnResult({
          outcome,
          ...(outcome === 'handoff'
            ? {
                handoff: {
                  reason: 'customer_request',
                  caseId: null,
                  cases: [],
                  values: {},
                  pendingAction: null,
                  detail: {},
                } as unknown as SopTurnResult['handoff'],
              }
            : {}),
        }),
      );
      expect(out.port).toBe(outcome);
      expect(resultOf(out)).not.toHaveProperty('customerMessage');
    },
  );

  it('대기 출력에는 customerMessage 가 없다', async () => {
    const out = await lastTurn(turnResult({}));
    expect(out.status).toBe('waiting_for_input');
    expect(resultOf(out)).not.toHaveProperty('customerMessage');
  });

  describe('설정 에코', () => {
    async function configEchoOf(
      config: Record<string, unknown>,
    ): Promise<Record<string, unknown>> {
      const out = (await new SopAgentHandler(fakeRuntime()).execute(
        {},
        config,
        context({ rawConfig: config }),
      )) as ResumableNodeHandlerOutput;
      return out.config as Record<string, unknown>;
    }

    it('대화 넘기기 설정 두 개를 적은 값대로 싣는다', async () => {
      const echo = await configEchoOf({
        ...CONFIG,
        outOfScopePort: true,
        carryOverMessage: false,
      });
      expect(echo).toMatchObject({
        outOfScopePort: true,
        carryOverMessage: false,
      });
    });

    it('설정하지 않은 노드에는 값을 비운다', async () => {
      const echo = await configEchoOf(CONFIG);
      expect(echo).toHaveProperty('outOfScopePort', undefined);
      expect(echo).toHaveProperty('carryOverMessage', undefined);
    });
  });
});

describe('SopAgentHandler 확인 카드 · 선택지 대기 (CLE-NODE-SOP-CARD 「확인 카드」 · 「선택지」)', () => {
  const CHOICE_REPLY = '어떤 걸 도와드릴까요?';

  function choiceTurnResult(
    choices: SopTurnResult['reply']['choices'],
    cases: SopCase[] = [makeCase({ status: 'awaiting_choice' })],
  ): SopTurnResult {
    return turnResult({
      outcome: 'awaiting_choice',
      state: stateWith(cases, 1),
      reply: { text: CHOICE_REPLY, cards: [], choices, asking: [] },
    });
  }

  async function afterTurn(
    runtime: jest.Mocked<SopNodeRuntimePort>,
    result: SopTurnResult,
  ): Promise<ResumableNodeHandlerOutput> {
    const handler = new SopAgentHandler(runtime);
    const first = await firstEntry(handler);
    runtime.runTurn.mockResolvedValueOnce(result);
    return (await handler.processMultiTurnMessage(
      'x',
      first._resumeState as Record<string, unknown>,
      { source: 'ai_message' },
    )) as ResumableNodeHandlerOutput;
  }

  it('첫 진입은 카드 · 선택지 없이 ai_conversation 으로 기다린다', async () => {
    const out = await firstEntry(new SopAgentHandler(fakeRuntime()));
    expect(out.meta).toMatchObject({ interactionType: 'ai_conversation' });
    expect(out._resumeState).toMatchObject({
      pendingConfirmations: [],
      pendingChoices: [],
    });
  });

  it('카드를 보인 턴은 sop_confirmation 으로 기다리고 카드를 재개 상태에 싣는다 (REQ-SOPNODE-028)', async () => {
    const runtime = fakeRuntime();
    const out = await afterTurn(runtime, cardTurnResult());
    expect(out.status).toBe('waiting_for_input');
    expect(out.meta).toMatchObject({ interactionType: 'sop_confirmation' });
    expect(out._resumeState?.pendingConfirmations).toEqual([
      {
        caseId: 'case-1',
        actionId: 'act-1',
        version: 3,
        procedureName: '주문 취소',
        actionKind: 'update',
        level: 'confirm',
        summary: '주문 O-1 을 취소합니다.',
        values: [
          {
            name: 'orderId',
            label: '주문 번호',
            value: 'O-1',
            source: 'api',
            aiGenerated: false,
            needsCheck: false,
            editable: false,
          },
          {
            name: 'reason',
            label: '취소 사유',
            value: '단순 변심',
            source: 'llm-composed',
            aiGenerated: true,
            needsCheck: true,
            editable: true,
          },
        ],
      },
    ]);
    expect(out._resumeState?.pendingChoices).toEqual([]);
  });

  it('선택지만 있으면 ai_conversation 으로 기다리고 선택지를 싣는다 (REQ-SOPNODE-035)', async () => {
    const runtime = fakeRuntime();
    const out = await afterTurn(
      runtime,
      choiceTurnResult([
        {
          caseId: 'case-1',
          options: [
            { procedureId: 'cancel_order', label: '주문 취소' },
            { procedureId: 'refund', label: '환불' },
          ],
        },
      ]),
    );
    expect(out.meta).toMatchObject({ interactionType: 'ai_conversation' });
    expect(out._resumeState?.pendingConfirmations).toEqual([]);
    expect(out._resumeState?.pendingChoices).toEqual([
      {
        caseId: 'case-1',
        options: [
          { procedureId: 'cancel_order', label: '주문 취소' },
          { procedureId: 'refund', label: '환불' },
        ],
      },
    ]);
  });

  it('카드와 선택지가 함께 있으면 sop_confirmation 으로 기다리고 둘 다 싣는다', async () => {
    const runtime = fakeRuntime();
    const card = cardTurnResult();
    const out = await afterTurn(runtime, {
      ...card,
      reply: {
        ...card.reply,
        choices: [
          {
            caseId: 'case-2',
            options: [{ procedureId: 'refund', label: '환불' }],
          },
        ],
      },
    });
    expect(out.meta).toMatchObject({ interactionType: 'sop_confirmation' });
    expect((out._resumeState?.pendingConfirmations as unknown[]).length).toBe(
      1,
    );
    expect(out._resumeState?.pendingChoices).toEqual([
      { caseId: 'case-2', options: [{ procedureId: 'refund', label: '환불' }] },
    ]);
  });

  it('수준을 올린 카드는 raisedBy 를 싣는다', async () => {
    const runtime = fakeRuntime();
    const card = cardTurnResult();
    const out = await afterTurn(runtime, {
      ...card,
      reply: {
        ...card.reply,
        cards: [
          { ...card.reply.cards[0], level: 'approve', raisedBy: 'amount' },
        ],
      },
    });
    expect(out._resumeState?.pendingConfirmations).toEqual([
      expect.objectContaining({ level: 'approve', raisedBy: 'amount' }),
    ]);
  });

  it('보인 선택지 문구와 같은 메시지는 choice 입력으로 넘기고 원문을 대화에 남긴다 (REQ-SOPNODE-035)', async () => {
    const runtime = fakeRuntime();
    const waiting = await afterTurn(
      runtime,
      choiceTurnResult([
        {
          caseId: 'case-1',
          options: [
            { procedureId: 'cancel_order', label: '주문 취소' },
            { procedureId: 'refund', label: '환불' },
          ],
        },
      ]),
    );
    runtime.runTurn.mockClear();
    const out = await new SopAgentHandler(runtime).processMultiTurnMessage(
      '  환불 ',
      waiting._resumeState as Record<string, unknown>,
      { source: 'ai_message' },
    );
    expect(runtime.runTurn.mock.calls[0][0].input).toEqual({
      kind: 'choice',
      caseId: 'case-1',
      procedureId: 'refund',
    });
    expect((resultOf(out).messages as unknown[]).slice(-2)).toEqual([
      { role: 'user', content: '  환불 ' },
      { role: 'assistant', content: '주문 번호를 알려 주세요.' },
    ]);
  });

  it.each([
    ['문구가 다름', '환불해 주세요'],
    ['두 요청 건에 같은 문구', '환불'],
  ])('선택지로 바꾸지 않고 메시지로 넘긴다: %s', async (_name, text) => {
    const runtime = fakeRuntime();
    const waiting = await afterTurn(
      runtime,
      choiceTurnResult(
        [
          {
            caseId: 'case-1',
            options: [{ procedureId: 'refund', label: '환불' }],
          },
          {
            caseId: 'case-2',
            options: [{ procedureId: 'refund', label: '환불' }],
          },
        ],
        [
          makeCase({ status: 'awaiting_choice' }),
          makeCase({ id: 'case-2', status: 'awaiting_choice' }),
        ],
      ),
    );
    runtime.runTurn.mockClear();
    await new SopAgentHandler(runtime).processMultiTurnMessage(
      text,
      waiting._resumeState as Record<string, unknown>,
      { source: 'ai_message' },
    );
    expect(runtime.runTurn.mock.calls[0][0].input).toEqual({
      kind: 'message',
      text,
    });
  });

  it('보류 중인 카드가 없으면 카드 응답으로 턴을 돌리지 않고 지금 대기를 그대로 둔다 (REQ-SOPNODE-031)', async () => {
    const runtime = fakeRuntime();
    const waiting = await afterTurn(
      runtime,
      choiceTurnResult([
        {
          caseId: 'case-1',
          options: [{ procedureId: 'refund', label: '환불' }],
        },
      ]),
    );
    runtime.runTurn.mockClear();
    runtime.check.mockClear();
    const out = (await new SopAgentHandler(runtime).processMultiTurnMessage(
      JSON.stringify({
        decision: 'confirm',
        caseId: 'case-1',
        actionId: 'act-1',
        version: 3,
      }),
      waiting._resumeState as Record<string, unknown>,
      { source: 'form_submitted' },
    )) as ResumableNodeHandlerOutput;
    expect(runtime.runTurn).not.toHaveBeenCalled();
    expect(runtime.check).not.toHaveBeenCalled();
    expect(out.status).toBe('waiting_for_input');
    expect(out.meta).toMatchObject({ interactionType: 'ai_conversation' });
    expect(out._resumeState?.pendingChoices).toEqual(
      waiting._resumeState?.pendingChoices,
    );
    expect(resultOf(out).messages).toEqual(resultOf(waiting).messages);
    // 턴을 돌리지 않았다는 표지. 엔진은 이 표지를 보고 응답 이벤트 없이 같은 대기만 다시 보낸다.
    expect(out).toHaveProperty(SOP_TURN_SKIPPED_FIELD, true);
    // 턴을 돈 직전 대기에는 표지가 없다.
    expect(waiting).not.toHaveProperty(SOP_TURN_SKIPPED_FIELD);
  });

  it('형식이 맞지 않는 카드 응답은 직전 카드를 그대로 두고 sop_confirmation 으로 기다린다', async () => {
    const runtime = fakeRuntime();
    const state = await cardWaitingState(runtime);
    runtime.runTurn.mockClear();
    const out = (await new SopAgentHandler(runtime).processMultiTurnMessage(
      '{"decision":"maybe"}',
      state,
      { source: 'form_submitted' },
    )) as ResumableNodeHandlerOutput;
    expect(runtime.runTurn).not.toHaveBeenCalled();
    expect(out.meta).toMatchObject({ interactionType: 'sop_confirmation' });
    expect(out._resumeState?.pendingConfirmations).toEqual(
      state.pendingConfirmations,
    );
    expect(out).toHaveProperty(SOP_TURN_SKIPPED_FIELD, true);
  });

  it('키가 지금 카드와 다른 응답도 runner 에 그대로 넘긴다 (REQ-SOPNODE-030)', async () => {
    const runtime = fakeRuntime();
    const state = await cardWaitingState(runtime);
    runtime.runTurn.mockClear();
    runtime.runTurn.mockResolvedValueOnce(cardTurnResult());
    const out = (await new SopAgentHandler(runtime).processMultiTurnMessage(
      JSON.stringify({
        decision: 'confirm',
        caseId: 'case-1',
        actionId: 'old-action',
        version: 2,
      }),
      state,
      { source: 'form_submitted' },
    )) as ResumableNodeHandlerOutput;
    expect(runtime.runTurn.mock.calls[0][0].input).toEqual({
      kind: 'confirmation',
      caseId: 'case-1',
      actionId: 'old-action',
      version: 2,
      decision: 'confirm',
    });
    expect(out.meta).toMatchObject({ interactionType: 'sop_confirmation' });
  });

  it('카드에 답한 뒤 카드가 없는 턴이면 카드를 비우고 ai_conversation 으로 돌아간다', async () => {
    const runtime = fakeRuntime();
    const state = await cardWaitingState(runtime);
    const out = (await new SopAgentHandler(runtime).processMultiTurnMessage(
      JSON.stringify({
        decision: 'cancel',
        caseId: 'case-1',
        actionId: 'act-1',
        version: 3,
      }),
      state,
      { source: 'form_submitted' },
    )) as ResumableNodeHandlerOutput;
    expect(out.meta).toMatchObject({ interactionType: 'ai_conversation' });
    expect(out._resumeState?.pendingConfirmations).toEqual([]);
  });
});

describe('SopAgentHandler 대화 종료', () => {
  async function stateAfterOneTurn(): Promise<Record<string, unknown>> {
    const runtime = fakeRuntime();
    runtime.runTurn.mockResolvedValue(
      turnResult({ state: stateWith([makeCase({ status: 'idle' })], 1) }),
    );
    const handler = new SopAgentHandler(runtime);
    const first = await firstEntry(handler);
    const out = (await handler.processMultiTurnMessage(
      'x',
      first._resumeState as Record<string, unknown>,
      { source: 'ai_message' },
    )) as ResumableNodeHandlerOutput;
    return out._resumeState as Record<string, unknown>;
  }

  it('user_ended 는 runner 없이 user_ended 포트로 끝나고 마지막 응답을 message 로 싣는다', async () => {
    const state = await stateAfterOneTurn();
    const out = new SopAgentHandler(fakeRuntime()).endMultiTurnConversation(
      state,
      'user_ended',
    ) as NodeHandlerOutput;
    expect(out.port).toBe('user_ended');
    expect(out.status).toBe('ended');
    const result = resultOf(out);
    expect(result).toMatchObject({
      endReason: 'user_ended',
      turnCount: 1,
      message: '주문 번호를 알려 주세요.',
      principal: PRINCIPAL,
    });
    expect(result.cases).toEqual([
      expect.objectContaining({ caseId: 'case-1', status: 'done' }),
    ]);
    expect(out.meta).toMatchObject({
      interactionType: 'ai_conversation',
      turnDebug: [expect.objectContaining({ turnIndex: 1 })],
    });
  });

  it('LLM 에러 종료는 분류로 retryable 을 다시 정하고 재시도 대기 시간을 남긴다', async () => {
    const state = await stateAfterOneTurn();
    const out = new SopAgentHandler(fakeRuntime()).endMultiTurnConversation(
      state,
      'error',
      {
        code: 'LLM_RATE_LIMIT',
        message: 'SOP turn failed: LLM call failed (rate_limit).',
        details: {
          llmErrorClass: 'rate_limit',
          retryable: true,
          retryAfterSec: 30,
        },
      },
    ) as NodeHandlerOutput & { output: Record<string, unknown> };
    expect(out.port).toBe('error');
    expect(out.output.error).toEqual({
      code: 'LLM_RATE_LIMIT',
      message: 'SOP turn failed: LLM call failed (rate_limit).',
      details: {
        llmErrorClass: 'rate_limit',
        retryable: true,
        retryAfterSec: 30,
      },
    });
    expect(resultOf(out).endReason).toBe('error');
  });

  it('LLM 에러 종료가 재시도할 수 있으면 실패한 입력으로 _retryState 를 싣는다', async () => {
    const state = await stateAfterOneTurn();
    const out = new SopAgentHandler(fakeRuntime()).endMultiTurnConversation(
      state,
      'error',
      {
        code: 'LLM_CALL_FAILED',
        message: 'x',
        details: { llmErrorClass: 'unavailable' },
      },
      '다시 보낼 메시지',
      'ai_message',
    ) as Record<string, unknown>;
    expect(out._retryState).toMatchObject({
      sopStateVersion: SOP_RUNNER_STATE_VERSION,
      state: state.state,
      sessionId: state.sessionId,
      turnCount: 1,
      messages: state.messages,
      lastUserMessage: '다시 보낼 메시지',
      lastUserMessageSource: 'ai_message',
      expiresAt: expect.any(String),
    });
    expect(out._retryState).not.toHaveProperty('principal');
  });

  // CLE-T-XVM2SP
  it.each([
    ['ai_message' as const, `${'가'.repeat(9_990)} 마지막 문장`],
    [
      'form_submitted' as const,
      JSON.stringify({ memo: '나'.repeat(4_000), last: 'end' }),
    ],
  ])('재시도할 긴 입력(%s)을 자르지 않고 싣는다', async (source, message) => {
    const out = new SopAgentHandler(fakeRuntime()).endMultiTurnConversation(
      await stateAfterOneTurn(),
      'error',
      {
        code: 'LLM_CALL_FAILED',
        message: 'x',
        details: { llmErrorClass: 'unavailable' },
      },
      message,
      source,
    ) as Record<string, unknown>;
    expect(out._retryState).toMatchObject({
      lastUserMessage: message,
      lastUserMessageSource: source,
    });
  });

  it('error 종료는 node_end 앞에 runner 범위의 error 이벤트를 남긴다', async () => {
    const state = await stateAfterOneTurn();
    const out = new SopAgentHandler(fakeRuntime()).endMultiTurnConversation(
      state,
      'error',
      {
        code: 'SOP_CONNECTION_MISSING',
        message: 'Connection for cafe24 is missing or unusable (not_found).',
        details: { service: 'cafe24', cause: 'not_found' },
      },
    ) as Record<string, unknown>;
    const rows = out._sopTraceRows as SopTraceEventInsert[];
    expect(rows.map((row) => row.type)).toEqual(['error', 'node_end']);
    expect(rows[0]).toMatchObject({
      turnIndex: 2,
      bookVersion: 3,
      data: {
        scope: 'runner',
        kind: 'SOP_CONNECTION_MISSING',
        message: 'Connection for cafe24 is missing or unusable (not_found).',
        retryable: false,
      },
    });
    expect(out._retryState).toBeUndefined();
  });

  it('SOP 노드 코드 에러 종료는 재시도할 수 없다', async () => {
    const state = await stateAfterOneTurn();
    const out = new SopAgentHandler(fakeRuntime()).endMultiTurnConversation(
      state,
      'error',
      {
        code: 'SOP_CONNECTION_MISSING',
        message: 'x',
        details: {
          service: 'cafe24',
          cause: 'not_found',
          retryable: true,
          retryAfterSec: 5,
        },
      },
    ) as NodeHandlerOutput & { output: Record<string, unknown> };
    expect(out.output.error).toEqual({
      code: 'SOP_CONNECTION_MISSING',
      message: 'x',
      details: { service: 'cafe24', cause: 'not_found', retryable: false },
    });
  });

  it('에러 페이로드가 없으면 SOP_TURN_FAILED 로 끝난다', () => {
    const out = new SopAgentHandler(fakeRuntime()).endMultiTurnConversation(
      { sessionId: 's-1' },
      'error',
    ) as NodeHandlerOutput & { output: Record<string, unknown> };
    expect(out.output.error).toMatchObject({
      code: 'SOP_TURN_FAILED',
      details: { retryable: false },
    });
    expect(resultOf(out)).toMatchObject({
      sessionId: 's-1',
      turnCount: 0,
      cases: [],
    });
  });
});

describe('SopAgentHandler 재개 턴 에러 (CLE-EXEC-STATE-TURNFAIL)', () => {
  const GUIDANCE = SOP_PROVIDER_ERROR_TEXT.rate_limit;

  function rowsOf(output: Record<string, unknown>): SopTraceEventInsert[] {
    return (output._sopTraceRows ?? []) as SopTraceEventInsert[];
  }

  function event(
    type: SopTraceEvent['type'],
    data: Record<string, unknown>,
    bookVersion: number | null = 3,
  ): SopTraceEvent {
    return {
      type,
      executionId: 'exec-1',
      nodeId: 'node-1',
      nodeExecutionId: 'ne-1',
      turnIndex: 2,
      caseId: null,
      bookId: BOOK_ID,
      bookVersion,
      at: '2026-12-11T00:00:00.000Z',
      data,
    };
  }

  /** 한 턴을 돈 대기 상태(턴 1, 요청 건 하나)와 그 상태를 만든 핸들러 · 런타임 */
  async function afterOneTurn(threadService?: ConversationThreadService) {
    const runtime = fakeRuntime();
    const handler = new SopAgentHandler(runtime, threadService);
    const first = await firstEntry(handler);
    const waiting = (await handler.processMultiTurnMessage(
      '주문 취소해 주세요',
      first._resumeState as Record<string, unknown>,
      { source: 'ai_message' },
    )) as ResumableNodeHandlerOutput;
    const state = waiting._resumeState as Record<string, unknown>;
    return { runtime, handler, state };
  }

  /** runner 가 LLM 에러로 끝낸 턴. 상태는 턴 전 상태 그대로다(sop-run-turn `finishError`). */
  function failWithLlmError(
    runtime: jest.Mocked<SopNodeRuntimePort>,
    kind: 'rate_limit' | 'auth' | 'timeout' | 'empty_reply',
    before: SopRunnerState,
    retryAfterMs?: number,
  ): void {
    runtime.runTurn.mockImplementation(async (req: SopNodeTurnRequest) => {
      req.onCallRecord?.({
        turnIndex: 2,
        callIndex: 0,
        record: { durationMs: 9 },
      });
      const events = [
        event('llm', {
          op: 'classify',
          role: 'judgment',
          usage: { input: 11, output: 0 },
          model: 'judge-model',
          durationMs: 9,
          callIndex: 0,
        }),
        event('error', {
          scope: 'llm',
          kind,
          message: 'provider said no',
          retryable: false,
        }),
        event('reply', { text: SOP_PROVIDER_ERROR_TEXT[kind] }),
        event('turn_end', { reason: 'error' }),
      ];
      for (const item of events) req.trace?.emit(item);
      return turnResult({
        state: before,
        outcome: 'error',
        error: {
          kind,
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        },
        reply: {
          text: SOP_PROVIDER_ERROR_TEXT[kind],
          cards: [],
          choices: [],
          asking: [],
        },
        trace: events,
        timings: {
          totalMs: 40,
          stages: {},
          llmMs: 9,
          llmCalls: 1,
          toolMs: 0,
          toolCalls: 0,
        },
      });
    });
  }

  async function turnErrorOf(
    promise: Promise<unknown>,
  ): Promise<{ err: SopNodeError; turn: TurnErrorOutput }> {
    const err = (await promise.catch((err_: unknown) => err_)) as SopNodeError;
    expect(err).toBeInstanceOf(SopNodeError);
    const turn = turnErrorOutputOf(err);
    expect(turn).not.toBeNull();
    return { err, turn: turn as TurnErrorOutput };
  }

  it('LLM 에러 턴은 고정 안내를 응답으로 실은 에러 출력을 에러에 붙여 던진다', async () => {
    const { runtime, handler, state } = await afterOneTurn();
    const before = readSopCheckpoint(state)!.state;
    failWithLlmError(runtime, 'rate_limit', before);

    const { err, turn } = await turnErrorOf(
      handler.processMultiTurnMessage('환불도 해 주세요', state, {
        source: 'ai_message',
      }),
    );

    expect(err.code).toBe('LLM_RATE_LIMIT');
    expect(turn.hasReply).toBe(true);
    const out = turn.output;
    expect(out).toMatchObject({ port: 'error', status: 'ended' });
    expect(out._resumeState).toBeUndefined();
    const result = resultOf(out);
    expect(result).toMatchObject({
      endReason: 'error',
      message: GUIDANCE,
      handoff: null,
      turnCount: 1,
    });
    // 요청 건은 턴 전 상태 그대로(진행 중)다.
    expect(result.cases).toEqual([
      expect.objectContaining({ caseId: 'case-1', status: 'asking' }),
    ]);
    expect(result.messages).toEqual([
      { role: 'user', content: '주문 취소해 주세요' },
      { role: 'assistant', content: '주문 번호를 알려 주세요.' },
      { role: 'user', content: '환불도 해 주세요' },
      { role: 'assistant', content: GUIDANCE },
    ]);
    expect((out.output as Record<string, unknown>).error).toEqual({
      code: 'LLM_RATE_LIMIT',
      message: 'SOP turn failed: LLM call failed (rate_limit).',
      details: { llmErrorClass: 'rate_limit', retryable: true },
    });
    // 그 턴의 LLM 호출 기록과 토큰이 에러 출력에 남는다.
    expect((out.meta as Record<string, unknown>).turnDebug).toEqual([
      expect.objectContaining({ turnIndex: 1 }),
      {
        turnIndex: 2,
        llmCalls: [{ durationMs: 9 }],
        totalDurationMs: 40,
      },
    ]);
    expect(out.meta).toMatchObject({ inputTokens: 11 });
  });

  it('LLM 에러 턴의 추적은 runner 이벤트 뒤에 node_end(error) 를 남긴다', async () => {
    const { runtime, handler, state } = await afterOneTurn();
    failWithLlmError(runtime, 'rate_limit', readSopCheckpoint(state)!.state);

    const { turn } = await turnErrorOf(
      handler.processMultiTurnMessage('환불도 해 주세요', state, {
        source: 'ai_message',
      }),
    );

    const rows = rowsOf(turn.output);
    expect(rows.map((row) => row.type)).toEqual([
      'llm',
      'error',
      'reply',
      'turn_end',
      'node_end',
    ]);
    expect(rows[1].data).toMatchObject({ scope: 'llm', kind: 'rate_limit' });
    expect(rows[4]).toMatchObject({
      turnIndex: 2,
      bookVersion: 3,
      data: {
        port: 'error',
        turns: 1,
        cases: [{ caseId: 'case-1', status: 'asking' }],
      },
    });
  });

  it('첫 턴의 LLM 에러는 턴 전 상태에 승인 버전이 없어도 runner 이벤트의 버전으로 node_end 를 남긴다', async () => {
    const runtime = fakeRuntime();
    const handler = new SopAgentHandler(runtime);
    const state = (await firstEntry(handler))._resumeState as Record<
      string,
      unknown
    >;
    const before = readSopCheckpoint(state)!.state;
    expect(before.lastVersion).toBeNull();
    failWithLlmError(runtime, 'timeout', before);

    const { turn } = await turnErrorOf(
      handler.processMultiTurnMessage('안녕하세요', state, {
        source: 'ai_message',
      }),
    );

    const nodeEnd = rowsOf(turn.output).find((row) => row.type === 'node_end');
    expect(nodeEnd).toMatchObject({
      bookVersion: 3,
      turnIndex: 1,
      data: { port: 'error', turns: 0 },
    });
  });

  it('재시도할 수 있는 LLM 에러는 턴 전 상태와 그 턴의 입력을 _retryState 로 싣는다', async () => {
    const { runtime, handler, state } = await afterOneTurn();
    const before = readSopCheckpoint(state)!;
    failWithLlmError(runtime, 'rate_limit', before.state);
    const now = Date.now();

    const { turn } = await turnErrorOf(
      handler.processMultiTurnMessage('환불도 해 주세요', state, {
        source: 'ai_message',
      }),
    );

    const retry = turn.output._retryState as Record<string, unknown>;
    expect(retry).toMatchObject({
      sopStateVersion: SOP_RUNNER_STATE_VERSION,
      state: state.state,
      sessionId: before.sessionId,
      tokens: before.tokens,
      turnDebugHistory: before.turnDebugHistory,
      messages: state.messages,
      turnCount: 1,
      lastUserMessage: '환불도 해 주세요',
      lastUserMessageSource: 'ai_message',
    });
    const expiresAt = Date.parse(retry.expiresAt as string);
    expect(expiresAt).toBeGreaterThanOrEqual(now + 60 * 60_000 - 1_000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + 60 * 60_000 + 1_000);
    // 자격 증명 · 실행 식별 · principal · identity · 평가한 설정은 싣지 않는다(허용 목록).
    for (const key of [
      'principal',
      'identity',
      'llmConfigId',
      'executionId',
      'nodeExecutionId',
      'workspaceId',
      'sopNodeConfig',
      'rawConfig',
      'conversationThreadRef',
    ]) {
      expect(retry).not.toHaveProperty(key);
    }
    // 다시 돌릴 때 엔진이 이 값으로 재개 상태를 만든다. 체크포인트로 읽혀야 한다.
    expect(readSopCheckpoint(retry)).toEqual(before);
  });

  it('확인 카드 응답 턴의 _retryState 는 카드 응답 원문과 form_submitted 를 싣는다', async () => {
    const runtime = fakeRuntime();
    const handler = new SopAgentHandler(runtime);
    const state = await cardWaitingState(runtime);
    failWithLlmError(runtime, 'timeout', readSopCheckpoint(state)!.state);
    const card = JSON.stringify({
      decision: 'confirm',
      caseId: 'case-1',
      actionId: 'act-1',
      version: 2,
    });

    const { turn } = await turnErrorOf(
      handler.processMultiTurnMessage(card, state, {
        source: 'form_submitted',
      }),
    );

    expect(turn.output._retryState).toMatchObject({
      lastUserMessage: card,
      lastUserMessageSource: 'form_submitted',
    });
    expect(resultOf(turn.output).messages).toEqual(
      expect.arrayContaining([{ role: 'user', content: '확정' }]),
    );
  });

  // 빈 응답은 어댑터가 이미 다시 물었다. AI 에이전트 노드와 같이 LLM_RESPONSE_INVALID 를 재시도할 수 없게 낸다.
  it.each([
    ['auth', 'LLM_CALL_FAILED'],
    ['empty_reply', 'LLM_RESPONSE_INVALID'],
  ] as const)(
    '재시도할 수 없는 LLM 에러(%s)는 _retryState 를 싣지 않는다',
    async (kind, code) => {
      const { runtime, handler, state } = await afterOneTurn();
      failWithLlmError(runtime, kind, readSopCheckpoint(state)!.state);

      const { err, turn } = await turnErrorOf(
        handler.processMultiTurnMessage('x', state, { source: 'ai_message' }),
      );

      expect(err.code).toBe(code);
      expect(turn.output._retryState).toBeUndefined();
      expect(
        (
          (turn.output.output as Record<string, unknown>).error as {
            details: Record<string, unknown>;
          }
        ).details,
      ).toEqual({ llmErrorClass: kind, retryable: false });
    },
  );

  it('제공자가 대기 시간을 알린 rate_limit 턴은 retryAfterSec 을 에러와 출력에 싣는다', async () => {
    const { runtime, handler, state } = await afterOneTurn();
    failWithLlmError(
      runtime,
      'rate_limit',
      readSopCheckpoint(state)!.state,
      29_500,
    );

    const { err, turn } = await turnErrorOf(
      handler.processMultiTurnMessage('환불도 해 주세요', state, {
        source: 'ai_message',
      }),
    );

    expect(err.details).toEqual({
      llmErrorClass: 'rate_limit',
      retryAfterSec: 30,
    });
    expect((turn.output.output as Record<string, unknown>).error).toEqual({
      code: 'LLM_RATE_LIMIT',
      message: 'SOP turn failed: LLM call failed (rate_limit).',
      details: {
        llmErrorClass: 'rate_limit',
        retryAfterSec: 30,
        retryable: true,
      },
    });
    expect(turn.output._retryState).toBeDefined();
  });

  it('LLM 에러 턴은 고객 입력과 고정 안내를 대화 스레드에 쌓는다', async () => {
    const threadService = {
      appendAiUserMessage: jest.fn(),
      appendAiAssistantMessage: jest.fn(),
    } as unknown as jest.Mocked<ConversationThreadService>;
    const { runtime, handler, state } = await afterOneTurn(threadService);
    const thread = { turns: [] };
    state.conversationThreadRef = thread;
    failWithLlmError(runtime, 'rate_limit', readSopCheckpoint(state)!.state);

    await turnErrorOf(
      handler.processMultiTurnMessage('환불도 해 주세요', state, {
        source: 'ai_message',
      }),
    );

    expect(threadService.appendAiUserMessage).toHaveBeenLastCalledWith(
      { conversationThread: thread },
      expect.objectContaining({ content: '환불도 해 주세요' }),
    );
    expect(threadService.appendAiAssistantMessage).toHaveBeenLastCalledWith(
      { conversationThread: thread },
      expect.objectContaining({ content: GUIDANCE }),
    );
  });

  it('알 수 없는 턴 결과는 runner 예외와 같이 다루고 고객 입력을 스레드에 한 번만 쌓는다', async () => {
    const threadService = {
      appendAiUserMessage: jest.fn(),
      appendAiAssistantMessage: jest.fn(),
    } as unknown as jest.Mocked<ConversationThreadService>;
    const { runtime, handler, state } = await afterOneTurn(threadService);
    state.conversationThreadRef = { turns: [] };
    threadService.appendAiUserMessage.mockClear();
    threadService.appendAiAssistantMessage.mockClear();
    jest
      .spyOn(
        (handler as unknown as { logger: { error: () => void } }).logger,
        'error',
      )
      .mockImplementation(() => undefined);
    runtime.runTurn.mockResolvedValue(
      turnResult({
        outcome: 'mystery' as SopTurnResult['outcome'],
        reply: { text: '이상한 응답', cards: [], choices: [], asking: [] },
      }),
    );

    const { err, turn } = await turnErrorOf(
      handler.processMultiTurnMessage('환불도 해 주세요', state, {
        source: 'ai_message',
      }),
    );

    expect(err.code).toBe('SOP_TURN_FAILED');
    expect(turn.hasReply).toBe(false);
    expect(resultOf(turn.output).message).toBe('주문 번호를 알려 주세요.');
    expect(threadService.appendAiUserMessage).toHaveBeenCalledTimes(1);
    expect(threadService.appendAiAssistantMessage).not.toHaveBeenCalled();
  });

  it('runner 예외는 응답 없는 에러 출력을 붙이고 그때까지의 추적과 LLM 호출 기록을 남긴다', async () => {
    const threadService = {
      appendAiUserMessage: jest.fn(),
      appendAiAssistantMessage: jest.fn(),
    } as unknown as jest.Mocked<ConversationThreadService>;
    const { runtime, handler, state } = await afterOneTurn(threadService);
    state.conversationThreadRef = { turns: [] };
    threadService.appendAiAssistantMessage.mockClear();
    jest
      .spyOn(
        (handler as unknown as { logger: { error: () => void } }).logger,
        'error',
      )
      .mockImplementation(() => undefined);
    runtime.runTurn.mockImplementation(async (req: SopNodeTurnRequest) => {
      req.onCallRecord?.({
        turnIndex: 2,
        callIndex: 0,
        record: { durationMs: 4 },
      });
      req.trace?.emit(
        event('llm', {
          op: 'classify',
          role: 'judgment',
          usage: { input: 5, output: 2 },
          model: 'judge-model',
          durationMs: 4,
          callIndex: 0,
        }),
      );
      throw new Error('secret internal detail');
    });

    const { err, turn } = await turnErrorOf(
      handler.processMultiTurnMessage('환불도 해 주세요', state, {
        source: 'ai_message',
      }),
    );

    expect(err.code).toBe('SOP_TURN_FAILED');
    expect(turn.hasReply).toBe(false);
    expect(turn.output._retryState).toBeUndefined();
    const result = resultOf(turn.output);
    // 이번 턴의 응답은 없다. message 는 마지막 응답 그대로다.
    expect(result.message).toBe('주문 번호를 알려 주세요.');
    expect(result.messages).toEqual([
      { role: 'user', content: '주문 취소해 주세요' },
      { role: 'assistant', content: '주문 번호를 알려 주세요.' },
      { role: 'user', content: '환불도 해 주세요' },
    ]);
    expect(threadService.appendAiAssistantMessage).not.toHaveBeenCalled();
    expect((turn.output.meta as Record<string, unknown>).turnDebug).toEqual([
      expect.objectContaining({ turnIndex: 1 }),
      expect.objectContaining({ turnIndex: 2, llmCalls: [{ durationMs: 4 }] }),
    ]);
    const rows = rowsOf(turn.output);
    expect(rows.map((row) => row.type)).toEqual(['llm', 'error', 'node_end']);
    expect(rows[1]).toMatchObject({
      turnIndex: 2,
      bookVersion: 3,
      data: {
        scope: 'runner',
        kind: 'SOP_TURN_FAILED',
        message: 'SOP turn failed.',
        retryable: false,
      },
    });
    expect(JSON.stringify(rows)).not.toContain('secret');
    expect(rows[2].data).toMatchObject({ port: 'error' });
  });

  it('노드 신호가 끊긴 뒤 멈춘 턴은 에러 출력 없이 AbortError 로 던져 엔진이 cancelled 로 마감한다', async () => {
    const { runtime, handler, state } = await afterOneTurn();
    const controller = new AbortController();
    runtime.runTurn.mockImplementation(async () => {
      controller.abort();
      throw new SopTurnAbortedError();
    });

    const err = await handler
      .processMultiTurnMessage('환불도 해 주세요', state, {
        source: 'ai_message',
        signal: controller.signal,
      })
      .catch((err_: unknown) => err_);

    expect(err).toBeInstanceOf(Error);
    expect((err as Error).name).toBe('AbortError');
    expect((err as Error).cause).toBeInstanceOf(SopTurnAbortedError);
    expect(err).not.toBeInstanceOf(SopNodeError);
    // 취소는 실패가 아니라서 추적 · 고정 안내 · 재시도 상태를 붙이지 않는다.
    expect(turnErrorOutputOf(err)).toBeNull();
  });

  it('노드 신호가 열려 있으면 runner 의 시한 초과는 노드 실패(LLM_CALL_FAILED)로 남는다', async () => {
    const { runtime, handler, state } = await afterOneTurn();
    const before = readSopCheckpoint(state)!;
    failWithLlmError(runtime, 'timeout', before.state);
    const controller = new AbortController();

    const { err, turn } = await turnErrorOf(
      handler.processMultiTurnMessage('환불도 해 주세요', state, {
        source: 'ai_message',
        signal: controller.signal,
      }),
    );

    expect(err.code).toBe('LLM_CALL_FAILED');
    expect(
      (turn.output.output as { error: { details: unknown } }).error.details,
    ).toEqual({ llmErrorClass: 'timeout', retryable: true });
    expect(turn.output._retryState).toBeDefined();
  });
});

describe('SopAgentHandler 턴 추적 저장 행 (CLE-SOP-EVAL-TRACE 「저장 시점」)', () => {
  function rowsOf(output: unknown): SopTraceEventInsert[] | undefined {
    return (output as Record<string, unknown>)._sopTraceRows as
      SopTraceEventInsert[] | undefined;
  }

  async function turnWith(
    result: SopTurnResult,
    events: SopTraceEvent[] = [],
  ): Promise<{ state: Record<string, unknown>; out: unknown }> {
    const runtime = fakeRuntime();
    const handler = new SopAgentHandler(runtime);
    const state = (await firstEntry(handler))._resumeState as Record<
      string,
      unknown
    >;
    runtime.runTurn.mockImplementation(async (req: SopNodeTurnRequest) => {
      for (const event of events) req.trace?.emit(event);
      return result;
    });
    const out = await handler.processMultiTurnMessage('x', state, {
      source: 'ai_message',
    });
    return { state, out };
  }

  it('대기로 돌아가는 턴은 runner 이벤트를 저장 행으로 싣고 node_end 는 남기지 않는다', async () => {
    const event = llmEvent('judgment', { input: 10, output: 2 }, 'judge-model');
    const { state, out } = await turnWith(turnResult({}), [event]);

    expect(rowsOf(out)).toEqual([
      {
        workspaceId: 'ws-1',
        workflowId: 'wf-1',
        executionId: 'exec-1',
        nodeExecutionId: 'ne-1',
        nodeId: 'node-1',
        sessionId: state.sessionId,
        turnIndex: 1,
        caseId: null,
        bookId: BOOK_ID,
        bookVersion: 3,
        type: 'llm',
        data: event.data,
        at: new Date(event.at),
      },
    ]);
    // 저장 행은 내부 필드에만 있다. 출력 · 재개 상태에는 싣지 않는다.
    const output = out as ResumableNodeHandlerOutput;
    expect(JSON.stringify(output.output)).not.toContain('"type":"llm"');
    expect(output._resumeState).not.toHaveProperty('_sopTraceRows');
  });

  it('runner 가 이벤트를 남기지 않은 대기 턴은 저장 행 필드를 싣지 않는다', async () => {
    const { out } = await turnWith(turnResult({}));
    expect(out).not.toHaveProperty('_sopTraceRows');
  });

  it('포트로 나가는 턴은 runner 이벤트 뒤에 node_end 를 남긴다 (idle 은 done)', async () => {
    const event = llmEvent('judgment', { input: 10, output: 2 }, 'judge-model');
    const { out } = await turnWith(
      turnResult({
        outcome: 'completed',
        state: stateWith(
          [
            makeCase({ status: 'idle' }),
            makeCase({ id: 'case-2', status: 'handed_off' }),
          ],
          1,
        ),
      }),
      [event],
    );

    const rows = rowsOf(out)!;
    expect(rows.map((row) => row.type)).toEqual(['llm', 'node_end']);
    expect(rows[1]).toMatchObject({
      turnIndex: 1,
      caseId: null,
      bookId: BOOK_ID,
      bookVersion: 3,
      data: {
        port: 'completed',
        cases: [
          { caseId: 'case-1', status: 'done' },
          { caseId: 'case-2', status: 'handed_off' },
        ],
        turns: 1,
      },
    });
    expect(rows[1].data).not.toHaveProperty('handoffReason');
  });

  it('처리 넘김 node_end 는 넘김 사유를 싣는다', async () => {
    const { out } = await turnWith(
      turnResult({
        outcome: 'handoff',
        state: stateWith([makeCase({ status: 'handed_off' })], 1),
        handoff: {
          reason: 'approval_required',
          caseId: 'case-1',
          cases: [makeCase()],
          values: {},
          pendingAction: null,
          detail: {},
        },
      }),
    );
    expect(rowsOf(out)).toEqual([
      expect.objectContaining({
        type: 'node_end',
        data: {
          port: 'handoff',
          handoffReason: 'approval_required',
          cases: [{ caseId: 'case-1', status: 'handed_off' }],
          turns: 1,
        },
      }),
    ]);
  });

  it('저장 행으로 바꿀 수 없는 이벤트가 있으면 그 턴의 추적을 버리고 턴은 그대로 끝낸다', async () => {
    const runtime = fakeRuntime();
    const handler = new SopAgentHandler(runtime);
    const errorSpy = jest
      .spyOn(
        (handler as unknown as { logger: { error: (m: string) => void } })
          .logger,
        'error',
      )
      .mockImplementation(() => undefined);
    const state = (await firstEntry(handler))._resumeState as Record<
      string,
      unknown
    >;
    runtime.runTurn.mockImplementation(async (req: SopNodeTurnRequest) => {
      req.trace?.emit({
        ...llmEvent('judgment', { input: 1, output: 1 }, 'judge-model'),
        bookId: null,
        bookVersion: null,
      });
      return turnResult({});
    });

    const out = (await handler.processMultiTurnMessage('x', state, {
      source: 'ai_message',
    })) as ResumableNodeHandlerOutput;

    expect(out.status).toBe('waiting_for_input');
    expect(out).not.toHaveProperty('_sopTraceRows');
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('SOP trace dropped (execution exec-1)'),
    );
  });

  it('대화 종료 명령은 runner 없이 다음 턴 번호로 node_end 하나를 남긴다', async () => {
    const { out: turnOut } = await turnWith(
      turnResult({ state: stateWith([makeCase({ status: 'idle' })], 1) }),
    );
    const state = (turnOut as ResumableNodeHandlerOutput)
      ._resumeState as Record<string, unknown>;

    const out = new SopAgentHandler(fakeRuntime()).endMultiTurnConversation(
      state,
      'user_ended',
    );

    expect(rowsOf(out)).toEqual([
      expect.objectContaining({
        type: 'node_end',
        executionId: 'exec-1',
        nodeExecutionId: 'ne-1',
        sessionId: state.sessionId,
        turnIndex: 2,
        bookId: BOOK_ID,
        bookVersion: 3,
        data: {
          port: 'user_ended',
          cases: [{ caseId: 'case-1', status: 'done' }],
          turns: 1,
        },
      }),
    ]);
  });

  it('턴을 한 번도 돌리지 않고 끝내면 승인 버전이 없어 node_end 를 남기지 않는다', async () => {
    const handler = new SopAgentHandler(fakeRuntime());
    const state = (await firstEntry(handler))._resumeState as Record<
      string,
      unknown
    >;
    const out = handler.endMultiTurnConversation(state, 'user_ended');
    expect((out as NodeHandlerOutput).port).toBe('user_ended');
    expect(out).not.toHaveProperty('_sopTraceRows');
  });
});

describe('SopAgentHandler 출력 actions (CLE-NODE-SOP-OUTPUT 「출력 케이스」)', () => {
  it('실행 기록을 도구 · API · 호출 ID · 결과로 옮긴다', async () => {
    const runtime = fakeRuntime();
    const handler = new SopAgentHandler(runtime);
    const state = (await firstEntry(handler))._resumeState as Record<
      string,
      unknown
    >;
    const base = {
      procedureId: 'cancel_order',
      effect: 'update' as const,
      replayed: false,
      outputNames: [],
      pendingActionId: null,
    };
    runtime.runTurn.mockResolvedValue(
      turnResult({
        state: stateWith(
          [
            makeCase({
              actions: [
                {
                  ...base,
                  toolContractId: 'orders.cancel',
                  callSeq: 2,
                  api: 'cafe24 orders_cancel',
                  mocked: false,
                  ok: true,
                  turn: 1,
                },
                {
                  ...base,
                  toolContractId: 'orders.cancel',
                  callSeq: 1,
                  api: 'cafe24 orders_cancel',
                  mocked: true,
                  ok: true,
                  turn: 1,
                },
                {
                  ...base,
                  toolContractId: 'orders.refund',
                  callSeq: 3,
                  api: null,
                  mocked: false,
                  ok: false,
                  errorClass: 'timeout',
                  turn: 1,
                },
                // 이 필드들을 더하기 전에 저장한 상태의 기록
                {
                  ...base,
                  toolContractId: 'orders.get',
                  ok: false,
                  turn: 1,
                },
              ],
            }),
          ],
          1,
        ),
      }),
    );

    const out = await handler.processMultiTurnMessage('x', state, {
      source: 'ai_message',
    });

    const [item] = resultOf(out).cases as Array<{ actions: unknown[] }>;
    expect(item.actions).toEqual([
      {
        tool: 'orders.cancel',
        api: 'cafe24 orders_cancel',
        callId: 'ne-1:1:2',
        outcome: 'ok',
      },
      {
        tool: 'orders.cancel',
        api: 'cafe24 orders_cancel',
        callId: 'ne-1:1:1',
        outcome: 'mocked',
      },
      {
        tool: 'orders.refund',
        api: '',
        callId: 'ne-1:1:3',
        outcome: 'timeout',
      },
      { tool: 'orders.get', api: '', callId: '', outcome: 'failed' },
    ]);
  });
});

describe('toTurnInput', () => {
  it('ai_message 는 메시지 입력이다', () => {
    expect(toTurnInput('hi', 'ai_message')).toEqual({
      kind: 'message',
      text: 'hi',
    });
    expect(toTurnInput('hi', undefined)).toEqual({
      kind: 'message',
      text: 'hi',
    });
  });

  it('modify 응답만 changes 를 싣는다', () => {
    const base = { caseId: 'c', actionId: 'a', version: 1 };
    expect(
      toTurnInput(
        JSON.stringify({ ...base, decision: 'modify', changes: { qty: 2 } }),
        'form_submitted',
      ),
    ).toEqual({
      kind: 'confirmation',
      ...base,
      decision: 'modify',
      changes: { qty: 2 },
    });
    expect(
      toTurnInput(
        JSON.stringify({ ...base, decision: 'cancel', changes: { qty: 2 } }),
        'form_submitted',
      ),
    ).toEqual({ kind: 'confirmation', ...base, decision: 'cancel' });
  });

  it.each([
    ['JSON 이 아님', 'not json'],
    ['객체가 아님', '"x"'],
    [
      'decision 없음',
      JSON.stringify({ caseId: 'c', actionId: 'a', version: 1 }),
    ],
    [
      'version 이 정수가 아님',
      JSON.stringify({
        decision: 'confirm',
        caseId: 'c',
        actionId: 'a',
        version: 1.5,
      }),
    ],
    [
      'caseId 가 문자열이 아님',
      JSON.stringify({
        decision: 'confirm',
        caseId: 1,
        actionId: 'a',
        version: 1,
      }),
    ],
    [
      'changes 가 배열',
      JSON.stringify({
        decision: 'modify',
        caseId: 'c',
        actionId: 'a',
        version: 1,
        changes: [],
      }),
    ],
  ])('형식이 맞지 않으면 null 이다: %s', (_name, raw) => {
    expect(toTurnInput(raw, 'form_submitted')).toBeNull();
  });
});

// 근거: [SOP 에이전트 노드 — 워크플로우](CLE-NODE-SOP-WF), [워크플로우 바인딩 「부르기 전」](CLE-SOP-TOOL-SERVICE-WF)
describe('SopAgentHandler 의 서브 워크플로우', () => {
  const WORKFLOW_ID = '44444444-4444-4444-8444-444444444444';
  const WF_CONFIG = { ...CONFIG, workflows: { '교환 접수': WORKFLOW_ID } };
  const WF_CHECK: SopNodeCheckResult = {
    ...(OK_CHECK as Extract<SopNodeCheckResult, { ok: true }>),
    workflows: { '교환 접수': WORKFLOW_ID },
  };

  async function enter(
    runtime: SopNodeRuntimePort,
    config: Record<string, unknown>,
    overrides: Partial<ExecutionContext> = {},
  ): Promise<Record<string, unknown>> {
    const out = (await new SopAgentHandler(runtime).execute(
      {},
      config,
      context({ rawConfig: config, ...overrides }),
    )) as ResumableNodeHandlerOutput;
    return out._resumeState as Record<string, unknown>;
  }

  it('첫 진입과 턴마다 노드 설정의 값을 확인에 넘긴다', async () => {
    const runtime = fakeRuntime(WF_CHECK);
    const state = await enter(runtime, WF_CONFIG);
    await new SopAgentHandler(runtime).processMultiTurnMessage('x', state, {
      source: 'ai_message',
    });
    expect(
      runtime.check.mock.calls.map(([request]) => request.workflows),
    ).toEqual([WF_CONFIG.workflows, WF_CONFIG.workflows]);
  });

  it('확인이 돌려준 맵과 깊이를 턴 맥락에 넣는다', async () => {
    const runtime = fakeRuntime(WF_CHECK);
    const state = await enter(runtime, WF_CONFIG, { recursionDepth: 4 });
    await new SopAgentHandler(runtime).processMultiTurnMessage('x', state, {
      source: 'ai_message',
    });
    const { ctx } = runtime.runTurn.mock.calls[0][0];
    expect(ctx.workflows).toEqual({ '교환 접수': WORKFLOW_ID });
    expect(ctx.recursionDepth).toBe(4);
  });

  it('재개할 때는 엔진이 다시 넣은 깊이를 쓴다', async () => {
    const runtime = fakeRuntime(WF_CHECK);
    const state = await enter(runtime, WF_CONFIG, { recursionDepth: 4 });
    await new SopAgentHandler(runtime).processMultiTurnMessage(
      'x',
      { ...state, recursionDepth: 7 },
      { source: 'ai_message' },
    );
    expect(runtime.runTurn.mock.calls[0][0].ctx.recursionDepth).toBe(7);
  });

  it('확인에서 걸리면 runner 를 부르지 않고 이름표와 까닭을 던진다 (REQ-SOPNODE-054)', async () => {
    const runtime = fakeRuntime(WF_CHECK);
    const state = await enter(runtime, WF_CONFIG);
    runtime.check.mockResolvedValue({
      ok: false,
      failure: {
        code: 'SOP_WORKFLOW_MISSING',
        workflow: '교환 접수',
        cause: 'not_found',
      },
    });
    await expect(
      new SopAgentHandler(runtime).processMultiTurnMessage('x', state, {
        source: 'ai_message',
      }),
    ).rejects.toMatchObject({
      code: 'SOP_WORKFLOW_MISSING',
      details: { workflow: '교환 접수', cause: 'not_found' },
    });
    expect(runtime.runTurn).not.toHaveBeenCalled();
  });

  it('노드 등록이 받은 엔진의 실행 함수로 자식을 만든다', async () => {
    const runtime = fakeRuntime(WF_CHECK);
    const executeSync = jest.fn().mockResolvedValue({
      executionId: 'child-1',
      status: 'completed',
      output: { ticket: 'T-1' },
      callerStopped: false,
    });
    const handler = sopAgentNodeComponent.createHandler({
      sopNodeRuntime: runtime,
      workflowExecutor: { executeSync },
    } as unknown as Parameters<
      typeof sopAgentNodeComponent.createHandler
    >[0]) as SopAgentHandler;
    await handler.processMultiTurnMessage(
      'x',
      await enter(runtime, WF_CONFIG),
      {
        source: 'ai_message',
      },
    );

    const { workflowRunner } = runtime.runTurn.mock.calls[0][0];
    await expect(
      workflowRunner?.run({
        workspaceId: 'ws-1',
        workflowId: WORKFLOW_ID,
        input: {},
        parentExecutionId: 'exec-1',
        callerNodeExecutionId: 'ne-1',
        recursionDepth: 1,
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({ kind: 'ended', executionId: 'child-1' });
    expect(executeSync).toHaveBeenCalledTimes(1);
  });
});

describe('sopAgentNodeComponent', () => {
  it('AI_COMPONENTS 에 한 줄로 등록된다 (REQ-SOPNODE-001)', () => {
    expect(AI_COMPONENTS).toContain(sopAgentNodeComponent);
    expect(
      AI_COMPONENTS.filter((c) => c.metadata.type === 'sop_agent'),
    ).toHaveLength(1);
  });

  it('createHandler 가 의존성의 런타임으로 SopAgentHandler 를 만든다', async () => {
    const runtime = fakeRuntime();
    const handler = sopAgentNodeComponent.createHandler({
      sopNodeRuntime: runtime,
    } as unknown as Parameters<typeof sopAgentNodeComponent.createHandler>[0]);
    expect(handler).toBeInstanceOf(SopAgentHandler);
    await handler.execute({}, CONFIG, context());
    expect(runtime.check).toHaveBeenCalledTimes(1);
  });
});
