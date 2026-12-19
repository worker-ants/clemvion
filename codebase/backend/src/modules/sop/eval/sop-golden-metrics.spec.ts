import {
  SOP_GOLDEN_METRICS_VERSION,
  summarizeSopGolden,
  type SopGoldenScenarioResult,
} from './sop-golden-metrics';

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
