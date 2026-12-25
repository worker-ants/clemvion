/**
 * 값 획득 한 번 안에서 같은 조회 · 목록 고르기 판단 · 추출 · 분류를 되풀이하지 않는다.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「값 획득」 「목록에서 고르기」, Task `CLE-T-WMT2PC` · `CLE-T-RBGATQ`.
 *
 * 획득은 새로 채워지는 값이 없을 때까지 반복한다. 값을 내지 못한 필요 값은 비어 있는 채로 다음 바퀴에 다시 온다.
 */
import { acquireNeeds } from './sop-acquire';
import {
  createInitialSopRunnerState,
  readSopRunnerState,
  serializeSopRunnerState,
} from './sop-runner-state';
import { runTurn, type SopTurnResult } from './sop-run-turn';
import type { SopClassifyRequest, SopExtractRequest } from './sop-runner.ports';
import { resolveSopRunnerLimits } from './sop-runner-limits';
import type { SopCase, SopRunnerState } from './sop-runner.types';
import { SopTraceRecorder } from './sop-trace';
import { SopTurnRuntime } from './sop-turn-runtime';
import {
  fakePorts,
  type FakePorts,
  testContext,
  toolFail,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';

type Row = Record<string, unknown>;

const SHIRT: Row = { code: 'ITEM-1', name: '티셔츠', qty: 1 };
const SOCKS: Row = { code: 'ITEM-2', name: '양말', qty: 2 };
const HAT: Row = { code: 'ITEM-3', name: '모자', qty: 1 };

/** 주문 품목 목록 조회 계약. `code` 는 내부용 행 필드다. */
const ITEMS_TOOL = {
  id: 'orders.items',
  type: 'read',
  access: 'owner',
  owner: { class: 'Order', via: '회원' },
  requiredRoles: ['customer'],
  input: { orderNo: { kind: 'string' } },
  output: {},
  rows: {
    code: { kind: 'string', internal: true },
    name: { kind: 'string' },
    qty: { kind: 'number' },
  },
};

/** 품목 목록에서 `pick` 필드를 고르는 필요 값 */
const itemNeed = (pick: string, param = '주문번호', api = 'orders.items') => ({
  type: { kind: 'string' },
  acquire: [
    {
      api,
      params: { orderNo: param },
      path: 'rows',
      select: true,
      pick,
    },
    'ask',
  ],
});

interface Env {
  ports: FakePorts;
  /** 품목 목록 조회가 돌려줄 행. 조회 사이에 바꾼다. */
  rows: Row[];
}

/** 절차 `procedureId` 의 필요 값을 `needs` 로 바꾸고 `tools` 를 더한 절차집과 가짜 포트. */
function setup(
  procedureId: string,
  needs: (current: Record<string, unknown>) => Record<string, unknown>,
  tools: unknown[] = [],
): Env {
  const ports = fakePorts(
    runnerBook((input) => {
      (input.tools as unknown[]).push(ITEMS_TOOL, ...tools);
      const procedure = (
        input.procedures as { id: string; needs?: Record<string, unknown> }[]
      ).find((item) => item.id === procedureId)!;
      editProcedure(input, procedureId, {
        needs: needs(procedure.needs ?? {}),
      });
    }),
  );
  ports.llm.classifyBy.concept = (request) => ({
    primary:
      /취소/.test(request.utterance) &&
      request.candidates.some((candidate) => candidate.id === 'inq.cancel')
        ? 'inq.cancel'
        : null,
    others: [],
  });
  ports.llm.extractPatterns = { 주문번호: /A\d{3}/ };
  // 발화에 상품명이 있으면 그 이름이 든 첫 후보를 고른다.
  ports.llm.classifyBy.list_pick = (request) => {
    const hit = request.candidates.find((candidate) =>
      ['티셔츠', '양말', '모자'].some(
        (name) =>
          request.utterance.includes(name) && candidate.label.includes(name),
      ),
    );
    return { primary: hit?.id ?? null, others: [] };
  };
  ports.tools.handlers['orders.get'] = () =>
    toolOk({ status: '결제완료', memo: '내부 메모' });
  const env: Env = { ports, rows: [SHIRT, SOCKS] };
  ports.tools.handlers['orders.items'] = () => toolOk({ rows: env.rows });
  return env;
}

/** 후보 목록마다의 판단 요청 */
function listPicks(env: Env): string[][] {
  return env.ports.llm
    .callsOf('classify', 'list_pick')
    .map((call) =>
      (call.request as SopClassifyRequest).candidates.map(
        (candidate) => candidate.label,
      ),
    );
}

/** 지금까지의 품목 목록 조회 수와 목록 고르기 판단 수 */
function counts(env: Env): { lookups: number; picks: number } {
  return {
    lookups: env.ports.tools.callsTo('orders.items').length,
    picks: listPicks(env).length,
  };
}

/** 키를 이름의 역순으로 다시 넣은 복사본. 저장소(jsonb)가 키 순서를 바꾼 체크포인트를 흉내 낸다. */
function withReversedKeys<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item: unknown) => withReversedKeys(item)) as T;
  }
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .sort(([left], [right]) => (left < right ? 1 : -1))
      .map(([key, item]) => [key, withReversedKeys(item)]),
  ) as T;
}

function checkpoint(state: SopRunnerState): SopRunnerState {
  return readSopRunnerState(
    withReversedKeys(
      JSON.parse(JSON.stringify(serializeSopRunnerState(state))) as unknown,
    ),
  )!;
}

describe.each([
  { label: '내부용 값', pick: 'code', picked: 'ITEM-2', nextTurnLookups: 1 },
  {
    label: '내부용이 아닌 값',
    pick: 'name',
    picked: '양말',
    nextTurnLookups: 0,
  },
])(
  '턴마다 나가는 목록 조회와 목록 고르기 판단의 수 — $label',
  ({ pick, picked, nextTurnLookups }) => {
    const ASK = 'A100 주문 취소해 주세요';
    const start = () =>
      setup('cancel', (current) => ({ ...current, 품목: itemNeed(pick) }));

    const send = (
      env: Env,
      state: SopRunnerState,
      text: string,
    ): Promise<SopTurnResult> =>
      runTurn(state, { kind: 'message', text }, testContext(), env.ports);

    /** 목록을 보여 준 턴 뒤에 `text` 로 답한 턴의 결과와 그 턴에만 나간 수 */
    const answer = async (env: Env, text: string, change?: () => void) => {
      const first = await send(env, createInitialSopRunnerState(), ASK);
      expect(first.outcome).toBe('asking');
      change?.();
      const before = counts(env);
      const second = await send(env, checkpoint(first.state), text);
      const after = counts(env);
      return {
        second,
        lookups: after.lookups - before.lookups,
        picks: after.picks - before.picks,
      };
    };

    it('목록을 보여 주고 묻는 턴은 조회 1번 · 판단 1번이다', async () => {
      const env = start();
      const result = await send(env, createInitialSopRunnerState(), ASK);

      expect(result.outcome).toBe('asking');
      expect(result.state.cases[0].asking?.needs).toEqual([
        {
          need: '품목',
          offered: [
            { name: '티셔츠', qty: 1 },
            { name: '양말', qty: 2 },
          ],
        },
      ]);
      expect(counts(env)).toEqual({ lookups: 1, picks: 1 });
      // 추적도 실제로 나간 호출만 남긴다.
      expect(
        result.trace.filter(
          (event) =>
            event.type === 'tool_call' &&
            event.data.contractId === 'orders.items',
        ),
      ).toHaveLength(1);
    });

    it('같은 턴에 바로 고르면 조회 1번 · 판단 1번이다', async () => {
      const env = start();
      const result = await send(
        env,
        createInitialSopRunnerState(),
        'A100 주문의 양말 취소해 주세요',
      );

      expect(result.state.cases[0].values['품목']).toMatchObject({
        value: picked,
        source: 'api',
      });
      expect(counts(env)).toEqual({ lookups: 1, picks: 1 });
    });

    it('다음 턴에 고르면 판단은 1번이고 조회는 내부용 값일 때만 다시 나간다', async () => {
      const env = start();
      const { second, lookups, picks } = await answer(env, '양말이요');

      expect(second.state.cases[0].values['품목']).toMatchObject({
        value: picked,
        source: 'api',
      });
      expect({ lookups, picks }).toEqual({
        lookups: nextTurnLookups,
        picks: 1,
      });
    });

    it('다음 턴의 답으로 고르지 못했고 새 목록이 보여 준 목록과 같으면 다시 판단하지 않는다', async () => {
      const env = start();
      const { second, lookups, picks } = await answer(env, '글쎄요');

      expect(second.outcome).toBe('asking');
      expect(second.state.cases[0].asking?.needs[0].offered).toEqual([
        { name: '티셔츠', qty: 1 },
        { name: '양말', qty: 2 },
      ]);
      expect({ lookups, picks }).toEqual({ lookups: 1, picks: 1 });
    });

    it('새 목록이 보여 준 목록과 다르면 새 목록에서 다시 판단한다', async () => {
      const env = start();
      const { second, lookups, picks } = await answer(env, '모자요', () => {
        env.rows = [SHIRT, SOCKS, HAT];
      });

      expect(second.state.cases[0].values['품목']).toMatchObject({
        value: HAT[pick],
      });
      expect({ lookups, picks }).toEqual({ lookups: 1, picks: 2 });
    });
  },
);

describe('목록 고르기 — 고른 행이 새 목록에 없다', () => {
  it('내부용 값을 고르려고 다시 부른 목록을 그대로 쓰고, 바뀐 목록에서 다시 판단한다', async () => {
    const env = setup('cancel', (current) => ({
      ...current,
      품목: itemNeed('code'),
    }));
    const first = await runTurn(
      createInitialSopRunnerState(),
      { kind: 'message', text: 'A100 주문 취소해 주세요' },
      testContext(),
      env.ports,
    );
    env.rows = [SHIRT];
    const before = counts(env);
    const second = await runTurn(
      checkpoint(first.state),
      { kind: 'message', text: '양말이요' },
      testContext(),
      env.ports,
    );

    expect(second.outcome).toBe('asking');
    expect(second.state.cases[0].asking?.needs[0].offered).toEqual([
      { name: '티셔츠', qty: 1 },
    ]);
    const after = counts(env);
    expect(after.lookups - before.lookups).toBe(1);
    expect(after.picks - before.picks).toBe(2);
  });
});

/** `followup` 절차의 값만 채우는 요청 건과 그 턴의 실행 환경. */
async function followupRuntime(
  env: Env,
  values: SopCase['values'] = {},
): Promise<{
  rt: SopTurnRuntime;
  item: SopCase;
  acquire: (utterance: string | null) => ReturnType<typeof acquireNeeds>;
}> {
  const state = createInitialSopRunnerState();
  state.cases.push({
    id: 'c1',
    concept: 'inq.cancel',
    dependsOn: null,
    origin: { turn: 1, text: '취소 문의' },
    procedureId: 'followup',
    completedProcedureId: null,
    requested: null,
    stated: null,
    values,
    path: [{ procedureId: 'followup', kind: 'entry', turn: 1 }],
    status: 'active',
    counters: { reentries: 0, reasks: {}, retries: 0, actionSeq: 0 },
    asking: null,
    pendingChoice: null,
    pendingAction: null,
    actions: [],
    handoff: null,
  });
  const ctx = testContext();
  const rt = new SopTurnRuntime(
    state,
    (await env.ports.book.latest())!,
    ctx,
    env.ports,
    resolveSopRunnerLimits(ctx.limits),
    new SopTraceRecorder(ctx, 1, env.ports.clock, env.ports.trace),
    1,
  );
  const item = rt.state.cases[0];
  const needs = rt.procedure('followup')!.needs;
  return {
    rt,
    item,
    acquire: (utterance) =>
      acquireNeeds(rt, item, needs, {
        messages: utterance === null ? [] : [{ text: utterance }],
        allowAsk: true,
      }),
  };
}

describe('값 획득 한 번 안에서 다시 부르는 경우', () => {
  it('조회 입력이 바퀴 사이에 바뀌면 바뀐 입력으로 다시 조회하고 다시 판단한다', async () => {
    // 분류한 구분 「나」로 목록을 가져온 뒤, 같은 구분을 쓰는 다른 조회가 not_found 를 주어 그 값을 버린다.
    // 다음 바퀴에는 기본값 「가」가 들어오므로 「나」의 목록을 보여 주면 안 된다.
    const env = setup('followup', () => ({
      구분: {
        type: { kind: 'enum', values: ['가', '나'] },
        acquire: ['classify', 'default'],
        default: '가',
      },
      품목: itemNeed('name', '구분'),
      상태: {
        type: { kind: 'string' },
        acquire: [
          { api: 'orders.get', params: { orderNo: '구분' }, path: 'status' },
        ],
      },
    }));
    env.ports.llm.classifyBy.need = () => ({ primary: '나', others: [] });
    const rowsOf: Record<string, Row[]> = { 가: [SHIRT], 나: [SOCKS] };
    env.ports.tools.handlers['orders.items'] = (call) =>
      toolOk({ rows: rowsOf[String(call.args['orderNo'].value)] });
    env.ports.tools.handlers['orders.get'] = (call) =>
      call.args['orderNo'].value === '나'
        ? toolFail('not_found', 'ORDER_NOT_FOUND')
        : toolOk({ status: '결제완료' });
    const { item, acquire } = await followupRuntime(env);

    const result = await acquire('글쎄요');

    expect(result).toEqual({
      kind: 'asking',
      needs: [{ need: '품목', offered: [{ name: '티셔츠', qty: 1 }] }],
    });
    expect(item.values['구분']).toMatchObject({ value: '가' });
    expect(
      env.ports.tools
        .callsTo('orders.items')
        .map((call) => call.args['orderNo'].value),
    ).toEqual(['나', '가']);
    expect(listPicks(env)).toEqual([
      [JSON.stringify({ name: '양말', qty: 2 })],
      [JSON.stringify({ name: '티셔츠', qty: 1 })],
    ]);
  });

  it('조회 입력이 다음 바퀴에 채워지면 그때 조회하고 판단한다', async () => {
    const env = setup('followup', () => ({
      품목: itemNeed('name'),
      주문번호: { type: { kind: 'string' }, acquire: ['extract', 'ask'] },
    }));
    const { item, acquire } = await followupRuntime(env);

    expect(await acquire('A100 주문의 양말이요')).toEqual({ kind: 'filled' });
    expect(item.values['품목']).toMatchObject({ value: '양말' });
    expect(counts(env)).toEqual({ lookups: 1, picks: 1 });
  });

  it('같은 턴이라도 값 획득을 다시 시작하면 새로 조회하고 판단한다', async () => {
    // 쓰기 action 뒤에 다음 절차로 넘어가면 같은 턴에 값 획득을 다시 한다. 그 사이 목록이 바뀐다.
    const env = setup('followup', () => ({ 품목: itemNeed('name') }));
    const { item, acquire } = await followupRuntime(env, {
      주문번호: { value: 'A100', source: 'api' },
    });

    await acquire('글쎄요');
    expect(counts(env)).toEqual({ lookups: 1, picks: 1 });
    item.asking = null; // 절차를 옮기면 지워진다.
    env.rows = [SOCKS];
    const again = await acquire('글쎄요');

    expect(again).toEqual({
      kind: 'asking',
      needs: [{ need: '품목', offered: [{ name: '양말', qty: 2 }] }],
    });
    expect(counts(env)).toEqual({ lookups: 2, picks: 2 });
  });
});

describe('값 획득 한 번 안에서 여러 값이 같은 조회를 쓰는 경우', () => {
  it('같은 목록에서 두 값을 고르면 조회와 판단을 한 번만 하고 같은 행에서 읽는다', async () => {
    const env = setup('followup', () => ({
      품목코드: itemNeed('code'),
      상품명: itemNeed('name'),
    }));
    const { item, acquire } = await followupRuntime(env, {
      주문번호: { value: 'A100', source: 'api' },
    });

    expect(await acquire('양말이요')).toEqual({ kind: 'filled' });
    expect(item.values['품목코드']).toMatchObject({
      value: 'ITEM-2',
      internal: true,
    });
    expect(item.values['상품명']).toEqual({
      value: '양말',
      source: 'api',
      readFromResponse: true,
    });
    expect(counts(env)).toEqual({ lookups: 1, picks: 1 });
  });

  it('행이 같아도 다른 계약의 목록이면 따로 판단한다', async () => {
    // 값 이름은 계약마다 다르게 정할 수 있어 같은 행도 후보에는 다른 글로 보인다.
    const env = setup(
      'followup',
      () => ({
        품목: itemNeed('name'),
        사은품: itemNeed('name', '주문번호', 'orders.gifts'),
      }),
      [{ ...ITEMS_TOOL, id: 'orders.gifts' }],
    );
    env.ports.tools.handlers['orders.gifts'] = () => toolOk({ rows: env.rows });
    const { acquire } = await followupRuntime(env, {
      주문번호: { value: 'A100', source: 'api' },
    });

    expect(await acquire('양말이요')).toEqual({ kind: 'filled' });
    expect(env.ports.tools.callsTo('orders.gifts')).toHaveLength(1);
    expect(counts(env)).toEqual({ lookups: 1, picks: 2 });
  });

  const orderNeed = (path: string) => ({
    type: { kind: 'string' },
    required: false,
    acquire: [{ api: 'orders.get', params: { orderNo: '주문번호' }, path }],
  });
  const orderNeeds = () => ({
    상태: orderNeed('status'),
    메모: orderNeed('memo'),
  });

  it('한 조회의 서로 다른 경로를 읽는 값들은 조회를 한 번만 부르고 값마다 제 경로에서 읽는다', async () => {
    const env = setup('followup', orderNeeds);
    const { rt, item, acquire } = await followupRuntime(env, {
      주문번호: { value: 'A100', source: 'user' },
    });

    expect(await acquire(null)).toEqual({ kind: 'filled' });
    expect(env.ports.tools.callsTo('orders.get')).toHaveLength(1);
    expect(item.values).toMatchObject({
      주문번호: { value: 'A100', source: 'api' },
      상태: { value: '결제완료', source: 'api' },
      메모: { value: '내부 메모', source: 'api', internal: true },
    });
    // 응답 재료에는 값마다 결과가 그대로 남는다. 내부용 값은 싣지 않는다.
    expect(rt.toolResults.get('c1')).toEqual([
      { contractId: 'orders.get', ok: true, outputs: { 상태: '결제완료' } },
      { contractId: 'orders.get', ok: true, outputs: {} },
    ]);
  });

  it('실패한 조회는 결과를 다시 쓰지 않고 값마다 부른다', async () => {
    const env = setup('followup', orderNeeds);
    env.ports.tools.handlers['orders.get'] = () =>
      toolFail('not_found', 'ORDER_NOT_FOUND');
    const { acquire } = await followupRuntime(env, {
      주문번호: { value: 'A100', source: 'api' },
    });

    await acquire(null);

    expect(env.ports.tools.callsTo('orders.get')).toHaveLength(2);
    expect(
      env.ports.trace.events
        .filter((event) => event.type === 'acquire')
        .map((event) => [event.data.field, event.data.reason]),
    ).toEqual([
      ['상태', 'not_found'],
      ['메모', 'not_found'],
    ]);
  });
});

describe('값을 내지 못한 추출과 분류', () => {
  /** 첫 바퀴에 주문번호와 상태가 채워져 바퀴가 이어진다. `needs` 는 고객 메시지에 없는 값이다. */
  const missing = (needs: Record<string, unknown>) =>
    setup('followup', () => ({
      ...needs,
      주문번호: { type: { kind: 'string' }, acquire: ['extract', 'ask'] },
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
    }));
  const reason = (acquire: string[]) => ({
    type: { kind: 'enum', values: ['변심', '불량'] },
    acquire,
  });

  /** 추출을 부른 필드 이름과 필요 값 분류 호출 수 */
  const learned = (env: Env) => ({
    extracted: env.ports.llm
      .callsOf('extract')
      .flatMap((call) =>
        (call.request as SopExtractRequest).fields.map(({ name }) => name),
      ),
    classified: env.ports.llm.callsOf('classify', 'need').length,
  });

  it('바퀴가 이어져도 값마다 추출과 분류를 한 번씩만 부르고 되묻는다', async () => {
    const env = missing({
      수량: { type: { kind: 'number' }, acquire: ['extract', 'ask'] },
      사유: reason(['classify', 'ask']),
      구분: reason(['extract', 'classify', 'ask']),
    });
    const { item, acquire } = await followupRuntime(env);

    expect(await acquire('A100 주문이요')).toEqual({
      kind: 'asking',
      needs: [{ need: '수량' }, { need: '사유' }, { need: '구분' }],
    });
    expect(item.values['상태']).toMatchObject({ value: '결제완료' });
    expect(learned(env)).toEqual({
      extracted: ['수량', '구분', '주문번호'],
      classified: 2,
    });
    expect(
      env.ports.trace.events
        .filter(({ type, data }) => type === 'acquire' && data.field === '사유')
        .map(({ data }) => [data.resolver, data.reason]),
    ).toEqual([
      ['classify', 'none'],
      ['ask', 'asked'],
    ]);
  });

  it('뽑은 값이 형식에 맞지 않아 떨어져도 다시 뽑지 않는다', async () => {
    const env = missing({
      사유: reason(['extract', 'ask']),
    });
    env.ports.llm.extractPatterns = { 주문번호: /A\d{3}/, 사유: /주문/ };
    const { acquire } = await followupRuntime(env);

    expect(await acquire('A100 주문이요')).toEqual({
      kind: 'asking',
      needs: [{ need: '사유' }],
    });
    expect(learned(env).extracted).toEqual(['사유', '주문번호']);
  });

  it('값 획득을 다시 시작하면 다시 부른다', async () => {
    const env = missing({ 사유: reason(['classify', 'ask']) });
    const { acquire } = await followupRuntime(env);

    await acquire('A100 주문이요');
    env.ports.llm.classifyBy.need = () => ({ primary: '불량', others: [] });

    expect(await acquire('불량이에요')).toEqual({ kind: 'filled' });
    expect(learned(env).classified).toBe(2);
  });
});
