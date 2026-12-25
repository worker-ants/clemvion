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
 * 앞 턴에 지워진 값을 선택지에 답한 턴에 요청 건을 연 메시지(`origin`)에서 다시 읽는가. 고객이 확인 카드에서 비우거나 고친
 * 값은 다시 읽지 않고, 절차집 이행이 지운 값은 새 규격으로 다시 읽는다. 지워진 뒤 선택지가 다시 나오는 경로까지 상태를 손으로
 * 만들지 않고 턴으로 만든다.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「값 획득 (4단계)」, Task `CLE-T-R5JR45`.
 */

interface BookOptions {
  /** 사유로 받는 값 */
  reasons: string[];
  /** 반품할 수 있는 수거 방법. 이 값이 아니면 반품을 빼고 선택지를 다시 낸다. */
  pickup: string;
}

/** 반품과 교환이 같은 이름의 필요 값(주문번호 · 사유)을 쓰고 둘 다 확인 카드를 낸다. */
function book({ reasons, pickup }: BookOptions) {
  const needs = {
    주문번호: {
      type: { kind: 'string' },
      grounding: 'strict',
      acquire: ['extract', 'ask'],
    },
    사유: {
      type: { kind: 'enum', values: reasons },
      acquire: ['classify', 'ask'],
    },
  };
  const action = (toolId: string, params: Record<string, string>) => ({
    automation: 'confirm',
    action: {
      toolId,
      type: 'create',
      params: { orderNo: '주문번호', reason: '사유', ...params },
      idempotencyKey: ['주문번호'],
    },
  });
  return runnerBook((input) => {
    for (const id of ['returns.create', 'exchanges.create']) {
      (input.tools as unknown[]).push({
        id,
        type: 'create',
        requiredRoles: [],
        input: {
          orderNo: { kind: 'string' },
          reason: { kind: 'string' },
          method: { kind: 'string' },
        },
        output: { result: { kind: 'string' } },
      });
    }
    editProcedure(input, 'return', {
      condition: { '==': [{ var: '수거방법' }, pickup] },
      unavailable: '이 수거 방법으로는 반품할 수 없습니다',
      needs: {
        ...needs,
        수거방법: {
          type: { kind: 'enum', values: ['택배', '방문'] },
          acquire: ['default'],
          default: '택배',
        },
      },
      ...action('returns.create', { method: '수거방법' }),
    });
    editProcedure(input, 'exchange', {
      needs,
      ...action('exchanges.create', {}),
    });
  });
}

/** 고객 말에 있는 낱말과 그 낱말로 분류하는 사유. 절차집 버전마다 받는 이름이 다르다. */
const REASON_WORDS: [RegExp, string[]][] = [
  [/마음/, ['변심', '단순 변심']],
  [/고장/, ['고장', '파손']],
];

function setup(): FakePorts {
  const ports = fakePorts(book({ reasons: ['고장', '변심'], pickup: '택배' }));
  ports.llm.classifyBy.concept = () => ({ primary: 'inq.change', others: [] });
  ports.llm.classifyBy.procedure = () => ({ primary: 'ASK', others: [] });
  ports.llm.classifyBy.choice_answer = () => ({
    primary: 'exchange',
    others: [],
  });
  ports.llm.classifyBy.need = ({ utterance, candidates }) => {
    const said = REASON_WORDS.find(([word]) => word.test(utterance))?.[1] ?? [];
    return {
      primary: candidates.find(({ id }) => said.includes(id))?.id ?? null,
      others: [],
    };
  };
  ports.llm.extractPatterns = { 주문번호: /A\d{3}/ };
  ports.tools.handlers['returns.create'] = () => toolOk({ result: 'ok' });
  ports.tools.handlers['exchanges.create'] = () => toolOk({ result: 'ok' });
  return ports;
}

const OPENING = 'A100 상품이 고장 났어요';

const pick = (procedureId: string): SopTurnInput => ({
  kind: 'choice',
  caseId: 'c1',
  procedureId,
});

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

/** 첫 메시지로 요청 건을 열고 선택지에서 반품을 골라 확인 카드를 받은 턴. 주문번호와 사유는 첫 메시지에서 읽었다. */
async function returnCard(ports: FakePorts): Promise<SopTurnResult> {
  const opened = await send(ports, OPENING);
  expect(opened.outcome).toBe('awaiting_choice');
  const shown = await send(ports, pick('return'), opened.state);
  expect(shown.outcome).toBe('awaiting_confirm');
  expect(caseOf(shown).values).toMatchObject({
    주문번호: { value: 'A100' },
    사유: { value: '고장' },
  });
  return shown;
}

/** 카드에서 값을 고치면서 수거 방법도 바꿔 반품 조건을 거짓으로 만든다. 남은 교환으로 선택지가 다시 나온다. */
async function changeOnCard(
  ports: FakePorts,
  changes: Record<string, unknown>,
): Promise<SopTurnResult> {
  const shown = await returnCard(ports);
  const reopened = await send(
    ports,
    answerCard(shown, 'modify', { ...changes, method: '방문' }),
    shown.state,
  );
  expect(reopened.outcome).toBe('awaiting_choice');
  return reopened;
}

/** 카드가 떠 있는 동안 새 절차집을 배포하고 카드에 답한다. 새 절차집에서는 반품 조건이 거짓이라 선택지가 다시 나온다. */
async function migrate(
  ports: FakePorts,
  shown: SopTurnResult,
  reasons: string[],
  pickup = '방문',
): Promise<SopTurnResult> {
  ports.book.add(book({ reasons, pickup }), 2);
  const migrated = await send(ports, answerCard(shown, 'confirm'), shown.state);
  expect(migrated.outcome).toBe('awaiting_choice');
  expect(caseOf(migrated).values).not.toHaveProperty('사유');
  return migrated;
}

describe('확인 카드에서 고객이 지운 값과 요청 건을 연 메시지', () => {
  it.each([
    ['선택형 값을 빈 글로 보내면', '사유', { reason: '' }],
    ['선택형 값을 null 로 보내면', '사유', { reason: null }],
    ['선택형 값에 없는 이름을 보내면', '사유', { reason: '기타' }],
    ['글 값을 빈 글로 보내면', '주문번호', { orderNo: '' }],
    ['글 값을 null 로 보내면', '주문번호', { orderNo: null }],
  ])('%s 첫 메시지에서 다시 읽지 않고 묻는다', async (_how, name, changes) => {
    const ports = setup();
    const reopened = await changeOnCard(ports, changes);
    const entered = await send(ports, pick('exchange'), reopened.state);

    expect(entered.outcome).toBe('asking');
    expect(askedNeeds(entered)).toEqual([name]);
  });

  it('선택지에 답한 글에서 다시 말한 값은 읽는다', async () => {
    const ports = setup();
    const reopened = await changeOnCard(ports, { reason: '' });
    const entered = await send(
      ports,
      '교환할게요. 그냥 마음이 바뀌었어요',
      reopened.state,
    );

    expect(entered.outcome).toBe('awaiting_confirm');
    expect(caseOf(entered).values).toMatchObject({ 사유: { value: '변심' } });
  });

  it('카드에서 비운 턴에도 되묻고 다음 턴의 답에서 값을 읽는다', async () => {
    const ports = setup();
    const shown = await returnCard(ports);
    const asked = await send(
      ports,
      answerCard(shown, 'modify', { reason: '' }),
      shown.state,
    );
    expect(askedNeeds(asked)).toEqual(['사유']);

    const answered = await send(ports, '사실 고장은 맞아요', asked.state);
    expect(answered.outcome).toBe('awaiting_confirm');
    expect(caseOf(answered).values).toMatchObject({ 사유: { value: '고장' } });
  });

  it('고친 값이 절차집 이행으로 지워져도 고치기 전 값을 다시 읽지 않는다', async () => {
    const ports = setup();
    const shown = await returnCard(ports);
    const edited = await send(
      ports,
      answerCard(shown, 'modify', { reason: '변심' }),
      shown.state,
    );
    expect(caseOf(edited).values).toMatchObject({ 사유: { value: '변심' } });

    const migrated = await migrate(ports, edited, ['고장', '단순 변심']);
    const entered = await send(ports, pick('exchange'), migrated.state);
    expect(askedNeeds(entered)).toEqual(['사유']);
  });
});

describe('절차집 이행이 지운 값과 요청 건을 연 메시지', () => {
  it('첫 메시지를 새 규격으로 다시 읽어 묻지 않고 채운다', async () => {
    const ports = setup();
    const migrated = await migrate(ports, await returnCard(ports), [
      '파손',
      '변심',
    ]);
    const entered = await send(ports, pick('exchange'), migrated.state);

    expect(entered.outcome).toBe('awaiting_confirm');
    expect(caseOf(entered).values).toMatchObject({ 사유: { value: '파손' } });
  });

  it('새 규격에 맞는 값이 첫 메시지에 없으면 지운 값을 되살리지 않고 묻는다', async () => {
    const ports = setup();
    const migrated = await migrate(ports, await returnCard(ports), [
      '변심',
      '오배송',
    ]);
    const entered = await send(ports, pick('exchange'), migrated.state);

    expect(entered.outcome).toBe('asking');
    expect(askedNeeds(entered)).toEqual(['사유']);
  });
});
