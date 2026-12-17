/**
 * SOP 골든셋 하네스. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「재생 규칙」 · 「판정」 · 「리포트 지표」.
 *
 * 운영 runner(`runTurn`)를 NestJS 앱 없이 부른다. LLM · 도구 · 문서 · 시계 자리만 바꾼다. 대본 턴을 runner 입력으로
 * 바꿔 넣고, 돌려받은 상태와 추적 묶음을 판정에 넘긴다. DB 가 없으므로 추적 이벤트는 저장하지 않는다.
 * 골든셋과 템플릿 시나리오가 같은 하네스를 쓴다. 절차집 · 「오늘」 · 픽스처 도구는 세계(`SopEvalWorld`)에서 받는다.
 * 지표는 agent-demo `eval/evaluate.ts`(지표 v2, 커밋 2bf41b0)를 옮겼다.
 */
import { verifiedPrincipalOf } from '../../../nodes/core/trigger-identity';
import { createInitialSopRunnerState } from '../runner/sop-runner-state';
import { runTurn, type SopTurnResult } from '../runner/sop-run-turn';
import type {
  SopBookVersion,
  SopLlmPort,
  SopRunnerPorts,
  SopTraceEvent,
} from '../runner/sop-runner.ports';
import type {
  SopRunnerState,
  SopTurnContext,
  SopTurnInput,
} from '../runner/sop-runner.types';
import {
  checkSopGoldenTurn,
  findCase,
  ofType,
  type SopGoldenFailure,
  type SopGoldenPathCheck,
} from './sop-golden-check';
import {
  sopBookEnumCodes,
  sopReplyIssues,
  type SopReplyIssue,
} from './sop-golden-reply';
import type { SopGoldenScenario } from './sop-golden-scenario';
import type { SopEvalTools, SopEvalWorld } from './sop-golden-world';
import { isSopReplayProbe } from './sop-replay-llm';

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

export interface SopGoldenRunOptions {
  /** 골든셋 세계(`loadSopGoldenWorld`) 또는 템플릿 세계(`loadSopTemplateWorld`) */
  world: SopEvalWorld;
  /** 시나리오의 LLM 포트. 재생은 시나리오마다 `ReplaySopLlm` 을, 기록은 시나리오를 시작한 `RecordingSopLlm` 을 준다 */
  llm: SopLlmPort;
  /** 응답 검사. 기록과 실제 모델 평가에서 켠다(「판정」 5번) */
  replyChecks?: boolean;
  /** 「오늘」. 기본은 세계의 `now` */
  now?: Date;
  /** 워크스페이스 id. 기록 · 실제 모델 평가는 그 워크스페이스의 LLM 설정을 쓴다 */
  workspaceId?: string;
  /**
   * runner 시계의 단조 시각(밀리초). 턴 지연 측정(`CLE-SOP-EVAL` 「턴 지연 측정」)이 실제 시계를 준다.
   * 기본은 늘 0 이라 재생 · 기록의 추적 시간이 모두 0 이다
   */
  monotonicMs?: () => number;
  /** 턴이 끝날 때마다 추적 묶음을 받는다. 실제 모델 평가가 턴 지연과 모델 · 프롬프트 버전을 모은다 */
  onTurn?: (turn: number, trace: readonly SopTraceEvent[]) => void;
}

type SopGoldenMetrics = SopGoldenScenarioResult['metrics'];

function emptyScenarioResult(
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

/**
 * 하네스가 runner 에 넘기는 포트. 도구 · 절차집 · 시계만 픽스처로 바꾼다.
 *
 * @param roles 시나리오 principal 의 픽스처 역할. 픽스처 도구가 실행기 자리에서 runner 에 돌려준다
 */
function buildPorts(
  world: SopEvalWorld,
  llm: SopLlmPort,
  clock: { now: Date; monotonicMs: () => number },
  versions: SopBookVersion[],
  roles: readonly string[],
): { ports: SopRunnerPorts; tools: SopEvalTools } {
  const { now, monotonicMs } = clock;
  const tools = world.createTools({
    now,
    bookOf: (versionId) =>
      versions.find((v) => v.versionId === versionId)?.book ?? null,
    roles,
  });
  const ports: SopRunnerPorts = {
    llm,
    tools,
    book: {
      latest: () => Promise.resolve(versions[versions.length - 1]),
      byVersion: (version) =>
        Promise.resolve(versions.find((v) => v.version === version) ?? null),
    },
    // 픽스처 절차집에는 승인 임베딩이 없다. 개념 20개가 분류 한도 안이라 좁히기를 거치지 않는다.
    embedding: {
      embed: () => Promise.resolve({ ok: false, reason: 'mismatch' }),
    },
    clock: { now: () => now, monotonicMs },
  };
  return { ports, tools };
}

function buildTurnContext(
  scenario: SopGoldenScenario,
  world: SopEvalWorld,
  workspaceId: string | undefined,
): SopTurnContext {
  const { identity } = world.principals[scenario.principal];
  return {
    nodeId: 'sop-golden',
    nodeExecutionId: `sop-golden-${scenario.id}`,
    workflowId: 'sop-golden',
    executionId: `sop-golden-${scenario.id}`,
    workspaceId: workspaceId ?? 'sop-golden',
    dryRun: false,
    // 운영 노드처럼 트리거 identity 에서 검증된 고객을 만든다.
    principal: verifiedPrincipalOf(identity),
    connections: {},
    ...(scenario.limits ? { limits: scenario.limits } : {}),
    identity,
  };
}

/** 한 턴의 상태 · 추적 이벤트를 시나리오 지표에 더한다. */
function collectTurnMetrics(
  metrics: SopGoldenMetrics,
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

/** 한 턴의 판정을 시나리오 결과에 합친다. */
function mergeCheck(
  result: SopGoldenScenarioResult,
  turnIndex: number,
  check: ReturnType<typeof checkSopGoldenTurn>,
): void {
  for (const failure of check.failures) {
    result.failures.push({
      scenario: result.id,
      turn: turnIndex,
      ...failure,
    });
  }
  if (check.path.checked) result.path.checked = true;
  if (!check.path.exact) result.path.exact = false;
  if (!check.path.prefix) result.path.prefix = false;
  if (!check.compliance) result.compliance = false;
  result.metrics.procedureChecks += check.procedure.checked;
  result.metrics.procedureOk += check.procedure.ok;
}

/** 시나리오 하나를 깨끗한 픽스처에서 돌리고 턴마다 판정한다. */
export async function runSopGoldenScenario(
  scenario: SopGoldenScenario,
  options: SopGoldenRunOptions,
): Promise<SopGoldenScenarioResult> {
  const { world, llm } = options;
  const now = options.now ?? world.now;
  const versions: SopBookVersion[] = [
    {
      bookId: 'golden',
      versionId: 'golden-v1',
      version: 1,
      book: world.book,
      embeddings: null,
    },
  ];
  const { ports, tools } = buildPorts(
    world,
    llm,
    { now, monotonicMs: options.monotonicMs ?? (() => 0) },
    versions,
    world.principals[scenario.principal].roles,
  );
  const ctx = buildTurnContext(scenario, world, options.workspaceId);
  const codes = options.replyChecks ? sopBookEnumCodes(world.book) : [];
  const result = emptyScenarioResult(scenario);
  const fail = (
    turn: number,
    path: string,
    expected: unknown,
    actual: unknown,
  ): void => {
    result.failures.push({
      scenario: scenario.id,
      turn,
      path,
      expected,
      actual,
    });
  };

  let state: SopRunnerState = createInitialSopRunnerState();
  for (const [index, turn] of scenario.turns.entries()) {
    if (turn.approve) {
      const last = versions[versions.length - 1];
      versions.push({
        ...last,
        versionId: `golden-v${last.version + 1}`,
        version: last.version + 1,
      });
    }
    for (const failure of turn.failures ?? []) tools.inject(failure);

    const input = turnInput(turn, state);
    if (!input.ok) {
      fail(index, input.path, input.expected, input.actual);
      break;
    }
    const composeMissesBefore = composeMisses(llm);
    let turnResult: SopTurnResult;
    try {
      turnResult = await runTurn(state, input.input, ctx, ports);
    } catch (err) {
      fail(
        index,
        'runTurn',
        '턴 완료',
        err instanceof Error ? err.message : String(err),
      );
      break;
    }
    state = turnResult.state;
    const trace = turnResult.trace;
    options.onTurn?.(index, trace);
    if (composeMisses(llm) > composeMissesBefore) {
      result.placeholders += 1;
      for (const event of ofType(trace, 'reply')) event.data.placeholder = true;
    }

    collectTurnMetrics(result.metrics, state, trace);
    const book =
      versions.find((v) => v.version === state.lastVersion)?.book ?? world.book;
    mergeCheck(
      result,
      index,
      checkSopGoldenTurn(turn.expect, { state, trace, book }),
    );

    if (options.replyChecks) {
      const text = turnResult.reply.text;
      for (const issue of sopReplyIssues(text, { codes })) {
        result.replyIssues.push({ ...issue, turn: index, reply: text });
      }
    }
  }

  result.ok = result.failures.length === 0 && result.replyIssues.length === 0;
  return result;
}

type TurnInputResult =
  | { ok: true; input: SopTurnInput }
  | { ok: false; path: string; expected: unknown; actual: unknown };

/** 대본 턴을 runner 입력으로 바꾼다. 결정은 개념으로 요청 건을 찾아 그 요청 건의 카드 · 선택지에 답한다. */
function turnInput(
  turn: SopGoldenScenario['turns'][number],
  state: SopRunnerState,
): TurnInputResult {
  if (turn.user !== undefined) {
    return { ok: true, input: { kind: 'message', text: turn.user } };
  }
  const decision = turn.decision!;
  const target = findCase(state.cases, decision.case ?? null);
  if (!target) {
    return {
      ok: false,
      path: 'decision.case',
      expected: decision.case ?? null,
      actual: state.cases.map((c) => c.concept),
    };
  }
  if (decision.decision === 'choose') {
    return {
      ok: true,
      input: {
        kind: 'choice',
        caseId: target.id,
        procedureId: decision.procedureId!,
      },
    };
  }
  const pending = target.pendingAction;
  if (!pending) {
    return {
      ok: false,
      path: 'decision.pendingAction',
      expected: '확인 카드',
      actual: target.status,
    };
  }
  return {
    ok: true,
    input: {
      kind: 'confirmation',
      caseId: target.id,
      actionId: pending.id,
      version: pending.version,
      decision: decision.decision,
      ...(decision.changes ? { changes: decision.changes } : {}),
    },
  };
}

function composeMisses(llm: SopLlmPort): number {
  return isSopReplayProbe(llm) ? llm.composeMisses.length : 0;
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
