/**
 * 4단계 값 획득. 필요 값을 획득 순서대로 채우고 출처 태그를 붙여 스키마를 검증한다.
 * 근거: NERV `CLE-SOP-TURN-VALID` 「값 획득 (4단계)」 「함께 묻기」 「근거 확인」 「되묻기 한도」 「참조값 확인」.
 */
import {
  PRINCIPAL_USER_ID_PARAM,
  type ProcedureBookAcquireStep,
  type ProcedureBookNeed,
  type ProcedureBookTool,
} from '../book';
import { SopHandoffSignal, type SopTurnRuntime } from './sop-turn-runtime';
import type {
  SopAskingNeed,
  SopCase,
  SopCaseValue,
  SopValueSource,
} from './sop-runner.types';
import {
  acceptsSource,
  checkNeedSchema,
  hasValue,
  isDerivableFromSpan,
  readResponsePath,
} from './sop-values';

export type SopAcquireResult =
  | { kind: 'filled' }
  | { kind: 'asking'; needs: SopAskingNeed[] }
  | { kind: 'missing'; need: string };

export interface SopAcquireOptions {
  /** 추출 · 분류 · 목록 고르기가 읽는 고객 메시지. 없으면 그 단계는 값을 내지 못한다. */
  utterance: string | null;
  /** 이 이름만 채운다(묻기 전에 조건 풀기). 없으면 절차의 모든 필요 값이다. */
  only?: readonly string[];
  /** 값을 받지 못하면 되묻는가 */
  allowAsk: boolean;
}

/** 단계 하나가 낸 것. 값이거나, 조회가 가져온 목록(되묻기에 목록 카드로 붙인다)이다. */
type StepOutcome = { value: SopCaseValue } | { offered: unknown[] } | null;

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
 * 필요 값 순서다. 되물을 값이 하나도 없으면 `validation_failed` 로 넘긴다.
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
  const offeredBy = new Map<string, unknown[]>();
  const listPicked = await pickFromOfferedList(rt, item, needs, options);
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
        const outcome = await runStep(rt, item, name, need, step, options);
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
  // 못 채운 필수 값 가운데 획득 순서에 `ask` 가 있는 값만 묻는다. 조회 등으로만 얻는 값은 묻지 않고 건너뛴다.
  // 고객 답으로 묻는 값이 채워지면 그 값이 조회 입력이 되어 다음 턴에 채워진다.
  // 되물을 값이 하나도 없을 때만 막힌 것이다.
  const askable = unfilled.filter((name) =>
    needs[name].acquire.includes('ask'),
  );
  if (askable.length === 0) {
    throw new SopHandoffSignal('validation_failed', item.id, {
      need: unfilled[0],
      reason: 'no_ask_step',
    });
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
 * 근거: NERV `CLE-SOP-TURN-VALID` 「되묻기 한도」.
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
  options: SopAcquireOptions,
): Promise<boolean> {
  const utterance = options.utterance;
  if (!item.asking || utterance === null) return false;
  let picked = false;
  for (const { need: name, offered } of item.asking.needs) {
    const need = needs[name];
    if (!offered || !need || isNeedFilled(item, name, need)) continue;
    const step = need.acquire.find(
      (candidate): candidate is Exclude<ProcedureBookAcquireStep, string> =>
        typeof candidate !== 'string' && candidate.select === true,
    );
    if (!step) continue;
    const value = await listPick(rt, item, offered, step.pick, utterance);
    if (value === undefined) continue;
    if (accept(rt, item, name, need, 'api', { value, source: 'api' })) {
      picked = true;
    }
  }
  return picked;
}

async function runStep(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  step: ProcedureBookAcquireStep,
  options: SopAcquireOptions,
): Promise<StepOutcome> {
  const turn = rt.caseTurn(item.id);
  if (typeof step !== 'string')
    return apiStep(rt, item, name, need, step, options);
  switch (step) {
    case 'previous-output': {
      const current = item.values[name];
      if (current?.source !== 'previous-output' || !hasValue(current)) {
        return null;
      }
      return acceptOutcome(rt, item, name, need, step, { ...current });
    }
    case 'extract': {
      if (options.utterance === null || turn.noRelearn.has(name)) return null;
      return extractStep(rt, item, name, need, options.utterance);
    }
    case 'classify': {
      if (options.utterance === null || turn.noRelearn.has(name)) return null;
      return classifyStep(rt, item, name, need, options.utterance);
    }
    case 'compose':
      return composeStep(rt, item, name, need);
    case 'default':
      if (need.default === undefined) return null;
      return acceptOutcome(rt, item, name, need, step, {
        value: need.default,
        source: 'default',
      });
    default:
      return null;
  }
}

async function extractStep(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  utterance: string,
): Promise<StepOutcome> {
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
  if (!got || got.value === null || got.value === undefined) {
    traceAcquire(rt, item, name, 'extract', false, 'not_in_utterance');
    return null;
  }
  const span = evidenceSpan(utterance, got.evidence);
  const grounded = span !== null && isDerivableFromSpan(got.value, span.text);
  return acceptOutcome(rt, item, name, need, 'extract', {
    value: got.value,
    source: grounded ? 'user' : 'llm-composed',
    evidence: span ? { start: span.start, end: span.end } : null,
  });
}

function evidenceSpan(
  utterance: string,
  evidence: [number, number] | null,
): { start: number; end: number; text: string } | null {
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
  return { start, end, text: utterance.slice(start, end) };
}

async function classifyStep(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  utterance: string,
): Promise<StepOutcome> {
  const values = need.type.values ?? [];
  if (need.type.kind !== 'enum' || values.length === 0) return null;
  const result = await rt.classify(
    {
      purpose: 'need',
      utterance,
      history: rt.history,
      candidates: values.map((value) => ({ id: value, label: value })),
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

async function composeStep(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  rewriteReason?: string,
): Promise<StepOutcome> {
  const maxLength = need.compose?.maxLength ?? 200;
  const from: Record<string, unknown> = {};
  for (const source of need.compose?.from ?? []) {
    const value = item.values[source];
    if (hasValue(value) && !value.internal) from[source] = value.value;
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
      lastCustomerMessage: lastCustomerMessage(rt),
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
): Promise<SopCaseValue | null> {
  const outcome = await composeStep(rt, item, name, need, reason);
  return outcome && 'value' in outcome ? outcome.value : null;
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
  step: Exclude<ProcedureBookAcquireStep, string>,
  options: SopAcquireOptions,
): Promise<StepOutcome> {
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
  const result = await rt.callTool({
    caseId: item.id,
    contractId: tool.id,
    args: args.args,
  });
  if (!result.ok) {
    if (
      result.errorClass === 'not_found' ||
      result.errorClass === 'invalid_input'
    ) {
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
  const read = readResponsePath(result.output, step.path ?? '');
  if (step.select) {
    if (!Array.isArray(read) || read.length === 0) {
      traceAcquire(rt, item, name, 'api', false, 'empty_list');
      return null;
    }
    const offered = read.map((row) => visibleRow(tool, row));
    const value =
      options.utterance === null
        ? undefined
        : await listPick(rt, item, offered, step.pick, options.utterance);
    if (value === undefined) return { offered };
    return acceptOutcome(rt, item, name, need, 'api', {
      value,
      source: 'api',
    });
  }
  if (read === undefined || read === null) {
    traceAcquire(rt, item, name, 'api', false, 'path_missing');
    return null;
  }
  const internal = isInternalPath(tool, step.path ?? '');
  rt.recordToolResult(item.id, {
    contractId: tool.id,
    ok: true,
    outputs: internal ? {} : { [name]: read },
  });
  return acceptOutcome(rt, item, name, need, 'api', {
    value: read,
    source: 'api',
    ...(internal ? { internal: true } : {}),
  });
}

/** 목록에서 고른다. 초점을 넘기지 않는다(요청에 맞아 보이는 항목을 추측하지 않게 한다). */
async function listPick(
  rt: SopTurnRuntime,
  item: SopCase,
  offered: unknown[],
  pick: string | undefined,
  utterance: string,
): Promise<unknown> {
  const result = await rt.classify(
    {
      purpose: 'list_pick',
      utterance,
      history: rt.history,
      candidates: offered.map((row, index) => ({
        id: String(index),
        label: JSON.stringify(row),
      })),
      multi: false,
    },
    item.id,
  );
  if (result.primary === null) return undefined;
  const index = Number(result.primary);
  if (!Number.isInteger(index) || index < 0 || index >= offered.length) {
    return undefined;
  }
  const value = readResponsePath(offered[index], pick ?? '');
  return value === null ? undefined : value;
}

export type SopArgsResult =
  | {
      ok: true;
      args: Record<string, { value: unknown; source: SopValueSource }>;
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
  const args: Record<string, { value: unknown; source: SopValueSource }> = {};
  const inputs: string[] = [];
  for (const [field, ref] of Object.entries(params)) {
    if (ref === PRINCIPAL_USER_ID_PARAM) {
      if (!rt.ctx.principal) return { ok: false, reason: 'no_principal' };
      args[field] = { value: rt.ctx.principal.userId, source: 'api' };
      continue;
    }
    const value = item.values[ref];
    if (!hasValue(value)) return { ok: false, reason: 'waiting_input' };
    args[field] = { value: value.value, source: value.source };
    inputs.push(ref);
  }
  return { ok: true, args, inputs };
}

/**
 * 실행기가 `not_found` · `invalid_input` 을 돌려주면 고객이 준 입력 값을 버린다. 대상이 없는 것과 남의 것을
 * 가리지 않는다. 버린 값은 응답 재료의 「확인하지 못한 값」으로만 넘긴다. 그 값을 다시 묻는 것도 다른 묻기처럼
 * 되묻기 수에 들어간다.
 */
export function discardInputs(
  rt: SopTurnRuntime,
  item: SopCase,
  inputs: readonly string[],
): void {
  const turn = rt.caseTurn(item.id);
  for (const name of inputs) {
    const value = item.values[name];
    if (
      !value ||
      value.source === 'api' ||
      value.source === 'previous-output'
    ) {
      continue;
    }
    turn.unconfirmed.push({ name, value: value.value });
    turn.noRelearn.add(name);
    delete item.values[name];
  }
}

/** 조회가 성공하면 그 입력으로 쓴 고객 참조값을 `api` 출처로 올린다. */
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

function isInternalPath(tool: ProcedureBookTool, path: string): boolean {
  const head = /^[^.[]+/.exec(path)?.[0];
  return head !== undefined && tool.output[head]?.internal === true;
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
function acceptOutcome(
  rt: SopTurnRuntime,
  item: SopCase,
  name: string,
  need: ProcedureBookNeed,
  resolver: string,
  candidate: SopCaseValue,
): StepOutcome {
  const checked = checkNeedSchema(need, candidate.value);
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
  if (outcome === null || !('value' in outcome)) return false;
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
