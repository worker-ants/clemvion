import type { ConversationThreadService } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import type {
  SopNodeRuntimePort,
  SopNodeTurnRequest,
} from '../../../modules/sop/node/sop-node-runtime';
import {
  createInitialSopRunnerState,
  type SopApprovalRequested,
  type SopCase,
  type SopConfirmCard,
  type SopTurnResult,
} from '../../../modules/sop/runner';
import { turnErrorOutputOf } from '../../core/turn-error-output';
import type {
  ExecutionContext,
  ResumableNodeHandlerOutput,
} from '../../core/node-handler.interface';
import { SOP_APPROVAL_TURN_FIELD } from './sop-agent-approval';
import {
  SOP_NO_REPLY_FIELD,
  SOP_TURN_SKIPPED_FIELD,
} from './sop-agent-prompts';
import { SopAgentHandler } from './sop-agent.handler';

/*
 * SOP 에이전트 노드의 승인 대기와 결정 턴. 근거: NERV `CLE-SOP-APPROVAL` 「승인 대기」 · 「결정 턴」 · 「저장과 반영」,
 * `CLE-NODE-SOP-EXEC` 「턴 처리」 · 「재시도」, `CLE-NODE-SOP-OUTPUT` 「`output.result`」.
 */

const APPROVAL_ID = '33333333-3333-5333-8333-333333333333';
const REQUESTED_AT = '2026-12-20T01:00:00.000Z';
const DECIDED_AT = '2026-12-20T02:00:00.000Z';

const REQUESTED: SopApprovalRequested = {
  approvalRequestId: APPROVAL_ID,
  caseId: 'case-1',
  actionId: 'act-1',
  bookId: '11111111-1111-4111-8111-111111111111',
  bookVersion: 3,
  action: {
    procedureId: 'cancel_order',
    procedureLabel: '주문 취소',
    toolContractId: 'cafe24.order.cancel',
    toolLabel: '주문 취소',
    effect: 'update',
    api: 'cafe24 order_cancel',
    params: [],
    checks: [],
  },
  approverRole: 'editor',
  timeoutHours: 24,
};

function sopCase(overrides: Partial<SopCase> = {}): SopCase {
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
    status: 'asking',
    counters: { reentries: 0, reasks: {}, retries: 0, actionSeq: 1 },
    asking: null,
    pendingChoice: null,
    pendingAction: null,
    actions: [],
    handoff: null,
    ...overrides,
  };
}

function waitingCase(): SopCase {
  return sopCase({
    status: 'awaiting_approval',
    pendingAction: {
      id: 'act-1',
      procedureId: 'cancel_order',
      toolContractId: 'cafe24.order.cancel',
      effect: 'update',
      params: {},
      level: 'approve',
      raisedBy: null,
      version: 3,
      checks: [],
      summary: '주문 O-1 을 취소합니다.',
      summaryMissing: false,
      targetKey: ['O-1'],
    },
    approval: {
      approvalRequestId: APPROVAL_ID,
      status: 'pending',
      requestedAt: REQUESTED_AT,
      decidedAt: null,
    },
  });
}

const WAITING_CARD: SopConfirmCard = {
  caseId: 'case-1',
  actionId: 'act-1',
  version: 3,
  procedureId: 'cancel_order',
  procedureLabel: '주문 취소',
  toolContractId: 'cafe24.order.cancel',
  effect: 'update',
  level: 'approve',
  raisedBy: null,
  params: {},
  summary: '주문 O-1 을 취소합니다.',
  summaryMissing: false,
  lines: [],
  allowedDecisions: ['cancel'],
};

function turn(
  cases: SopCase[],
  turns: number,
  overrides: Partial<SopTurnResult> & { text?: string } = {},
): SopTurnResult {
  const { text = '담당자가 확인하고 있어요.', ...rest } = overrides;
  const state = createInitialSopRunnerState();
  return {
    state: {
      ...state,
      lastVersion: 3,
      cases,
      counters: { ...state.counters, turns },
    },
    reply: { text, cards: [], choices: [], asking: [] },
    outcome: 'asking',
    trace: [],
    handoff: null,
    error: null,
    timings: {
      totalMs: 1,
      stages: {},
      llmMs: 0,
      llmCalls: 0,
      toolMs: 0,
      toolCalls: 0,
    },
    ...rest,
  };
}

/** 고객이 확정해 승인을 기다리기 시작한 턴 */
function requestedTurn(): SopTurnResult {
  const result = turn([waitingCase()], 1, {
    outcome: 'awaiting_approval',
    approvals: { requested: [REQUESTED], settled: [] },
  });
  result.reply.cards = [WAITING_CARD];
  return result;
}

const CONFIG = {
  procedureBookId: '11111111-1111-4111-8111-111111111111',
  model: 'judge-model',
  approvalAction: 'wait',
  approvalTimeoutHours: 2,
  approverRole: 'admin',
};

function setup(config: Record<string, unknown> = CONFIG) {
  const runtime: jest.Mocked<SopNodeRuntimePort> = {
    check: jest.fn().mockResolvedValue({
      ok: true,
      connections: {},
      workflows: {},
      version: 3,
    }),
    runTurn: jest.fn(),
  };
  const thread = {
    appendAiUserMessage: jest.fn(),
    appendAiAssistantMessage: jest.fn(),
  };
  const handler = new SopAgentHandler(
    runtime,
    thread as unknown as ConversationThreadService,
  );
  const context = {
    executionId: 'exec-1',
    workflowId: 'wf-1',
    nodeId: 'node-1',
    nodeExecutionId: 'ne-1',
    variables: { __workspaceId: 'ws-1' },
    nodeOutputs: {},
    rawConfig: config,
    conversationThread: { turns: [] },
  } as unknown as ExecutionContext;
  const run = async (
    result: SopTurnResult,
    state: Record<string, unknown>,
    ...input: [
      string,
      Parameters<SopAgentHandler['processMultiTurnMessage']>[2],
    ]
  ) => {
    runtime.runTurn.mockResolvedValueOnce(result);
    return (await handler.processMultiTurnMessage(
      input[0],
      state,
      input[1],
    )) as ResumableNodeHandlerOutput & Record<string, unknown>;
  };
  const enter = async () =>
    ((await handler.execute({}, config, context)) as ResumableNodeHandlerOutput)
      ._resumeState as Record<string, unknown>;
  /** 승인을 기다리는 대기 출력 */
  const waitForApproval = async () =>
    run(requestedTurn(), await enter(), '주문 취소해 주세요', {
      source: 'ai_message',
    });
  return { runtime, handler, thread, run, enter, waitForApproval };
}

const APPROVED = {
  source: 'sop_approval',
  approval: { approvalRequestId: APPROVAL_ID, decision: 'approved' },
} as const;

const resultOf = (output: unknown) =>
  (output as { output: { result: Record<string, unknown> } }).output.result;
const caseOf = (output: unknown) =>
  (resultOf(output).cases as Record<string, unknown>[])[0];
const lastCall = (runtime: jest.Mocked<SopNodeRuntimePort>) =>
  runtime.runTurn.mock.calls.at(-1)![0] as SopNodeTurnRequest;

describe('SOP 에이전트 노드의 승인 설정 전달', () => {
  it('기다리기로 정했을 때만 시한과 결정할 역할을 runner 에 넘긴다', async () => {
    const waiting = setup();
    await waiting.waitForApproval();
    expect(lastCall(waiting.runtime).ctx.approvalWait).toEqual({
      timeoutHours: 2,
      approverRole: 'admin',
    });

    for (const approvalAction of [undefined, 'handoff', 'WAIT']) {
      const other = setup({ ...CONFIG, approvalAction });
      await other.run(turn([sopCase()], 1), await other.enter(), '안녕', {
        source: 'ai_message',
      });
      expect(lastCall(other.runtime).ctx).not.toHaveProperty('approvalWait');
    }
  });
});

describe('SOP 에이전트 노드의 승인 대기', () => {
  it('취소만 고를 수 있는 카드로 기다리고 만든 요청을 저장 값으로 싣는다', async () => {
    const output = await setup().waitForApproval();

    expect(output.status).toBe('waiting_for_input');
    expect(output.meta).toMatchObject({ interactionType: 'sop_confirmation' });
    expect(
      (output._resumeState as Record<string, unknown>).pendingConfirmations,
    ).toMatchObject([{ actionId: 'act-1', allowedDecisions: ['cancel'] }]);
    expect(output[SOP_APPROVAL_TURN_FIELD]).toEqual({
      executionId: 'exec-1',
      nodeExecutionId: 'ne-1',
      nodeId: 'node-1',
      workspaceId: 'ws-1',
      dryRun: false,
      requested: [REQUESTED],
      settled: [],
      nodeEnded: false,
    });
    expect(caseOf(output)).toMatchObject({
      status: 'awaiting_approval',
      approval: {
        approvalRequestId: APPROVAL_ID,
        status: 'pending',
        decidedAt: null,
      },
    });
    expect(caseOf(output).approval).not.toHaveProperty('result');
    expect(caseOf(output).approval).not.toHaveProperty('requestedAt');
  });

  it('승인 요청과 상관없는 턴에는 저장 값을 싣지 않는다', async () => {
    const { run, enter } = setup();
    const output = await run(turn([sopCase()], 1), await enter(), '안녕', {
      source: 'ai_message',
    });
    expect(output).not.toHaveProperty(SOP_APPROVAL_TURN_FIELD);
    expect(caseOf(output)).not.toHaveProperty('approval');
  });

  it('남길 것이 없는 턴이라도 기다리는 요청 건이 있으면 노드 실행 ID 를 맞출 값을 싣는다', async () => {
    const { run, waitForApproval } = setup();
    const state = (await waitForApproval())._resumeState as Record<
      string,
      unknown
    >;
    const output = await run(
      turn([waitingCase()], 2, { outcome: 'answered' }),
      { ...state, nodeExecutionId: 'ne-2' },
      '언제 되나요?',
      { source: 'ai_message' },
    );
    expect(output[SOP_APPROVAL_TURN_FIELD]).toMatchObject({
      nodeExecutionId: 'ne-2',
      requested: [],
      settled: [],
      nodeEnded: false,
    });
  });

  it('기다리는 카드에서 고객이 취소하면 턴을 돌린다', async () => {
    const { runtime, run, waitForApproval } = setup();
    const state = (await waitForApproval())._resumeState as Record<
      string,
      unknown
    >;
    const output = await run(
      turn([sopCase({ status: 'cancelled' })], 2),
      state,
      JSON.stringify({
        decision: 'cancel',
        caseId: 'case-1',
        actionId: 'act-1',
        version: 3,
      }),
      { source: 'form_submitted' },
    );
    expect(lastCall(runtime).input).toMatchObject({
      kind: 'confirmation',
      decision: 'cancel',
    });
    expect(output).not.toHaveProperty(SOP_TURN_SKIPPED_FIELD);
  });

  it('노드가 끝나는 턴에는 남길 것이 없어도 닫을 값을 싣는다', async () => {
    const { handler, run, waitForApproval } = setup();
    const state = (await waitForApproval())._resumeState as Record<
      string,
      unknown
    >;
    const ended = await run(
      turn([waitingCase()], 2, { outcome: 'max_turns' }),
      state,
      '언제 되나요?',
      { source: 'ai_message' },
    );
    const userEnded = handler.endMultiTurnConversation(state, 'user_ended');
    for (const output of [ended, userEnded as Record<string, unknown>]) {
      expect(output[SOP_APPROVAL_TURN_FIELD]).toMatchObject({
        requested: [],
        settled: [],
        nodeEnded: true,
      });
      expect(caseOf(output).status).toBe('awaiting_approval');
    }
  });

  it('다른 요청 건 때문에 노드가 끝나도 이 턴에 만든 요청을 함께 싣는다', async () => {
    const { run, enter } = setup();
    const output = await run(
      turn([waitingCase()], 1, {
        outcome: 'handoff',
        approvals: { requested: [REQUESTED], settled: [] },
      }),
      await enter(),
      '취소하고 상담원도 바꿔 주세요',
      { source: 'ai_message' },
    );
    expect(output[SOP_APPROVAL_TURN_FIELD]).toMatchObject({
      requested: [REQUESTED],
      nodeEnded: true,
    });
  });
});

describe('SOP 에이전트 노드의 결정 턴', () => {
  const settled = {
    approvalRequestId: APPROVAL_ID,
    result: 'executed',
  } as const;

  async function decided(result: SopTurnResult) {
    const world = setup();
    const waiting = await world.waitForApproval();
    world.thread.appendAiUserMessage.mockClear();
    world.thread.appendAiAssistantMessage.mockClear();
    const output = await world.run(
      result,
      waiting._resumeState as Record<string, unknown>,
      APPROVAL_ID,
      APPROVED,
    );
    return { ...world, waiting, output };
  }

  it('결정을 runner 에 그대로 넘기고 응답만 대화 기록과 스레드에 남긴다', async () => {
    const { runtime, thread, waiting, output } = await decided(
      turn(
        [
          sopCase({
            status: 'done',
            approval: {
              approvalRequestId: APPROVAL_ID,
              status: 'approved',
              requestedAt: REQUESTED_AT,
              decidedAt: DECIDED_AT,
              result: 'executed',
            },
          }),
        ],
        2,
        {
          text: '취소를 마쳤어요.',
          approvals: { requested: [], settled: [settled] },
        },
      ),
    );

    expect(lastCall(runtime).input).toEqual({
      kind: 'approval',
      approvalRequestId: APPROVAL_ID,
      decision: 'approved',
    });
    expect(resultOf(output).messages).toEqual([
      ...(resultOf(waiting).messages as unknown[]),
      { role: 'assistant', content: '취소를 마쳤어요.' },
    ]);
    expect(resultOf(output)).toMatchObject({
      message: '취소를 마쳤어요.',
      turnCount: 2,
    });
    expect(thread.appendAiUserMessage).not.toHaveBeenCalled();
    expect(thread.appendAiAssistantMessage).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(output.output)).not.toContain(
      `"content":"${APPROVAL_ID}"`,
    );
    expect(output[SOP_APPROVAL_TURN_FIELD]).toMatchObject({
      settled: [settled],
      nodeEnded: false,
    });
    expect(caseOf(output).approval).toEqual({
      approvalRequestId: APPROVAL_ID,
      status: 'approved',
      decidedAt: DECIDED_AT,
      result: 'executed',
    });
    expect(output).not.toHaveProperty(SOP_NO_REPLY_FIELD);
  });

  it('응답이 비면 대화 기록에 남기지 않고 직전 글을 그대로 보이며 응답이 없다고 알린다', async () => {
    const { thread, waiting, output } = await decided(
      turn([sopCase({ status: 'cancelled' })], 2, { text: '' }),
    );
    expect(resultOf(output).messages).toEqual(resultOf(waiting).messages);
    expect(resultOf(output).message).toBe('담당자가 확인하고 있어요.');
    expect(thread.appendAiAssistantMessage).not.toHaveBeenCalled();
    expect(output[SOP_NO_REPLY_FIELD]).toBe(true);
  });

  it('결정 없이 온 신호는 턴을 돌리지 않고 지금 대기를 그대로 둔다', async () => {
    const { runtime, handler, waitForApproval } = setup();
    const waiting = await waitForApproval();
    const output = (await handler.processMultiTurnMessage(
      APPROVAL_ID,
      waiting._resumeState as Record<string, unknown>,
      { source: 'sop_approval' },
    )) as ResumableNodeHandlerOutput & Record<string, unknown>;
    expect(runtime.runTurn).toHaveBeenCalledTimes(1);
    expect(output[SOP_TURN_SKIPPED_FIELD]).toBe(true);
    expect(output[SOP_APPROVAL_TURN_FIELD]).toMatchObject({ nodeEnded: false });
    expect(resultOf(output).messages).toEqual(resultOf(waiting).messages);
  });

  it('에러로 끝나면 반영 결과만 싣고 재시도 상태에 글 대신 요청 ID 를 둔다', async () => {
    const world = setup();
    const waiting = await world.waitForApproval();
    world.thread.appendAiUserMessage.mockClear();
    world.runtime.runTurn.mockResolvedValueOnce(
      turn([waitingCase()], 1, {
        outcome: 'error',
        text: '잠시 뒤 다시 시도해 주세요.',
        error: { kind: 'rate_limit' },
        approvals: { requested: [], settled: [settled] },
      }),
    );
    const error = await world.handler
      .processMultiTurnMessage(
        APPROVAL_ID,
        waiting._resumeState as Record<string, unknown>,
        APPROVED,
      )
      .then(
        () => null,
        (err: unknown) => err,
      );
    const output = turnErrorOutputOf(error)!.output as Record<string, unknown>;

    expect(output[SOP_APPROVAL_TURN_FIELD]).toMatchObject({
      requested: [],
      settled: [settled],
      nodeEnded: true,
    });
    const retryState = output._retryState as Record<string, unknown>;
    expect(retryState.approval).toEqual({ approvalRequestId: APPROVAL_ID });
    expect(retryState).not.toHaveProperty('lastUserMessage');
    expect(retryState).not.toHaveProperty('lastUserMessageSource');
    expect(world.thread.appendAiUserMessage).not.toHaveBeenCalled();
    expect(
      (resultOf(output).messages as { role: string }[]).at(-1),
    ).toMatchObject({ role: 'assistant' });
  });

  it('턴을 돌리기 전에 실패해도 재시도 상태에 요청 ID 를 둔다', async () => {
    const { handler, waitForApproval } = setup();
    const waiting = await waitForApproval();
    const output = handler.endMultiTurnConversation(
      waiting._resumeState as Record<string, unknown>,
      'error',
      {
        code: 'LLM_RATE_LIMIT',
        message: 'x',
        details: { llmErrorClass: 'rate_limit' },
      },
      APPROVAL_ID,
      'sop_approval',
    ) as Record<string, unknown>;
    expect(output._retryState).toMatchObject({
      approval: { approvalRequestId: APPROVAL_ID },
    });
    expect(output._retryState).not.toHaveProperty('lastUserMessage');
  });
});
