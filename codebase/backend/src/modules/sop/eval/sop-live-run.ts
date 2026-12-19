/**
 * SOP 실제 모델 평가(`eval:sop --live`). 근거: NERV `CLE-SOP-EVAL` 「실제 모델 평가」 · 「턴 지연 측정」,
 * `CLE-SOP-EVAL-GOLDEN` 「명령」.
 *
 * - 시나리오 묶음을 정한 횟수만큼 실제 모델로 돌린다. 반복마다 시나리오를 깨끗한 픽스처에서 돌리고 응답 검사도 한다.
 * - 통과율은 통과한 실행 수를 전체 실행 수(시나리오 수 × 반복 수)로 나눈 값이다. 기준보다 낮으면 리포트를 실패로 표시한다.
 * - 기록 파일은 읽지도 쓰지도 않는다. CI 게이트가 아니다.
 * - 턴 지연은 runner 추적의 `turn_end.timings` 와 `llm` 이벤트로 잰다. 시계는 호출하는 쪽이 준다(CLI 는 실제 시계).
 */
import type { SopTraceEvent, SopLlmPort } from '../runner/sop-runner.ports';
import type { SopTurnStage, SopTurnTimings } from '../runner/sop-trace';
import { runSopGoldenScenario } from './sop-golden-harness';
import {
  summarizeSopGolden,
  type SopGoldenReplyFinding,
  type SopGoldenReport,
  type SopGoldenScenarioFailure,
  type SopGoldenScenarioResult,
} from './sop-golden-metrics';
import { sopPromptName } from './sop-golden-recording';
import type { SopGoldenScenario } from './sop-golden-scenario';
import type { SopEvalWorld } from './sop-eval-shared';
import { isSopLiveScenarioSet, type SopLiveScenarioSet } from './sop-eval-sets';
import { loadSopGoldenWorld } from './sop-golden-world';
import { loadSopTemplateWorld } from './sop-template-world';

/**
 * 묶음 이름 → 픽스처 세계 로더. 템플릿 묶음은 템플릿 세계, 골든셋 묶음은 골든셋 세계다. 묶음 이름 목록은
 * `sop-eval-sets.ts` 가 정본이고, 키 타입이 그 목록이라 목록과 이 표가 어긋나면 컴파일되지 않는다.
 */
export const SOP_LIVE_SCENARIO_WORLDS: Readonly<
  Record<SopLiveScenarioSet, () => SopEvalWorld>
> = {
  template: () => loadSopTemplateWorld(),
  golden: () => loadSopGoldenWorld(),
};

/** 실제 모델 평가 묶음의 픽스처 세계. 목록에 없는 이름(프로토타입 키 포함)은 던진다 */
export function loadSopLiveWorld(scenarioSet: string): SopEvalWorld {
  if (!isSopLiveScenarioSet(scenarioSet)) {
    throw new Error(`실제 모델 평가에 없는 시나리오 묶음이다: ${scenarioSet}`);
  }
  return SOP_LIVE_SCENARIO_WORLDS[scenarioSet]();
}

export interface SopLiveRunOptions {
  /** 시나리오 묶음 이름. 리포트에 싣는다 */
  scenarioSet: string;
  scenarios: readonly SopGoldenScenario[];
  /** 묶음의 픽스처 세계. 템플릿 묶음은 템플릿 세계, 골든셋 묶음은 골든셋 세계다 */
  world: SopEvalWorld;
  /** 실제 모델을 부르는 포트 */
  llm: SopLlmPort;
  /** 시나리오마다 돌릴 횟수 */
  repeat: number;
  /** 통과율 기준(0 ~ 1) */
  passRate: number;
  /** 모델 설정을 읽을 워크스페이스 */
  workspaceId: string;
  /** runner 시계의 단조 시각(밀리초). 턴 지연을 잰다. 기본은 늘 0 이다 */
  monotonicMs?: () => number;
}

/** 리포트에 싣는 모델. 응답 meta 의 제공자 · 모델이다 */
export interface SopLiveModel {
  provider: string;
  model: string;
}

export interface SopLiveScenarioReport {
  id: string;
  /** 돌린 횟수 */
  runs: number;
  /** 통과한 횟수 */
  passed: number;
  /** 실패 내역. `run` 은 몇 번째 반복인지(1부터)다 */
  failures: (SopGoldenScenarioFailure & { run: number })[];
  /** 응답 검사 위반. `run` 은 몇 번째 반복인지(1부터)다 */
  replyIssues: (SopGoldenReplyFinding & { run: number })[];
}

/** 값 묶음의 개수와 p50 · p95(가장 가까운 순위). 값이 없으면 p50 · p95 가 null 이다 */
export interface SopLatencyStat {
  count: number;
  p50: number | null;
  p95: number | null;
}

export interface SopLiveLlmLatency {
  /** LLM 연산(classify · extract · judge · compose 등) */
  op: string;
  provider: string;
  model: string;
  durationMs: SopLatencyStat;
}

/** 턴 지연(`CLE-SOP-EVAL` 「턴 지연 측정」). 재생한 LLM 호출(`replayed`)은 LLM 값에서 뺀다 */
export interface SopLiveLatency {
  /** 턴 전체(`turn_end.timings.totalMs`) */
  turnTotalMs: SopLatencyStat;
  /** 단계별 소요 시간(`turn_end.timings.stages`). 그 단계를 지난 턴만 센다 */
  stages: Partial<Record<SopTurnStage, SopLatencyStat>>;
  /** LLM 연산 · 모델별 `llm.durationMs` */
  llm: SopLiveLlmLatency[];
  /** 턴당 LLM 호출 수 */
  llmCallsPerTurn: SopLatencyStat;
}

export interface SopLiveReport {
  scenarioSet: string;
  /** 통과율이 기준보다 낮으면 참이다 */
  failed: boolean;
  passRate: number;
  /** 통과율 기준 */
  threshold: number;
  repeat: number;
  passedRuns: number;
  totalRuns: number;
  metricsVersion: number;
  /** 역할별 모델. 판단용(classify · extract · judge)과 응답 작성용(compose)이다 */
  models: { judgment: SopLiveModel[]; compose: SopLiveModel[] };
  /** 프롬프트 이름 → 쓴 `버전:해시`. 기록 파일 머리의 `prompts` 와 같은 꼴이다 */
  prompts: Record<string, string[]>;
  scenarios: SopLiveScenarioReport[];
  /** 모든 실행을 모은 SOP 골든셋 지표(「리포트 지표」) */
  metrics: SopGoldenReport['metrics'];
  latency: SopLiveLatency;
}

/** 가장 가까운 순위(nearest-rank) 백분위. 제품 지표의 p95 와 같은 정의다. 값이 없으면 null 이다 */
export function nearestRankPercentile(
  values: readonly number[],
  percentile: number,
): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.max(1, Math.ceil((percentile / 100) * sorted.length));
  return sorted[rank - 1];
}

function latencyStat(values: readonly number[]): SopLatencyStat {
  return {
    count: values.length,
    p50: nearestRankPercentile(values, 50),
    p95: nearestRankPercentile(values, 95),
  };
}

interface LlmEventData {
  op?: unknown;
  role?: unknown;
  provider?: unknown;
  model?: unknown;
  promptVersion?: unknown;
  promptHash?: unknown;
  durationMs?: unknown;
  replayed?: unknown;
}

function text(value: unknown): string {
  return typeof value === 'string' && value !== '' ? value : 'unknown';
}

/** 턴 추적 묶음을 모아 모델 · 프롬프트 버전 · 턴 지연을 만든다. */
export class SopLiveTraceCollector {
  private readonly turnTotals: number[] = [];
  private readonly stageValues = new Map<SopTurnStage, number[]>();
  private readonly callsPerTurn: number[] = [];
  private readonly llmValues = new Map<
    string,
    { op: string; provider: string; model: string; values: number[] }
  >();
  private readonly models = {
    judgment: new Map<string, SopLiveModel>(),
    compose: new Map<string, SopLiveModel>(),
  };
  private readonly prompts = new Map<string, Set<string>>();

  /** 턴 하나의 추적 묶음을 더한다 */
  addTurn(trace: readonly SopTraceEvent[]): void {
    let calls = 0;
    for (const event of trace) {
      if (event.type === 'llm') {
        if (this.addLlm(event.data)) calls += 1;
      } else if (event.type === 'turn_end') {
        this.addTimings(
          (event.data as { timings?: SopTurnTimings }).timings ?? null,
        );
      }
    }
    this.callsPerTurn.push(calls);
  }

  /** 재생한 호출은 모델 · 프롬프트 버전과 지연에서 뺀다. 센 호출이면 참이다 */
  private addLlm(data: LlmEventData): boolean {
    if (data.replayed === true) return false;
    const provider = text(data.provider);
    const model = text(data.model);
    const role = data.role === 'compose' ? 'compose' : 'judgment';
    this.models[role].set(`${provider}\u0000${model}`, { provider, model });
    if (typeof data.promptVersion === 'string') {
      const name = sopPromptName(data.promptVersion);
      const versions = this.prompts.get(name) ?? new Set<string>();
      versions.add(`${data.promptVersion}:${text(data.promptHash)}`);
      this.prompts.set(name, versions);
    }
    if (typeof data.durationMs === 'number') {
      const op = text(data.op);
      const key = `${op}\u0000${provider}\u0000${model}`;
      const entry = this.llmValues.get(key) ?? {
        op,
        provider,
        model,
        values: [],
      };
      entry.values.push(data.durationMs);
      this.llmValues.set(key, entry);
    }
    return true;
  }

  private addTimings(timings: SopTurnTimings | null): void {
    if (timings === null) return;
    this.turnTotals.push(timings.totalMs);
    for (const [stage, ms] of Object.entries(timings.stages) as [
      SopTurnStage,
      number,
    ][]) {
      const values = this.stageValues.get(stage) ?? [];
      values.push(ms);
      this.stageValues.set(stage, values);
    }
  }

  modelList(): SopLiveReport['models'] {
    const sorted = (map: Map<string, SopLiveModel>) =>
      [...map.values()].sort(
        (a, b) =>
          a.provider.localeCompare(b.provider) ||
          a.model.localeCompare(b.model),
      );
    return {
      judgment: sorted(this.models.judgment),
      compose: sorted(this.models.compose),
    };
  }

  promptVersions(): Record<string, string[]> {
    return Object.fromEntries(
      [...this.prompts.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, versions]) => [name, [...versions].sort()]),
    );
  }

  latency(): SopLiveLatency {
    return {
      turnTotalMs: latencyStat(this.turnTotals),
      stages: Object.fromEntries(
        [...this.stageValues.entries()].map(([stage, values]) => [
          stage,
          latencyStat(values),
        ]),
      ),
      llm: [...this.llmValues.values()]
        .sort(
          (a, b) =>
            a.op.localeCompare(b.op) ||
            a.provider.localeCompare(b.provider) ||
            a.model.localeCompare(b.model),
        )
        .map(({ op, provider, model, values }) => ({
          op,
          provider,
          model,
          durationMs: latencyStat(values),
        })),
      llmCallsPerTurn: latencyStat(this.callsPerTurn),
    };
  }
}

/** 시나리오 묶음을 반복해 실제 모델로 돌리고 리포트를 만든다. 파일은 쓰지 않는다. */
export async function runSopLiveEval(
  options: SopLiveRunOptions,
): Promise<SopLiveReport> {
  const { scenarios, repeat } = options;
  const collector = new SopLiveTraceCollector();
  const all: SopGoldenScenarioResult[] = [];
  const byScenario = new Map<string, SopLiveScenarioReport>(
    scenarios.map((s) => [
      s.id,
      { id: s.id, runs: 0, passed: 0, failures: [], replyIssues: [] },
    ]),
  );
  for (let run = 1; run <= repeat; run++) {
    for (const scenario of scenarios) {
      const result = await runSopGoldenScenario(scenario, {
        world: options.world,
        llm: options.llm,
        replyChecks: true,
        workspaceId: options.workspaceId,
        monotonicMs: options.monotonicMs,
        onTurn: (_turn, trace) => collector.addTurn(trace),
      });
      all.push(result);
      const entry = byScenario.get(scenario.id)!;
      entry.runs += 1;
      if (result.ok) entry.passed += 1;
      entry.failures.push(...result.failures.map((f) => ({ ...f, run })));
      entry.replyIssues.push(...result.replyIssues.map((i) => ({ ...i, run })));
    }
  }
  const totalRuns = all.length;
  const passedRuns = all.filter((r) => r.ok).length;
  const passRate = totalRuns === 0 ? 0 : passedRuns / totalRuns;
  const summary = summarizeSopGolden(all);
  return {
    scenarioSet: options.scenarioSet,
    failed: totalRuns === 0 || passRate < options.passRate,
    passRate,
    threshold: options.passRate,
    repeat,
    passedRuns,
    totalRuns,
    metricsVersion: summary.metricsVersion,
    models: collector.modelList(),
    prompts: collector.promptVersions(),
    scenarios: [...byScenario.values()],
    metrics: summary.metrics,
    latency: collector.latency(),
  };
}

function percent(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

/** 통과율 한 줄 표시(소수 첫째 자리 퍼센트). CLI 가 시작 줄에도 쓴다 */
export const formatSopLivePercent = percent;

/**
 * 리포트를 `eval:sop --live` 가 출력하는 줄로 만든다. 줄마다 `console.log` 한 번이고, 앞의 `\n` 은 빈 줄을 뜻한다.
 * 통과율 · 기준 · 시나리오별 실패 내역 · 응답 검사 위반 · 모델 · 프롬프트 · 지표 버전 · 지연이 든 리포트 JSON 순이다.
 */
export function formatSopLiveReport(report: SopLiveReport): string[] {
  const lines = [
    `\n## SOP 실제 모델 평가 결과: 통과율 ${percent(report.passRate)} (${report.passedRuns}/${report.totalRuns}) · ` +
      `기준 ${percent(report.threshold)} · ${report.failed ? '실패' : '통과'}`,
  ];
  for (const scenario of report.scenarios) {
    lines.push(`- ${scenario.id}: ${scenario.passed}/${scenario.runs}`);
    for (const failure of scenario.failures) {
      lines.push(
        `  실행 ${failure.run} 턴 ${failure.turn} ${failure.path}: 기대 ${JSON.stringify(failure.expected)} · 실제 ${JSON.stringify(failure.actual)}`,
      );
    }
    for (const issue of scenario.replyIssues) {
      lines.push(
        `  실행 ${issue.run} 턴 ${issue.turn} 응답 검사 ${issue.rule}: ${issue.text}`,
      );
    }
  }
  lines.push('\n### 리포트', JSON.stringify(report, null, 2));
  return lines;
}

/** 통과율이 기준보다 낮을 때 표준 오류에 남기는 줄. 통과하면 `null` 이다 */
export function sopLiveFailureMessage(report: SopLiveReport): string | null {
  return report.failed
    ? `\n통과율 ${percent(report.passRate)} 이 기준 ${percent(report.threshold)} 보다 낮다.`
    : null;
}

/** `eval:sop --live` 종료 코드. 통과율이 기준보다 낮거나 돌린 실행이 없으면 1, 아니면 0 이다 */
export function sopLiveExitCode(report: SopLiveReport): 0 | 1 {
  return report.failed ? 1 : 0;
}
