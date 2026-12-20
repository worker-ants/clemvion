import { sopModelLike } from '../eval/__tests__/sop-model-like';
import { runSopGoldenScenario } from '../eval/sop-golden-harness';
import { sopGoldenScenarioSetPath } from '../eval/sop-golden-run';
import {
  loadSopGoldenScenarios,
  type SopGoldenScenario,
} from '../eval/sop-golden-scenario';
import { loadSopTemplateWorld } from '../eval/sop-template-world';
import type {
  SopClassifyRequest,
  SopClassifyResult,
  SopExtractResult,
  SopLlmPort,
  SopTraceEvent,
} from '../runner/sop-runner.ports';

/**
 * 템플릿 시나리오(`eval/sop/scenarios/template.yaml`)를 모두 돌려 기대가 지금 runner 에서 나올 수 있는지 본다.
 * 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「파일 구성」, `CLE-SOP-EVAL` 「실제 모델 평가」.
 *
 * 실제 모델의 통과율은 기대가 나올 수 있을 때만 모델의 품질을 뜻한다. 그래서 고객의 말을 사람이 읽은 대로 답하는 가짜
 * 모델({@link READINGS})로 대본을 돌린다. 여기서 실패하는 대본은 어떤 모델로도 통과할 수 없다. 대본의 기대나 runner ·
 * 템플릿 가운데 한쪽이 틀린 것이다.
 *
 * - 표에는 고객의 말에서 읽히는 것만 적는다. 기대(`expect`)에서 베끼지 않는다.
 * - 실제 모델이 이렇게 답하는지는 보지 않는다. 그것은 `eval:sop --live --scenarios template` 이 잰다.
 */

/** 고객의 말 하나를 사람이 읽은 것. 적지 않은 판단은 「해당 없음」이나 「말하지 않음」이다. */
interface Reading {
  /** 무엇을 원하는가(개념 id). 앞 질문에 답하는 말처럼 새 요청이 아니면 적지 않는다 */
  concept?: string;
  /** 같은 말에서 함께 읽은 다른 요청 */
  others?: SopClassifyResult['others'];
  /** 어떻게 처리해 달라는가(절차 id) */
  procedure?: string;
  /** 사유 코드 */
  reason?: string;
  /** 수거 신청 여부 코드 */
  pickup?: 'T' | 'F';
  /** 말로 가리킨 상품의 이름. 「셔츠」처럼 일부만 말했어도 그 주문에 하나뿐이면 적는다 */
  item?: string;
  /** 말에 글자 그대로 있는 값 */
  stated?: Record<string, string>;
}

const READINGS: Record<string, Reading> = {
  '제 주문 내역 좀 보여 주세요': {
    concept: 'inq.orders',
    procedure: 'model.order.list',
  },
  '2026-11-01 부터 2026-12-10 까지요': {
    stated: { 조회시작일: '2026-11-01', 조회종료일: '2026-12-10' },
  },
  '2026-09-01 부터 2026-11-30 까지 제 주문 목록 보여 주세요': {
    concept: 'inq.orders',
    procedure: 'model.order.list',
    stated: { 조회시작일: '2026-09-01', 조회종료일: '2026-11-30' },
  },
  '주문번호 20261201-0000013 어디까지 왔나요': {
    concept: 'inq.delivery',
    procedure: 'model.order.track',
    stated: { 주문번호: '20261201-0000013' },
  },
  '주문한 게 아직도 안 왔어요. 주문번호 20261201-0000013 입니다': {
    concept: 'inq.delivery',
    procedure: 'model.delivery.delay',
    stated: { 주문번호: '20261201-0000013' },
  },
  '마음이 바뀌어서 주문 취소하고 싶어요. 주문번호 20261201-0000012': {
    concept: 'inq.cancel',
    procedure: 'model.order.cancel',
    reason: 'A',
    stated: { 주문번호: '20261201-0000012' },
  },
  '니트 가디건이요': { item: '니트 가디건' },
  '주문 취소해 주세요. 주문번호 20261201-0000013': {
    concept: 'inq.cancel',
    procedure: 'model.order.cancel',
    stated: { 주문번호: '20261201-0000013' },
  },
  '주문번호 20261201-0000011 반품하고 싶어요. 단순 변심이고 택배 기사님이 수거해 가시면 좋겠어요':
    {
      concept: 'inq.return',
      procedure: 'model.return.create',
      reason: 'A',
      pickup: 'T',
      stated: { 주문번호: '20261201-0000011' },
    },
  '코튼 팬츠요': { item: '코튼 팬츠' },
  '환불은 언제 되나요': {
    concept: 'inq.refund',
    procedure: 'model.refund.info',
  },
  '주문번호 20261201-0000014 반품하고 싶어요': {
    concept: 'inq.return',
    procedure: 'model.return.create',
    stated: { 주문번호: '20261201-0000014' },
  },
  '받은 셔츠 단추가 떨어져 있어요. 주문번호 20261201-0000021 이고 같은 걸로 교환해 주세요':
    {
      concept: 'inq.defect',
      procedure: 'model.exchange.create',
      reason: 'K',
      item: '린넨 셔츠',
      stated: { 주문번호: '20261201-0000021' },
    },
  '린넨 셔츠요. 제가 직접 택배로 보낼게요': {
    item: '린넨 셔츠',
    pickup: 'F',
  },
  '주문번호 20261201-0000031 반품할게요. 생각보다 커서 마음이 바뀌었고 제가 직접 보낼게요':
    {
      concept: 'inq.return',
      procedure: 'model.return.create',
      reason: 'A',
      pickup: 'F',
      stated: { 주문번호: '20261201-0000031' },
    },
  '캐시미어 코트요': { item: '캐시미어 코트' },
  '주문번호 20261201-0000021 배송 조회해 주세요': {
    concept: 'inq.delivery',
    procedure: 'model.order.track',
    stated: { 주문번호: '20261201-0000021' },
  },
  '다시 20261201-0000021 입니다': {
    stated: { 주문번호: '20261201-0000021' },
  },
  '20261201-0000021 이 맞아요': {
    stated: { 주문번호: '20261201-0000021' },
  },
  '환불은 보통 며칠 걸리나요': {
    concept: 'inq.refund',
    procedure: 'model.refund.info',
  },
  '결제는 어떤 방법으로 할 수 있나요': {
    concept: 'inq.policy',
    procedure: 'model.guide',
  },
  '린넨 셔츠는 세탁기로 빨아도 되나요': {
    concept: 'inq.product',
    procedure: 'model.product.ask',
  },
  '상품 번호 1024 니트 가디건 지금 살 수 있나요': {
    concept: 'inq.stock',
    procedure: 'model.stock.check',
    stated: { 상품번호: '1024' },
  },
  '혹시 지금 직원 채용하시나요': {},
  '반품하고 싶어요': {
    concept: 'inq.return',
    procedure: 'model.return.create',
  },
  '그냥 상담원 연결해 주세요': { concept: 'HUMAN' },
};

const readAsWritten = (utterance: string): Reading => {
  const reading = READINGS[utterance];
  if (!reading) throw new Error(`READINGS 에 없는 고객의 말: ${utterance}`);
  return reading;
};

/** 분류 요청에 답한다. 읽은 것이 후보에 없으면 「해당 없음」이다. */
function classifyAs(
  reading: Reading,
  request: SopClassifyRequest,
): string | null {
  const ids = request.candidates.map((candidate) => candidate.id);
  const offered = (id: string | undefined) =>
    id !== undefined && ids.includes(id) ? id : null;
  switch (request.purpose) {
    case 'concept':
      return offered(reading.concept);
    case 'procedure':
      return offered(reading.procedure);
    case 'need':
      // 템플릿에서 분류로 받는 값은 수거 신청 여부(T · F)와 사유 코드(A ~ O)다. T 는 사유 코드에 없다.
      return offered(ids.includes('T') ? reading.pickup : reading.reason);
    case 'list_pick': {
      const { item } = reading;
      if (item === undefined) return null;
      const row = request.candidates.find((candidate) =>
        candidate.label.includes(`"상품명":"${item}"`),
      );
      return row?.id ?? null;
    }
    default:
      throw new Error(`대본에 없는 분류: ${request.purpose}`);
  }
}

/** 고객의 말을 `read` 가 읽은 대로 답하는 모델. 작성과 판정은 {@link sopModelLike} 의 답을 쓴다. */
function modelReading(read: (utterance: string) => Reading): SopLlmPort {
  const base = sopModelLike({ extractPatterns: {} });
  return {
    ...base,
    classify: async (...args) => {
      const response = await base.classify(...args);
      const [request] = args;
      const reading = read(request.utterance);
      const primary = classifyAs(reading, request);
      const others =
        request.purpose === 'concept' ? (reading.others ?? []) : [];
      return { ...response, result: { primary, others } };
    },
    extract: async (...args) => {
      const response = await base.extract(...args);
      const [{ utterance, fields }] = args;
      const stated = read(utterance).stated ?? {};
      const values: SopExtractResult['values'] = {};
      for (const { name, type } of fields) {
        const text = stated[name];
        if (text === undefined) continue;
        const start = utterance.indexOf(text);
        values[name] = {
          value: type.kind === 'number' ? Number(text) : text,
          evidence: [start, start + text.length],
        };
      }
      return { ...response, result: { values } };
    },
  };
}

const world = loadSopTemplateWorld();
const scenarios = loadSopGoldenScenarios(sopGoldenScenarioSetPath('template'));

async function play(
  scenario: SopGoldenScenario,
  read: (utterance: string) => Reading,
) {
  const events: SopTraceEvent[] = [];
  const result = await runSopGoldenScenario(scenario, {
    world,
    llm: modelReading(read),
    replyChecks: true,
    onTurn: (_turn, trace) => events.push(...trace),
  });
  return { result, events };
}

const scenarioOf = (id: string): SopGoldenScenario => {
  const found = scenarios.find((scenario) => scenario.id === id);
  if (!found) throw new Error(`시나리오 ${id} 가 없습니다`);
  return found;
};

describe('템플릿 시나리오는 고객의 말을 바르게 읽는 모델로 통과한다', () => {
  it.each(scenarios.map((scenario) => [scenario.id, scenario] as const))(
    '%s',
    async (_id, scenario) => {
      const { result } = await play(scenario, readAsWritten);

      expect(result.failures).toEqual([]);
      expect(result.replyIssues).toEqual([]);
      expect(result.ok).toBe(true);
    },
  );

  it('읽은 표는 대본에 있는 고객의 말만 담는다', () => {
    const said = scenarios.flatMap((scenario) =>
      scenario.turns.flatMap((turn) => (turn.user ? [turn.user] : [])),
    );
    expect(Object.keys(READINGS).sort()).toEqual([...new Set(said)].sort());
  });

  it('아무것도 읽지 못하는 모델은 개념 없음 대본만 통과한다', async () => {
    const passed: string[] = [];
    for (const scenario of scenarios) {
      const { result } = await play(scenario, () => ({}));
      if (result.ok) passed.push(scenario.id);
    }
    expect(passed).toEqual(['tpl-concept-none']);
  });
});

describe('대본의 기대로 볼 수 없는 것을 추적으로 확인한다', () => {
  it('tpl-product-question 은 고객의 말 그대로 안내 문서를 검색한다', async () => {
    const { events } = await play(
      scenarioOf('tpl-product-question'),
      readAsWritten,
    );
    const searches = events.filter(
      (event) => event.type === 'knowledge' && event.data.mode === 'search',
    );
    expect(searches.map((event) => event.data)).toEqual([
      expect.objectContaining({
        toolId: 'knowledge.search',
        query: '린넨 셔츠는 세탁기로 빨아도 되나요',
      }),
    ]);
  });

  it.each(['tpl-cancel-rejected-while-shipping', 'tpl-return-after-period'])(
    '%s 는 사유를 묻지 않고 거절하고 대안이 없다',
    async (id) => {
      const { events } = await play(scenarioOf(id), readAsWritten);

      const asked = events.filter(
        (event) => event.type === 'acquire' && event.data.resolver === 'ask',
      );
      expect(asked).toEqual([]);
      const declined = events.filter((event) => event.type === 'declined');
      expect(declined.map((event) => event.data)).toEqual([
        expect.objectContaining({ reason: 'condition', alternatives: [] }),
      ]);
    },
  );
});

/**
 * 불량품 교환 요청은 요청 건 하나다(NERV `CLE-SOP-TURN-CASE` 「한 메시지의 여러 요청 (1단계)」). 실제 모델이 불량 문의와
 * 반품 · 교환 요청 둘로 나눈 일이 있어서(Task `CLE-T-4SFKDB`), 그렇게 나누는 모델을 대본의 `caseCount` 가 잡는지 본다.
 */
describe('불량품 교환 요청은 요청 건 하나로 처리한다', () => {
  const scenario = scenarioOf('tpl-exchange-defect');
  const [request, answer] = scenario.turns.map((turn) => turn.user);

  /** 대본의 말 하나만 다르게 읽는다 */
  const readingAs =
    (said: string | undefined, changed: Reading) =>
    (utterance: string): Reading => ({
      ...readAsWritten(utterance),
      ...(utterance === said ? changed : {}),
    });

  const caseCountFailures = (
    result: Awaited<ReturnType<typeof play>>['result'],
  ) =>
    result.failures
      .filter((failure) => failure.path === 'caseCount')
      .map(({ turn, actual }) => ({ turn, actual }));

  const writesOf = (events: readonly SopTraceEvent[]) =>
    events
      .filter(
        (event) => event.type === 'tool_call' && event.data.effect !== 'read',
      )
      .map((event) => event.data.contractId);

  it('첫 말을 둘로 나누면 첫 턴에서 실패한다. 남은 요청 건은 지워져 교환을 다시 진행하지 않는다', async () => {
    const { result, events } = await play(
      scenario,
      readingAs(request, {
        others: [{ id: 'inq.return', dependsOn: 'inq.defect' }],
      }),
    );

    expect(caseCountFailures(result)).toEqual([
      { turn: 0, actual: ['inq.defect', 'inq.return'] },
    ]);
    expect(
      events.filter((event) => event.data.dropped === 'stated'),
    ).toHaveLength(1);
    expect(writesOf(events)).toEqual(['orders.createExchange']);
  });

  it('되묻는 질문의 답을 새 요청으로 읽으면 교환이 끝난 뒤 남은 요청 건으로 실패한다', async () => {
    const { result } = await play(
      scenario,
      readingAs(answer, { concept: 'inq.return' }),
    );

    expect(caseCountFailures(result)).toEqual([
      { turn: 2, actual: ['inq.defect', 'inq.return'] },
    ]);
  });

  it('두 개념의 설명은 불량품의 반품 · 교환 요청을 불량 · 오배송 하나에 둔다', () => {
    const conceptOf = (id: string) =>
      world.book.concepts.find((concept) => concept.id === id)!;
    const defect = conceptOf('inq.defect');

    expect(defect.description).toMatch(/반품하거나 교환/);
    expect(conceptOf('inq.return').description).toContain(defect.label);
  });

  it('요청이 둘인 말은 요청 건 둘로 남는다', async () => {
    const said =
      '주문번호 20261201-0000011 반품하고 싶어요. 20261201-0000013 은 어디까지 왔나요';
    const { result } = await play(
      {
        id: 'two-requests',
        principal: 'kim',
        turns: [
          {
            user: said,
            expect: {
              cases: [{ concept: 'inq.return' }, { concept: 'inq.delivery' }],
              caseCount: 2,
            },
          },
        ],
      } as SopGoldenScenario,
      () => ({
        concept: 'inq.return',
        others: [{ id: 'inq.delivery', dependsOn: null }],
        procedure: 'model.return.create',
        stated: { 주문번호: '20261201-0000011' },
      }),
    );

    expect(result.failures).toEqual([]);
  });
});
