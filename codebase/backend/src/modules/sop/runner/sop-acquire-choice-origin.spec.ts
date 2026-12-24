import type { SopClassifyRequest, SopExtractRequest } from './sop-runner.ports';
import type { SopRunnerState, SopTurnInput } from './sop-runner.types';
import {
  askedNeeds,
  fakePorts,
  type FakePorts,
  sendViaCheckpoint as send,
  throughCheckpoint,
  toolFail,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';

/**
 * 선택지에 답해 절차에 들어간 턴의 첫 값 획득. 이 턴의 메시지에 없는 값은 요청 건을 연 메시지(`origin`)에서 읽는다.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「값 획득 (4단계)」, Task `CLE-T-8X6H2K`.
 */

type Edit = (input: Parameters<typeof editProcedure>[0]) => void;

const ORDER_NEED = {
  type: { kind: 'string' },
  grounding: 'strict',
  description: '주문번호',
  acquire: ['extract', 'ask'],
};
const LOOK_UP_ORDER = {
  automation: 'auto',
  action: {
    toolId: 'orders.get',
    type: 'read',
    params: { orderNo: '주문번호' },
  },
  outputs: { 주문상태: 'status' },
};
/** 로그인한 고객의 최근 상품 목록에서만 고르는 값 */
const ITEM_NEED = {
  type: { kind: 'string' },
  description: '상품',
  acquire: [
    {
      api: 'items.recent',
      params: { userId: '$principal.userId' },
      path: 'rows',
      select: true,
      pick: 'name',
    },
    'ask',
  ],
};
const ITEMS = [{ name: '티셔츠' }, { name: '양말' }];

function setup(edit?: Edit): FakePorts {
  const ports = fakePorts(
    runnerBook((input) => {
      (input.tools as unknown[]).push({
        id: 'items.recent',
        type: 'read',
        requiredRoles: [],
        input: { userId: { kind: 'string' } },
        output: {},
        rows: { name: { kind: 'string' } },
      });
      editProcedure(input, 'return', {
        needs: { 주문번호: ORDER_NEED },
        ...LOOK_UP_ORDER,
      });
      edit?.(input);
    }),
  );
  // 배송을 물으면 주문 조회, 고장 · 교환 · 반품을 말하면 교환 · 반품 요청이다. 둘 다 말하면 요청 건이 둘 열린다.
  ports.llm.classifyBy.concept = ({ utterance }) => {
    const [primary = null, ...others] = [
      ...(/배송/.test(utterance) ? ['inq.status'] : []),
      ...(/고장|교환|반품/.test(utterance) ? ['inq.change'] : []),
    ];
    return {
      primary,
      others: others.map((id) => ({ id, dependsOn: null })),
    };
  };
  ports.llm.classifyBy.procedure = () => ({ primary: 'ASK', others: [] });
  ports.llm.classifyBy.choice_answer = () => ({
    primary: 'return',
    others: [],
  });
  ports.llm.classifyBy.list_pick = (request) => ({
    primary:
      request.candidates.find(({ label }) =>
        ITEMS.some(
          ({ name }) =>
            request.utterance.includes(name) && label.includes(name),
        ),
      )?.id ?? null,
    others: [],
  });
  ports.llm.extractPatterns = { 주문번호: /A\d{3}/ };
  ports.tools.handlers['orders.get'] = () => toolOk({ status: '배송완료' });
  ports.tools.handlers['items.recent'] = () => toolOk({ rows: ITEMS });
  return ports;
}

const pick = (procedureId: string, caseId = 'c1'): SopTurnInput => ({
  kind: 'choice',
  caseId,
  procedureId,
});

const orderNos = (ports: FakePorts): unknown[] =>
  ports.tools.callsTo('orders.get').map((call) => call.args['orderNo']?.value);

/** 추출이 읽은 고객 메시지 */
const extracted = (ports: FakePorts): string[] =>
  ports.llm
    .callsOf('extract')
    .map((call) => (call.request as SopExtractRequest).utterance);

/** 목록 고르기가 읽은 고객 메시지 */
const listPicked = (ports: FakePorts): string[] =>
  ports.llm
    .callsOf('classify', 'list_pick')
    .map((call) => (call.request as SopClassifyRequest).utterance);

const OPENING = 'A100 상품이 고장 났어요';

const ANSWERS: [string, SopTurnInput | string][] = [
  ['카드로 고르면', pick('return')],
  ['글로 답하면', '반품할게요'],
];

describe('선택지에 답해 절차에 들어간 턴의 첫 값 획득', () => {
  it.each(ANSWERS)(
    '%s 첫 메시지에 적은 주문번호로 바로 조회한다',
    async (_how, answer) => {
      const ports = setup();
      const first = await send(ports, OPENING);
      expect(first.outcome).toBe('awaiting_choice');

      const second = await send(ports, answer, first.state);

      expect(second.state.cases[0]).toMatchObject({ procedureId: 'return' });
      expect(second.reply.asking).toEqual([]);
      expect(second.outcome).toBe('completed');
      expect(
        ports.tools.callsTo('orders.get').map((call) => call.args),
      ).toMatchObject([{ orderNo: { value: 'A100', source: 'user' } }]);
      // 근거 구간은 첫 메시지 안의 위치다.
      expect(second.state.cases[0].values['주문번호'].evidence).toEqual({
        start: 0,
        end: 4,
        from: 'origin',
      });
    },
  );

  it('카드로 고르면 이 턴의 글이 없어 첫 메시지만 읽고, 글로 답하면 답부터 읽는다', async () => {
    const byCard = setup();
    const byText = setup();

    await send(byCard, pick('return'), (await send(byCard, OPENING)).state);
    await send(byText, '반품할게요', (await send(byText, OPENING)).state);

    expect(extracted(byCard)).toEqual([OPENING]);
    expect(extracted(byText)).toEqual(['반품할게요', OPENING]);
  });

  it('답에 적은 값이 있으면 그 값을 쓰고 첫 메시지는 읽지 않는다', async () => {
    const ports = setup();
    const first = await send(ports, OPENING);

    const second = await send(ports, 'A200 을 반품할게요', first.state);

    expect(orderNos(ports)).toEqual(['A200']);
    expect(extracted(ports)).toEqual(['A200 을 반품할게요']);
    expect(second.state.cases[0].values['주문번호'].evidence).toEqual({
      start: 0,
      end: 4,
    });
  });

  it('이미 채워진 값은 다시 읽지 않는다', async () => {
    const ports = setup();
    const { state } = await send(ports, OPENING);
    state.cases[0].values['주문번호'] = { value: 'A300', source: 'user' };

    await send(ports, pick('return'), state);

    expect(orderNos(ports)).toEqual(['A300']);
    expect(extracted(ports)).toEqual([]);
  });

  it.each(ANSWERS)(
    '%s 첫 메시지에 값이 없을 때 지금처럼 묻는다',
    async (_how, answer) => {
      const ports = setup();
      const first = await send(ports, '상품이 고장 났어요');

      const second = await send(ports, answer, first.state);

      expect(second.outcome).toBe('asking');
      expect(askedNeeds(second)).toEqual(['주문번호']);
      expect(ports.tools.callsTo('orders.get')).toEqual([]);
    },
  );

  it('조건으로 뺀 후보를 말로 골라 들어가도 첫 메시지를 읽는다', async () => {
    // 반품은 기준일에서 14일이 지나야 할 수 있다. 첫 턴은 14일이 되기 전이라 후보에서 빠진다.
    const ports = setup((input) => {
      (input.procedures as unknown[]).push({
        id: 'repair',
        label: '수리',
        entry: true,
      });
      (input.ontology as { edges: unknown[] }).edges.push({
        from: 'inq.change',
        name: 'handled-by',
        to: 'repair',
      });
      editProcedure(input, 'return', {
        condition: { '>=': [{ daysSince: { var: '기준일' } }, 14] },
        unavailable: '2주가 지나야 반품할 수 있습니다',
        needs: {
          주문번호: ORDER_NEED,
          기준일: {
            type: { kind: 'string' },
            acquire: ['default'],
            default: '2026-12-01',
          },
        },
      });
    });
    const first = await send(ports, OPENING);
    expect(first.state.cases[0].pendingChoice).toMatchObject({
      options: ['exchange', 'repair'],
      excluded: ['return'],
    });
    ports.clock.now = () => new Date('2026-12-16T00:00:00.000Z');

    const second = await send(ports, '그래도 반품할래요', first.state);

    expect(second.state.cases[0]).toMatchObject({ procedureId: 'return' });
    expect(orderNos(ports)).toEqual(['A100']);
    expect(second.outcome).toBe('completed');
  });

  it('분류하는 값도 이 턴의 메시지에서 고르지 못하면 첫 메시지에서 고른다', async () => {
    const ports = setup((input) =>
      editProcedure(input, 'return', {
        action: undefined,
        automation: undefined,
        outputs: undefined,
        needs: {
          사유: {
            type: { kind: 'enum', values: ['고장', '변심'] },
            acquire: ['classify', 'ask'],
          },
        },
      }),
    );
    ports.llm.classifyBy.need = ({ utterance }) => ({
      primary: utterance.includes('고장') ? '고장' : null,
      others: [],
    });
    const first = await send(ports, OPENING);

    const second = await send(ports, '반품할게요', first.state);

    expect(second.state.cases[0].values['사유']).toMatchObject({
      value: '고장',
      source: 'user-classified',
    });
  });
});

it('절차를 마치고 같은 턴에 다음 절차로 넘어가면 그 절차에서는 고객 메시지를 읽지 않는다', async () => {
  const ports = setup((input) => {
    editProcedure(input, 'return', { next: ['followup'] });
    editProcedure(input, 'followup', {
      automation: 'auto',
      needs: {
        증상: {
          type: { kind: 'string' },
          required: false,
          acquire: ['extract'],
        },
      },
    });
  });
  ports.llm.extractPatterns['증상'] = /고장/;
  const first = await send(ports, OPENING);

  const second = await send(ports, pick('return'), first.state);

  expect(second.state.cases[0].path.map((step) => step.kind)).toEqual([
    'entry',
    'forward',
  ]);
  expect(extracted(ports)).toEqual([OPENING]);
  expect(second.state.cases[0].values).not.toHaveProperty('증상');
});

describe('앞 요청이 끝나기를 기다린 요청 건', () => {
  const REASON = '단순 변심';
  const text = (order: string) =>
    `${order}배송 언제 와요? 받으면 ${REASON}으로 반품할게요`;
  const span = (utterance: string) => ({
    start: utterance.indexOf(REASON),
    end: utterance.indexOf(REASON) + REASON.length,
  });

  /** 주문 조회(c1)가 끝나야 반품(c2)을 본다. 반품은 사유를 알아야 조건을 판정한다. */
  function chained(): FakePorts {
    const ports = setup((input) =>
      editProcedure(input, 'return', {
        condition: { '==': [{ var: '사유' }, REASON] },
        unavailable: '단순 변심만 반품할 수 있습니다',
        needs: {
          사유: { type: { kind: 'string' }, acquire: ['extract', 'ask'] },
        },
        action: undefined,
        automation: undefined,
        outputs: undefined,
      }),
    );
    ports.llm.extractPatterns['사유'] = new RegExp(REASON);
    ports.llm.classifyBy.concept = ({ utterance }) =>
      utterance.includes('배송')
        ? {
            primary: 'inq.status',
            others: [{ id: 'inq.change', dependsOn: 'inq.status' }],
          }
        : { primary: null, others: [] };
    return ports;
  }

  it('같은 턴에 처리하면 근거 구간은 이 턴의 메시지 안의 위치다', async () => {
    const utterance = text('A100 ');

    const result = await send(chained(), utterance);

    expect(result.state.cases[1].values['사유'].evidence).toEqual(
      span(utterance),
    );
  });

  it('다음 턴에 처리하면 근거 구간이 요청 건을 연 메시지 안의 위치라고 남긴다', async () => {
    const ports = chained();
    const utterance = text('');
    const first = await send(ports, utterance);
    expect(first.state.cases[1]).toMatchObject({ status: 'pending' });

    const second = await send(ports, 'A100 이요', first.state);

    const evidence = { ...span(utterance), from: 'origin' };
    expect(second.state.cases[1].values['사유'].evidence).toEqual(evidence);
    // 다음 턴은 저장했다 읽은 상태로 시작한다.
    const restored = throughCheckpoint(second.state);
    expect(restored.cases[1].values['사유'].evidence).toEqual(evidence);
  });
});

describe('첫 메시지가 여러 요청을 열었을 때', () => {
  /** 한 메시지로 주문 조회(c1)와 교환 · 반품(c2)을 함께 연다. 추출은 초점의 요청에 맞는 주문번호를 낸다. */
  async function openTwo(edit?: Edit) {
    const ports = setup(edit);
    ports.llm.extractBy = ({ utterance, fields, focus }) => {
      const pattern =
        focus?.conceptLabel === '교환 · 반품'
          ? /A\d{3}(?= 은 고장)/
          : /A\d{3}(?= 배송)/;
      const found = pattern.exec(utterance);
      return {
        values: found
          ? {
              [fields[0].name]: {
                value: found[0],
                evidence: [found.index, found.index + found[0].length],
              },
            }
          : {},
      };
    };
    const first = await send(
      ports,
      'A100 배송 언제 와요? 양말 A200 은 고장 났어요',
    );
    expect(first.state.cases).toMatchObject([
      { id: 'c1', values: { 주문번호: { value: 'A100' } } },
      { id: 'c2', status: 'awaiting_choice', values: {} },
    ]);
    return { ports, first };
  }

  it('초점을 넘겨 그 요청 건의 값만 읽는다', async () => {
    const { ports, first } = await openTwo();
    expect(orderNos(ports)).toEqual(['A100']);

    const second = await send(ports, pick('return', 'c2'), first.state);

    expect(orderNos(ports)).toEqual(['A100', 'A200']);
    expect(second.state.cases[0].values['주문번호']).toMatchObject({
      value: 'A100',
    });
    expect(ports.llm.callsOf('extract').at(-1)?.request).toMatchObject({
      focus: { conceptLabel: '교환 · 반품', procedureLabel: '반품' },
    });
  });

  it('첫 메시지로는 목록에서 고르지 않고 목록을 보여 준다', async () => {
    const { ports, first } = await openTwo((input) =>
      editProcedure(input, 'return', {
        needs: { 상품: ITEM_NEED },
        action: undefined,
        automation: undefined,
        outputs: undefined,
      }),
    );

    const second = await send(ports, pick('return', 'c2'), first.state);

    expect(listPicked(ports)).toEqual([]);
    expect(second.state.cases[1].asking?.needs).toEqual([
      { need: '상품', offered: ITEMS },
    ]);
  });

  it('다른 턴에 연 요청 건의 값은 읽지 않는다', async () => {
    const ports = setup();
    const first = await send(ports, 'A100 배송 언제 와요?');
    const second = await send(ports, '상품이 고장 났어요', first.state);
    expect(second.state.cases.at(-1)).toMatchObject({
      status: 'awaiting_choice',
    });
    const caseId = second.state.cases.at(-1)!.id;

    const third = await send(ports, pick('return', caseId), second.state);

    expect(orderNos(ports)).toEqual(['A100']);
    expect(third.outcome).toBe('asking');
    expect(third.state.cases.at(-1)!.values).not.toHaveProperty('주문번호');
  });
});

it('첫 메시지가 요청 하나만 열었으면 첫 메시지로 목록에서 고른다', async () => {
  const ports = setup((input) =>
    editProcedure(input, 'return', {
      needs: { 상품: ITEM_NEED },
      action: undefined,
      automation: undefined,
      outputs: undefined,
    }),
  );
  const first = await send(ports, '양말이 고장 났어요');

  const second = await send(ports, '반품할게요', first.state);

  // 같은 목록이라도 메시지마다 한 번씩 판단한다.
  expect(listPicked(ports)).toEqual(['반품할게요', '양말이 고장 났어요']);
  expect(second.state.cases[0].values['상품']).toMatchObject({
    value: '양말',
    source: 'api',
  });
});

it('앞 턴에 다른 요청 건을 열었어도 연 메시지로 목록에서 고른다', async () => {
  const ports = setup((input) =>
    editProcedure(input, 'return', {
      needs: { 상품: ITEM_NEED },
      action: undefined,
      automation: undefined,
      outputs: undefined,
    }),
  );
  const first = await send(ports, 'A100 배송 언제 와요?');
  const second = await send(ports, '양말이 고장 났어요', first.state);
  expect(second.state.cases).toMatchObject([
    { id: 'c1', origin: { turn: first.state.cases[0].origin.turn } },
    { id: 'c2', status: 'awaiting_choice' },
  ]);

  const third = await send(ports, pick('return', 'c2'), second.state);

  expect(listPicked(ports)).toEqual(['양말이 고장 났어요']);
  expect(third.state.cases[1].values['상품']).toMatchObject({
    value: '양말',
    source: 'api',
  });
});

describe('버린 값을 첫 메시지에서 다시 만들지 않는다', () => {
  it.each(ANSWERS)(
    '%s 실행기가 거절한 주문번호로 다시 조회하지 않고 묻는다',
    async (_how, answer) => {
      const ports = setup();
      ports.tools.handlers['orders.get'] = () =>
        toolFail('not_found', 'ORDER_NOT_FOUND');
      const first = await send(ports, OPENING);

      const second = await send(ports, answer, first.state);

      expect(orderNos(ports)).toEqual(['A100']);
      expect(second.outcome).toBe('asking');
      expect(askedNeeds(second)).toEqual(['주문번호']);
    },
  );

  it('의미 검증에서 떨어진 값도 같다', async () => {
    const ports = setup((input) =>
      editProcedure(input, 'return', {
        automation: 'confirm',
        needs: {
          주문번호: {
            type: { kind: 'enum', values: ['A100', 'A200'] },
            acquire: ['classify', 'ask'],
          },
        },
      }),
    );
    ports.llm.classifyBy.need = ({ utterance }) => ({
      primary: utterance.includes('A100') ? 'A100' : null,
      others: [],
    });
    ports.llm.judgeBy = () => ({ verdict: 'false', reason: '근거 없음' });
    const first = await send(ports, OPENING);
    const rejected = await send(ports, pick('return'), first.state);
    expect(askedNeeds(rejected)).toEqual(['주문번호']);
    const before = ports.llm.callsOf('classify', 'need').length;

    const last = await send(
      ports,
      pick('return'),
      reopenChoice(rejected.state),
    );

    expect(ports.llm.callsOf('classify', 'need')).toHaveLength(before);
    expect(last.outcome).toBe('asking');
    expect(orderNos(ports)).toEqual([]);
  });

  it('목록 고르기는 막지 않는다. 고른 값은 조회가 준 행에서 읽는다', async () => {
    const ports = setup((input) =>
      editProcedure(input, 'return', {
        automation: 'confirm',
        needs: {
          주문번호: {
            type: { kind: 'enum', values: ITEMS.map(({ name }) => name) },
            acquire: ['classify', ...ITEM_NEED.acquire],
          },
        },
      }),
    );
    ports.llm.classifyBy.need = ({ utterance }) => ({
      primary: utterance.includes('양말') ? '양말' : null,
      others: [],
    });
    ports.llm.judgeBy = () => ({ verdict: 'false', reason: '근거 없음' });
    const first = await send(ports, '양말이 고장 났어요');

    const second = await send(ports, pick('return'), first.state);

    const [item] = second.state.cases;
    expect(item.origin.discarded).toEqual(['주문번호']);
    expect(ports.llm.callsOf('classify', 'need')).toHaveLength(1);
    expect(listPicked(ports)).toEqual(['양말이 고장 났어요']);
    expect(item.values['주문번호']).toMatchObject({
      value: '양말',
      source: 'api',
    });
  });

  it('앞 턴에 실행기가 거절한 값도 같다', async () => {
    const { ports, state } = await rejectedThenChoice();

    const last = await send(ports, pick('return'), state);

    expect(orderNos(ports)).toEqual(['A100']);
    expect(last.outcome).toBe('asking');
    expect(last.state.cases[0].values).not.toHaveProperty('주문번호');
  });

  /** 되묻던 요청 건에 선택지가 다시 나온 상태를 만든다. 조회 결과나 날짜가 바뀌면 이렇게 된다. */
  function reopenChoice(state: SopRunnerState): SopRunnerState {
    const [item] = state.cases;
    item.status = 'awaiting_choice';
    item.asking = null;
    item.pendingChoice = {
      options: ['exchange', 'return'],
      excluded: [],
      version: 1,
    };
    state.pendingInput = 'choice';
    return state;
  }

  /** 첫 턴에 조건을 풀려고 주문번호로 조회하다 거절당해 되묻고, 그 뒤 선택지가 나온다. */
  async function rejectedThenChoice() {
    const ports = setup((input) =>
      editProcedure(input, 'return', {
        condition: { '==': [{ var: '주문상태값' }, '배송완료'] },
        unavailable: '배송이 끝나야 반품할 수 있습니다',
        needs: {
          주문번호: ORDER_NEED,
          주문상태값: {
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
    ports.tools.handlers['orders.get'] = () =>
      toolFail('not_found', 'ORDER_NOT_FOUND');
    const first = await send(ports, OPENING);
    expect(first.outcome).toBe('asking');
    expect(orderNos(ports)).toEqual(['A100']);
    return { ports, state: reopenChoice(first.state) };
  }
});
