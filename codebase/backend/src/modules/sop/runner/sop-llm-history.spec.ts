import type {
  SopClassifyPurpose,
  SopComposePurpose,
  SopJudgePurpose,
} from './sop-runner.ports';
import { createInitialSopRunnerState } from './sop-runner-state';
import type { SopHistoryEntry, SopTurnInput } from './sop-runner.types';
import type { SopTurnResult } from './sop-run-turn';
import {
  type FakeLlmCall,
  fakePorts,
  type FakePorts,
  sendViaCheckpoint,
  toolOk,
} from './__tests__/sop-fakes';
import { editProcedure, runnerBook } from './__tests__/sop-runner-book';

/**
 * runner 가 LLM 을 부를 때마다 이 턴 전까지의 대화(`history`)를 넘기는가. 호출 하나에서 빠져도 다른 호출의 시험은 통과하므로
 * 목적마다 따로 본다.
 * 근거: NERV `CLE-SOP-TURN-LLM`, Task `CLE-T-TN63F5`.
 */

/** 대화 기록을 받는 호출. 목적이 늘면 여기에 줄을 더해야 타입 검사를 통과한다. */
const CALLS: {
  classify: Record<SopClassifyPurpose, Scenario>;
  extract: Record<'extract', Scenario>;
  judge: Record<SopJudgePurpose, Scenario>;
  compose: Record<SopComposePurpose, Scenario>;
} = {
  classify: {
    concept: 'cancel',
    procedure: 'return',
    choice_answer: 'return',
    need: 'cancel',
    list_pick: 'return',
  },
  extract: { extract: 'cancel' },
  judge: {
    semantic_value: 'cancel',
    semantic_text: 'cancel',
    intent: 'cancel',
  },
  compose: { reply: 'cancel', card_summary: 'cancel', need_text: 'cancel' },
};

type Scenario = keyof typeof SCENARIOS;
type Turn = SopTurnInput | string | ((before: SopTurnResult) => SopTurnInput);

/** 첫 턴은 두 시나리오 모두 요청 건을 열지 않는 인사다. 둘째 턴부터 앞 대화가 있다. */
const SCENARIOS = {
  /** 값 획득 · 의미 검증 · 카드 요약까지 간 뒤 확정하면 승인 수준이라 의도 부합을 판정한다. */
  cancel: ['안녕하세요', 'A100 주문 변심으로 취소할게요', confirmCard],
  /** 절차를 정하지 못해 선택지를 내고, 글로 온 답에서 절차와 상품을 고른다. */
  return: ['안녕하세요', '상품이 고장 났어요', '양말을 반품할게요'],
} satisfies Record<string, Turn[]>;

function confirmCard({ reply }: SopTurnResult): SopTurnInput {
  const [{ caseId, actionId, version }] = reply.cards;
  return {
    kind: 'confirmation',
    caseId,
    actionId,
    version,
    decision: 'confirm',
  };
}

const ITEMS = [{ name: '티셔츠' }, { name: '양말' }];

function setup(): FakePorts {
  const ports = fakePorts(
    runnerBook((input) => {
      const tools = input.tools as Record<string, unknown>[];
      tools.push({
        id: 'items.recent',
        type: 'read',
        requiredRoles: [],
        input: { userId: { kind: 'string' } },
        output: {},
        rows: { name: { kind: 'string' } },
      });
      tools.find(({ id }) => id === 'orders.cancel')!.input = {
        orderNo: { kind: 'string' },
        reasonType: { kind: 'enum', values: ['변심', '지연'] },
        reason: { kind: 'text' },
      };
      const cancel = (
        input.procedures as {
          id: string;
          needs: Record<string, unknown>;
          action: Record<string, unknown>;
        }[]
      ).find(({ id }) => id === 'cancel')!;
      editProcedure(input, 'cancel', {
        needs: {
          ...cancel.needs,
          사유구분: {
            type: { kind: 'enum', values: ['변심', '지연'] },
            acquire: ['classify', 'ask'],
          },
          사유: {
            type: { kind: 'text' },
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
        escalateTo: {
          level: 'approve',
          when: { '==': [{ var: '상태' }, '결제완료'] },
          reason: '승인 필요',
        },
      });
      editProcedure(input, 'return', {
        needs: {
          상품: {
            type: { kind: 'string' },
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
          },
        },
      });
    }),
  );
  const pick = (primary: string | null) => ({ primary, others: [] });
  ports.llm.classifyBy = {
    concept: ({ utterance }) =>
      pick(
        /취소/.test(utterance)
          ? 'inq.cancel'
          : /고장/.test(utterance)
            ? 'inq.change'
            : null,
      ),
    procedure: () => pick('ASK'),
    choice_answer: () => pick('return'),
    need: () => pick('변심'),
    list_pick: () => pick('1'),
  };
  ports.llm.extractPatterns = { 주문번호: /A\d{3}/ };
  ports.tools.handlers['orders.get'] = () => toolOk({ status: '결제완료' });
  ports.tools.handlers['items.recent'] = () => toolOk({ rows: ITEMS });
  return ports;
}

/** 시나리오를 돌려 앞 대화가 있는 턴의 호출을 그 턴 전까지의 대화와 짝짓는다. */
async function callsAfterGreeting(
  scenario: Scenario,
): Promise<{ call: FakeLlmCall; before: SopHistoryEntry[] }[]> {
  const ports = setup();
  const seen: { call: FakeLlmCall; before: SopHistoryEntry[] }[] = [];
  let state = createInitialSopRunnerState();
  let last: SopTurnResult | null = null;
  for (const turn of SCENARIOS[scenario] as Turn[]) {
    const before = state.history;
    const from = ports.llm.calls.length;
    last = await sendViaCheckpoint(
      ports,
      typeof turn === 'function' ? turn(last!) : turn,
      state,
    );
    state = last.state;
    if (before.length === 0) continue;
    for (const call of ports.llm.calls.slice(from)) seen.push({ call, before });
  }
  return seen;
}

describe('LLM 호출마다 이 턴 전까지의 대화를 넘긴다', () => {
  it.each(
    Object.entries(CALLS).flatMap(([op, purposes]) =>
      Object.entries(purposes).map(
        ([purpose, scenario]) => [op, purpose, scenario as Scenario] as const,
      ),
    ),
  )('%s · %s', async (op, purpose, scenario) => {
    const calls = (await callsAfterGreeting(scenario)).filter(
      ({ call }) => call.op === op && call.purpose === purpose,
    );

    expect(calls.length).toBeGreaterThan(0);
    for (const { call, before } of calls) {
      expect(before[0]).toEqual({ role: 'customer', text: '안녕하세요' });
      expect((call.request as { history: SopHistoryEntry[] }).history).toEqual(
        before,
      );
    }
  });
});
