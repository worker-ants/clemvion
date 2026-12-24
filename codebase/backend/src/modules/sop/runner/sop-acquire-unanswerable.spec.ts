import {
  createInitialSopRunnerState,
  readSopRunnerState,
  serializeSopRunnerState,
} from './sop-runner-state';
import { runTurn, type SopTurnResult } from './sop-run-turn';
import type { SopToolErrorClass } from './sop-runner.ports';
import type {
  SopRunnerState,
  SopTurnContext,
  SopTurnInput,
} from './sop-runner.types';
import {
  fakePorts,
  type FakePorts,
  testContext,
  toolFail,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';

/**
 * 고객이 무엇을 적어도 채워지지 않는 값은 묻지 않는다.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「답할 수 없는 값」, Task `CLE-T-2CTR51`.
 */

type Need = Record<string, unknown>;

const SHIRT = { name: '티셔츠' };
const SOCKS = { name: '양말' };

const TEXT = { kind: 'string' };
const said = (extra: Need = {}): Need => ({
  type: TEXT,
  acquire: ['extract', 'ask'],
  ...extra,
});
/** 주문번호로 부르는 품목 목록 */
const LIST = {
  api: 'orders.items',
  params: { orderNo: '주문번호' },
  path: 'rows',
  select: true,
  pick: 'name',
};
/** 로그인한 고객으로 부르는 최근 상품 목록 */
const RECENT = {
  api: 'items.recent',
  params: { userId: '$principal.userId' },
  path: 'rows',
  select: true,
  pick: 'name',
};
const picked = (...acquire: unknown[]): Need => ({ type: TEXT, acquire });
/** 조회가 성공해야 채워지는 값. 성공하면 주문번호는 조회로 확인한 값이 되어 버려지지 않는다. */
const STATUS: Need = {
  type: TEXT,
  acquire: [
    { api: 'orders.get', params: { orderNo: '주문번호' }, path: 'status' },
  ],
};

/** 취소 문의를 받으면 action 없는 절차로 들어가 `needs` 를 채운다. */
function setup(
  needs: Record<string, Need>,
  extra: Need = {},
  edit?: (input: Parameters<typeof editProcedure>[0]) => void,
): FakePorts {
  const ports = fakePorts(
    runnerBook((input) => {
      const listTool = {
        type: 'read',
        requiredRoles: [],
        output: {},
        rows: { name: TEXT },
      };
      (input.tools as unknown[]).push(
        { ...listTool, id: 'orders.items', input: { orderNo: TEXT } },
        { ...listTool, id: 'items.recent', input: { userId: TEXT } },
      );
      editProcedure(input, 'cancel', {
        condition: undefined,
        unavailable: undefined,
        automation: undefined,
        action: undefined,
        outputs: undefined,
        next: undefined,
        needs,
        ...extra,
      });
      edit?.(input);
    }),
  );
  ports.llm.classifyBy.concept = (request) => ({
    primary: request.candidates.some(({ id }) => id === 'inq.cancel')
      ? 'inq.cancel'
      : null,
    others: [],
  });
  ports.llm.classifyBy.list_pick = (request) => ({
    primary:
      request.candidates.find(({ label }) =>
        [SHIRT.name, SOCKS.name].some(
          (name) => request.utterance.includes(name) && label.includes(name),
        ),
      )?.id ?? null,
    others: [],
  });
  ports.llm.extractPatterns = {
    주문번호: /A\d{3}/,
    사유: /단순 변심/,
    품목: /모자/,
  };
  ports.tools.handlers['orders.get'] = () => toolOk({ status: '결제완료' });
  ports.tools.handlers['orders.items'] = () => toolOk({ rows: [] });
  ports.tools.handlers['items.recent'] = () => toolOk({ rows: [] });
  return ports;
}

const send = (
  ports: FakePorts,
  input: SopTurnInput | string,
  state: SopRunnerState = createInitialSopRunnerState(),
  context: Partial<SopTurnContext> = {},
): Promise<SopTurnResult> =>
  runTurn(
    readSopRunnerState(
      JSON.parse(JSON.stringify(serializeSopRunnerState(state))) as unknown,
    )!,
    typeof input === 'string' ? { kind: 'message', text: input } : input,
    testContext(context),
    ports,
  );

const askedNeeds = (result: SopTurnResult): string[] =>
  (result.state.cases[0].asking?.needs ?? []).map(({ need }) => need);

const itemCalls = (ports: FakePorts): number =>
  ports.tools.callsTo('orders.items').length;

const UNANSWERABLE = {
  reason: 'validation_failed',
  detail: { need: '품목', reason: 'unanswerable' },
};

describe('목록에서만 고르는 값인데 고를 행이 없을 때', () => {
  it('목록이 비었으면 묻지 않고 그 턴에 validation_failed 로 넘긴다', async () => {
    const ports = setup({ 주문번호: said(), 품목: picked(LIST, 'ask') });

    const result = await send(ports, 'A100 취소해 주세요');

    expect(itemCalls(ports)).toBe(1);
    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject(UNANSWERABLE);
    expect(result.handoff?.detail).toEqual(UNANSWERABLE.detail);
    expect(result.state.cases[0].counters.reasks).toEqual({});
  });

  it.each<SopToolErrorClass>(['not_found', 'invalid_input'])(
    '조회가 %s 를 주고 입력이 남아 있으면 묻지 않고 넘긴다',
    async (errorClass) => {
      const ports = setup({
        주문번호: said(),
        상태: STATUS,
        품목: picked(LIST, 'ask'),
      });
      ports.tools.handlers['orders.items'] = () =>
        toolFail(errorClass, 'REJECTED');

      const result = await send(ports, 'A100 취소해 주세요');

      expect(result.state.cases[0].values['주문번호']).toMatchObject({
        value: 'A100',
        source: 'api',
      });
      expect(result.handoff).toMatchObject({
        reason: 'validation_failed',
        detail: {
          need: '품목',
          reason: 'unanswerable',
          errorClass,
          code: 'REJECTED',
        },
      });
    },
  );

  it('실패한 조회 뒤에 부른 조회가 빈 목록을 줘도 실패의 errorClass 와 code 를 남긴다', async () => {
    const ports = setup({
      주문번호: said(),
      상태: STATUS,
      품목: picked(LIST, RECENT, 'ask'),
    });
    ports.tools.handlers['orders.items'] = () =>
      toolFail('not_found', 'REJECTED');

    const result = await send(ports, 'A100 취소해 주세요');

    expect(result.handoff?.detail).toEqual({
      ...UNANSWERABLE.detail,
      errorClass: 'not_found',
      code: 'REJECTED',
    });
  });

  it('함께 물을 다른 값이 있으면 그 값만 묻고, 답을 받은 턴에 조회를 다시 부른다', async () => {
    const ports = setup({
      주문번호: said(),
      품목: picked(LIST, 'ask'),
      사유: said(),
    });

    const first = await send(ports, 'A100 취소해 주세요');

    expect(first.outcome).toBe('asking');
    expect(askedNeeds(first)).toEqual(['사유']);
    expect(first.state.cases[0].counters.reasks).toEqual({ 사유: 1 });

    const before = itemCalls(ports);
    ports.tools.handlers['orders.items'] = () =>
      toolOk({ rows: [SHIRT, SOCKS] });
    const second = await send(ports, '단순 변심이에요', first.state);

    expect(itemCalls(ports)).toBeGreaterThan(before);
    expect(second.state.cases[0].values['사유']).toMatchObject({
      value: '단순 변심',
    });
    expect(second.state.cases[0].asking?.needs).toEqual([
      { need: '품목', offered: [SHIRT, SOCKS] },
    ]);
  });

  it('답을 받은 턴에도 목록이 비어 있으면 그때 넘긴다', async () => {
    const ports = setup({
      주문번호: said(),
      품목: picked(LIST, 'ask'),
      사유: said(),
    });
    const first = await send(ports, 'A100 취소해 주세요');

    const second = await send(ports, '단순 변심이에요', first.state);

    expect(second.handoff).toMatchObject(UNANSWERABLE);
  });

  it('절차의 조건이 거짓이면 넘기지 않고 거절한다', async () => {
    const ports = setup(
      { 주문번호: said(), 상태: STATUS, 품목: picked(LIST, 'ask') },
      {
        condition: { '==': [{ var: '상태' }, '결제완료'] },
        unavailable: '배송이 시작돼 취소할 수 없습니다',
      },
    );
    ports.tools.handlers['orders.get'] = () => toolOk({ status: '배송중' });

    const result = await send(ports, 'A100 취소해 주세요');

    expect(result.handoff?.detail).not.toMatchObject({
      reason: 'unanswerable',
    });
    expect(
      result.trace.some(
        ({ type, data }) =>
          type === 'declined' && data.procedureId === 'cancel',
      ),
    ).toBe(true);
  });

  it('절차를 고르기 전에 조건을 풀려고 모으는 값에도 같은 규칙을 쓴다', async () => {
    const ports = setup(
      { 주문번호: said(), 품목: picked(LIST, 'ask') },
      {
        condition: { '==': [{ var: '품목' }, SOCKS.name] },
        unavailable: '양말만 취소할 수 있습니다',
      },
      (input) => {
        editProcedure(input, 'followup', { entry: true });
        (input.ontology as { edges: unknown[] }).edges.push({
          from: 'inq.cancel',
          name: 'handled-by',
          to: 'followup',
        });
      },
    );
    ports.llm.classifyBy.procedure = () => ({ primary: 'ASK', others: [] });

    const result = await send(ports, 'A100 취소해 주세요');

    expect(result.state.cases[0].path).toEqual([]);
    expect(result.handoff).toMatchObject(UNANSWERABLE);
  });
});

it('principal 로 부르는 목록이 비었어도 묻지 않고 넘긴다', async () => {
  const ports = setup({ 품목: picked(RECENT, 'ask') });

  const result = await send(ports, '취소해 주세요');

  expect(ports.tools.callsTo('items.recent')).toHaveLength(1);
  expect(result.handoff).toMatchObject(UNANSWERABLE);
});

it('ask 뒤에 적힌 extract 는 실행하지 않으므로 고객의 말을 읽는 단계로 보지 않는다', async () => {
  const ports = setup({
    주문번호: said(),
    품목: picked(LIST, 'ask', 'extract'),
  });

  const result = await send(ports, 'A100 취소해 주세요');

  expect(result.handoff).toMatchObject(UNANSWERABLE);
});

it('획득 순서에 ask 가 없으면 목록이 비었어도 이유는 no_ask_step 이다', async () => {
  const ports = setup({ 주문번호: said(), 품목: picked(LIST, RECENT) });

  const result = await send(ports, 'A100 취소해 주세요');

  expect(result.handoff).toMatchObject({
    reason: 'validation_failed',
    detail: { need: '품목', reason: 'no_ask_step' },
  });
});

it('ask 가 없는 값이 앞에 있어도 답할 수 없는 값을 넘김 이유로 남긴다', async () => {
  const ports = setup({ 상품: picked(RECENT), 품목: picked(RECENT, 'ask') });

  const result = await send(ports, '취소해 주세요');

  expect(result.handoff?.detail).toEqual(UNANSWERABLE.detail);
});

describe('고객의 답으로 채울 길이 남아 있으면 지금처럼 묻는다', () => {
  it.each(['extract', 'classify'])(
    '획득 순서에 %s 가 있는 값',
    async (step) => {
      const ports = setup({
        주문번호: said(),
        품목: {
          type: { kind: 'enum', values: ['모자', SOCKS.name] },
          acquire: [LIST, step, 'ask'],
        },
      });

      const result = await send(ports, 'A100 취소해 주세요');

      expect(result.outcome).toBe('asking');
      expect(askedNeeds(result)).toEqual(['품목']);
    },
  );

  it('고객이 말한 입력이 버려진 not_found 는 그 입력을 다시 묻는다', async () => {
    const ports = setup({ 주문번호: said(), 품목: picked(LIST, 'ask') });
    ports.tools.handlers['orders.items'] = () =>
      toolFail('not_found', 'ORDER_NOT_FOUND');

    const result = await send(ports, 'A999 취소해 주세요');

    expect(result.state.cases[0].values).not.toHaveProperty('주문번호');
    expect(result.outcome).toBe('asking');
    expect(askedNeeds(result)).toEqual(['주문번호', '품목']);
  });

  it('조회 입력을 아직 받지 못한 값', async () => {
    const ports = setup({ 주문번호: said(), 품목: picked(LIST, 'ask') });

    const result = await send(ports, '취소해 주세요');

    expect(itemCalls(ports)).toBe(0);
    expect(askedNeeds(result)).toEqual(['주문번호', '품목']);
  });

  it('principal 이 없어 목록 조회를 부르지 못한 값', async () => {
    const ports = setup({ 품목: picked(RECENT, 'ask') });

    const result = await send(ports, '취소해 주세요', undefined, {
      principal: null,
    });

    expect(ports.tools.callsTo('items.recent')).toHaveLength(0);
    expect(askedNeeds(result)).toEqual(['품목']);
  });

  it('목록이 아닌 조회가 not_found 를 준 값은 이 규칙의 대상이 아니다', async () => {
    const { api, params, path } = RECENT;
    const ports = setup({ 품목: picked({ api, params, path }, 'ask') });
    ports.tools.handlers['items.recent'] = () =>
      toolFail('not_found', 'REJECTED');

    const result = await send(ports, '취소해 주세요');

    expect(ports.tools.callsTo('items.recent')).toHaveLength(1);
    expect(askedNeeds(result)).toEqual(['품목']);
  });

  it('다른 조회 단계가 고객이 말할 입력을 기다리는 값', async () => {
    const ports = setup({
      주문번호: said(),
      품목: picked(RECENT, LIST, 'ask'),
    });

    const result = await send(ports, '취소해 주세요');

    expect(ports.tools.callsTo('items.recent').length).toBeGreaterThan(0);
    expect(askedNeeds(result)).toEqual(['주문번호', '품목']);
  });

  it.each([
    ['앞의', RECENT, LIST],
    ['뒤의', LIST, RECENT],
  ])('목록이 둘이고 %s 목록에 고를 행이 있는 값', async (_at, ...lists) => {
    const ports = setup({ 주문번호: said(), 품목: picked(...lists, 'ask') });
    ports.tools.handlers['items.recent'] = () => toolOk({ rows: [SOCKS] });

    const result = await send(ports, 'A100 취소해 주세요');

    expect(result.state.cases[0].asking?.needs).toEqual([
      { need: '품목', offered: [SOCKS] },
    ]);
  });
});

it('목록이 모두 비었고 다른 조회가 값을 내지 못했어도 입력이 남아 있으면 넘긴다', async () => {
  const ports = setup({
    주문번호: said(),
    품목: picked(
      LIST,
      { api: 'orders.get', params: { orderNo: '주문번호' }, path: 'gift' },
      'ask',
    ),
  });

  const result = await send(ports, 'A100 취소해 주세요');

  expect(ports.tools.callsTo('orders.get')).toHaveLength(1);
  expect(result.handoff).toMatchObject(UNANSWERABLE);
});
