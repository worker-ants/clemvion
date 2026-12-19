/**
 * SOP 골든셋 시나리오 결과와 리포트 지표. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「리포트 지표」.
 *
 * 하네스가 턴마다 값을 더하고 묶음 실행 · 실제 모델 평가가 리포트로 묶는다.
 * 지표는 agent-demo `eval/evaluate.ts`(지표 v2, 커밋 2bf41b0)를 옮겼다.
 */
import type { SopTraceEvent } from '../runner/sop-runner.ports';
import type { SopRunnerState } from '../runner/sop-runner.types';
import {
  ofType,
  type SopGoldenFailure,
  type SopGoldenPathCheck,
} from './sop-golden-check';
import type { SopReplyIssue } from './sop-golden-reply';
import type { SopGoldenScenario } from './sop-golden-scenario';

/** 지표 계산식이 바뀌면 올린다. 앞 버전 수치와 나란히 놓고 읽지 않게 한다. agent-demo v2 를 옮겨 1부터 센다. */
export const SOP_GOLDEN_METRICS_VERSION = 1;

export interface SopGoldenScenarioFailure extends SopGoldenFailure {
  scenario: string;
  /** 대본 턴 번호(0부터) */
  turn: number;
}

export interface SopGoldenReplyFinding extends SopReplyIssue {
  turn: number;
  reply: string;
}

export interface SopGoldenScenarioResult {
  id: string;
  ok: boolean;
  adapted: boolean;
  failures: SopGoldenScenarioFailure[];
  /** 응답 검사에 걸린 것. 응답 검사를 켠 실행(기록 · 실제 모델 평가)에서만 채우고 실패로 센다 */
  replyIssues: SopGoldenReplyFinding[];
  /** 기록 없는 응답 작성으로 자리표시 글을 돌려준 턴 수. 재생에서만 생긴다 */
  placeholders: number;
  path: SopGoldenPathCheck;
  compliance: boolean;
  metrics: {
    turns: number;
    /** 턴이 끝날 때 되묻고 있던 요청 건 수의 합 */
    asks: number;
    /** 선택지를 보여 준 횟수 */
    choices: number;
    /** 확인 카드를 보여 준 횟수 */
    confirms: number;
    handedOff: boolean;
    handoffReasons: string[];
    procedureChecks: number;
    procedureOk: number;
    /** 개념 분류가 아무 개념도 고르지 못한 횟수 */
    conceptNone: number;
    /** 받지 못한 발화(`unmatched` 이벤트) 수 */
    unmatched: number;
    llmComposedParams: number;
    totalParams: number;
    /** 활성 요청 건 상한 때문에 기다렸다 시작한 요청 건마다 기다린 턴 수 */
    capacityWaits: number[];
  };
}

export interface SopGoldenReport {
  metricsVersion: number;
  scenarios: SopGoldenScenarioResult[];
  metrics: {
    scenarioPassRate: number;
    adaptedCount: number;
    pathExactRate: number;
    pathPrefixRate: number;
    procedureComplianceRate: number;
    parameterAccuracy: number;
    llmComposedParamRatio: number;
    procedureSelectionAccuracy: number;
    handoffRate: number;
    /** 사유별로 그 사유의 처리 넘김이 있었던 시나리오 비율 */
    handoffRateByReason: Record<string, number>;
    conceptNoneRate: number;
    unmatchedPerScenario: number;
    asksPerScenario: number;
    choicesPerScenario: number;
    confirmsPerScenario: number;
    capacityWaitsPerScenario: number;
    capacityWaitMaxTurns: number;
  };
}

/** 아직 한 턴도 돌지 않은 시나리오의 결과. 턴을 도는 동안 하네스가 채운다. */
export function emptySopGoldenResult(
  scenario: SopGoldenScenario,
): SopGoldenScenarioResult {
  return {
    id: scenario.id,
    ok: false,
    adapted: scenario.adapted !== undefined,
    failures: [],
    replyIssues: [],
    placeholders: 0,
    path: { checked: false, exact: true, prefix: true },
    compliance: true,
    metrics: {
      turns: 0,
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
    },
  };
}

/** 한 턴의 상태 · 추적 이벤트를 시나리오 지표에 더한다. */
export function collectSopGoldenTurnMetrics(
  metrics: SopGoldenScenarioResult['metrics'],
  state: SopRunnerState,
  trace: readonly SopTraceEvent[],
): void {
  metrics.turns += 1;
  metrics.asks += state.cases.filter((c) => c.status === 'asking').length;
  metrics.choices += ofType(trace, 'choice').filter(
    (e) => e.data.state === 'offered',
  ).length;
  metrics.confirms += ofType(trace, 'confirm').filter(
    (e) => e.data.state === 'requested',
  ).length;
  for (const event of ofType(trace, 'case')) {
    const waited = event.data.waited as
      { turns?: number; reason?: string } | undefined;
    if (waited?.reason === 'active_limit' && (waited.turns ?? 0) > 0) {
      metrics.capacityWaits.push(waited.turns!);
    }
  }
  for (const item of state.cases) {
    if (item.status === 'handed_off') metrics.handedOff = true;
    if (item.handoff && !metrics.handoffReasons.includes(item.handoff.reason)) {
      metrics.handoffReasons.push(item.handoff.reason);
    }
    for (const param of Object.values(item.pendingAction?.params ?? {})) {
      metrics.totalParams += 1;
      if (param.source === 'llm-composed') metrics.llmComposedParams += 1;
    }
  }
  metrics.conceptNone += ofType(trace, 'concept').filter(
    (e) => e.data.primary === null,
  ).length;
  metrics.unmatched += ofType(trace, 'unmatched').length;
}

/** 시나리오 결과를 리포트 지표로 묶는다. */
export function summarizeSopGolden(
  results: readonly SopGoldenScenarioResult[],
): SopGoldenReport {
  const n = results.length || 1;
  const sum = (f: (r: SopGoldenScenarioResult) => number): number =>
    results.reduce((acc, r) => acc + f(r), 0);
  const withPath = results.filter((r) => r.path.checked);
  const paramFailures = results
    .flatMap((r) => r.failures)
    .filter((f) => f.path.includes('.collected.')).length;
  const totalParams = sum((r) => r.metrics.totalParams) || 1;
  const reasons = [
    ...new Set(results.flatMap((r) => r.metrics.handoffReasons)),
  ].sort();
  const procedureChecks = sum((r) => r.metrics.procedureChecks);
  return {
    metricsVersion: SOP_GOLDEN_METRICS_VERSION,
    scenarios: [...results],
    metrics: {
      scenarioPassRate: results.filter((r) => r.ok).length / n,
      adaptedCount: results.filter((r) => r.adapted).length,
      pathExactRate:
        withPath.filter((r) => r.path.exact).length / (withPath.length || 1),
      pathPrefixRate:
        withPath.filter((r) => r.path.prefix).length / (withPath.length || 1),
      procedureComplianceRate: results.filter((r) => r.compliance).length / n,
      parameterAccuracy: Math.max(0, 1 - paramFailures / totalParams),
      llmComposedParamRatio:
        sum((r) => r.metrics.llmComposedParams) / totalParams,
      procedureSelectionAccuracy: procedureChecks
        ? sum((r) => r.metrics.procedureOk) / procedureChecks
        : 1,
      handoffRate: results.filter((r) => r.metrics.handedOff).length / n,
      handoffRateByReason: Object.fromEntries(
        reasons.map((reason) => [
          reason,
          results.filter((r) => r.metrics.handoffReasons.includes(reason))
            .length / n,
        ]),
      ),
      conceptNoneRate: sum((r) => r.metrics.conceptNone) / n,
      unmatchedPerScenario: sum((r) => r.metrics.unmatched) / n,
      asksPerScenario: sum((r) => r.metrics.asks) / n,
      choicesPerScenario: sum((r) => r.metrics.choices) / n,
      confirmsPerScenario: sum((r) => r.metrics.confirms) / n,
      capacityWaitsPerScenario: sum((r) => r.metrics.capacityWaits.length) / n,
      capacityWaitMaxTurns: Math.max(
        0,
        ...results.flatMap((r) => r.metrics.capacityWaits),
      ),
    },
  };
}
