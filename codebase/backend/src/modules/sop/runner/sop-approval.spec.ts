/**
 * 고객 요청 승인: 승인 대기 시작, 기다리는 동안의 고객 턴, 결정 턴.
 * 근거: NERV `CLE-SOP-APPROVAL` 「승인 대기」 「결정 턴」 「대화가 끝날 때」.
 *
 * 모든 턴은 체크포인트에 저장했다 읽은 상태로 돌린다. 승인 요청 저장은 `FakeApprovals` 가 노드 대신 한다.
 */
import {
  FakeApprovals,
  fakePorts,
  type FakePorts,
  sendViaCheckpoint,
  TEST_MEMBER_ID,
  toolFail,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';
import { sopApprovalRequestId } from './sop-approval-id';
import {
  SOP_APPROVAL_EXPIRED_TEXT,
  SOP_APPROVAL_REJECTED_TEXT,
  SOP_APPROVAL_WAIT_TEXT,
  SOP_LIMIT_HANDOFF_TEXT,
  SOP_PROVIDER_ERROR_TEXT,
} from './sop-reply';
import type { SopTurnResult } from './sop-run-turn';
import type { SopClassifyRequest, SopComposeRequest } from './sop-runner.ports';
import { createInitialSopRunnerState } from './sop-runner-state';
import type {
  SopApprovalDecision,
  SopCardDecision,
  SopRunnerState,
  SopTurnContext,
  SopTurnInput,
} from './sop-runner.types';

const KEYWORDS: [RegExp, string][] = [
  [/조회/, 'inq.status'],
  [/취소/, 'inq.cancel'],
  [/주소/, 'inq.address'],
  [/교환|반품/, 'inq.change'],
  [/상담원/, 'HUMAN'],
];

function conceptByKeyword(request: SopClassifyRequest) {
  const offered = new Set(request.candidates.map((candidate) => candidate.id));
  const hits = KEYWORDS.filter(
    ([pattern, id]) => pattern.test(request.utterance) && offered.has(id),
  ).map(([, id]) => id);
  return {
    primary: hits[0] ?? null,
    others: hits.slice(1).map((id) => ({ id, dependsOn: null })),
  };
}

interface Env {
  ports: FakePorts;
  approvals: FakeApprovals;
  context: Partial<SopTurnContext>;
}

type BookEdit = NonNullable<Parameters<typeof runnerBook>[0]>;

/** 취소와 주소 변경은 담당자의 승인이 필요하다. 취소한 뒤에는 다음 절차로 바로 넘어가지 않고 고객을 기다린다. */
const approveWrites: BookEdit = (input) => {
  editProcedure(input, 'followup', { automation: 'confirm' });
  editProcedure(input, 'cancel', { automation: 'approve' });
  editProcedure(input, 'address', { automation: 'approve' });
};

function setup(edit: BookEdit = () => {}): Env {
  const ports = fakePorts(
    runnerBook((input) => {
      approveWrites(input);
      edit(input);
    }),
  );
  const approvals = new FakeApprovals();
  ports.approvals = approvals;
  ports.llm.classifyBy.concept = conceptByKeyword;
  ports.llm.extractPatterns = { 주문번호: /A\d{3}/, 주소: /서울|부산/ };
  ports.tools.handlers['orders.get'] = () =>
    toolOk({ status: '결제완료', memo: '내부 메모' });
  ports.tools.handlers['orders.cancel'] = () => toolOk({ result: '취소 접수' });
  ports.tools.handlers['orders.address'] = () =>
    toolOk({ result: '변경 완료' });
  ports.tools.handlers['kb.search'] = () => toolOk({ rows: [] });
  return {
    ports,
    approvals,
    context: { approvalWait: { timeoutHours: 24, approverRole: 'editor' } },
  };
}

async function play(
  env: Env,
  state: SopRunnerState,
  input: SopTurnInput | string,
  context: Partial<SopTurnContext> = {},
): Promise<SopTurnResult> {
  const result = await sendViaCheckpoint(env.ports, input, state, {
    ...env.context,
    ...context,
  });
  env.approvals.save(result);
  return result;
}

function answer(
  result: SopTurnResult,
  decision: SopCardDecision = 'confirm',
  changes?: Record<string, unknown>,
): SopTurnInput {
  const [card] = result.reply.cards;
  return {
    kind: 'confirmation',
    caseId: card.caseId,
    actionId: card.actionId,
    version: card.version,
    decision,
    ...(changes ? { changes } : {}),
  };
}

const idOf = (caseId = 'c1', actionId = 'a1') =>
  sopApprovalRequestId({
    executionId: 'ex-1',
    nodeId: 'node-1',
    caseId,
    actionId,
  });

const eventsOf = (result: SopTurnResult, type: string) =>
  result.trace.filter((event) => event.type === type);

const caseOf = (result: SopTurnResult, id = 'c1') =>
  result.state.cases.find((item) => item.id === id)!;

/** 고객이 주문 하나의 취소를 요청하고 카드에서 확정해 담당자의 결정을 기다린다. */
async function waiting(env: Env, text = 'A100 취소해 주세요') {
  const card = await play(env, createInitialSopRunnerState(), text);
  const result = await play(env, card.state, answer(card));
  // 앞 턴의 호출은 각 테스트가 보는 것이 아니다.
  env.ports.llm.calls.length = 0;
  env.ports.tools.calls.length = 0;
  env.approvals.calls.length = 0;
  return result;
}

/** 담당자의 결정을 저장하고 결정 턴을 돌린다. */
function decide(
  env: Env,
  state: SopRunnerState,
  decision: SopApprovalDecision,
  options: {
    id?: string;
    customerMessage?: string;
    context?: Partial<SopTurnContext>;
  } = {},
): Promise<SopTurnResult> {
  const approvalRequestId = options.id ?? idOf();
  if (env.approvals.rows.get(approvalRequestId)?.status === 'pending') {
    env.approvals.decide(approvalRequestId, decision);
  }
  return play(
    env,
    state,
    {
      kind: 'approval',
      approvalRequestId,
      decision,
      ...(options.customerMessage
        ? { customerMessage: options.customerMessage }
        : {}),
    },
    options.context,
  );
}

const replyCases = (env: Env) => {
  const calls = env.ports.llm.callsOf('compose', 'reply');
  return (calls.at(-1)!.request as SopComposeRequest).materials.cases as Record<
    string,
    unknown
  >[];
};

/** 새 승인 버전을 낸다. 절차는 그대로다. */
const publish = (env: Env, version = 2, edit: BookEdit = () => {}) =>
  env.ports.book.add(
    runnerBook((input) => {
      approveWrites(input);
      edit(input);
    }),
    version,
  );

describe('승인 대기 시작', () => {
  it('고객이 확정하면 넘기지 않고 승인 요청을 만들어 담당자의 결정을 기다린다', async () => {
    const env = setup();
    const card = await play(
      env,
      createInitialSopRunnerState(),
      'A100 취소해 주세요',
    );
    const [shown] = card.reply.cards;
    expect(shown.allowedDecisions).toBeUndefined();
    env.ports.llm.calls.length = 0;

    const result = await play(env, card.state, answer(card));

    expect(result.outcome).toBe('awaiting_approval');
    expect(result.handoff).toBeNull();
    expect(result.approvals).toEqual({
      requested: [
        {
          approvalRequestId: idOf(),
          caseId: 'c1',
          actionId: 'a1',
          bookId: 'book-1',
          bookVersion: 1,
          action: {
            procedureId: 'cancel',
            procedureLabel: '주문 취소',
            toolContractId: 'orders.cancel',
            toolLabel: 'orders.cancel',
            effect: 'update',
            api: null,
            params: [
              {
                name: 'orderNo',
                label: 'orderNo',
                value: 'A100',
                source: 'api',
                internal: false,
              },
            ],
            checks: [
              { kind: 'intent', target: 'cancel', verdict: 'true', reason: '' },
            ],
          },
          approverRole: 'editor',
          timeoutHours: 24,
        },
      ],
      settled: [],
    });
    expect(caseOf(result)).toMatchObject({
      status: 'awaiting_approval',
      pendingAction: { id: 'a1' },
      approval: {
        approvalRequestId: idOf(),
        status: 'pending',
        requestedAt: '2026-12-10T00:00:00.000Z',
        decidedAt: null,
      },
    });
    expect(result.state.pendingInput).toBe('confirmation');
    expect(result.state.locks).toEqual([
      { classId: 'Order', value: 'A100', caseId: 'c1' },
    ]);
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
  });

  it('말할 요청 건이 없으면 응답 작성과 안내 검색을 부르지 않고 고정 안내로 답한다', async () => {
    const env = setup((input) =>
      editProcedure(input, 'cancel', {
        guides: { search: { toolId: 'kb.search' } },
      }),
    );
    const card = await play(
      env,
      createInitialSopRunnerState(),
      'A100 취소해 주세요',
    );
    env.ports.llm.calls.length = 0;
    env.ports.tools.calls.length = 0;
    const result = await play(env, card.state, answer(card));

    expect(result.reply.text).toBe(
      '담당자 확인이 필요한 요청이라 확인을 요청했습니다. 결과가 나오면 이 대화에서 알려 드리겠습니다.',
    );
    expect(SOP_APPROVAL_WAIT_TEXT).toBe(result.reply.text);
    expect(env.ports.llm.callsOf('compose')).toHaveLength(0);
    expect(env.ports.tools.callsTo('kb.search')).toHaveLength(0);
    expect(result.state.history.slice(-2)).toEqual([
      { role: 'customer', text: '확인 카드: 확정', input: 'confirmation' },
      { role: 'agent', text: SOP_APPROVAL_WAIT_TEXT },
    ]);
  });

  it('확정한 카드를 취소만 받게 다시 보이고 요약은 다시 만들지 않는다', async () => {
    const env = setup();
    const card = await play(
      env,
      createInitialSopRunnerState(),
      'A100 취소해 주세요',
    );
    const result = await play(env, card.state, answer(card));
    expect(result.reply.cards).toEqual([
      { ...card.reply.cards[0], allowedDecisions: ['cancel'] },
    ]);
    expect(env.ports.llm.callsOf('compose', 'card_summary')).toHaveLength(1);
  });

  it('확정과 승인 요청 생성을 추적에 남긴다', async () => {
    const env = setup();
    const card = await play(
      env,
      createInitialSopRunnerState(),
      'A100 취소해 주세요',
    );
    const result = await play(env, card.state, answer(card));
    expect(eventsOf(result, 'confirm').map((event) => event.data)).toEqual([
      { procedureId: 'cancel', actionId: 'a1', version: 1, state: 'confirmed' },
    ]);
    expect(eventsOf(result, 'approval')).toEqual([
      expect.objectContaining({
        caseId: 'c1',
        data: { approvalRequestId: idOf(), status: 'pending' },
      }),
    ]);
    expect(eventsOf(result, 'case').at(-1)!.data).toMatchObject({
      status: 'awaiting_approval',
      prev: 'awaiting_confirm',
    });
    expect(result.trace.at(-1)).toMatchObject({
      type: 'turn_end',
      data: { reason: 'awaiting_approval' },
    });
  });

  it('의도 부합 검증이 맞지 않아도 기다리고 결과를 사본에 싣는다', async () => {
    const env = setup();
    env.ports.llm.judgeBy = (request) => ({
      verdict: request.purpose === 'intent' ? 'false' : 'true',
      reason: '환불을 원한다',
    });
    const card = await play(
      env,
      createInitialSopRunnerState(),
      'A100 취소해 주세요',
    );
    const result = await play(env, card.state, answer(card));
    expect(result.outcome).toBe('awaiting_approval');
    expect(result.approvals!.requested[0].action.checks).toEqual([
      {
        kind: 'intent',
        target: 'cancel',
        verdict: 'false',
        reason: '환불을 원한다',
      },
    ]);
  });

  it('사본에는 내부용 값과 도구 설명과 고객이 본 값 이름을 싣는다', async () => {
    const env = setup((input) => {
      input.tools = input.tools!.map((tool) =>
        tool.id === 'orders.address'
          ? {
              ...tool,
              description: '배송지 변경',
              input: { ...tool.input, memo: { kind: 'string' as const } },
            }
          : tool,
      );
      editProcedure(input, 'address', {
        needs: {
          주문번호: {
            type: { kind: 'string' },
            grounding: 'strict',
            acquire: ['extract', 'ask'],
          },
          주소: {
            type: {
              kind: 'enum',
              values: ['S', 'B'],
              labels: { S: '서울', B: '부산' },
            },
            acquire: ['classify', 'ask'],
          },
          관리메모: {
            type: { kind: 'string' },
            acquire: [
              {
                api: 'orders.get',
                params: { orderNo: '주문번호' },
                path: 'memo',
              },
            ],
          },
        },
        action: {
          toolId: 'orders.address',
          type: 'update',
          params: { orderNo: '주문번호', address: '주소', memo: '관리메모' },
          idempotencyKey: ['주문번호'],
        },
      });
    });
    env.ports.llm.classifyBy.need = () => ({ primary: 'S', others: [] });
    const card = await play(
      env,
      createInitialSopRunnerState(),
      'A100 주소를 서울로 바꿔 주세요',
    );
    const result = await play(env, card.state, answer(card));
    const { action } = result.approvals!.requested[0];
    expect(action.toolLabel).toBe('배송지 변경');
    expect(action.params).toEqual([
      expect.objectContaining({ name: 'orderNo', value: 'A100' }),
      expect.objectContaining({
        name: 'address',
        value: '서울',
        source: 'user-classified',
        internal: false,
      }),
      expect.objectContaining({
        name: 'memo',
        value: '내부 메모',
        source: 'api',
        internal: true,
      }),
    ]);
  });

  it('다른 요청 건이 말할 것이 있으면 작성한 응답 뒤에 안내를 붙인다', async () => {
    const env = setup();
    const card = await play(
      env,
      createInitialSopRunnerState(),
      'A100 취소하고 교환도 하고 싶어요',
    );
    expect(caseOf(card, 'c2').status).toBe('asking');
    const result = await play(env, card.state, answer(card));

    expect(result.reply.text).toBe(`[reply]\n\n${SOP_APPROVAL_WAIT_TEXT}`);
    // 되묻기가 승인 대기보다 앞선다. 카드는 턴 결과가 승인 대기일 때만 보인다.
    expect(result.outcome).toBe('asking');
    expect(result.reply.cards).toEqual([]);
    expect(result.reply.asking).toHaveLength(1);
    // 안내가 따로 붙는 요청 건을 작성한 응답이 다시 말하지 않는다.
    expect(replyCases(env).map((item) => item.concept)).toEqual([
      '교환 · 반품',
    ]);
  });

  it('활성 한도에 세지 않고 잠금을 기다리는 요청 건보다 결과가 앞선다', async () => {
    const env = setup();
    env.context.limits = { maxActiveCases: 1 };
    const first = await waiting(env);
    const other = await play(env, first.state, 'A200 주소를 서울로 바꿔요');
    expect(caseOf(other, 'c2').status).toBe('awaiting_confirm');
    expect(other.outcome).toBe('awaiting_confirm');

    const locked = await play(env, first.state, 'A100 주소를 서울로 바꿔요');
    expect(caseOf(locked, 'c2').status).toBe('blocked_on_lock');
    expect(locked.outcome).toBe('awaiting_approval');
    expect(locked.reply.cards).toHaveLength(1);
  });

  it('기다리는 요청 건이 여럿이면 먼저 확정한 것 하나만 보인다', async () => {
    const env = setup();
    const both = await play(
      env,
      (await play(env, createInitialSopRunnerState(), 'A100 취소해 주세요'))
        .state,
      'A200 주소를 서울로 바꿔요',
    );
    const [cancelCard, addressCard] = both.reply.cards;
    const only = (card: typeof cancelCard) =>
      answer({ ...both, reply: { ...both.reply, cards: [card] } });
    let now = Date.parse('2026-12-10T00:00:00.000Z');
    env.ports.clock.now = () => new Date((now += 1000));
    const second = await play(env, both.state, only(addressCard));
    const result = await play(env, second.state, only(cancelCard));
    expect(result.outcome).toBe('awaiting_approval');
    expect(result.reply.cards.map((card) => card.caseId)).toEqual(['c2']);
  });

  it('같은 ID 의 닫힌 요청이 있으면 다시 만든다', async () => {
    const env = setup();
    env.approvals.put(idOf(), {
      status: 'closed',
      closeReason: 'execution_ended',
    });
    const result = await waiting(env);
    expect(result.outcome).toBe('awaiting_approval');
    expect(result.approvals!.requested).toHaveLength(1);
    expect(env.approvals.rows.get(idOf())!.status).toBe('pending');
  });

  it('같은 확정을 두 번 처리해도 같은 ID 의 요청을 만든다', async () => {
    const env = setup();
    const card = await play(
      env,
      createInitialSopRunnerState(),
      'A100 취소해 주세요',
    );
    const first = await play(env, card.state, answer(card));
    expect(env.approvals.rows.get(idOf())!.status).toBe('pending');
    const again = await play(env, card.state, answer(card));
    expect(again.outcome).toBe('awaiting_approval');
    expect(again.approvals).toEqual(first.approvals);
    expect(env.approvals.rows.size).toBe(1);
  });

  it.each(['approved', 'rejected', 'expired'] as const)(
    '같은 ID 의 요청이 이미 %s 면 기다리지 않고 넘긴다',
    async (status) => {
      const env = setup();
      env.approvals.put(idOf(), { status, result: null });
      const card = await play(
        env,
        createInitialSopRunnerState(),
        'A100 취소해 주세요',
      );
      const result = await play(env, card.state, answer(card));
      expect(result.handoff).toMatchObject({
        reason: 'approval_required',
        detail: { procedureId: 'cancel', level: 'approve', raisedBy: null },
      });
      expect(result.approvals).toBeUndefined();
      expect(eventsOf(result, 'approval')).toEqual([]);
      expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    },
  );

  it.each([
    ['설정', (env: Env) => delete env.context.approvalWait],
    ['포트', (env: Env) => delete env.ports.approvals],
  ])('승인 대기 %s 이 없으면 지금처럼 넘긴다', async (_what, remove) => {
    const env = setup();
    remove(env);
    const result = await waiting(env);
    expect(result.outcome).toBe('handoff');
    expect(result.handoff!.reason).toBe('approval_required');
    expect(result.handoff!.detail).not.toHaveProperty('approvalEndedBy');
    expect(result.approvals).toBeUndefined();
    expect(env.approvals.rows.size).toBe(0);
  });
});

describe('기다리는 동안의 고객 턴 — 카드', () => {
  it('취소하면 승인 요청을 닫고 요청 건을 cancelled 로 끝낸다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await play(env, first.state, answer(first, 'cancel'));

    expect(env.approvals.calls).toEqual(['close:customer_cancelled']);
    expect(caseOf(result)).toMatchObject({
      status: 'cancelled',
      pendingAction: null,
      approval: { approvalRequestId: idOf(), status: 'closed' },
    });
    expect(result.outcome).toBe('completed');
    expect(result.state.locks).toEqual([]);
    expect(result.approvals).toBeUndefined();
    expect(eventsOf(result, 'confirm').map(({ data }) => data.state)).toEqual([
      'cancelled',
    ]);
    expect(eventsOf(result, 'approval').map(({ data }) => data)).toEqual([
      {
        approvalRequestId: idOf(),
        status: 'closed',
        closeReason: 'customer_cancelled',
      },
    ]);
  });

  it('담당자가 먼저 결정했으면 취소하지 않고 카드를 다시 보인다', async () => {
    const env = setup();
    const first = await waiting(env);
    env.approvals.decide(idOf(), 'approved');
    const result = await play(env, first.state, answer(first, 'cancel'));

    expect(caseOf(result)).toEqual(caseOf(first));
    expect(result.outcome).toBe('awaiting_approval');
    expect(result.reply.cards).toEqual(first.reply.cards);
    expect(eventsOf(result, 'confirm').map(({ data }) => data.state)).toEqual([
      'stale',
    ]);
    expect(eventsOf(result, 'approval')).toEqual([]);

    const decided = await decide(env, result.state, 'approved');
    expect(decided.approvals!.settled).toEqual([
      { approvalRequestId: idOf(), result: 'executed' },
    ]);
  });

  it.each([
    ['confirm', undefined],
    ['modify', { orderNo: 'A999' }],
  ] as const)(
    '다시 보낸 %s 은 실행하거나 값을 바꾸지 않고 카드를 다시 보인다',
    async (decision, changes) => {
      const env = setup();
      const first = await waiting(env);
      const result = await play(
        env,
        first.state,
        answer(first, decision, changes),
      );
      expect(caseOf(result)).toEqual(caseOf(first));
      expect(result.reply.cards).toEqual(first.reply.cards);
      expect(result.approvals).toBeUndefined();
      expect(eventsOf(result, 'confirm').map(({ data }) => data.state)).toEqual(
        ['stale'],
      );
      expect(env.approvals.calls).toEqual([]);
      expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    },
  );

  it.each([
    ['보류 action', { actionId: 'a9' }],
    ['승인 버전', { version: 9 }],
  ])('%s 이 다른 취소는 승인 요청을 닫지 않는다', async (_what, wrong) => {
    const env = setup();
    const first = await waiting(env);
    const result = await play(env, first.state, {
      ...answer(first, 'cancel'),
      ...wrong,
    } as SopTurnInput);
    expect(env.approvals.calls).toEqual([]);
    expect(caseOf(result).status).toBe('awaiting_approval');
    expect(eventsOf(result, 'confirm')[0].data.state).toBe('stale');
  });

  it('저장되기 전에 멈춘 취소 턴을 다시 처리하면 같은 결과가 나온다', async () => {
    const env = setup();
    const first = await waiting(env);
    const input = answer(first, 'cancel');
    const once = await play(env, first.state, input);
    const twice = await play(env, first.state, input);
    expect(twice.state).toEqual(once.state);
    expect(twice.reply).toEqual(once.reply);
    expect(eventsOf(twice, 'approval')[0].data).toEqual(
      eventsOf(once, 'approval')[0].data,
    );
  });
});

describe('기다리는 동안의 고객 턴 — 메시지', () => {
  it('진행 상황을 물으면 기다린다는 사실과 요청한 시각만 재료에 넣는다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await play(env, first.state, 'A100 취소는 어떻게 됐나요');

    expect(result.state.cases).toHaveLength(1);
    expect(caseOf(result)).toEqual(caseOf(first));
    expect(result.outcome).toBe('awaiting_approval');
    expect(result.reply).toEqual({ ...first.reply, text: '[reply]' });
    const [material] = replyCases(env);
    expect(material).toMatchObject({
      status: 'awaiting_approval',
      awaitingApproval: { requestedAt: '2026-12-10 09:00 GMT+09:00' },
    });
    expect(material).not.toHaveProperty('awaitingConfirm');
    const sent = JSON.stringify(
      env.ports.llm.calls.map((call) => call.request),
    );
    for (const secret of ['editor', 'timeoutHours', idOf(), '내부 메모']) {
      expect(sent).not.toContain(secret);
    }
    expect(env.approvals.calls).toEqual([]);
    expect(eventsOf(result, 'approval')).toEqual([]);
  });

  it('대상을 말하지 않으면 먼저 확정한 요청 건으로 보낸다', async () => {
    const env = setup();
    const first = await waiting(env);
    const card = await play(env, first.state, 'A200 취소해 주세요');
    const both = await play(env, card.state, answer(card));
    env.ports.llm.calls.length = 0;
    const result = await play(env, both.state, '취소는 언제 되나요');
    expect(result.state.cases).toHaveLength(2);
    expect(eventsOf(result, 'concept')[0]).toMatchObject({
      caseId: 'c1',
      data: { routed: 'existing_case' },
    });
    expect(result.reply.cards.map((shown) => shown.caseId)).toEqual(['c1']);
  });

  it('다른 대상을 말하면 새 요청 건을 만들고 기다리는 요청 건의 값은 바꾸지 않는다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await play(env, first.state, 'A200 취소해 주세요');
    expect(caseOf(result)).toEqual(caseOf(first));
    expect(caseOf(result, 'c2')).toMatchObject({
      status: 'awaiting_confirm',
      values: { 주문번호: { value: 'A200' } },
    });
    expect(result.outcome).toBe('awaiting_confirm');
    expect(result.reply.cards.map((shown) => shown.caseId)).toEqual(['c2']);
    expect(eventsOf(result, 'concept')[0]).toMatchObject({
      caseId: 'c2',
      data: { routed: 'new_case' },
    });
  });

  it('대상이 같은 요청 건이 뒤에 확정한 것이어도 그리로 보낸다', async () => {
    const env = setup();
    const first = await waiting(env);
    const card = await play(env, first.state, 'A200 취소해 주세요');
    const both = await play(env, card.state, answer(card));
    const result = await play(env, both.state, 'A200 취소는 됐나요');
    expect(result.state.cases).toHaveLength(2);
    expect(eventsOf(result, 'concept')[0].caseId).toBe('c2');
  });

  it('기다리지 않는 같은 개념의 요청 건이 있으면 다른 대상도 그리로 보낸다', async () => {
    const env = setup();
    const first = await waiting(env);
    const card = await play(env, first.state, 'A200 취소해 주세요');
    expect(caseOf(card, 'c2').status).toBe('awaiting_confirm');
    const result = await play(env, card.state, 'A300 취소해 주세요');
    expect(result.state.cases).toHaveLength(2);
    expect(eventsOf(result, 'concept')[0].caseId).toBe('c2');
  });

  it('근거가 없는 식별자는 말하지 않은 것으로 본다', async () => {
    const env = setup();
    const first = await waiting(env);
    env.ports.llm.extractBy = () => ({
      values: { 주문번호: { value: 'A777', evidence: null } },
    });
    const result = await play(env, first.state, '취소 어떻게 됐어요');
    expect(result.state.cases).toHaveLength(1);
    expect(eventsOf(result, 'concept')[0].caseId).toBe('c1');
  });

  it('절차에 식별자가 없으면 묻지 않고 기다리는 요청 건으로 보낸다', async () => {
    const env = setup((input) =>
      editProcedure(input, 'cancel', {
        needs: {
          주문번호: {
            type: { kind: 'string' },
            acquire: ['extract', 'ask'],
          },
          상태: {
            type: { kind: 'string' },
            acquire: [
              {
                api: 'orders.get',
                params: { orderNo: '주문번호' },
                path: 'status',
              },
            ],
          },
        },
      }),
    );
    const first = await waiting(env);
    const result = await play(env, first.state, 'A200 취소는 됐나요');
    expect(result.state.cases).toHaveLength(1);
    expect(env.ports.llm.callsOf('extract')).toHaveLength(0);
  });

  it('기다리는 요청 건이 없으면 개념을 보내려고 값을 읽지 않는다', async () => {
    const env = setup();
    const card = await play(
      env,
      createInitialSopRunnerState(),
      'A100 취소해 주세요',
    );
    env.ports.llm.calls.length = 0;
    await play(env, card.state, 'A200 취소해 주세요');
    expect(env.ports.llm.callsOf('extract')).toHaveLength(0);
  });

  it('기다리는 요청 건도 진행 중이라 대화 끝내기를 후보로 넣지 않는다', async () => {
    const env = setup();
    const first = await waiting(env);
    await play(env, first.state, 'A100 취소는 이제 그만할게요');
    const [concept] = env.ports.llm.callsOf('classify', 'concept');
    expect(
      (concept.request as SopClassifyRequest).candidates.map(({ id }) => id),
    ).not.toContain('END');
  });

  it('상담원을 찾으면 그 사유로 넘기고 기다리던 요청 건도 handed_off 가 된다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await play(env, first.state, '상담원 연결해 주세요');
    expect(result.handoff).toMatchObject({
      reason: 'customer_request',
      cases: [
        {
          id: 'c1',
          status: 'handed_off',
          approval: { approvalRequestId: idOf(), status: 'pending' },
          pendingAction: { id: 'a1' },
        },
      ],
    });
    expect(result.handoff!.detail).not.toHaveProperty('approvalEndedBy');
  });
});

describe('기다리는 동안의 새 승인 버전', () => {
  it('승인 요청을 닫고 새 버전의 카드를 보인다', async () => {
    const env = setup();
    const first = await waiting(env);
    publish(env);
    const result = await play(env, first.state, '취소 어떻게 됐어요');

    expect(env.approvals.calls).toEqual(['close:version_changed']);
    expect(caseOf(result)).toMatchObject({
      status: 'awaiting_confirm',
      pendingAction: { id: 'a2', version: 2 },
      approval: { approvalRequestId: idOf(), status: 'closed' },
    });
    expect(result.outcome).toBe('awaiting_confirm');
    expect(result.reply.cards).toHaveLength(1);
    expect(result.reply.cards[0].allowedDecisions).toBeUndefined();
    expect(eventsOf(result, 'version')[0].data).toEqual({
      from: 1,
      to: 2,
      cases: [{ caseId: 'c1', rules: ['recompute_card'] }],
    });
    expect(eventsOf(result, 'approval').map(({ data }) => data)).toEqual([
      {
        approvalRequestId: idOf(),
        status: 'closed',
        closeReason: 'version_changed',
      },
    ]);

    const again = await play(env, result.state, answer(result));
    expect(again.approvals!.requested).toMatchObject([
      { approvalRequestId: idOf('c1', 'a2'), actionId: 'a2', bookVersion: 2 },
    ]);
  });

  it('새 버전이 나온 뒤의 카드 응답은 쓰지 않는다', async () => {
    const env = setup();
    const first = await waiting(env);
    publish(env);
    const result = await play(env, first.state, answer(first, 'cancel'));
    expect(caseOf(result).status).toBe('awaiting_confirm');
    expect(eventsOf(result, 'confirm').map(({ data }) => data.state)).toEqual([
      'stale',
      'requested',
    ]);
  });

  it('이미 결정됐으면 그대로 두고 뒤의 고객 턴에서도 보류 action 의 버전으로 판정한다', async () => {
    const env = setup();
    const first = await waiting(env);
    publish(env);
    env.approvals.decide(idOf(), 'approved');
    const kept = await play(env, first.state, '취소 어떻게 됐어요');
    expect(caseOf(kept)).toEqual(caseOf(first));
    expect(kept.state.lastVersion).toBe(2);
    expect(eventsOf(kept, 'approval')).toEqual([]);

    // 결정을 되돌려 놓으면(재시도로 다시 연 요청) 버전이 이미 올라간 뒤에도 닫는다.
    env.approvals.put(idOf());
    const closed = await play(env, kept.state, '취소 어떻게 됐어요');
    expect(caseOf(closed).status).toBe('awaiting_confirm');
    expect(eventsOf(closed, 'version')[0].data).toMatchObject({
      from: 1,
      to: 2,
      cases: [{ caseId: 'c1', rules: ['recompute_card'] }],
    });
  });

  it('이미 결정된 요청 건은 옛 버전에서 확정한 값을 그대로 카드에 보인다', async () => {
    const env = setup();
    const first = await waiting(env);
    publish(env);
    env.approvals.decide(idOf(), 'rejected');
    const kept = await play(env, first.state, '취소 어떻게 됐어요');
    expect(kept.reply.cards).toEqual(first.reply.cards);
  });

  it('결정 턴에서 승인이면 실행하지 않고 새 버전의 카드를 보인다', async () => {
    const env = setup();
    const first = await waiting(env);
    publish(env);
    const result = await decide(env, first.state, 'approved');

    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(env.approvals.calls).not.toContain('mark');
    expect(result.approvals).toEqual({
      requested: [],
      settled: [{ approvalRequestId: idOf(), result: 'not_run' }],
    });
    expect(caseOf(result)).toMatchObject({
      status: 'awaiting_confirm',
      pendingAction: { id: 'a2', version: 2 },
      approval: { status: 'approved', result: 'not_run' },
    });
    expect(result.outcome).toBe('awaiting_confirm');
    expect(eventsOf(result, 'approval').map(({ data }) => data)).toEqual([
      { approvalRequestId: idOf(), status: 'approved', result: 'not_run' },
    ]);
  });

  it('앞선 고객 턴이 lastVersion 을 올렸어도 결정 턴은 옛 버전의 승인을 실행하지 않는다', async () => {
    const env = setup();
    const first = await waiting(env);
    publish(env);
    env.approvals.decide(idOf(), 'approved');
    const kept = await play(env, first.state, '취소 어떻게 됐어요');
    const result = await decide(env, kept.state, 'approved');
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(result.approvals!.settled[0].result).toBe('not_run');
    expect(caseOf(result).status).toBe('awaiting_confirm');
  });

  it.each([
    ['rejected', 'cancelled'],
    ['expired', 'handed_off'],
  ] as const)(
    '결정 턴에서 %s 는 새 버전과 상관없이 그대로 반영한다',
    async (decision, status) => {
      const env = setup();
      const first = await waiting(env);
      publish(env);
      const result = await decide(env, first.state, decision);
      expect(caseOf(result).status).toBe(status);
      expect(caseOf(result).approval!.status).toBe(decision);
      expect(eventsOf(result, 'version')[0].data.cases).toEqual([]);
    },
  );

  it('저장되기 전에 멈춘 턴이 이미 닫은 요청은 닫은 까닭대로 이어 간다', async () => {
    const cancelled = setup();
    const first = await waiting(cancelled);
    await play(cancelled, first.state, answer(first, 'cancel'));
    publish(cancelled);
    const followed = await play(
      cancelled,
      first.state,
      answer(first, 'cancel'),
    );
    expect(caseOf(followed).status).toBe('cancelled');
    expect(eventsOf(followed, 'approval')[0].data).toMatchObject({
      closeReason: 'customer_cancelled',
    });

    const migrated = setup();
    const second = await waiting(migrated);
    publish(migrated);
    const once = await play(migrated, second.state, '취소 어떻게 됐어요');
    const twice = await play(migrated, second.state, '취소 어떻게 됐어요');
    expect(twice.state).toEqual(once.state);
  });
});

describe('결정 턴 — 승인', () => {
  it('고객이 확정한 값과 실행 키로 실행하고 결과를 돌려준다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await decide(env, first.state, 'approved');

    const [call] = env.ports.tools.callsTo('orders.cancel');
    expect(call).toMatchObject({
      args: { orderNo: { value: 'A100', source: 'api' } },
      principal: { userId: TEST_MEMBER_ID, source: null },
      actionKey: {
        executionId: 'ex-1',
        nodeId: 'node-1',
        caseId: 'c1',
        pendingActionId: 'a1',
      },
      targetKey: ['A100'],
    });
    expect(env.approvals.rows.get(idOf())!.actionStarted).toBe(true);
    expect(result.approvals).toEqual({
      requested: [],
      settled: [{ approvalRequestId: idOf(), result: 'executed' }],
    });
    expect(caseOf(result)).toMatchObject({
      status: 'idle',
      pendingAction: null,
      values: { 취소결과: { value: '취소 접수' } },
      approval: {
        status: 'approved',
        decidedAt: '2026-12-10T01:00:00.000Z',
        result: 'executed',
      },
    });
    expect(result.outcome).toBe('answered');
    expect(result.reply.text).toBe('[reply]');
    expect(result.reply.cards).toEqual([]);
    expect(result.state.locks).toEqual([]);
  });

  it('실행을 시작한다고 저장한 뒤에만 도구를 부른다', async () => {
    const env = setup();
    const first = await waiting(env);
    let startedBeforeCall = false;
    env.ports.tools.handlers['orders.cancel'] = () => {
      startedBeforeCall = env.approvals.rows.get(idOf())!.actionStarted;
      return toolOk({ result: '취소 접수' });
    };
    await decide(env, first.state, 'approved');
    expect(startedBeforeCall).toBe(true);
  });

  it('고객 입력으로 기록하지 않고 턴 수를 따로 센다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await decide(env, first.state, 'approved');
    expect(result.state.history).toEqual([
      ...first.state.history,
      { role: 'agent', text: '[reply]' },
    ]);
    expect(first.state.counters.approvalTurns).toBeUndefined();
    expect(result.state.counters).toMatchObject({ turns: 3, approvalTurns: 1 });
    expect(eventsOf(result, 'turn_start')[0].data.input).toEqual({
      kind: 'approval',
      approvalRequestId: idOf(),
      decision: 'approved',
    });
    for (const type of ['confirm', 'concept', 'unmatched']) {
      expect(eventsOf(result, type)).toEqual([]);
    }
    expect(eventsOf(result, 'approval').map(({ data }) => data)).toEqual([
      { approvalRequestId: idOf(), status: 'approved', result: 'executed' },
    ]);
    expect(env.ports.llm.callsOf('classify')).toHaveLength(0);
    expect(result.state.counters.sessionLlmCalls).toBe(
      first.state.counters.sessionLlmCalls + 1,
    );
  });

  it('응답 작성은 마지막 고객 메시지의 언어를 따른다', async () => {
    const env = setup();
    const first = await waiting(env);
    await decide(env, first.state, 'approved');
    const [call] = env.ports.llm.callsOf('compose', 'reply');
    expect((call.request as SopComposeRequest).lastCustomerMessage).toBe(
      'A100 취소해 주세요',
    );
  });

  it('승인 대기 설정이 꺼졌어도 결정을 반영한다', async () => {
    const env = setup();
    const first = await waiting(env);
    delete env.context.approvalWait;
    const result = await decide(env, first.state, 'approved');
    expect(result.approvals!.settled).toEqual([
      { approvalRequestId: idOf(), result: 'executed' },
    ]);
  });

  it('조건이 더는 맞지 않으면 실행하지 않고 확정 직후와 같은 규칙으로 거절한다', async () => {
    const env = setup();
    const first = await waiting(env);
    caseOf(first).values['상태'] = { value: '배송중', source: 'api' };
    const result = await decide(env, first.state, 'approved');
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(env.approvals.calls).not.toContain('mark');
    expect(result.approvals!.settled).toEqual([
      { approvalRequestId: idOf(), result: 'not_run' },
    ]);
    expect(eventsOf(result, 'declined')[0].data).toMatchObject({
      procedureId: 'cancel',
      reason: 'condition',
    });
    expect(result.handoff).toMatchObject({
      reason: 'unavailable',
      cases: [{ approval: { status: 'approved', result: 'not_run' } }],
    });
  });

  it('조건이 맞지 않고 대신할 절차가 하나면 실행하지 않고 그 절차로 이어 간다', async () => {
    const env = setup();
    const first = await waiting(env);
    // 고객이 확정한 뒤 같은 개념의 다른 절차만 조건에 맞게 된 상황이다. 버전은 그대로 둔다.
    publish(env, 1, (input) => {
      (input.ontology!.edges as object[]).push({
        from: 'inq.cancel',
        name: 'handled-by',
        to: 'return',
      });
      editProcedure(input, 'return', { automation: 'confirm' });
    });
    caseOf(first).values['상태'] = { value: '배송중', source: 'api' };
    const result = await decide(env, first.state, 'approved');
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(env.approvals.calls).not.toContain('mark');
    expect(caseOf(result)).toMatchObject({
      procedureId: 'return',
      pendingAction: null,
      approval: { status: 'approved', result: 'not_run' },
    });
    expect(result.handoff).toBeNull();
    expect(result.approvals!.settled).toEqual([
      { approvalRequestId: idOf(), result: 'not_run' },
    ]);
  });

  it('고객 역할이 맞지 않으면 실행하지 않는다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await decide(env, first.state, 'approved', {
      context: { principal: null },
    });
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(result.approvals!.settled[0].result).toBe('not_run');
  });

  it('그 사이 요청이 닫혔으면 실행하지 않고 턴을 끝낸다', async () => {
    const env = setup();
    const first = await waiting(env);
    env.approvals.markActionStarted = () => Promise.resolve(false);
    const result = await decide(env, first.state, 'approved');
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(result.approvals).toBeUndefined();
    expect(caseOf(result)).toEqual(caseOf(first));
    expect(result.reply.text).toBe('');
    expect(env.ports.llm.calls).toEqual([]);
    expect(eventsOf(result, 'approval')).toEqual([]);
  });

  it.each([
    ['tool_failed', 'rejected', 'failed'],
    ['tool_failed', 'unknown_outcome', 'unknown'],
  ] as const)(
    '실행 결과가 다른 사유로 넘어가도 처리 결과를 남긴다: %s · %s',
    async (_reason, errorClass, expected) => {
      const env = setup();
      const first = await waiting(env);
      env.ports.tools.handlers['orders.cancel'] = () =>
        toolFail(errorClass, 'E');
      const result = await decide(env, first.state, 'approved');
      expect(result.outcome).toBe('handoff');
      expect(result.approvals!.settled).toEqual([
        { approvalRequestId: idOf(), result: expected },
      ]);
      expect(result.handoff!.cases[0].approval).toMatchObject({
        status: 'approved',
        result: expected,
      });
    },
  );

  it('결과 확인 조회로 성공이 확인되면 executed 다', async () => {
    const env = setup();
    const first = await waiting(env);
    env.ports.tools.handlers['orders.cancel'] = () =>
      toolFail('unknown_outcome', 'TIMEOUT');
    env.ports.tools.handlers['orders.get'] = () => toolOk({ status: '취소' });
    const result = await decide(env, first.state, 'approved');
    expect(result.approvals!.settled[0].result).toBe('executed');
  });

  it('행이 없어도 멈추지 않는다', async () => {
    const env = setup();
    const first = await waiting(env);
    env.approvals.rows.clear();
    const result = await decide(env, first.state, 'rejected');
    expect(caseOf(result)).toMatchObject({
      status: 'cancelled',
      approval: { status: 'rejected' },
    });
  });

  it('승인한 요청 건은 활성 한도를 넘어도 이어 간다', async () => {
    const env = setup();
    env.context.limits = { maxActiveCases: 1 };
    const first = await waiting(env);
    const other = await play(env, first.state, 'A200 주소를 서울로 바꿔요');
    const result = await decide(env, other.state, 'approved');
    expect(caseOf(result).status).toBe('idle');
    expect(result.outcome).toBe('awaiting_confirm');
    expect(result.reply.cards.map((card) => card.caseId)).toEqual(['c2']);
  });

  it('잠금이 풀리면 기다리던 요청 건을 카드까지만 이어 간다', async () => {
    const env = setup();
    const first = await waiting(env);
    const locked = await play(env, first.state, 'A100 주소를 서울로 바꿔요');
    const result = await decide(env, locked.state, 'approved');
    expect(caseOf(result, 'c2').status).toBe('awaiting_confirm');
    expect(result.reply.cards.map((card) => card.caseId)).toEqual(['c2']);
    expect(env.ports.tools.callsTo('orders.address')).toHaveLength(0);
  });
});

describe('결정 턴 — 거절과 만료', () => {
  it('거절하면 실행하지 않고 고정 안내와 담당자의 글을 그대로 싣는다', async () => {
    const env = setup();
    const first = await waiting(env);
    const customerMessage =
      '  이미 출고 준비 중입니다.\n반품으로 접수해 주세요. ';
    const result = await decide(env, first.state, 'rejected', {
      customerMessage,
    });

    expect(SOP_APPROVAL_REJECTED_TEXT).toBe(
      '요청하신 내용을 담당자가 확인했고 이번에는 진행하지 않기로 했습니다.',
    );
    expect(result.reply.text).toBe(
      `${SOP_APPROVAL_REJECTED_TEXT}\n\n${customerMessage}`,
    );
    expect(env.ports.llm.calls).toEqual([]);
    expect(env.ports.tools.calls).toEqual([]);
    expect(result.outcome).toBe('completed');
    expect(caseOf(result)).toMatchObject({
      status: 'cancelled',
      pendingAction: null,
      approval: { status: 'rejected', decidedAt: '2026-12-10T01:00:00.000Z' },
    });
    expect(caseOf(result).approval).not.toHaveProperty('result');
    expect(result.state.locks).toEqual([]);
    expect(result.approvals).toEqual({
      requested: [],
      settled: [{ approvalRequestId: idOf(), result: null }],
    });
    // 담당자의 글은 고객이 받은 응답에만 있다.
    const outside = result.trace.filter((event) => event.type !== 'reply');
    expect(JSON.stringify(outside)).not.toContain('출고 준비');
    expect(eventsOf(result, 'approval').map(({ data }) => data)).toEqual([
      { approvalRequestId: idOf(), status: 'rejected' },
    ]);
  });

  it('담당자의 글이 없으면 고정 안내만 싣는다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await decide(env, first.state, 'rejected');
    expect(result.reply.text).toBe(SOP_APPROVAL_REJECTED_TEXT);
  });

  it('거절한 턴에 이어 간 요청 건이 있으면 작성한 응답을 안내 뒤에 붙인다', async () => {
    const env = setup();
    const first = await waiting(env);
    const locked = await play(env, first.state, 'A100 주소를 서울로 바꿔요');
    env.ports.llm.calls.length = 0;
    const result = await decide(env, locked.state, 'rejected', {
      customerMessage: '반품으로 접수해 주세요.',
    });
    expect(result.reply.text).toBe(
      `${SOP_APPROVAL_REJECTED_TEXT}\n\n반품으로 접수해 주세요.\n\n[reply]`,
    );
    expect(result.reply.cards.map((card) => card.caseId)).toEqual(['c2']);
    expect(replyCases(env).map((item) => item.concept)).toEqual(['주소 변경']);
    expect(
      JSON.stringify(env.ports.llm.calls.map((call) => call.request)),
    ).not.toContain('반품으로 접수');
  });

  it('이어 간 요청 건이 없으면 다른 요청 건이 있어도 LLM 을 부르지 않는다', async () => {
    const env = setup();
    const first = await waiting(env);
    const other = await play(env, first.state, 'A200 주소를 서울로 바꿔요');
    env.ports.llm.calls.length = 0;
    const result = await decide(env, other.state, 'rejected');
    expect(result.reply.text).toBe(SOP_APPROVAL_REJECTED_TEXT);
    expect(env.ports.llm.calls).toEqual([]);
    expect(result.outcome).toBe('awaiting_confirm');
    expect(result.reply.cards.map((card) => card.caseId)).toEqual(['c2']);
  });

  it('만료는 approval_required 로 넘기고 만료 안내로 답한다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await decide(env, first.state, 'expired');
    expect(SOP_APPROVAL_EXPIRED_TEXT).toBe(
      '담당자 확인이 늦어지고 있습니다. 담당자가 이어서 도와드리겠습니다.',
    );
    expect(result.reply).toEqual({
      text: SOP_APPROVAL_EXPIRED_TEXT,
      cards: [],
      choices: [],
      asking: [],
    });
    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject({
      reason: 'approval_required',
      caseId: 'c1',
      pendingAction: { id: 'a1' },
      detail: {
        procedureId: 'cancel',
        level: 'approve',
        raisedBy: null,
        approvalEndedBy: 'expired',
      },
      cases: [{ approval: { status: 'expired' } }],
    });
    expect(result.approvals!.settled).toEqual([
      { approvalRequestId: idOf(), result: null },
    ]);
    expect(env.ports.llm.calls).toEqual([]);
    expect(env.ports.tools.calls).toEqual([]);
  });

  it('만료를 반영하는 턴에 다른 요청 건의 카드를 새로 만들지 않는다', async () => {
    const env = setup();
    const card = await play(
      env,
      createInitialSopRunnerState(),
      'A100 취소해 주세요',
    );
    const both = await play(env, card.state, 'A200 주소를 서울로 바꿔요');
    const [, address] = both.reply.cards;
    const first = await play(
      env,
      both.state,
      answer({ ...both, reply: { ...both.reply, cards: [address] } }),
    );
    expect(caseOf(first, 'c2').status).toBe('awaiting_approval');
    env.ports.llm.calls.length = 0;
    publish(env);
    const result = await decide(env, first.state, 'expired', {
      id: caseOf(first, 'c2').approval!.approvalRequestId,
    });
    expect(result.reply.text).toBe(SOP_APPROVAL_EXPIRED_TEXT);
    expect(result.handoff!.caseId).toBe('c2');
    expect(env.ports.llm.calls).toEqual([]);
  });
});

describe('결정 턴 — 되풀이와 에러', () => {
  it.each(['approved', 'rejected', 'expired'] as const)(
    '이미 반영한 %s 신호가 또 와도 아무것도 바꾸지 않는다',
    async (decision) => {
      const env = setup();
      const first = await waiting(env);
      const other = await play(env, first.state, 'A200 주소를 서울로 바꿔요');
      const applied = await decide(env, other.state, 'rejected');
      env.ports.llm.calls.length = 0;
      env.ports.tools.calls.length = 0;
      const again = await play(env, applied.state, {
        kind: 'approval',
        approvalRequestId: idOf(),
        decision,
      });
      expect(again.state).toEqual({
        ...applied.state,
        counters: { ...applied.state.counters, turns: 5, approvalTurns: 2 },
      });
      expect(again.outcome).toBe(applied.outcome);
      expect(again.reply).toEqual({ ...applied.reply, text: '' });
      expect(again.approvals).toBeUndefined();
      expect(env.ports.llm.calls).toEqual([]);
      expect(env.ports.tools.calls).toEqual([]);
      for (const type of ['approval', 'reply', 'version']) {
        expect(eventsOf(again, type)).toEqual([]);
      }
    },
  );

  it('실행한 뒤 응답 작성이 실패하면 처리 결과를 남기고 재시도는 쓰기를 다시 보내지 않는다', async () => {
    const env = setup();
    const first = await waiting(env);
    let sent = 0;
    // 실행기는 같은 실행 키의 끝난 쓰기를 저장된 결과로 돌려준다.
    env.ports.tools.handlers['orders.cancel'] = () => {
      sent += 1;
      return toolOk({ result: '취소 접수' }, { replayed: sent > 1 });
    };
    env.ports.llm.failOn = {
      op: 'compose',
      purpose: 'reply',
      kind: 'unavailable',
    };
    const failed = await decide(env, first.state, 'approved');
    expect(failed.outcome).toBe('error');
    expect(failed.reply.text).toBe(SOP_PROVIDER_ERROR_TEXT.unavailable);
    expect(failed.approvals).toEqual({
      requested: [],
      settled: [{ approvalRequestId: idOf(), result: 'executed' }],
    });
    expect(caseOf(failed)).toEqual(caseOf(first));
    expect(eventsOf(failed, 'approval').map(({ data }) => data)).toEqual([
      { approvalRequestId: idOf(), status: 'approved', result: 'executed' },
    ]);
    expect(env.approvals.rows.get(idOf())!.result).toBe('executed');

    env.ports.llm.failOn = null;
    // 재시도할 때 고객 역할이 달라졌어도 이미 실행한 action 을 거절로 바꾸지 않는다.
    const retried = await decide(env, failed.state, 'approved', {
      context: { principal: null },
    });
    const calls = env.ports.tools.callsTo('orders.cancel');
    expect(calls).toHaveLength(2);
    expect(calls[1].actionKey).toEqual(calls[0].actionKey);
    expect(retried.outcome).toBe('answered');
    expect(caseOf(retried)).toMatchObject({
      status: 'idle',
      approval: { status: 'approved', result: 'executed' },
      actions: [{ replayed: true }],
    });
    expect(retried.approvals!.settled).toEqual([
      { approvalRequestId: idOf(), result: 'executed' },
    ]);
  });

  it('이미 실행한 요청을 재시도하는 사이 절차에서 그 action 이 없어졌으면 다시 묻지 않고 넘긴다', async () => {
    const env = setup();
    const first = await waiting(env);
    env.approvals.put(idOf(), { status: 'approved', result: 'executed' });
    publish(env, 2, (input) => {
      editProcedure(input, 'cancel', {
        automation: 'auto',
        action: undefined,
        outputs: {},
      });
    });
    const result = await decide(env, first.state, 'approved');
    expect(result.handoff).toMatchObject({
      reason: 'approval_required',
      cases: [{ approval: { status: 'approved', result: 'executed' } }],
    });
    expect(result.approvals!.settled).toEqual([
      { approvalRequestId: idOf(), result: 'executed' },
    ]);
  });

  /** 승인한 취소가 실패로 끝나고 응답 작성도 실패한 턴. 처리 결과 `failed` 만 남고 상태는 턴 전으로 돌아간다. */
  async function failedCall(env: Env) {
    const first = await waiting(env);
    env.ports.tools.handlers['orders.cancel'] = () =>
      toolFail('unavailable', 'UPSTREAM_DOWN');
    env.ports.llm.failOn = {
      op: 'compose',
      purpose: 'reply',
      kind: 'unavailable',
    };
    const failed = await decide(env, first.state, 'approved');
    expect(failed.outcome).toBe('error');
    expect(env.approvals.rows.get(idOf())!.result).toBe('failed');
    env.ports.llm.failOn = null;
    env.ports.tools.calls.length = 0;
    env.approvals.calls.length = 0;
    env.ports.tools.handlers['orders.cancel'] = () =>
      toolOk({ result: '취소 접수' });
    return failed;
  }

  it('실패한 action 을 재시도할 때 고객 역할이 맞지 않으면 실행하지 않고 실패로 남긴다', async () => {
    const env = setup();
    const failed = await failedCall(env);
    const retried = await decide(env, failed.state, 'approved', {
      context: { principal: null },
    });
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(env.approvals.calls).not.toContain('mark');
    expect(retried.approvals!.settled).toEqual([
      { approvalRequestId: idOf(), result: 'failed' },
    ]);
  });

  it('실패한 action 을 재시도할 때 조건이 그대로면 다시 실행하고 새 결과를 남긴다', async () => {
    const env = setup();
    const failed = await failedCall(env);
    let whileRunning: string | null | undefined;
    env.ports.tools.handlers['orders.cancel'] = () => {
      whileRunning = env.approvals.rows.get(idOf())!.result;
      return toolOk({ result: '취소 접수' });
    };
    const retried = await decide(env, failed.state, 'approved');
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(1);
    // 부르는 사이 서버가 멈추면 앞의 실패가 아니라 모르는 결과로 남아야 한다.
    expect(whileRunning).toBe('unknown');
    expect(retried.approvals!.settled).toEqual([
      { approvalRequestId: idOf(), result: 'executed' },
    ]);
  });

  it('실패한 action 을 재시도하는 사이 새 버전이 나왔으면 실행하지 않고 이행한다', async () => {
    const env = setup();
    const failed = await failedCall(env);
    publish(env, 2);
    const retried = await decide(env, failed.state, 'approved');
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(eventsOf(retried, 'version')).toHaveLength(1);
    expect(retried.approvals!.settled).toEqual([
      { approvalRequestId: idOf(), result: 'failed' },
    ]);
  });

  it.each([
    ['고객 역할이 달라졌어도', { principal: null }, false],
    ['새 버전이 나왔어도', {}, true],
  ])(
    '실행을 시작한 뒤 멈춘 결정은 %s 다시 판정하지 않고 같은 실행 키로 확인한다',
    async (_name, context, republish) => {
      const env = setup();
      const first = await waiting(env);
      env.approvals.put(idOf(), { status: 'approved', actionStarted: true });
      if (republish) publish(env, 2);
      const result = await decide(env, first.state, 'approved', { context });
      expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(1);
      expect(result.approvals!.settled).toEqual([
        { approvalRequestId: idOf(), result: 'executed' },
      ]);
    },
  );

  it('실행을 시작한 뒤 멈춘 결정을 더는 실행할 수 없으면 실행하지 않았다고 적지 않는다', async () => {
    const env = setup();
    const first = await waiting(env);
    env.approvals.put(idOf(), { status: 'approved', actionStarted: true });
    publish(env, 2, (input) => {
      editProcedure(input, 'cancel', {
        automation: 'auto',
        action: undefined,
        outputs: {},
      });
    });
    const result = await decide(env, first.state, 'approved');
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(result.approvals!.settled).toEqual([
      { approvalRequestId: idOf(), result: 'unknown' },
    ]);
  });

  it('확정한 턴이 에러로 끝나면 만들려던 승인 요청을 돌려주지 않는다', async () => {
    const env = setup();
    const card = await play(
      env,
      createInitialSopRunnerState(),
      'A100 취소하고 교환도 하고 싶어요',
    );
    env.ports.llm.failOn = {
      op: 'compose',
      purpose: 'reply',
      kind: 'unavailable',
    };
    const result = await play(env, card.state, answer(card));
    expect(result.outcome).toBe('error');
    expect(result.approvals).toBeUndefined();
    expect(eventsOf(result, 'approval')).toEqual([]);
  });
});

describe('승인을 기다리는 대화의 한도', () => {
  it('결정 턴은 최대 턴에 세지 않는다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await decide(env, first.state, 'approved', {
      context: { limits: { maxTurns: 3 } },
    });
    expect(result.outcome).toBe('answered');
    const next = await play(env, result.state, 'A200 조회', {
      limits: { maxTurns: 4 },
    });
    expect(next.outcome).not.toBe('max_turns');
    const last = await play(env, result.state, '교환', {
      limits: { maxTurns: 3 },
    });
    expect(last.outcome).toBe('max_turns');
    expect(eventsOf(last, 'limit')[0].data).toEqual({
      counter: 'turns',
      value: 3,
      limit: 3,
    });
  });

  it('기다리는 채로 최대 턴에 닿으면 max_turns 대신 approval_required 로 넘긴다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await play(env, first.state, '취소 어떻게 됐어요', {
      limits: { maxTurns: 3 },
    });
    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject({
      reason: 'approval_required',
      caseId: 'c1',
      pendingAction: { id: 'a1' },
      detail: {
        procedureId: 'cancel',
        level: 'approve',
        raisedBy: null,
        approvalEndedBy: 'max_turns',
      },
    });
    expect(result.reply).toEqual({
      text: `[reply]\n\n${SOP_LIMIT_HANDOFF_TEXT}`,
      cards: [],
      choices: [],
      asking: [],
    });
    expect(caseOf(result).status).toBe('handed_off');
    expect(eventsOf(result, 'limit')[0].data).toMatchObject({
      counter: 'turns',
      value: 3,
    });
    expect(eventsOf(result, 'handoff')).toHaveLength(1);
    expect(eventsOf(result, 'reply')[0].data.text).toBe(result.reply.text);
  });

  it('여럿이 기다리면 가장 먼저 확정한 요청 건을 넘긴다', async () => {
    const env = setup();
    const first = await waiting(env);
    const card = await play(env, first.state, 'A200 취소해 주세요');
    const both = await play(env, card.state, answer(card), {
      limits: { maxTurns: 4 },
    });
    expect(both.handoff).toMatchObject({
      reason: 'approval_required',
      caseId: 'c1',
    });
    expect(both.handoff!.cases.map((item) => item.approval?.status)).toEqual([
      'pending',
      'pending',
    ]);
  });

  it('기다리기 시작한 턴이 최대 턴이면 한도 안내만 싣고 만든 요청을 돌려준다', async () => {
    const env = setup();
    const card = await play(
      env,
      createInitialSopRunnerState(),
      'A100 취소해 주세요',
    );
    const result = await play(env, card.state, answer(card), {
      limits: { maxTurns: 2 },
    });
    expect(result.outcome).toBe('handoff');
    expect(result.handoff!.detail).toMatchObject({
      approvalEndedBy: 'max_turns',
    });
    expect(result.reply.text).toBe(SOP_LIMIT_HANDOFF_TEXT);
    expect(result.approvals!.requested).toHaveLength(1);
  });

  it('세션 LLM 호출 한도에 닿아도 approval_required 로 넘긴다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await play(env, first.state, '취소 어떻게 됐어요', {
      limits: {
        maxLlmCallsPerSession: first.state.counters.sessionLlmCalls + 1,
      },
    });
    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject({
      reason: 'approval_required',
      caseId: 'c1',
      detail: { approvalEndedBy: 'max_turns' },
    });
    expect(result.reply.text).toBe(SOP_LIMIT_HANDOFF_TEXT);
  });

  it('턴 LLM 호출 한도의 넘김 사유는 그대로다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await play(env, first.state, 'A200 취소해 주세요', {
      limits: { maxLlmCallsPerTurn: 2 },
    });
    expect(result.handoff!.reason).toBe('limit');
    expect(caseOf(result).status).toBe('handed_off');
  });

  it('승인을 실행한 뒤 응답 작성이 세션 한도에 닿으면 남은 요청 건으로 결과를 정한다', async () => {
    const env = setup();
    const first = await waiting(env);
    const result = await decide(env, first.state, 'approved', {
      context: {
        limits: { maxLlmCallsPerSession: first.state.counters.sessionLlmCalls },
      },
    });
    expect(result.outcome).toBe('max_turns');
    expect(result.approvals!.settled[0].result).toBe('executed');
  });

  it('거절한 턴의 응답 작성이 한도에 닿아도 거절 안내는 싣는다', async () => {
    const env = setup();
    const first = await waiting(env);
    const locked = await play(env, first.state, 'A100 주소를 서울로 바꿔요');
    const result = await decide(env, locked.state, 'rejected', {
      customerMessage: '반품으로 접수해 주세요.',
      context: { limits: { maxLlmCallsPerTurn: 1 } },
    });
    expect(result.outcome).toBe('handoff');
    expect(result.handoff!.reason).toBe('limit');
    expect(result.reply.text).toBe(
      `${SOP_APPROVAL_REJECTED_TEXT}\n\n반품으로 접수해 주세요.\n\n${SOP_LIMIT_HANDOFF_TEXT}`,
    );
  });
});
