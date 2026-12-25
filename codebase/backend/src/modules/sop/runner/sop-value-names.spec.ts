import {
  createInitialSopRunnerState,
  readSopRunnerState,
  serializeSopRunnerState,
} from './sop-runner-state';
import { runTurn, type SopTurnResult } from './sop-run-turn';
import type {
  SopClassifyRequest,
  SopComposeRequest,
  SopExtractRequest,
  SopJudgeRequest,
} from './sop-runner.ports';
import type { SopCase, SopRunnerState, SopTurnInput } from './sop-runner.types';
import type { SopTurnRuntime } from './sop-turn-runtime';
import {
  fakePorts,
  type FakePorts,
  testContext,
  toolFail,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';
import type { ProcedureBookTool } from '../book';
import {
  choiceNames,
  enumValueOf,
  namedRow,
  namedToolValue,
  namedValue,
  nameOfValue,
} from './sop-value-names';
import { rawValue } from './sop-values';

/**
 * 절차집이 코드값에 붙인 이름(`labels`)을 LLM 입력과 고객 화면에 쓰는가.
 * 근거: NERV `CLE-SOP-TURN-VALID-ACCESS` 「값 이름」, `CLE-SOP-TURN-HITL-CARD` 「카드 응답」, Task `CLE-T-X2K23B`.
 */

const REASON = {
  kind: 'enum',
  values: ['A', 'B', 'I'],
  labels: { A: '고객 변심', B: '배송 지연' },
};

describe('값 이름 찾기', () => {
  it('이름이 있으면 이름을, 없으면 값을 돌려준다', () => {
    expect(nameOfValue(REASON, 'A')).toBe('고객 변심');
    expect(nameOfValue(REASON, 'I')).toBe('I');
    expect(nameOfValue({ kind: 'enum', values: ['A'] }, 'A')).toBe('A');
    expect(nameOfValue(undefined, 'A')).toBe('A');
  });

  it('선택형과 글자 값이 아니거나 문자열이 아닌 값은 그대로 둔다', () => {
    const labels = { A: '이름', '1': '하나', true: '예' };
    expect(nameOfValue({ kind: 'text', labels }, 'A')).toBe('A');
    expect(nameOfValue({ kind: 'number', labels }, 1)).toBe(1);
    expect(nameOfValue({ kind: 'boolean', labels }, true)).toBe(true);
  });

  it('객체 프로토타입의 키를 이름으로 읽지 않는다', () => {
    expect(nameOfValue({ kind: 'string', labels: {} }, 'toString')).toBe(
      'toString',
    );
  });

  it('선택형 값은 값과 이름을 모두 값으로 바꾸고 그 밖은 버린다', () => {
    expect(enumValueOf(REASON, 'A')).toBe('A');
    expect(enumValueOf(REASON, '고객 변심')).toBe('A');
    expect(enumValueOf(REASON, 'I')).toBe('I');
    expect(enumValueOf(REASON, '변심')).toBeUndefined();
    expect(enumValueOf(REASON, 1)).toBeUndefined();
    expect(enumValueOf({ kind: 'enum' }, 'A')).toBeUndefined();
  });

  it('고를 이름은 이름이 하나라도 있는 선택형 값에만 낸다', () => {
    expect(choiceNames(REASON)).toEqual(['고객 변심', '배송 지연', 'I']);
    expect(choiceNames({ kind: 'enum', values: ['A', 'B'] })).toBeUndefined();
    expect(
      choiceNames({ kind: 'string', values: ['A'], labels: { A: '가' } }),
    ).toBeUndefined();
  });
});

describe('도구 결과의 값 이름', () => {
  const status = { kind: 'string', labels: { T: '배송 완료' } };
  const tool = {
    output: { status, memo: { kind: 'string' } },
    rows: { status, no: { kind: 'string' } },
  } as unknown as ProcedureBookTool;

  it('가리킨 필드의 이름을 쓴다', () => {
    expect(namedToolValue(tool, 'status', 'T')).toBe('배송 완료');
    expect(namedToolValue(tool, 'memo', 'T')).toBe('T');
    expect(namedToolValue(tool, 'rows[0].status', 'T')).toBe('배송 완료');
    expect(namedToolValue(undefined, 'status', 'T')).toBe('T');
  });

  it('응답 전체나 목록이면 안의 필드마다 바꾼다', () => {
    const rows = [{ no: 'T', status: 'T' }];
    const named = [{ no: 'T', status: '배송 완료' }];
    expect(namedToolValue(tool, '', { status: 'T', memo: 'T', rows })).toEqual({
      status: '배송 완료',
      memo: 'T',
      rows: named,
    });
    expect(namedToolValue(tool, 'rows', rows)).toEqual(named);
    expect(namedToolValue(tool, 'rows[0]', rows[0])).toEqual(named[0]);
  });

  it('원래 행은 고치지 않는다', () => {
    const row = { no: 'A100', status: 'T' };
    expect(namedRow(tool, row)).toEqual({ no: 'A100', status: '배송 완료' });
    expect(row).toEqual({ no: 'A100', status: 'T' });
  });
});

describe('출력 매핑으로 저장한 값의 이름', () => {
  const toolWith = (label: string): ProcedureBookTool =>
    ({
      output: { out: { kind: 'string', labels: { A: label } } },
    }) as unknown as ProcedureBookTool;
  const tools: Record<string, ProcedureBookTool> = {
    write: toolWith('쓰기 도구'),
    check: toolWith('확인 조회'),
    other: toolWith('다른 도구'),
  };
  const procedures: Record<string, unknown> = {
    cancel: {
      outputs: { x: 'out' },
      action: {
        toolId: 'write',
        outcomeCheck: { toolId: 'check', outputs: { x: 'out' } },
      },
    },
    redo: { outputs: { x: 'out' }, action: { toolId: 'other' } },
  };
  const rt = {
    book: { procedures: [] },
    procedure: (id: string | null) => (id ? procedures[id] : undefined),
    tool: (id: string) => tools[id],
  } as unknown as SopTurnRuntime;
  const record = (procedureId: string, confirmed?: boolean) => ({
    procedureId,
    outputNames: ['x'],
    ...(confirmed ? { confirmedByOutcomeCheck: true } : {}),
  });
  const itemOf = (...actions: ReturnType<typeof record>[]): SopCase =>
    ({ procedureId: null, actions }) as unknown as SopCase;

  it('결과 확인 조회로 성공한 action 이면 그 조회 계약의 출력 이름을 쓴다', () => {
    expect(namedValue(rt, itemOf(record('cancel', true)), 'x', 'A')).toBe(
      '확인 조회',
    );
    expect(namedValue(rt, itemOf(record('cancel')), 'x', 'A')).toBe(
      '쓰기 도구',
    );
  });

  it('같은 이름을 두 action 이 저장했으면 나중 action 의 매핑을 쓴다', () => {
    expect(
      namedValue(rt, itemOf(record('cancel'), record('redo')), 'x', 'A'),
    ).toBe('다른 도구');
    expect(
      namedValue(rt, itemOf(record('redo'), record('cancel')), 'x', 'A'),
    ).toBe('쓰기 도구');
  });
});

const STATUS = {
  kind: 'string',
  labels: { F: '배송 전', T: '배송 완료' },
};

interface Env {
  ports: FakePorts;
}

/** 주문 취소 절차에 이름 있는 사유 구분과 작성 글을, 주문 조회 계약의 상태에 이름을 붙인다. */
function setup(
  edit?: (input: Parameters<typeof editProcedure>[0]) => void,
): Env {
  const ports = fakePorts(
    runnerBook((input) => {
      const tools = input.tools as Record<string, unknown>[];
      const get = tools.find((tool) => tool.id === 'orders.get')!;
      get.output = { status: STATUS };
      const cancelTool = tools.find((tool) => tool.id === 'orders.cancel')!;
      cancelTool.input = {
        orderNo: { kind: 'string' },
        reasonType: { kind: 'enum', values: REASON.values },
        reason: { kind: 'text' },
      };
      const cancel = (
        input.procedures as {
          id: string;
          needs: Record<string, Record<string, unknown>>;
          action: Record<string, unknown>;
        }[]
      ).find((procedure) => procedure.id === 'cancel')!;
      editProcedure(input, 'cancel', {
        condition: { '==': [{ var: '상태' }, 'F'] },
        needs: {
          ...cancel.needs,
          상태: { ...cancel.needs['상태'], type: STATUS },
          사유구분: {
            type: REASON,
            description: '취소 사유',
            acquire: ['classify', 'ask'],
          },
          사유: {
            type: { kind: 'text' },
            description: '상점에 전할 사유',
            acquire: ['compose'],
            compose: { from: ['conversation', 'collected.사유구분'] },
          },
        },
        action: {
          ...cancel.action,
          params: {
            orderNo: '주문번호',
            reasonType: '사유구분',
            reason: '사유',
          },
        },
      });
      edit?.(input);
    }),
  );
  ports.llm.classifyBy.concept = (request) => {
    const id = /취소/.test(request.utterance) ? 'inq.cancel' : 'inq.status';
    return request.candidates.some((candidate) => candidate.id === id) &&
      /취소|조회/.test(request.utterance)
      ? { primary: id, others: [] }
      : { primary: null, others: [] };
  };
  // 실제 모델처럼 문구로 고른다. 문구가 코드면 맞는 후보가 없다.
  ports.llm.classifyBy.need = (request) => ({
    primary:
      request.candidates.find((candidate) =>
        candidate.label
          .split(' ')
          .some((word) => request.utterance.includes(word)),
      )?.id ?? null,
    others: [],
  });
  ports.llm.extractPatterns = { 주문번호: /A\d{3}/ };
  ports.tools.handlers['orders.get'] = () => toolOk({ status: 'F' });
  ports.tools.handlers['orders.cancel'] = () => toolOk({ result: '접수' });
  return { ports };
}

function turn(
  env: Env,
  state: SopRunnerState,
  input: SopTurnInput,
): Promise<SopTurnResult> {
  return runTurn(
    readSopRunnerState(
      JSON.parse(JSON.stringify(serializeSopRunnerState(state))),
    )!,
    input,
    testContext(),
    env.ports,
  );
}

const start = (env: Env, text: string): Promise<SopTurnResult> =>
  turn(env, createInitialSopRunnerState(), { kind: 'message', text });

function answer(
  result: SopTurnResult,
  decision: 'confirm' | 'modify',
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

const composeCalls = (env: Env, purpose: string): SopComposeRequest[] =>
  env.ports.llm
    .callsOf('compose', purpose)
    .map((call) => call.request as SopComposeRequest);

/** 이 턴 응답 재료의 첫 요청 건 */
function replyCase(env: Env): Record<string, unknown> {
  const request = composeCalls(env, 'reply').at(-1)!;
  return (request.materials['cases'] as Record<string, unknown>[])[0];
}

const CANCEL = 'A100 주문 변심으로 취소할게요';

describe('runTurn — 값 이름', () => {
  it('분류 후보에 이름을 싣고 고른 값은 코드로 저장한다', async () => {
    const env = setup();
    const result = await start(env, CANCEL);

    const [need] = env.ports.llm.callsOf('classify', 'need');
    expect((need.request as SopClassifyRequest).candidates).toEqual([
      { id: 'A', label: '고객 변심' },
      { id: 'B', label: '배송 지연' },
      { id: 'I', label: 'I' },
    ]);
    expect(result.state.cases[0].values['사유구분']).toMatchObject({
      value: 'A',
      source: 'user-classified',
    });
  });

  it('카드와 카드 요약 · 의미 검증 · 작성 재료에는 이름을, 실행 입력에는 코드를 싣는다', async () => {
    const env = setup();
    const first = await start(env, CANCEL);

    expect(first.outcome).toBe('awaiting_confirm');
    const [card] = first.reply.cards;
    expect(card.params['reasonType'].value).toBe('고객 변심');
    expect(card.lines).toContain('reasonType: 고객 변심 (AI 작성)');
    expect(
      rawValue(first.state.cases[0].pendingAction!.params['reasonType']),
    ).toBe('A');

    const [summary] = composeCalls(env, 'card_summary');
    expect(summary.materials['values']).toMatchObject({
      reasonType: { value: '고객 변심' },
    });
    const [text] = composeCalls(env, 'need_text');
    expect(text.materials['from']).toEqual({ 사유구분: '고객 변심' });
    const judged = env.ports.llm
      .callsOf('judge', 'semantic_value')
      .map((call) => (call.request as SopJudgeRequest).value);
    expect(judged).toEqual(['고객 변심']);

    await turn(env, first.state, answer(first, 'confirm'));
    const [call] = env.ports.tools.callsTo('orders.cancel');
    expect(call.args['reasonType'].value).toBe('A');
  });

  it('조건식은 코드로 비교하고, 응답 재료의 값 · 거절 · 도구 결과에는 이름을 싣는다', async () => {
    const env = setup();
    env.ports.tools.handlers['orders.get'] = () => toolOk({ status: 'T' });
    const result = await start(env, CANCEL);

    expect(rawValue(result.state.cases[0].values['상태'])).toBe('T');
    const item = replyCase(env);
    expect(JSON.stringify(item)).toContain('배송 완료');
    expect(JSON.stringify(item)).not.toContain('"T"');
    expect(item['declined']).toEqual([
      expect.objectContaining({ values: { 상태: '배송 완료' } }),
    ]);
  });

  it('읽기 action 이 저장한 출력은 계약 출력 필드의 이름으로 싣는다', async () => {
    const env = setup((input) =>
      editProcedure(input, 'status', { outputs: { 주문상태: 'status' } }),
    );
    const result = await start(env, 'A100 주문 조회해 주세요');

    expect(rawValue(result.state.cases[0].values['주문상태'])).toBe('F');
    const item = replyCase(env);
    expect(item['values']).toMatchObject({ 주문상태: { value: '배송 전' } });
    expect(JSON.stringify(item)).not.toContain('"F"');
  });

  it('고르지 못하면 고를 이름을 질문 재료에 싣는다', async () => {
    const env = setup();
    const result = await start(env, 'A100 주문 취소해 주세요');

    expect(result.outcome).toBe('asking');
    expect(replyCase(env)['question']).toEqual({
      needs: [
        {
          need: '사유구분',
          description: '취소 사유',
          options: ['고객 변심', '배송 지연', 'I'],
        },
      ],
    });
  });

  it('의미 검증과 작성은 이 턴에 받은 메시지를 본다', async () => {
    const env = setup();
    const first = await start(env, 'A100 주문 취소해 주세요');
    const reply = '배송이 너무 지연돼서요';
    // 작성 글이 검증에 떨어지면 이 턴에 다시 쓴다.
    env.ports.llm.judgeBy = (request) => ({
      verdict: request.purpose === 'semantic_text' ? 'false' : 'true',
      reason: '',
    });
    await turn(env, first.state, { kind: 'message', text: reply });

    const [value] = env.ports.llm.callsOf('judge', 'semantic_value');
    expect((value.request as SopJudgeRequest).utterance).toBe(reply);
    const [text] = env.ports.llm.callsOf('judge', 'semantic_text');
    expect((text.request as SopJudgeRequest).utterance).toBe(reply);
    expect(composeCalls(env, 'need_text').at(-1)?.lastCustomerMessage).toBe(
      reply,
    );
  });

  it('첫 턴의 작성에도 고객 메시지가 들어간다', async () => {
    const env = setup();
    await start(env, CANCEL);
    expect(composeCalls(env, 'need_text')[0].lastCustomerMessage).toBe(CANCEL);
  });

  it.each([
    ['이름', '배송 지연'],
    ['값', 'B'],
  ])(
    '카드에서 %s으로 고치면 코드로 저장하고 새 카드에 이름을 보인다',
    async (_, given) => {
      const env = setup();
      const first = await start(env, CANCEL);
      const second = await turn(
        env,
        first.state,
        answer(first, 'modify', { reasonType: given }),
      );

      expect(second.outcome).toBe('awaiting_confirm');
      expect(second.state.cases[0].values['사유구분']).toEqual({
        value: 'B',
        source: 'user',
      });
      expect(second.reply.cards[0].params['reasonType'].value).toBe(
        '배송 지연',
      );
    },
  );

  it('카드에서 선택지에 없는 값으로 고치면 버리고 다시 묻는다', async () => {
    const env = setup();
    const first = await start(env, CANCEL);
    const second = await turn(
      env,
      first.state,
      answer(first, 'modify', { reasonType: '그냥' }),
    );

    expect(second.outcome).toBe('asking');
    expect(second.state.cases[0].values['사유구분']).toBeUndefined();
    expect(env.ports.tools.callsTo('orders.cancel')).toHaveLength(0);
  });

  it.each([
    ['필요 값 이름', '사유구분'],
    ['객체 프로토타입의 키', 'constructor'],
    ['없는 입력 이름', '없는입력'],
  ])('카드에서 %s을 키로 보내면 값을 바꾸지 않는다', async (_, key) => {
    const env = setup();
    const first = await start(env, CANCEL);
    const second = await turn(
      env,
      first.state,
      answer(first, 'modify', { [key]: 'B' }),
    );

    expect(second.state.cases[0].values['사유구분']).toEqual(
      first.state.cases[0].values['사유구분'],
    );
    expect(rawValue(second.state.cases[0].values['사유구분'])).toBe('A');
    expect(Object.hasOwn(second.state.cases[0].values, 'constructor')).toBe(
      false,
    );
  });

  it('승인 수준의 의도 판정에도 이름을 넘기고, 넘기는 보류 action 에는 코드를 둔다', async () => {
    const env = setup((input) =>
      editProcedure(input, 'cancel', {
        escalateTo: {
          level: 'approve',
          when: { '==': [{ var: '상태' }, 'F'] },
          reason: '승인 필요',
        },
      }),
    );
    const first = await start(env, CANCEL);
    const second = await turn(env, first.state, answer(first, 'confirm'));

    expect(second.handoff?.reason).toBe('approval_required');
    const [intent] = env.ports.llm.callsOf('judge', 'intent');
    expect((intent.request as SopJudgeRequest).value).toMatchObject({
      reasonType: '고객 변심',
    });
    expect(rawValue(second.handoff!.pendingAction!.params['reasonType'])).toBe(
      'A',
    );
  });

  it('실행기가 입력을 거절해 버린 값도 응답 재료에 이름으로 싣는다', async () => {
    const env = setup();
    env.ports.tools.handlers['orders.cancel'] = () =>
      toolFail('invalid_input', 'INVALID_REASON');
    const first = await start(env, CANCEL);
    await turn(env, first.state, answer(first, 'confirm'));

    expect(replyCase(env)['unconfirmed']).toEqual(
      expect.arrayContaining([{ name: '사유구분', value: '고객 변심' }]),
    );
  });

  it('추출한 코드값은 고객이 이름으로 말해도 근거가 있다', async () => {
    const env = setup((input) => {
      const cancel = (
        input.procedures as {
          id: string;
          needs: Record<string, Record<string, unknown>>;
        }[]
      ).find((procedure) => procedure.id === 'cancel')!;
      editProcedure(input, 'cancel', {
        needs: {
          ...cancel.needs,
          사유구분: {
            ...cancel.needs['사유구분'],
            acquire: ['extract', 'ask'],
          },
        },
      });
    });
    env.ports.llm.extractBy = (request: SopExtractRequest) => {
      const values: ReturnType<
        NonNullable<typeof env.ports.llm.extractBy>
      >['values'] = {};
      for (const field of request.fields) {
        const [value, quote] =
          field.name === '사유구분' ? ['A', '고객 변심'] : ['A100', 'A100'];
        const at = request.utterance.indexOf(quote);
        if (at >= 0)
          values[field.name] = { value, evidence: [at, at + quote.length] };
      }
      return { values };
    };
    const result = await start(env, 'A100 주문 취소, 사유는 고객 변심이요');

    const extracted = env.ports.llm
      .callsOf('extract')
      .flatMap((call) => (call.request as SopExtractRequest).fields)
      .find((field) => field.name === '사유구분');
    expect(extracted?.type.labels).toEqual(REASON.labels);
    expect(result.state.cases[0].values['사유구분']).toMatchObject({
      value: 'A',
      source: 'user',
    });
  });
});

/** 코드값을 눈에 띄는 글로 바꾼 절차집. 이름이 있는 자리에 코드가 새면 이 글이 보인다. */
const CODE_REASON = {
  kind: 'enum',
  values: ['CODE_A', 'CODE_B', 'CODE_I'],
  labels: { CODE_A: '고객 변심', CODE_B: '배송 지연', CODE_I: '기타' },
};
const CODE_STATUS = {
  kind: 'string',
  labels: { CODE_F: '배송 전', CODE_T: '배송 완료' },
};

function setupCodes(): Env {
  const env = setup((input) => {
    const tools = input.tools as Record<string, unknown>[];
    (tools.find((tool) => tool.id === 'orders.get')!.output as object) = {
      status: CODE_STATUS,
    };
    (
      tools.find((tool) => tool.id === 'orders.cancel')!.input as {
        reasonType: unknown;
      }
    ).reasonType = { kind: 'enum', values: CODE_REASON.values };
    const cancel = (
      input.procedures as {
        id: string;
        needs: Record<string, Record<string, unknown>>;
      }[]
    ).find((procedure) => procedure.id === 'cancel')!;
    editProcedure(input, 'cancel', {
      condition: { '==': [{ var: '상태' }, 'CODE_F'] },
      needs: {
        ...cancel.needs,
        상태: { ...cancel.needs['상태'], type: CODE_STATUS },
        사유구분: { ...cancel.needs['사유구분'], type: CODE_REASON },
      },
    });
  });
  env.ports.tools.handlers['orders.get'] = () => toolOk({ status: 'CODE_F' });
  return env;
}

/**
 * LLM 에 보낸 요청을 글로 펴 낸다. 분류 후보의 `id` 와 추출 필드의 선택지 목록은 값이 들어가는 자리라 뺀다.
 */
function llmRequestTexts(env: Env): string[] {
  return env.ports.llm.calls.map((call) => {
    const request = JSON.parse(JSON.stringify(call.request)) as {
      candidates?: { id?: string }[];
      fields?: { type?: { values?: unknown; labels?: unknown } }[];
    };
    for (const candidate of request.candidates ?? []) delete candidate.id;
    for (const field of request.fields ?? []) {
      delete field.type?.values;
      delete field.type?.labels;
    }
    return JSON.stringify(request);
  });
}

describe('runTurn — 코드값이 이름 자리에 새지 않는다', () => {
  it('취소 흐름의 분류 · 의미 검증 · 작성 · 카드 · 응답 어디에도 코드가 보이지 않는다', async () => {
    const env = setupCodes();
    const shown: string[] = [];
    const first = await start(env, CANCEL);
    shown.push(JSON.stringify(first.reply));
    const second = await turn(
      env,
      first.state,
      answer(first, 'modify', { reasonType: '배송 지연' }),
    );
    shown.push(JSON.stringify(second.reply));
    expect(rawValue(second.state.cases[0].values['사유구분'])).toBe('CODE_B');
    // 선택지에 없는 값으로 고치면 되묻는다.
    const third = await turn(
      env,
      second.state,
      answer(second, 'modify', { reasonType: '그냥' }),
    );
    shown.push(JSON.stringify(third.reply));
    expect(third.outcome).toBe('asking');
    const fourth = await turn(env, third.state, {
      kind: 'message',
      text: '배송이 너무 지연돼서요',
    });
    shown.push(JSON.stringify(fourth.reply));
    expect(fourth.outcome).toBe('awaiting_confirm');
    const done = await turn(env, fourth.state, answer(fourth, 'confirm'));
    shown.push(JSON.stringify(done.reply));

    const texts = [...llmRequestTexts(env), ...shown];
    expect(env.ports.llm.calls.length).toBeGreaterThan(5);
    expect(texts.filter((text) => text.includes('CODE_'))).toEqual([]);
    expect(
      env.ports.tools.callsTo('orders.cancel')[0].args['reasonType'].value,
    ).toBe('CODE_B');
  });
});

describe('runTurn — 목록의 값 이름', () => {
  const ROWS = [
    { no: 'A100', code: 'ITEM-1', status: 'F' },
    { no: 'A200', code: 'ITEM-2', status: 'T' },
  ];

  /** 주문을 목록에서 고른다. `internal` 이면 고른 값은 내부용이고 화면에는 고른 행이 나간다. */
  function listSetup(internal: boolean): Env {
    const env = setup((input) => {
      (input.tools as Record<string, unknown>[]).push({
        id: 'orders.list',
        type: 'read',
        access: 'owner',
        owner: { class: 'Order', via: '회원' },
        requiredRoles: ['customer'],
        rows: {
          no: { kind: 'string' },
          code: { kind: 'string', internal: true },
          status: STATUS,
        },
      });
      editProcedure(input, 'address', {
        needs: {
          주문번호: {
            type: { kind: 'string' },
            description: '주문',
            acquire: [
              {
                api: 'orders.list',
                path: 'rows',
                select: true,
                pick: internal ? 'code' : 'no',
              },
              'ask',
            ],
          },
        },
        action: {
          toolId: 'orders.address',
          type: 'update',
          params: { orderNo: '주문번호' },
          idempotencyKey: ['주문번호'],
        },
      });
    });
    env.ports.llm.classifyBy.concept = (request) => ({
      primary: /주소/.test(request.utterance) ? 'inq.address' : null,
      others: [],
    });
    env.ports.llm.classifyBy.list_pick = (request) => ({
      primary:
        request.candidates.find(
          (candidate) =>
            request.utterance.includes('배송 완료') &&
            candidate.label.includes('배송 완료'),
        )?.id ?? null,
      others: [],
    });
    env.ports.tools.handlers['orders.list'] = () => toolOk({ rows: ROWS });
    return env;
  }

  it('고를 후보 · 질문 재료 · 목록 카드에는 이름을, 되묻기 상태에는 코드를 둔다', async () => {
    const env = listSetup(false);
    const first = await start(env, '주소 바꿔 주세요');

    const [pick] = env.ports.llm.callsOf('classify', 'list_pick');
    expect(
      (pick.request as SopClassifyRequest).candidates.map((c) => c.label),
    ).toEqual([
      JSON.stringify({ no: 'A100', status: '배송 전' }),
      JSON.stringify({ no: 'A200', status: '배송 완료' }),
    ]);
    expect(replyCase(env)['question']).toEqual({
      needs: [
        {
          need: '주문번호',
          description: '주문',
          offered: [
            { no: 'A100', status: '배송 전' },
            { no: 'A200', status: '배송 완료' },
          ],
        },
      ],
    });
    expect(first.reply.asking[0].offered).toEqual([
      { no: 'A100', status: '배송 전' },
      { no: 'A200', status: '배송 완료' },
    ]);
    expect(first.state.cases[0].asking?.needs[0].offered).toEqual([
      { no: 'A100', status: 'F' },
      { no: 'A200', status: 'T' },
    ]);
  });

  it('다음 턴에 이름으로 골라도 같은 원본 행을 찾고 고른 행은 이름으로 보인다', async () => {
    const env = listSetup(true);
    const first = await start(env, '주소 바꿔 주세요');
    const second = await turn(env, first.state, {
      kind: 'message',
      text: '배송 완료된 거요',
    });

    expect(second.state.cases[0].values['주문번호']).toMatchObject({
      value: 'ITEM-2',
      internal: true,
      pickedRow: { no: 'A200', status: '배송 완료' },
    });
    expect(second.reply.cards[0].params['orderNo'].value).toBe(
      'A200 · 배송 완료',
    );
  });
});
