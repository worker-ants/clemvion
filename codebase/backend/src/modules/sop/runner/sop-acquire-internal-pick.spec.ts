import {
  createInitialSopRunnerState,
  readSopRunnerState,
  serializeSopRunnerState,
} from './sop-runner-state';
import { runTurn, type SopTurnResult } from './sop-run-turn';
import type { SopClassifyRequest } from './sop-runner.ports';
import type { SopRunnerState, SopTurnInput } from './sop-runner.types';
import {
  fakePorts,
  type FakePorts,
  testContext,
  toolFail,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';

/**
 * 목록 고르기(`select`)가 내부용(`internal`) 필드를 `pick` 하는 경우.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「함께 묻기」 「LLM 에 넘기는 데이터」, `CLE-SOP-TURN-HITL` 「확인 카드」,
 * Task `CLE-T-CBCKNT`.
 *
 * 취소 절차가 주문 품목 목록에서 품목코드(내부용 행 필드)를 골라 취소 계약 입력으로 넘긴다.
 */

type Row = Record<string, unknown>;

const SHIRT: Row = { code: 'ITEM-1', name: '티셔츠', qty: 1 };
const SOCKS: Row = { code: 'ITEM-2', name: '양말', qty: 2 };

/** 내부용 값이 새어 나갔는지 찾는 표지. 품목코드는 모두 이 글자로 시작한다. */
const CODE_MARK = 'ITEM-';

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

interface Env {
  ports: FakePorts;
  /** 품목 목록 조회가 돌려줄 행. 턴 사이에 바꿔 「다시 부른 조회」가 다른 목록을 받게 한다. */
  rows: Row[];
}

function setup(rows: Row[] = [SHIRT, SOCKS]): Env {
  const ports = fakePorts(
    runnerBook((input) => {
      const tools = input.tools as Record<string, unknown>[];
      tools.push(ITEMS_TOOL);
      const cancelTool = tools.find((tool) => tool.id === 'orders.cancel')!;
      cancelTool.input = {
        orderNo: { kind: 'string' },
        itemCode: { kind: 'string' },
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
          품목코드: {
            type: { kind: 'string' },
            description: '취소할 상품',
            acquire: [
              {
                api: 'orders.items',
                params: { orderNo: '주문번호' },
                path: 'rows',
                select: true,
                pick: 'code',
              },
              'ask',
            ],
          },
        },
        action: {
          ...cancel.action,
          params: { orderNo: '주문번호', itemCode: '품목코드' },
        },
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
  // 발화에 상품명이 있으면 그 이름이 든 첫 후보를, 「두 번째」면 둘째 후보를 고른다.
  ports.llm.classifyBy.list_pick = (request) => {
    if (request.utterance.includes('두 번째')) {
      return { primary: request.candidates[1]?.id ?? null, others: [] };
    }
    const hit = request.candidates.find((candidate) =>
      ['양말', '티셔츠'].some(
        (name) =>
          request.utterance.includes(name) && candidate.label.includes(name),
      ),
    );
    return { primary: hit?.id ?? null, others: [] };
  };
  ports.tools.handlers['orders.get'] = () =>
    toolOk({ status: '결제완료', memo: '내부 메모' });
  ports.tools.handlers['orders.cancel'] = () => toolOk({ result: '취소 접수' });
  const env: Env = { ports, rows };
  ports.tools.handlers['orders.items'] = () => toolOk({ rows: env.rows });
  return env;
}

function turn(
  env: Env,
  state: SopRunnerState,
  input: SopTurnInput,
): Promise<SopTurnResult> {
  return runTurn(state, input, testContext(), env.ports);
}

const message = (text: string): SopTurnInput => ({ kind: 'message', text });

/** 체크포인트에 저장했다 읽은 상태. 저장소(jsonb)가 키 순서를 바꿔도 같은 값이어야 한다. */
function checkpoint(state: SopRunnerState): SopRunnerState {
  return readSopRunnerState(
    JSON.parse(JSON.stringify(serializeSopRunnerState(state))),
  )!;
}

function listPickLabels(env: Env): string[] {
  return env.ports.llm
    .callsOf('classify', 'list_pick')
    .flatMap((call) =>
      (call.request as SopClassifyRequest).candidates.map((c) => c.label),
    );
}

/** LLM 입력 · 고객 화면(카드 · 되묻기 목록) · 추적 · 요청 건의 되묻기 상태 어디에도 품목코드가 없다. */
function expectNoCodeLeak(env: Env, result: SopTurnResult): void {
  expect(
    JSON.stringify(env.ports.llm.calls.map((call) => call.request)),
  ).not.toContain(CODE_MARK);
  expect(JSON.stringify(result.reply)).not.toContain(CODE_MARK);
  expect(JSON.stringify(result.trace)).not.toContain(CODE_MARK);
  expect(
    JSON.stringify(result.state.cases.map((item) => item.asking)),
  ).not.toContain(CODE_MARK);
}

describe('목록 고르기 — 내부용 필드를 pick 한다', () => {
  it('같은 턴에 고르면 원본 행에서 읽어 내부용 값으로 받고, 후보 · 카드 · LLM 입력에는 싣지 않는다', async () => {
    const env = setup();
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문의 양말 취소해 주세요'),
    );

    expect(result.outcome).toBe('awaiting_confirm');
    const [item] = result.state.cases;
    expect(item.values['품목코드']).toEqual({
      value: 'ITEM-2',
      source: 'api',
      internal: true,
    });
    // 목록 고르기 후보는 내부용 필드를 뺀 행이다.
    expect(listPickLabels(env)).toEqual([
      JSON.stringify({ name: '티셔츠', qty: 1 }),
      JSON.stringify({ name: '양말', qty: 2 }),
    ]);
    // 고객 카드는 내부용 값을 보이지 않는다. 실행할 값은 보류 action 에 남는다.
    const [card] = result.reply.cards;
    expect(Object.keys(card.params)).toEqual(['orderNo']);
    expect(item.pendingAction?.params['itemCode']).toMatchObject({
      value: 'ITEM-2',
      source: 'api',
      internal: true,
    });
    expectNoCodeLeak(env, result);

    // 확정하면 보류 action 의 값으로 취소 계약을 부른다.
    const confirmed = await turn(env, checkpoint(result.state), {
      kind: 'confirmation',
      caseId: card.caseId,
      actionId: card.actionId,
      version: card.version,
      decision: 'confirm',
    });
    expect(confirmed.state.cases[0].pendingAction).toBeNull();
    const [call] = env.ports.tools.callsTo('orders.cancel');
    expect(call.args['itemCode']).toEqual({ value: 'ITEM-2', source: 'api' });
  });

  it('다음 턴에 보여 준 목록에서 고르면 같은 조회를 다시 불러 보이는 필드가 같은 원본 행에서 읽는다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    expect(first.outcome).toBe('asking');
    expect(first.state.cases[0].asking).toEqual({
      needs: [
        {
          need: '품목코드',
          offered: [
            { name: '티셔츠', qty: 1 },
            { name: '양말', qty: 2 },
          ],
        },
      ],
    });
    expect(first.reply.asking).toEqual([
      expect.objectContaining({
        need: '품목코드',
        offered: [
          { name: '티셔츠', qty: 1 },
          { name: '양말', qty: 2 },
        ],
      }),
    ]);
    expectNoCodeLeak(env, first);

    // 다시 부른 조회는 순서와 키 순서가 바뀌어 온다.
    env.rows = [
      { qty: 2, code: 'ITEM-2', name: '양말' },
      { name: '티셔츠', code: 'ITEM-1', qty: 1 },
    ];
    const picksBefore = env.ports.llm.callsOf('classify', 'list_pick').length;
    const callsBefore = env.ports.tools.callsTo('orders.items').length;
    const second = await turn(
      env,
      checkpoint(first.state),
      message('양말이요'),
    );

    expect(second.outcome).toBe('awaiting_confirm');
    expect(second.state.cases[0].values['품목코드']).toEqual({
      value: 'ITEM-2',
      source: 'api',
      internal: true,
    });
    // 보여 준 목록에서 한 번만 고른다. 다시 부른 조회는 행을 찾는 데만 쓴다.
    expect(
      env.ports.llm.callsOf('classify', 'list_pick').length - picksBefore,
    ).toBe(1);
    expect(env.ports.tools.callsTo('orders.items').length - callsBefore).toBe(
      1,
    );
    // 처음 묻기만 셌다. 고른 뒤에는 다시 묻지 않는다.
    expect(second.state.cases[0].counters.reasks).toEqual({ 품목코드: 1 });
    expectNoCodeLeak(env, second);
  });

  it('보이는 필드가 같은 행이 둘이면 같은 자리의 행을 쓴다', async () => {
    const env = setup([
      { code: 'ITEM-1', name: '양말', qty: 1 },
      { code: 'ITEM-2', name: '양말', qty: 1 },
    ]);
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    expect(first.outcome).toBe('asking');

    const callsBefore = env.ports.tools.callsTo('orders.items').length;
    const second = await turn(
      env,
      checkpoint(first.state),
      message('두 번째 거요'),
    );
    expect(second.state.cases[0].values['품목코드']).toEqual({
      value: 'ITEM-2',
      source: 'api',
      internal: true,
    });
    // 보여 준 목록에서 골랐다. 행을 찾지 못해 새 목록에서 다시 고른 것이 아니다.
    expect(
      second.trace.some(
        (event) =>
          event.type === 'acquire' &&
          event.data.reason === 'offered_row_missing',
      ),
    ).toBe(false);
    expect(env.ports.tools.callsTo('orders.items').length - callsBefore).toBe(
      1,
    );
  });

  it('다시 부른 조회에 고른 행이 없으면 고르지 못한 것으로 보고 새 목록으로 다시 묻는다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    env.rows = [SHIRT];
    const second = await turn(
      env,
      checkpoint(first.state),
      message('양말이요'),
    );

    expect(second.outcome).toBe('asking');
    const [item] = second.state.cases;
    expect(item.values['품목코드']).toBeUndefined();
    expect(item.asking).toEqual({
      needs: [{ need: '품목코드', offered: [{ name: '티셔츠', qty: 1 }] }],
    });
    expect(
      second.trace.some(
        (event) =>
          event.type === 'acquire' &&
          event.data.field === '품목코드' &&
          event.data.reason === 'offered_row_missing',
      ),
    ).toBe(true);
    expectNoCodeLeak(env, second);
  });

  it('다시 부른 조회에서 같은 자리의 행이 바뀌었고 같은 행이 여럿이면 고르지 않는다', async () => {
    const env = setup([
      { code: 'ITEM-1', name: '양말', qty: 1 },
      { code: 'ITEM-2', name: '양말', qty: 1 },
    ]);
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    env.rows = [
      { code: 'ITEM-1', name: '양말', qty: 1 },
      { code: 'ITEM-3', name: '티셔츠', qty: 1 },
      { code: 'ITEM-2', name: '양말', qty: 1 },
    ];
    const second = await turn(
      env,
      checkpoint(first.state),
      message('두 번째 거요'),
    );

    // 보여 준 목록의 둘째 행(양말)이 새 목록에서는 둘이라 어느 것인지 모른다. 그래서 보여 준 목록에서는 고르지 않는다.
    expect(
      second.trace.some(
        (event) =>
          event.type === 'acquire' &&
          event.data.field === '품목코드' &&
          event.data.reason === 'offered_row_missing',
      ),
    ).toBe(true);
    // 어느 행도 정해지지 않았으니 지난 목록의 코드가 값으로 들어가지 않는다.
    expect(['ITEM-1', 'ITEM-2']).not.toContain(
      second.state.cases[0].values['품목코드']?.value,
    );
    expect(second.state.cases[0].values['품목코드']?.value).toBe('ITEM-3');
    expect(second.outcome).toBe('awaiting_confirm');
  });

  describe('다시 부른 조회가 쓸 수 없는 응답을 주면 값을 정하지 않는다', () => {
    async function askThenRetry(
      env: Env,
      change: () => void,
    ): Promise<SopTurnResult> {
      const first = await turn(
        env,
        createInitialSopRunnerState(),
        message('A100 주문 취소해 주세요'),
      );
      expect(first.outcome).toBe('asking');
      change();
      return turn(env, checkpoint(first.state), message('양말이요'));
    }

    function expectBackToAsking(env: Env, second: SopTurnResult): void {
      expect(second.outcome).toBe('asking');
      expect(second.state.cases[0].values['품목코드']).toBeUndefined();
      expectNoCodeLeak(env, second);
    }

    it('조회가 실패하면 값을 정하지 않는다', async () => {
      const env = setup();
      const second = await askThenRetry(env, () => {
        env.ports.tools.handlers['orders.items'] = () =>
          toolFail('unavailable', 'UPSTREAM_DOWN');
      });
      // 외부 조회 실패는 공통 규칙대로 상담원 연결로 이어진다. 값은 정해지지 않고 코드도 새지 않는다.
      expect(second.outcome).toBe('handoff');
      expect(second.state.cases[0].values['품목코드']).toBeUndefined();
      expectNoCodeLeak(env, second);
    });

    it('응답에 rows 가 없으면 행을 찾지 못한 것으로 본다', async () => {
      const env = setup();
      const second = await askThenRetry(env, () => {
        env.ports.tools.handlers['orders.items'] = () => toolOk({});
      });
      expectBackToAsking(env, second);
      expect(
        second.trace.some(
          (event) =>
            event.type === 'acquire' &&
            event.data.reason === 'offered_row_missing',
        ),
      ).toBe(true);
    });

    it('목록이 보여 준 것보다 짧아져 같은 자리가 없고 일치하는 행도 없으면 고르지 않는다', async () => {
      const env = setup();
      const second = await askThenRetry(env, () => {
        env.rows = [SHIRT];
      });
      expectBackToAsking(env, second);
    });

    it('보이는 필드에 null · 중첩 객체가 있어도 같은 행을 찾는다', async () => {
      const env = setup([
        { code: 'ITEM-1', name: '티셔츠', qty: null, meta: { size: 'M' } },
        { code: 'ITEM-2', name: '양말', qty: null, meta: { size: 'F' } },
      ]);
      const first = await turn(
        env,
        createInitialSopRunnerState(),
        message('A100 주문 취소해 주세요'),
      );
      env.rows = [
        { meta: { size: 'F' }, qty: null, name: '양말', code: 'ITEM-2' },
        { meta: { size: 'M' }, qty: null, name: '티셔츠', code: 'ITEM-1' },
      ];
      const second = await turn(
        env,
        checkpoint(first.state),
        message('양말이요'),
      );
      expect(second.state.cases[0].values['품목코드']).toMatchObject({
        value: 'ITEM-2',
        internal: true,
      });
    });
  });

  it('보이는 필드를 pick 하면 다음 턴에 조회를 다시 부르지 않고 보여 준 행에서 읽는다', async () => {
    const env = setup();
    // 같은 계약에서 상품명을 pick 하는 필요 값으로 바꾼다.
    const book = runnerBook((input) => {
      const tools = input.tools as Record<string, unknown>[];
      tools.push(ITEMS_TOOL);
      const cancel = (
        input.procedures as { id: string; needs?: Record<string, unknown> }[]
      ).find((procedure) => procedure.id === 'cancel')!;
      editProcedure(input, 'cancel', {
        needs: {
          ...cancel.needs,
          상품명: {
            type: { kind: 'string' },
            acquire: [
              {
                api: 'orders.items',
                params: { orderNo: '주문번호' },
                path: 'rows',
                select: true,
                pick: 'name',
              },
              'ask',
            ],
          },
        },
      });
    });
    const ports = fakePorts(book);
    ports.llm.classifyBy = env.ports.llm.classifyBy;
    ports.llm.extractPatterns = env.ports.llm.extractPatterns;
    ports.tools.handlers = env.ports.tools.handlers;
    const visible: Env = { ports, rows: [] };

    const first = await turn(
      visible,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    expect(first.outcome).toBe('asking');
    const callsBefore = ports.tools.callsTo('orders.items').length;
    const second = await turn(
      visible,
      checkpoint(first.state),
      message('양말이요'),
    );

    expect(second.state.cases[0].values['상품명']).toEqual({
      value: '양말',
      source: 'api',
    });
    expect(ports.tools.callsTo('orders.items').length - callsBefore).toBe(0);
  });
});
