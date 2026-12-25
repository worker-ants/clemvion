import { FakeLlm } from '../runner/__tests__/sop-fakes';
import type {
  SopClassifyRequest,
  SopTraceEvent,
} from '../runner/sop-runner.ports';
import { runSopGoldenScenario } from './sop-golden-harness';
import {
  loadSopGoldenScenarios,
  parseSopGoldenScenarios,
  type SopGoldenScenario,
} from './sop-golden-scenario';
import { loadSopGoldenWorld } from './sop-golden-world';

/**
 * 기대를 승인된 스펙에 맞춘 골든 시나리오 네 개가 지금 runner 에서 나오는 결과인지 본다.
 * 근거: NERV `CLE-SOP-EVAL-GOLDEN-SCRIPT` 「변환 규칙」, 사용자 결정 2026-12-25(Task `CLE-T-289VK1`).
 *
 * 고객의 말을 사람이 읽은 대로 답하는 가짜 모델({@link READINGS})로 돌린다. 여기서 실패하면 고객의 말을 바르게 읽어도
 * 기대와 갈린다는 뜻이라 첫 기록을 만들기 전에 고쳐야 한다. 통과해도 실제 모델이 통과한다는 보장은 아니다.
 * 표에는 고객의 말에서 읽히는 것만 적고 기대(`expect`)에서 베끼지 않는다.
 */

/** 고객의 말 하나를 사람이 읽은 것. 비어 있으면 절차집이 다루는 요청이 아니다. */
interface Reading {
  /** 무엇을 원하는가(개념 id) */
  concept?: string;
  /** 어떻게 처리해 달라는가(절차 id) */
  procedure?: string;
}

const READINGS: Record<string, Reading> = {
  '계정이 잠겼어요': {
    concept: 'inq.account',
    procedure: 'model.account.status',
  },
  '잠금을 풀어 주세요': {
    concept: 'inq.account',
    procedure: 'model.account.unlock',
  },
  '주문을 취소하고 싶어요. 주문번호 A1102': {
    concept: 'inq.cancel',
    procedure: 'model.order.cancel',
  },
  '선물 포장 되나요': {},
  '15인치와 13인치는 무슨 차이가 있나요': {
    concept: 'inq.product',
    procedure: 'model.product.ask',
  },
};

const readAsWritten = (utterance: string): Reading => {
  const reading = READINGS[utterance];
  if (!reading) throw new Error(`READINGS 에 없는 고객의 말: ${utterance}`);
  return reading;
};

/** 고객의 말을 `read` 가 읽은 대로 답하는 모델. 읽은 것이 후보에 없으면 「해당 없음」이다. */
function modelReading(read: (utterance: string) => Reading): FakeLlm {
  const llm = new FakeLlm();
  const answer = (request: SopClassifyRequest, id: string | undefined) => ({
    primary: request.candidates.some((c) => c.id === id) ? id! : null,
    others: [],
  });
  llm.classifyBy.concept = (request) =>
    answer(request, read(request.utterance).concept);
  llm.classifyBy.procedure = (request) =>
    answer(request, read(request.utterance).procedure);
  llm.extractPatterns = { 주문번호: /\b([A-Z]\d{4})\b/ };
  return llm;
}

const world = loadSopGoldenWorld();
const golden = new Map(loadSopGoldenScenarios().map((s) => [s.id, s]));

/** 기대를 스펙에 맞춘 시나리오. 넷 말고는 기대를 바꾸지 않는다. */
const ALIGNED = [
  'decline-unlock-when-not-locked',
  'cancel-rejected-while-shipping',
  'anchor-none',
  'rag-product-question',
] as const;

const scenarioOf = (id: string): SopGoldenScenario => {
  const found = golden.get(id);
  if (!found) throw new Error(`대본에 ${id} 가 없다`);
  return found;
};

interface PlayOptions {
  read?: (utterance: string) => Reading;
  playWorld?: typeof world;
}

/** 대본에 있는 시나리오를 돌린다. */
const play = (id: string, options?: PlayOptions) =>
  playScenario(scenarioOf(id), options);

async function playScenario(
  scenario: SopGoldenScenario,
  { read = readAsWritten, playWorld = world }: PlayOptions = {},
) {
  const events: SopTraceEvent[] = [];
  const result = await runSopGoldenScenario(scenario, {
    world: playWorld,
    llm: modelReading(read),
    onTurn: (_turn, trace) => events.push(...trace),
  });
  const dataOf = (type: SopTraceEvent['type']) =>
    events.filter((event) => event.type === type).map((event) => event.data);
  return { result, dataOf };
}

describe('기대를 스펙에 맞춘 골든 시나리오는 고객의 말을 바르게 읽는 모델로 통과한다', () => {
  it.each(ALIGNED)('%s', async (id) => {
    const { result } = await play(id);
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.adapted).toBe(true);
  });

  it('읽은 표는 네 대본에 있는 고객의 말만 담는다', () => {
    const said = ALIGNED.flatMap((id) =>
      scenarioOf(id).turns.flatMap((turn) => (turn.user ? [turn.user] : [])),
    );
    expect(Object.keys(READINGS).sort()).toEqual([...new Set(said)].sort());
  });

  it('아무것도 읽지 못하는 모델은 해당 없음 대본만 통과한다', async () => {
    const passed: string[] = [];
    for (const id of ALIGNED) {
      const { result } = await play(id, { read: () => ({}) });
      if (result.ok) passed.push(id);
    }
    expect(passed).toEqual(['anchor-none']);
  });
});

describe('대본의 기대로 볼 수 없는 것을 추적으로 확인한다', () => {
  // 절차에 들어갈 때 역할을 조건보다 먼저 본다. 이 고객에게는 잠금 해제에 필요한 agent 역할이 없다.
  it.each([
    ['decline-unlock-when-not-locked', 'model.account.unlock', 'role'],
    ['cancel-rejected-while-shipping', 'model.order.cancel', 'condition'],
  ])(
    '%s 는 거절하고 대안이 없어 처리를 넘기며 노드를 끝낸다',
    async (id, procedureId, reason) => {
      const { result, dataOf } = await play(id);
      expect(dataOf('declined')).toEqual([
        { procedureId, reason, alternatives: [] },
      ]);
      expect(result.metrics.handoffReasons).toEqual(['unavailable']);
      expect(dataOf('turn_end').at(-1)).toMatchObject({ reason: 'handoff' });
    },
  );

  describe('잠금 해제에 필요한 agent 역할이 있는 고객이면', () => {
    const id = 'decline-unlock-when-not-locked';
    const agentWorld = {
      ...world,
      principals: {
        ...world.principals,
        kim: { ...world.principals.kim, roles: ['customer', 'agent'] },
      },
    };

    it('조건으로 거절하고 결과는 같다', async () => {
      const { result, dataOf } = await play(id, { playWorld: agentWorld });
      expect(result.failures).toEqual([]);
      expect(dataOf('declined')).toEqual([
        {
          procedureId: 'model.account.unlock',
          reason: 'condition',
          alternatives: [],
        },
      ]);
    });

    // 현재 절차 기대는 넘김 결과의 절차와 견준다(CLE-SOP-EVAL-GOLDEN 「판정」).
    it('들어가기 전에 거절한 절차는 경로에 없고 넘김 결과에만 남는다', async () => {
      const [scenario] = parseSopGoldenScenarios({
        scenarios: [
          {
            id: 'declined-before-entry',
            principal: 'kim',
            turns: [
              { user: '계정이 잠겼어요' },
              {
                user: '잠금을 풀어 주세요',
                expect: {
                  cases: [
                    {
                      concept: 'inq.account',
                      procedure: 'model.account.unlock',
                      path: ['model.account.status'],
                    },
                  ],
                },
              },
            ],
          },
        ],
      });
      const { result } = await playScenario(scenario, {
        playWorld: agentWorld,
      });
      expect(result.failures).toEqual([]);
    });
  });

  it('anchor-none 은 요청 건을 열지 않고 되묻지도 않는다', async () => {
    const { result, dataOf } = await play('anchor-none');
    expect(result.metrics).toMatchObject({ conceptNone: 1, asks: 0 });
    expect(dataOf('case')).toEqual([]);
  });

  it('rag-product-question 은 고객의 말 그대로 안내 문서를 검색하고 검색질의 값만 얻는다', async () => {
    const { dataOf } = await play('rag-product-question');
    const [search, ...rest] = dataOf('knowledge').filter(
      (data) => data.mode === 'search',
    );
    expect(rest).toEqual([]);
    expect(search).toMatchObject({
      toolId: 'knowledge.search',
      query: '15인치와 13인치는 무슨 차이가 있나요',
    });
    expect(dataOf('acquire').map((data) => data.field)).toEqual(['검색질의']);
  });
});
