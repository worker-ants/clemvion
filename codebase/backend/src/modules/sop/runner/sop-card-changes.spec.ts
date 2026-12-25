import type { SopTurnResult } from './sop-run-turn';
import type { SopCase, SopTurnInput } from './sop-runner.types';
import {
  askedNeeds,
  fakePorts,
  type FakePorts,
  sendViaCheckpoint as send,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';

/**
 * 확인 카드에서 고객이 고친 값을 필요 값 규격으로 검사하는가. 화면은 값을 글로 보낼 수 있다. 웹채팅은 빈 칸을 빈 글로 보내고
 * 수나 불리언으로 바꾸지 못한 글도 그대로 보낸다. 규격에 맞는 값은 그 종류로 바꿔 넣고, 맞지 않는 값은 채우지 않고 다시 얻는다.
 * 선택형 값의 이름 처리는 `sop-value-names.spec.ts` 가, 비운 값을 요청 건을 연 메시지에서 다시 읽지 않는 규칙은
 * `sop-acquire-cleared-values.spec.ts` 가 본다.
 * 근거: NERV `CLE-SOP-TURN-HITL-CARD` 「카드 응답」, Task `CLE-T-9RTVPE` · `CLE-T-XN1APK`.
 */

const ASKED = ['extract', 'ask'];

/** 카드 값의 이름(action 입력)과 필요 값. 고객이 답할 수 있는 종류를 하나씩 둔다. */
const FIELDS = {
  orderNo: ['주문번호', { kind: 'string' }],
  address: ['주소', { kind: 'string' }],
  memo: ['요청사항', { kind: 'text' }],
  quantity: ['수량', { kind: 'number' }],
  date: ['희망일', { kind: 'string' }],
  gift: ['선물포장', { kind: 'boolean' }],
} as const;

type Field = keyof typeof FIELDS;

const OPENING =
  'A100 주소는 서울, 메모는 문앞, 수량은 3, 희망일은 2026-12-30, 포장은 true';

/** 첫 메시지에서 모두 읽은 값 */
const OPENED = {
  orderNo: 'A100',
  address: '서울',
  memo: '문앞',
  quantity: 3,
  date: '2026-12-30',
  gift: true,
};

/** `needs` 는 필요 값 규격에 덧붙이거나 바꿀 칸이다. */
function setup(needs: Record<string, Record<string, unknown>> = {}): FakePorts {
  const book = runnerBook((input) => {
    (input.tools as unknown[]).push({
      id: 'deliveries.update',
      type: 'update',
      requiredRoles: [],
      input: Object.fromEntries(
        Object.entries(FIELDS).map(([field, [name, { kind }]]) => [
          field,
          {
            kind: kind === 'text' ? 'string' : kind,
            optional: needs[name]?.required === false,
          },
        ]),
      ),
      output: { result: { kind: 'string' } },
    });
    editProcedure(input, 'address', {
      needs: Object.fromEntries(
        Object.values(FIELDS).map(([name, type]) => [
          name,
          { type, acquire: ASKED, ...needs[name] },
        ]),
      ),
      action: {
        toolId: 'deliveries.update',
        type: 'update',
        params: Object.fromEntries(
          Object.entries(FIELDS).map(([field, [name]]) => [field, name]),
        ),
        idempotencyKey: ['주문번호'],
      },
    });
  });
  const ports = fakePorts(book);
  ports.llm.classifyBy.concept = () => ({ primary: 'inq.address', others: [] });
  ports.llm.extractPatterns = {
    주문번호: /A\d{3}/,
    주소: /주소는 (\S+),/,
    요청사항: /메모는 (\S+),/,
    수량: /수량은 (\d+)/,
    희망일: /\d{4}-\d{2}-\d{2}/,
    선물포장: /포장은 (true|false)/,
  };
  ports.tools.handlers['deliveries.update'] = () => toolOk({ result: 'ok' });
  return ports;
}

function answerCard(
  shown: SopTurnResult,
  decision: 'confirm' | 'modify',
  changes?: Record<string, unknown>,
): SopTurnInput {
  const [{ caseId, actionId, version }] = shown.reply.cards;
  return {
    kind: 'confirmation',
    caseId,
    actionId,
    version,
    decision,
    ...(changes ? { changes } : {}),
  };
}

const caseOf = (result: SopTurnResult): SopCase => result.state.cases[0];

/** 보류 action 에 실린 값. 카드에 보이고 확정하면 실행 인자가 된다. */
const pendingArgs = (result: SopTurnResult): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(caseOf(result).pendingAction?.params ?? {}).map(
      ([field, param]) => [field, (param as { value?: unknown }).value],
    ),
  );

/** 한 번 실행한 action 의 실제 입력 */
function sentArgs(ports: FakePorts): Record<string, unknown> {
  const calls = ports.tools.callsTo('deliveries.update');
  expect(calls).toHaveLength(1);
  return Object.fromEntries(
    Object.entries(calls[0].args).map(([field, { value }]) => [field, value]),
  );
}

/** 첫 메시지로 카드를 받고 그 카드에서 값을 고친 턴 */
async function modify(
  ports: FakePorts,
  changes: Record<string, unknown>,
): Promise<SopTurnResult> {
  const shown = await send(ports, OPENING);
  expect(shown.outcome).toBe('awaiting_confirm');
  expect(pendingArgs(shown)).toEqual(OPENED);
  return send(ports, answerCard(shown, 'modify', changes), shown.state);
}

const expectNoWrite = (ports: FakePorts): void =>
  expect(ports.tools.callsTo('deliveries.update')).toHaveLength(0);

describe('확인 카드에서 고친 값이 규격에 맞지 않으면 채우지 않고 다시 묻는다', () => {
  it.each<[string, Field, unknown]>([
    ['글을 비운 빈 글', 'address', ''],
    ['글을 공백만 남긴 글', 'address', '  \n '],
    ['글 자리의 null', 'address', null],
    ['글 자리의 객체', 'address', { city: '부산' }],
    ['글 자리의 배열', 'address', ['부산']],
    ['글 자리의 불리언', 'address', true],
    ['엄격한 참조값을 비운 빈 글', 'orderNo', ''],
    ['긴 글을 비운 빈 글', 'memo', ''],
    ['수를 비운 빈 글', 'quantity', ''],
    ['수로 읽을 수 없는 글', 'quantity', '세 개'],
    ['수에서 쉼표만 남긴 글', 'quantity', ','],
    ['쉼표가 천 단위 자리가 아닌 글', 'quantity', '1,5'],
    ['16진수 글', 'quantity', '0x10'],
    ['지수 표기 글', 'quantity', '1e3'],
    ['수 자리의 깨진 JSON', 'quantity', '{"count": 3'],
    ['수 자리의 객체', 'quantity', { count: 3 }],
    ['날짜를 비운 빈 글', 'date', ''],
    ['불리언을 비운 빈 글', 'gift', ''],
    ['불리언으로 읽을 수 없는 글', 'gift', '네'],
    ['불리언 자리의 수', 'gift', 1],
  ])('%s', async (_what, field, given) => {
    const ports = setup();
    const result = await modify(ports, { [field]: given });
    const [name] = FIELDS[field];

    expect(result.outcome).toBe('asking');
    expect(askedNeeds(result)).toEqual([name]);
    expect(caseOf(result).values).not.toHaveProperty(name);
    expectNoWrite(ports);
  });

  it('맞는 값은 넣고 맞지 않는 값만 묻는다', async () => {
    const result = await modify(setup(), {
      address: '부산',
      quantity: '',
      gift: '네',
    });

    expect(askedNeeds(result)).toEqual(['수량', '선물포장']);
    expect(caseOf(result).values).toMatchObject({
      주소: { value: '부산', source: 'user' },
    });
  });

  it('되물은 턴의 답으로 채우고 그 값으로 실행한다', async () => {
    const ports = setup();
    const asked = await modify(ports, { quantity: '세 개' });
    const card = await send(ports, '수량은 5', asked.state);
    expect(card.outcome).toBe('awaiting_confirm');
    await send(ports, answerCard(card, 'confirm'), card.state);

    expect(sentArgs(ports)).toStrictEqual({ ...OPENED, quantity: 5 });
  });
});

describe('확인 카드에서 고친 값이 규격에 맞으면 그 종류로 바꿔 넣는다', () => {
  it.each<[string, Field, unknown, unknown]>([
    ['글', 'address', '부산', '부산'],
    ['글 자리의 수', 'address', 12, '12'],
    ['수', 'quantity', 5, 5],
    ['숫자 글', 'quantity', '5', 5],
    ['쉼표가 있는 숫자 글', 'quantity', '1,000', 1000],
    ['0', 'quantity', 0, 0],
    ['날짜 글', 'date', '2027-01-02', '2027-01-02'],
    ['불리언 거짓', 'gift', false, false],
    ['불리언 글', 'gift', 'false', false],
  ])('%s', async (_what, field, given, stored) => {
    const result = await modify(setup(), { [field]: given });

    expect(result.outcome).toBe('awaiting_confirm');
    expect(pendingArgs(result)).toEqual({ ...OPENED, [field]: stored });
    expect(caseOf(result).values[FIELDS[field][0]]).toEqual({
      value: stored,
      source: 'user',
    });
  });

  // 필요 값의 종류에 날짜가 없다. 날짜는 글이라 형식을 검사하지 못한다.
  it('날짜로 읽을 수 없는 글도 글 종류의 값이면 넣는다', async () => {
    const result = await modify(setup(), { date: '다음 주쯤' });

    expect(pendingArgs(result)).toEqual({ ...OPENED, date: '다음 주쯤' });
  });
});

describe('카드에서 고친 값을 확인하면 추적에 검증 이벤트를 남긴다', () => {
  const checksOf = (result: SopTurnResult): unknown[] =>
    result.trace
      .filter((event) => event.type === 'validation')
      .map((event) => event.data);

  it.each<[string, Field, unknown, string]>([
    ['글을 비운 빈 글', 'address', '', 'empty'],
    ['글 자리의 null', 'address', null, 'empty'],
    ['수를 비운 빈 글', 'quantity', '', 'empty'],
    ['수를 공백만 남긴 글', 'quantity', '  ', 'empty'],
    ['수로 읽을 수 없는 글', 'quantity', '1,5', 'type'],
    ['글 자리의 객체', 'address', { city: '부산' }, 'type'],
    ['불리언으로 읽을 수 없는 글', 'gift', '네', 'type'],
  ])('%s은 실패로 남긴다', async (_what, field, given, reason) => {
    const result = await modify(setup(), { [field]: given });

    expect(checksOf(result)).toEqual([
      { layer: 'schema', target: FIELDS[field][0], ok: false, reason },
    ]);
  });

  it('선택지에 없는 값은 enum 실패로 남긴다', async () => {
    const result = await modify(
      setup({
        주소: { type: { kind: 'enum', values: ['서울', '부산'] } },
      }),
      { address: '대구' },
    );

    expect(checksOf(result)).toEqual([
      { layer: 'schema', target: '주소', ok: false, reason: 'enum' },
    ]);
  });

  it('맞는 값은 성공으로, 값마다 하나씩 카드에 온 순서대로 남긴다', async () => {
    const result = await modify(setup(), {
      address: '부산',
      quantity: '세 개',
      gift: 'false',
    });

    expect(checksOf(result)).toEqual([
      { layer: 'schema', target: '주소', ok: true },
      { layer: 'schema', target: '수량', ok: false, reason: 'type' },
      { layer: 'schema', target: '선물포장', ok: true },
    ]);
  });

  it('고객이 보낸 값은 싣지 않는다', async () => {
    const result = await modify(setup(), { quantity: '비밀 번호 9876' });

    expect(JSON.stringify(checksOf(result))).not.toContain('9876');
  });

  it('카드에 없는 이름은 확인하지 않으므로 남기지 않는다', async () => {
    const result = await modify(setup(), { unknown: '1', toString: '2' });

    expect(checksOf(result)).toEqual([]);
  });

  it.each<[string, { source?: 'api' | 'previous-output'; internal?: true }]>([
    ['API 에서 온 값', { source: 'api' }],
    ['앞선 출력에서 온 값', { source: 'previous-output' }],
    ['내부용 값', { internal: true }],
  ])('%s은 고칠 수 없으므로 남기지 않는다', async (_what, mark) => {
    const ports = setup();
    const shown = await send(ports, OPENING);
    Object.assign(caseOf(shown).values['주소'], mark);
    const result = await send(
      ports,
      answerCard(shown, 'modify', { address: '부산' }),
      shown.state,
    );

    expect(checksOf(result)).toEqual([]);
    expect(caseOf(result).values['주소']).toMatchObject({ value: '서울' });
  });
});

describe('되물을 수 없는 값을 카드에서 비우면 획득 순서의 남은 단계를 따른다', () => {
  it('기본값 단계가 있으면 기본값으로 새 카드를 낸다', async () => {
    const result = await modify(
      setup({ 수량: { acquire: ['extract', 'default'], default: 1 } }),
      { quantity: '' },
    );

    expect(result.outcome).toBe('awaiting_confirm');
    expect(pendingArgs(result)).toEqual({ ...OPENED, quantity: 1 });
    expect(caseOf(result).values).toMatchObject({
      수량: { source: 'default' },
    });
  });

  it('작성 단계가 있으면 다시 쓴 글로 새 카드를 낸다', async () => {
    const ports = setup({ 요청사항: { acquire: ['compose'] } });
    let written = 0;
    ports.llm.composeBy = () => ({ text: `쓴 글 ${(written += 1)}` });
    const shown = await send(ports, OPENING);
    const before = pendingArgs(shown).memo;
    const result = await send(
      ports,
      answerCard(shown, 'modify', { memo: '' }),
      shown.state,
    );

    expect(result.outcome).toBe('awaiting_confirm');
    expect(pendingArgs(result).memo).toMatch(/^쓴 글 \d+$/);
    expect(pendingArgs(result).memo).not.toBe(before);
    expect(caseOf(result).values).toMatchObject({
      요청사항: { source: 'llm-composed' },
    });
  });

  it('채울 단계가 없는 필수 값이면 실행하지 않고 처리를 넘긴다', async () => {
    const ports = setup({ 주소: { acquire: ['extract'] } });
    const result = await modify(ports, { address: '' });

    expect(result.outcome).toBe('handoff');
    expect(result.handoff).toMatchObject({
      reason: 'validation_failed',
      detail: { need: '주소', reason: 'no_ask_step' },
    });
    expectNoWrite(ports);
  });
});

describe('카드에서 비운 선택 값은 되묻지 않는다', () => {
  it.each<[string, Field, unknown]>([
    ['빈 글', 'memo', ''],
    ['수로 읽을 수 없는 글', 'quantity', '세 개'],
    ['수에서 쉼표만 남긴 글', 'quantity', ','],
  ])(
    '%s이면 그 입력 없이 새 카드를 내고 실행한다',
    async (_what, field, given) => {
      const [name] = FIELDS[field];
      const ports = setup({ [name]: { required: false } });
      const card = await modify(ports, { [field]: given });
      const rest: Partial<typeof OPENED> = { ...OPENED };
      delete rest[field];

      expect(card.outcome).toBe('awaiting_confirm');
      expect(pendingArgs(card)).toEqual(rest);

      await send(ports, answerCard(card, 'confirm'), card.state);
      expect(sentArgs(ports)).toStrictEqual(rest);
    },
  );

  it('기본값 단계가 있으면 기본값으로 새 카드를 내고 실행한다', async () => {
    const ports = setup({
      수량: { required: false, acquire: ['extract', 'default'], default: 1 },
    });
    const card = await modify(ports, { quantity: '' });

    expect(card.outcome).toBe('awaiting_confirm');
    await send(ports, answerCard(card, 'confirm'), card.state);
    expect(sentArgs(ports)).toStrictEqual({ ...OPENED, quantity: 1 });
  });
});
