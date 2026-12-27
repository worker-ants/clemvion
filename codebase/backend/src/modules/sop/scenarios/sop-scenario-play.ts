/**
 * 시나리오 하나를 처음부터 끝까지 돌리고 턴마다 기대와 견준다. 근거: NERV `CLE-SOP-SCENARIO` 「시나리오 실행」 · 「기대」.
 *
 * 운영 runner(`runTurn`)를 그대로 부르고 도구 자리만 시나리오의 도구 값으로 바꾼다. 견주는 함수는 골든셋과 같다. DB 와
 * 큐를 모르고, 턴 하나가 끝날 때마다 부르는 쪽에 결과를 넘긴다.
 */
import {
  checkSopGoldenTurn,
  conceptWasNone,
  judgedProcedure,
  ofType,
  type SopGoldenFailure,
} from '../eval/sop-golden-check';
import { sopDecisionInput } from '../eval/sop-golden-turn-input';
import { NONE_CONCEPT_ID } from '../book';
import { isSopStateChangeCall } from '../metrics/sop-violations';
import { createInitialSopRunnerState } from '../runner/sop-runner-state';
import {
  SopLlmProviderError,
  type SopBookVersion,
  type SopEmbeddingPort,
  type SopLlmCallMeta,
  type SopLlmPort,
  type SopLlmResponse,
  type SopLlmScope,
  type SopRunnerPorts,
} from '../runner/sop-runner.ports';
import type {
  SopCase,
  SopHandoffReason,
  SopLlmErrorKind,
  SopReply,
  SopRunnerLimits,
  SopRunnerState,
  SopTurnContext,
  SopTurnInput,
  SopTurnOutcome,
  SopValueSource,
} from '../runner/sop-runner.types';
import { runTurn, type SopTurnResult } from '../runner/sop-run-turn';
import { SopTurnAbortedError } from '../runner/sop-turn-runtime';
import { rawValues } from '../runner/sop-values';
import { sanitizeSopTraceData } from '../trace/sop-trace-sanitize';
import {
  comparableSopScenarioExpect,
  hasSopScenarioExpectation,
  isBlankCase,
  type SopScenarioDefinition,
  type SopScenarioExpect,
  type SopScenarioTurn,
  type SopScenarioTurnInput,
} from './sop-scenario-definition';
import { toStorableJson } from './sop-scenario-json';
import { redactSopScenarioFailures } from './sop-scenario-redact';
import {
  SopScenarioStopError,
  SopScenarioTools,
  type SopScenarioToolCallRecord,
  type SopScenarioToolValueProblem,
} from './sop-scenario-tools';
import type { SopScenarioStopReason } from './sop-scenario.types';

export interface SopScenarioStop {
  reason: SopScenarioStopReason;
  /** 도구 값 때문에 멈췄을 때의 계약과 맞지 않는 자리 */
  contractId?: string;
  field?: string;
  problem?: SopScenarioToolValueProblem;
  /** 모델 호출이 실패했을 때의 분류. 제공자의 원문은 싣지 않는다. */
  errorKind?: SopLlmErrorKind;
}

export interface SopScenarioUsage {
  input: number;
  output: number;
}

/** 요청 건 하나의 실제 결과. 기대에 적을 수 있는 항목과 이름이 같다. */
export interface SopScenarioActualCase {
  /** 맞는 개념이 없는 요청 건이면 null */
  concept: string | null;
  procedure: string | null;
  status: SopCase['status'];
  asks: string[];
  options: string[];
  collected: Record<string, { value: unknown; source: SopValueSource }>;
  handoff: SopHandoffReason | null;
  pendingAction: { toolContractId: string } | null;
}

export interface SopScenarioActual {
  turnEnd: SopTurnOutcome;
  conceptNone: boolean;
  /** 이 턴에 부른 상태 변경 계약 */
  stateChanges: string[];
  cases: SopScenarioActualCase[];
}

export interface SopScenarioReply {
  text: string;
  cards: {
    procedureId: string;
    procedureLabel: string;
    toolContractId: string;
    summary: string | null;
    lines: string[];
  }[];
  choices: { options: { procedureId: string; label: string }[] }[];
}

/** 턴 하나의 결과. 도중에 멈춘 턴에는 회신과 실제 결과가 없다. */
export interface SopScenarioTurnResult {
  input: SopScenarioTurnInput;
  reply: SopScenarioReply | null;
  actual: SopScenarioActual | null;
  /** 기대와 견줬는가 */
  judged: boolean;
  failures: SopGoldenFailure[];
  toolCalls: SopScenarioToolCallRecord[];
  // 이름에 token 이 들어가면 저장 전 가림이 자격 증명으로 보고 지운다.
  usage: SopScenarioUsage;
  stop: SopScenarioStop | null;
}

/** 저장한 턴. 크기 상한을 넘으면 큰 필드부터 빠지고 빠진 이름은 `truncated` 에 남는다. */
export type SopScenarioStoredTurn = Partial<SopScenarioTurnResult> & {
  truncated?: string[];
};

export interface SopScenarioPlayInput {
  definition: SopScenarioDefinition;
  version: SopBookVersion;
  workspaceId: string;
  limits: Partial<SopRunnerLimits>;
  signal: AbortSignal;
}

export interface SopScenarioPlayPorts {
  /** 시나리오마다 새로 만든 모델 포트 */
  llm: SopLlmPort;
  embedding: SopEmbeddingPort;
}

export interface SopScenarioPlayHooks {
  /** 턴이 끝나거나 멈출 때마다 부른다. 여기서 던진 에러는 그대로 밖으로 나간다. */
  onTurn(turn: SopScenarioTurnResult): Promise<void>;
  /** 모델 호출이 끝날 때마다 부른다. 끊긴 턴에서 쓴 토큰도 여기로 온다. */
  onUsage(usage: SopScenarioUsage): void;
}

export interface SopScenarioPlayResult {
  status: 'passed' | 'failed' | 'unjudged';
  stopReason: SopScenarioStopReason | null;
  /** `internal_error` 로 멈췄을 때의 에러. 로그에만 쓴다. */
  error?: unknown;
}

/**
 * 시나리오 하나를 새 상태에서 돌린다.
 *
 * @throws 신호가 끊기면 `SopTurnAbortedError`. 그 앞에 끝난 턴은 이미 `onTurn` 으로 넘겼다.
 */
export async function playSopScenario(
  input: SopScenarioPlayInput,
  ports: SopScenarioPlayPorts,
  hooks: SopScenarioPlayHooks,
): Promise<SopScenarioPlayResult> {
  const { definition, version, signal } = input;
  const tools = new SopScenarioTools(version.book, definition.tools);
  const usage: SopScenarioUsage = { input: 0, output: 0 };
  const runnerPorts = buildPorts(input, ports, tools, (used) => {
    usage.input += used.input;
    usage.output += used.output;
    hooks.onUsage(used);
  });
  const ctx = turnContext(input);

  let state = createInitialSopRunnerState();
  let judged = false;
  let failed = false;
  for (const turn of definition.turns) {
    if (signal.aborted) throw new SopTurnAbortedError();
    const before = { ...usage };
    const played = await playTurn(turn, state, ctx, runnerPorts, version);
    await hooks.onTurn({
      ...played.result,
      toolCalls: tools.takeCalls(),
      usage: {
        input: usage.input - before.input,
        output: usage.output - before.output,
      },
    });
    if (played.next === null) {
      return {
        status: 'failed',
        stopReason: played.result.stop!.reason,
        ...(played.error === undefined ? {} : { error: played.error }),
      };
    }
    judged ||= played.result.judged;
    failed ||= played.result.failures.length > 0;
    state = played.next;
  }
  if (failed) return { status: 'failed', stopReason: null };
  return { status: judged ? 'passed' : 'unjudged', stopReason: null };
}

/**
 * 저장할 모양으로 바꾼다. 추적 이벤트와 같은 함수로 자격 증명을 가리고 길이를 줄인다. 줄인 자리는 `truncated` 에 남는다.
 * 견주는 일은 이 앞에서 끝난다.
 *
 * 저장하지 못하는 글자는 가리기 전에 고친다. NUL 이 끼어 끊긴 자격 증명은 가림 패턴에 걸리지 않는다.
 */
export function toStoredSopScenarioTurn(
  turn: SopScenarioTurnResult,
): SopScenarioStoredTurn {
  const storable = toStorableJson(turn) as SopScenarioTurnResult;
  return sanitizeSopTraceData({
    ...storable,
    failures: redactSopScenarioFailures(storable.failures),
  });
}

interface PlayedTurn {
  result: Omit<SopScenarioTurnResult, 'toolCalls' | 'usage'>;
  /** 다음 턴에 넘길 상태. 여기서 멈추면 null */
  next: SopRunnerState | null;
  error?: unknown;
}

async function playTurn(
  turn: SopScenarioTurn,
  state: SopRunnerState,
  ctx: SopTurnContext,
  ports: SopRunnerPorts,
  version: SopBookVersion,
): Promise<PlayedTurn> {
  const stopped = (
    stop: SopScenarioStop,
    extra: { failures?: SopGoldenFailure[]; error?: unknown } = {},
  ): PlayedTurn => ({
    result: {
      input: turn.input,
      reply: null,
      actual: null,
      judged: false,
      failures: extra.failures ?? [],
      stop,
    },
    next: null,
    ...(extra.error === undefined ? {} : { error: extra.error }),
  });

  const input = turnInput(turn.input, state);
  if (!input.ok) {
    return stopped(
      { reason: 'decision_target_missing' },
      { failures: [input.failure] },
    );
  }

  let result: SopTurnResult;
  try {
    result = await runTurn(state, input.input, ctx, ports);
  } catch (err) {
    // 끊긴 신호 때문에 다른 에러가 먼저 올라올 수 있다. 신호가 끊겼으면 그 에러는 시나리오의 실패가 아니다.
    if (err instanceof SopTurnAbortedError || ctx.signal?.aborted) {
      throw new SopTurnAbortedError();
    }
    if (err instanceof SopScenarioStopError) return stopped(stopOf(err));
    return stopped({ reason: 'internal_error' }, { error: err });
  }
  if (result.error !== null) {
    return stopped({ reason: 'model_error', errorKind: result.error.kind });
  }

  // 기대를 적지 않은 턴도 확인 없이 상태를 바꿨는지는 본다.
  const expect = comparableSopScenarioExpect(turn.expect);
  const { failures } = checkSopGoldenTurn(expect, {
    state: result.state,
    trace: result.trace,
    book: version.book,
  });
  return {
    result: {
      input: turn.input,
      reply: replyView(result.reply),
      actual: actualOf(result),
      judged: hasSopScenarioExpectation(turn.expect),
      failures: withoutBlankCases(failures, expect),
      stop: null,
    },
    next: result.state,
  };
}

/** 중간의 빈 요청 건은 뒤 요청 건의 차례만 맞춘다. 그 자리에 요청 건이 없다는 실패는 뺀다. */
function withoutBlankCases(
  failures: SopGoldenFailure[],
  { cases = [] }: SopScenarioExpect,
): SopGoldenFailure[] {
  const blank = new Set(
    cases.flatMap((item, index) =>
      isBlankCase(item) ? [`cases[${index}]`] : [],
    ),
  );
  return failures.filter(({ path }) => !blank.has(path));
}

function stopOf(err: SopScenarioStopError): SopScenarioStop {
  return {
    reason: err.reason,
    contractId: err.contractId,
    ...(err.field === null ? {} : { field: err.field }),
    ...(err.problem === null ? {} : { problem: err.problem }),
  };
}

/** 시나리오의 턴을 runner 입력으로 바꾼다. 답할 카드나 선택지가 화면에 없으면 실패다. */
function turnInput(
  input: SopScenarioTurnInput,
  state: SopRunnerState,
):
  { ok: true; input: SopTurnInput } | { ok: false; failure: SopGoldenFailure } {
  if (input.kind === 'message') return { ok: true, input };
  const { kind: decision, concept, ...rest } = input;
  const converted = sopDecisionInput(
    { ...rest, decision, concept: concept ?? null },
    state.cases,
  );
  if (!converted.ok || input.kind !== 'choose') return converted;
  // 고객은 보여 준 선택지만 누를 수 있다.
  const options = converted.target.pendingChoice?.options ?? [];
  if (options.includes(input.procedureId)) return converted;
  return {
    ok: false,
    failure: {
      path: 'decision.option',
      expected: input.procedureId,
      actual: options,
    },
  };
}

function actualOf({ state, trace, outcome }: SopTurnResult): SopScenarioActual {
  return {
    turnEnd: outcome,
    conceptNone: conceptWasNone(trace),
    stateChanges: ofType(trace, 'tool_call')
      .filter((event) => isSopStateChangeCall(event.data))
      .map((event) => String(event.data.contractId)),
    cases: state.cases.map((item) => ({
      concept: item.concept === NONE_CONCEPT_ID ? null : item.concept,
      procedure: judgedProcedure(item),
      status: item.status,
      asks: (item.asking?.needs ?? []).map(({ need }) => need),
      options: item.pendingChoice?.options ?? [],
      collected: rawValues(item.values),
      handoff: item.handoff?.reason ?? null,
      pendingAction: item.pendingAction
        ? { toolContractId: item.pendingAction.toolContractId }
        : null,
    })),
  };
}

function replyView({ text, cards, choices }: SopReply): SopScenarioReply {
  return {
    text,
    cards: cards.map((card) => ({
      procedureId: card.procedureId,
      procedureLabel: card.procedureLabel,
      toolContractId: card.toolContractId,
      summary: card.summary,
      lines: card.lines,
    })),
    choices: choices.map(({ options }) => ({ options })),
  };
}

function turnContext(input: SopScenarioPlayInput): SopTurnContext {
  const { verified, userId } = input.definition.customer;
  // 실행 식별자는 추적 이벤트에만 쓰인다. 시나리오는 추적을 남기지 않고 사용량 귀속은 `meteredLlm` 이 비운다.
  return {
    nodeId: '',
    nodeExecutionId: '',
    workflowId: '',
    executionId: '',
    workspaceId: input.workspaceId,
    dryRun: false,
    principal:
      verified && userId !== undefined ? { userId, source: null } : null,
    connections: {},
    workflows: {},
    recursionDepth: 0,
    knowledgeBase: null,
    limits: input.limits,
    signal: input.signal,
  };
}

function buildPorts(
  { definition, version }: SopScenarioPlayInput,
  ports: SopScenarioPlayPorts,
  tools: SopScenarioTools,
  onUsage: SopScenarioPlayHooks['onUsage'],
): SopRunnerPorts {
  const now = Date.parse(definition.now);
  return {
    llm: meteredLlm(ports.llm, onUsage),
    tools,
    book: {
      latest: () => Promise.resolve(version),
      // 대화 도중에 버전이 바뀌지 않아 옛 버전을 찾을 일이 없다.
      byVersion: () => Promise.resolve(null),
    },
    embedding: ports.embedding,
    // 조건은 기준 시각으로 평가하고 걸린 시간은 실제 시계로 잰다.
    clock: { now: () => new Date(now), monotonicMs: () => performance.now() },
  };
}

/** 모델 호출의 실행 귀속을 비우고 토큰을 센다. */
function meteredLlm(
  llm: SopLlmPort,
  onUsage: SopScenarioPlayHooks['onUsage'],
): SopLlmPort {
  const count = (meta: SopLlmCallMeta | null) => {
    if (!meta?.usage) return;
    onUsage({ input: meta.usage.input ?? 0, output: meta.usage.output ?? 0 });
  };
  const metered =
    <Req, Res>(
      ask: (request: Req, scope: SopLlmScope) => Promise<SopLlmResponse<Res>>,
    ) =>
    async (request: Req, scope: SopLlmScope): Promise<SopLlmResponse<Res>> => {
      try {
        const response = await ask(request, {
          ...scope,
          workflowId: null,
          executionId: null,
          nodeId: null,
          nodeExecutionId: null,
        });
        count(response.meta);
        return response;
      } catch (err) {
        if (err instanceof SopLlmProviderError) count(err.meta);
        throw err;
      }
    };
  return {
    classify: metered((request, scope) => llm.classify(request, scope)),
    extract: metered((request, scope) => llm.extract(request, scope)),
    judge: metered((request, scope) => llm.judge(request, scope)),
    compose: metered((request, scope) => llm.compose(request, scope)),
  };
}
