import {
  createInitialSopRunnerState,
  readSopRunnerState,
  serializeSopRunnerState,
} from './sop-runner-state';
import {
  SOP_LIMIT_HANDOFF_TEXT,
  SOP_PROVIDER_ERROR_TEXT,
  SOP_SESSION_LIMIT_TEXT,
} from './sop-reply';
import { acquireNeeds } from './sop-acquire';
import { declineBeforeAsking } from './sop-action';
import { runTurn, type SopTurnResult } from './sop-run-turn';
import { resolveSopRunnerLimits } from './sop-runner-limits';
import {
  SopLlmProviderError,
  type SopBookEmbeddings,
  type SopClassifyRequest,
  type SopComposeRequest,
  type SopLlmCallMeta,
} from './sop-runner.ports';
import type {
  SopRunnerLimits,
  SopRunnerState,
  SopTurnContext,
  SopTurnInput,
} from './sop-runner.types';
import { SopTraceRecorder } from './sop-trace';
import * as unmatchedModule from './sop-unmatched';
import {
  SopNoApprovedVersionError,
  SopTurnAbortedError,
  SopTurnRuntime,
  sopToolCallId,
} from './sop-turn-runtime';
import {
  fakePorts,
  type FakePorts,
  TEST_MEMBER_ID,
  testContext,
  toolFail,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';
import { rawValue } from './sop-values';

const KEYWORDS: [RegExp, string][] = [
  [/조회/, 'inq.status'],
  [/취소/, 'inq.cancel'],
  [/주소/, 'inq.address'],
  [/교환|반품/, 'inq.change'],
  [/상담원/, 'HUMAN'],
  [/그만/, 'END'],
];

/** 발화의 낱말로 개념을 고른다. 처음 걸린 것이 주 요청이다. */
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

interface Setup {
  ports: FakePorts;
  limits?: Partial<SopRunnerLimits>;
  signal?: AbortSignal;
  context?: Partial<SopTurnContext>;
}

function setup(edit?: Parameters<typeof runnerBook>[0]): Setup {
  const ports = fakePorts(runnerBook(edit));
  ports.llm.classifyBy.concept = conceptByKeyword;
  ports.llm.extractPatterns = { 주문번호: /A\d{3}/, 주소: /서울|부산/ };
  ports.tools.handlers['orders.get'] = () =>
    toolOk({ status: '결제완료', memo: '내부 메모' });
  ports.tools.handlers['orders.cancel'] = () => toolOk({ result: '취소 접수' });
  ports.tools.handlers['orders.address'] = () =>
    toolOk({ result: '변경 완료' });
  ports.tools.handlers['kb.search'] = () =>
    toolOk({
      rows: [
        { docId: 'faq-1', title: '배송 안내', body: '평일 출고', score: 0.9 },
      ],
    });
  return { ports };
}

/** 검색 계약이 지식 저장소에서 찾게 한다. */
const searchInKnowledgeBase: Parameters<typeof runnerBook>[0] = (input) => {
  input.tools = input.tools!.map((tool) =>
    tool.id === 'kb.search' ? { ...tool, source: 'knowledge_base' } : tool,
  );
};

function turn(
  env: Setup,
  state: SopRunnerState,
  input: SopTurnInput,
): Promise<SopTurnResult> {
  return runTurn(
    state,
    input,
    testContext({
      ...(env.limits ? { limits: env.limits } : {}),
      ...(env.signal ? { signal: env.signal } : {}),
      ...env.context,
    }),
    env.ports,
  );
}

const message = (text: string): SopTurnInput => ({ kind: 'message', text });

function confirm(
  result: SopTurnResult,
  decision: 'confirm' | 'cancel' | 'modify' = 'confirm',
  changes?: Record<string, unknown>,
): SopTurnInput {
  const card = result.reply.cards[0];
  return {
    kind: 'confirmation',
    caseId: card.caseId,
    actionId: card.actionId,
    version: card.version,
    decision,
    ...(changes ? { changes } : {}),
  };
}

const eventsOf = (result: SopTurnResult, type: string) =>
  result.trace.filter((event) => event.type === type);

const replyMaterials = (env: Setup) => {
  const calls = env.ports.llm.callsOf('compose', 'reply');
  return (calls[calls.length - 1].request as SopComposeRequest).materials as {
    cases: Record<string, unknown>[];
    handoff?: { reason: string };
    ended?: boolean;
  };
};

describe('runTurn — 읽기 절차를 자동으로 끝낸다', () => {
  it('값을 추출해 조회하고 출력 매핑을 값으로 넣은 뒤 모두 끝남으로 답한다', async () => {
    const env = setup();
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    expect(result.outcome).toBe('completed');
    const [item] = result.state.cases;
    expect(item).toMatchObject({
      id: 'c1',
      concept: 'inq.status',
      procedureId: 'status',
      status: 'done',
      path: [{ procedureId: 'status', kind: 'entry', turn: 1 }],
    });
    expect(item.values['주문번호']).toEqual({
      value: 'A100',
      source: 'user',
      evidence: { start: 0, end: 4 },
    });
    expect(item.values['주문상태']).toEqual({
      value: '결제완료',
      source: 'previous-output',
    });
    expect(item.values['메모']).toEqual({
      value: '내부 메모',
      source: 'previous-output',
      internal: true,
    });

    const [call] = env.ports.tools.callsTo('orders.get');
    expect(call).toMatchObject({
      workspaceId: 'ws-1',
      bookVersionId: 'book-1-v1',
      contractId: 'orders.get',
      args: { orderNo: { value: 'A100', source: 'user' } },
      principal: { userId: TEST_MEMBER_ID, source: null },
      dryRun: false,
      nodeExecutionId: 'nx-1',
      workflowId: 'wf-1',
      nodeId: 'node-1',
    });
    expect(call.actionKey).toBeUndefined();
    expect(call.targetKey).toBeUndefined();
    expect(call.signal).toBeInstanceOf(AbortSignal);

    expect(result.state).toMatchObject({
      lastVersion: 1,
      counters: { turns: 1, caseSeq: 1 },
      pendingInput: null,
      history: [
        { role: 'customer', text: 'A100 주문 조회해 주세요' },
        { role: 'agent', text: '[reply]' },
      ],
    });
  });

  it('응답 재료에 내부용 출력과 principal 을 넣지 않는다', async () => {
    const env = setup();
    await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    const materials = replyMaterials(env);
    expect(materials.cases[0]).toMatchObject({
      status: 'done',
      procedure: '주문 조회',
      values: { 주문번호: { value: 'A100' }, 주문상태: { value: '결제완료' } },
      toolResults: [
        { tool: 'orders.get', ok: true, outputs: { 주문상태: '결제완료' } },
      ],
    });
    const text = JSON.stringify(
      env.ports.llm.calls.map((call) => call.request),
    );
    expect(text).not.toContain('내부 메모');
    expect(text).not.toContain(TEST_MEMBER_ID);
  });

  it('안내 문서 검색은 고객 메시지 원문으로 부르고 tool_call 로 세지 않는다', async () => {
    const env = setup();
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    const [search] = env.ports.tools.callsTo('kb.search');
    expect(search.args).toEqual({
      query: { value: 'A100 주문 조회해 주세요', source: 'user' },
      topK: { value: 3, source: 'user' },
    });
    expect(search.actionKey).toBeUndefined();
    expect(
      eventsOf(result, 'tool_call').map((event) => event.data.contractId),
    ).toEqual(['orders.get']);
    expect(eventsOf(result, 'knowledge')[0].data).toMatchObject({
      mode: 'search',
      toolId: 'kb.search',
      results: [{ docId: 'faq-1', score: 0.9 }],
    });
    expect(replyMaterials(env).cases[0].guides).toEqual([
      { title: '배송 안내', body: '평일 출고' },
    ]);
  });

  it('안내 문서 검색이 실패해도 결과 없이 답한다', async () => {
    const env = setup();
    env.ports.tools.handlers['kb.search'] = () =>
      toolFail('auth', 'SOP_TOOL_SEARCH_NOT_CONFIGURED');
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    expect(result.outcome).toBe('completed');
    expect(env.ports.tools.callsTo('kb.search')).toHaveLength(1);
    expect(eventsOf(result, 'knowledge')[0].data).toMatchObject({
      ok: false,
      errorClass: 'auth',
      code: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
    });
  });
});

describe('runTurn — 지식 저장소에서 찾는 계약', () => {
  const KB = { id: 'kb-1', threshold: 0.6 };
  const rows = [
    {
      docId: 'doc-1',
      title: '배송 안내.pdf',
      body: '평일 출고',
      score: 0.9,
      chunkId: 'chunk-1',
    },
    {
      docId: 'doc-1',
      title: '배송 안내.pdf',
      body: '주말에는 쉰다',
      score: 0.8,
      chunkId: 'chunk-2',
    },
  ];

  function kbSetup(): Setup {
    const env = setup(searchInKnowledgeBase);
    env.context = { knowledgeBase: KB };
    env.ports.tools.handlers['kb.search'] = () =>
      toolOk({ rows, knowledgeBase: { id: KB.id, name: '고객 안내' } });
    return env;
  }

  const ask = (env: Setup) =>
    turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

  it('턴 맥락의 저장소와 하한을 실행기에 넘기고 청크를 응답 재료로 쓴다', async () => {
    const env = kbSetup();
    await ask(env);

    expect(env.ports.tools.callsTo('kb.search')[0].knowledgeBase).toEqual(KB);
    expect(replyMaterials(env).cases[0].guides).toEqual([
      { title: '배송 안내.pdf', body: '평일 출고' },
      { title: '배송 안내.pdf', body: '주말에는 쉰다' },
    ]);
  });

  it('추적에 저장소와 문서 이름 · 청크 ID 를 남기고 본문은 남기지 않는다', async () => {
    const [event] = eventsOf(await ask(kbSetup()), 'knowledge');

    expect(event.data).toMatchObject({
      mode: 'search',
      toolId: 'kb.search',
      ok: true,
      knowledgeBase: { id: 'kb-1', name: '고객 안내' },
    });
    expect(event.data.results).toEqual([
      {
        docId: 'doc-1',
        score: 0.9,
        chunkId: 'chunk-1',
        title: '배송 안내.pdf',
      },
      {
        docId: 'doc-1',
        score: 0.8,
        chunkId: 'chunk-2',
        title: '배송 안내.pdf',
      },
    ]);
    expect(JSON.stringify(event.data)).not.toContain('평일 출고');
  });

  it('검색이 실패하면 노드가 고른 저장소의 ID 만 남기고 결과 없이 답한다', async () => {
    const env = kbSetup();
    env.ports.tools.handlers['kb.search'] = () =>
      toolFail('auth', 'SOP_TOOL_SEARCH_NOT_CONFIGURED');
    const result = await ask(env);

    expect(result.outcome).toBe('completed');
    expect(env.ports.tools.callsTo('kb.search')).toHaveLength(1);
    const [event] = eventsOf(result, 'knowledge');
    expect(event.data).toMatchObject({
      ok: false,
      results: [],
      errorClass: 'auth',
      code: 'SOP_TOOL_SEARCH_NOT_CONFIGURED',
    });
    expect(event.data.knowledgeBase).toEqual({ id: 'kb-1' });
  });

  it('저장소를 고르지 않은 노드의 실패에는 저장소를 남기지 않는다', async () => {
    const env = kbSetup();
    env.context = { knowledgeBase: null };
    env.ports.tools.handlers['kb.search'] = () =>
      toolFail('auth', 'SOP_TOOL_SEARCH_NOT_CONFIGURED');
    const [event] = eventsOf(await ask(env), 'knowledge');

    expect(event.data.ok).toBe(false);
    expect(event.data.knowledgeBase).toBeUndefined();
  });

  it('절차집 안에서 찾는 계약의 추적에는 저장소도 문서 이름도 없다', async () => {
    const env = setup();
    env.context = { knowledgeBase: KB };
    const [event] = eventsOf(await ask(env), 'knowledge');

    expect(event.data.knowledgeBase).toBeUndefined();
    expect(event.data.results).toEqual([{ docId: 'faq-1', score: 0.9 }]);
  });
});

describe('runTurn — 되묻기', () => {
  it('값이 없으면 되묻고 다음 턴의 답으로 이어 간다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주문 조회해 주세요'),
    );

    expect(first.outcome).toBe('asking');
    expect(first.state.pendingInput).toBe('message');
    expect(first.reply.asking).toEqual([
      { caseId: 'c1', need: '주문번호', description: '주문번호' },
    ]);
    expect(first.state.cases[0].counters.reasks).toEqual({ 주문번호: 1 });

    const second = await turn(env, first.state, message('A100 이에요'));
    expect(second.outcome).toBe('completed');
    expect(second.state.cases[0].values['주문번호']).toMatchObject({
      value: 'A100',
      source: 'user',
    });
    expect(second.state.history).toHaveLength(4);
  });

  it('실행기가 not_found 를 주면 값을 버리고 되묻고, 되묻기 한도를 넘으면 validation_failed 로 넘긴다', async () => {
    const env = setup();
    env.ports.tools.handlers['orders.get'] = () =>
      toolFail('not_found', 'ORDER_NOT_FOUND');

    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );
    expect(first.outcome).toBe('asking');
    expect(first.state.cases[0].values['주문번호']).toBeUndefined();
    expect(first.state.cases[0].counters.reasks).toEqual({ 주문번호: 1 });
    expect(replyMaterials(env).cases[0].unconfirmed).toEqual([
      { name: '주문번호', value: 'A100' },
    ]);
    expect(env.ports.llm.callsOf('extract')).toHaveLength(1);

    const second = await turn(env, first.state, message('A200 입니다'));
    expect(second.outcome).toBe('asking');
    expect(second.state.cases[0].counters.reasks).toEqual({ 주문번호: 2 });

    const third = await turn(env, second.state, message('A300 입니다'));
    expect(third.outcome).toBe('handoff');
    expect(third.handoff).toMatchObject({
      reason: 'validation_failed',
      caseId: 'c1',
      detail: { need: '주문번호', reasks: 2 },
    });
    expect(third.state.cases[0].status).toBe('handed_off');
    expect(eventsOf(third, 'limit')[0].data).toMatchObject({
      counter: 'reasks',
    });
  });

  it('처음 묻기도 세어, 같은 값을 한도만큼 물어도 받지 못하면 다음에 또 물어야 할 때 넘긴다', async () => {
    const env = setup();
    env.ports.tools.handlers['orders.get'] = () =>
      toolFail('not_found', 'ORDER_NOT_FOUND');

    // 값 없이 시작해 처음 묻는다. 처음 묻기가 첫 번째다.
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주문 조회해 주세요'),
    );
    expect(first.outcome).toBe('asking');
    expect(first.state.cases[0].counters.reasks).toEqual({ 주문번호: 1 });

    // 답한 값이 not_found 라 버리고 다시 묻는다. 두 번째다.
    const second = await turn(env, first.state, message('A200 입니다'));
    expect(second.outcome).toBe('asking');
    expect(second.state.cases[0].counters.reasks).toEqual({ 주문번호: 2 });

    // 두 번 물어도 받지 못했으니 세 번째로 묻지 않고 넘긴다.
    const third = await turn(env, second.state, message('A200 맞아요'));
    expect(third.outcome).toBe('handoff');
    expect(third.handoff).toMatchObject({
      reason: 'validation_failed',
      caseId: 'c1',
      detail: { need: '주문번호', reasks: 2 },
    });
    expect(third.state.cases[0].counters.reasks).toEqual({ 주문번호: 2 });
    expect(eventsOf(third, 'limit')[0].data).toMatchObject({
      counter: 'reasks',
      value: 2,
      limit: 2,
    });
  });

  it('한도를 3 으로 올리면 세 번까지 묻고 네 번째로 물어야 할 때 넘긴다', async () => {
    const env = setup();
    env.limits = { maxReasks: 3 };
    let state = createInitialSopRunnerState();
    for (const [index, text] of [
      '주문 조회해 주세요',
      '글쎄요',
      '잘 모르겠어요',
    ].entries()) {
      const result = await turn(env, state, message(text));
      expect(result.outcome).toBe('asking');
      expect(result.state.cases[0].counters.reasks).toEqual({
        주문번호: index + 1,
      });
      state = result.state;
    }
    const last = await turn(env, state, message('기억이 안 나요'));
    expect(last.outcome).toBe('handoff');
    expect(last.handoff).toMatchObject({
      reason: 'validation_failed',
      detail: { need: '주문번호', reasks: 3 },
    });
  });

  it('옛 체크포인트의 되묻기 수(처음 묻기를 빼고 센 수)는 그대로 읽고, 처음 묻는 값은 1 부터 센다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주소 변경해 주세요'),
    );
    // 고침 전 runner 가 쓴 체크포인트 모양: 값 하나만 물었고(옛 asking) 처음 묻기를 0 으로 적었다.
    const legacy = JSON.parse(JSON.stringify(first.state)) as {
      cases: Record<string, unknown>[];
    };
    legacy.cases[0].asking = { need: '주문번호' };
    legacy.cases[0].counters = {
      ...(legacy.cases[0].counters as Record<string, unknown>),
      reasks: { 주문번호: 0 },
    };
    const restored = readSopRunnerState(legacy);
    expect(restored).not.toBeNull();
    expect(restored!.cases[0].counters.reasks).toEqual({ 주문번호: 0 });

    // 옛 수 0 은 바꾸지 않고 하나 올린다. 이번에 처음 묻는 주소는 1 이다.
    const second = await turn(env, restored!, message('글쎄요'));
    expect(second.outcome).toBe('asking');
    expect(second.state.cases[0].counters.reasks).toEqual({
      주문번호: 1,
      주소: 1,
    });

    const third = await turn(env, second.state, message('잘 모르겠어요'));
    expect(third.outcome).toBe('asking');
    expect(third.state.cases[0].counters.reasks).toEqual({
      주문번호: 2,
      주소: 2,
    });

    // 이미 묻던 주문번호는 옛 규칙대로 세 번 물었고, 주소는 두 번 물었다. 둘 다 한도에 닿아 넘긴다.
    const last = await turn(env, third.state, message('기억이 안 나요'));
    expect(last.outcome).toBe('handoff');
    expect(last.handoff).toMatchObject({
      reason: 'validation_failed',
      detail: { need: '주문번호', reasks: 2 },
    });
  });
});

describe('runTurn — 함께 묻기', () => {
  it('모자란 값을 한 턴에 함께 묻고, 답한 값만 채운 뒤 남은 값을 다시 묻는다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주소 변경해 주세요'),
    );

    expect(first.outcome).toBe('asking');
    expect(first.state.cases[0].asking).toEqual({
      needs: [{ need: '주문번호' }, { need: '주소' }],
    });
    expect(
      first.reply.asking.map((prompt) => [prompt.caseId, prompt.need]),
    ).toEqual([
      ['c1', '주문번호'],
      ['c1', '주소'],
    ]);
    expect(first.state.cases[0].counters.reasks).toEqual({
      주문번호: 1,
      주소: 1,
    });
    expect(replyMaterials(env).cases[0].question).toEqual({
      needs: [
        expect.objectContaining({ need: '주문번호' }),
        expect.objectContaining({ need: '주소' }),
      ],
    });

    const second = await turn(env, first.state, message('A100 이에요'));
    expect(second.outcome).toBe('asking');
    expect(second.state.cases[0].asking).toEqual({
      needs: [{ need: '주소' }],
    });
    expect(second.state.cases[0].values['주문번호']).toMatchObject({
      value: 'A100',
    });
    expect(second.state.cases[0].counters.reasks).toEqual({
      주문번호: 1,
      주소: 2,
    });

    const third = await turn(env, second.state, message('서울로 바꿔 주세요'));
    expect(third.outcome).toBe('awaiting_confirm');
    expect(third.state.cases[0].asking).toBeNull();
  });

  it('함께 물은 두 값 가운데 하나만 되묻기 한도에 닿아도 validation_failed 로 넘기고 받은 값은 넘김 결과에 싣는다', async () => {
    const env = setup();
    let state = createInitialSopRunnerState();
    for (const text of ['주소 변경해 주세요', 'A100 이에요']) {
      const result = await turn(env, state, message(text));
      expect(result.outcome).toBe('asking');
      state = result.state;
    }
    // 주문번호는 한 번 묻고 받았고, 주소는 두 번 물었다.
    expect(state.cases[0].counters.reasks).toEqual({ 주문번호: 1, 주소: 2 });

    const last = await turn(env, state, message('잘 모르겠어요'));
    expect(last.outcome).toBe('handoff');
    expect(last.handoff).toMatchObject({
      reason: 'validation_failed',
      caseId: 'c1',
      detail: { need: '주소', reasks: 2 },
    });
    expect(last.handoff!.values['주문번호']).toMatchObject({ value: 'A100' });
    // 한도에 닿아 던진 턴에는 어느 값의 되묻기 수도 늘지 않는다.
    expect(last.state.cases[0].counters.reasks).toEqual({
      주문번호: 1,
      주소: 2,
    });
  });

  it('함께 묻는 값마다 턴에 한 번씩 되묻기 수가 오른다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주소 변경해 주세요'),
    );
    expect(first.state.cases[0].counters.reasks).toEqual({
      주문번호: 1,
      주소: 1,
    });
    const second = await turn(env, first.state, message('글쎄요'));
    expect(second.state.cases[0].counters.reasks).toEqual({
      주문번호: 2,
      주소: 2,
    });
    // 둘 다 두 번 물었다. 셋째로 물어야 하니 필요 값 순서로 먼저 닿은 값으로 넘긴다.
    const third = await turn(env, second.state, message('잘 모르겠어요'));
    expect(third.outcome).toBe('handoff');
    expect(third.handoff).toMatchObject({
      reason: 'validation_failed',
      detail: { need: '주문번호', reasks: 2 },
    });
  });

  it('한 턴에 같은 값을 두 번 물어도 되묻기 수를 한 번만 센다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주소 변경해 주세요'),
    );
    // 다음 턴의 runtime 하나로 같은 요청 건의 값을 두 번 묻는다.
    const ctx = testContext();
    const version = (await env.ports.book.latest())!;
    const rt = new SopTurnRuntime(
      structuredClone(first.state),
      version,
      ctx,
      env.ports,
      resolveSopRunnerLimits(ctx.limits),
      new SopTraceRecorder(ctx, 2, env.ports.clock, env.ports.trace),
      2,
    );
    const item = rt.state.cases[0];
    const needs = rt.procedure(item.procedureId)!.needs;
    const options = { messages: [{ text: '글쎄요' }], allowAsk: true };

    expect((await acquireNeeds(rt, item, needs, options)).kind).toBe('asking');
    expect(item.counters.reasks).toEqual({ 주문번호: 2, 주소: 2 });
    // 이미 이 턴에 물은 값이라 세지 않는다. 세었다면 한도(2)에 닿아 넘겼을 것이다.
    expect((await acquireNeeds(rt, item, needs, options)).kind).toBe('asking');
    expect(item.counters.reasks).toEqual({ 주문번호: 2, 주소: 2 });
  });

  it('절차를 옮기면 되묻기 수를 지우고 새 절차에서는 처음 묻기부터 다시 센다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주소 변경해 주세요'),
    );
    expect(first.state.cases[0].counters.reasks).toEqual({
      주문번호: 1,
      주소: 1,
    });
    const ctx = testContext();
    const version = (await env.ports.book.latest())!;
    const rt = new SopTurnRuntime(
      structuredClone(first.state),
      version,
      ctx,
      env.ports,
      resolveSopRunnerLimits(ctx.limits),
      new SopTraceRecorder(ctx, 2, env.ports.clock, env.ports.trace),
      2,
    );
    const item = rt.state.cases[0];
    rt.enter(item, 'status', 'forward');
    expect(item.counters.reasks).toEqual({});

    const needs = rt.procedure('status')!.needs;
    const result = await acquireNeeds(rt, item, needs, {
      messages: [{ text: '글쎄요' }],
      allowAsk: true,
    });
    expect(result.kind).toBe('asking');
    expect(item.counters.reasks).toEqual({ 주문번호: 1 });
  });

  it('목록이 붙은 두 값 가운데 하나만 고객 답에서 고르면 남은 값을 계속 묻는다', async () => {
    const env = setup((input) => {
      const tools = input.tools as unknown[];
      for (const id of ['orders.list', 'addr.list']) {
        tools.push({
          id,
          type: 'read',
          access: 'owner',
          owner: { class: 'Order', via: '회원' },
          requiredRoles: ['customer'],
          input: {},
          output: {},
          rows: { no: { kind: 'string' }, addr: { kind: 'string' } },
        });
      }
      editProcedure(input, 'address', {
        needs: {
          주문번호: {
            type: { kind: 'string' },
            grounding: 'strict',
            acquire: [
              { api: 'orders.list', path: 'rows', select: true, pick: 'no' },
              'ask',
            ],
          },
          주소: {
            type: { kind: 'string' },
            acquire: [
              { api: 'addr.list', path: 'rows', select: true, pick: 'addr' },
              'ask',
            ],
          },
        },
      });
    });
    env.ports.tools.handlers['orders.list'] = () =>
      toolOk({ rows: [{ no: 'A100' }, { no: 'A200' }] });
    env.ports.tools.handlers['addr.list'] = () =>
      toolOk({ rows: [{ addr: '서울' }, { addr: '부산' }] });
    // 주문번호 목록에서는 두 번째 행을 고르고, 주소 목록에서는 고르지 못한다.
    env.ports.llm.classifyBy.list_pick = (request) => ({
      primary:
        request.utterance.includes('두 번째') &&
        request.candidates.some((c) => c.label.includes('A200'))
          ? '1'
          : null,
      others: [],
    });
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주소 변경해 주세요'),
    );
    expect(first.outcome).toBe('asking');
    expect(first.state.cases[0].asking?.needs.map((n) => n.need)).toEqual([
      '주문번호',
      '주소',
    ]);
    expect(first.state.cases[0].asking?.needs.every((n) => n.offered)).toBe(
      true,
    );

    const second = await turn(env, first.state, message('두 번째 주문이요'));
    expect(second.state.cases[0].values['주문번호']).toMatchObject({
      value: 'A200',
      source: 'api',
    });
    expect(second.outcome).toBe('asking');
    expect(second.state.cases[0].asking?.needs.map((n) => n.need)).toEqual([
      '주소',
    ]);
    // 이미 채운 값은 다음 턴에 목록 고르기를 다시 부르지 않는다.
    const picksBefore = env.ports.llm.callsOf('classify', 'list_pick').length;
    await turn(env, second.state, message('글쎄요'));
    const calls = env.ports.llm.callsOf('classify', 'list_pick');
    const labels = calls
      .slice(picksBefore)
      .flatMap((call) =>
        (call.request as SopClassifyRequest).candidates.map((c) => c.label),
      );
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.some((label) => label.includes('A100'))).toBe(false);
  });

  it('획득 순서에 ask 가 없는 값이 먼저 모자라도 되물을 값만 묻고, 답을 받으면 조회로 채운다', async () => {
    const env = setup((input) => {
      const cancel = (
        input.procedures as { id: string; needs?: object }[]
      ).find((procedure) => procedure.id === 'cancel')!;
      const needs = cancel.needs as Record<string, unknown>;
      editProcedure(input, 'cancel', {
        needs: { 상태: needs['상태'], 주문번호: needs['주문번호'] },
      });
    });
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주문 취소해 주세요'),
    );

    expect(first.outcome).toBe('asking');
    expect(first.state.cases[0].asking).toEqual({
      needs: [{ need: '주문번호' }],
    });

    const second = await turn(env, first.state, message('A100 이에요'));
    expect(second.outcome).toBe('awaiting_confirm');
    expect(second.state.cases[0].values['상태']).toMatchObject({
      value: '결제완료',
      source: 'api',
    });
  });

  it('되물을 값이 없는데 필수 값이 모자라면 validation_failed 로 넘긴다', async () => {
    const env = setup((input) => {
      const cancel = (
        input.procedures as { id: string; needs?: object }[]
      ).find((procedure) => procedure.id === 'cancel')!;
      const needs = cancel.needs as Record<
        string,
        { acquire: unknown[] } & Record<string, unknown>
      >;
      editProcedure(input, 'cancel', {
        needs: {
          ...needs,
          주문번호: { ...needs['주문번호'], acquire: ['extract'] },
        },
      });
    });
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('주문 취소해 주세요'),
    );

    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject({
      reason: 'validation_failed',
      detail: { need: '주문번호', reason: 'no_ask_step' },
    });
  });

  it('묻기 전에 조건을 풀 때 조회 입력이 기다리는 값까지 모아, 조회로만 얻는 값 대신 그 입력을 묻는다', async () => {
    const env = setup((input) => {
      const cancel = (
        input.procedures as { id: string; needs?: object }[]
      ).find((procedure) => procedure.id === 'cancel')!;
      const needs = cancel.needs as Record<string, unknown>;
      editProcedure(input, 'exchange', {
        condition: { '==': [{ var: '상태' }, '결제완료'] },
        unavailable: '결제완료 주문만 교환할 수 있습니다',
        needs: { 상태: needs['상태'], 주문번호: needs['주문번호'] },
      });
      editProcedure(input, 'return', {
        condition: { '==': [{ var: '상태' }, '배송완료'] },
        unavailable: '배송완료 주문만 반품할 수 있습니다',
        needs: { 상태: needs['상태'], 주문번호: needs['주문번호'] },
      });
    });
    env.ports.llm.classifyBy.procedure = () => ({ primary: 'ASK', others: [] });
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환이나 반품 하고 싶어요'),
    );

    expect(first.outcome).toBe('asking');
    expect(first.state.cases[0].asking).toEqual({
      needs: [{ need: '주문번호' }],
    });
    expect(env.ports.tools.callsTo('orders.get')).toHaveLength(0);

    const second = await turn(env, first.state, message('A100 이에요'));
    expect(second.state.cases[0].path.map((step) => step.procedureId)).toEqual([
      'exchange',
    ]);
    expect(second.state.cases[0].values['상태']).toMatchObject({
      value: '결제완료',
      source: 'api',
    });
  });
});

/**
 * 되묻기 직전의 조건 판정. 근거: NERV `CLE-SOP-TURN-CASE` 「되묻기 직전에 조건을 판정한다」.
 * 사유는 고객에게 물어야만 채워지는 값이라, 조건이 거짓이면 사유를 묻지 않고 거절해야 한다.
 */
describe('runTurn — 되묻기 직전에 조건을 판정한다', () => {
  const REASON = {
    사유: {
      type: { kind: 'enum', values: ['변심', '지연'] },
      required: true,
      acquire: ['classify', 'ask'],
    },
  };

  type Edit = NonNullable<Parameters<typeof setup>[0]>;
  type BookInput = Parameters<Edit>[0];

  /** `id` 절차에 되물어야 채워지는 사유를 더한다. `needs` 를 주면 그 절차의 필요 값을 바꾼다. */
  function askReason(
    input: BookInput,
    id: string,
    patch: Record<string, unknown> = {},
  ): void {
    const procedures = input.procedures as { id: string; needs?: object }[];
    const own = procedures.find((procedure) => procedure.id === id)?.needs;
    const { needs = own, ...rest } = patch;
    editProcedure(input, id, {
      ...rest,
      needs: { ...(needs as object | undefined), ...REASON },
    });
  }

  function cancelNeeds(input: BookInput): Record<string, unknown> {
    const procedures = input.procedures as { id: string; needs?: object }[];
    return procedures.find((procedure) => procedure.id === 'cancel')!
      .needs as Record<string, unknown>;
  }

  const askedFields = (result: SopTurnResult) =>
    eventsOf(result, 'acquire')
      .filter((event) => event.data.resolver === 'ask')
      .map((event) => event.data.field);

  const orderStatus = (env: Setup, status: string) => {
    env.ports.tools.handlers['orders.get'] = () => toolOk({ status });
  };

  it('조회로 조건이 거짓이 되면 남은 값을 묻지 않고 같은 턴에 거절한다', async () => {
    const env = setup((input) => askReason(input, 'cancel'));
    orderStatus(env, '배송중');
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );

    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject({
      reason: 'unavailable',
      detail: {
        procedureId: 'cancel',
        reason: 'condition',
        values: { 상태: '배송중' },
      },
    });
    expect(askedFields(result)).toEqual([]);
    expect(result.state.cases[0]).toMatchObject({
      asking: null,
      counters: { reasks: {} },
    });
    expect(eventsOf(result, 'declined').map((event) => event.data)).toEqual([
      expect.objectContaining({ procedureId: 'cancel', alternatives: [] }),
    ]);
    expect(eventsOf(result, 'validation').map((event) => event.data)).toEqual([
      expect.objectContaining({
        layer: 'rule',
        target: 'cancel',
        ok: false,
        reason: 'false',
      }),
    ]);
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
  });

  it('조건이 참이면 남은 값을 묻고, 되묻는 턴에는 조건 판정 이벤트를 남기지 않는다', async () => {
    const env = setup((input) => askReason(input, 'cancel'));
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );

    expect(result.outcome).toBe('asking');
    expect(askedFields(result)).toEqual(['사유']);
    expect(eventsOf(result, 'validation')).toHaveLength(0);
  });

  it('조건이 미확정이면 거절하지 않고 묻는다. 다음 턴에 거짓으로 정해지면 그때 거절한다', async () => {
    const env = setup((input) => askReason(input, 'cancel'));
    orderStatus(env, '배송중');
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주문 취소해 주세요'),
    );
    expect(first.outcome).toBe('asking');
    expect(askedFields(first)).toEqual(['주문번호', '사유']);

    const second = await turn(env, first.state, message('A100 이에요'));
    expect(second.outcome).toBe('handoff');
    expect(second.handoff).toMatchObject({
      reason: 'unavailable',
      detail: { procedureId: 'cancel', reason: 'condition' },
    });
    expect(askedFields(second)).toEqual([]);
    // 지난 턴에 묻던 값이 거절한 요청 건에 남지 않는다.
    expect(second.state.cases[0].asking).toBeNull();
    expect(second.state.cases[0].status).toBe('handed_off');
    // 거절하기 전에 묻던 요청 건을 진행 중으로 되돌린다. 최종 상태에는 드러나지 않아 추적으로 본다.
    expect(
      eventsOf(second, 'case').map((event) => [
        event.data.prev,
        event.data.status,
      ]),
    ).toEqual([
      ['asking', 'active'],
      ['active', 'handed_off'],
    ]);
  });

  it('조회가 선택 값을 주지 않아 조건이 미확정이면 거절하지 않고 남은 값을 묻는다', async () => {
    const env = setup((input) => {
      const needs = cancelNeeds(input);
      askReason(input, 'cancel', {
        needs: {
          ...needs,
          상태: { ...(needs['상태'] as object), required: false },
        },
      });
    });
    env.ports.tools.handlers['orders.get'] = () => toolOk({ status: null });
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );

    expect(result.outcome).toBe('asking');
    expect(askedFields(result)).toEqual(['사유']);
    expect(eventsOf(result, 'declined')).toHaveLength(0);
  });

  it('또 물어야 할 값이 되묻기 한도에 닿았어도 조건이 거짓이면 unavailable 로 넘긴다', async () => {
    const env = setup((input) => askReason(input, 'cancel'));
    env.limits = { maxReasks: 1 };
    orderStatus(env, '배송중');
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주문 취소해 주세요'),
    );
    expect(first.state.cases[0].counters.reasks).toEqual({
      주문번호: 1,
      사유: 1,
    });

    const second = await turn(env, first.state, message('A100 이에요'));
    expect(second.handoff).toMatchObject({ reason: 'unavailable' });
    expect(eventsOf(second, 'limit')).toHaveLength(0);
  });

  it('되물을 수 없는 필수 값이 모자라도 조건이 거짓이면 unavailable 로 넘긴다', async () => {
    const env = setup((input) =>
      editProcedure(input, 'cancel', {
        needs: {
          ...cancelNeeds(input),
          사유: { ...REASON.사유, acquire: ['classify'] },
        },
      }),
    );
    orderStatus(env, '배송중');
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );

    expect(result.handoff).toMatchObject({
      reason: 'unavailable',
      detail: { procedureId: 'cancel', reason: 'condition' },
    });
  });

  /** 교환은 결제완료 · 반품은 배송완료 주문만 받고 둘 다 사유를 묻는다. */
  function changeBook(input: BookInput): void {
    const needs = cancelNeeds(input);
    askReason(input, 'exchange', {
      condition: { '==': [{ var: '상태' }, '결제완료'] },
      unavailable: '결제완료 주문만 교환할 수 있습니다',
      needs,
    });
    askReason(input, 'return', {
      condition: { '==': [{ var: '상태' }, '배송완료'] },
      unavailable: '배송완료 주문만 반품할 수 있습니다',
      needs,
    });
  }

  it('대안이 하나면 그 절차로 들어가 같은 턴에 그 절차의 값을 묻는다', async () => {
    const env = setup(changeBook);
    env.ports.llm.classifyBy.procedure = () => ({
      primary: 'exchange',
      others: [],
    });
    orderStatus(env, '배송완료');
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 교환하고 싶어요'),
    );

    expect(result.outcome).toBe('asking');
    expect(result.state.cases[0].path.map((step) => step.procedureId)).toEqual([
      'exchange',
      'return',
    ]);
    expect(askedFields(result)).toEqual(['사유']);
    expect(eventsOf(result, 'declined').map((event) => event.data)).toEqual([
      expect.objectContaining({
        procedureId: 'exchange',
        alternatives: ['return'],
      }),
    ]);
  });

  it('고객이 선택지에서 직접 고른 절차는 대신하지 않고 남은 대안을 선택지로 낸다', async () => {
    const env = setup((input) => {
      const needs = cancelNeeds(input);
      askReason(input, 'exchange', {
        condition: { '<=': [{ daysSince: { var: '상태' } }, 14] },
        unavailable: '14일이 지나 교환할 수 없습니다',
        needs,
      });
      askReason(input, 'return', { needs });
    });
    env.ports.llm.classifyBy.procedure = () => ({ primary: 'ASK', others: [] });
    orderStatus(env, '2026-11-26');
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 교환이나 반품 하고 싶어요'),
    );
    expect(first.outcome).toBe('awaiting_choice');

    // 선택지를 낸 날은 14일째였고 고른 날은 15일째다.
    env.ports.clock.now = () => new Date('2026-12-11T00:00:00.000Z');
    const second = await turn(env, first.state, {
      kind: 'choice',
      caseId: 'c1',
      procedureId: 'exchange',
    });
    expect(second.outcome).toBe('awaiting_choice');
    expect(second.state.cases[0]).toMatchObject({
      asking: null,
      requested: 'exchange',
      pendingChoice: { options: ['return'], excluded: ['exchange'] },
    });
    expect(askedFields(second)).toEqual([]);
  });

  /** 첫 턴을 돌린 상태에서 런타임을 직접 만들고 `cancel` 절차에 들어간 요청 건을 돌려준다. */
  async function enterCancel(env: Setup) {
    const ctx = testContext();
    const version = (await env.ports.book.latest())!;
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주소 변경해 주세요'),
    );
    const rt = new SopTurnRuntime(
      structuredClone(first.state),
      version,
      ctx,
      env.ports,
      resolveSopRunnerLimits(ctx.limits),
      new SopTraceRecorder(ctx, 2, env.ports.clock, env.ports.trace),
      2,
    );
    const item = rt.state.cases[0];
    rt.enter(item, 'cancel', 'forward');
    const procedure = rt.procedure('cancel')!;
    return {
      rt,
      item,
      procedure,
      needs: procedure.needs,
      condition: procedure.condition,
    };
  }

  const NEVER = { '==': [1, 2] };

  it('조건이 아직 받지 못한 값의 유무를 물으면 거절하지 않고 그 값을 묻는다', async () => {
    const env = setup((input) =>
      askReason(input, 'cancel', { condition: { has: '사유' } }),
    );
    const { rt, item, needs, condition } = await enterCancel(env);

    const result = await acquireNeeds(rt, item, needs, {
      messages: [{ text: 'A100 이에요' }],
      allowAsk: true,
      condition,
    });
    expect(result).toEqual({ kind: 'asking', needs: [{ need: '사유' }] });
  });

  it('acquireNeeds 는 묻지 않는 호출이면 거짓 조건을 보기 전에 못 채운 값을 돌려준다', async () => {
    const env = setup((input) =>
      askReason(input, 'cancel', { condition: NEVER }),
    );
    const { rt, item, needs, condition } = await enterCancel(env);

    const result = await acquireNeeds(rt, item, needs, {
      messages: [{ text: 'A100 이에요' }],
      allowAsk: false,
      condition,
    });
    expect(result).toEqual({ kind: 'missing', need: '사유' });
  });

  it('acquireNeeds 는 조건을 주지 않으면 조건이 거짓인 절차라도 묻는다', async () => {
    const env = setup((input) =>
      askReason(input, 'cancel', { condition: NEVER }),
    );
    const { rt, item, needs } = await enterCancel(env);

    const result = await acquireNeeds(rt, item, needs, {
      messages: [{ text: 'A100 이에요' }],
      allowAsk: true,
    });
    expect(result).toEqual({ kind: 'asking', needs: [{ need: '사유' }] });
  });

  it('acquireNeeds 는 거짓 조건이면 묻던 값을 비우고 condition_false 를 돌려준다', async () => {
    const env = setup((input) =>
      askReason(input, 'cancel', { condition: NEVER }),
    );
    const { rt, item, needs, condition } = await enterCancel(env);
    item.asking = { needs: [{ need: '사유' }] };

    const result = await acquireNeeds(rt, item, needs, {
      messages: [{ text: 'A100 이에요' }],
      allowAsk: true,
      condition,
    });
    expect(result).toEqual({ kind: 'condition_false', referenced: {} });
    expect(item.asking).toBeNull();
  });

  it('action 이 없는 절차도 조건이 거짓이면 남은 값을 묻지 않는다', async () => {
    const env = setup((input) =>
      askReason(input, 'cancel', {
        automation: undefined,
        action: undefined,
        outputs: undefined,
      }),
    );
    orderStatus(env, '배송중');
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );

    expect(result.handoff).toMatchObject({
      reason: 'unavailable',
      detail: { procedureId: 'cancel' },
    });
    expect(askedFields(result)).toEqual([]);
  });

  it('declineBeforeAsking 은 조건이 지금 참이어도 다시 판정하지 않고 거절한다', async () => {
    const env = setup((input) =>
      askReason(input, 'cancel', { condition: { '==': [1, 1] } }),
    );
    const { rt, item, procedure } = await enterCancel(env);

    expect(() => declineBeforeAsking(rt, item, procedure, {})).toThrow(
      expect.objectContaining({ reason: 'unavailable' }),
    );
    expect(
      rt.trace.events.filter((event) => event.type === 'validation'),
    ).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({ ok: false, reason: 'false' }),
      }),
    ]);
  });

  it('거절하는 사이에 날이 바뀌어도 한 번 판정한 결과로 거절한다', async () => {
    const env = setup((input) =>
      askReason(input, 'cancel', {
        condition: { '>=': [{ daysSince: { var: '상태' } }, 10] },
      }),
    );
    env.ports.tools.handlers['orders.get'] = () =>
      toolOk({ status: '2026-12-01' });
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주문 취소해 주세요'),
    );
    expect(first.outcome).toBe('asking');

    // 획득이 끝나 묻던 요청 건을 진행 중으로 되돌리는 때부터 10일째다. 그 앞의 판정은 9일째라 거짓이다.
    // 그 뒤에 조건을 다시 판정하면 참이 되어 거절하지 않는다.
    let acquired = false;
    const emit = env.ports.trace.emit.bind(env.ports.trace);
    env.ports.trace.emit = (event) => {
      if (event.type === 'case' && event.data.status === 'active') {
        acquired = true;
      }
      emit(event);
    };
    env.ports.clock.now = () =>
      new Date(
        acquired ? '2026-12-11T00:00:00.000Z' : '2026-12-10T00:00:00.000Z',
      );

    const second = await turn(env, first.state, message('A100 이에요'));

    expect(acquired).toBe(true);
    expect(second.handoff).toMatchObject({
      reason: 'unavailable',
      detail: { procedureId: 'cancel', reason: 'condition' },
    });
  });
});

describe('runTurn — 확인 카드', () => {
  async function cardTurn(env: Setup) {
    return turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
  }

  it('수정 절차는 조건을 확인한 뒤 확인 카드를 내고 잠금을 건다', async () => {
    const env = setup();
    const result = await cardTurn(env);

    expect(result.outcome).toBe('awaiting_confirm');
    expect(result.state.pendingInput).toBe('confirmation');
    expect(result.reply.cards).toEqual([
      expect.objectContaining({
        caseId: 'c1',
        actionId: 'a1',
        version: 1,
        procedureId: 'cancel',
        procedureLabel: '주문 취소',
        toolContractId: 'orders.cancel',
        effect: 'update',
        level: 'confirm',
        raisedBy: null,
        summary: '[card_summary]',
        summaryMissing: false,
        lines: ['orderNo: A100'],
      }),
    ]);
    expect(result.state.locks).toEqual([
      { classId: 'Order', value: 'A100', caseId: 'c1' },
    ]);
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(result.state.cases[0].values['상태']).toEqual({
      value: '결제완료',
      source: 'api',
      readFromResponse: true,
    });
  });

  it('확정하면 보류 action 그대로 실행 키와 대상 키를 넣어 부르고 다음 절차로 이어 간다', async () => {
    const env = setup();
    const first = await cardTurn(env);
    const second = await turn(env, first.state, confirm(first));

    expect(second.outcome).toBe('completed');
    const [call] = env.ports.tools.callsTo('orders.cancel');
    expect(call.actionKey).toEqual({
      executionId: 'ex-1',
      nodeId: 'node-1',
      caseId: 'c1',
      pendingActionId: 'a1',
    });
    expect(call.targetKey).toEqual(['A100']);
    // 상태 조회가 성공해 고객이 준 주문번호의 출처가 api 로 올랐다.
    expect(call.args).toEqual({ orderNo: { value: 'A100', source: 'api' } });
    const [item] = second.state.cases;
    expect(item.path.map((step) => [step.procedureId, step.kind])).toEqual([
      ['cancel', 'entry'],
      ['followup', 'forward'],
    ]);
    expect(item.values['취소결과']).toEqual({
      value: '취소 접수',
      source: 'previous-output',
    });
    expect(item.actions).toEqual([
      expect.objectContaining({
        procedureId: 'cancel',
        ok: true,
        pendingActionId: 'a1',
        outputNames: ['취소결과'],
      }),
    ]);
    expect(second.state.locks).toEqual([]);
    expect(second.state.history[2]).toEqual({
      role: 'customer',
      text: '확인 카드: 확정',
      input: 'confirmation',
    });
  });

  it('실행 기록은 tool_call 추적 이벤트를 가리키는 호출 순번과 API 이름 · 모의 여부를 남긴다', async () => {
    const env = setup((input) => {
      const tools = input.tools as Record<string, unknown>[];
      const tool = tools.find((item) => item.id === 'orders.cancel')!;
      tool.binding = {
        service: 'cafe24',
        operation: 'orders_cancel',
        params: { order_id: '$input.orderNo' },
        output: { result: 'cancel.result' },
      };
    });
    const first = await cardTurn(env);
    expect(first.state.cases[0].pendingAction).toMatchObject({
      api: 'cafe24 orders_cancel',
    });

    const second = await turn(env, first.state, confirm(first));

    const [record] = second.state.cases[0].actions;
    expect(record).toMatchObject({
      toolContractId: 'orders.cancel',
      api: 'cafe24 orders_cancel',
      mocked: false,
      turn: 2,
    });
    const event = eventsOf(second, 'tool_call').find(
      (item) => item.data.contractId === 'orders.cancel',
    )!;
    expect(record.callSeq).toEqual(expect.any(Number));
    expect(
      sopToolCallId(event.nodeExecutionId, record.turn, record.callSeq!),
    ).toBe(event.data.callId);
  });

  it('카드 키가 다르면 실행하지 않고 지금 카드를 다시 보여 준다', async () => {
    const env = setup();
    const first = await cardTurn(env);
    const stale = {
      ...(confirm(first) as object),
      actionId: 'a9',
    } as SopTurnInput;
    const second = await turn(env, first.state, stale);

    expect(second.outcome).toBe('awaiting_confirm');
    expect(second.reply.cards[0].actionId).toBe('a1');
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(eventsOf(second, 'confirm')[0].data).toMatchObject({
      state: 'stale',
    });
  });

  it('글은 확정이 아니다. 카드를 그대로 둔다', async () => {
    const env = setup();
    const first = await cardTurn(env);
    const second = await turn(env, first.state, message('네 취소해 주세요'));

    expect(second.outcome).toBe('awaiting_confirm');
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(second.state.cases).toHaveLength(1);
  });

  it('취소하면 요청 건을 cancelled 로 끝내고 잠금을 푼다', async () => {
    const env = setup();
    const first = await cardTurn(env);
    const second = await turn(env, first.state, confirm(first, 'cancel'));

    expect(second.outcome).toBe('completed');
    expect(second.state.cases[0].status).toBe('cancelled');
    expect(second.state.locks).toEqual([]);
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
  });

  it('수정하면 고친 값을 고객 값으로 넣고 새 카드를 낸다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주소 변경, 서울로 바꿔 주세요'),
    );
    expect(first.reply.cards[0].lines).toEqual([
      'orderNo: A100',
      'address: 서울',
    ]);

    const second = await turn(
      env,
      first.state,
      confirm(first, 'modify', { address: '부산' }),
    );
    expect(second.outcome).toBe('awaiting_confirm');
    expect(second.reply.cards[0]).toMatchObject({
      actionId: 'a2',
      lines: ['orderNo: A100', 'address: 부산'],
    });
    expect(second.state.cases[0].values['주소']).toEqual({
      value: '부산',
      source: 'user',
    });
    expect(env.ports.tools.callsTo('orders.address')).toHaveLength(0);
  });

  it.each(['api', 'previous-output'] as const)(
    '수정 응답이 %s 출처 값(editable:false)을 덮어쓰지 않고 고객이 고칠 수 있는 값만 바꾼다',
    async (lockedSource) => {
      const env = setup();
      const first = await turn(
        env,
        createInitialSopRunnerState(),
        message('A100 주소 변경, 서울로 바꿔 주세요'),
      );
      const state = structuredClone(first.state);
      state.cases[0].values['주문번호'] = {
        value: 'A100',
        source: lockedSource,
      };
      expect(state.cases[0].values['주소']?.source).toBe('user');

      const second = await turn(
        env,
        state,
        confirm(first, 'modify', { orderNo: 'A999', address: '부산' }),
      );

      expect(second.state.cases[0].values['주문번호']).toEqual({
        value: 'A100',
        source: lockedSource,
      });
      expect(second.state.cases[0].values['주소']).toEqual({
        value: '부산',
        source: 'user',
      });
      // 덮지 않은 값은 연 메시지에서 다시 읽는 것도 막지 않는다. 고친 값만 남는다.
      expect(second.state.cases[0].origin.discarded).toEqual(['주소']);
    },
  );

  it('카드 요약 호출이 실패해도 턴을 끝내지 않고 요약 없는 카드를 만든다', async () => {
    const env = setup();
    env.ports.llm.failOn = {
      op: 'compose',
      purpose: 'card_summary',
      kind: 'timeout',
    };
    const result = await cardTurn(env);

    expect(result.outcome).toBe('awaiting_confirm');
    expect(result.reply.cards[0]).toMatchObject({
      summary: null,
      summaryMissing: true,
    });
  });

  it('승인 수준이면 의도 부합을 판정해 보류 action 과 함께 approval_required 로 넘긴다', async () => {
    const env = setup((input) =>
      editProcedure(input, 'cancel', {
        escalateTo: {
          level: 'approve',
          when: { '==': [{ var: '상태' }, '결제완료'] },
          reason: '결제 취소는 승인 필요',
        },
      }),
    );
    const first = await cardTurn(env);
    expect(first.reply.cards[0]).toMatchObject({
      level: 'approve',
      raisedBy: '결제 취소는 승인 필요',
    });

    const second = await turn(env, first.state, confirm(first));
    expect(second.outcome).toBe('handoff');
    expect(second.handoff).toMatchObject({
      reason: 'approval_required',
      caseId: 'c1',
      pendingAction: {
        id: 'a1',
        level: 'approve',
        checks: [{ kind: 'intent', target: 'cancel', verdict: 'true' }],
      },
      values: { 주문번호: { value: 'A100', source: 'api' } },
    });
    expect(second.reply.cards).toEqual([]);
    expect(second.state.locks).toEqual([]);
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(env.ports.llm.callsOf('judge', 'intent')).toHaveLength(1);
  });
});

describe('runTurn — 실행 결과의 에러 반응', () => {
  it('조건이 거짓으로 판정되고 대안이 없으면 unavailable 로 넘긴다', async () => {
    const env = setup();
    env.ports.tools.handlers['orders.get'] = () => toolOk({ status: '배송중' });
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );

    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject({
      reason: 'unavailable',
      caseId: 'c1',
      detail: {
        procedureId: 'cancel',
        reason: 'condition',
        values: { 상태: '배송중' },
      },
    });
    expect(replyMaterials(env).handoff).toEqual({ reason: 'unavailable' });
    expect(eventsOf(result, 'declined')[0].data).toMatchObject({
      procedureId: 'cancel',
      alternatives: [],
    });
  });

  it('rejected 면 onBusiness 절차로 옮긴다', async () => {
    const env = setup((input) =>
      editProcedure(input, 'cancel', { failure: { onBusiness: 'followup' } }),
    );
    env.ports.tools.handlers['orders.cancel'] = () =>
      toolFail('rejected', 'ALREADY_SHIPPED');
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    const second = await turn(env, first.state, confirm(first));

    expect(second.outcome).toBe('completed');
    const [item] = second.state.cases;
    expect(item.path.map((step) => [step.procedureId, step.kind])).toEqual([
      ['cancel', 'entry'],
      ['followup', 'forward'],
    ]);
    expect(item.actions[0]).toMatchObject({
      ok: false,
      errorClass: 'rejected',
      code: 'ALREADY_SHIPPED',
    });
    expect(second.state.locks).toEqual([]);
  });

  it('rejected 인데 onBusiness 가 없으면 에러 분류와 코드만 담아 unavailable 로 넘긴다', async () => {
    const env = setup();
    env.ports.tools.handlers['orders.cancel'] = () =>
      toolFail('rejected', 'ALREADY_SHIPPED', { sourceCode: 'E409' });
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    const second = await turn(env, first.state, confirm(first));

    expect(second.handoff).toMatchObject({
      reason: 'unavailable',
      detail: {
        contractId: 'orders.cancel',
        errorClass: 'rejected',
        code: 'ALREADY_SHIPPED',
        sourceCode: 'E409',
      },
    });
    expect(JSON.stringify(second.handoff)).not.toContain('raw provider text');
  });

  it('unavailable 은 같은 키로 failure.retries 번 다시 부르고, 다 쓰면 tool_failed 로 넘긴다', async () => {
    const env = setup((input) =>
      editProcedure(input, 'status', { failure: { retries: 1 } }),
    );
    env.ports.tools.handlers['orders.get'] = (_call, attempt) =>
      attempt === 1
        ? toolFail('unavailable', 'UPSTREAM_DOWN', { retryAfterMs: 0 })
        : toolOk({ status: '배송중' });
    const ok = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );

    expect(ok.outcome).toBe('completed');
    expect(env.ports.tools.callsTo('orders.get')).toHaveLength(2);
    expect(eventsOf(ok, 'transition').map((event) => event.data.kind)).toEqual([
      'entry',
      'retry',
    ]);
    expect(
      eventsOf(ok, 'tool_call').map((event) => event.data.attempt),
    ).toEqual([1, 2]);

    const failing = setup();
    failing.ports.tools.handlers['orders.get'] = () =>
      toolFail('unavailable', 'UPSTREAM_DOWN');
    const failed = await turn(
      failing,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );
    expect(failed.handoff).toMatchObject({
      reason: 'tool_failed',
      detail: { errorClass: 'unavailable', code: 'UPSTREAM_DOWN' },
    });
  });

  it('unknown_outcome 이면 결과 확인 조회가 성공을 보일 때만 이어 간다', async () => {
    const env = setup();
    let status = '결제완료';
    env.ports.tools.handlers['orders.get'] = () => toolOk({ status });
    env.ports.tools.handlers['orders.cancel'] = () => {
      status = '취소';
      return toolFail('unknown_outcome', 'TIMEOUT_AFTER_SEND');
    };
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    const second = await turn(env, first.state, confirm(first));

    expect(second.outcome).toBe('completed');
    const checks = env.ports.tools.callsTo('orders.get');
    expect(checks).toHaveLength(2);
    expect(checks[1].actionKey).toBeUndefined();
    const [item] = second.state.cases;
    expect(item.values['취소상태']).toEqual({
      value: '취소',
      source: 'previous-output',
    });
    expect(item.actions[item.actions.length - 1]).toMatchObject({
      ok: true,
      confirmedByOutcomeCheck: true,
    });
  });

  it('unknown_outcome 인데 결과 확인 조회가 성공을 보이지 않으면 tool_failed 로 넘긴다', async () => {
    const env = setup();
    env.ports.tools.handlers['orders.cancel'] = () =>
      toolFail('unknown_outcome', 'TIMEOUT_AFTER_SEND');
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    const second = await turn(env, first.state, confirm(first));

    expect(second.handoff).toMatchObject({
      reason: 'tool_failed',
      detail: { errorClass: 'unknown_outcome' },
    });
  });
});

describe('runTurn — 서버 설정 한도', () => {
  it('대화 기록은 historyMessages 개만 남긴다', async () => {
    const env = setup();
    env.limits = { historyMessages: 3 };
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주문 조회해 주세요'),
    );
    expect(first.state.history).toHaveLength(2);
    const second = await turn(env, first.state, message('A100 이에요'));
    expect(second.state.history).toHaveLength(3);
    expect(second.state.history.slice(1)[0]).toMatchObject({
      role: 'customer',
      text: 'A100 이에요',
    });
  });

  it.each([
    [1, []],
    [2, ['status']],
  ])(
    '개념에서 두 걸음 떨어진 절차는 relationMaxHops 가 %i 이면 %j 만 찾는다',
    async (relationMaxHops, procedures) => {
      const env = setup((input) => {
        const ontology = input.ontology!;
        ontology.classes = ontology.classes!.map((item) =>
          item.id === 'Inquiry' ? { ...item, parent: 'Topic' } : item,
        );
        ontology.classes.push({ id: 'Topic' });
        ontology.edges = [{ from: 'Topic', name: 'handled-by', to: 'status' }];
      });
      env.limits = { relationMaxHops };
      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message('A100 주문 조회해 주세요'),
      );
      expect(
        result.state.cases.flatMap((item) =>
          item.path.map((step) => step.procedureId),
        ),
      ).toEqual(procedures);
    },
  );
});

describe('runTurn — 요청 건 여럿', () => {
  it('한 메시지의 두 요청을 만든 순서대로 처리하고, 활성 한도에 걸린 요청 건은 자리가 나면 원 메시지로 이어 간다', async () => {
    const env = setup();
    env.limits = { maxActiveCases: 1 };
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회하고 주소 변경도 하고 싶어요'),
    );

    expect(
      result.state.cases.map((item) => [item.id, item.concept, item.status]),
    ).toEqual([
      ['c1', 'inq.status', 'done'],
      ['c2', 'inq.address', 'asking'],
    ]);
    expect(result.outcome).toBe('asking');
    expect(result.state.cases[1].values['주문번호']).toMatchObject({
      value: 'A100',
    });
    const promoted = eventsOf(result, 'case').find(
      (event) => event.caseId === 'c2' && event.data.prev === 'pending',
    );
    expect(promoted?.data).toMatchObject({
      status: 'active',
      waited: { turns: 0, reason: 'active_limit' },
    });
  });

  it('같은 주문을 다른 요청 건이 잠갔으면 기다리고, 잠금이 풀린 턴에 이어 간다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    const second = await turn(
      env,
      first.state,
      message('A100 주소 변경해 주세요 서울'),
    );

    expect(second.outcome).toBe('awaiting_confirm');
    expect(second.state.cases[1]).toMatchObject({
      id: 'c2',
      status: 'blocked_on_lock',
      waitingLock: { classId: 'Order', value: 'A100' },
    });
    expect(eventsOf(second, 'lock').map((event) => event.data.op)).toEqual([
      'wait',
    ]);

    const third = await turn(env, second.state, confirm(first));
    expect(third.state.cases.map((item) => item.status)).toEqual([
      'done',
      'awaiting_confirm',
    ]);
    expect(third.reply.cards[0]).toMatchObject({
      caseId: 'c2',
      actionId: 'a1',
    });
    expect(third.state.locks).toEqual([
      { classId: 'Order', value: 'A100', caseId: 'c2' },
    ]);
    expect(
      eventsOf(third, 'lock').map((event) => [event.caseId, event.data.op]),
    ).toEqual([
      ['c1', 'release'],
      ['c2', 'acquire'],
    ]);
  });

  it('상담원을 찾으면 customer_request 로 넘긴다', async () => {
    const env = setup();
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('상담원 연결해 주세요'),
    );

    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject({
      reason: 'customer_request',
      caseId: 'c1',
    });
  });

  it('진행 중인 요청 건이 없을 때 끝내겠다고 하면 user_ended 다', async () => {
    const env = setup();
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('이제 그만할게요'),
    );

    expect(result.outcome).toBe('user_ended');
    expect(result.state.cases).toEqual([]);
    expect(replyMaterials(env).ended).toBe(true);
    const concept = env.ports.llm.callsOf('classify', 'concept')[0]
      .request as SopClassifyRequest;
    expect(concept.candidates.map((candidate) => candidate.id)).toContain(
      'END',
    );
  });

  it('진행 중인 요청 건이 있으면 대화 끝내기를 후보로 넣지 않는다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주문 조회해 주세요'),
    );
    await turn(env, first.state, message('그만할게요'));

    const concept = env.ports.llm.callsOf('classify', 'concept')[1]
      .request as SopClassifyRequest;
    expect(concept.candidates.map((candidate) => candidate.id)).not.toContain(
      'END',
    );
  });
});

describe('runTurn — 선택지', () => {
  it('방법이 여럿이면 선택지를 내고 고른 절차로 들어간다', async () => {
    const env = setup();
    env.ports.llm.classifyBy.procedure = () => ({ primary: 'ASK', others: [] });
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환이나 반품 하고 싶어요'),
    );

    expect(first.outcome).toBe('awaiting_choice');
    expect(first.state.pendingInput).toBe('choice');
    expect(first.reply.choices).toEqual([
      {
        caseId: 'c1',
        options: [
          { procedureId: 'exchange', label: '교환' },
          { procedureId: 'return', label: '반품' },
        ],
      },
    ]);
    expect(eventsOf(first, 'candidates').pop()?.data).toMatchObject({
      method: 'ask_user',
    });

    const second = await turn(env, first.state, {
      kind: 'choice',
      caseId: 'c1',
      procedureId: 'return',
    });
    expect(second.outcome).toBe('completed');
    expect(second.state.cases[0]).toMatchObject({
      procedureId: 'return',
      requested: 'return',
    });
    expect(second.state.history[2]).toEqual({
      role: 'customer',
      text: '선택: 반품',
      input: 'choice',
    });
  });

  it('보여 주지 않은 선택지는 받지 않는다', async () => {
    const env = setup();
    env.ports.llm.classifyBy.procedure = () => ({ primary: 'ASK', others: [] });
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환이나 반품 하고 싶어요'),
    );
    const second = await turn(env, first.state, {
      kind: 'choice',
      caseId: 'c1',
      procedureId: 'cancel',
    });

    expect(second.outcome).toBe('awaiting_choice');
    expect(second.state.cases[0].procedureId).toBeNull();
  });

  it('글로 답하면 선택지 맥락을 넣어 분류하고, 기다리던 요청 건의 개념은 새 요청 건으로 열지 않는다', async () => {
    const env = setup();
    env.ports.llm.classifyBy.procedure = () => ({ primary: 'ASK', others: [] });
    env.ports.llm.classifyBy.choice_answer = () => ({
      primary: 'return',
      others: [],
    });
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환이나 반품 하고 싶어요'),
    );
    const second = await turn(env, first.state, message('반품으로 할게요'));

    expect(second.outcome).toBe('completed');
    expect(second.state.cases).toHaveLength(1);
    const concept = env.ports.llm.callsOf('classify', 'concept')[1]
      .request as SopClassifyRequest;
    expect(concept.choiceContext).toEqual({
      offered: ['exchange', 'return'],
      excluded: [],
    });
    expect(eventsOf(second, 'concept')[0].data).toMatchObject({
      suppressed: ['inq.change'],
    });
  });
});

describe('runTurn — 승인 버전 이행', () => {
  it('확인 카드가 남은 채 버전이 바뀌면 새 버전으로 카드를 다시 만들고 옛 카드 응답은 쓰지 않는다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    env.ports.book.add(runnerBook(), 2);
    const second = await turn(env, first.state, confirm(first));

    expect(second.outcome).toBe('awaiting_confirm');
    expect(second.reply.cards[0]).toMatchObject({ actionId: 'a2', version: 2 });
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
    expect(eventsOf(second, 'version')[0].data).toEqual({
      from: 1,
      to: 2,
      cases: [{ caseId: 'c1', rules: ['recompute_card'] }],
    });
    expect(second.state.lastVersion).toBe(2);
  });

  it('버전이 바뀐 턴에 옛 카드로 응답하면 confirm stale 을 남기고 카드의 절차를 싣는다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    env.ports.book.add(runnerBook(), 2);
    const second = await turn(env, first.state, confirm(first));

    expect(eventsOf(second, 'confirm')[0].data).toEqual({
      procedureId: 'cancel',
      actionId: first.reply.cards[0].actionId,
      version: first.reply.cards[0].version,
      state: 'stale',
    });
  });

  it('버전이 바뀐 턴에 선택지로 응답하면 choice unmatched 를 남긴다', async () => {
    const env = setup();
    env.ports.llm.classifyBy.procedure = () => ({ primary: 'ASK', others: [] });
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환이나 반품 하고 싶어요'),
    );
    env.ports.book.add(runnerBook(), 2);
    const second = await turn(env, first.state, {
      kind: 'choice',
      caseId: 'c1',
      procedureId: 'return',
    });

    expect(eventsOf(second, 'choice')[0].data).toEqual({
      procedureId: 'return',
      via: 'choice',
      state: 'unmatched',
    });
  });

  it('선택지를 기다리지 않는 요청 건에 선택지로 응답하면 choice unmatched 를 남긴다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    const second = await turn(env, first.state, {
      kind: 'choice',
      caseId: 'c1',
      procedureId: 'return',
    });

    expect(eventsOf(second, 'choice')[0].data).toEqual({
      state: 'unmatched',
      procedureId: 'return',
      via: 'choice',
    });
  });

  it('지금 절차가 새 버전에 없으면 다시 고른다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주문 조회해 주세요'),
    );
    env.ports.book.add(
      runnerBook((input) => {
        const procedures = input.procedures as { id: string }[];
        const index = procedures.findIndex((item) => item.id === 'status');
        procedures[index] = { ...procedures[index], id: 'status2' };
        input.ontology!.edges = input.ontology!.edges!.map((edge) =>
          edge.to === 'status' ? { ...edge, to: 'status2' } : edge,
        );
      }),
      2,
    );
    const second = await turn(env, first.state, message('A100 입니다'));

    expect(eventsOf(second, 'version')[0].data).toMatchObject({
      cases: [{ caseId: 'c1', rules: ['reselect'] }],
    });
    expect(second.state.cases[0]).toMatchObject({
      procedureId: 'status2',
      status: 'done',
    });
    expect(eventsOf(second, 'transition')[0].data).toMatchObject({
      counted: false,
    });
  });

  it('쓸 수 있는 승인 버전이 없으면 턴을 돌리지 않는다', async () => {
    const env = setup();
    env.ports.book.latestVersion = null;
    await expect(
      turn(env, createInitialSopRunnerState(), message('주문 조회')),
    ).rejects.toBeInstanceOf(SopNoApprovedVersionError);
    expect(env.ports.llm.calls).toEqual([]);
  });
});

describe('runTurn — 응답 작성에서 LLM 호출 한도에 닿은 턴', () => {
  const LIMITS = [
    ['턴당', 'maxLlmCallsPerTurn', 'llm_calls_per_turn'],
    ['세션', 'maxLlmCallsPerSession', 'llm_calls_per_session'],
  ] as const;
  type LlmLimit = (typeof LIMITS)[number][1];

  /** 한도 없이 돌려 응답 작성 앞의 LLM 호출 수를 센다. 응답 작성이 마지막 호출이어야 한다. */
  async function callsBeforeReply(
    text: string,
    edit?: Parameters<typeof runnerBook>[0],
  ): Promise<number> {
    const env = setup(edit);
    await turn(env, createInitialSopRunnerState(), message(text));
    const { calls } = env.ports.llm;
    expect(env.ports.llm.callsOf('compose', 'reply')).toHaveLength(1);
    expect(calls[calls.length - 1]).toMatchObject({
      op: 'compose',
      purpose: 'reply',
    });
    return calls.length - 1;
  }

  /** 처리는 한도 안에서 끝나고 응답 작성 호출에서 한도에 닿게 한다. */
  async function turnHittingReplyLimit(text: string, limit: LlmLimit) {
    const before = await callsBeforeReply(text);
    const env = setup();
    env.limits = { [limit]: before };
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message(text),
    );
    expect(env.ports.llm.calls).toHaveLength(before);
    expect(env.ports.llm.callsOf('compose', 'reply')).toEqual([]);
    return result;
  }

  it.each(LIMITS)(
    '%s 한도에 걸릴 턴에서는 지식 저장소를 찾지 않는다',
    async (_label, limit, counter) => {
      const text = 'A100 주문 조회해 주세요';
      const env = setup(searchInKnowledgeBase);
      env.limits = {
        [limit]: await callsBeforeReply(text, searchInKnowledgeBase),
      };
      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message(text),
      );

      expect(result.reply.text).toBe(SOP_SESSION_LIMIT_TEXT);
      expect(env.ports.tools.callsTo('orders.get')).toHaveLength(1);
      expect(env.ports.tools.callsTo('kb.search')).toEqual([]);
      expect(eventsOf(result, 'knowledge')).toEqual([]);
      expect(eventsOf(result, 'limit').map((event) => event.data)).toEqual([
        expect.objectContaining({ counter }),
      ]);
    },
  );

  it.each(LIMITS)(
    '%s 한도에 걸릴 턴에서도 절차집 안의 안내 문서는 전처럼 찾는다',
    async (_label, limit) => {
      const text = 'A100 주문 조회해 주세요';
      const env = setup();
      env.limits = { [limit]: await callsBeforeReply(text) };
      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message(text),
      );

      expect(env.ports.tools.callsTo('kb.search')).toHaveLength(1);
      expect(eventsOf(result, 'knowledge')).toHaveLength(1);
    },
  );

  const expectNoPrompts = (result: SopTurnResult) => {
    expect(result.reply.cards).toEqual([]);
    expect(result.reply.choices).toEqual([]);
    expect(result.reply.asking).toEqual([]);
    expect(result.state.pendingInput).toBeNull();
  };

  it.each(LIMITS)(
    '%s 한도에 닿아도 다른 사유로 정한 넘김은 사유와 넘김 결과를 바꾸지 않는다',
    async (_label, limit, counter) => {
      const result = await turnHittingReplyLimit('상담원 연결해 주세요', limit);

      expect(result.outcome).toBe('handoff');
      expect(result.handoff).toMatchObject({
        reason: 'customer_request',
        caseId: 'c1',
      });
      expect(result.state.cases.map((item) => item.id)).toEqual(['c1']);
      expect(result.state.cases[0].handoff?.reason).toBe('customer_request');
      expect(result.reply.text).toBe(SOP_LIMIT_HANDOFF_TEXT);
      expectNoPrompts(result);
      expect(eventsOf(result, 'handoff')).toHaveLength(1);
      expect(eventsOf(result, 'limit').map((event) => event.data)).toEqual([
        expect.objectContaining({ counter }),
      ]);
    },
  );

  it.each(LIMITS)(
    '%s 한도에 닿아도 모두 끝남은 그대로 두고 세션 한도의 고정 안내로 답한다',
    async (_label, limit, counter) => {
      const result = await turnHittingReplyLimit(
        'A100 주문 조회해 주세요',
        limit,
      );

      expect(result.outcome).toBe('completed');
      expect(result.handoff).toBeNull();
      expect(result.state.cases.map((item) => item.status)).toEqual(['done']);
      expect(result.reply.text).toBe(SOP_SESSION_LIMIT_TEXT);
      expectNoPrompts(result);
      expect(eventsOf(result, 'handoff')).toEqual([]);
      expect(eventsOf(result, 'limit').map((event) => event.data)).toEqual([
        expect.objectContaining({ counter }),
      ]);
    },
  );

  it.each(LIMITS)(
    '%s 한도에 닿아도 user_ended 는 그대로 두고 세션 한도의 고정 안내로 답한다',
    async (_label, limit, counter) => {
      const result = await turnHittingReplyLimit('이제 그만할게요', limit);

      expect(result.outcome).toBe('user_ended');
      expect(result.handoff).toBeNull();
      expect(result.state.cases).toEqual([]);
      expect(result.reply.text).toBe(SOP_SESSION_LIMIT_TEXT);
      expectNoPrompts(result);
      expect(eventsOf(result, 'limit').map((event) => event.data)).toEqual([
        expect.objectContaining({ counter }),
      ]);
    },
  );

  it('추가 질문 턴이 턴당 한도에 닿으면 limit 으로 넘긴다', async () => {
    const result = await turnHittingReplyLimit(
      '주문 조회해 주세요',
      'maxLlmCallsPerTurn',
    );

    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject({
      reason: 'limit',
      caseId: 'c1',
      detail: { limit: 'maxLlmCallsPerTurn' },
    });
    expect(result.reply.text).toBe(SOP_LIMIT_HANDOFF_TEXT);
    expectNoPrompts(result);
  });

  it('추가 질문 턴이 세션 한도에 닿으면 max_turns 로 끝낸다', async () => {
    const result = await turnHittingReplyLimit(
      '주문 조회해 주세요',
      'maxLlmCallsPerSession',
    );

    expect(result.outcome).toBe('max_turns');
    expect(result.handoff).toBeNull();
    expect(result.reply.text).toBe(SOP_SESSION_LIMIT_TEXT);
    expectNoPrompts(result);
  });
});

describe('runTurn — 제공자 에러와 한도', () => {
  it('제공자 에러가 남으면 턴 전 상태를 그대로 두고 분류별 고정 안내로 error 를 낸다', async () => {
    const env = setup();
    env.ports.llm.failOn = {
      op: 'compose',
      purpose: 'reply',
      kind: 'rate_limit',
    };
    const before = createInitialSopRunnerState();
    const result = await turn(env, before, message('A100 주문 조회해 주세요'));

    expect(result.outcome).toBe('error');
    expect(result.state).toBe(before);
    expect(before).toEqual(createInitialSopRunnerState());
    expect(result.error).toEqual({ kind: 'rate_limit' });
    expect(result.reply.text).toBe(SOP_PROVIDER_ERROR_TEXT.rate_limit);
    expect(result.reply.text).not.toContain('secret-detail');
    expect(eventsOf(result, 'error')[0].data).toMatchObject({
      scope: 'llm',
      kind: 'rate_limit',
    });
  });

  it('턴당 LLM 호출 한도에 닿으면 LLM 없이 고정 안내로 limit 넘김을 낸다', async () => {
    const env = setup();
    env.limits = { maxLlmCallsPerTurn: 1 };
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject({
      reason: 'limit',
      caseId: 'c1',
      detail: { limit: 'maxLlmCallsPerTurn' },
    });
    expect(result.reply.text).toBe(SOP_LIMIT_HANDOFF_TEXT);
    expect(env.ports.llm.calls).toHaveLength(1);
  });

  it('처리 중 턴당 한도로 넘기면 응답 작성 LLM 을 부르지 않고 넘김 이벤트는 한 번이다', async () => {
    const env = setup();
    env.limits = { maxLlmCallsPerTurn: 1 };
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject({ reason: 'limit' });
    expect(result.reply.text).toBe(SOP_LIMIT_HANDOFF_TEXT);
    expect(env.ports.llm.callsOf('compose', 'reply')).toEqual([]);
    expect(eventsOf(result, 'handoff')).toHaveLength(1);
    expect(eventsOf(result, 'unmatched')).toEqual([]);
  });

  it('세션 LLM 호출 한도에 닿으면 max_turns 로 끝낸다', async () => {
    const env = setup();
    env.limits = { maxLlmCallsPerSession: 1 };
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    expect(result.outcome).toBe('max_turns');
    expect(result.reply.text).toBe(SOP_SESSION_LIMIT_TEXT);
    expect(result.state.counters.sessionLlmCalls).toBe(1);
    expect(result.state.pendingInput).toBeNull();
  });

  it('최대 턴에 닿은 턴이 넘김도 모두 끝남도 아니면 max_turns 다', async () => {
    const env = setup();
    env.limits = { maxTurns: 2 };
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주문 조회해 주세요'),
    );
    expect(first.outcome).toBe('asking');
    const second = await turn(env, first.state, message('잘 모르겠어요'));

    expect(second.outcome).toBe('max_turns');
    expect(second.reply.asking).toEqual([]);
  });

  it('최대 턴 0 은 한도가 없다', async () => {
    const env = setup();
    env.limits = { maxTurns: 0 };
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('주문 조회해 주세요'),
    );
    const second = await turn(env, first.state, message('잘 모르겠어요'));

    expect(second.outcome).toBe('asking');
    expect(eventsOf(second, 'limit')).toEqual([]);
  });

  it('턴당 이동 한도에 닿으면 limit 로 넘긴다', async () => {
    const env = setup((input) =>
      editProcedure(input, 'status', { failure: { retries: 5 } }),
    );
    env.limits = { maxTransitionsPerTurn: 2 };
    env.ports.tools.handlers['orders.get'] = () =>
      toolFail('unavailable', 'DOWN');
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );

    expect(result.handoff).toMatchObject({
      reason: 'limit',
      detail: { limit: 'maxTransitionsPerTurn' },
    });
    expect(env.ports.tools.callsTo('orders.get')).toHaveLength(3);
  });

  it('취소 신호가 중단됐으면 새 호출을 시작하지 않고 멈춘다', async () => {
    const env = setup();
    const controller = new AbortController();
    controller.abort();
    env.signal = controller.signal;

    await expect(
      turn(env, createInitialSopRunnerState(), message('A100 주문 조회')),
    ).rejects.toBeInstanceOf(SopTurnAbortedError);
    expect(env.ports.llm.calls).toEqual([]);
    expect(env.ports.tools.calls).toEqual([]);
  });
});

describe('runTurn — 재개 상태', () => {
  it('돌려준 상태는 허용 목록 밖의 값을 싣지 않는다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    const second = await turn(
      env,
      first.state,
      message('A100 주문 조회해 주세요'),
    );

    for (const result of [first, second]) {
      const json = JSON.parse(JSON.stringify(result.state)) as unknown;
      expect(readSopRunnerState(json)).toEqual(json);
      expect(serializeSopRunnerState(result.state)).toEqual(json);
      const text = JSON.stringify(result.state);
      for (const forbidden of [
        TEST_MEMBER_ID,
        'ws-1',
        'nx-1',
        'ex-1',
        'wf-1',
        'book-1',
      ]) {
        expect(text).not.toContain(forbidden);
      }
    }
  });
});

describe('runTurn — 임베딩으로 추리기', () => {
  const embeddings = {
    configId: 'cfg-1',
    model: 'embed-test',
    concepts: {
      'inq.status': [0, 1],
      'inq.cancel': [0, 1],
      'inq.address': [0, 1],
      'inq.change': [1, 0],
    },
    entryProcedures: {
      status: [0, 1],
      cancel: [0, 1],
      address: [0, 1],
      exchange: [1, 0],
      return: [0, 1],
    },
  };

  function embedSetup(
    stored: SopBookEmbeddings | null,
    candidateClassifyLimit = 1,
  ): Setup {
    const env = setup();
    env.limits = { candidateClassifyLimit };
    env.ports.book.add(runnerBook(), 1, stored);
    return env;
  }

  it('후보가 한도를 넘으면 메시지 임베딩으로 개념과 진입 절차를 추려 고른다', async () => {
    const env = embedSetup(embeddings);
    env.ports.embedding.result = { ok: true, vector: [1, 0] };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환하고 싶어요'),
    );

    expect(result.outcome).toBe('completed');
    expect(eventsOf(result, 'concept')[0].data).toMatchObject({
      shortlist: ['inq.change'],
      narrowed: { from: 4, to: 1 },
    });
    // 교환 · 반품 두 진입 절차 가운데 벡터가 가까운 교환만 남는다.
    expect(eventsOf(result, 'candidates')[0].data).toMatchObject({
      selected: 'exchange',
    });
    expect(env.ports.embedding.calls.length).toBeGreaterThanOrEqual(2);
    expect(env.ports.embedding.calls[0]).toMatchObject({
      text: '교환하고 싶어요',
      configId: 'cfg-1',
      model: 'embed-test',
    });
  });

  it.each([
    ['failed', 'embedding_failed'],
    ['mismatch', 'embedding_mismatch'],
  ] as const)(
    '임베딩이 %s 로 실패하면 개념을 고르지 않고 일치하는 개념 없음으로 답한다',
    async (reason, code) => {
      const env = embedSetup(embeddings);
      env.ports.embedding.result = { ok: false, reason };

      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message('교환하고 싶어요'),
      );

      expect(eventsOf(result, 'concept')[0].data).toMatchObject({
        narrowFailed: code,
        primary: null,
      });
      // 분류가 에러로 끝난 메시지는 받지 못한 발화로 세지 않는다(CLE-SOP-EVAL 「받지 못한 발화」).
      expect(eventsOf(result, 'unmatched')).toEqual([]);
      expect(env.ports.llm.callsOf('classify', 'concept')).toHaveLength(0);
      expect(result.state.cases).toEqual([]);
      expect(result.outcome).toBe('answered');
    },
  );

  it('승인 버전에 임베딩이 없으면 호출 없이 embedding_mismatch 로 추리기를 포기한다', async () => {
    const env = embedSetup(null);
    env.ports.embedding.result = { ok: true, vector: [1, 0] };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환하고 싶어요'),
    );

    expect(eventsOf(result, 'concept')[0].data).toMatchObject({
      narrowFailed: 'embedding_mismatch',
    });
    expect(env.ports.embedding.calls).toEqual([]);
  });

  it.each([
    ['길다', [1, 0, 0]],
    ['짧다', [1]],
  ])(
    '메시지 벡터가 저장된 개념 벡터보다 %s 면 embedding_mismatch 를 남기고 요청 건을 열지 않는다',
    async (_label, vector) => {
      const env = embedSetup(embeddings);
      env.ports.embedding.result = { ok: true, vector };

      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message('교환하고 싶어요'),
      );

      const concepts = eventsOf(result, 'concept');
      expect(concepts).toHaveLength(1);
      expect(concepts[0].data).toMatchObject({
        narrowFailed: 'embedding_mismatch',
        primary: null,
        routed: 'none',
      });
      expect(concepts[0].data).not.toHaveProperty('narrowed');
      expect(env.ports.embedding.calls).toHaveLength(1);
      expect(env.ports.llm.callsOf('classify', 'concept')).toHaveLength(0);
      expect(eventsOf(result, 'unmatched')).toEqual([]);
      expect(result.state.cases).toEqual([]);
      expect(result.outcome).toBe('answered');
    },
  );

  it('메시지 벡터의 길이가 저장된 진입 절차 벡터와 다르면 절차를 추리지 않고 embedding_mismatch 로 되묻는다', async () => {
    // 개념 벡터와는 길이가 같고 진입 절차 벡터와만 다르다. 견주는 쪽은 지금 추릴 후보의 벡터다.
    const env = embedSetup({
      ...embeddings,
      entryProcedures: {
        status: [0, 1, 0],
        cancel: [0, 1, 0],
        address: [0, 1, 0],
        exchange: [1, 0, 0],
        return: [0, 1, 0],
      },
    });
    env.ports.embedding.result = { ok: true, vector: [1, 0] };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환하고 싶어요'),
    );

    expect(eventsOf(result, 'concept')[0].data).toMatchObject({
      shortlist: ['inq.change'],
      narrowed: { from: 4, to: 1 },
    });
    const candidates = eventsOf(result, 'candidates');
    expect(candidates).toHaveLength(1);
    expect(candidates[0].data).toMatchObject({
      selected: null,
      method: 'none',
      narrowFailed: 'embedding_mismatch',
    });
    expect(env.ports.llm.callsOf('classify', 'procedure')).toHaveLength(0);
    expect(result.state.cases[0]).toMatchObject({
      status: 'asking',
      procedureId: null,
    });
    expect(eventsOf(result, 'unmatched')).toEqual([]);
  });

  it('저장된 벡터의 길이가 후보마다 섞였으면 메시지 벡터와 같은 것이 있어도 추리지 않는다', async () => {
    const env = embedSetup({
      ...embeddings,
      concepts: { ...embeddings.concepts, 'inq.status': [0, 1, 0] },
    });
    env.ports.embedding.result = { ok: true, vector: [1, 0] };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환하고 싶어요'),
    );

    expect(eventsOf(result, 'concept')[0].data).toMatchObject({
      narrowFailed: 'embedding_mismatch',
      primary: null,
    });
    expect(env.ports.embedding.calls).toHaveLength(1);
    expect(env.ports.llm.callsOf('classify', 'concept')).toHaveLength(0);
  });

  it('저장된 진입 절차 벡터의 길이가 후보마다 섞였으면 절차를 추리지 않는다', async () => {
    const env = embedSetup({
      ...embeddings,
      entryProcedures: { ...embeddings.entryProcedures, return: [0, 1, 0] },
    });
    env.ports.embedding.result = { ok: true, vector: [1, 0] };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환하고 싶어요'),
    );

    expect(eventsOf(result, 'candidates')[0].data).toMatchObject({
      selected: null,
      method: 'none',
      narrowFailed: 'embedding_mismatch',
    });
    expect(env.ports.llm.callsOf('classify', 'procedure')).toHaveLength(0);
  });

  it('일부 후보에만 저장된 벡터가 없으면 그 후보를 뒤로 두고 추린다', async () => {
    // 정의 순서로 앞에 오는 개념과 남아야 할 절차의 경쟁 후보에서 벡터를 뺀다.
    const env = embedSetup({
      ...embeddings,
      concepts: {
        'inq.cancel': [0, 1],
        'inq.address': [0, 1],
        'inq.change': [1, 0],
      },
      entryProcedures: { exchange: [1, 0] },
    });
    env.ports.embedding.result = { ok: true, vector: [1, 0] };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환하고 싶어요'),
    );

    const [concept] = eventsOf(result, 'concept');
    expect(concept.data).toMatchObject({
      shortlist: ['inq.change'],
      narrowed: { from: 4, to: 1 },
    });
    expect(concept.data).not.toHaveProperty('narrowFailed');
    const [candidates] = eventsOf(result, 'candidates');
    expect(candidates.data).toMatchObject({ selected: 'exchange' });
    expect(candidates.data).not.toHaveProperty('narrowFailed');
  });

  it('추릴 개념에 저장된 벡터가 하나도 없으면 embedding_mismatch 를 남기고 요청 건을 열지 않는다', async () => {
    const env = embedSetup({ ...embeddings, concepts: {} });
    env.ports.embedding.result = { ok: true, vector: [1, 0] };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환하고 싶어요'),
    );

    const [concept] = eventsOf(result, 'concept');
    expect(concept.data).toMatchObject({
      narrowFailed: 'embedding_mismatch',
      primary: null,
    });
    expect(concept.data).not.toHaveProperty('narrowed');
    expect(env.ports.llm.callsOf('classify', 'concept')).toHaveLength(0);
    expect(result.state.cases).toEqual([]);
    expect(result.outcome).toBe('answered');
  });

  it('추릴 진입 절차에 저장된 벡터가 하나도 없으면 절차를 추리지 않고 embedding_mismatch 로 되묻는다', async () => {
    const env = embedSetup({ ...embeddings, entryProcedures: {} });
    env.ports.embedding.result = { ok: true, vector: [1, 0] };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환하고 싶어요'),
    );

    expect(eventsOf(result, 'candidates')[0].data).toMatchObject({
      selected: null,
      method: 'none',
      narrowFailed: 'embedding_mismatch',
    });
    expect(env.ports.llm.callsOf('classify', 'procedure')).toHaveLength(0);
  });

  it('후보 수가 한도와 같으면 저장된 벡터의 길이와 상관없이 임베딩을 부르지 않고 그대로 분류한다', async () => {
    // 개념 넷, 한도 넷이다.
    const env = embedSetup(embeddings, 4);
    env.ports.embedding.result = { ok: true, vector: [1, 0, 0] };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );

    expect(result.outcome).toBe('completed');
    expect(env.ports.embedding.calls).toEqual([]);
    expect(eventsOf(result, 'concept')[0].data).not.toHaveProperty(
      'narrowFailed',
    );
    expect(eventsOf(result, 'candidates')[0].data).not.toHaveProperty(
      'narrowFailed',
    );
  });

  it('후보 수가 한도 이하면 임베딩을 부르지 않는다', async () => {
    const env = setup();
    env.ports.embedding.result = { ok: false, reason: 'failed' };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );

    expect(result.outcome).toBe('completed');
    expect(env.ports.embedding.calls).toEqual([]);
  });
});

describe('runTurn — 도구 접근과 dryRun', () => {
  it('principal 이 없으면 소유자 확인이 필요한 절차는 조건이 거짓인 후보가 되어 도구를 부르지 않는다', async () => {
    const env = setup();
    env.context = { principal: null };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );

    expect(eventsOf(result, 'candidates')[0].data).toMatchObject({
      conditionFalse: [{ procedureId: 'status', reason: 'no_principal' }],
      selected: null,
    });
    expect(result.outcome).not.toBe('completed');
    expect(env.ports.tools.calls).toEqual([]);
  });

  it('역할이 맞지 않는 도구를 쓰는 절차는 role 사유로 걸러진다', async () => {
    const env = setup((input) => {
      const tools = input.tools as Record<string, unknown>[];
      const index = tools.findIndex((tool) => tool.id === 'orders.get');
      const { owner: _owner, ...rest } = tools[index];
      tools[index] = { ...rest, access: 'role', requiredRoles: ['staff'] };
    });

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );

    expect(eventsOf(result, 'candidates')[0].data).toMatchObject({
      conditionFalse: [{ procedureId: 'status', reason: 'role' }],
    });
    expect(env.ports.tools.calls).toEqual([]);
  });

  it('절차의 역할은 도구 실행기 포트가 principal 에 붙인 역할로 본다', async () => {
    const env = setup((input) => {
      const tools = input.tools as Record<string, unknown>[];
      const index = tools.findIndex((tool) => tool.id === 'orders.get');
      const { owner: _owner, ...rest } = tools[index];
      tools[index] = { ...rest, access: 'role', requiredRoles: ['staff'] };
    });
    const asked: unknown[] = [];
    env.ports.tools.principalRoles = (principal) => {
      asked.push(principal);
      return principal ? ['customer', 'staff'] : [];
    };
    env.ports.tools.handlers['orders.get'] = () =>
      toolOk({ status: '결제완료' });

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );

    expect(eventsOf(result, 'candidates')[0].data).toMatchObject({
      conditionFalse: [],
      selected: 'status',
    });
    expect(env.ports.tools.callsTo('orders.get')).toHaveLength(1);
    expect(asked).toEqual([{ userId: TEST_MEMBER_ID, source: null }]);
  });

  it('principal 이 없는 턴은 역할 조회에 null 을 넘기고 공개 도구 절차는 그대로 돈다', async () => {
    const env = setup((input) => {
      const tools = input.tools as Record<string, unknown>[];
      const index = tools.findIndex((tool) => tool.id === 'orders.get');
      const { owner: _owner, ...rest } = tools[index];
      tools[index] = { ...rest, access: 'public' };
    });
    env.context = { principal: null };
    const asked: unknown[] = [];
    env.ports.tools.principalRoles = (principal) => {
      asked.push(principal);
      return principal ? ['customer'] : [];
    };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );

    expect(asked).toEqual([null]);
    expect(eventsOf(result, 'candidates')[0].data).toMatchObject({
      conditionFalse: [],
      selected: 'status',
    });
    expect(env.ports.tools.callsTo('orders.get')).toHaveLength(1);
  });

  it('dryRun 은 도구 호출에 그대로 넘기고, 도구 결과의 변형 필드를 추적에 남긴다', async () => {
    const env = setup();
    env.context = { dryRun: true };
    env.ports.tools.handlers['orders.get'] = () =>
      toolOk({ status: '결제완료' }, {
        replayed: true,
        droppedRows: 3,
        dryRun: true,
        owner: { required: true, method: 'owner_check', result: 'match' },
      } as never);

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );

    expect(env.ports.tools.callsTo('orders.get')[0].dryRun).toBe(true);
    expect(eventsOf(result, 'tool_call')[0].data).toMatchObject({
      dryRun: true,
      replayed: true,
      droppedRows: 3,
      owner: { required: true, result: 'match' },
    });
  });
});

describe('runTurn — retryAfterMs 대기', () => {
  const retrying = () =>
    setup((input) =>
      editProcedure(input, 'status', { failure: { retries: 1 } }),
    );

  it('retryAfterMs 만큼 기다린 뒤 다시 부른다', async () => {
    const env = retrying();
    env.ports.tools.handlers['orders.get'] = (_call, attempt) =>
      attempt === 1
        ? toolFail('unavailable', 'UPSTREAM_DOWN', { retryAfterMs: 40 })
        : toolOk({ status: '배송중' });
    const started = Date.now();

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );

    expect(result.outcome).toBe('completed');
    expect(Date.now() - started).toBeGreaterThanOrEqual(30);
    expect(env.ports.tools.callsTo('orders.get')).toHaveLength(2);
  });

  // 가짜 시계는 호출마다 5ms 씩 늘어서 시도가 한 번 늘 때마다 verify 시간도 늘어난다. 기준은 시도 1회짜리 턴이다.
  const verifyOf = (result: SopTurnResult): number =>
    (
      eventsOf(result, 'turn_end')[0].data.timings as {
        stages: Record<string, number>;
      }
    ).stages.verify;

  const baselineVerify = async (): Promise<number> => {
    const env = setup();
    env.ports.tools.handlers['orders.get'] = () => toolOk({ status: '배송중' });
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );
    expect(env.ports.tools.callsTo('orders.get')).toHaveLength(1);
    return verifyOf(result);
  };

  it('다시 부르는 턴도 매 시도의 검증 시간을 verify 단계에 쌓고 시도 횟수를 늘린다', async () => {
    const baseline = await baselineVerify();
    const env = retrying();
    env.ports.tools.handlers['orders.get'] = (_call, attempt) =>
      attempt === 1
        ? toolFail('unavailable', 'UPSTREAM_DOWN', { retryAfterMs: 20 })
        : toolOk({ status: '배송중' });

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );

    expect(
      eventsOf(result, 'tool_call').map((event) => event.data.attempt),
    ).toEqual([1, 2]);
    expect(baseline).toBeGreaterThan(0);
    expect(verifyOf(result)).toBeGreaterThan(baseline);
  });

  it('재시도를 다 써서 넘긴 턴에도 verify 단계 시간이 시도마다 쌓인다', async () => {
    const baseline = await baselineVerify();
    const env = retrying();
    env.ports.tools.handlers['orders.get'] = () =>
      toolFail('unavailable', 'UPSTREAM_DOWN', { retryAfterMs: 5 });

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회'),
    );

    expect(result.handoff).toMatchObject({ reason: 'tool_failed' });
    expect(env.ports.tools.callsTo('orders.get')).toHaveLength(2);
    expect(verifyOf(result)).toBeGreaterThan(baseline);
  });

  it('대기 중에 취소되면 기다리지 않고 SopTurnAbortedError 로 멈춘다', async () => {
    const env = retrying();
    const controller = new AbortController();
    env.signal = controller.signal;
    env.ports.tools.handlers['orders.get'] = () => {
      setTimeout(() => controller.abort(), 20);
      return toolFail('unavailable', 'UPSTREAM_DOWN', { retryAfterMs: 5000 });
    };
    const started = Date.now();

    await expect(
      turn(env, createInitialSopRunnerState(), message('A100 주문 조회')),
    ).rejects.toBeInstanceOf(SopTurnAbortedError);

    expect(Date.now() - started).toBeLessThan(2000);
    expect(env.ports.tools.callsTo('orders.get')).toHaveLength(1);
  });

  it('도구가 돌아온 시점에 이미 취소됐으면 대기를 시작하지 않는다', async () => {
    const env = retrying();
    const controller = new AbortController();
    env.signal = controller.signal;
    env.ports.tools.handlers['orders.get'] = () => {
      controller.abort();
      return toolFail('unavailable', 'UPSTREAM_DOWN', { retryAfterMs: 5000 });
    };
    const started = Date.now();

    await expect(
      turn(env, createInitialSopRunnerState(), message('A100 주문 조회')),
    ).rejects.toBeInstanceOf(SopTurnAbortedError);

    expect(Date.now() - started).toBeLessThan(2000);
    expect(env.ports.tools.callsTo('orders.get')).toHaveLength(1);
  });
});

describe('runTurn — 추적 이벤트 필드(CLE-SOP-EVAL-TRACE)', () => {
  const cardTurn = (env: Setup) =>
    turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );

  it('turn_start 는 입력을 그대로 옮기고 identity · principal 을 싣는다', async () => {
    const env = setup();
    env.context = {
      identity: { userId: 'member-7', verified: true, method: 'hmac' },
    };
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    const [start] = eventsOf(result, 'turn_start');
    expect(start.data).toEqual({
      input: { kind: 'message', text: 'A100 주문 조회해 주세요' },
      identity: { userId: 'member-7', verified: true, method: 'hmac' },
      principal: TEST_MEMBER_ID,
    });
  });

  it('트리거가 식별 값을 넘기지 않았고 principal 도 없으면 둘 다 null 이다', async () => {
    const env = setup();
    env.context = { principal: null };
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    expect(eventsOf(result, 'turn_start')[0].data).toMatchObject({
      identity: null,
      principal: null,
    });
  });

  it('확인 카드 응답의 turn_start 는 결정과 고친 값을 싣는다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주소 변경, 서울로 바꿔 주세요'),
    );
    const second = await turn(
      env,
      first.state,
      confirm(first, 'modify', { address: '부산' }),
    );

    expect(eventsOf(second, 'turn_start')[0].data.input).toEqual({
      kind: 'confirmation',
      caseId: 'c1',
      actionId: first.reply.cards[0].actionId,
      version: first.reply.cards[0].version,
      decision: 'modify',
      changes: { address: '부산' },
    });
  });

  it('reply 는 보낸 응답 본문을, turn_end 는 턴 결과를 reason 으로 싣는다', async () => {
    const env = setup();
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    expect(eventsOf(result, 'reply')[0].data).toEqual({
      text: result.reply.text,
    });
    const [end] = eventsOf(result, 'turn_end');
    expect(end.data).toEqual({ reason: 'completed', timings: result.timings });
    expect(result.trace[result.trace.length - 1]).toBe(end);
  });

  it('제공자 에러 턴도 reply 본문과 turn_end.reason = error 를 싣는다', async () => {
    const env = setup();
    env.ports.llm.failOn = { op: 'compose', purpose: 'reply', kind: 'timeout' };
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    expect(eventsOf(result, 'reply')[0].data).toEqual({
      text: SOP_PROVIDER_ERROR_TEXT.timeout,
    });
    expect(eventsOf(result, 'turn_end')[0].data).toMatchObject({
      reason: 'error',
    });
  });

  it.each([
    ['confirm', 'confirmed'],
    ['cancel', 'cancelled'],
    ['modify', 'modified'],
  ] as const)(
    '확인 카드는 requested 로 내고 %s 응답은 %s 로 남긴다',
    async (decision, state) => {
      const env = setup();
      const first = await cardTurn(env);
      expect(eventsOf(first, 'confirm').map((e) => e.data.state)).toEqual([
        'requested',
      ]);

      const second = await turn(env, first.state, confirm(first, decision));
      expect(eventsOf(second, 'confirm')[0].data).toEqual({
        procedureId: 'cancel',
        actionId: first.reply.cards[0].actionId,
        version: first.reply.cards[0].version,
        state,
      });
    },
  );

  it('낡은 카드 응답의 stale 도 보류 action 의 절차를 싣는다', async () => {
    const env = setup();
    const first = await cardTurn(env);
    const second = await turn(env, first.state, {
      ...confirm(first),
      actionId: 'a9',
    } as SopTurnInput);

    expect(eventsOf(second, 'confirm')[0].data).toEqual({
      procedureId: 'cancel',
      actionId: 'a9',
      version: first.reply.cards[0].version,
      state: 'stale',
    });
  });

  it('선택지 입력으로 고르면 choice.via 는 choice 다', async () => {
    const env = setup();
    env.ports.llm.classifyBy.procedure = () => ({ primary: 'ASK', others: [] });
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('교환이나 반품 하고 싶어요'),
    );
    const second = await turn(env, first.state, {
      kind: 'choice',
      caseId: 'c1',
      procedureId: 'return',
    });

    expect(eventsOf(second, 'choice')[0].data).toMatchObject({
      state: 'chosen',
      procedureId: 'return',
      via: 'choice',
    });
  });

  it('handoff 는 사유와 모든 요청 건의 보류 action 을 싣고 조건 값은 싣지 않는다', async () => {
    const env = setup((input) =>
      editProcedure(input, 'cancel', {
        escalateTo: {
          level: 'approve',
          when: { '==': [{ var: '상태' }, '결제완료'] },
          reason: '결제 취소는 승인 필요',
        },
      }),
    );
    const first = await cardTurn(env);
    const second = await turn(env, first.state, confirm(first));

    const [handoff] = eventsOf(second, 'handoff');
    const params = second.handoff!.pendingAction!.params;
    expect(handoff.data).toEqual({
      reason: 'approval_required',
      heldActions: [
        {
          caseId: 'c1',
          contractId: second.handoff!.pendingAction!.toolContractId,
          args: Object.fromEntries(
            Object.entries(params).map(([name, param]) => [
              name,
              { value: rawValue(param), source: param.source },
            ]),
          ),
        },
      ],
    });
    expect(Object.keys(params).length).toBeGreaterThan(0);
  });

  it('넘김을 일으킨 요청 건에 보류 action 이 없어도 다른 요청 건의 보류 action 을 싣는다', async () => {
    const env = setup();
    const first = await cardTurn(env);
    const card = first.reply.cards[0];
    env.ports.tools.handlers['orders.get'] = () =>
      toolFail('unavailable', 'UPSTREAM_DOWN');
    const second = await turn(env, first.state, message('A200 주문 조회'));

    expect(second.handoff).toMatchObject({ reason: 'tool_failed' });
    expect(second.handoff!.caseId).not.toBe(card.caseId);
    expect(second.handoff!.pendingAction).toBeNull();
    const held = eventsOf(second, 'handoff')[0].data.heldActions as {
      caseId: string;
      contractId: string;
    }[];
    expect(held).toEqual([
      expect.objectContaining({
        caseId: card.caseId,
        contractId: 'orders.cancel',
      }),
    ]);
  });
});

/**
 * 추적 이벤트를 CLE-SOP-EVAL-TRACE 「이벤트 종류와 필드」에 맞춘다(Task `CLE-T-33RZ2R`).
 * 받지 못한 발화의 판정은 CLE-SOP-EVAL 「받지 못한 발화」, 안전망은 CLE-SOP-TURN-CASE 「한 메시지의 여러 요청 (1단계)」이 근거다.
 */
describe('runTurn — 추적 이벤트를 스펙 필드에 맞춘다', () => {
  const typesOf = (result: SopTurnResult) =>
    result.trace.map((event) => event.type);

  describe('unmatched 는 턴 끝에 메시지를 받은 요청 건이 없을 때만 남긴다', () => {
    it('개념이 해당 없고 받은 요청 건도 없으면 응답 바로 앞에 concept 으로 남긴다', async () => {
      const env = setup();
      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message('안녕하세요'),
      );

      expect(
        eventsOf(result, 'unmatched').map((event) => [
          event.caseId,
          event.data,
        ]),
      ).toEqual([[null, { kind: 'concept' }]]);
      expect(typesOf(result).slice(-3)).toEqual([
        'unmatched',
        'reply',
        'turn_end',
      ]);
    });

    it('limit 이 아닌 넘김(tool_failed)으로 끝난 턴도 판정을 부른다', async () => {
      // 메시지를 받은 요청 건이 도구를 부르다 넘기는 턴에서는 unmatched 가 남을 수 없어(받은 건이 있다) 이벤트로는
      // 판정 호출 여부가 갈리지 않는다. 그래서 판정 함수 호출을 직접 센다.
      const judge = jest.spyOn(unmatchedModule, 'recordUnmatched');
      try {
        const env = setup();
        env.ports.tools.handlers['orders.get'] = () =>
          toolFail('unavailable', 'UPSTREAM_DOWN');

        const result = await turn(
          env,
          createInitialSopRunnerState(),
          message('A100 주문 조회'),
        );

        expect(result.handoff).toMatchObject({ reason: 'tool_failed' });
        expect(eventsOf(result, 'transition').length).toBeGreaterThan(0);
        expect(eventsOf(result, 'unmatched')).toEqual([]);
        expect(judge).toHaveBeenCalledTimes(1);
      } finally {
        judge.mockRestore();
      }
    });

    it('개념이 해당 없어도 되묻던 요청 건이 답을 받았으면 남기지 않는다', async () => {
      const env = setup();
      const first = await turn(
        env,
        createInitialSopRunnerState(),
        message('주문 조회해 주세요'),
      );
      expect(first.outcome).toBe('asking');

      const second = await turn(env, first.state, message('A100'));

      expect(second.outcome).toBe('completed');
      expect(eventsOf(second, 'concept')[0].data).toMatchObject({
        primary: null,
      });
      expect(eventsOf(second, 'unmatched')).toEqual([]);
    });

    it('선택지에 글로 답한 메시지는 개념이 해당 없어도 남기지 않고 concept.claimed 로 알린다', async () => {
      const env = setup();
      env.ports.llm.classifyBy.procedure = () => ({
        primary: 'ASK',
        others: [],
      });
      env.ports.llm.classifyBy.choice_answer = () => ({
        primary: 'return',
        others: [],
      });
      const first = await turn(
        env,
        createInitialSopRunnerState(),
        message('교환이나 반품 하고 싶어요'),
      );
      expect(eventsOf(first, 'concept')[0].data.claimed).toBe(false);

      const second = await turn(env, first.state, message('두 번째 걸로요'));

      expect(second.outcome).toBe('completed');
      expect(eventsOf(second, 'concept')[0].data).toMatchObject({
        primary: null,
        claimed: true,
      });
      expect(eventsOf(second, 'unmatched')).toEqual([]);
    });

    it('선택지 글 답을 분류하지 못하면 답으로 보지 않아 claimed 여도 concept unmatched 를 남긴다(대조)', async () => {
      const env = setup();
      env.ports.llm.classifyBy.procedure = () => ({
        primary: 'ASK',
        others: [],
      });
      env.ports.llm.classifyBy.choice_answer = () => ({
        primary: null,
        others: [],
      });
      const first = await turn(
        env,
        createInitialSopRunnerState(),
        message('교환이나 반품 하고 싶어요'),
      );

      const second = await turn(env, first.state, message('두 번째 걸로요'));

      // claimed 는 선택을 기다리던 요청 건이 메시지를 읽었다는 표시일 뿐이고 답으로 받았다는 뜻이 아니다.
      expect(eventsOf(second, 'concept')[0].data).toMatchObject({
        primary: null,
        claimed: true,
      });
      expect(eventsOf(second, 'unmatched').map((event) => event.data)).toEqual([
        { kind: 'concept' },
      ]);
    });

    it('개념은 정했지만 맞는 절차가 없어 되물었으면 그 요청 건으로 procedure 를 남긴다', async () => {
      const env = setup();
      env.ports.llm.classifyBy.procedure = () => ({
        primary: null,
        others: [],
      });
      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message('교환이나 반품 하고 싶어요'),
      );

      expect(result.outcome).toBe('asking');
      expect(
        eventsOf(result, 'unmatched').map((event) => [
          event.caseId,
          event.data,
        ]),
      ).toEqual([['c1', { kind: 'procedure' }]]);
      expect(typesOf(result).slice(-3)).toEqual([
        'unmatched',
        'reply',
        'turn_end',
      ]);
    });

    describe('호출 한도로 턴이 끊긴 경우', () => {
      /** 주문번호를 되묻는 중에 개념이 「해당 없음」인 답이 온다. 값을 뽑는 호출이 한도에 걸리면 처리가 끊긴다. */
      const answerWhileAsking = async (env: Setup) => {
        const first = await turn(
          env,
          createInitialSopRunnerState(),
          message('주문 조회해 주세요'),
        );
        expect(first.outcome).toBe('asking');
        env.limits = { maxLlmCallsPerTurn: 1 };
        return turn(env, first.state, message('A100'));
      };

      it('처리가 끊기면 누가 메시지를 받았는지 알 수 없어 남기지 않는다', async () => {
        const result = await answerWhileAsking(setup());

        expect(result.handoff).toMatchObject({ reason: 'limit' });
        expect(eventsOf(result, 'concept')[0].data).toMatchObject({
          primary: null,
        });
        expect(eventsOf(result, 'unmatched')).toEqual([]);
      });

      it('한도에 닿지 않고 같은 답으로 끝나면 되묻던 요청 건이 받은 것이라 남기지 않는다(대조)', async () => {
        const env = setup();
        const first = await turn(
          env,
          createInitialSopRunnerState(),
          message('주문 조회해 주세요'),
        );

        const second = await turn(env, first.state, message('A100'));

        expect(second.handoff).toBeNull();
        expect(eventsOf(second, 'unmatched')).toEqual([]);
      });
    });

    it('확인 카드 응답 턴에는 남기지 않는다', async () => {
      const env = setup();
      const first = await turn(
        env,
        createInitialSopRunnerState(),
        message('A100 주문 취소해 주세요'),
      );
      const second = await turn(env, first.state, confirm(first, 'cancel'));

      expect(eventsOf(second, 'unmatched')).toEqual([]);
    });
  });

  describe('candidates', () => {
    const embeddings = {
      configId: 'cfg-1',
      model: 'embed-test',
      concepts: {
        'inq.status': [0, 1],
        'inq.cancel': [0, 1],
        'inq.address': [0, 1],
        'inq.change': [1, 0],
      },
      entryProcedures: {
        status: [0, 1],
        cancel: [0, 1],
        address: [0, 1],
        exchange: [1, 0],
        return: [0, 1],
      },
    };

    it('진입 절차 추리기에 실패하면 candidates 를 narrowFailed 와 함께 한 번만 남기고 unmatched 는 남기지 않는다', async () => {
      const env = setup();
      env.limits = { candidateClassifyLimit: 1 };
      env.ports.book.add(runnerBook(), 1, embeddings);
      jest
        .spyOn(env.ports.embedding, 'embed')
        .mockResolvedValueOnce({ ok: true, vector: [1, 0] })
        .mockResolvedValueOnce({ ok: false, reason: 'failed' });

      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message('교환하고 싶어요'),
      );

      expect(eventsOf(result, 'concept')[0].data).toMatchObject({
        shortlist: ['inq.change'],
      });
      const candidates = eventsOf(result, 'candidates');
      expect(candidates).toHaveLength(1);
      expect(candidates[0].data).toMatchObject({
        selected: null,
        method: 'none',
        narrowFailed: 'embedding_failed',
      });
      expect(result.state.cases[0].status).toBe('asking');
      expect(eventsOf(result, 'unmatched')).toEqual([]);
    });

    it('추리기를 하지 않은 candidates 에는 narrowFailed 가 없다', async () => {
      const env = setup();
      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message('A100 주문 조회해 주세요'),
      );

      expect(eventsOf(result, 'candidates')[0].data).not.toHaveProperty(
        'narrowFailed',
      );
    });
  });

  it('후보 모으기와 결과 검증 시간을 candidates · verify 단계로 따로 잰다', async () => {
    const env = setup();
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    const { stages } = eventsOf(result, 'turn_end')[0].data.timings as {
      stages: Record<string, number>;
    };
    expect(stages.candidates).toBeGreaterThan(0);
    expect(stages.verify).toBeGreaterThan(0);
    expect(stages.select).toBeGreaterThan(0);
    expect(stages.execute).toBeGreaterThan(0);
  });

  it('llm 이벤트는 스펙 필드만 싣고 어댑터 메타의 다른 키는 버린다', async () => {
    const env = setup();
    const classify = env.ports.llm.classify.bind(env.ports.llm);
    env.ports.llm.classify = async (request, scope) => {
      const response = await classify(request, scope);
      return {
        ...response,
        meta: {
          ...response.meta,
          provider: 'test-provider',
          model: 'test-model',
          rawRequest: 'adapter-only',
        } as SopLlmCallMeta,
      };
    };

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    const allowed = new Set([
      'op',
      'role',
      'promptVersion',
      'promptHash',
      'provider',
      'model',
      'params',
      'usage',
      'durationMs',
      'finish',
      'schemaViolation',
      'reasoningChars',
      'callIndex',
      'replayed',
    ]);
    const llm = eventsOf(result, 'llm');
    expect(llm.length).toBeGreaterThan(0);
    for (const event of llm) {
      expect(
        Object.keys(event.data).filter((key) => !allowed.has(key)),
      ).toEqual([]);
    }
    expect(llm[0].data).toMatchObject({
      op: 'classify',
      provider: 'test-provider',
      model: 'test-model',
    });
  });

  it('제공자 에러의 llm 이벤트도 스펙 필드만 싣는다', async () => {
    const env = setup();
    env.ports.llm.classify = () =>
      Promise.reject(
        new SopLlmProviderError('timeout', 'provider said no', {
          promptVersion: 'test',
          promptHash: 'hash',
          durationMs: 1,
          rawResponse: 'adapter-only',
        } as SopLlmCallMeta),
      );

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    expect(result.outcome).toBe('error');
    const [llm] = eventsOf(result, 'llm');
    expect(llm.data).toEqual({
      op: 'classify',
      role: 'judgment',
      promptVersion: 'test',
      promptHash: 'hash',
      durationMs: 1,
      callIndex: 0,
    });
    expect(eventsOf(result, 'error')[0].data).toMatchObject({ scope: 'llm' });
  });

  it.each([
    ['알린 대기 시간이 있으면', 45_000, { retryAfterMs: 45_000 }],
    ['알린 대기 시간이 0 이어도', 0, { retryAfterMs: 0 }],
    ['알린 대기 시간이 없으면', undefined, {}],
  ])(
    '제공자 에러 턴의 error 는 %s 받은 그대로 싣는다',
    async (_label, retryAfterMs, extra) => {
      const env = setup();
      env.ports.llm.failOn = {
        op: 'classify',
        kind: 'rate_limit',
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      };

      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message('A100 주문 조회해 주세요'),
      );

      expect(result.error).toEqual({ kind: 'rate_limit', ...extra });
    },
  );

  it('도구 실행기가 실패를 결과로 돌려주면 error 이벤트 없이 tool_call 로만 남긴다', async () => {
    const env = setup();
    env.ports.tools.handlers['orders.get'] = () =>
      toolFail('unavailable', 'UPSTREAM_DOWN', { sourceCode: 'HTTP_5XX' });

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 조회해 주세요'),
    );

    expect(result.handoff).toMatchObject({ reason: 'tool_failed' });
    expect(eventsOf(result, 'tool_call')[0].data).toMatchObject({
      ok: false,
      errorClass: 'unavailable',
      code: 'UPSTREAM_DOWN',
      sourceCode: 'HTTP_5XX',
    });
    expect(eventsOf(result, 'error')).toEqual([]);
  });

  it('tool_call 의 sourceCode 는 실행기가 준 실패에만 싣는다', async () => {
    const failed = setup();
    failed.ports.tools.handlers['orders.get'] = () =>
      toolFail('not_found', 'SOP_TOOL_NOT_FOUND');
    const ok = setup();

    for (const env of [failed, ok]) {
      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message('A100 주문 조회해 주세요'),
      );
      const [call] = eventsOf(result, 'tool_call');
      expect(call.data.ok).toBe(env === ok);
      expect(call.data).not.toHaveProperty('sourceCode');
    }
  });

  describe('고객이 말로 고른 방법(stated) 안전망', () => {
    /** 취소 문의 개념도 반품 절차에 닿는다. */
    const reachReturnFromCancel: Parameters<typeof runnerBook>[0] = (input) => {
      (input.ontology!.edges as Record<string, unknown>[]).push({
        from: 'inq.cancel',
        name: 'handled-by',
        to: 'return',
      });
    };

    it('같은 메시지에서 연 다른 요청 건이 고른 방법에 닿으면 절차 선택 전에 지우고 추적에만 남긴다', async () => {
      const env = setup(reachReturnFromCancel);
      env.ports.llm.classifyBy.concept = () => ({
        primary: 'inq.change',
        others: [{ id: 'inq.cancel', dependsOn: null }],
      });
      env.ports.llm.classifyBy.procedure = () => ({
        primary: 'return',
        others: [],
      });

      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message('반품하고 싶어요. 취소도 되나요'),
      );

      expect(result.state.cases.map((item) => item.id)).toEqual(['c1']);
      expect(result.state.cases[0]).toMatchObject({ stated: 'return' });
      const dropped = eventsOf(result, 'case').filter(
        (event) => event.caseId === 'c2',
      );
      expect(dropped[dropped.length - 1].data).toEqual({
        prev: 'active',
        concept: 'inq.cancel',
        dropped: 'stated',
      });
      expect(
        eventsOf(result, 'candidates').map((event) => event.caseId),
      ).toEqual(['c1']);
      expect(env.ports.llm.callsOf('classify', 'procedure')).toHaveLength(1);
      expect(replyMaterials(env).cases).toHaveLength(1);
    });

    /**
     * 분류가 요청 하나를 둘로 나누고 고객이 방법을 카드로 고른 경우다. 카드로 고른 방법은 `requested` 에만 남아 안전망이
     * 걸리지 않는다. 처리는 한 번이고 남은 요청 건이 방법을 한 번 더 묻는다.
     * 근거: NERV `CLE-SOP-TURN-CASE` Rationale 「안전망은 말로 고른 방법에만 건다」.
     */
    it('방법을 선택지 카드로 고르면 나중 요청 건을 지우지 않고, 처리는 한 번만 접수한다', async () => {
      const env = setup((input) => {
        // 불량 문의도 교환 · 반품에 닿는다. 분류는 요청 하나를 이 개념과 교환 · 반품 개념으로 나눈다.
        (input.ontology!.instances as object[]).push({
          id: 'inq.defect',
          classId: 'Inquiry',
          label: '불량 문의',
        });
        for (const to of ['exchange', 'return']) {
          (input.ontology!.edges as object[]).push({
            from: 'inq.defect',
            name: 'handled-by',
            to,
          });
        }
        (input.tools as object[]).push({
          id: 'orders.return',
          type: 'update',
          access: 'owner',
          owner: { class: 'Order', via: '회원' },
          input: { orderNo: { kind: 'string' } },
          output: { result: { kind: 'string' } },
        });
        editProcedure(input, 'return', {
          needs: {
            주문번호: {
              type: { kind: 'string' },
              grounding: 'strict',
              acquire: ['extract', 'ask'],
            },
          },
          automation: 'confirm',
          action: {
            toolId: 'orders.return',
            type: 'update',
            params: { orderNo: '주문번호' },
            idempotencyKey: ['주문번호'],
          },
        });
      });
      env.ports.tools.handlers['orders.return'] = () =>
        toolOk({ result: '반품 접수' });
      env.ports.llm.classifyBy.concept = () => ({
        primary: 'inq.change',
        others: [{ id: 'inq.defect', dependsOn: 'inq.change' }],
      });
      env.ports.llm.classifyBy.procedure = () => ({
        primary: 'ASK',
        others: [],
      });

      const first = await turn(
        env,
        createInitialSopRunnerState(),
        message('상품이 고장 났어요. 어떻게 하면 되나요'),
      );
      expect(first.outcome).toBe('awaiting_choice');
      const picked = await turn(env, first.state, {
        kind: 'choice',
        caseId: 'c1',
        procedureId: 'return',
      });
      expect(picked.outcome).toBe('asking');
      env.ports.llm.classifyBy.concept = () => ({ primary: null, others: [] });
      const card = await turn(env, picked.state, message('A100 이에요'));
      expect(card.outcome).toBe('awaiting_confirm');
      const done = await turn(env, card.state, confirm(card));

      expect(env.ports.tools.callsTo('orders.return')).toHaveLength(1);
      expect(done.outcome).toBe('awaiting_choice');
      expect(done.state.cases).toMatchObject([
        { id: 'c1', status: 'done', requested: 'return', stated: null },
        {
          id: 'c2',
          concept: 'inq.defect',
          status: 'awaiting_choice',
          pendingChoice: { options: ['exchange', 'return'] },
        },
      ]);
      expect(
        [first, picked, card, done]
          .flatMap((result) => eventsOf(result, 'case'))
          .some((event) => 'dropped' in event.data),
      ).toBe(false);
    });

    it('고른 방법에 닿지 않는 요청 건은 지우지 않는다', async () => {
      const env = setup();
      env.ports.llm.classifyBy.concept = () => ({
        primary: 'inq.change',
        others: [{ id: 'inq.cancel', dependsOn: null }],
      });
      env.ports.llm.classifyBy.procedure = () => ({
        primary: 'return',
        others: [],
      });

      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message('반품하고 싶어요. A100 취소도 되나요'),
      );

      expect(result.state.cases.map((item) => item.id)).toEqual(['c1', 'c2']);
      expect(
        eventsOf(result, 'case').some((event) => 'dropped' in event.data),
      ).toBe(false);
    });
  });

  it('실행 인자에 쓴 내부용 값은 tool_call.args 에 싣고 acquire 추적 값에는 싣지 않는다', async () => {
    const env = setup((input) => {
      const tools = input.tools as {
        id: string;
        input?: Record<string, unknown>;
      }[];
      tools.find((tool) => tool.id === 'orders.cancel')!.input = {
        orderNo: { kind: 'string' },
        memo: { kind: 'string' },
      };
      const cancel = (
        input.procedures as {
          id: string;
          needs?: Record<string, unknown>;
          action?: Record<string, unknown>;
        }[]
      ).find((procedure) => procedure.id === 'cancel')!;
      editProcedure(input, 'cancel', {
        needs: {
          ...cancel.needs,
          메모: {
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
          ...cancel.action,
          params: { orderNo: '주문번호', memo: '메모' },
        },
      });
    });
    env.ports.tools.handlers['orders.get'] = () =>
      toolOk({ status: '결제완료', memo: 'MEMO-HOLD-7' });

    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    const memo = eventsOf(first, 'acquire').find(
      (event) => event.data.field === '메모',
    );
    expect(memo?.data).toMatchObject({ ok: true, source: 'api' });
    expect(memo?.data).not.toHaveProperty('value');

    const second = await turn(env, first.state, confirm(first));
    const call = eventsOf(second, 'tool_call').find(
      (event) => event.data.contractId === 'orders.cancel',
    );
    // CLE-SOP-TURN-VALID-ACCESS 「LLM 에 넘기는 데이터」: 실행 인자를 싣는 추적에는 내부용 값도 그대로 실린다.
    expect(call?.data.args).toMatchObject({
      memo: { value: 'MEMO-HOLD-7', source: 'api' },
    });
  });
});

describe('runTurn — 도구 실행기 포트의 역할이 5 · 8단계에도 쓰인다', () => {
  /** 취소 도구는 staff 역할만 쓴다. 후속 절차는 staff 역할 도구를 읽기 자동으로 부른다. */
  const staffBook = (noteRole = 'staff') =>
    setup((input) => {
      const tools = input.tools as Record<string, unknown>[];
      const index = tools.findIndex((tool) => tool.id === 'orders.cancel');
      const { owner: _owner, ...rest } = tools[index];
      tools[index] = { ...rest, access: 'role', requiredRoles: ['staff'] };
      tools.push({
        id: 'orders.note',
        type: 'read',
        access: 'role',
        requiredRoles: [noteRole],
        input: {},
        output: { note: { kind: 'string' } },
      });
      editProcedure(input, 'followup', {
        automation: 'auto',
        action: { toolId: 'orders.note', type: 'read', params: {} },
        outputs: { 메모: 'note' },
      });
    });

  async function cardWith(roles: readonly string[], noteRole = 'staff') {
    const env = staffBook(noteRole);
    env.ports.tools.principalRoles = (principal) => (principal ? roles : []);
    env.ports.tools.handlers['orders.note'] = () => toolOk({ note: '안내' });
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    return { env, first };
  }

  it('확정 때 규칙을 다시 판정하는 5단계도 포트의 역할로 본다', async () => {
    const { env, first } = await cardWith(['staff']);
    expect(first.outcome).toBe('awaiting_confirm');

    const second = await turn(env, first.state, confirm(first));

    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(1);
    expect(second.outcome).toBe('completed');
  });

  it('확정 때 역할이 맞지 않으면 실행하지 않는다', async () => {
    const { env, first } = await cardWith(['staff']);
    env.ports.tools.principalRoles = (principal) =>
      principal ? ['customer'] : [];

    const second = await turn(env, first.state, confirm(first));

    expect(env.ports.tools.callsTo('orders.cancel')).toEqual([]);
    expect(eventsOf(second, 'validation')).toContainEqual(
      expect.objectContaining({
        data: expect.objectContaining({
          layer: 'rule',
          target: 'cancel',
          ok: false,
          reason: 'role',
        }),
      }),
    );
  });

  it('8단계는 포트의 역할로 다음 절차를 걸러 같은 턴에 전진한다', async () => {
    const { env, first } = await cardWith(['staff']);

    const second = await turn(env, first.state, confirm(first));

    expect(second.state.cases[0].path.map((step) => step.procedureId)).toEqual([
      'cancel',
      'followup',
    ]);
    expect(env.ports.tools.callsTo('orders.note')).toHaveLength(1);
  });

  it('8단계에서 역할이 맞지 않는 다음 절차는 후보가 아니라 전진하지 않는다', async () => {
    const { env, first } = await cardWith(['staff'], 'admin');

    const second = await turn(env, first.state, confirm(first));

    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(1);
    expect(env.ports.tools.callsTo('orders.note')).toEqual([]);
    expect(second.state.cases[0].path.map((step) => step.procedureId)).toEqual([
      'cancel',
    ]);
  });
});

describe('runTurn — 조건이 참조한 내부용 값', () => {
  /** 내부용 값이 새어 나갔는지 찾는 표지. 조건식 · 절차 정의에는 없는 글자다. */
  const INTERNAL_MEMO = 'MEMO-HOLD-7';

  /**
   * 취소 절차의 조건이 주문 조회의 `memo`(내부용 출력 필드)에서 읽은 값을 참조한다.
   * 근거: NERV `CLE-SOP-TURN-VALID-ACCESS` 「LLM 에 넘기는 데이터」, `CLE-SOP-TURN-HITL` 「넘김 결과」, Task `CLE-T-4B9RE7`.
   */
  function setupInternalCondition(
    memo: string,
    extra?: Parameters<typeof setup>[0],
  ): Setup {
    const env = setup((input) => {
      extra?.(input);
      const cancel = (
        input.procedures as { id: string; needs?: Record<string, unknown> }[]
      ).find((procedure) => procedure.id === 'cancel')!;
      editProcedure(input, 'cancel', {
        condition: {
          and: [
            { '==': [{ var: '상태' }, '결제완료'] },
            { '==': [{ var: 'collected.메모' }, '취소 가능'] },
          ],
        },
        needs: {
          ...cancel.needs,
          메모: {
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
      });
    });
    env.ports.tools.handlers['orders.get'] = () =>
      toolOk({ status: '결제완료', memo });
    return env;
  }

  it('거절 재료와 LLM 입력에는 넣지 않고 넘김 결과의 판정 값에는 남긴다', async () => {
    const env = setupInternalCondition(INTERNAL_MEMO);

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );

    expect(result.outcome).toBe('handoff');
    expect(result.state.cases[0].values.메모).toEqual({
      value: INTERNAL_MEMO,
      source: 'api',
      readFromResponse: true,
      internal: true,
    });
    expect(result.handoff?.detail).toEqual({
      procedureId: 'cancel',
      reason: 'condition',
      values: { 상태: '결제완료', 메모: INTERNAL_MEMO },
    });
    expect(replyMaterials(env).cases[0].declined).toEqual([
      {
        procedure: '주문 취소',
        reason: '배송이 시작돼 취소할 수 없습니다',
        values: { 상태: '결제완료' },
      },
    ]);
    const text = JSON.stringify(
      env.ports.llm.calls.map((call) => call.request),
    );
    expect(text).not.toContain(INTERNAL_MEMO);
  });

  it('대안이 남아 선택지를 낼 때도 거절 재료에는 내부용 값을 넣지 않는다', async () => {
    const env = setupInternalCondition(INTERNAL_MEMO, (input) => {
      for (const id of ['hold', 'later']) {
        (input.procedures as object[]).push({
          id,
          label: id === 'hold' ? '주문 보류' : '나중에 처리',
          entry: true,
        });
        (input.ontology!.edges as object[]).push({
          from: 'inq.cancel',
          name: 'handled-by',
          to: id,
        });
      }
    });
    env.ports.llm.classifyBy.procedure = () => ({
      primary: 'cancel',
      others: [],
    });

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );

    expect(result.outcome).toBe('awaiting_choice');
    expect(eventsOf(result, 'declined')[0].data).toMatchObject({
      procedureId: 'cancel',
      alternatives: ['hold', 'later'],
    });
    expect(replyMaterials(env).cases[0].declined).toEqual([
      {
        procedure: '주문 취소',
        reason: '배송이 시작돼 취소할 수 없습니다',
        values: { 상태: '결제완료' },
      },
    ]);
    expect(
      JSON.stringify(env.ports.llm.calls.map((call) => call.request)),
    ).not.toContain(INTERNAL_MEMO);
  });

  /**
   * 조건으로 거절하는 두 경로: 절차를 고르는 턴과, 선택지를 기다리다 뺀 후보를 말로 고르는 턴. 어느 쪽이든 거절 설명
   * (없으면 고정 문구)과 판정에 쓴 값을 싣는다. 근거: NERV `CLE-SOP-TURN` REQ-SOPTURN-014, `CLE-SOP-TURN-CASE`
   * 「절차 선택 (3단계)」 · 「선택지와 답」.
   */
  describe('거절 재료: 절차를 고를 때와 선택지에서 뺀 후보를 고를 때', () => {
    /** 대안 절차 둘을 더한다. 취소를 거절하면 둘을 선택지로 낸다. */
    const addAlternatives: NonNullable<Parameters<typeof setup>[0]> = (
      input,
    ) => {
      for (const id of ['hold', 'later']) {
        (input.procedures as object[]).push({
          id,
          label: id === 'hold' ? '주문 보류' : '나중에 처리',
          entry: true,
        });
        (input.ontology!.edges as object[]).push({
          from: 'inq.cancel',
          name: 'handled-by',
          to: id,
        });
      }
    };

    /** 취소를 고른 턴과, 선택지를 받고도 다시 취소를 말한 턴을 차례로 돌린다. */
    async function declineTwice(env: Setup, between?: () => void) {
      env.ports.llm.classifyBy.procedure = () => ({
        primary: 'cancel',
        others: [],
      });
      env.ports.llm.classifyBy.choice_answer = () => ({
        primary: 'cancel',
        others: [],
      });
      const first = await turn(
        env,
        createInitialSopRunnerState(),
        message('A100 주문 취소해 주세요'),
      );
      const onSelect = replyMaterials(env).cases[0].declined;
      between?.();
      const second = await turn(
        env,
        first.state,
        message('그래도 취소로 할래요'),
      );
      const onChoice = replyMaterials(env).cases[0].declined;
      // 뺀 후보를 골라도 선택지는 그대로 두고 기다린다.
      expect([first.outcome, second.outcome]).toEqual([
        'awaiting_choice',
        'awaiting_choice',
      ]);
      expect(second.state.cases[0].pendingChoice).toEqual(
        first.state.cases[0].pendingChoice,
      );
      expect(first.state.cases[0].pendingChoice).toMatchObject({
        options: ['hold', 'later'],
        excluded: ['cancel'],
      });
      expect(eventsOf(second, 'choice').map((event) => event.data)).toEqual([
        {
          state: 'unmatched',
          options: ['hold', 'later'],
          excluded: ['cancel'],
          procedureId: 'cancel',
          via: 'message',
        },
      ]);
      expect(eventsOf(second, 'declined')).toEqual([]);
      // 거절한 절차로 들어가지 않고 고른 절차로도 남기지 않는다.
      expect(eventsOf(second, 'transition')).toEqual([]);
      expect(second.state.cases[0].requested).toBe(
        first.state.cases[0].requested,
      );
      return { onSelect, onChoice };
    }

    it.each([
      {
        name: '거절 설명이 있으면 그 설명',
        unavailable: '배송이 시작돼 취소할 수 없습니다',
        reason: '배송이 시작돼 취소할 수 없습니다',
      },
      {
        name: '거절 설명이 없으면 고정 문구',
        unavailable: undefined,
        reason: '조건이 맞지 않습니다',
      },
    ])(
      '$name · 내부용을 뺀 판정 값을 싣는다',
      async ({ unavailable, reason }) => {
        const env = setupInternalCondition(INTERNAL_MEMO, (input) => {
          addAlternatives(input);
          editProcedure(input, 'cancel', { unavailable });
        });

        const declined = [
          { procedure: '주문 취소', reason, values: { 상태: '결제완료' } },
        ];
        expect(await declineTwice(env)).toEqual({
          onSelect: declined,
          onChoice: declined,
        });
        expect(
          JSON.stringify(env.ports.llm.calls.map((call) => call.request)),
        ).not.toContain(INTERNAL_MEMO);
      },
    );

    it('action 직전에 미확정이라 거절한 절차도 읽은 값을 싣는다', async () => {
      const env = setup((input) => {
        addAlternatives(input);
        const cancel = (
          input.procedures as { id: string; needs?: Record<string, unknown> }[]
        ).find((procedure) => procedure.id === 'cancel')!;
        editProcedure(input, 'cancel', {
          condition: {
            and: [
              { '==': [{ var: '상태' }, '결제완료'] },
              { '==': [{ var: '결과' }, '취소 가능'] },
            ],
          },
          needs: {
            ...cancel.needs,
            결과: {
              type: { kind: 'string' },
              required: false,
              acquire: ['previous-output'],
            },
          },
        });
      });

      const declined = [
        {
          procedure: '주문 취소',
          reason: '배송이 시작돼 취소할 수 없습니다',
          values: { 상태: '결제완료' },
        },
      ];
      expect(await declineTwice(env)).toEqual({
        onSelect: declined,
        onChoice: declined,
      });
    });

    it('principal 이 없어 거절한 절차에는 참조한 값이 없다', async () => {
      const env = setupInternalCondition(INTERNAL_MEMO, addAlternatives);
      env.context = { principal: null };

      const declined = [
        {
          procedure: '주문 취소',
          reason: '배송이 시작돼 취소할 수 없습니다',
          values: {},
        },
      ];
      expect(await declineTwice(env)).toEqual({
        onSelect: declined,
        onChoice: declined,
      });
    });

    describe('기다리는 사이 조건이 참이 됐을 때', () => {
      /** 취소는 `상태` 의 날짜에서 14일이 지나야 할 수 있다. 첫 턴은 13일째, 다음 턴은 15일째다. */
      async function waitUntilAllowed(second: SopTurnInput) {
        const env = setup((input) => {
          addAlternatives(input);
          editProcedure(input, 'cancel', {
            condition: { '>=': [{ daysSince: { var: '상태' } }, 14] },
            unavailable: '2주가 지나야 취소할 수 있습니다',
          });
        });
        env.ports.tools.handlers['orders.get'] = () =>
          toolOk({ status: '2026-11-26' });
        env.ports.clock.now = () => new Date('2026-12-09T00:00:00.000Z');
        env.ports.llm.classifyBy.procedure = () => ({
          primary: 'cancel',
          others: [],
        });
        env.ports.llm.classifyBy.choice_answer = () => ({
          primary: 'cancel',
          others: [],
        });
        const first = await turn(
          env,
          createInitialSopRunnerState(),
          message('A100 주문 취소해 주세요'),
        );
        expect(replyMaterials(env).cases[0].declined).toEqual([
          {
            procedure: '주문 취소',
            reason: '2주가 지나야 취소할 수 있습니다',
            values: { 상태: '2026-11-26' },
          },
        ]);
        expect(first.state.cases[0].pendingChoice).toMatchObject({
          options: ['hold', 'later'],
          excluded: ['cancel'],
        });
        env.ports.clock.now = () => new Date('2026-12-11T00:00:00.000Z');
        return { env, first, result: await turn(env, first.state, second) };
      }

      it('말로 고르면 보여 준 후보를 고른 것처럼 들어가고, 실행은 확인 카드를 거친 뒤 한 번만 한다', async () => {
        const { env, result } = await waitUntilAllowed(
          message('그래도 취소로 할래요'),
        );

        expect(result.outcome).toBe('awaiting_confirm');
        expect(result.state.cases[0]).toMatchObject({
          procedureId: 'cancel',
          requested: 'cancel',
          pendingChoice: null,
        });
        expect(eventsOf(result, 'choice').map((event) => event.data)).toEqual([
          {
            state: 'chosen',
            options: ['hold', 'later'],
            excluded: ['cancel'],
            procedureId: 'cancel',
            via: 'message',
          },
        ]);
        expect(eventsOf(result, 'declined')).toEqual([]);
        expect(replyMaterials(env).cases[0]).not.toHaveProperty('declined');
        expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);

        await turn(env, result.state, confirm(result));
        expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(1);
      });

      /** 취소 절차에 들어갔다가 실행 직전 판정에서 거절된 뒤, 조건이 다시 맞는 날에 말로 같은 절차를 고른다. */
      async function reenterAfterDecline(limits?: Partial<SopRunnerLimits>) {
        const env = setup((input) => {
          addAlternatives(input);
          editProcedure(input, 'cancel', {
            condition: { '>=': [{ daysSince: { var: '상태' } }, 14] },
            unavailable: '2주가 지나야 취소할 수 있습니다',
          });
        });
        env.ports.tools.handlers['orders.get'] = () =>
          toolOk({ status: '2026-11-26' });
        env.ports.llm.classifyBy.procedure = () => ({
          primary: 'cancel',
          others: [],
        });
        env.ports.llm.classifyBy.choice_answer = () => ({
          primary: 'cancel',
          others: [],
        });
        const day = (date: string) => {
          env.ports.clock.now = () => new Date(`${date}T00:00:00.000Z`);
        };
        env.limits = limits;

        // 15일째에 확인 카드를 받고, 확인을 누르는 시각은 13일째로 둬서 실행 직전 판정만 거짓이 되게 한다.
        day('2026-12-11');
        const card = await turn(
          env,
          createInitialSopRunnerState(),
          message('A100 주문 취소해 주세요'),
        );
        expect(card.outcome).toBe('awaiting_confirm');

        day('2026-12-09');
        const declined = await turn(env, card.state, confirm(card));
        expect(declined.outcome).toBe('awaiting_choice');
        expect(
          declined.state.cases[0].path.map((step) => step.procedureId),
        ).toContain('cancel');
        expect(declined.state.cases[0].pendingChoice).toMatchObject({
          excluded: ['cancel'],
        });
        expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);

        day('2026-12-11');
        const again = await turn(
          env,
          declined.state,
          message('그래도 취소로 할래요'),
        );
        return { env, again };
      }

      it('들어갔다가 실행 직전에 거절한 절차를 말로 다시 고르면 재진입이고, 앞 확인으로는 실행하지 않는다', async () => {
        const { env, again } = await reenterAfterDecline();
        expect(
          eventsOf(again, 'transition').map((event) => event.data.kind),
        ).toEqual(['reentry']);
        expect(again.outcome).toBe('awaiting_confirm');
        expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);

        await turn(env, again.state, confirm(again));
        expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(1);
      });

      it('재진입 한도가 0 이면 첫 재진입에서 limit 으로 넘긴다', async () => {
        const { env, again } = await reenterAfterDecline({ maxReentries: 0 });
        expect(again.outcome).toBe('handoff');
        expect(again.handoff).toMatchObject({
          reason: 'limit',
          detail: { limit: 'maxReentries', value: 0 },
        });
        expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
      });

      it('구조화된 고르기 응답은 보여 준 후보가 아니므로 받지 않는다', async () => {
        const { first, result } = await waitUntilAllowed({
          kind: 'choice',
          caseId: 'c1',
          procedureId: 'cancel',
        });

        expect(result.outcome).toBe('awaiting_choice');
        expect(result.state.cases[0].pendingChoice).toEqual(
          first.state.cases[0].pendingChoice,
        );
        expect(eventsOf(result, 'choice').map((event) => event.data)).toEqual([
          {
            state: 'unmatched',
            options: ['hold', 'later'],
            excluded: ['cancel'],
            via: 'choice',
          },
        ]);
        expect(eventsOf(result, 'transition')).toEqual([]);
      });
    });
  });

  it('내부용 값으로 참이 되는 조건은 그대로 참으로 판정한다', async () => {
    const env = setupInternalCondition('취소 가능');

    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );

    expect(result.outcome).toBe('awaiting_confirm');
    expect(eventsOf(result, 'declined')).toEqual([]);
    expect(replyMaterials(env).cases[0]).not.toHaveProperty('declined');
  });
});
