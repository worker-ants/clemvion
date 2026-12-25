import { readExtract } from '../llm/sop-llm.output';
import type { SopTurnResult } from './sop-run-turn';
import {
  askedNeeds,
  fakePorts,
  type FakePorts,
  sendViaCheckpoint as send,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';

/**
 * 고객이 쓰지 않은 수를 추출 LLM 이 답했을 때의 출처와 그 뒤의 처리. 「1,5개」 를 15 로, 「1.5만원」 을 50000 으로, 「-3도」 를
 * 3 으로 읽은 값은 고객이 말한 값(`user`)이 아니다. 버리지는 않고 `llm-composed` 로 낮추므로 자동화 수준과 `grounding` 에
 * 따라 의미 검증이나 되묻기가 더해진다.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「근거 확인」, `CLE-SOP-TURN-VALID-CHECK` 「의미 검증」, Task `CLE-T-20Q980` · `CLE-T-EZZBTH`.
 */

/** 수량 하나를 받아 도구를 부르는 절차. */
function quantityPorts(
  options: { automation?: 'auto' | 'confirm'; strict?: boolean } = {},
): FakePorts {
  const { automation = 'confirm', strict = false } = options;
  const type = automation === 'auto' ? 'read' : 'create';
  const ports = fakePorts(
    runnerBook((input) => {
      (input.tools as unknown[]).push({
        id: 'stock.use',
        type,
        ...(type === 'read' ? { access: 'public' } : {}),
        requiredRoles: [],
        input: { quantity: { kind: 'number' } },
        output: { result: { kind: 'string' } },
      });
      editProcedure(input, 'cancel', {
        condition: undefined,
        unavailable: undefined,
        outputs: undefined,
        next: undefined,
        needs: {
          수량: {
            type: { kind: 'number' },
            ...(strict ? { grounding: 'strict' } : {}),
            acquire: ['extract', 'ask'],
          },
        },
        automation,
        action: {
          toolId: 'stock.use',
          type,
          params: { quantity: '수량' },
          ...(type === 'read' ? {} : { idempotencyKey: ['수량'] }),
        },
      });
    }),
  );
  ports.llm.classifyBy.concept = () => ({ primary: 'inq.cancel', others: [] });
  ports.tools.handlers['stock.use'] = () => toolOk({ result: 'ok' });
  return ports;
}

/**
 * 추출 LLM 이 수 `value` 를 답한다. 인용 `quote` 를 주지 않으면 글 전체를 근거로 든다. 인용의 자리는 실제 어댑터와 같은 코드가
 * 찾는다.
 */
function answerNumber(ports: FakePorts, value: number, quote?: string): void {
  ports.llm.extractBy = (request) => {
    const parsed = readExtract(
      JSON.stringify({
        values: { 수량: { value, quote: quote ?? request.utterance } },
      }),
      request,
    );
    if (!parsed.ok) throw new Error('추출 출력의 형식이 맞지 않는다');
    return parsed.value;
  };
}

const quantity = (result: SopTurnResult) =>
  result.state.cases[0]?.values['수량'];
const cardQuantity = (result: SopTurnResult) =>
  result.state.cases[0]?.pendingAction?.params['quantity'];
const valueChecks = (ports: FakePorts) =>
  ports.llm.callsOf('judge', 'semantic_value');

describe('고객이 쓰지 않은 수를 추출 LLM 이 답했을 때', () => {
  it.each([
    ['1,5개 주세요', 5],
    ['1,500개 주세요', 1500],
    ['1.5만원이요', 15000],
    ['1.15억이요', 115_000_000],
    ['-3도예요', -3],
    ['-1.5만원이요', -15000],
    ['3만 5만원 두 개요', 30000],
    ['3만 5만원 두 개요', 50000],
  ])(
    '「%s」의 %d 는 고객이 말한 값이라 의미 검증 없이 확인 카드를 낸다',
    async (text, value) => {
      const ports = quantityPorts();
      answerNumber(ports, value);

      const result = await send(ports, text);

      expect(quantity(result)).toMatchObject({ value, source: 'user' });
      expect(valueChecks(ports)).toHaveLength(0);
      expect(cardQuantity(result)).toMatchObject({ value, aiGenerated: false });
    },
  );

  it('확인 수준이면 값을 의미 검증하고, 통과하면 카드에 AI 작성으로 표시한다', async () => {
    const ports = quantityPorts();
    answerNumber(ports, 15);

    const result = await send(ports, '1,5개 주세요');

    expect(valueChecks(ports)).toHaveLength(1);
    expect(quantity(result)).toMatchObject({
      value: 15,
      source: 'llm-composed',
    });
    expect(cardQuantity(result)).toMatchObject({
      value: 15,
      aiGenerated: true,
    });
  });

  it('확인 수준에서 의미 검증이 떨어지면 카드를 내지 않고 되묻는다', async () => {
    const ports = quantityPorts();
    answerNumber(ports, 15);
    ports.llm.judgeBy = () => ({ verdict: 'false', reason: '다른 수' });

    const result = await send(ports, '1,5개 주세요');

    expect(result.outcome).toBe('asking');
    expect(askedNeeds(result)).toEqual(['수량']);
    expect(quantity(result)).toBeUndefined();
  });

  it('엄격한 참조값이면 버리고 되묻는다', async () => {
    const ports = quantityPorts({ strict: true });
    answerNumber(ports, 15);

    const result = await send(ports, '1,5개 주세요');

    expect(result.outcome).toBe('asking');
    expect(askedNeeds(result)).toEqual(['수량']);
    expect(valueChecks(ports)).toHaveLength(0);
  });

  it('자동 수준이면 의미 검증도 되묻기도 없이 출처만 낮춘다', async () => {
    const ports = quantityPorts({ automation: 'auto' });
    answerNumber(ports, 15);

    await send(ports, '1,5개 주세요');

    expect(
      ports.tools.callsTo('stock.use').map((call) => call.args['quantity']),
    ).toEqual([expect.objectContaining({ value: 15, source: 'llm-composed' })]);
    expect(valueChecks(ports)).toHaveLength(0);
  });

  it('인용이 수의 한 부분이어도 값이 고객이 쓴 수와 같으면 고객이 말한 값이다', async () => {
    const ports = quantityPorts();
    answerNumber(ports, -3, '3도');

    const result = await send(ports, '-3도예요');

    expect(quantity(result)).toMatchObject({
      value: -3,
      source: 'user',
      evidence: { start: 1, end: 3 },
    });
    expect(valueChecks(ports)).toHaveLength(0);
  });

  it('같은 숫자가 다른 수 안에 먼저 나와도 고객이 말한 값이다', async () => {
    const ports = quantityPorts();
    answerNumber(ports, 5, '5');

    const result = await send(ports, '주문 1005 에서 5개');

    expect(quantity(result)).toMatchObject({
      value: 5,
      source: 'user',
      evidence: { start: 11, end: 12 },
    });
    expect(valueChecks(ports)).toHaveLength(0);
  });

  // 소수에 붙은 단위와 부호를 읽기 전에는 앞의 셋이 고객이 말한 값으로 지나갔다. 그다음 둘은 새 규칙이 만드는 비용이다.
  // 「만」 이 「뿐」 의 뜻이거나 붙임표가 목록 표시여도 글만 보고는 단위 · 부호와 가를 수 없다.
  describe.each([
    ['1.5만원이요', 50000],
    ['1.5만원이요', 1.5],
    ['-3도예요', 3],
    ['1.5만 주세요', 1.5],
    ['-3개 주세요', 3],
    // 되풀이된 단위를 더한 수
    ['3만 5만원 두 개요', 80000],
    // 인용이 고객이 쓴 수의 한 부분이다.
    ['-3도예요', 3, '3도'],
    ['15개 주세요', 5, '5개'],
  ])('「%s」을 %d 로 답하면', (text, value, quote?: string) => {
    it('확인 수준에서는 의미 검증을 거쳐 카드에 AI 작성으로 표시한다', async () => {
      const ports = quantityPorts();
      answerNumber(ports, value, quote);

      const result = await send(ports, text);

      expect(valueChecks(ports)).toHaveLength(1);
      expect(quantity(result)).toMatchObject({ value, source: 'llm-composed' });
      expect(cardQuantity(result)).toMatchObject({ value, aiGenerated: true });
    });

    it('엄격한 참조값이면 버리고 되묻는다', async () => {
      const ports = quantityPorts({ strict: true });
      answerNumber(ports, value, quote);

      const result = await send(ports, text);

      expect(result.outcome).toBe('asking');
      expect(askedNeeds(result)).toEqual(['수량']);
      expect(valueChecks(ports)).toHaveLength(0);
    });
  });
});
