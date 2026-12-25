/**
 * 범위 밖 문의가 이어지면 대화를 `out_of_scope` 로 끝낸다.
 * 근거: NERV `CLE-SOP-TURN-CASE` 「범위 밖 문의」, REQ-SOPTURN-064.
 */
import { NONE_CONCEPT_ID } from '../book';
import {
  createInitialSopRunnerState,
  readSopRunnerState,
  serializeSopRunnerState,
} from './sop-runner-state';
import type { SopTurnResult } from './sop-run-turn';
import type { SopRunnerState, SopTurnContext } from './sop-runner.types';
import {
  askedNeeds,
  fakePorts,
  sendViaCheckpoint,
  throughCheckpoint,
  toolOk,
  type FakePorts,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';

const ALLOWED: Partial<SopTurnContext> = { outOfScopeAllowed: true };
const COUPON = '쿠폰은 어디서 받나요?';
const POINTS = '적립금도 궁금해요';

function setup(edit?: Parameters<typeof runnerBook>[0]): FakePorts {
  const ports = fakePorts(runnerBook(edit));
  ports.llm.classifyBy.concept = (request) => {
    const id = /조회/.test(request.utterance)
      ? 'inq.status'
      : /취소/.test(request.utterance)
        ? 'inq.cancel'
        : /교환|반품/.test(request.utterance)
          ? 'inq.change'
          : null;
    return { primary: id, others: [] };
  };
  ports.llm.extractPatterns = { 주문번호: /A\d{3}/ };
  ports.tools.handlers['orders.get'] = () => toolOk({ status: '결제완료' });
  ports.tools.handlers['orders.cancel'] = () => toolOk({ result: '취소 접수' });
  ports.tools.handlers['kb.search'] = () => toolOk({ rows: [] });
  return ports;
}

/** 메시지를 차례로 보낸다. 끝난 결과를 모두 돌려준다. */
async function talk(
  ports: FakePorts,
  texts: string[],
  context: Partial<SopTurnContext> = ALLOWED,
  state: SopRunnerState = createInitialSopRunnerState(),
): Promise<SopTurnResult[]> {
  const results: SopTurnResult[] = [];
  let current = state;
  for (const text of texts) {
    const result = await sendViaCheckpoint(ports, text, current, context);
    results.push(result);
    current = result.state;
  }
  return results;
}

const outcomes = (results: SopTurnResult[]) =>
  results.map((result) => result.outcome);
const eventsOf = (result: SopTurnResult, type: string) =>
  result.trace.filter((event) => event.type === type);

describe('runTurn 범위 밖 문의', () => {
  it('포트를 쓰지 않는 노드는 몇 번이 이어져도 되묻고 체크포인트에 아무것도 더하지 않는다', async () => {
    const ports = setup();
    const results = await talk(ports, [COUPON, POINTS, COUPON], {});

    expect(outcomes(results)).toEqual(['answered', 'answered', 'answered']);
    for (const result of results) {
      expect(serializeSopRunnerState(result.state)).not.toHaveProperty(
        'outOfScopeMessage',
      );
      expect(result).not.toHaveProperty('customerMessage');
      expect(result.reply.text).not.toBe('');
    }
    expect(ports.llm.callsOf('compose', 'reply')).toHaveLength(3);
  });

  it('첫 메시지에는 한 번 되묻고 원문을 체크포인트에 둔다', async () => {
    const ports = setup();
    const [first] = await talk(ports, [COUPON]);

    expect(first.outcome).toBe('answered');
    expect(first.reply.text).not.toBe('');
    expect(first.state.pendingInput).toBe('message');
    expect(throughCheckpoint(first.state).outOfScopeMessage).toBe(COUPON);
    expect(first).not.toHaveProperty('customerMessage');
  });

  it('다음 메시지도 범위 밖이면 답하지 않고 두 메시지를 받은 순서대로 이어 돌려준다', async () => {
    const ports = setup();
    const [, second] = await talk(ports, [COUPON, POINTS]);

    expect(second.outcome).toBe('out_of_scope');
    expect(second.customerMessage).toBe(`${COUPON}\n${POINTS}`);
    expect(second.reply).toEqual({
      text: '',
      cards: [],
      choices: [],
      asking: [],
    });
    expect(second.state.pendingInput).toBeNull();
    expect(second.handoff).toBeNull();
    expect(second.error).toBeNull();
  });

  it('나가는 턴에는 응답 작성도 안내 문서 검색도 하지 않는다', async () => {
    const ports = setup();
    const [first] = await talk(ports, [COUPON]);
    const composed = ports.llm.callsOf('compose', 'reply').length;
    const tools = ports.tools.calls.length;

    await talk(ports, [POINTS], ALLOWED, first.state);

    expect(ports.llm.callsOf('compose', 'reply')).toHaveLength(composed);
    expect(ports.tools.calls).toHaveLength(tools);
  });

  it('나가는 턴의 고객 메시지는 대화 기록에 남고 응답은 남지 않는다', async () => {
    const ports = setup();
    const [first, second] = await talk(ports, [COUPON, POINTS]);

    expect(second.state.history).toEqual([
      { role: 'customer', text: COUPON },
      { role: 'agent', text: first.reply.text },
      { role: 'customer', text: POINTS },
    ]);
    expect(second.state.counters.turns).toBe(2);
  });

  it('추적에는 unmatched 와 턴 결과가 남고 reply 는 남지 않는다', async () => {
    const ports = setup();
    const [first, second] = await talk(ports, [COUPON, POINTS]);

    expect(eventsOf(first, 'reply')).toHaveLength(1);
    expect(eventsOf(second, 'reply')).toEqual([]);
    expect(
      eventsOf(second, 'unmatched').map((event) => [event.caseId, event.data]),
    ).toEqual([[null, { kind: 'concept' }]]);
    expect(eventsOf(second, 'turn_end')[0].data).toMatchObject({
      reason: 'out_of_scope',
    });
  });

  /** 조회를 마친 요청 건이 `idle` 로 남는 절차집. 다음 절차가 확인을 받는 절차라 저절로 이어지지 않는다. */
  const idleAfterStatus = () => {
    const ports = setup((input) =>
      editProcedure(input, 'status', { next: ['cancel'] }),
    );
    ports.llm.classifyBy.procedure = () => ({ primary: null, others: [] });
    return ports;
  };

  it('사이에 처리한 요청이 있으면 처음부터 다시 센다', async () => {
    const results = await talk(idleAfterStatus(), [
      COUPON,
      'A100 주문 조회해 주세요',
      POINTS,
      COUPON,
    ]);

    expect(outcomes(results)).toEqual([
      'answered',
      'answered',
      'answered',
      'out_of_scope',
    ]);
    expect(results[1].state).not.toHaveProperty('outOfScopeMessage');
    expect(results[3].customerMessage).toBe(`${POINTS}\n${COUPON}`);
  });

  it('요청 건이 idle 이어도 범위 밖 문의가 이어지면 나간다', async () => {
    const results = await talk(idleAfterStatus(), [
      'A100 주문 조회해 주세요',
      COUPON,
      POINTS,
    ]);

    expect(results[0].state.cases[0].status).toBe('idle');
    expect(outcomes(results)).toEqual(['answered', 'answered', 'out_of_scope']);
    expect(results[2].customerMessage).toBe(`${COUPON}\n${POINTS}`);
  });

  describe('진행 중인 요청 건이 있으면 나가지 않는다', () => {
    it('값을 묻는 중', async () => {
      const ports = setup();
      const results = await talk(ports, ['주문 조회해 주세요', COUPON, POINTS]);

      expect(askedNeeds(results[0])).toEqual(['주문번호']);
      // 되묻는 횟수 한도에 닿으면 전처럼 처리를 넘긴다.
      expect(outcomes(results)).toEqual(['asking', 'asking', 'handoff']);
      for (const result of results) {
        expect(result.state).not.toHaveProperty('outOfScopeMessage');
      }
    });

    it('확인을 기다리는 중', async () => {
      const ports = setup();
      const results = await talk(ports, [
        'A100 주문 취소해 주세요',
        COUPON,
        POINTS,
      ]);
      expect(outcomes(results)).toEqual([
        'awaiting_confirm',
        'awaiting_confirm',
        'awaiting_confirm',
      ]);
      expect(results[2].reply.cards).toHaveLength(1);
      expect(results[2].state).not.toHaveProperty('outOfScopeMessage');
    });

    it('선택을 기다리는 중', async () => {
      const ports = setup();
      ports.llm.classifyBy.procedure = () => ({ primary: 'ASK', others: [] });
      ports.llm.classifyBy.choice_answer = () => ({
        primary: null,
        others: [],
      });
      const results = await talk(ports, [
        '교환이나 반품 하고 싶어요',
        COUPON,
        POINTS,
      ]);
      expect(outcomes(results)).toEqual([
        'awaiting_choice',
        'awaiting_choice',
        'awaiting_choice',
      ]);
      // 받은 요청 건이 없어 받지 못한 발화로는 남지만 범위 밖 문의로는 보지 않는다.
      expect(eventsOf(results[2], 'unmatched')).toHaveLength(1);
      expect(results[2].state).not.toHaveProperty('outOfScopeMessage');
    });

    it('다른 세션이 잡은 대상을 기다리는 중', async () => {
      const ports = setup();
      const [card] = await talk(ports, ['A100 주문 취소해 주세요']);
      const state = throughCheckpoint(card.state);
      // 같은 주문을 기다리는 요청 건을 더한다. 잠금은 앞 요청 건이 가지고 있다.
      state.cases[0].status = 'done';
      state.cases.push({
        ...structuredClone(state.cases[0]),
        id: 'c2',
        status: 'blocked_on_lock',
        waitingLock: { classId: 'Order', value: 'A100' },
      });
      const results = await talk(ports, [COUPON, POINTS], ALLOWED, state);
      expect(outcomes(results)).not.toContain('out_of_scope');
      expect(results[1].state).not.toHaveProperty('outOfScopeMessage');
    });
  });

  it('개념은 정해졌지만 맞는 절차가 없는 메시지는 전처럼 되묻는다', async () => {
    const ports = setup();
    ports.llm.classifyBy.procedure = () => ({ primary: null, others: [] });
    const results = await talk(ports, [
      '교환이나 반품 하고 싶어요',
      '교환이요 반품이요',
      '반품 말고 교환',
    ]);

    expect(outcomes(results)).not.toContain('out_of_scope');
    expect(eventsOf(results[0], 'unmatched')[0].data).toEqual({
      kind: 'procedure',
    });
    expect(results[2].state).not.toHaveProperty('outOfScopeMessage');
  });

  it('최대 턴에 닿은 턴이어도 max_turns 로 바꾸지 않는다', async () => {
    const ports = setup();
    const context = { ...ALLOWED, limits: { maxTurns: 2 } };
    const [, second] = await talk(ports, [COUPON, POINTS], context);

    expect(second.outcome).toBe('out_of_scope');
    expect(eventsOf(second, 'limit')).toEqual([]);
  });

  it('되묻는 턴이 최대 턴이면 max_turns 로 끝난다', async () => {
    const ports = setup();
    const context = { ...ALLOWED, limits: { maxTurns: 1 } };
    const [first] = await talk(ports, [COUPON], context);

    expect(first.outcome).toBe('max_turns');
    expect(first.reply.text).not.toBe('');
  });

  it('되물은 뒤 고객이 끝내겠다고 하면 넘기지 않고 user_ended 로 끝난다', async () => {
    const ports = setup();
    ports.llm.classifyBy.concept = (request) => ({
      primary: /그만/.test(request.utterance) ? 'END' : null,
      others: [],
    });
    const [first, second] = await talk(ports, [COUPON, '그만할게요']);

    expect(first.state.outOfScopeMessage).toBe(COUPON);
    expect(second.outcome).toBe('user_ended');
    expect(second).not.toHaveProperty('customerMessage');
  });

  it('분류가 제공자 에러로 끝난 턴은 세지 않고 턴 전 상태를 둔다', async () => {
    const ports = setup();
    const [first] = await talk(ports, [COUPON]);
    ports.llm.failOn = { op: 'classify', kind: 'timeout' };
    const [failed] = await talk(ports, [POINTS], ALLOWED, first.state);
    expect(failed.outcome).toBe('error');
    expect(failed).not.toHaveProperty('customerMessage');
    expect(failed.state).toEqual(throughCheckpoint(first.state));

    // 같은 메시지를 다시 처리하면 그때 나간다.
    ports.llm.failOn = null;
    const [retried] = await talk(ports, [POINTS], ALLOWED, failed.state);
    expect(retried.outcome).toBe('out_of_scope');
    expect(retried.customerMessage).toBe(`${COUPON}\n${POINTS}`);
  });

  it('개념 후보를 추리지 못한 메시지는 세지 않는다', async () => {
    const ports = setup();
    const context = { ...ALLOWED, limits: { candidateClassifyLimit: 1 } };
    const results = await talk(ports, [COUPON, POINTS], context);

    expect(eventsOf(results[0], 'concept')[0].data).toHaveProperty(
      'narrowFailed',
    );
    expect(outcomes(results)).toEqual(['answered', 'answered']);
    expect(results[1].state).not.toHaveProperty('outOfScopeMessage');
  });

  it('처리 도중 턴 LLM 호출 한도에 닿은 턴은 판정하지 않는다', async () => {
    const ports = setup();
    const [first] = await talk(ports, [COUPON]);
    const [limited] = await talk(
      ports,
      [POINTS],
      { ...ALLOWED, limits: { maxLlmCallsPerTurn: 0 } },
      first.state,
    );
    expect(limited.outcome).toBe('handoff');
    expect(limited.handoff?.reason).toBe('limit');
    expect(limited).not.toHaveProperty('customerMessage');
  });

  it('노드가 포트를 쓰지 않게 되면 앞서 되물은 기록을 지운다', async () => {
    const ports = setup();
    const [first] = await talk(ports, [COUPON]);
    const [second] = await talk(ports, [POINTS], {}, first.state);
    expect(second.outcome).toBe('answered');
    expect(second.state).not.toHaveProperty('outOfScopeMessage');
  });

  it('기록이 없는 옛 체크포인트는 되물은 적이 없는 것으로 읽는다', async () => {
    const ports = setup();
    const old = JSON.parse(
      JSON.stringify(createInitialSopRunnerState()),
    ) as unknown;
    const state = readSopRunnerState(old)!;
    expect(state).not.toHaveProperty('outOfScopeMessage');
    const [first] = await talk(ports, [COUPON], ALLOWED, state);
    expect(first.outcome).toBe('answered');
  });

  it('나간 턴에 새 요청 건을 만들지 않는다', async () => {
    const ports = setup();
    const [, second] = await talk(ports, [COUPON, POINTS]);
    expect(second.state.cases).toEqual([]);
    expect(
      second.state.cases.some((item) => item.concept === NONE_CONCEPT_ID),
    ).toBe(false);
  });
});
