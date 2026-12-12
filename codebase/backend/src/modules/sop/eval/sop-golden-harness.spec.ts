import { FakeLlm } from '../runner/__tests__/sop-fakes';
import type { SopClassifyRequest } from '../runner/sop-runner.ports';
import {
  runSopGoldenScenario,
  SOP_GOLDEN_METRICS_VERSION,
  summarizeSopGolden,
  type SopGoldenScenarioResult,
} from './sop-golden-harness';
import { ReplaySopLlm } from './sop-replay-llm';
import {
  loadSopGoldenScenarios,
  parseSopGoldenScenarios,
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
 * 계정 대본을 돌릴 만큼만 답하는 가짜 LLM. 절차는 발화 낱말로, 값을 찾을 필드는 이름이 발화에 있는 것으로 고른다.
 */
function accountLlm(): FakeLlm {
  const llm = new FakeLlm();
  const pick = (request: SopClassifyRequest, id: string) =>
    request.candidates.some((c) => c.id === id) ? id : null;
  llm.classifyBy.concept = (request) => ({
    primary: pick(request, 'inq.account'),
    others: [],
  });
  llm.classifyBy.procedure = (request) => ({
    primary: pick(
      request,
      /풀어/.test(request.utterance)
        ? 'model.account.unlock'
        : /변경/.test(request.utterance)
          ? 'model.account.info.change'
          : 'model.account.status',
    ),
    others: [],
  });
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
    const customerOnly = {
      ...world,
      principals: {
        ...world.principals,
        agent: { ...world.principals.agent, roles: ['customer'] },
      },
    };
    const result = await runSopGoldenScenario(
      scenario('approve-account-unlock'),
      { world: customerOnly, llm: accountLlm() },
    );
    expect(result.failures.map((f) => [f.turn, f.path])).toContainEqual([
      1,
      'cases[0].status',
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

describe('SOP 골든셋 리포트 지표', () => {
  const base = (
    id: string,
    overrides: Partial<SopGoldenScenarioResult> = {},
    metrics: Partial<SopGoldenScenarioResult['metrics']> = {},
  ): SopGoldenScenarioResult => ({
    id,
    ok: true,
    adapted: false,
    failures: [],
    replyIssues: [],
    placeholders: 0,
    path: { checked: false, exact: true, prefix: true },
    compliance: true,
    ...overrides,
    metrics: {
      turns: 1,
      asks: 0,
      choices: 0,
      confirms: 0,
      handedOff: false,
      handoffReasons: [],
      procedureChecks: 0,
      procedureOk: 0,
      conceptNone: 0,
      unmatched: 0,
      llmComposedParams: 0,
      totalParams: 0,
      capacityWaits: [],
      ...metrics,
    },
  });

  it('agent-demo 지표 v2 의 계산식을 옮긴다', () => {
    const report = summarizeSopGolden([
      base(
        'a',
        { adapted: true, path: { checked: true, exact: true, prefix: true } },
        {
          totalParams: 2,
          llmComposedParams: 1,
          procedureChecks: 2,
          procedureOk: 2,
          choices: 1,
        },
      ),
      base(
        'b',
        {
          ok: false,
          compliance: false,
          path: { checked: true, exact: false, prefix: true },
          failures: [
            {
              scenario: 'b',
              turn: 0,
              path: 'cases[0].collected.주문번호.value',
              expected: 'A1',
              actual: 'A2',
            },
          ],
        },
        {
          totalParams: 2,
          procedureChecks: 2,
          procedureOk: 1,
          handedOff: true,
          handoffReasons: ['tool_failed'],
          asks: 3,
          confirms: 2,
          conceptNone: 1,
          unmatched: 1,
          capacityWaits: [2],
        },
      ),
      base(
        'c',
        {},
        {
          handedOff: true,
          handoffReasons: ['customer_request', 'tool_failed'],
        },
      ),
      base('d'),
    ]);
    expect(report.metricsVersion).toBe(SOP_GOLDEN_METRICS_VERSION);
    expect(report.metrics).toEqual({
      scenarioPassRate: 0.75,
      adaptedCount: 1,
      pathExactRate: 0.5,
      pathPrefixRate: 1,
      procedureComplianceRate: 0.75,
      parameterAccuracy: 0.75,
      llmComposedParamRatio: 0.25,
      procedureSelectionAccuracy: 0.75,
      handoffRate: 0.5,
      handoffRateByReason: { customer_request: 0.25, tool_failed: 0.5 },
      conceptNoneRate: 0.25,
      unmatchedPerScenario: 0.25,
      asksPerScenario: 0.75,
      choicesPerScenario: 0.25,
      confirmsPerScenario: 0.5,
      capacityWaitsPerScenario: 0.25,
      capacityWaitMaxTurns: 2,
    });
  });

  it('시나리오나 분모가 없으면 0 으로 나누지 않는다', () => {
    const report = summarizeSopGolden([]);
    expect(report.metrics).toMatchObject({
      scenarioPassRate: 0,
      pathExactRate: 0,
      parameterAccuracy: 1,
      llmComposedParamRatio: 0,
      procedureSelectionAccuracy: 1,
      capacityWaitMaxTurns: 0,
    });
  });
});
