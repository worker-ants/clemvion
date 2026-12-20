import type {
  SopTraceEvent,
  SopTraceEventType,
} from '../runner/sop-runner.ports';
import type {
  SopCase,
  SopHandoffReason,
  SopPendingAction,
  SopPendingActionParam,
  SopRunnerState,
  SopValueSource,
} from '../runner/sop-runner.types';
import { createInitialSopRunnerState } from '../runner/sop-runner-state';
import {
  collectSopGoldenTurnMetrics,
  emptySopGoldenResult,
  SOP_GOLDEN_METRICS_VERSION,
  summarizeSopGolden,
  type SopGoldenScenarioResult,
} from './sop-golden-metrics';
import {
  sopGoldenScenarioSchema,
  type SopGoldenScenario,
} from './sop-golden-scenario';

const scenario = (
  id: string,
  overrides: Partial<SopGoldenScenario> = {},
): SopGoldenScenario => ({
  ...sopGoldenScenarioSchema.parse({ id, turns: [{ user: '안녕하세요' }] }),
  ...overrides,
});

describe('SOP 골든셋 리포트 지표', () => {
  const base = (
    id: string,
    overrides: Partial<SopGoldenScenarioResult> = {},
    metrics: Partial<SopGoldenScenarioResult['metrics']> = {},
  ): SopGoldenScenarioResult => {
    const empty = emptySopGoldenResult(scenario(id));
    return {
      ...empty,
      ok: true,
      ...overrides,
      metrics: { ...empty.metrics, turns: 1, ...metrics },
    };
  };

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

  describe('emptySopGoldenResult', () => {
    it('한 턴도 돌지 않은 빈 결과를 만든다', () => {
      const empty = emptySopGoldenResult(
        scenario('s1', { adapted: { reason: '대본을 고쳤다' } }),
      );
      expect(empty).toMatchObject({
        id: 's1',
        ok: false,
        adapted: true,
        failures: [],
        replyIssues: [],
        placeholders: 0,
        path: { checked: false, exact: true, prefix: true },
        compliance: true,
      });
      expect(empty.metrics.turns).toBe(0);
      expect(empty.metrics.capacityWaits).toEqual([]);
      expect(empty.metrics.handoffReasons).toEqual([]);
    });

    it('adapted 가 없으면 false 이고 호출마다 새 배열을 준다', () => {
      const source = scenario('s2');
      const a = emptySopGoldenResult(source);
      const b = emptySopGoldenResult(source);
      expect(a.adapted).toBe(false);
      a.metrics.capacityWaits.push(1);
      expect(b.metrics.capacityWaits).toEqual([]);
    });
  });

  describe('collectSopGoldenTurnMetrics', () => {
    const event = (
      type: SopTraceEventType,
      data: Record<string, unknown> = {},
    ): SopTraceEvent => ({
      type,
      executionId: 'ex',
      nodeId: 'n',
      nodeExecutionId: 'ne',
      turnIndex: 1,
      caseId: null,
      bookId: 'golden',
      bookVersion: 1,
      at: '2026-09-08T09:00:00.000Z',
      data,
    });
    const makeCase = (overrides: Partial<SopCase> = {}): SopCase => ({
      id: 'c1',
      concept: 'inq.delivery',
      dependsOn: null,
      origin: { turn: 1, text: '배송 언제 와요' },
      procedureId: null,
      completedProcedureId: null,
      requested: null,
      stated: null,
      values: {},
      path: [],
      status: 'active',
      counters: { reentries: 0, reasks: {}, retries: 0, actionSeq: 0 },
      asking: null,
      pendingChoice: null,
      pendingAction: null,
      actions: [],
      handoff: null,
      ...overrides,
    });
    const param = (source: SopValueSource): SopPendingActionParam => ({
      value: 'v',
      source,
      label: '값',
      aiGenerated: source === 'llm-composed',
      needsReview: false,
    });
    const pendingAction = (
      params: SopPendingAction['params'],
    ): SopPendingAction => ({
      id: 'a1',
      procedureId: 'p1',
      toolContractId: 'orders.cancel',
      effect: 'update',
      params,
      level: 'confirm',
      raisedBy: null,
      version: 1,
      checks: [],
      summary: null,
      summaryMissing: false,
      targetKey: [],
    });
    const state = (cases: SopCase[]): SopRunnerState => ({
      ...createInitialSopRunnerState(),
      cases,
    });
    const fresh = () => emptySopGoldenResult(scenario('x')).metrics;

    it('턴 수 · 질문 · 선택 · 확인 · 개념 없음 · 미매칭을 센다', () => {
      const metrics = fresh();
      collectSopGoldenTurnMetrics(
        metrics,
        state([
          makeCase({ status: 'asking' }),
          makeCase({ status: 'asking' }),
          makeCase(),
        ]),
        [
          event('choice', { state: 'offered' }),
          event('choice', { state: 'picked' }),
          event('confirm', { state: 'requested' }),
          event('confirm', { state: 'accepted' }),
          event('concept', { primary: null }),
          event('concept', { primary: 'refund' }),
          event('unmatched'),
        ],
      );
      expect(metrics).toMatchObject({
        turns: 1,
        asks: 2,
        choices: 1,
        confirms: 1,
        conceptNone: 1,
        unmatched: 1,
      });
    });

    it('활성 건 상한 때문에 기다린 턴만 capacityWaits 에 넣는다', () => {
      const metrics = fresh();
      collectSopGoldenTurnMetrics(metrics, state([]), [
        event('case', { waited: { reason: 'active_limit', turns: 2 } }),
        event('case', { waited: { reason: 'active_limit', turns: 0 } }),
        event('case', { waited: { reason: 'other', turns: 5 } }),
        event('case', { waited: { reason: 'active_limit' } }),
        event('case', {}),
        event('case', { waited: { reason: 'active_limit', turns: 1 } }),
      ]);
      expect(metrics.capacityWaits).toEqual([2, 1]);
    });

    it('처리 넘김 사유는 턴이 지나도 한 번만 넣고 handedOff 를 올린다', () => {
      const metrics = fresh();
      const handedOff = (reason: SopHandoffReason) =>
        makeCase({ status: 'handed_off', handoff: { reason, detail: {} } });
      collectSopGoldenTurnMetrics(
        metrics,
        state([handedOff('tool_failed'), handedOff('tool_failed')]),
        [],
      );
      collectSopGoldenTurnMetrics(
        metrics,
        state([handedOff('tool_failed'), handedOff('customer_request')]),
        [],
      );
      expect(metrics.handedOff).toBe(true);
      expect(metrics.handoffReasons).toEqual([
        'tool_failed',
        'customer_request',
      ]);
      expect(metrics.turns).toBe(2);
    });

    it('넘김이 없으면 handedOff 는 그대로 거짓이다', () => {
      const metrics = fresh();
      collectSopGoldenTurnMetrics(metrics, state([makeCase()]), []);
      expect(metrics.handedOff).toBe(false);
      expect(metrics.handoffReasons).toEqual([]);
    });

    it('보류 action 의 값마다 세고 모델이 만든 값을 따로 센다', () => {
      const metrics = fresh();
      collectSopGoldenTurnMetrics(
        metrics,
        state([
          makeCase({
            pendingAction: pendingAction({
              a: param('user'),
              b: param('llm-composed'),
            }),
          }),
          makeCase({ pendingAction: pendingAction({}) }),
          makeCase(),
        ]),
        [],
      );
      expect(metrics.totalParams).toBe(2);
      expect(metrics.llmComposedParams).toBe(1);
    });
  });
});
