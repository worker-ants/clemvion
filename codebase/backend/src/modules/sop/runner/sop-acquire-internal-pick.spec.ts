import {
  createInitialSopRunnerState,
  readSopRunnerState,
  serializeSopRunnerState,
} from './sop-runner-state';
import { runTurn, type SopTurnResult } from './sop-run-turn';
import type {
  SopClassifyRequest,
  SopComposeRequest,
  SopJudgeRequest,
} from './sop-runner.ports';
import type { SopRunnerState, SopTurnInput } from './sop-runner.types';
import {
  fakePorts,
  type FakePorts,
  testContext,
  toolFail,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';
import { rawValue } from './sop-values';

/**
 * 목록 고르기(`select`)가 내부용(`internal`) 필드를 `pick` 하는 경우.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「함께 묻기」, `CLE-SOP-TURN-VALID-ACCESS`
 * 「LLM 에 넘기는 데이터」, `CLE-SOP-TURN-HITL-CARD` 「내용」 「고른 행 표시」,
 * Task `CLE-T-CBCKNT` · `CLE-T-SKZ5C5` · `CLE-T-DVWQR3`.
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

function setup(
  rows: Row[] = [SHIRT, SOCKS],
  edit?: (input: Parameters<typeof editProcedure>[0]) => void,
): Env {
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
      edit?.(input);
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

/** 다시 부른 조회에서 보여 준 행을 찾지 못했다는 `acquire` 추적이 있는가. */
function rowMissingTraced(result: SopTurnResult): boolean {
  return result.trace.some(
    (event) =>
      event.type === 'acquire' &&
      event.data.field === '품목코드' &&
      event.data.reason === 'offered_row_missing',
  );
}

/** 첫 턴에 품목 목록을 보여 주고, `change` 로 조회 응답을 바꾼 뒤 다음 턴에 양말을 고른다. */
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
      readFromResponse: true,
      internal: true,
      pickedRow: { name: '양말', qty: 2 },
    });
    // 목록 고르기 후보는 내부용 필드를 뺀 행이다.
    expect(listPickLabels(env)).toEqual([
      JSON.stringify({ name: '티셔츠', qty: 1 }),
      JSON.stringify({ name: '양말', qty: 2 }),
    ]);
    // 고객 카드는 내부용 값 대신 고른 행을 보인다. 실행할 값은 보류 action 에 남는다.
    const [card] = result.reply.cards;
    expect(Object.keys(card.params)).toEqual(['orderNo', 'itemCode']);
    expect(card.params['itemCode']).toEqual({
      value: '양말 · 2',
      source: 'api',
      label: 'itemCode',
      aiGenerated: false,
      needsReview: false,
    });
    expect(card.lines).toContain('itemCode: 양말 · 2');
    expect(item.pendingAction?.params['itemCode']).toEqual({
      value: 'ITEM-2',
      source: 'api',
      readFromResponse: true,
      label: 'itemCode',
      aiGenerated: false,
      needsReview: false,
      internal: true,
      pickedRow: { name: '양말', qty: 2 },
    });
    // 카드 요약 재료에는 그 자리에 필드 이름이 있는 고른 행을 넣는다.
    const [summary] = env.ports.llm.callsOf('compose', 'card_summary');
    expect((summary.request as SopComposeRequest).materials['values']).toEqual({
      orderNo: { value: 'A100', aiGenerated: false },
      itemCode: { value: { name: '양말', qty: 2 }, aiGenerated: false },
    });
    expectNoCodeLeak(env, result);

    // 체크포인트에 저장했다 읽어도 고른 행이 남는다.
    const saved = checkpoint(result.state);
    expect(saved.cases[0].values['품목코드']).toHaveProperty('pickedRow', {
      name: '양말',
      qty: 2,
    });
    expect(saved.cases[0].pendingAction?.params['itemCode']).toHaveProperty(
      'pickedRow',
      { name: '양말', qty: 2 },
    );

    // 확정하면 보류 action 의 값으로 취소 계약을 부른다. 고른 행은 실행 인자에 들어가지 않는다.
    const confirmed = await turn(env, saved, {
      kind: 'confirmation',
      caseId: card.caseId,
      actionId: card.actionId,
      version: card.version,
      decision: 'confirm',
    });
    expect(confirmed.state.cases[0].pendingAction).toBeNull();
    const [call] = env.ports.tools.callsTo('orders.cancel');
    expect(call.args['itemCode']).toEqual({
      value: 'ITEM-2',
      source: 'api',
      readFromResponse: true,
    });
  });

  it('승인 수준이면 의도 부합 검증 입력에도 내부용 값 대신 고른 행을 넣는다', async () => {
    const env = setup(undefined, (input) =>
      editProcedure(input, 'cancel', {
        escalateTo: {
          level: 'approve',
          when: { '==': [{ var: '상태' }, '결제완료'] },
          reason: '결제 취소는 승인 필요',
        },
      }),
    );
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문의 양말 취소해 주세요'),
    );
    const [card] = first.reply.cards;
    expect(card.level).toBe('approve');

    await turn(env, checkpoint(first.state), {
      kind: 'confirmation',
      caseId: card.caseId,
      actionId: card.actionId,
      version: card.version,
      decision: 'confirm',
    });

    const [intent] = env.ports.llm.callsOf('judge', 'intent');
    expect((intent.request as SopJudgeRequest).value).toEqual({
      orderNo: 'A100',
      itemCode: { name: '양말', qty: 2 },
    });
    expect(
      JSON.stringify(env.ports.llm.calls.map((call) => call.request)),
    ).not.toContain(CODE_MARK);
  });

  it('수정 응답의 changes 에 고른 값이 와도 덮지 않는다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문의 양말 취소해 주세요'),
    );
    const [card] = first.reply.cards;

    const modified = await turn(env, checkpoint(first.state), {
      kind: 'confirmation',
      caseId: card.caseId,
      actionId: card.actionId,
      version: card.version,
      decision: 'modify',
      changes: { itemCode: 'ITEM-1' },
    });

    expect(modified.state.cases[0].values['품목코드']).toMatchObject({
      value: 'ITEM-2',
      source: 'api',
      internal: true,
    });
    expect(modified.state.cases[0].values['품목코드']).toHaveProperty(
      'pickedRow',
      {
        name: '양말',
        qty: 2,
      },
    );
    expect(modified.state.cases[0].origin.discarded).toBeUndefined();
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
    // 고른 행은 고객이 본 행(지난 턴에 보여 준 목록의 그 행)이다. 다시 부른 조회의 키 순서를 따르지 않는다.
    expect(second.state.cases[0].values['품목코드']).toEqual({
      value: 'ITEM-2',
      source: 'api',
      readFromResponse: true,
      internal: true,
      pickedRow: { name: '양말', qty: 2 },
    });
    expect(second.reply.cards[0].params['itemCode']?.value).toBe('양말 · 2');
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
      readFromResponse: true,
      internal: true,
      pickedRow: { name: '양말', qty: 1 },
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
    expect(rowMissingTraced(second)).toBe(true);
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
    expect(rowMissingTraced(second)).toBe(true);
    // 어느 행도 정해지지 않았으니 지난 목록의 코드가 값으로 들어가지 않는다.
    expect(['ITEM-1', 'ITEM-2']).not.toContain(
      rawValue(second.state.cases[0].values['품목코드']),
    );
    expect(rawValue(second.state.cases[0].values['품목코드'])).toBe('ITEM-3');
    expect(second.outcome).toBe('awaiting_confirm');
  });

  describe('다시 부른 조회가 쓸 수 없는 응답을 주면 값을 정하지 않는다', () => {
    it('조회가 실패하면 값을 정하지 않는다', async () => {
      const env = setup();
      const second = await askThenRetry(env, () => {
        env.ports.tools.handlers['orders.items'] = () =>
          toolFail('unavailable', 'UPSTREAM_DOWN');
      });
      // 외부 조회 실패는 공통 규칙대로 상담원 연결로 이어진다. 값은 정해지지 않고 코드도 새지 않는다.
      expect(second.outcome).toBe('handoff');
      expect(
        second.trace.some(
          (event) =>
            event.type === 'handoff' && event.data.reason === 'tool_failed',
        ),
      ).toBe(true);
      expect(second.state.cases[0].values['품목코드']).toBeUndefined();
      expectNoCodeLeak(env, second);
    });

    it('응답에 rows 가 없으면 행을 찾지 못한 것으로 보고, 고를 행이 없으니 묻지 않고 넘긴다', async () => {
      const env = setup();
      const second = await askThenRetry(env, () => {
        env.ports.tools.handlers['orders.items'] = () => toolOk({});
      });
      expect(second.handoff).toMatchObject({
        reason: 'validation_failed',
        detail: { need: '품목코드', reason: 'unanswerable' },
      });
      expect(second.state.cases[0].values['품목코드']).toBeUndefined();
      expectNoCodeLeak(env, second);
      expect(rowMissingTraced(second)).toBe(true);
    });
  });

  it('보이는 필드에 null · 중첩 객체가 있고 키 순서가 달라도 보여 준 행과 같은 행을 찾는다', async () => {
    const env = setup([
      { code: 'ITEM-1', name: '티셔츠', qty: null, meta: { size: 'M' } },
      { code: 'ITEM-2', name: '양말', qty: null, meta: { size: 'F' } },
    ]);
    let callsBefore = 0;
    const second = await askThenRetry(env, () => {
      // 자리를 바꿔서 같은 자리의 행(티셔츠)으로는 답이 맞지 않게 한다.
      env.rows = [
        { meta: { size: 'F' }, qty: null, name: '양말', code: 'ITEM-2' },
        { meta: { size: 'M' }, qty: null, name: '티셔츠', code: 'ITEM-1' },
      ];
      callsBefore = env.ports.tools.callsTo('orders.items').length;
    });

    expect(second.state.cases[0].values['품목코드']).toMatchObject({
      value: 'ITEM-2',
      source: 'api',
      internal: true,
    });
    // 보여 준 목록에서 찾았다. 행을 못 찾아 새 목록에서 다시 고르면 값은 같아도 추적이 남고 조회를 한 번 더 부른다.
    expect(rowMissingTraced(second)).toBe(false);
    expect(env.ports.tools.callsTo('orders.items').length - callsBefore).toBe(
      1,
    );
    expectNoCodeLeak(env, second);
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
      readFromResponse: true,
    });
    expect(ports.tools.callsTo('orders.items').length - callsBefore).toBe(0);
  });
});

/**
 * 정의 검사 `ask-internal-identifier` 의 전제 가운데 하나다. 목록에서 고르는 값은 획득 순서에 `extract` 가 있으면 고객이
 * 글로 적은 코드가 값이 되고 없으면 되지 않는다.
 * 근거: NERV `CLE-SOP-BOOK-CHECK-DEFINITION` 「목록에서 고르는 값」, Task `CLE-T-0AHGNH`.
 */
describe('목록 고르기 — 고객이 글로 적은 식별자', () => {
  /** 첫 턴에 품목을 묻고 다음 턴에 고객이 품목코드를 글로 적는다. */
  async function answerWithCode(
    rows: Row[],
    acquire: (lookupStep: unknown) => unknown[],
  ): Promise<SopTurnResult> {
    const env = setup(rows, (input) => {
      const cancel = (
        input.procedures as {
          id: string;
          needs: Record<string, Record<string, unknown>>;
        }[]
      ).find((procedure) => procedure.id === 'cancel')!;
      const code = cancel.needs['품목코드'];
      const [lookupStep] = code['acquire'] as unknown[];
      editProcedure(input, 'cancel', {
        needs: {
          ...cancel.needs,
          품목코드: { ...code, acquire: acquire(lookupStep) },
        },
      });
    });
    env.ports.llm.extractPatterns = {
      주문번호: /A\d{3}/,
      품목코드: /ITEM-\d/,
    };
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );
    expect(first.outcome).toBe('asking');
    return turn(env, checkpoint(first.state), message('ITEM-2 요'));
  }

  const LISTS: [string, Row[]][] = [
    ['목록을 보여 줬을 때', [SHIRT, SOCKS]],
    ['목록이 비었을 때', []],
  ];

  // 목록이 비었으면 묻지 않는다. 그 시험은 `sop-acquire-unanswerable.spec.ts` 에 있다.
  it('획득 순서에 extract 가 없으면 값으로 받지 않고 보여 준 목록으로 다시 묻는다', async () => {
    const result = await answerWithCode([SHIRT, SOCKS], (lookupStep) => [
      lookupStep,
      'ask',
    ]);

    expect(result.outcome).toBe('asking');
    expect(result.state.cases[0].values).not.toHaveProperty('품목코드');
  });

  it.each(LISTS)(
    '획득 순서에 extract 가 있으면 고객이 말한 값으로 받는다: %s',
    async (_label, rows) => {
      const result = await answerWithCode(rows, (lookupStep) => [
        lookupStep,
        'extract',
        'ask',
      ]);

      expect(result.outcome).toBe('awaiting_confirm');
      expect(result.state.cases[0].values['품목코드']).toMatchObject({
        value: 'ITEM-2',
        source: 'user',
      });
    },
  );
});

/**
 * 고른 내부용 값은 잠금 키 · 대상 키를 만들 때 그대로 쓰고, 실행기가 `not_found` 를 주어도 버리지 않는다.
 * 근거: NERV `CLE-SOP-TURN-VALID-ACCESS` 「LLM 에 넘기는 데이터」, Task `CLE-T-3JF029`.
 */
describe('목록 고르기 — 고른 내부용 값으로 실행한다', () => {
  /** 품목코드가 식별자인 클래스를 두고, 취소 절차가 품목코드로 잠금과 대상 키를 만들게 한다. */
  const byItemCode = (input: Parameters<typeof editProcedure>[0]): void => {
    (input.ontology as { classes: unknown[] }).classes.push({
      id: 'OrderItem',
      identifier: '품목코드',
      properties: ['품목코드'],
    });
    const cancel = (
      input.procedures as {
        id: string;
        needs: Record<string, Record<string, unknown>>;
        action: Record<string, unknown>;
      }[]
    ).find((procedure) => procedure.id === 'cancel')!;
    editProcedure(input, 'cancel', {
      needs: {
        ...cancel.needs,
        주문번호: { ...cancel.needs['주문번호'], grounding: 'loose' },
        품목코드: { ...cancel.needs['품목코드'], grounding: 'strict' },
      },
      action: { ...cancel.action, idempotencyKey: ['주문번호', '품목코드'] },
    });
  };

  it('잠금 키와 대상 키는 내부용 값으로 만들고 카드 · LLM 입력에는 싣지 않는다', async () => {
    const env = setup(undefined, byItemCode);
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문의 양말 취소해 주세요'),
    );

    expect(result.outcome).toBe('awaiting_confirm');
    expect(result.state.locks).toEqual([
      { classId: 'OrderItem', value: 'ITEM-2', caseId: 'c1' },
    ]);
    expect(result.state.cases[0].pendingAction?.targetKey).toEqual([
      'A100',
      'ITEM-2',
    ]);
    expect(
      JSON.stringify(env.ports.llm.calls.map((call) => call.request)),
    ).not.toContain(CODE_MARK);
    expect(JSON.stringify(result.reply)).not.toContain(CODE_MARK);
  });

  it('실행기가 not_found 를 주어도 내부용 값은 버리지 않고 「확인하지 못한 값」으로도 싣지 않는다', async () => {
    const env = setup();
    env.ports.tools.handlers['orders.cancel'] = () =>
      toolFail('not_found', 'ORDER_NOT_FOUND');
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문의 양말 취소해 주세요'),
    );
    const [card] = first.reply.cards;
    const second = await turn(env, checkpoint(first.state), {
      kind: 'confirmation',
      caseId: card.caseId,
      actionId: card.actionId,
      version: card.version,
      decision: 'confirm',
    });

    expect(env.ports.tools.callsTo('orders.cancel')).not.toHaveLength(0);
    expect(second.state.cases[0].values['품목코드']).toEqual(
      first.state.cases[0].values['품목코드'],
    );
    expect(
      JSON.stringify(env.ports.llm.calls.map((call) => call.request)),
    ).not.toContain(CODE_MARK);
    expect(JSON.stringify(second.reply)).not.toContain(CODE_MARK);
  });
});

/**
 * 내부용 필드를 읽는 필요 값의 기본값. 도구가 준 값이 아니어도 runner 가 내부용 표시를 붙인다.
 * 근거: NERV `CLE-SOP-BOOK-CHECK-DEFINITION` 「내부용 필드를 읽는 값의 기본값」, `CLE-SOP-TURN-HITL` 「확인 카드」, Task
 * `CLE-T-P0SDY6`.
 */
describe('내부용 필드를 읽는 필요 값의 기본값', () => {
  const DEFAULT_CODE = 'ITEM-ALL';

  /** 품목 목록이 비어 있어 조회로는 채우지 못한다. `acquire` 는 품목 목록 조회 단계를 받아 획득 순서를 만든다. */
  const withDefault = (
    acquire: (lookupStep: unknown) => unknown[] = (lookupStep) => [
      lookupStep,
      'default',
    ],
  ): Env =>
    setup([], (input) => {
      const cancel = (
        input.procedures as {
          id: string;
          needs: Record<string, Record<string, unknown>>;
        }[]
      ).find((procedure) => procedure.id === 'cancel')!;
      const code = cancel.needs['품목코드'];
      const [lookupStep] = code['acquire'] as unknown[];
      editProcedure(input, 'cancel', {
        needs: {
          ...cancel.needs,
          품목코드: {
            ...code,
            default: DEFAULT_CODE,
            acquire: acquire(lookupStep),
          },
        },
      });
    });

  const askCancel = (env: Env): Promise<SopTurnResult> =>
    turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문 취소해 주세요'),
    );

  const respond = (
    env: Env,
    result: SopTurnResult,
    answer: { decision: 'confirm' | 'modify'; changes?: Row },
  ): Promise<SopTurnResult> => {
    const [card] = result.reply.cards;
    return turn(env, checkpoint(result.state), {
      kind: 'confirmation',
      caseId: card.caseId,
      actionId: card.actionId,
      version: card.version,
      ...answer,
    });
  };

  const sentCodes = (env: Env): unknown[] =>
    env.ports.tools
      .callsTo('orders.cancel')
      .map((call) => call.args['itemCode']?.value);

  it('확인 카드 · LLM 입력 · 추적에는 싣지 않고 보류 action 에 남겨 그 값으로 실행한다', async () => {
    const env = withDefault();
    const asked = await askCancel(env);

    expect(asked.outcome).toBe('awaiting_confirm');
    expect(asked.state.cases[0].values['품목코드']).toEqual({
      value: DEFAULT_CODE,
      source: 'default',
      internal: true,
    });
    expect(asked.state.cases[0].pendingAction?.params['itemCode']).toEqual({
      value: DEFAULT_CODE,
      source: 'default',
      label: 'itemCode',
      aiGenerated: false,
      needsReview: false,
      internal: true,
    });
    // 카드에는 주문번호만 남는다. 카드 요약과 응답 재료를 실제로 만든 턴이어야 아래 단언이 뜻을 갖는다.
    expect(JSON.stringify(asked.reply.cards)).toContain('A100');
    expect(env.ports.llm.callsOf('compose', 'card_summary')).toHaveLength(1);
    expect(env.ports.llm.callsOf('compose', 'reply')).toHaveLength(1);
    expectNoCodeLeak(env, asked);

    await respond(env, asked, { decision: 'confirm' });

    expect(sentCodes(env)).toEqual([DEFAULT_CODE]);
    expect(
      JSON.stringify(env.ports.llm.calls.map((call) => call.request)),
    ).not.toContain(CODE_MARK);
  });

  it('카드에서 뺀 값이라 수정 응답의 changes 로 바꾸지 않는다', async () => {
    const env = withDefault();
    const asked = await askCancel(env);

    const modified = await respond(env, asked, {
      decision: 'modify',
      changes: { itemCode: 'ITEM-1' },
    });

    expect(modified.state.cases[0].values['품목코드']).toEqual({
      value: DEFAULT_CODE,
      source: 'default',
      internal: true,
    });
    expect(modified.state.cases[0].origin.discarded).toBeUndefined();

    // 이어서 확정하면 기본값 그대로 실행한다.
    await respond(env, modified, { decision: 'confirm' });
    expect(sentCodes(env)).toEqual([DEFAULT_CODE]);
  });

  it('action 이 거절하면 버려서 같은 턴에 다시 채우지 않고 응답 재료에도 싣지 않는다', async () => {
    const env = withDefault((lookupStep) => [lookupStep, 'default', 'ask']);
    env.ports.tools.handlers['orders.cancel'] = () =>
      toolFail('not_found', 'ORDER_NOT_FOUND');
    const asked = await askCancel(env);
    // 확인을 누르는 턴에는 고를 행이 있어서 버린 값을 목록과 함께 묻는다.
    env.rows = [SHIRT, SOCKS];
    // 주문번호는 조회로 확인한 값(`api`)이라 남는다. 버릴 값은 기본값 하나다.
    const rejected = await respond(env, asked, { decision: 'confirm' });

    expect(sentCodes(env)).toEqual([DEFAULT_CODE]);
    expect(rejected.outcome).toBe('asking');
    expect(rejected.state.cases[0].asking?.needs).toMatchObject([
      { need: '품목코드' },
    ]);
    expect(rejected.state.cases[0].values).not.toHaveProperty('품목코드');
    expect(env.ports.llm.callsOf('compose', 'reply')).toHaveLength(2);
    expect(
      JSON.stringify(env.ports.llm.calls.map((call) => call.request)),
    ).not.toContain(CODE_MARK);
    expect(JSON.stringify(rejected.reply)).not.toContain(CODE_MARK);
  });

  // 같은 획득 순서에서 고객이 품목코드를 말하지 않으면 기본값이 들어오고 그 값에는 표시가 붙는다.
  it.each([
    ['A100 주문의 ITEM-7 취소해 주세요', { value: 'ITEM-7', source: 'user' }],
    [
      'A100 주문 취소해 주세요',
      { value: DEFAULT_CODE, source: 'default', internal: true },
    ],
  ])(
    '고객의 말에서 얻은 값에는 표시를 붙이지 않고 기본값에는 붙인다: %s',
    async (text, expected) => {
      const env = withDefault((lookupStep) => [
        'extract',
        lookupStep,
        'default',
      ]);
      env.ports.llm.extractPatterns = {
        주문번호: /A\d{3}/,
        품목코드: /ITEM-\d/,
      };

      const result = await turn(
        env,
        createInitialSopRunnerState(),
        message(text),
      );

      const { evidence: _evidence, ...stored } =
        result.state.cases[0].values['품목코드'];
      expect(stored).toEqual(expected);
      expect(JSON.stringify(result.reply.cards).includes(expected.value)).toBe(
        !('internal' in expected),
      );
    },
  );
});

/**
 * 응답 작성 재료의 요청 건 값과 작성 단계의 재료에도 내부용 값 대신 고른 행을 넣는다.
 * 근거: NERV `CLE-SOP-TURN-VALID-ACCESS` 「LLM 에 넘기는 데이터」, `CLE-SOP-TURN-LLM` 「응답 작성」,
 * `CLE-SOP-TURN-HITL-CARD` 「고른 행 표시」, Task `CLE-T-DVWQR3`.
 */
describe('목록 고르기 — 응답 작성 · 작성 단계 재료의 고른 행', () => {
  const SOCKS_ROW = { name: '양말', qty: 2 };

  /** 마지막 응답 작성 호출에서 첫 요청 건의 값. */
  function replyCaseValues(env: Env): Record<string, unknown> {
    const calls = env.ports.llm.callsOf('compose', 'reply');
    const materials = (calls[calls.length - 1].request as SopComposeRequest)
      .materials as { cases: { values: Record<string, unknown> }[] };
    return materials.cases[0].values;
  }

  it('응답 작성 재료의 요청 건 값에는 확인 카드 턴과 실행 턴 모두 내부용 값 대신 고른 행을 넣는다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문의 양말 취소해 주세요'),
    );
    expect(first.outcome).toBe('awaiting_confirm');
    expect(replyCaseValues(env)).toEqual({
      주문번호: { value: 'A100' },
      상태: { value: '결제완료' },
      품목코드: { value: SOCKS_ROW },
    });
    expectNoCodeLeak(env, first);

    const [card] = first.reply.cards;
    const confirmed = await turn(env, checkpoint(first.state), {
      kind: 'confirmation',
      caseId: card.caseId,
      actionId: card.actionId,
      version: card.version,
      decision: 'confirm',
    });
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(1);
    expect(replyCaseValues(env)['품목코드']).toEqual({ value: SOCKS_ROW });
    // 실행 인자를 싣는 `tool_call` 추적에는 내부용 값이 실리므로 LLM 입력과 응답만 본다.
    expect(
      JSON.stringify(env.ports.llm.calls.map((call) => call.request)),
    ).not.toContain(CODE_MARK);
    expect(JSON.stringify(confirmed.reply)).not.toContain(CODE_MARK);
  });

  it('고른 행이 없는 내부용 값은 응답 작성 재료에서 빼기만 한다', async () => {
    const env = setup();
    const first = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문의 양말 취소해 주세요'),
    );
    const state = checkpoint(first.state);
    // 고른 행을 남기기 전에 저장한 체크포인트처럼 고른 행이 없는 내부용 값.
    Reflect.deleteProperty(state.cases[0].values['품목코드'], 'pickedRow');
    env.ports.llm.calls.length = 0;

    await turn(env, state, message('네 그렇게 해 주세요'));

    expect(replyCaseValues(env)).not.toHaveProperty('품목코드');
    expect(
      JSON.stringify(env.ports.llm.calls.map((call) => call.request)),
    ).not.toContain(CODE_MARK);
  });

  it('작성 단계의 재료(compose.from)에 목록에서 고른 내부용 값이 있으면 그 자리에 고른 행을 넣는다', async () => {
    const env = setup(undefined, (input) => {
      const cancel = (
        input.procedures as { id: string; needs: Record<string, unknown> }[]
      ).find((procedure) => procedure.id === 'cancel')!;
      editProcedure(input, 'cancel', {
        needs: {
          ...cancel.needs,
          취소사유: {
            type: { kind: 'string' },
            description: '취소 사유',
            acquire: ['compose'],
            compose: { from: ['품목코드', '주문번호'], maxLength: 100 },
          },
        },
      });
    });
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문의 양말 취소해 주세요'),
    );

    const [needText] = env.ports.llm.callsOf('compose', 'need_text');
    expect((needText.request as SopComposeRequest).materials['from']).toEqual({
      품목코드: SOCKS_ROW,
      주문번호: 'A100',
    });
    expectNoCodeLeak(env, result);
  });

  it('작성 재료 항목은 collected. 를 떼고 값 이름으로 찾는다. conversation · 다시 적은 값 · 없는 값은 재료에 넣지 않는다', async () => {
    const env = setup(undefined, (input) => {
      const cancel = (
        input.procedures as { id: string; needs: Record<string, unknown> }[]
      ).find((procedure) => procedure.id === 'cancel')!;
      editProcedure(input, 'cancel', {
        needs: {
          ...cancel.needs,
          취소사유: {
            type: { kind: 'string' },
            description: '취소 사유',
            acquire: ['compose'],
            compose: {
              from: [
                'conversation',
                'collected.품목코드',
                '주문번호',
                'collected.주문번호',
                'collected.없는값',
              ],
              maxLength: 100,
            },
          },
        },
      });
    });
    const result = await turn(
      env,
      createInitialSopRunnerState(),
      message('A100 주문의 양말 취소해 주세요'),
    );

    const [needText] = env.ports.llm.callsOf('compose', 'need_text');
    const request = needText.request as SopComposeRequest;
    expect(request.materials['from']).toEqual({
      품목코드: SOCKS_ROW,
      주문번호: 'A100',
    });
    expectNoCodeLeak(env, result);
  });
});

/**
 * 확인 카드를 낸 뒤 DB 에 저장된 체크포인트. 키 이름과 구조를 글자 그대로 적는다. `checkpoint()` 처럼 지금 코드로
 * 저장했다 읽으면 저장과 읽기가 함께 바뀐 것을 찾지 못한다. 이 모양이 바뀌면 답을 기다리던 실행이 배포 뒤에
 * 이어지지 않는다(Task `CLE-T-3JF029`).
 *
 * `mark` 는 응답에서 읽은 값의 표시다. 표시가 생기기 전에 저장된 체크포인트에는 없다(Task `CLE-T-C1GEEQ`).
 */
function storedAwaitingConfirm(
  mark: { readFromResponse?: true } = {},
): Record<string, unknown> {
  const picked = { name: '양말', qty: 2 };
  return {
    lastVersion: 1,
    cases: [
      {
        id: 'c1',
        concept: 'inq.cancel',
        dependsOn: null,
        origin: { turn: 1, text: 'A100 주문의 양말 취소해 주세요' },
        procedureId: 'cancel',
        completedProcedureId: null,
        requested: null,
        stated: 'cancel',
        values: {
          주문번호: {
            value: 'A100',
            source: 'api',
            evidence: { start: 0, end: 4 },
          },
          상태: { value: '결제완료', source: 'api', ...mark },
          품목코드: {
            value: 'ITEM-2',
            source: 'api',
            ...mark,
            internal: true,
            pickedRow: picked,
          },
        },
        path: [{ procedureId: 'cancel', kind: 'entry', turn: 1 }],
        status: 'awaiting_confirm',
        counters: { reentries: 0, reasks: {}, retries: 0, actionSeq: 1 },
        asking: null,
        pendingChoice: null,
        pendingAction: {
          id: 'a1',
          procedureId: 'cancel',
          toolContractId: 'orders.cancel',
          effect: 'update',
          params: {
            orderNo: {
              value: 'A100',
              source: 'api',
              label: 'orderNo',
              aiGenerated: false,
              needsReview: false,
            },
            itemCode: {
              value: 'ITEM-2',
              source: 'api',
              ...mark,
              label: 'itemCode',
              aiGenerated: false,
              needsReview: false,
              internal: true,
              pickedRow: picked,
            },
          },
          level: 'confirm',
          raisedBy: null,
          version: 1,
          checks: [],
          summary: '[card_summary]',
          summaryMissing: false,
          targetKey: ['A100'],
          api: null,
        },
        actions: [],
        handoff: null,
        waitingLock: null,
      },
    ],
    locks: [{ classId: 'Order', value: 'A100', caseId: 'c1' }],
    counters: { turns: 1, sessionLlmCalls: 5, caseSeq: 1 },
    history: [
      { role: 'customer', text: 'A100 주문의 양말 취소해 주세요' },
      { role: 'agent', text: '[reply]' },
    ],
    pendingInput: 'confirmation',
  };
}

describe('내부용 값이 든 저장된 체크포인트', () => {
  const answer = (decision: 'confirm' | 'modify'): SopTurnInput => ({
    kind: 'confirmation',
    caseId: 'c1',
    actionId: 'a1',
    version: 1,
    decision,
  });

  it('확인 카드를 낸 턴은 적어 둔 모양 그대로 저장한다', async () => {
    const first = await turn(
      setup(),
      createInitialSopRunnerState(),
      message('A100 주문의 양말 취소해 주세요'),
    );

    expect(
      JSON.parse(JSON.stringify(serializeSopRunnerState(first.state))),
    ).toEqual(storedAwaitingConfirm({ readFromResponse: true }));
  });

  it('응답에서 읽은 값의 표시는 저장했다 읽어도 남아 실행기 인자까지 가고 추적에는 싣지 않는다', async () => {
    const env = setup();
    const result = await turn(
      env,
      readSopRunnerState(storedAwaitingConfirm({ readFromResponse: true }))!,
      answer('confirm'),
    );

    // 주문번호는 고객이 적은 값이라 조회로 확인됐어도 표시가 없다.
    expect(
      env.ports.tools.callsTo('orders.cancel').map((call) => call.args),
    ).toEqual([
      {
        orderNo: { value: 'A100', source: 'api' },
        itemCode: { value: 'ITEM-2', source: 'api', readFromResponse: true },
      },
    ]);
    expect(JSON.stringify(result.trace)).not.toContain('readFromResponse');
  });

  it('이어서 확정하면 저장된 내부용 값으로 조건을 다시 판정하고 실행한다', async () => {
    const env = setup(undefined, (input) =>
      editProcedure(input, 'cancel', {
        condition: { '==': [{ var: '품목코드' }, 'ITEM-2'] },
      }),
    );
    const result = await turn(
      env,
      readSopRunnerState(storedAwaitingConfirm())!,
      answer('confirm'),
    );

    expect(
      env.ports.tools.callsTo('orders.cancel').map((call) => call.args),
    ).toEqual([
      {
        orderNo: { value: 'A100', source: 'api' },
        itemCode: { value: 'ITEM-2', source: 'api' },
      },
    ]);
    expect(
      JSON.stringify(env.ports.llm.calls.map((call) => call.request)),
    ).not.toContain(CODE_MARK);
    expect(JSON.stringify(result.reply)).not.toContain(CODE_MARK);
  });

  it('이어서 수정하면 저장된 요청 건 값으로 보류 action 을 다시 만들고 카드에는 고른 행을 보인다', async () => {
    const env = setup();
    const result = await turn(
      env,
      readSopRunnerState(storedAwaitingConfirm())!,
      answer('modify'),
    );

    expect(env.ports.tools.callsTo('orders.items')).toHaveLength(0);
    expect(
      result.state.cases[0].pendingAction?.params['itemCode'],
    ).toMatchObject({
      value: 'ITEM-2',
      internal: true,
      pickedRow: { name: '양말', qty: 2 },
    });
    expect(result.reply.cards[0].params['itemCode']?.value).toBe('양말 · 2');
    expectNoCodeLeak(env, result);
  });
});
