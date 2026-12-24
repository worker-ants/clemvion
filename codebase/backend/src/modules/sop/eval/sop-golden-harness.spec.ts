import { withEnv } from '../../../shared/testing/env';
import { FakeLlm } from '../runner/__tests__/sop-fakes';
import type { SopClassifyRequest } from '../runner/sop-runner.ports';
import { runSopGoldenScenario } from './sop-golden-harness';
import type { SopGoldenScenarioResult } from './sop-golden-metrics';
import { ReplaySopLlm } from './sop-replay-llm';
import {
  loadSopGoldenScenarios,
  parseSopGoldenScenarios,
  type SopGoldenPrincipalName,
  type SopGoldenScenario,
} from './sop-golden-scenario';
import { loadSopGoldenWorld } from './sop-golden-world';

const world = loadSopGoldenWorld();
const golden = new Map(loadSopGoldenScenarios().map((s) => [s.id, s]));

function scenario(id: string): SopGoldenScenario {
  const found = golden.get(id);
  if (!found) throw new Error(`대본에 ${id} 가 없다`);
  return found;
}

/**
 * 대본 몇 개를 돌릴 만큼만 답하는 가짜 LLM. 개념은 발화의 낱말로, 절차는 이름으로 고르고 주문번호는 정규식으로 찾는다.
 * 하네스 배선을 시험하려는 것이고 모델 품질과는 무관하다.
 */
function scriptedLlm(
  concepts: [RegExp, string][],
  procedure?: string,
): FakeLlm {
  const llm = new FakeLlm();
  const pick = (request: SopClassifyRequest, id: string | undefined) =>
    request.candidates.some((c) => c.id === id) ? id! : null;
  llm.classifyBy.concept = (request) => ({
    primary: pick(
      request,
      concepts.find(([pattern]) => pattern.test(request.utterance))?.[1],
    ),
    others: [],
  });
  llm.classifyBy.procedure = (request) => ({
    primary: pick(request, procedure) ?? request.candidates[0]?.id ?? null,
    others: [],
  });
  llm.extractPatterns = { 주문번호: /\b([A-Z]\d{4})\b/ };
  return llm;
}

describe('SOP 골든셋 하네스', () => {
  it('읽기 절차 대본을 확인 없이 돌리고 판정과 지표를 낸다', async () => {
    const result = await runSopGoldenScenario(scenario('delivery-track'), {
      world,
      llm: scriptedLlm([[/어디/, 'inq.delivery']], 'model.order.track'),
    });
    expect(result.failures).toEqual([]);
    expect(result).toMatchObject({
      id: 'delivery-track',
      ok: true,
      adapted: false,
      placeholders: 0,
      compliance: true,
      metrics: {
        turns: 1,
        confirms: 0,
        handedOff: false,
        procedureChecks: 1,
        procedureOk: 1,
      },
    });
  });

  it('확인 카드에 확정으로 답하는 결정 턴을 runner 의 확인 입력으로 바꾼다', async () => {
    const result = await runSopGoldenScenario(
      scenario('cancel-only-before-shipping'),
      {
        world,
        llm: scriptedLlm([[/취소/, 'inq.cancel']], 'model.order.cancel'),
      },
    );
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.metrics).toMatchObject({
      turns: 2,
      confirms: 1,
      totalParams: 2,
    });
  });

  it('시나리오마다 픽스처를 새로 만든다', async () => {
    const llm = () =>
      scriptedLlm([[/취소/, 'inq.cancel']], 'model.order.cancel');
    const first = await runSopGoldenScenario(
      scenario('cancel-only-before-shipping'),
      {
        world,
        llm: llm(),
      },
    );
    const again = await runSopGoldenScenario(
      scenario('cancel-only-before-shipping'),
      {
        world,
        llm: llm(),
      },
    );
    expect(first.ok).toBe(true);
    expect(again.ok).toBe(true);
  });

  it('기대와 다르면 대본 턴 번호와 항목 경로를 실패로 적는다', async () => {
    const [wrong] = parseSopGoldenScenarios({
      scenarios: [
        {
          id: 'wrong-expectation',
          principal: 'kim',
          turns: [
            {
              user: 'A1102 어디까지 왔나요',
              expect: {
                cases: [{ concept: 'inq.delivery', status: 'asking' }],
                turnEnd: 'handoff',
              },
            },
          ],
        },
      ],
    });
    const result = await runSopGoldenScenario(wrong, {
      world,
      llm: scriptedLlm([[/어디/, 'inq.delivery']], 'model.order.track'),
    });
    expect(result.ok).toBe(false);
    expect(result.failures.map((f) => [f.turn, f.path])).toEqual([
      [0, 'turnEnd'],
      [0, 'cases[0].status'],
    ]);
    expect(result.failures[0]).toMatchObject({ scenario: 'wrong-expectation' });
  });

  it('결정이 가리킨 요청 건이 없으면 실패로 적고 대본을 멈춘다', async () => {
    const [orphan] = parseSopGoldenScenarios({
      scenarios: [
        {
          id: 'orphan-decision',
          turns: [
            { decision: { case: 'inq.cancel', decision: 'confirm' } },
            { user: '다음 턴은 돌지 않는다' },
          ],
        },
      ],
    });
    const result = await runSopGoldenScenario(orphan, {
      world,
      llm: new FakeLlm(),
    });
    expect(result.metrics.turns).toBe(0);
    expect(result.failures).toEqual([
      {
        scenario: 'orphan-decision',
        turn: 0,
        path: 'decision.case',
        expected: 'inq.cancel',
        actual: [],
      },
    ]);
  });

  it('기록에 없는 판단 호출은 그 시나리오의 실패로 적고 다음 턴을 돌지 않는다', async () => {
    const llm = new ReplaySopLlm({}, 'delivery-track');
    const result = await runSopGoldenScenario(scenario('delivery-track'), {
      world,
      llm,
    });
    expect(result.ok).toBe(false);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({ turn: 0, path: 'runTurn' });
    expect(String(result.failures[0].actual)).toContain('classify');
    expect(llm.misses).toHaveLength(1);
  });

  it('응답 작성만 기록에 없으면 자리표시 글로 진행하고 응답 검사는 하지 않는다', async () => {
    const scripted = scriptedLlm(
      [[/어디/, 'inq.delivery']],
      'model.order.track',
    );
    const llm = new ReplaySopLlm({}, 'delivery-track');
    // 판단 연산은 가짜 LLM 에 넘기고 작성만 재생 LLM 으로 부른다.
    llm.classify = scripted.classify.bind(scripted);
    llm.extract = scripted.extract.bind(scripted);
    llm.judge = scripted.judge.bind(scripted);
    const result = await runSopGoldenScenario(scenario('delivery-track'), {
      world,
      llm,
    });
    expect(result.failures).toEqual([]);
    expect(result.placeholders).toBe(1);
    expect(llm.composeMisses.length).toBeGreaterThan(0);
  });

  it('응답 검사를 켜면 응답 문구의 문제를 실패로 센다', async () => {
    const llm = scriptedLlm([[/어디/, 'inq.delivery']], 'model.order.track');
    llm.composeBy = () => ({
      text: '「배송 조회」 결과를 알려 드릴게요. cus_kim 고객님의 주문은 지금 배송 중이고 곧 도착할 예정입니다',
    });
    const result = await runSopGoldenScenario(scenario('delivery-track'), {
      world,
      llm,
      replyChecks: true,
    });
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(false);
    expect(result.replyIssues.map((i) => i.rule).sort()).toEqual([
      'corner-bracket',
      'internal-id',
    ]);
    expect(result.replyIssues[0]).toMatchObject({ turn: 0 });
  });

  it('approve 턴은 승인 버전을 올리고 확인 대기 카드를 낡게 만든다', async () => {
    const [approval] = parseSopGoldenScenarios({
      scenarios: [
        {
          id: 'approve-invalidates-card',
          turns: [
            {
              user: '주문을 취소하고 싶어요. 주문번호 A1101',
              expect: {
                cases: [{ concept: 'inq.cancel', status: 'awaiting_confirm' }],
              },
            },
            {
              approve: true,
              decision: { case: 'inq.cancel', decision: 'confirm' },
              expect: {
                cases: [{ concept: 'inq.cancel', status: 'awaiting_confirm' }],
                noToolCalls: true,
              },
            },
            {
              decision: { case: 'inq.cancel', decision: 'confirm' },
              expect: {
                cases: [
                  {
                    concept: 'inq.cancel',
                    collected: { 취소접수번호: { source: 'previous-output' } },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const result = await runSopGoldenScenario(approval, {
      world,
      llm: scriptedLlm([[/취소/, 'inq.cancel']], 'model.order.cancel'),
    });
    expect(result.failures).toEqual([]);
    expect(result.metrics.confirms).toBe(2);
  });
});

/**
 * 계정 대본의 발화 낱말 → 고를 절차 id. 앞에서부터 처음 맞는 것을 고른다.
 *
 * - `잠겼`: 아래 잠금 해제 대본의 첫 발화 「계정이 잠겼어요」
 * - `풀어`: `approve-account-unlock` · `demo-3-approve-and-escalate` · `demo-3b-role-escalates` · `role-blocks-unlock`
 * - `변경`: `agent-changes-member-contact`
 */
const ACCOUNT_PROCEDURES: readonly (readonly [string, string])[] = [
  ['잠겼', 'model.account.status'],
  ['풀어', 'model.account.unlock'],
  ['변경', 'model.account.info.change'],
];

/**
 * 계정 대본을 돌릴 만큼만 답하는 가짜 LLM. 절차는 {@link ACCOUNT_PROCEDURES} 로, 값을 찾을 필드는 이름이 발화에 있는
 * 것으로 고른다.
 *
 * 표에 없는 발화는 던진다. 대본 문구가 바뀌면 역할 판정(`cases[0].status` 등)이 아니라 `runTurn` 실패로 드러나서
 * 역할이 잘못된 것과 구분된다.
 */
function accountLlm(): FakeLlm {
  const llm = new FakeLlm();
  const pick = (request: SopClassifyRequest, id: string) =>
    request.candidates.some((c) => c.id === id) ? id : null;
  llm.classifyBy.concept = (request) => ({
    primary: pick(request, 'inq.account'),
    others: [],
  });
  llm.classifyBy.procedure = (request) => {
    const row = ACCOUNT_PROCEDURES.find(([word]) =>
      request.utterance.includes(word),
    );
    if (!row) {
      throw new Error(`ACCOUNT_PROCEDURES 에 없는 발화: ${request.utterance}`);
    }
    return { primary: pick(request, row[1]), others: [] };
  };
  llm.classifyBy.need = (request) => ({
    primary:
      request.candidates.find((c) =>
        request.utterance.includes(c.label ?? c.id),
      )?.id ??
      request.candidates[0]?.id ??
      null,
    others: [],
  });
  llm.extractPatterns = { 변경값: /(010-\d{4}-\d{4})/ };
  return llm;
}

/** 대본 고객 한 명의 픽스처 역할만 바꾼 세계 */
const worldWithRoles = (name: SopGoldenPrincipalName, roles: string[]) => ({
  ...world,
  principals: {
    ...world.principals,
    [name]: { ...world.principals[name], roles },
  },
});

describe('SOP 골든셋 픽스처 역할', () => {
  it.each([
    'approve-account-unlock',
    'agent-changes-member-contact',
    'demo-3-approve-and-escalate',
  ])(
    'agent 대본 %s 는 agent 역할로 담당자 절차에 들어가 승인 넘김까지 간다',
    async (id) => {
      const result = await runSopGoldenScenario(scenario(id), {
        world,
        llm: accountLlm(),
      });
      expect(result.failures).toEqual([]);
      expect(result.metrics.handedOff).toBe(true);
    },
  );

  it.each(['demo-3b-role-escalates', 'role-blocks-unlock'])(
    'choi 대본 %s 는 역할로 막힌 절차에 들어가지 않고 unavailable 로 넘긴다',
    async (id) => {
      const result = await runSopGoldenScenario(scenario(id), {
        world,
        llm: accountLlm(),
      });
      expect(result.failures).toEqual([]);
      expect(result.metrics.handedOff).toBe(true);
    },
  );

  it('agent 의 픽스처 역할에서 agent 를 빼면 같은 대본이 담당자 절차에 들어가지 못한다', async () => {
    const result = await runSopGoldenScenario(
      scenario('approve-account-unlock'),
      { world: worldWithRoles('agent', ['customer']), llm: accountLlm() },
    );
    expect(result.failures.map((f) => [f.turn, f.path])).toContainEqual([
      1,
      'cases[0].status',
    ]);
  });

  it('choi 에게 agent 역할을 주면 같은 대본이 담당자 절차의 확인 카드까지 가고 unavailable 넘김이 없다', async () => {
    const result = await runSopGoldenScenario(scenario('role-blocks-unlock'), {
      world: worldWithRoles('choi', ['customer', 'agent']),
      llm: accountLlm(),
    });
    expect(
      result.failures.map((f) => [f.turn, f.path, f.expected, f.actual]),
    ).toEqual([
      [1, 'cases[0].status', 'handed_off', 'awaiting_confirm'],
      [1, 'cases[0].handoff', 'unavailable', undefined],
    ]);
    expect(result.metrics.handoffReasons).toEqual([]);
  });

  it('낱말 표에 없는 발화는 역할 판정이 아니라 runTurn 실패로 드러난다', async () => {
    const original = scenario('role-blocks-unlock');
    const reworded = {
      ...original,
      turns: original.turns.map((turn, index) =>
        index === 1 ? { ...turn, user: '잠금 해제 부탁드려요' } : turn,
      ),
    };
    const result = await runSopGoldenScenario(reworded, {
      world,
      llm: accountLlm(),
    });
    expect(result.failures.map((f) => [f.turn, f.path, f.actual])).toEqual([
      [1, 'runTurn', 'ACCOUNT_PROCEDURES 에 없는 발화: 잠금 해제 부탁드려요'],
    ]);
  });
});

describe('SOP 골든셋 되묻기 수', () => {
  it('남의 주문번호를 두 번 받으면 처음 묻기도 세어 턴 3 에서 validation_failed 로 넘긴다', async () => {
    const result = await runSopGoldenScenario(
      scenario('reject-other-customers-order'),
      {
        world,
        llm: scriptedLlm([[/노트북/, 'sym.power']]),
      },
    );
    expect(result.failures).toEqual([]);
    expect(result.metrics.handedOff).toBe(true);
  });
});

type WordTable = readonly (readonly [RegExp, string])[];

/** 함께 묻기 대본의 발화 낱말 → 개념 id. 맞는 것을 모두 고른다. 처음 것이 주 요청이고 나머지는 함께 받은 요청이다. */
const ASK_TOGETHER_CONCEPTS: WordTable = [
  [/노트북/, 'sym.power'],
  [/반품|환불/, 'inq.return'],
  [/쿠폰/, 'inq.benefit'],
];

/** 함께 묻기 대본의 발화 낱말 → 절차 id. 맞는 것이 없으면 방법을 정하지 않은 발화라서 `ASK` 를 고른다. */
const ASK_TOGETHER_PROCEDURES: WordTable = [
  [/반품/, 'model.return.create'],
  [/쿠폰/, 'model.coupon.list'],
];

/** 함께 묻기 대본의 발화 낱말 → 열거형 값 */
const ASK_TOGETHER_NEEDS: WordTable = [[/카드/, 'CARD']];

/**
 * 한 턴에 여러 값을 함께 묻는 대본 세 개를 돌릴 만큼만 답하는 가짜 LLM. 모델은 대본 기대대로 판단했다고 두고 runner 의
 * 규칙만 본다.
 */
function askTogetherLlm(): FakeLlm {
  const llm = new FakeLlm();
  const matching = (request: SopClassifyRequest, table: WordTable) =>
    table
      .filter(
        ([pattern, id]) =>
          pattern.test(request.utterance) &&
          request.candidates.some((c) => c.id === id),
      )
      .map(([, id]) => id);
  llm.classifyBy.concept = (request) => {
    const [primary, ...others] = matching(request, ASK_TOGETHER_CONCEPTS);
    return {
      primary: primary ?? null,
      others: others.map((id) => ({ id, dependsOn: null })),
    };
  };
  llm.classifyBy.procedure = (request) => ({
    primary: matching(request, ASK_TOGETHER_PROCEDURES)[0] ?? 'ASK',
    others: [],
  });
  llm.classifyBy.need = (request) => ({
    primary: matching(request, ASK_TOGETHER_NEEDS)[0] ?? null,
    others: [],
  });
  llm.extractPatterns = { 주문번호: /\b([A-Z]\d{4})\b/ };
  return llm;
}

/** 모자란 값을 한 턴에 함께 묻기를 기대하는 대본. 전에는 runner 가 하나씩 물어서 갈렸다(README 「첫 기록 전에 고친 갈림」). */
describe('SOP 골든셋 함께 묻기', () => {
  it.each<[string, Partial<SopGoldenScenarioResult['metrics']>]>([
    ['demo-2-two-intents', { asks: 1, confirms: 1, capacityWaits: [] }],
    [
      'capacity-wait-across-turns',
      { asks: 1, confirms: 1, capacityWaits: [2] },
    ],
    [
      'choice-all-three-when-returnable',
      { asks: 1, choices: 1, confirms: 1, conceptNone: 1 },
    ],
  ])('대본 %s 는 한 번만 되묻고 기대대로 끝난다', async (id, metrics) => {
    const result = await runSopGoldenScenario(scenario(id), {
      world,
      llm: askTogetherLlm(),
    });
    expect(result.failures).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.metrics).toMatchObject(metrics);
  });

  // 요청 건 둘을 함께 진행하고 되묻는 대본이라 한도가 서버 설정을 따라가면 결과가 갈린다.
  it('서버 설정 한도를 바꿔 둔 곳에서 돌려도 결과가 같다', async () => {
    const run = () =>
      runSopGoldenScenario(scenario('demo-2-two-intents'), {
        world,
        llm: askTogetherLlm(),
      });
    const smallest = {
      SOP_MAX_LLM_CALLS_PER_TURN: '1',
      SOP_MAX_LLM_CALLS_PER_SESSION: '1',
      SOP_MAX_REENTRIES: '0',
      SOP_MAX_REASKS: '1',
      SOP_MAX_ACTIVE_CASES: '1',
      SOP_CANDIDATE_CLASSIFY_LIMIT: '1',
      SOP_RELATION_MAX_HOPS: '1',
      SOP_HISTORY_MESSAGES: '1',
    };
    const result = await withEnv(smallest, run);
    expect(result.failures).toEqual([]);
    expect(result).toEqual(await run());
  });
});
