/**
 * 실행기가 거절해 버린 입력을 같은 턴에 다시 채우지 않고, 응답 재료에는 그 가운데 고객의 말에서 읽은 값만 싣는다.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「값 획득」, `CLE-SOP-TURN-LLM` 「응답 작성」, `CLE-SOP-TURN` REQ-SOPTURN-041, Task
 * `CLE-T-62NZMM` · `CLE-T-QJCD00`.
 *
 * 기본값과 작성 글은 고객 메시지 없이도 다시 만들 수 있다. 버린 값을 곧바로 다시 채우면 같은 호출이 이어진다.
 */
import {
  createInitialSopRunnerState,
  readSopRunnerState,
  serializeSopRunnerState,
} from './sop-runner-state';
import { runTurn, type SopTurnResult } from './sop-run-turn';
import type { SopComposeRequest, SopToolErrorClass } from './sop-runner.ports';
import type { SopRunnerState, SopTurnInput } from './sop-runner.types';
import {
  fakePorts,
  type FakePorts,
  type FakeToolHandler,
  testContext,
  toolFail,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';

/** 한 테스트에서 도구 하나를 부를 수 있는 횟수. 넘으면 던져서 끝나지 않는 반복이 테스트를 멈추지 않게 한다. */
const CALL_CAP = 8;

const REJECTIONS: SopToolErrorClass[] = ['not_found', 'invalid_input'];

const capped =
  (handler: FakeToolHandler): FakeToolHandler =>
  (call, attempt) => {
    if (attempt > CALL_CAP) {
      throw new Error(`${call.contractId} 호출이 ${CALL_CAP}번을 넘었습니다`);
    }
    return handler(call, attempt);
  };

type Need = Record<string, unknown>;

const KIND = { kind: 'enum', values: ['가', '나'] };
const kindNeed = (acquire: unknown[], extra: Need = {}): Need => ({
  type: KIND,
  acquire,
  default: '가',
  ...extra,
});
const textNeed = (acquire: string[]): Need => ({
  type: { kind: 'string' },
  acquire,
  compose: { from: ['conversation'], maxLength: 50 },
});
const statusNeed = (param: string, extra: Need = {}): Need => ({
  type: { kind: 'string' },
  acquire: [{ api: 'orders.get', params: { orderNo: param }, path: 'status' }],
  ...extra,
});

/** 취소 문의를 받으면 action 없는 절차로 들어가 `needs` 를 채운다. 조회 입력에는 `kind` 도 쓸 수 있다. */
function lookupPorts(needs: Record<string, Need>): FakePorts {
  const ports = fakePorts(
    runnerBook((input) => {
      (input.tools as { id: string; input: Need }[]).find(
        ({ id }) => id === 'orders.get',
      )!.input.kind = { kind: 'string' };
      editProcedure(input, 'cancel', {
        condition: undefined,
        unavailable: undefined,
        automation: undefined,
        action: undefined,
        outputs: undefined,
        next: undefined,
        needs,
      });
    }),
  );
  ports.llm.classifyBy.concept = (request) => ({
    primary: request.candidates.some(({ id }) => id === 'inq.cancel')
      ? 'inq.cancel'
      : null,
    others: [],
  });
  return ports;
}

const send = (
  ports: FakePorts,
  input: SopTurnInput | string,
  state: SopRunnerState = createInitialSopRunnerState(),
): Promise<SopTurnResult> =>
  runTurn(
    readSopRunnerState(
      JSON.parse(JSON.stringify(serializeSopRunnerState(state))) as unknown,
    )!,
    typeof input === 'string' ? { kind: 'message', text: input } : input,
    testContext(),
    ports,
  );

const lookups = (ports: FakePorts): unknown[] =>
  ports.tools.callsTo('orders.get').map((call) => call.args['orderNo']?.value);

describe.each(REJECTIONS)('조회가 %s 를 주어 버린 기본값', (errorClass) => {
  it('되물을 값이 없으면 한 번만 조회하고 validation_failed 로 넘긴다', async () => {
    const ports = lookupPorts({
      구분: kindNeed(['default']),
      상태: statusNeed('구분'),
    });
    ports.tools.handlers['orders.get'] = capped(() =>
      toolFail(errorClass, 'REJECTED'),
    );

    const result = await send(ports, '취소해 주세요');

    expect(lookups(ports)).toEqual(['가']);
    expect(result.handoff).toMatchObject({
      reason: 'validation_failed',
      detail: { need: '구분', reason: 'no_ask_step' },
    });
  });

  it('획득 순서에 ask 가 있으면 그 값을 되묻는다', async () => {
    const ports = lookupPorts({
      구분: kindNeed(['default', 'ask']),
      상태: statusNeed('구분'),
    });
    ports.tools.handlers['orders.get'] = capped(() =>
      toolFail(errorClass, 'REJECTED'),
    );

    const result = await send(ports, '취소해 주세요');

    expect(result.outcome).toBe('asking');
    expect(result.state.cases[0].asking?.needs).toEqual([{ need: '구분' }]);
    expect(lookups(ports)).toEqual(['가']);
  });
});

describe('거절된 값과 기본값의 비교', () => {
  const rejectAll = capped(() => toolFail('not_found', 'REJECTED'));

  it.each([
    { picked: '가', expected: ['가'], title: '같으면 채우지 않는다' },
    { picked: '나', expected: ['나', '가'], title: '다르면 채운다' },
  ])(
    '분류한 값이 거절됐을 때 기본값이 그 값과 $title',
    async ({ picked, expected }) => {
      const ports = lookupPorts({
        구분: kindNeed(['classify', 'default']),
        상태: statusNeed('구분'),
      });
      ports.llm.classifyBy.need = () => ({ primary: picked, others: [] });
      ports.tools.handlers['orders.get'] = rejectAll;

      const result = await send(ports, '취소해 주세요');

      expect(lookups(ports)).toEqual(expected);
      expect(result.handoff?.reason).toBe('validation_failed');
    },
  );

  it('형식을 맞춘 값으로 견준다', async () => {
    const ports = lookupPorts({
      수량: {
        type: { kind: 'number' },
        acquire: ['extract', 'default'],
        default: '1',
      },
      상태: statusNeed('수량'),
    });
    ports.llm.extractPatterns = { 수량: /\d/ };
    ports.tools.handlers['orders.get'] = rejectAll;

    await send(ports, '1개 취소해 주세요');

    expect(lookups(ports)).toEqual([1]);
  });

  it('기본값이 스키마에 맞지 않으면 채우지 않고 다음 단계로 되묻는다', async () => {
    const ports = lookupPorts({
      구분: kindNeed(['classify', 'default', 'ask'], { default: '다' }),
      상태: statusNeed('구분'),
    });
    ports.llm.classifyBy.need = () => ({ primary: '나', others: [] });
    ports.tools.handlers['orders.get'] = rejectAll;

    const result = await send(ports, '취소해 주세요');

    expect(lookups(ports)).toEqual(['나']);
    expect(result.outcome).toBe('asking');
    expect(result.state.cases[0].asking?.needs).toEqual([{ need: '구분' }]);
    expect(result.state.cases[0].values['구분']).toBeUndefined();
  });

  it('다른 필요 값이 거절된 것은 기본값을 막지 않는다', async () => {
    const ports = lookupPorts({
      앞구분: kindNeed(['default']),
      앞상태: statusNeed('앞구분', { required: false }),
      구분: kindNeed(['default']),
    });
    ports.tools.handlers['orders.get'] = rejectAll;

    const result = await send(ports, '취소해 주세요');

    expect(lookups(ports)).toEqual(['가']);
    expect(result.handoff?.detail).toMatchObject({ need: '앞구분' });
    expect(result.state.cases[0].values['구분']).toMatchObject({
      value: '가',
      source: 'default',
    });
  });
});

it('필수가 아닌 기본값이 거절되면 비워 두고 이어 간다', async () => {
  const ports = lookupPorts({
    구분: kindNeed(['default'], { required: false }),
    상태: statusNeed('구분', { required: false }),
  });
  ports.tools.handlers['orders.get'] = capped(() =>
    toolFail('not_found', 'REJECTED'),
  );

  const result = await send(ports, '취소해 주세요');

  expect(lookups(ports)).toEqual(['가']);
  expect(result.handoff).toBeNull();
});

it('다음 턴에는 거절됐던 기본값을 다시 채운다', async () => {
  const ports = lookupPorts({
    주문번호: { type: { kind: 'string' }, acquire: ['extract', 'ask'] },
    구분: kindNeed(['default']),
    상태: {
      type: { kind: 'string' },
      acquire: [
        {
          api: 'orders.get',
          params: { orderNo: '주문번호', kind: '구분' },
          path: 'status',
        },
      ],
    },
  });
  ports.llm.extractPatterns = { 주문번호: /A\d{3}/ };
  ports.tools.handlers['orders.get'] = capped((call) =>
    call.args['orderNo']?.value === 'A200'
      ? toolOk({ status: '결제완료' })
      : toolFail('not_found', 'ORDER_NOT_FOUND'),
  );

  const first = await send(ports, 'A100 취소해 주세요');
  expect(first.outcome).toBe('asking');
  expect(first.state.cases[0].asking?.needs).toEqual([{ need: '주문번호' }]);

  const second = await send(ports, 'A200 이에요', first.state);

  expect(second.handoff).toBeNull();
  expect(
    ports.tools
      .callsTo('orders.get')
      .map(({ args }) => [args['orderNo']?.value, args['kind']?.value]),
  ).toEqual([
    ['A100', '가'],
    ['A200', '가'],
  ]);
});

describe('조회 입력으로 쓴 작성 글', () => {
  /** `검색어` 를 `acquire` 로 얻어 조회하고 조회는 늘 거절한다. 작성 글은 쓸 때마다 다르다. */
  const searchPorts = (acquire: string[]): FakePorts => {
    const ports = lookupPorts({
      검색어: textNeed(acquire),
      상태: statusNeed('검색어'),
    });
    let written = 0;
    ports.llm.composeBy = (request: SopComposeRequest) => ({
      text: request.purpose === 'need_text' ? `글${(written += 1)}` : '응답',
    });
    ports.tools.handlers['orders.get'] = capped(() =>
      toolFail('not_found', 'REJECTED'),
    );
    return ports;
  };

  it('거절되면 다시 쓰지 않는다', async () => {
    const ports = searchPorts(['compose']);

    const result = await send(ports, '취소해 주세요');

    expect(lookups(ports)).toEqual(['글1']);
    expect(result.handoff).toMatchObject({
      reason: 'validation_failed',
      detail: { need: '검색어' },
    });
  });

  it.each([
    { title: '근거가 맞는', evidence: [0, 4] as [number, number] },
    { title: '근거가 없어 낮춘', evidence: null },
  ])('$title 추출 값이 거절된 뒤에는 글을 한 번 쓴다', async ({ evidence }) => {
    const ports = searchPorts(['extract', 'compose']);
    ports.llm.extractBy = () => ({
      values: { 검색어: { value: 'A100', evidence } },
    });

    await send(ports, 'A100 취소해 주세요');

    expect(lookups(ports)).toEqual(['A100', '글1']);
  });
});

/** 읽기 action 을 카드 없이 부르는 `status` 절차의 주문번호를 `need` 로 얻는다. */
function readActionPorts(need: Need): FakePorts {
  const ports = fakePorts(
    runnerBook((input) =>
      editProcedure(input, 'status', {
        needs: { 주문번호: { type: { kind: 'string' }, ...need } },
      }),
    ),
  );
  ports.llm.classifyBy.concept = (request) => ({
    primary: request.candidates.some(({ id }) => id === 'inq.status')
      ? 'inq.status'
      : null,
    others: [],
  });
  return ports;
}

/** 확인을 받고 action 을 부르는 `address` 절차의 주소를 `need` 로 얻는다. action 은 늘 거절한다. */
function addressPorts(need: Need): FakePorts {
  const ports = fakePorts(
    runnerBook((input) =>
      editProcedure(input, 'address', {
        needs: {
          주문번호: {
            type: { kind: 'string' },
            grounding: 'strict',
            acquire: ['extract', 'ask'],
          },
          주소: { type: { kind: 'string' }, ...need },
        },
      }),
    ),
  );
  ports.llm.classifyBy.concept = (request) => ({
    primary: request.candidates.some(({ id }) => id === 'inq.address')
      ? 'inq.address'
      : null,
    others: [],
  });
  ports.tools.handlers['orders.address'] = capped(() =>
    toolFail('invalid_input', 'REJECTED'),
  );
  return ports;
}

/** 앞 턴이 낸 첫 요청 건의 확인 카드를 승인한다. */
function confirmCard(
  ports: FakePorts,
  { state }: SopTurnResult,
): Promise<SopTurnResult> {
  const [item] = state.cases;
  const card = item.pendingAction!;
  return send(
    ports,
    {
      kind: 'confirmation',
      caseId: item.id,
      actionId: card.id,
      version: card.version,
      decision: 'confirm',
    },
    state,
  );
}

describe('action 이 거절해 버린 값', () => {
  it('자동으로 부르는 action 의 기본값 입력은 다시 채우지 않는다', async () => {
    const ports = readActionPorts({ acquire: ['default'], default: 'A000' });
    ports.tools.handlers['orders.get'] = capped(() =>
      toolFail('not_found', 'REJECTED'),
    );

    const result = await send(ports, '주문 조회');

    expect(lookups(ports)).toEqual(['A000']);
    expect(result.handoff).toMatchObject({
      reason: 'validation_failed',
      detail: { need: '주문번호', reason: 'no_ask_step' },
    });
  });

  it('자동으로 부르는 action 의 작성 글 입력은 다시 쓰지 않는다', async () => {
    const ports = readActionPorts({
      acquire: ['compose'],
      compose: { from: ['conversation'], maxLength: 50 },
    });
    ports.tools.handlers['orders.get'] = capped(() =>
      toolFail('invalid_input', 'REJECTED'),
    );

    const result = await send(ports, '주문 조회');

    expect(ports.tools.callsTo('orders.get')).toHaveLength(1);
    expect(result.handoff?.reason).toBe('validation_failed');
  });

  it.each([
    { title: '기본값', need: { acquire: ['default'], default: '서울' } },
    {
      title: '작성 글',
      need: {
        acquire: ['compose'],
        compose: { from: ['conversation'], maxLength: 50 },
      },
    },
  ])(
    '확인을 받고 부른 action 이 거절한 $title 로 카드를 또 내지 않는다',
    async ({ need }) => {
      const ports = addressPorts(need);
      ports.llm.extractPatterns = { 주문번호: /A\d{3}/ };

      const first = await send(ports, 'A100 주소 변경');
      expect(first.outcome).toBe('awaiting_confirm');
      const second = await confirmCard(ports, first);

      // 고객이 준 주문번호도 함께 버렸다. 되물을 값이 있으므로 넘기지 않고 묻는다.
      expect(second.outcome).toBe('asking');
      expect(second.state.cases[0].asking?.needs).toEqual([
        { need: '주문번호' },
      ]);
      expect(ports.tools.callsTo('orders.address')).toHaveLength(1);
    },
  );
});

describe('응답 재료의 「확인하지 못한 값」', () => {
  /** 마지막 응답 작성 호출에서 첫 요청 건의 재료 */
  const replyCase = (ports: FakePorts): Record<string, unknown> => {
    const calls = ports.llm.callsOf('compose', 'reply');
    return (
      (calls[calls.length - 1].request as SopComposeRequest).materials as {
        cases: Record<string, unknown>[];
      }
    ).cases[0];
  };
  /** `주문번호` 와 `kind`(다른 필요 값 하나)를 함께 넣어 조회하고 조회는 늘 거절한다. */
  const bothInputs = (name: string, need: Need): FakePorts => {
    const ports = lookupPorts({
      주문번호: { type: { kind: 'string' }, acquire: ['extract', 'ask'] },
      [name]: need,
      상태: {
        type: { kind: 'string' },
        acquire: [
          {
            api: 'orders.get',
            params: { orderNo: '주문번호', kind: name },
            path: 'status',
          },
        ],
      },
    });
    ports.llm.extractPatterns = { 주문번호: /A\d{3}/ };
    ports.tools.handlers['orders.get'] = capped(() =>
      toolFail('not_found', 'ORDER_NOT_FOUND'),
    );
    return ports;
  };

  it.each([
    { title: '기본값', name: '구분', need: kindNeed(['default']) },
    { title: '작성 글', name: '메모', need: textNeed(['compose']) },
  ])(
    '고객이 말한 값과 함께 거절된 $title 은 싣지 않는다',
    async ({ name, need }) => {
      const ports = bothInputs(name, need);

      const result = await send(ports, 'A100 취소해 주세요');

      expect(result.outcome).toBe('asking');
      // 두 값을 모두 넣어 조회했고 둘 다 버렸다.
      expect(
        Object.keys(ports.tools.callsTo('orders.get')[0].args).sort(),
      ).toEqual(['kind', 'orderNo']);
      expect(result.state.cases[0].values).toEqual({});
      expect(replyCase(ports)['unconfirmed']).toEqual([
        { name: '주문번호', value: 'A100' },
      ]);
    },
  );

  it.each([
    { title: '기본값', need: kindNeed(['default', 'ask']) },
    { title: '작성 글', need: textNeed(['compose', 'ask']) },
  ])('거절된 값이 $title 뿐이면 항목을 넣지 않는다', async ({ need }) => {
    const ports = lookupPorts({ 구분: need, 상태: statusNeed('구분') });
    ports.tools.handlers['orders.get'] = capped(() =>
      toolFail('invalid_input', 'REJECTED'),
    );

    const result = await send(ports, '취소해 주세요');

    expect(lookups(ports)).toHaveLength(1);
    expect(result.outcome).toBe('asking');
    expect(replyCase(ports)).not.toHaveProperty('unconfirmed');
    // 되물을 값은 「질문」 재료로 넘어간다.
    expect(replyCase(ports)).toMatchObject({
      question: { needs: [{ need: '구분' }] },
    });
  });

  it('action 이 거절한 기본값도 싣지 않는다', async () => {
    const ports = readActionPorts({ acquire: ['default'], default: 'A000' });
    ports.tools.handlers['orders.get'] = capped(() =>
      toolFail('not_found', 'REJECTED'),
    );

    await send(ports, '주문 조회');

    expect(replyCase(ports)).not.toHaveProperty('unconfirmed');
    expect(JSON.stringify(replyCase(ports))).not.toContain('A000');
  });

  it('분류한 값은 싣고 이어서 거절된 기본값은 싣지 않는다', async () => {
    const ports = lookupPorts({
      구분: kindNeed(['classify', 'default']),
      상태: statusNeed('구분'),
    });
    ports.llm.classifyBy.need = () => ({ primary: '나', others: [] });
    ports.tools.handlers['orders.get'] = capped(() =>
      toolFail('not_found', 'REJECTED'),
    );

    await send(ports, '취소해 주세요');

    expect(lookups(ports)).toEqual(['나', '가']);
    expect(replyCase(ports)['unconfirmed']).toEqual([
      { name: '구분', value: '나' },
    ]);
  });

  it('근거가 없어 낮춘 추출 값은 AI 가 만든 값으로 표시해 싣고 이어서 쓴 글은 싣지 않는다', async () => {
    const ports = lookupPorts({
      검색어: textNeed(['extract', 'compose']),
      상태: statusNeed('검색어'),
    });
    ports.llm.extractBy = () => ({
      values: { 검색어: { value: 'A100', evidence: null } },
    });
    ports.llm.composeBy = (request: SopComposeRequest) => ({
      text: request.purpose === 'need_text' ? '쓴 글' : '응답',
    });
    ports.tools.handlers['orders.get'] = capped(() =>
      toolFail('not_found', 'REJECTED'),
    );

    await send(ports, '취소해 주세요');

    expect(lookups(ports)).toEqual(['A100', '쓴 글']);
    expect(replyCase(ports)['unconfirmed']).toEqual([
      { name: '검색어', value: 'A100', aiGenerated: true },
    ]);
  });

  it('앞 턴에 낮춘 추출 값이 다음 턴에 거절돼도 AI 가 만든 값으로 표시해 싣는다', async () => {
    const ports = addressPorts({ acquire: ['extract'] });
    ports.llm.extractBy = () => ({
      values: {
        주문번호: { value: 'A100', evidence: [0, 4] },
        주소: { value: '서울', evidence: null },
      },
    });

    const first = await send(ports, 'A100 주소 변경');
    expect(first.state.cases[0].values['주소'].source).toBe('llm-composed');
    await confirmCard(ports, first);

    expect(ports.tools.callsTo('orders.address')).toHaveLength(1);
    expect(replyCase(ports)['unconfirmed']).toEqual([
      { name: '주문번호', value: 'A100' },
      { name: '주소', value: '서울', aiGenerated: true },
    ]);
  });
});
