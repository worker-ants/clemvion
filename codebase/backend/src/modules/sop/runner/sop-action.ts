/**
 * 5단계 자동화 수준과 확인 카드, 6단계 실행, 7단계 결과 검증, 8단계 종료 판단, 잠금.
 * 근거: NERV `CLE-SOP-TURN-HITL` 「자동화 수준 (5단계)」 「확인 카드」 「실행 (6단계)」 「결과 검증 (7단계)」,
 * `CLE-SOP-TURN-CASE` 「종료 판단 (8단계)」 「잠금」, `CLE-SOP-TURN-VALID` 「의미 검증」.
 */
import {
  type CompiledProcedure,
  isInternalField,
  type ProcedureBookNeed,
} from '../book';
import {
  buildArgs,
  discardInputs,
  dropValue,
  isNeedFilled,
  rewriteComposed,
  stopReadingFromOrigin,
} from './sop-acquire';
import { procedureAccess } from './sop-candidates';
import { evaluateSopCondition } from './sop-condition';
import { SopLlmProviderError } from './sop-runner.ports';
import type {
  SopActionCheck,
  SopAutomationLevel,
  SopCallArg,
  SopCase,
  SopLockKey,
  SopPendingAction,
  SopPendingActionParam,
  SopTurnInput,
} from './sop-runner.types';
import { setStatus } from './sop-case-state';
import {
  replaceDeclined,
  transitionKind,
  type SopSelectResult,
} from './sop-select';
import {
  SopHandoffSignal,
  type SopRuntimeToolResult,
  type SopTurnRuntime,
} from './sop-turn-runtime';
import {
  enumValueOf,
  namedActionParams,
  namedToolValue,
  namedValue,
} from './sop-value-names';
import {
  callArgs,
  checkNeedSchema,
  hasValue,
  isComposedText,
  llmActionParams,
  rawValue,
  readResponsePath,
  responseMark,
  type SchemaCheck,
  valueText,
} from './sop-values';

/** 5단계 결과. 실행으로 가거나, 막히거나, 4단계로 돌아가거나, 다른 절차로 옮겼다. */
export type SopAutomationResult = 'execute' | 'blocked' | 'reacquire' | 'moved';

/** 6 · 7단계 결과 */
export type SopExecuteResult = 'verified' | 'reacquire' | 'moved';

/** 8단계 결과 */
export type SopTerminalResult = 'done' | 'idle' | 'forward';

const LEVEL_RANK: Record<SopAutomationLevel, number> = {
  auto: 0,
  confirm: 1,
  approve: 2,
};

function isWrite(procedure: CompiledProcedure): boolean {
  return procedure.action !== undefined && procedure.action.type !== 'read';
}

/* ─────────── 잠금 ─────────── */

/** 생성 · 수정 · 삭제 절차의 식별자 값으로 만든 잠금 키. 식별자는 클래스 `identifier` 와 이름이 같은 엄격한 필요 값이다. */
export function lockKeyFor(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): SopLockKey | null {
  if (!isWrite(procedure)) return null;
  for (const [name, need] of Object.entries(procedure.needs)) {
    if (need.grounding !== 'strict') continue;
    const owner = rt.book.ontology.classes.find(
      (item) => item.identifier === name,
    );
    const value = item.values[name];
    if (owner && hasValue(value)) {
      return { classId: owner.id, value: String(rawValue(value)) };
    }
  }
  return null;
}

/** 잠금을 건다. 다른 요청 건이 가졌으면 `blocked_on_lock` 으로 둔다. */
function takeLock(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): boolean {
  const key = lockKeyFor(rt, item, procedure);
  if (!key) return true;
  const holder = rt.lockHolder(key);
  if (holder !== null && holder !== item.id) {
    item.waitingLock = key;
    rt.trace.emit('lock', item.id, { op: 'wait', key, holder });
    setStatus(rt, item, 'blocked_on_lock');
    return false;
  }
  item.waitingLock = null;
  rt.acquireLock(item, key);
  return true;
}

/* ─────────── 5단계 ─────────── */

/** 규칙 계층을 다시 판정한다. 미확정이면 조건이 맞지 않는 절차로 다룬다. */
function rejudge(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): SopSelectResult | 'ok' {
  const access = procedureAccess(
    rt.book,
    procedure,
    rt.ctx.principal,
    rt.principalRoles,
  );
  if (access !== 'ok') {
    rt.trace.emit('validation', item.id, {
      layer: 'rule',
      target: procedure.id,
      ok: false,
      reason: access,
    });
    return replaceDeclined(rt, item, procedure, {}, access);
  }
  if (procedure.condition === undefined) return 'ok';
  const result = evaluateSopCondition(
    procedure.condition,
    rt.conditionInput(item),
  );
  rt.trace.emit('validation', item.id, {
    layer: 'rule',
    target: procedure.id,
    ok: result.verdict === 'true',
    reason: result.verdict === 'true' ? undefined : result.verdict,
  });
  if (result.verdict === 'true') return 'ok';
  rt.releaseLocks(item.id);
  return replaceDeclined(rt, item, procedure, result.referenced, 'condition');
}

/**
 * 되묻기 직전에 조건이 거짓으로 나온 절차를 거절한다. action 직전에 거절할 때와 같은 규칙을 쓴다. 조건은 다시
 * 판정하지 않는다. 시각을 다시 읽으면 날이 바뀌는 순간에 앞의 판정과 갈릴 수 있다.
 */
export function declineBeforeAsking(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
  referenced: Record<string, unknown>,
): SopSelectResult {
  rt.trace.emit('validation', item.id, {
    layer: 'rule',
    target: procedure.id,
    ok: false,
    reason: 'false',
  });
  rt.releaseLocks(item.id);
  return replaceDeclined(rt, item, procedure, referenced, 'condition');
}

function decideLevel(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): { level: SopAutomationLevel; raisedBy: string | null } {
  let level: SopAutomationLevel = procedure.automation;
  let raisedBy: string | null = null;
  if (isWrite(procedure) && LEVEL_RANK[level] < LEVEL_RANK.confirm) {
    level = 'confirm';
  }
  if (procedure.escalateTo) {
    const verdict = evaluateSopCondition(
      procedure.escalateTo.when,
      rt.conditionInput(item),
    ).verdict;
    if (
      verdict !== 'false' &&
      LEVEL_RANK[procedure.escalateTo.level] > LEVEL_RANK[level]
    ) {
      level = procedure.escalateTo.level;
      raisedBy = procedure.escalateTo.reason;
    }
  }
  rt.trace.emit('automation', item.id, {
    procedureId: procedure.id,
    level,
    raised: raisedBy !== null,
  });
  return { level, raisedBy };
}

/**
 * 5단계. 규칙을 다시 판정하고 수준을 정한다. 자동이면 실행으로 가고, 확인 이상이면 의미 검증 뒤 확인 카드를 만든다.
 * 쓰기 절차는 식별자 값으로 잠금을 건다.
 */
export async function automationStage(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): Promise<SopAutomationResult> {
  const judged = rejudge(rt, item, procedure);
  if (judged !== 'ok') return judged === 'entered' ? 'moved' : 'blocked';
  if (!takeLock(rt, item, procedure)) return 'blocked';
  const { level, raisedBy } = decideLevel(rt, item, procedure);
  if (level === 'auto') return 'execute';
  const semantic = await semanticChecks(rt, item, procedure);
  if (semantic === 'reacquire') return 'reacquire';
  await buildCard(rt, item, procedure, level, raisedBy);
  return 'blocked';
}

/**
 * 의미 검증. 대상은 action 에 넣을 `user-classified` · `llm-composed` 값이다. 분류 값과 낮춘 추출 값은 떨어지면
 * 버리고 4단계로 돌아간다. 작성 글은 한 번 다시 쓰게 하고 그래도 떨어지면 「확인 필요」로 표시한다.
 */
async function semanticChecks(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): Promise<'ok' | 'reacquire'> {
  let reacquire = false;
  for (const ref of Object.values(procedure.action?.params ?? {})) {
    const value = item.values[ref];
    const need = procedure.needs[ref];
    // 내부용 값은 도구 응답에서 읽었거나 절차집의 기본값이라 의미 검증 대상이 아니다.
    if (!value || value.internal || !need) continue;
    if (value.source !== 'user-classified' && value.source !== 'llm-composed') {
      continue;
    }
    const composed = isComposedText(value);
    const verdict = await judgeOnce(
      rt,
      item,
      ref,
      need.description ?? ref,
      value.value,
      composed,
    );
    if (verdict.verdict !== 'false') continue;
    if (!composed) {
      dropValue(rt, item, ref);
      reacquire = true;
      continue;
    }
    const rewritten = await rewriteComposed(
      rt,
      item,
      ref,
      need,
      verdict.reason,
    );
    if (rewritten === null) {
      item.values[ref] = { ...value, needsReview: true };
      continue;
    }
    const second = await judgeOnce(
      rt,
      item,
      ref,
      need.description ?? ref,
      rewritten.value,
      true,
    );
    item.values[ref] =
      second.verdict === 'false'
        ? { ...rewritten, needsReview: true }
        : rewritten;
  }
  return reacquire ? 'reacquire' : 'ok';
}

async function judgeOnce(
  rt: SopTurnRuntime,
  item: SopCase,
  target: string,
  question: string,
  value: unknown,
  composed: boolean,
) {
  const turn = rt.caseTurn(item.id);
  const key = `${target}\u0000${question}\u0000${JSON.stringify(value)}`;
  const cached = turn.judged.get(key);
  if (cached) return cached;
  const result = await rt.judge(
    {
      purpose: composed ? 'semantic_text' : 'semantic_value',
      question,
      value: namedValue(rt, item, target, value),
      utterance: turn.utterance ?? item.origin.text,
      history: rt.history,
      focus: rt.focus(item),
    },
    item.id,
  );
  turn.judged.set(key, result);
  rt.trace.emit('validation', item.id, {
    layer: 'semantic',
    target,
    ok: result.verdict !== 'false',
    reason: result.reason,
  });
  return result;
}

function actionParams(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): Record<string, SopPendingActionParam> {
  const params: Record<string, SopPendingActionParam> = {};
  for (const [field, ref] of Object.entries(procedure.action?.params ?? {})) {
    const built = buildArgs(rt, item, { [field]: ref });
    if (!built.ok) continue;
    const arg = built.args[field];
    const stored = item.values[ref];
    params[field] = {
      value: arg.value,
      source: arg.source,
      label: field,
      aiGenerated:
        arg.source === 'llm-composed' || arg.source === 'user-classified',
      needsReview: stored?.needsReview === true,
      ...(stored?.internal ? { internal: true } : {}),
      ...(stored?.internal && stored.pickedRow
        ? { pickedRow: stored.pickedRow }
        : {}),
      ...responseMark(arg),
    };
  }
  return params;
}

/** 확인 카드와 보류 action 을 만든다. 요약 호출이 실패하면 요약 없는 카드로 대신한다. */
async function buildCard(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
  level: SopAutomationLevel,
  raisedBy: string | null,
): Promise<void> {
  const action = procedure.action!;
  const params = actionParams(rt, item, procedure);
  item.counters.actionSeq += 1;
  const pending: SopPendingAction = {
    id: `a${item.counters.actionSeq}`,
    procedureId: procedure.id,
    toolContractId: action.toolId,
    effect: action.type,
    params,
    level: level === 'auto' ? 'confirm' : level,
    raisedBy,
    version: rt.version.version,
    checks: [],
    summary: null,
    summaryMissing: false,
    targetKey: action.idempotencyKey.map((name) => {
      const value = item.values[name];
      return valueText(value && rawValue(value));
    }),
    api: rt.toolApi(action.toolId),
  };
  try {
    const summary = await rt.compose(
      {
        purpose: 'card_summary',
        materials: {
          procedure: procedure.label,
          action: action.toolId,
          effect: action.type,
          level: pending.level,
          raisedBy,
          values: Object.fromEntries(
            Object.entries(
              llmActionParams(
                namedActionParams(rt, item, procedure.id, params),
              ),
            ).map(([field, param]) => [
              field,
              { value: param.value, aiGenerated: param.aiGenerated },
            ]),
          ),
        },
        history: rt.history,
        lastCustomerMessage: item.origin.text,
      },
      item.id,
    );
    pending.summary = summary.text;
  } catch (err) {
    if (!(err instanceof SopLlmProviderError)) throw err;
    pending.summaryMissing = true;
  }
  item.pendingAction = pending;
  item.asking = null;
  setStatus(rt, item, 'awaiting_confirm');
  rt.trace.emit('confirm', item.id, {
    procedureId: procedure.id,
    actionId: pending.id,
    version: pending.version,
    state: 'requested',
  });
}

/* ─────────── 카드 응답 ─────────── */

/** 카드 응답 결정 → `confirm.state`(`CLE-SOP-EVAL-TRACE` 「이벤트 종류와 필드」). */
const CONFIRM_TRACE_STATE = {
  confirm: 'confirmed',
  cancel: 'cancelled',
  modify: 'modified',
} as const;

export type SopCardResponseResult =
  'execute' | 'blocked' | 'reacquire' | 'moved' | 'ended';

/**
 * 카드에서 받은 값을 필요 값 규격으로 확인한다. 화면은 비운 칸을 빈 글로, 수 · 불리언으로 바꾸지 못한 글을 그 글 그대로
 * 보낼 수 있다. 선택형 값은 값 이름도 받는다.
 *
 * 비운 값은 종류와 상관없이 `empty` 다. 추적에서 고객이 칸을 비운 것과 형식이 틀린 것을 가르려는 것이다. 획득 단계는
 * {@link checkNeedSchema} 만 거치므로 수 · 불리언 자리의 빈 글이 `type` 이다.
 */
function checkCardValue(need: ProcedureBookNeed, given: unknown): SchemaCheck {
  if (
    given === null ||
    given === undefined ||
    (typeof given === 'string' && given.trim() === '')
  ) {
    return { ok: false, reason: 'empty' };
  }
  return checkNeedSchema(
    need,
    need.type.kind === 'enum'
      ? (enumValueOf(need.type, given) ?? given)
      : given,
  );
}

/**
 * 카드에서 고친 값을 케이스에 반영한다. `changes` 의 키는 카드 값의 `name`(action 입력 이름)이다.
 * 모르는 키와 읽기 전용 값(API · 앞선 출력) · 내부용 값은 버린다.
 * 규격에 맞는 값은 넣고, 비웠거나 규격에 맞지 않으면 값을 지워 다시 얻게 한다({@link checkCardValue}).
 * 확인한 값마다 추적에 `validation` 이벤트를 하나 남긴다. 고객이 보낸 값은 싣지 않는다.
 *
 * 비우거나 고친 값은 요청 건을 연 메시지에서 다시 읽지 않는다. 그 메시지에는 고객이 고치기 전 값이 그대로 있다. 값을 비운
 * 것과 규격에 맞지 않는 값을 보낸 것은 가르지 않는다. 어느 쪽이든 고객이 카드에 있던 값을 쓰지 않겠다고 답한 것이다.
 */
function applyCardChanges(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
  changes: Record<string, unknown>,
): void {
  const refs = procedure.action?.params ?? {};
  for (const [field, given] of Object.entries(changes)) {
    // 고칠 것은 그 action 입력에 넣는 필요 값이다.
    const name = Object.hasOwn(refs, field) ? refs[field] : undefined;
    if (name === undefined) continue;
    const need = procedure.needs[name];
    if (need === undefined) continue;
    // 카드에 보이지 않은 내부용 값과, 카드가 `editable: false` 로 보인 값(API · 앞선 출력에서 온 값)은 고객 응답으로
    // 덮지 않는다.
    const stored = item.values[name];
    if (
      stored?.internal ||
      stored?.source === 'api' ||
      stored?.source === 'previous-output'
    ) {
      continue;
    }
    const checked = checkCardValue(need, given);
    rt.trace.emit('validation', item.id, {
      layer: 'schema',
      target: name,
      ok: checked.ok,
      ...(checked.ok ? {} : { reason: checked.reason }),
    });
    if (checked.ok) {
      item.values[name] = { value: checked.value, source: 'user' };
    } else {
      delete item.values[name];
    }
    stopReadingFromOrigin(item, name);
  }
}

/**
 * 확인 카드 응답. 요청 건 · 보류 action · 승인 버전이 하나라도 다르면 실행하지 않고 지금 카드를 다시 보여 준다.
 * 확정은 규칙을 다시 판정하고, 승인 수준이면 의도 부합 검증 뒤 `approval_required` 로 넘긴다.
 */
export async function respondToCard(
  rt: SopTurnRuntime,
  item: SopCase,
  input: Extract<SopTurnInput, { kind: 'confirmation' }>,
): Promise<SopCardResponseResult> {
  const pending = item.pendingAction;
  const procedure = rt.procedure(pending?.procedureId ?? null);
  if (
    !pending ||
    !procedure ||
    item.status !== 'awaiting_confirm' ||
    input.actionId !== pending.id ||
    input.version !== pending.version
  ) {
    rt.trace.emit('confirm', item.id, {
      procedureId: pending?.procedureId,
      actionId: input.actionId,
      version: input.version,
      state: 'stale',
    });
    return 'blocked';
  }
  rt.trace.emit('confirm', item.id, {
    procedureId: procedure.id,
    actionId: pending.id,
    version: pending.version,
    state: CONFIRM_TRACE_STATE[input.decision],
  });
  if (input.decision === 'cancel') {
    item.pendingAction = null;
    rt.releaseLocks(item.id);
    setStatus(rt, item, 'cancelled');
    return 'ended';
  }
  if (input.decision === 'modify') {
    applyCardChanges(rt, item, procedure, input.changes ?? {});
    item.pendingAction = null;
    setStatus(rt, item, 'active');
    return 'reacquire';
  }
  const judged = rejudge(rt, item, procedure);
  if (judged !== 'ok') return judged === 'entered' ? 'moved' : 'blocked';
  if (pending.level === 'approve') {
    const intent = await rt.judge(
      {
        purpose: 'intent',
        question: procedure.semanticCondition ?? procedure.label,
        value: Object.fromEntries(
          Object.entries(
            llmActionParams(
              namedActionParams(rt, item, procedure.id, pending.params),
            ),
          ).map(([field, param]) => [field, param.value]),
        ),
        utterance: item.origin.text,
        history: rt.history,
        focus: rt.focus(item),
      },
      item.id,
    );
    const check: SopActionCheck = {
      kind: 'intent',
      target: procedure.id,
      verdict: intent.verdict,
      reason: intent.reason,
    };
    pending.checks.push(check);
    rt.trace.emit('validation', item.id, {
      layer: 'semantic',
      target: 'intent',
      ok: intent.verdict !== 'false',
      reason: intent.reason,
    });
    throw new SopHandoffSignal('approval_required', item.id, {
      procedureId: procedure.id,
      level: pending.level,
      raisedBy: pending.raisedBy,
    });
  }
  setStatus(rt, item, 'active');
  return 'execute';
}

/* ─────────── 6 · 7단계 ─────────── */

/**
 * action 을 실행기로 부르고 에러 분류로 반응을 정한다. 확인을 거친 action 은 보류 action 의 값을 그대로 쓴다.
 * 쓰기 action 에만 실행 키와 대상 키를 넣는다.
 */
export async function executeStage(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): Promise<SopExecuteResult> {
  const action = procedure.action!;
  const pending = item.pendingAction;
  const write = isWrite(procedure);
  let args: Record<string, SopCallArg>;
  if (pending) {
    args = callArgs(pending.params);
  } else {
    const built = buildArgs(rt, item, action.params);
    if (!built.ok) {
      throw new SopHandoffSignal('unavailable', item.id, {
        procedureId: procedure.id,
        reason: built.reason,
      });
    }
    args = built.args;
  }
  const inputs = Object.values(action.params).filter(
    (ref) => procedure.needs[ref] !== undefined,
  );
  let attempt = 1;
  for (;;) {
    const result = await rt.callTool({
      caseId: item.id,
      contractId: action.toolId,
      args,
      attempt,
      ...(write && pending
        ? {
            actionKey: { caseId: item.id, pendingActionId: pending.id },
            targetKey: pending.targetKey,
          }
        : {}),
    });
    const reaction = await rt.trace.stage('verify', () =>
      verifyResult(rt, item, procedure, result, inputs),
    );
    if (reaction.kind === 'done') return reaction.result;
    attempt += 1;
    await waitBeforeRetry(rt, reaction.retryAfterMs);
  }
}

/** 7단계 결과. 다시 부를 때는 6단계가 기다린 뒤 다시 부른다. */
type SopVerifyReaction =
  | { kind: 'done'; result: SopExecuteResult }
  | { kind: 'retry'; retryAfterMs: number | undefined };

/**
 * 7단계. 실행기 결과의 에러 분류로 반응을 정하고 성공이면 출력을 요청 건의 값으로 넣는다. 결과가 불확실하면 결과 확인
 * 조회를 부른다. 처리를 넘기면 `SopHandoffSignal` 을 던진다.
 */
async function verifyResult(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
  result: SopRuntimeToolResult,
  inputs: string[],
): Promise<SopVerifyReaction> {
  const action = procedure.action!;
  const failure = procedure.failure ?? { retries: 0 };
  if (result.ok) {
    finishAction(rt, item, procedure, result, procedure.outputs, false);
    return { kind: 'done', result: 'verified' };
  }
  recordAction(rt, item, procedure, result, [], false);
  const detail = {
    procedureId: procedure.id,
    contractId: action.toolId,
    errorClass: result.errorClass,
    code: result.code,
    ...(result.sourceCode ? { sourceCode: result.sourceCode } : {}),
  };
  switch (result.errorClass) {
    case 'not_found':
    case 'invalid_input':
      item.pendingAction = null;
      rt.releaseLocks(item.id);
      discardInputs(rt, item, inputs);
      setStatus(rt, item, 'active');
      return { kind: 'done', result: 'reacquire' };
    case 'rejected': {
      item.pendingAction = null;
      rt.releaseLocks(item.id);
      const target = failure.onBusiness;
      if (!target || !rt.procedure(target)) {
        throw new SopHandoffSignal('unavailable', item.id, detail);
      }
      const kind = transitionKind(rt, item, target);
      rt.enter(item, target, kind === 'forward' ? 'forward' : 'reentry');
      setStatus(rt, item, 'active');
      return { kind: 'done', result: 'moved' };
    }
    case 'unavailable':
      if (item.counters.retries < failure.retries) {
        rt.retry(item);
        return { kind: 'retry', retryAfterMs: result.retryAfterMs };
      }
      throw new SopHandoffSignal('tool_failed', item.id, detail);
    case 'unknown_outcome':
      if (await confirmOutcome(rt, item, procedure)) {
        return { kind: 'done', result: 'verified' };
      }
      throw new SopHandoffSignal('tool_failed', item.id, detail);
    default:
      throw new SopHandoffSignal('tool_failed', item.id, detail);
  }
}

/** 결과 확인 조회. 실행 키 없이 읽기 도구를 불러 `succeeded` 가 참이면 성공으로 이어 간다. */
async function confirmOutcome(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): Promise<boolean> {
  const check = procedure.action?.outcomeCheck;
  if (!check) return false;
  const built = buildArgs(rt, item, check.params);
  if (!built.ok) return false;
  const result = await rt.callTool({
    caseId: item.id,
    contractId: check.toolId,
    args: built.args,
  });
  if (!result.ok) return false;
  const verdict = evaluateSopCondition(
    check.succeeded,
    rt.conditionInput(item, result.output),
  ).verdict;
  if (verdict !== 'true') return false;
  finishAction(rt, item, procedure, result, check.outputs, true);
  return true;
}

function finishAction(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
  result: SopRuntimeToolResult & { ok: true },
  outputs: Record<string, string>,
  confirmedByOutcomeCheck: boolean,
): void {
  const tool = rt.tool(
    confirmedByOutcomeCheck
      ? procedure.action!.outcomeCheck!.toolId
      : procedure.action!.toolId,
  );
  const mapped: Record<string, unknown> = {};
  const names: string[] = [];
  for (const [name, path] of Object.entries(outputs)) {
    const value = readResponsePath(result.output, path);
    if (value === undefined) continue;
    const internal = isInternalField(tool?.output, path);
    item.values[name] = {
      value,
      source: 'previous-output',
      ...(internal ? { internal: true } : {}),
    };
    names.push(name);
    if (!internal) mapped[name] = namedToolValue(tool, path, value);
  }
  recordAction(rt, item, procedure, result, names, confirmedByOutcomeCheck);
  rt.recordToolResult(item.id, {
    contractId: procedure.action!.toolId,
    ok: true,
    outputs: mapped,
  });
  item.pendingAction = null;
  rt.releaseLocks(item.id);
}

function recordAction(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
  result: SopRuntimeToolResult,
  outputNames: string[],
  confirmedByOutcomeCheck: boolean,
): void {
  item.actions.push({
    procedureId: procedure.id,
    toolContractId: procedure.action!.toolId,
    effect: procedure.action!.type,
    callSeq: result.callSeq,
    api: rt.toolApi(procedure.action!.toolId),
    mocked: result.dryRun,
    ok: result.ok || confirmedByOutcomeCheck,
    replayed: result.ok ? result.replayed : false,
    ...(result.ok || confirmedByOutcomeCheck
      ? {}
      : { errorClass: result.errorClass, code: result.code }),
    outputNames,
    pendingActionId: item.pendingAction?.id ?? null,
    turn: rt.turnIndex,
    ...(confirmedByOutcomeCheck ? { confirmedByOutcomeCheck: true } : {}),
  });
  if (!result.ok) {
    rt.recordToolResult(item.id, {
      contractId: procedure.action!.toolId,
      ok: false,
      outputs: {},
      errorClass: result.errorClass,
    });
  }
}

/** 실행기가 준 `retryAfterMs` 만큼 기다린다. 도구 호출 시한을 넘지 않고, 턴이 취소되면 바로 멈춘다. */
async function waitBeforeRetry(
  rt: SopTurnRuntime,
  retryAfterMs: number | undefined,
): Promise<void> {
  const ms = Math.min(
    Math.max(0, retryAfterMs ?? 0),
    rt.limits.toolTimeoutSec * 1000,
  );
  // 대기 전에 이미 취소됐으면 기다리지 않는다(이미 abort 된 signal 에는 이벤트가 다시 오지 않는다).
  rt.assertNotAborted();
  if (ms > 0) {
    const signal = rt.ctx.signal;
    await new Promise<void>((resolve) => {
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }
  rt.assertNotAborted();
}

/* ─────────── 8단계 ─────────── */

/**
 * 종료 조건이 참이거나 다음 절차가 없으면 끝낸다. 다음 후보가 하나뿐이고 그 절차가 자동이고 필요 값이 이미
 * 채워져 있으면 같은 턴에 전진한다. 아니면 `idle` 로 두고 후속 요청을 기다린다.
 */
export function terminalStage(
  rt: SopTurnRuntime,
  item: SopCase,
  procedure: CompiledProcedure,
): SopTerminalResult {
  item.completedProcedureId = procedure.id;
  item.asking = null;
  const terminal =
    procedure.terminal !== undefined &&
    evaluateSopCondition(procedure.terminal, rt.conditionInput(item))
      .verdict === 'true';
  const next = procedure.next
    .map((id) => rt.procedure(id))
    .filter(
      (candidate): candidate is CompiledProcedure => candidate !== undefined,
    );
  if (terminal || next.length === 0) {
    rt.releaseLocks(item.id);
    setStatus(rt, item, 'done');
    return 'done';
  }
  const open = next.filter((candidate) => {
    if (
      procedureAccess(
        rt.book,
        candidate,
        rt.ctx.principal,
        rt.principalRoles,
      ) !== 'ok'
    )
      return false;
    if (candidate.condition === undefined) return true;
    return (
      evaluateSopCondition(candidate.condition, rt.conditionInput(item))
        .verdict !== 'false'
    );
  });
  if (open.length === 1) {
    const [only] = open;
    const auto = only.automation === 'auto' && !isWrite(only);
    const filled = Object.entries(only.needs).every(
      ([name, need]) => !need.required || isNeedFilled(item, name, need),
    );
    if (auto && filled) {
      rt.enter(item, only.id, 'forward');
      return 'forward';
    }
  }
  rt.releaseLocks(item.id);
  setStatus(rt, item, 'idle');
  return 'idle';
}
