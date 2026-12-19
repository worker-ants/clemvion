/**
 * SOP 골든셋 하네스. 근거: NERV `CLE-SOP-EVAL-GOLDEN` 「재생 규칙」 · 「판정」 · 「리포트 지표」.
 *
 * 운영 runner(`runTurn`)를 NestJS 앱 없이 부른다. LLM · 도구 · 문서 · 시계 자리만 바꾼다. 대본 턴을 runner 입력으로
 * 바꿔 넣고, 돌려받은 상태와 추적 묶음을 판정에 넘긴다. DB 가 없으므로 추적 이벤트는 저장하지 않는다.
 * 골든셋과 템플릿 시나리오가 같은 하네스를 쓴다. 절차집 · 「오늘」 · 픽스처 도구는 세계(`SopEvalWorld`)에서 받는다.
 * 지표 계산은 `sop-golden-metrics.ts` 에 있다.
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
  type SopGoldenTurnCheck,
} from './sop-golden-check';
import {
  collectSopGoldenTurnMetrics,
  emptySopGoldenResult,
  type SopGoldenScenarioResult,
} from './sop-golden-metrics';
import { sopBookEnumCodes, sopReplyIssues } from './sop-golden-reply';
import type { SopGoldenScenario, SopGoldenTurn } from './sop-golden-scenario';
import type { SopEvalTools, SopEvalWorld } from './sop-eval-shared';
import { isSopReplayProbe } from './sop-replay-llm';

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

/** 시나리오 하나를 도는 동안 턴마다 함께 쓰는 것 */
interface ScenarioRun {
  options: SopGoldenRunOptions;
  ports: SopRunnerPorts;
  tools: SopEvalTools;
  ctx: SopTurnContext;
  /** 승인 버전 목록. `approve` 턴이 하나씩 더한다 */
  versions: SopBookVersion[];
  /** 응답 검사가 찾을 절차집 열거형 코드. 응답 검사를 끄면 비어 있다 */
  codes: readonly string[];
  /** 턴마다 채우는 시나리오 결과 */
  result: SopGoldenScenarioResult;
}

/** 실패에 시나리오 id 와 대본 턴 번호를 붙여 시나리오 결과에 적는다. */
function addFailures(
  result: SopGoldenScenarioResult,
  turn: number,
  failures: readonly SopGoldenFailure[],
): void {
  for (const failure of failures) {
    result.failures.push({ scenario: result.id, turn, ...failure });
  }
}

/** 한 턴의 판정을 시나리오 결과에 합친다. */
function mergeCheck(
  result: SopGoldenScenarioResult,
  turn: number,
  check: SopGoldenTurnCheck,
): void {
  addFailures(result, turn, check.failures);
  if (check.path.checked) result.path.checked = true;
  if (!check.path.exact) result.path.exact = false;
  if (!check.path.prefix) result.path.prefix = false;
  if (!check.compliance) result.compliance = false;
  result.metrics.procedureChecks += check.procedure.checked;
  result.metrics.procedureOk += check.procedure.ok;
}

/** 같은 픽스처 절차집을 새 승인 버전으로 다시 올린다. */
function approveNextVersion(versions: SopBookVersion[]): void {
  const last = versions[versions.length - 1];
  versions.push({
    ...last,
    versionId: `golden-v${last.version + 1}`,
    version: last.version + 1,
  });
}

/** 끝난 턴의 지표를 더하고 기대와 견준다. 켜져 있으면 응답 검사도 한다. */
function judgeTurn(
  run: ScenarioRun,
  index: number,
  turn: SopGoldenTurn,
  { state, trace, reply }: SopTurnResult,
): void {
  const { options, result } = run;
  collectSopGoldenTurnMetrics(result.metrics, state, trace);
  const book =
    run.versions.find((v) => v.version === state.lastVersion)?.book ??
    options.world.book;
  mergeCheck(
    result,
    index,
    checkSopGoldenTurn(turn.expect, { state, trace, book }),
  );
  if (options.replyChecks) {
    for (const issue of sopReplyIssues(reply.text, { codes: run.codes })) {
      result.replyIssues.push({ ...issue, turn: index, reply: reply.text });
    }
  }
}

/**
 * 대본 턴 하나를 돌리고 판정한다. 다음 턴에 넘길 상태를 돌려준다. 대본 결정이 가리킨 요청 건 · 카드가 없거나 runner 가
 * 던지면 실패를 적고 `null` 을 돌려주며, 그 시나리오는 거기서 멈춘다.
 */
async function runScenarioTurn(
  run: ScenarioRun,
  index: number,
  turn: SopGoldenTurn,
  state: SopRunnerState,
): Promise<SopRunnerState | null> {
  const { options, result } = run;
  if (turn.approve) approveNextVersion(run.versions);
  for (const failure of turn.failures ?? []) run.tools.inject(failure);

  const input = turnInput(turn, state);
  if (!input.ok) {
    addFailures(result, index, [input.failure]);
    return null;
  }
  const composeMissesBefore = composeMisses(options.llm);
  let turnResult: SopTurnResult;
  try {
    turnResult = await runTurn(state, input.input, run.ctx, run.ports);
  } catch (err) {
    addFailures(result, index, [
      {
        path: 'runTurn',
        expected: '턴 완료',
        actual: err instanceof Error ? err.message : String(err),
      },
    ]);
    return null;
  }
  options.onTurn?.(index, turnResult.trace);
  if (composeMisses(options.llm) > composeMissesBefore) {
    result.placeholders += 1;
    for (const event of ofType(turnResult.trace, 'reply')) {
      event.data.placeholder = true;
    }
  }
  judgeTurn(run, index, turn, turnResult);
  return turnResult.state;
}

/** 시나리오 하나를 깨끗한 픽스처에서 돌리고 턴마다 판정한다. */
export async function runSopGoldenScenario(
  scenario: SopGoldenScenario,
  options: SopGoldenRunOptions,
): Promise<SopGoldenScenarioResult> {
  const { world, llm } = options;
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
    {
      now: options.now ?? world.now,
      monotonicMs: options.monotonicMs ?? (() => 0),
    },
    versions,
    world.principals[scenario.principal].roles,
  );
  const result = emptySopGoldenResult(scenario);
  const run: ScenarioRun = {
    options,
    ports,
    tools,
    ctx: buildTurnContext(scenario, world, options.workspaceId),
    versions,
    codes: options.replyChecks ? sopBookEnumCodes(world.book) : [],
    result,
  };

  let state: SopRunnerState | null = createInitialSopRunnerState();
  for (const [index, turn] of scenario.turns.entries()) {
    state = await runScenarioTurn(run, index, turn, state);
    if (state === null) break;
  }

  result.ok = result.failures.length === 0 && result.replyIssues.length === 0;
  return result;
}

type TurnInputResult =
  { ok: true; input: SopTurnInput } | { ok: false; failure: SopGoldenFailure };

/** 대본 턴을 runner 입력으로 바꾼다. 결정은 개념으로 요청 건을 찾아 그 요청 건의 카드 · 선택지에 답한다. */
function turnInput(
  turn: SopGoldenTurn,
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
      failure: {
        path: 'decision.case',
        expected: decision.case ?? null,
        actual: state.cases.map((c) => c.concept),
      },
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
      failure: {
        path: 'decision.pendingAction',
        expected: '확인 카드',
        actual: target.status,
      },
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
