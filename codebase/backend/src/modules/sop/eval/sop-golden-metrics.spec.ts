import type { SopTraceEvent } from '../runner/sop-runner.ports';
import type { SopRunnerState } from '../runner/sop-runner.types';
import {
  collectSopGoldenTurnMetrics,
  emptySopGoldenResult,
  SOP_GOLDEN_METRICS_VERSION,
  summarizeSopGolden,
  type SopGoldenScenarioResult,
} from './sop-golden-metrics';
import type { SopGoldenScenario } from './sop-golden-scenario';

describe('SOP 골든셋 리포트 지표', () => {
  const base = (
    id: string,
    overrides: Partial<SopGoldenScenarioResult> = {},
    metrics: Partial<SopGoldenScenarioResult['metrics']> = {},
  ): SopGoldenScenarioResult => {
    const empty = emptySopGoldenResult({ id } as SopGoldenScenario);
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
      const empty = emptySopGoldenResult({
        id: 's1',
        adapted: 'x',
      } as unknown as SopGoldenScenario);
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
      const scenario = { id: 's2' } as SopGoldenScenario;
      const a = emptySopGoldenResult(scenario);
      const b = emptySopGoldenResult(scenario);
      expect(a.adapted).toBe(false);
      a.metrics.capacityWaits.push(1);
      expect(b.metrics.capacityWaits).toEqual([]);
    });
  });

  describe('collectSopGoldenTurnMetrics', () => {
    const event = (
      type: string,
      data: Record<string, unknown> = {},
    ): SopTraceEvent => ({ type, data }) as unknown as SopTraceEvent;
    const state = (cases: Record<string, unknown>[]): SopRunnerState =>
      ({ cases }) as unknown as SopRunnerState;
    const fresh = () =>
      emptySopGoldenResult({ id: 'x' } as SopGoldenScenario).metrics;

    it('턴 수 · 질문 · 선택 · 확인 · 개념 없음 · 미매칭을 센다', () => {
      const metrics = fresh();
      collectSopGoldenTurnMetrics(
        metrics,
        state([{ status: 'asking' }, { status: 'asking' }, { status: 'open' }]),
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
      const handedOff = (reason: string) => ({
        status: 'handed_off',
        handoff: { reason },
      });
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
      collectSopGoldenTurnMetrics(metrics, state([{ status: 'open' }]), []);
      expect(metrics.handedOff).toBe(false);
      expect(metrics.handoffReasons).toEqual([]);
    });

    it('보류 action 의 값마다 세고 모델이 만든 값을 따로 센다', () => {
      const metrics = fresh();
      collectSopGoldenTurnMetrics(
        metrics,
        state([
          {
            status: 'open',
            pendingAction: {
              params: {
                a: { source: 'user' },
                b: { source: 'llm-composed' },
              },
            },
          },
          { status: 'open', pendingAction: {} },
        ]),
        [],
      );
      expect(metrics.totalParams).toBe(2);
      expect(metrics.llmComposedParams).toBe(1);
    });
  });
});
