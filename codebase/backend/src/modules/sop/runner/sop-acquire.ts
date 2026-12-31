/**
 * 4단계 값 획득. 필요 값을 획득 순서대로 채우고 출처 태그를 붙여 스키마를 검증한다.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「값 획득 (4단계)」 「함께 묻기」 「답할 수 없는 값」 「근거 확인」,
 * `CLE-SOP-TURN-VALID-CHECK` 「되묻기 한도」, `CLE-SOP-TURN-VALID-ACCESS` 「참조값 확인」, `CLE-SOP-TURN-CASE` 「되묻기 직전에 조건을 판정한다」.
 */
import { isDeepStrictEqual } from 'node:util';
import {
  checkNeedSchema,
  type CompiledProcedure,
  composeSourceValueName,
  isInternalField,
  PRINCIPAL_USER_ID_PARAM,
  type ProcedureBookAcquireStep,
  type ProcedureBookNeed,
  type ProcedureBookTool,
  stepsBeforeAsk,
} from '../book';
import { conditionReadsAny, evaluateSopCondition } from './sop-condition';
import { toJsonValue } from './sop-runner-state';
import {
  type SopCaseTurnState,
  SopHandoffSignal,
  type SopRuntimeToolResult,
  type SopTurnRuntime,
} from './sop-turn-runtime';
import type { SopToolFailure } from './sop-runner.ports';
import type {
  SopAskingNeed,
  SopCallArg,
  SopCase,
  SopCaseValue,
  SopShownCaseValue,
} from './sop-runner.types';
import {
  namedCaseValue,
  namedRow,
  namedToolValue,
  nameOfValue,
} from './sop-value-names';
import {
  acceptsSource,
  callArg,
  hasValue,
  isComposedText,
  isDerivableFromSpan,
  rawValue,
  readResponsePath,
} from './sop-values';

export type SopAcquireResult =
  | { kind: 'filled' }
  | { kind: 'asking'; needs: SopAskingNeed[] }
  | { kind: 'missing'; need: string }
  /** 물을 값이 남았지만 조건이 거짓이라 묻지 않았다. `referenced` 는 조건이 참조한 값이다. */
  | { kind: 'condition_false'; referenced: Record<string, unknown> };

/** 값 획득이 읽는 고객 메시지 하나 */
export interface SopAcquireMessage {
  text: string;
  /** 지난 턴에 요청 건을 연 메시지다. 없으면 이 턴의 메시지다. */
  from?: 'origin';
  /**
   * 이 메시지로는 목록에서 고르지 않는다. 메시지 하나가 여러 요청 건을 열었으면 목록 고르기가 다른 요청의 항목을 고를 수
   * 있다(초점을 넘기지 않는다).
   */
  skipListPick?: boolean;
}

export interface SopAcquireOptions {
  /**
   * 추출 · 분류 · 목록 고르기가 읽는 고객 메시지. 단계마다 앞의 것부터 읽고 값을 얻으면 멈춘다. 비면 그 단계는 값을 내지
   * 못한다.
   */
  messages: readonly SopAcquireMessage[];
  /** 이 이름만 채운다(묻기 전에 조건 풀기). 없으면 절차의 모든 필요 값이다. */
  only?: readonly string[];
  /** 값을 받지 못하면 되묻는가 */
  allowAsk: boolean;
  /** 되묻기 직전에 판정할 절차의 조건. 거짓이면 묻지 않는다. 없으면 판정하지 않는다. */
  condition?: CompiledProcedure['condition'];
}

/**
 * 값 획득 한 번(`acquireNeeds` 호출 하나)의 설정과, 그 안에서 성공한 조회와 목록 고르기 판단, 부른 추출과 분류. 고객이
 * 아직 고르지 않은 목록 값은 비어 있어서 다음 바퀴에 같은 조회와 판단을 다시 하게 되고, 여러 값이 한 조회의 다른 경로를
 * 읽기도 한다. 입력이 같으면 앞의 결과를 쓴다.
 *
 * 값 획득이 끝나면 버린다. 같은 턴에 다시 획득할 때는 그 사이 쓰기 action 이 실행돼 목록이 바뀌었을 수 있다.
 */
interface AcquireRun extends SopAcquireOptions {
  reads: {
    contractId: string;
    args: Record<string, unknown>;
    result: SopRuntimeToolResult;
  }[];
  picks: {
    contractId: string | undefined;
    message: SopAcquireMessage;
    rows: unknown[];
    index: number | null;
  }[];
  /** 부른 추출과 분류. {@link markLearned} 이 남긴다. */
  learned: Set<string>;
  /** 부른 목록 조회 단계마다 마지막 결과. {@link isUnanswerable} 이 읽는다. */
  listed: Map<ReadStep, ListOutcome>;
}

/**
 * 목록 조회 단계의 결과. 고를 행이 있었는가와, 실행기가 `not_found` · `invalid_input` 으로 거절했으면 그 분류와 코드다.
 * 넘김 결과에는 실패의 `errorClass` 와 `code` 만 싣는다. 나머지 필드로는 없는 대상과 남의 대상이 갈릴 수 있다.
 */
interface ListOutcome {
  hasRows: boolean;
  failure?: Pick<SopToolFailure, 'errorClass' | 'code'>;
}

/** 단계 하나가 낸 것. 값이거나, 조회가 가져온 목록(되묻기에 목록 카드로 붙인다)이다. */
type StepOutcome = { value: SopCaseValue } | { offered: unknown[] } | null;

type ReadStep = Exclude<ProcedureBookAcquireStep, string>;

/**
 * 목록의 한 행에서 `pick` 으로 읽은 값. 내부용 필드에서 읽었으면 `internal` 이고, `row` 는 그 행에서 내부용
 * 필드를 뺀 행이다(확인 카드에 값 대신 보인다).
 */
interface PickedValue {
  value: unknown;
  internal: boolean;
  row?: Record<string, unknown>;
}

/** 필요 값이 채워졌는가. 값이 있고 그 필요 값이 받는 출처여야 한다. */
export function isNeedFilled(
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
): boolean {
  const current = item.values[name];
  return hasValue(current) && acceptsSource(need, current.source);
}

/**
 * 필요 값을 채운다. 단계는 왼쪽부터 시도해 처음 값을 낸 단계를 쓰고, 새로 채워지는 값이 없을 때까지 반복한다.
 * 그 뒤에도 못 채운 필수 값이 있으면 그 가운데 획득 순서에 `ask` 가 있는 값을 모두 한 턴에 함께 묻는다. 순서는
 * 필요 값 순서다. 답할 수 없는 값({@link isUnanswerable})은 묻지 않는다. 되물을 값이 하나도 없으면 `validation_failed`
 * 로 넘긴다. `condition` 을 주면 묻거나 넘기기 전에 그 조건을 판정하고, 거짓이면 묻지 않고 `condition_false` 를 돌려준다.
 */
export async function acquireNeeds(
  rt: SopTurnRuntime,
  item: SopCase,
  needs: Record<string, ProcedureBookNeed>,
  options: SopAcquireOptions,
): Promise<SopAcquireResult> {
  const names = (options.only ?? Object.keys(needs)).filter(
    (name) => needs[name] !== undefined,
  );
  const run: AcquireRun = {
    ...options,
    reads: [],
    picks: [],
    learned: new Set(),
    listed: new Map(),
  };
  const offeredBy = new Map<string, unknown[]>();
  const listPicked = await pickFromOfferedList(rt, item, needs, run);
  let progress = listPicked;
  let firstPass = true;
  while (progress || firstPass) {
    progress = false;
    firstPass = false;
    for (const name of names) {
      const need = needs[name];
      if (isNeedFilled(item, name, need)) continue;
      for (const step of need.acquire) {
        if (step === 'ask') break;
        const outcome = await runStep(rt, item, name, need, step, run);
        if (outcome === null) continue;
        if ('offered' in outcome) {
          offeredBy.set(name, outcome.offered);
          continue;
        }
        item.values[name] = outcome.value;
        progress = true;
        break;
      }
    }
  }
  const unfilled = names.filter(
    (name) => needs[name].required && !isNeedFilled(item, name, needs[name]),
  );
  if (unfilled.length === 0) {
    item.asking = null;
    return { kind: 'filled' };
  }
  if (!options.allowAsk) return { kind: 'missing', need: unfilled[0] };
  const referenced = falseBeforeAsking(rt, item, options.condition, unfilled);
  if (referenced !== null) {
    item.asking = null;
    return { kind: 'condition_false', referenced };
  }
  // 못 채운 필수 값 가운데 획득 순서에 `ask` 가 있는 값만 묻는다. 조회 등으로만 얻는 값은 묻지 않고 건너뛴다.
  // 고객 답으로 묻는 값이 채워지면 그 값이 조회 입력이 되어 다음 턴에 채워진다.
  // 되물을 값이 하나도 없을 때만 막힌 것이다.
  const unanswerable = unfilled.filter((name) =>
    isUnanswerable(item, needs[name], run),
  );
  const askable = unfilled.filter(
    (name) =>
      needs[name].acquire.includes('ask') && !unanswerable.includes(name),
  );
  if (askable.length === 0) {
    throw new SopHandoffSignal(
      'validation_failed',
      item.id,
      blockedDetail(needs, unfilled, unanswerable, run),
    );
  }
  return askFor(
    rt,
    item,
    askable.map((name) => {
      const offered = offeredBy.get(name);
      return { need: name, ...(offered ? { offered } : {}) };
    }),
  );
}

/**
 * 고객이 무엇을 적어도 채워지지 않는 값인가. `ask` 앞에 고객의 말을 읽는 단계가 없고, 이번 값 획득에서 부른 목록 조회에
 * 고를 행이 없었으면 참이다. 실행기가 `not_found` · `invalid_input` 으로 거절한 조회에도 고를 행이 없다. `ask` 뒤의 단계는
 * 실행하지 않으므로 보지 않는다.
 *
 * `ask` 앞에 입력이 빈 조회 단계가 있으면 거짓이다. 그 입력을 받으면 다시 조회할 수 있다. 실행기가 거절해 버린 입력도
 * 빈 것으로 본다.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「답할 수 없는 값」.
 */
function isUnanswerable(
  item: SopCase,
  need: ProcedureBookNeed,
  run: AcquireRun,
): boolean {
  if (!need.acquire.includes('ask')) return false;
  const before = stepsBeforeAsk(need);
  if (before.includes('extract') || before.includes('classify')) return false;
  const reads = before.filter(isReadStep);
  const listed = reads.flatMap((step) => run.listed.get(step) ?? []);
  return (
    listed.length > 0 &&
    !listed.some(({ hasRows }) => hasRows) &&
    !reads.some((step) => waitsForInput(item, step))
  );
}

/** 되물을 값이 없어 넘길 때 넘김 결과에 싣는 상세. 답할 수 없는 값이 있으면 그 가운데 첫 값을 이유로 남긴다. */
function blockedDetail(
  needs: Record<string, ProcedureBookNeed>,
  unfilled: string[],
  unanswerable: string[],
  run: AcquireRun,
): Record<string, unknown> {
  if (unanswerable.length === 0) {
    return { need: unfilled[0], reason: 'no_ask_step' };
  }
  const [need] = unanswerable;
  return { need, reason: 'unanswerable', ...listFailure(needs[need], run) };
}

/** 답할 수 없게 만든 목록 조회의 실패. 실패가 여럿이면 앞 단계의 것이다. 목록이 비었을 뿐이면 undefined 다. */
function listFailure(
  need: ProcedureBookNeed,
  run: AcquireRun,
): ListOutcome['failure'] {
  return stepsBeforeAsk(need)
    .filter(isReadStep)
    .map((step) => run.listed.get(step)?.failure)
    .find((failure) => failure !== undefined);
}

function isReadStep(step: ProcedureBookAcquireStep): step is ReadStep {
  return typeof step !== 'string';
}

/** 조회 단계의 입력으로 쓰는 필요 값 가운데 빈 것이 있는가 */
function waitsForInput(item: SopCase, step: ReadStep): boolean {
  return Object.values(step.params ?? {}).some(
    (ref) => ref !== PRINCIPAL_USER_ID_PARAM && !hasValue(item.values[ref]),
  );
}

/**
 * 되묻기 직전의 조건 판정. 남은 값을 받아도 거짓이면 조건이 참조한 값을, 아니면 null 을 돌려준다. 조건이 아직 받지
 * 못한 값을 읽으면 결과를 정하지 않는다. 그 값을 받아야 판정할 수 있다.
 */
function falseBeforeAsking(
  rt: SopTurnRuntime,
  item: SopCase,
  condition: SopAcquireOptions['condition'],
  unfilled: readonly string[],
): Record<string, unknown> | null {
  if (condition === undefined || conditionReadsAny(condition, unfilled)) {
    return null;
  }
  const result = evaluateSopCondition(condition, rt.conditionInput(item));
  return result.verdict === 'false' ? result.referenced : null;
}

/**
 * 값을 함께 되묻는다. 되묻기 수는 값마다 세고 처음 묻기도 센다. 한 값이라도 되묻기 한도만큼 물었으면 또 묻지
 * 않고 수를 바꾸지 않은 채 `validation_failed` 로 넘긴다. 한 턴에 이미 물은 값은 다시 세지 않는다.
 */
function askFor(
  rt: SopTurnRuntime,
  item: SopCase,
  asking: SopAskingNeed[],
): SopAcquireResult {
  const counted = planReasks(rt, item, asking);
  commitAsking(rt, item, asking, counted);
  return { kind: 'asking', needs: asking };
}

/**
 * 값마다 새 되묻기 수를 계산한다. 수는 그 값을 물은 횟수다. 처음 묻기도 세고 실행기 `not_found` ·
 * `invalid_input` 으로 버린 뒤 묻는 것도 같게 센다. 상태는 바꾸지 않는다. 한도에 닿은 값이 있으면 추적을 남기고
 * 던지므로, 던진 턴에는 어느 값의 수도 늘지 않는다("한도에 닿으면 수를 바꾸지 않는다"는 불변식).
 *
 * 옛 체크포인트의 수(처음 묻기를 빼고 센 값)는 바꾸지 않고 그대로 읽는다. 그 값은 옛 규칙과 같은 때에 넘긴다.
 * 근거: NERV `CLE-SOP-TURN-VALID-CHECK` 「되묻기 한도」.
 */
function planReasks(
  rt: SopTurnRuntime,
  item: SopCase,
  asking: SopAskingNeed[],
): Map<string, number> {
  const turn = rt.caseTurn(item.id);
  const counted = new Map<string, number>();
  for (const { need: name } of asking) {
    if (turn.asked.has(name)) continue;
    const count = item.counters.reasks[name] ?? 0;
    if (count >= rt.limits.maxReasks) {
      rt.trace.emit('limit', item.id, {
        counter: 'reasks',
        value: count,
        limit: rt.limits.maxReasks,
      });
      throw new SopHandoffSignal('validation_failed', item.id, {
        need: name,
        reasks: count,
      });
    }
    counted.set(name, count + 1);
  }
  return counted;
}

/** 계산한 수를 상태에 넣고, 되묻는 값마다 추적 이벤트를 남긴다. */
function commitAsking(
  rt: SopTurnRuntime,
  item: SopCase,
  asking: SopAskingNeed[],
  counted: Map<string, number>,
): void {
  const turn = rt.caseTurn(item.id);
  for (const [name, count] of counted) {
    item.counters.reasks[name] = count;
    turn.asked.add(name);
  }
  item.asking = { needs: asking };
  for (const { need: name, offered } of asking) {
    rt.trace.emit('acquire', item.id, {
      field: name,
      resolver: 'ask',
      ok: false,
      reason: 'asked',
      offered,
    });
  }
}

/** 되묻기에 목록을 붙인 값마다 고객 메시지로 그 목록에서 먼저 고른다. 하나라도 채웠으면 참이다. */
async function pickFromOfferedList(
  rt: SopTurnRuntime,
  item: SopCase,
  needs: Record<string, ProcedureBookNeed>,
  run: AcquireRun,
): Promise<boolean> {
  if (!item.asking || run.messages.length === 0) return false;
  let picked = false;
  for (const { need: name, offered } of item.asking.needs) {
    const need = needs[name];
    if (!offered || !need || isNeedFilled(item, name, need)) continue;
    const step = need.acquire.find(
      (candidate): candidate is ReadStep =>
        typeof candidate !== 'string' && candidate.select === true,
    );
    if (!step) continue;
    const index = await listPick(rt, item, rt.tool(step.api), offered, run);
    if (index === null) continue;
    const value = await pickFromShownRow(
      rt,
      item,
      name,
      step,
      offered,
      index,
      run,
    );
    if (value === undefined) continue;
    if (accept(rt, item, name, need, 'api', apiValue(value))) picked = true;
  }
  return picked;
}

/**
 * 지난 턴에 보여 준 목록의 `index` 자리 행에서 `pick` 값을 읽는다. 보여 준 행에는 내부용 필드가 없다. 그래서
 * 내부용 필드를 `pick` 하면 같은 조회를 같은 입력으로 다시 불러, 그 행과 보이는 필드가 같은 원본 행에서 읽는다.
 * 원본 행은 요청 건 상태에 두지 않는다(되묻기 상태는 응답 재료 · 고객 화면으로 나간다).
 * 그 행을 찾지 못하면 고르지 않는다. 그러면 획득 순서의 조회 단계가 새 목록으로 다시 고르거나 묻는다.
 */
async function pickFromShownRow(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  step: ReadStep,
  offered: unknown[],
  index: number,
  run: AcquireRun,
): Promise<PickedValue | undefined> {
  const tool = rt.tool(step.api);
  if (!tool || !isInternalField(tool.rows, step.pick ?? '')) {
    return pickRowValue(tool, offered[index], step.pick);
  }
  const called = await callReadStep(rt, item, name, step, run);
  if (called === null) return undefined;
  const row = Array.isArray(called.read)
    ? matchShownRow(called.tool, called.read, offered[index], index)
    : undefined;
  if (row === undefined) {
    traceAcquire(rt, item, name, 'api', false, 'offered_row_missing');
    return undefined;
  }
  return pickRowValue(called.tool, row, step.pick, offered[index]);
}

/**
 * 다시 부른 조회의 행 가운데 보여 준 행과 보이는 필드가 같은 원본 행. 같은 자리의 행이 같으면 그 행이고, 아니면
 * 같은 행이 하나뿐일 때만 그 행이다. 비교는 체크포인트에 저장했던 꼴(JSON 값)로 하고 키 순서는 보지 않는다.
 */
function matchShownRow(
  tool: ProcedureBookTool,
  rows: unknown[],
  shown: unknown,
  index: number,
): unknown {
  const target = toJsonValue(shown);
  const same = (row: unknown) =>
    isDeepStrictEqual(toJsonValue(visibleRow(tool, row)), target);
  if (index < rows.length && same(rows[index])) return rows[index];
  const matches = rows.filter(same);
  return matches.length === 1 ? matches[0] : undefined;
}

async function runStep(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  step: ProcedureBookAcquireStep,
  run: AcquireRun,
): Promise<StepOutcome> {
  const turn = rt.caseTurn(item.id);
  if (typeof step !== 'string') return apiStep(rt, item, name, need, step, run);
  switch (step) {
    case 'previous-output': {
      const current = item.values[name];
      if (current?.source !== 'previous-output' || !hasValue(current)) {
        return null;
      }
      return acceptOutcome(rt, item, name, need, step, { ...current });
    }
    case 'extract':
    case 'classify': {
      if (turn.noRelearn.has(name)) return null;
      const learn = step === 'extract' ? extractStep : classifyStep;
      for (const message of run.messages) {
        if (message.from && item.origin.discarded?.includes(name)) continue;
        if (!markLearned(run, step, name, message)) continue;
        const learned = await learn(rt, item, name, need, message);
        if (learned !== null) return learned;
      }
      return null;
    }
    case 'compose':
      if (turn.noRecompose.has(name)) return null;
      return composeStep(rt, item, name, need);
    case 'default':
      if (need.default === undefined || isRejectedDefault(turn, name, need)) {
        return null;
      }
      return acceptOutcome(rt, item, name, need, step, {
        value: need.default,
        source: 'default',
        ...(rt.readsInternalField(name) ? { internal: true } : {}),
      });
    default:
      return null;
  }
}

/**
 * 이 값 획득에서 그 필요 값을 이 메시지로 처음 추출하거나 분류하는가. 처음이면 불렀다고 남긴다. 추출과 분류가 읽는 대화
 * 기록 · 필드 규격 · 초점은 값 획득 한 번 안에서 바뀌지 않아서, 값을 내지 못한 단계를 다음 바퀴에 같은 메시지로 다시 불러도
 * 입력이 같다.
 */
function markLearned(
  run: AcquireRun,
  step: 'extract' | 'classify',
  name: string,
  message: SopAcquireMessage,
): boolean {
  const key = `${step}\u0000${name}\u0000${run.messages.indexOf(message)}`;
  if (run.learned.has(key)) return false;
  run.learned.add(key);
  return true;
}

/**
 * 실행기가 이 턴에 거절해 버린 값과 기본값이 같은가. 버린 값은 스키마 계층이 바꾼 값이라 기본값도 같은 모양으로 바꿔
 * 견준다.
 */
function isRejectedDefault(
  turn: SopCaseTurnState,
  name: string,
  need: ProcedureBookNeed,
): boolean {
  const checked = checkNeedSchema(need, need.default);
  return (
    checked.ok &&
    turn.unconfirmed.some(
      (rejected) =>
        rejected.name === name &&
        isDeepStrictEqual(rawValue(rejected), checked.value),
    )
  );
}

/** 고객 메시지에서 읽은 값과 근거 구간. `grounded` 는 값을 그 구간에서 얻을 수 있는지다. */
interface ExtractedValue {
  value: unknown;
  span: { start: number; end: number } | null;
  grounded: boolean;
}

async function extractValue(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  utterance: string,
): Promise<ExtractedValue | null> {
  const result = await rt.extract(
    {
      utterance,
      history: rt.history,
      fields: [
        {
          name,
          type: need.type,
          ...(need.description ? { description: need.description } : {}),
        },
      ],
      focus: rt.focus(item),
    },
    item.id,
  );
  const got = result.values[name];
  if (!got || got.value === null || got.value === undefined) return null;
  const span = evidenceSpan(utterance, got.evidence);
  // 고객은 코드가 아니라 이름으로 말한다. 값이나 이름 가운데 하나가 근거 구간에 있으면 된다.
  const grounded =
    span !== null &&
    [got.value, nameOfValue(need.type, got.value)].some((value) =>
      isDerivableFromSpan(value, utterance, span.start, span.end),
    );
  return { value: got.value, span, grounded };
}

/**
 * 고객이 이 메시지에서 말한 식별자. 근거가 없거나 규격에 맞지 않으면 말하지 않은 것으로 본다. 메시지를 어느 요청 건으로
 * 보낼지 정할 때 쓰므로 `item` 의 값은 바꾸지 않는다. `item` 은 추출에 넣을 초점과 추적의 요청 건이다.
 */
export async function readStatedIdentifier(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  utterance: string,
): Promise<string | null> {
  const got = await extractValue(rt, item, name, need, utterance);
  if (!got?.grounded) return null;
  const checked = checkNeedSchema(need, got.value);
  return checked.ok ? String(checked.value) : null;
}

async function extractStep(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  message: SopAcquireMessage,
): Promise<StepOutcome> {
  const got = await extractValue(rt, item, name, need, message.text);
  if (!got) {
    traceAcquire(rt, item, name, 'extract', false, 'not_in_utterance');
    return null;
  }
  const { span } = got;
  return acceptOutcome(rt, item, name, need, 'extract', {
    value: got.value,
    source: got.grounded ? 'user' : 'llm-composed',
    evidence: span
      ? {
          start: span.start,
          end: span.end,
          ...(message.from ? { from: message.from } : {}),
        }
      : null,
  });
}

function evidenceSpan(
  utterance: string,
  evidence: [number, number] | null,
): { start: number; end: number } | null {
  if (!evidence) return null;
  const [start, end] = evidence;
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end <= start ||
    end > utterance.length
  ) {
    return null;
  }
  return { start, end };
}

async function classifyStep(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  message: SopAcquireMessage,
): Promise<StepOutcome> {
  const values = need.type.values ?? [];
  if (need.type.kind !== 'enum' || values.length === 0) return null;
  const result = await rt.classify(
    {
      purpose: 'need',
      utterance: message.text,
      history: rt.history,
      candidates: values.map((value) => ({
        id: value,
        label: String(nameOfValue(need.type, value)),
      })),
      multi: false,
      focus: rt.focus(item),
    },
    item.id,
  );
  if (result.primary === null || !values.includes(result.primary)) {
    traceAcquire(rt, item, name, 'classify', false, 'none');
    return null;
  }
  return acceptOutcome(rt, item, name, need, 'classify', {
    value: result.primary,
    source: 'user-classified',
  });
}

/**
 * 작성 단계. 작성 재료(`compose.from`)에는 LLM 에 싣는 요청 건 값만 넣는다. 값 이름이 있으면 이름을, 목록에서 고른
 * 내부용 값은 그 자리에 고른 행을 넣는다({@link namedCaseValue}). 항목은 `collected.` 를 떼고 값 이름으로 찾아 그 이름으로
 * 넣는다({@link composeSourceValueName}). 대화 기록은 `conversation` 이 없어도 넘기므로 그 항목은 재료에 넣지 않는다.
 */
async function composeStep(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  rewriteReason?: string,
): Promise<{ value: SopShownCaseValue } | null> {
  const maxLength = need.compose?.maxLength ?? 200;
  const from: Record<string, unknown> = {};
  for (const source of need.compose?.from ?? []) {
    const valueName = composeSourceValueName(source);
    if (
      valueName === null ||
      Object.hasOwn(from, valueName) ||
      !Object.hasOwn(item.values, valueName)
    ) {
      continue;
    }
    const value = namedCaseValue(rt, item, valueName);
    if (value !== undefined) from[valueName] = value;
  }
  const result = await rt.compose(
    {
      purpose: 'need_text',
      materials: {
        need: name,
        ...(need.description ? { description: need.description } : {}),
        from,
      },
      history: rt.history,
      lastCustomerMessage:
        rt.caseTurn(item.id).utterance ?? lastCustomerMessage(rt),
      maxLength,
      ...(rewriteReason ? { rewriteReason } : {}),
    },
    item.id,
  );
  const text = result.text.trim().slice(0, maxLength);
  if (text.length === 0) {
    traceAcquire(rt, item, name, 'compose', false, 'empty');
    return null;
  }
  return acceptOutcome(rt, item, name, need, 'compose', {
    value: text,
    source: 'llm-composed',
  });
}

/** 작성 글을 판정 이유와 함께 한 번 다시 쓴다. 의미 검증이 부른다. */
export async function rewriteComposed(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  reason: string,
): Promise<SopShownCaseValue | null> {
  const outcome = await composeStep(rt, item, name, need, reason);
  return outcome?.value ?? null;
}

/**
 * 조회 단계. 읽기 도구만 부르고 입력은 다른 필요 값이나 `$principal.userId` 다. 입력이 아직 없으면 값을 내지 못한
 * 단계로 보고, 반복 획득에서 입력이 채워지면 다시 부른다.
 */
async function apiStep(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  step: ReadStep,
  run: AcquireRun,
): Promise<StepOutcome> {
  const called = await callReadStep(rt, item, name, step, run);
  if (called === null) return null;
  const { tool, read } = called;
  if (step.select) {
    const hasRows = Array.isArray(read) && read.length > 0;
    run.listed.set(step, { hasRows });
    if (!hasRows) {
      traceAcquire(rt, item, name, 'api', false, 'empty_list');
      return null;
    }
    // 고객 화면 · LLM 후보에는 내부용 필드를 뺀 행만 싣는다. 고른 행의 값은 원본 행에서 읽는다.
    const offered = read.map((row) => visibleRow(tool, row));
    const index = await listPick(rt, item, tool, offered, run);
    const value =
      index === null
        ? undefined
        : pickRowValue(tool, read[index], step.pick, offered[index]);
    if (value === undefined) return { offered };
    return acceptOutcome(rt, item, name, need, 'api', apiValue(value));
  }
  if (read === undefined || read === null) {
    traceAcquire(rt, item, name, 'api', false, 'path_missing');
    return null;
  }
  const internal = isInternalField(tool.output, step.path ?? '');
  rt.recordToolResult(item.id, {
    contractId: tool.id,
    ok: true,
    outputs: internal
      ? {}
      : { [name]: namedToolValue(tool, step.path ?? '', read) },
  });
  return acceptOutcome(
    rt,
    item,
    name,
    need,
    'api',
    apiValue({ value: read, internal }),
  );
}

/**
 * 조회 단계의 읽기 계약을 부르고 응답에서 `path` 를 읽는다. 값을 내지 못한 단계면 null 이다. 실행기
 * `not_found` · `invalid_input` 이면 고객이 준 입력 값을 버리고, 그 밖의 실패는 `tool_failed` 로 넘긴다.
 */
async function callReadStep(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  step: ReadStep,
  run: AcquireRun,
): Promise<{ tool: ProcedureBookTool; read: unknown } | null> {
  const tool = rt.tool(step.api);
  if (!tool || tool.type !== 'read' || tool.returns === 'guides') {
    traceAcquire(rt, item, name, 'api', false, 'not_read_tool');
    return null;
  }
  const args = buildArgs(rt, item, step.params ?? {});
  if (!args.ok) {
    traceAcquire(rt, item, name, 'api', false, args.reason);
    return null;
  }
  const result = await readOnce(rt, item, tool.id, args.args, run);
  if (!result.ok) {
    if (
      result.errorClass === 'not_found' ||
      result.errorClass === 'invalid_input'
    ) {
      if (step.select) {
        const { errorClass, code } = result;
        run.listed.set(step, { hasRows: false, failure: { errorClass, code } });
      }
      discardInputs(rt, item, args.inputs);
      traceAcquire(rt, item, name, 'api', false, result.errorClass);
      return null;
    }
    throw new SopHandoffSignal('tool_failed', item.id, {
      contractId: tool.id,
      errorClass: result.errorClass,
      code: result.code,
      ...(result.sourceCode ? { sourceCode: result.sourceCode } : {}),
    });
  }
  verifyInputs(item, args.inputs);
  return { tool, read: readResponsePath(result.output, step.path ?? '') };
}

/**
 * 읽기 계약을 부른다. 이 값 획득에서 같은 계약을 같은 인자 값으로 불러 성공했으면 그 결과를 돌려준다. 인자의 출처는
 * 비교하지 않는다. 조회가 성공하면 고객이 준 입력의 출처가 `user` 에서 `api` 로 올라가서 값이 같아도 달라진다.
 *
 * 실패한 결과는 다시 쓰지 않는다. 실패하면 버릴 수 있는 입력을 버리므로 같은 인자로 다시 부르는 경우는 입력이 모두
 * 조회 · 앞 절차로 얻은 값이나 principal 일 때뿐이다. 이런 경우는 드물어서 줄일 호출이 거의 없고 달라지는 것은
 * 추적에 남는 호출 수뿐이다.
 */
async function readOnce(
  rt: SopTurnRuntime,
  item: SopCase,
  contractId: string,
  args: Extract<SopArgsResult, { ok: true }>['args'],
  run: AcquireRun,
): Promise<SopRuntimeToolResult> {
  const values = Object.fromEntries(
    Object.entries(args).map(([field, { value }]) => [field, value]),
  );
  const done = run.reads.find(
    (read) =>
      read.contractId === contractId && isDeepStrictEqual(read.args, values),
  );
  if (done) return done.result;
  const result = await rt.callTool({ caseId: item.id, contractId, args });
  if (result.ok) run.reads.push({ contractId, args: values, result });
  return result;
}

/**
 * 목록에서 고른다. 고른 행의 자리를 돌려주고, 고르지 못했거나 읽을 고객 메시지가 없으면 null 이다. 메시지를 앞의 것부터
 * 읽고 골랐으면 멈춘다. 이 값 획득에서 같은 목록을 같은 메시지로 이미 판단했으면 그 결과를 쓴다. 대화 기록은 값 획득 한 번
 * 안에서 바뀌지 않으므로 비교하지 않는다. 지난 턴에 보여 준 목록은 저장소가 키 순서를 바꿨을 수 있어 키 순서는 보지 않는다.
 *
 * 후보는 고객에게 보이는 행이고 값 이름이 있는 필드는 이름으로 바꿔 보인다. 초점을 넘기지 않는다(요청에 맞아 보이는
 * 항목을 추측하지 않게 한다).
 */
async function listPick(
  rt: SopTurnRuntime,
  item: SopCase,
  tool: ProcedureBookTool | undefined,
  offered: unknown[],
  run: AcquireRun,
): Promise<number | null> {
  // `map` 은 원본 배열의 생성자를 따라간다. jest 에서는 `structuredClone` 이 만든 배열의 생성자가 달라 비교가 어긋난다.
  const rows = Array.from(offered, (row) => toJsonValue(row));
  for (const message of run.messages) {
    if (message.skipListPick) continue;
    const done = run.picks.find(
      (pick) =>
        pick.contractId === tool?.id &&
        pick.message === message &&
        isDeepStrictEqual(pick.rows, rows),
    );
    const index = done
      ? done.index
      : await pickByMessage(rt, item, tool, offered, message);
    if (!done) run.picks.push({ contractId: tool?.id, message, rows, index });
    if (index !== null) return index;
  }
  return null;
}

/** 고객 메시지 하나로 목록에서 고른 행의 자리. 고르지 못했으면 null 이다. */
async function pickByMessage(
  rt: SopTurnRuntime,
  item: SopCase,
  tool: ProcedureBookTool | undefined,
  offered: unknown[],
  message: SopAcquireMessage,
): Promise<number | null> {
  const result = await rt.classify(
    {
      purpose: 'list_pick',
      utterance: message.text,
      history: rt.history,
      candidates: offered.map((row, index) => ({
        id: String(index),
        label: JSON.stringify(namedRow(tool, row)),
      })),
      multi: false,
    },
    item.id,
  );
  return pickedIndex(result.primary, offered.length);
}

/** 고른 후보 ID 를 행의 자리로 바꾼다. 없거나 목록 밖이면 null 이다. */
function pickedIndex(primary: string | null, length: number): number | null {
  if (primary === null) return null;
  const index = Number(primary);
  return Number.isInteger(index) && index >= 0 && index < length ? index : null;
}

/**
 * 목록의 한 행에서 `pick` 값을 읽는다. `pick` 이 내부용 행 필드면 원본 행에서 읽고 내부용 값으로 표시하며,
 * 고객에게 보여 준 그 행(`shown`, 내부용 필드를 뺀 행)을 값 이름으로 바꿔 고른 행으로 함께 낸다. 아니면 내부용 필드를 뺀 행에서
 * 읽는다(`pick` 이 비면 그 행 전체다). 값이 없으면 undefined 다.
 */
function pickRowValue(
  tool: ProcedureBookTool | undefined,
  row: unknown,
  pick: string | undefined,
  shown?: unknown,
): PickedValue | undefined {
  const path = pick ?? '';
  const internal = tool !== undefined && isInternalField(tool.rows, path);
  const source = internal || tool === undefined ? row : visibleRow(tool, row);
  const value = readResponsePath(source, path);
  if (value === undefined || value === null) return undefined;
  return internal && isPlainRow(shown)
    ? { value, internal, row: namedRow(tool, shown) as typeof shown }
    : { value, internal };
}

function apiValue({ value, internal, row }: PickedValue): SopCaseValue {
  return {
    value,
    source: 'api',
    readFromResponse: true,
    ...(internal ? { internal: true } : {}),
    ...(internal && row ? { pickedRow: row } : {}),
  };
}

function isPlainRow(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export type SopArgsResult =
  | {
      ok: true;
      args: Record<string, SopCallArg>;
      /** 입력으로 쓴 필요 값 이름 */
      inputs: string[];
    }
  | { ok: false; reason: 'no_principal' | 'waiting_input' };

/** 조회 · action · 결과 확인 조회의 `params` 를 값으로 바꾼다. 값은 필요 값 이름이거나 `$principal.userId` 다. */
export function buildArgs(
  rt: SopTurnRuntime,
  item: SopCase,
  params: Record<string, string>,
): SopArgsResult {
  const args: Record<string, SopCallArg> = {};
  const inputs: string[] = [];
  for (const [field, ref] of Object.entries(params)) {
    if (ref === PRINCIPAL_USER_ID_PARAM) {
      if (!rt.ctx.principal) return { ok: false, reason: 'no_principal' };
      args[field] = { value: rt.ctx.principal.userId, source: 'api' };
      continue;
    }
    const value = item.values[ref];
    if (!hasValue(value)) return { ok: false, reason: 'waiting_input' };
    args[field] = callArg(value);
    inputs.push(ref);
  }
  return { ok: true, args, inputs };
}

/**
 * 실행기가 `not_found` · `invalid_input` 을 돌려주면 조회나 앞 절차에서 얻지 않은 입력 값을 버린다. 대상이 없는 것과
 * 남의 것을 가리지 않는다. 버린 값 가운데 고객의 말에서 읽은 값은 응답 재료의 「확인하지 못한 값」으로만 넘기고 기본값과
 * 작성 글은 응답 재료에 넣지 않는다. 버린 값을 다시 묻는 것도 다른 묻기처럼 되묻기 수에 들어간다.
 *
 * 버린 값은 이 턴에 다시 만들지 않는다. 추출 · 분류 · 작성은 그 필요 값에 다시 쓰지 않고, 기본값은 버린 값과 같으면
 * 채우지 않는다. 다시 채우면 같은 값으로 같은 호출이 이어진다. 다음 턴부터 막는 범위는 {@link dropValue} 에 있다.
 */
export function discardInputs(
  rt: SopTurnRuntime,
  item: SopCase,
  inputs: readonly string[],
): void {
  const turn = rt.caseTurn(item.id);
  for (const name of inputs) {
    const value = item.values[name];
    // 내부용 값도 출처로 가른다. 도구 응답에서 읽은 것은 남기고 기본값으로 채운 것은 버린다.
    if (
      !value ||
      value.source === 'api' ||
      value.source === 'previous-output'
    ) {
      continue;
    }
    turn.unconfirmed.push({ name, ...value });
    if (isComposedText(value)) turn.noRecompose.add(name);
    dropValue(rt, item, name);
  }
}

/**
 * 필요 값을 버린다. 이 턴에는 다시 추출하거나 분류하지 않고, 다음 턴부터도 지난 턴에 요청 건을 연 메시지로는 다시
 * 추출하거나 분류하지 않는다. 그 메시지는 바뀌지 않아 다시 읽으면 버린 값이 또 나온다.
 *
 * 목록 고르기는 막지 않는다. 고른 값은 조회가 준 행에서 읽어 출처가 `api` 이고, 이 출처의 값은 버리지 않으므로 같은 값을
 * 되풀이해 고르고 버리는 일이 없다.
 */
export function dropValue(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
): void {
  delete item.values[name];
  rt.caseTurn(item.id).noRelearn.add(name);
  stopReadingFromOrigin(item, name);
}

/**
 * 요청 건이 끝날 때까지 그 필요 값을 요청 건을 연 메시지에서 추출하거나 분류하지 않게 한다. 값은 지우지 않고 이 턴의
 * 메시지에서 읽는 것도 막지 않는다. 고객이 확인 카드에서 비우거나 고친 값에는 이것만 부른다.
 */
export function stopReadingFromOrigin(item: SopCase, name: string): void {
  const discarded = item.origin.discarded ?? [];
  if (!discarded.includes(name)) {
    item.origin.discarded = [...discarded, name];
  }
}

/**
 * 조회가 성공하면 그 입력으로 쓴 고객 참조값을 `api` 출처로 올린다. 값은 고객이 적은 그대로라서 응답에서 읽은 값의
 * 표시(`readFromResponse`)는 붙이지 않는다. 행이 없는 응답이어도 올린다.
 */
function verifyInputs(item: SopCase, inputs: readonly string[]): void {
  for (const name of inputs) {
    const value = item.values[name];
    if (value?.source === 'user')
      item.values[name] = { ...value, source: 'api' };
  }
}

function visibleRow(tool: ProcedureBookTool, row: unknown): unknown {
  if (row === null || typeof row !== 'object' || Array.isArray(row)) return row;
  const fields = tool.rows ?? {};
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => fields[key]?.internal !== true),
  );
}

function lastCustomerMessage(rt: SopTurnRuntime): string | null {
  for (let index = rt.history.length - 1; index >= 0; index -= 1) {
    const entry = rt.history[index];
    if (entry.role === 'customer' && entry.input === undefined)
      return entry.text;
  }
  return null;
}

/** 값을 스키마와 출처 규칙으로 본다. 떨어지면 그 단계가 값을 내지 못한 것이다. */
function acceptOutcome<T extends SopCaseValue>(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  resolver: string,
  candidate: T,
): { value: T } | null {
  const checked = checkNeedSchema(need, rawValue(candidate));
  if (!checked.ok) {
    rt.trace.emit('validation', item.id, {
      layer: 'schema',
      target: name,
      ok: false,
      reason: checked.reason,
    });
    traceAcquire(rt, item, name, resolver, false, 'schema');
    return null;
  }
  if (!acceptsSource(need, candidate.source)) {
    traceAcquire(rt, item, name, resolver, false, 'strict_source', candidate);
    return null;
  }
  const value = { ...candidate, value: checked.value };
  traceAcquire(rt, item, name, resolver, true, undefined, value);
  return { value };
}

function accept(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  resolver: string,
  candidate: SopCaseValue,
): boolean {
  const outcome = acceptOutcome(rt, item, name, need, resolver, candidate);
  if (outcome === null) return false;
  item.values[name] = outcome.value;
  return true;
}

function traceAcquire(
  rt: SopTurnRuntime,
  item: SopCase,
  field: string,
  resolver: string,
  ok: boolean,
  reason?: string,
  value?: SopCaseValue,
): void {
  rt.trace.emit('acquire', item.id, {
    field,
    resolver,
    ok,
    source: value?.source,
    value: value && !value.internal ? value.value : undefined,
    reason,
  });
}
