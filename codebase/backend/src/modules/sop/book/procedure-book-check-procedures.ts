import { checkNeedSchema } from '../runner/sop-values';
import { stepsBeforeAsk } from './procedure-book-acquire-steps';
import {
  type DefinitionCheckContext,
  cycleLabel,
  findPointerCycles,
  procedureTarget,
} from './procedure-book-check-context';
import type { CheckTarget } from './procedure-book-check-issues';
import { validateProcedureBookCondition } from './procedure-book-condition';
import type {
  ProcedureBookNeed,
  ProcedureBookProcedure,
  ProcedureBookTool,
} from './procedure-book-definition.schema';
import { formatDefinitionPath } from './procedure-book-errors';
import {
  needNamesReadingInternalField,
  stepReadsInternalField,
} from './procedure-book-internal-fields';

/**
 * 절차의 정의 검사. 근거: NERV `CLE-SOP-BOOK-CHECK` 「정의 검사」. 원형은 agent-demo
 * `packages/core/src/snapshot/builder.ts` `check()` 의 모델별 검사와 컴파일 뒤 검사다.
 *
 * - 절차 자신의 필드만 보는 검사는 원본으로 본다. 필요한 값 하나에 걸리는 검사(조회 단계 계약 · `strict` · `enum`)도
 *   그 값을 적은 절차에서 한 번만 낸다. agent-demo 는 컴파일한 모든 자손에서 다시 냈다.
 * - 상속을 푼 뒤에야 알 수 있는 검사(필요한 값 이름 참조, 앞 절차 출력, 종료 조건)는 컴파일 결과로 보고
 *   `procedure-book-check-compiled.ts` 가 맡는다.
 *   상속받은 필요한 값에서 나온 발견은 이 절차에 고칠 자리가 없어서 `path` 를 싣지 않고 설명에 상속한 절차를 적는다
 *   (`params.origin`).
 */

const AUTOMATION_RANK = { auto: 0, confirm: 1, approve: 2 } as const;

function checkConditionSyntax(
  ctx: DefinitionCheckContext,
  at: CheckTarget,
  procedure: ProcedureBookProcedure,
): void {
  for (const problem of validateProcedureBookCondition(
    procedure.condition,
    'condition',
  )) {
    ctx.issues.conditionError('bad-condition', at, problem, 'condition');
  }
  for (const problem of validateProcedureBookCondition(
    procedure.terminal,
    'terminal',
  )) {
    ctx.issues.conditionError('bad-terminal', at, problem, 'terminal');
  }
  if (procedure.escalateTo !== undefined) {
    if (
      AUTOMATION_RANK[procedure.escalateTo.level] <=
      AUTOMATION_RANK[procedure.automation]
    ) {
      ctx.issues.error(
        'escalate-not-stricter',
        at,
        { level: procedure.escalateTo.level, automation: procedure.automation },
        'escalateTo.level',
      );
    }
    for (const problem of validateProcedureBookCondition(
      procedure.escalateTo.when,
      'escalateTo.when',
    )) {
      ctx.issues.conditionError(
        'bad-escalate-condition',
        at,
        problem,
        'escalateTo.when',
      );
    }
  }
}

function checkProcedureLinks(
  ctx: DefinitionCheckContext,
  at: CheckTarget,
  procedure: ProcedureBookProcedure,
): void {
  if (
    procedure.extends !== undefined &&
    !ctx.procedureById.has(procedure.extends)
  ) {
    ctx.issues.error(
      'dangling-extends',
      at,
      { procedure: procedure.extends },
      'extends',
    );
  }
  for (const next of procedure.next) {
    if (!ctx.procedureById.has(next)) {
      ctx.issues.error('dangling-next', at, { procedure: next }, 'next');
    }
  }
  const fallback = procedure.failure.onBusiness;
  if (fallback !== undefined && !ctx.procedureById.has(fallback)) {
    ctx.issues.error(
      'dangling-fallback',
      at,
      { procedure: fallback },
      'failure.onBusiness',
    );
  }
  for (const guideId of procedure.guides.inject) {
    if (!ctx.guideById.has(guideId)) {
      ctx.issues.error(
        'dangling-guide:inject',
        at,
        { guide: guideId },
        'guides.inject',
      );
    }
  }
}

/** `params` 키가 계약 입력에 있는가. 계약 입력이 비었으면 어떤 키도 없다. */
function checkToolFields(
  ctx: DefinitionCheckContext,
  at: CheckTarget,
  tool: ProcedureBookTool,
  params: Record<string, string> | undefined,
  pathOf: (field: string) => string,
): void {
  for (const field of Object.keys(params ?? {})) {
    if (!Object.hasOwn(tool.input, field)) {
      ctx.issues.error(
        'unknown-tool-field',
        at,
        { tool: tool.id, field },
        pathOf(field),
      );
    }
  }
}

function searchMisplaced(
  ctx: DefinitionCheckContext,
  at: CheckTarget,
  tool: ProcedureBookTool,
  path: string,
): void {
  if (tool.returns === 'guides') {
    ctx.issues.error('search-tool-misplaced:call', at, { tool: tool.id }, path);
  }
}

function checkAction(
  ctx: DefinitionCheckContext,
  at: CheckTarget,
  procedure: ProcedureBookProcedure,
): void {
  const action = procedure.action;
  if (action === undefined) return;
  const tool = ctx.toolById.get(action.toolId);
  if (tool === undefined) {
    ctx.issues.error(
      'dangling-tool:action',
      at,
      { tool: action.toolId },
      'action.toolId',
    );
  } else {
    if (tool.type !== action.type) {
      ctx.issues.error(
        'action-type-mismatch',
        at,
        { actionType: action.type, tool: tool.id, toolType: tool.type },
        'action.type',
      );
    }
    searchMisplaced(ctx, at, tool, 'action.toolId');
    checkToolFields(ctx, at, tool, action.params, (field) =>
      formatDefinitionPath(['action', 'params', field]),
    );
  }
  const mutating = action.type !== 'read';
  if (mutating && procedure.automation === 'auto') {
    ctx.issues.error('cud-without-hitl', at, {}, 'automation');
  }
  if (
    mutating &&
    procedure.failure.retries > 0 &&
    action.idempotencyKey.length === 0
  ) {
    ctx.issues.error(
      'retry-without-idempotency',
      at,
      {},
      'action.idempotencyKey',
    );
  }

  const check = action.outcomeCheck;
  if (check === undefined) return;
  if (action.type === 'read') {
    ctx.issues.error('outcome-check-on-read', at, {}, 'action.outcomeCheck');
  }
  const checkTool = ctx.toolById.get(check.toolId);
  if (checkTool === undefined) {
    ctx.issues.error(
      'dangling-tool:outcome-check',
      at,
      { tool: check.toolId },
      'action.outcomeCheck.toolId',
    );
  } else {
    if (checkTool.type !== 'read') {
      ctx.issues.error(
        'outcome-check-not-read',
        at,
        { tool: checkTool.id, type: checkTool.type },
        'action.outcomeCheck.toolId',
      );
    }
    searchMisplaced(ctx, at, checkTool, 'action.outcomeCheck.toolId');
    checkToolFields(ctx, at, checkTool, check.params, (field) =>
      formatDefinitionPath(['action', 'outcomeCheck', 'params', field]),
    );
  }
  for (const problem of validateProcedureBookCondition(
    check.succeeded,
    'action.outcomeCheck.succeeded',
  )) {
    ctx.issues.conditionError(
      'bad-outcome-condition',
      at,
      problem,
      'action.outcomeCheck.succeeded',
    );
  }
}

function checkGuideSearch(
  ctx: DefinitionCheckContext,
  at: CheckTarget,
  procedure: ProcedureBookProcedure,
): void {
  const search = procedure.guides.search;
  if (search === undefined) return;
  if (search.toolId === undefined) {
    ctx.issues.error('search-without-tool:missing', at, {}, 'guides.search');
    return;
  }
  const tool = ctx.toolById.get(search.toolId);
  if (tool === undefined) {
    ctx.issues.error(
      'dangling-tool:guide-search',
      at,
      { tool: search.toolId },
      'guides.search.toolId',
    );
  } else if (tool.returns !== 'guides') {
    ctx.issues.error(
      'search-without-tool:not-guides',
      at,
      { tool: tool.id },
      'guides.search.toolId',
    );
  }
}

/**
 * 선택형 값의 이름(`labels`) 검사. 이름이 없는 선택지는 걸지 않는다.
 * `label-without-value`: 선택지(values)에 없는 값에 이름을 붙였다.
 * `ambiguous-value-label`: 이름이 다른 선택지의 값이나 다른 선택지의 이름과 같다.
 * 런타임의 `enumValueOf` 가 이름을 값으로 되돌릴 때 값이 하나로 정해지게 하려는 검사다.
 */
function checkValueLabels(
  ctx: DefinitionCheckContext,
  at: CheckTarget,
  name: string,
  need: ProcedureBookNeed,
): void {
  const labels = Object.entries(need.type.labels ?? {});
  const values = need.type.values ?? [];
  const path = formatDefinitionPath(['needs', name, 'type', 'labels']);
  const unknown = labels.filter(([value]) => !values.includes(value));
  if (unknown.length > 0) {
    ctx.issues.error(
      'label-without-value',
      at,
      { need: name, values: unknown.map(([value]) => value).join(', ') },
      path,
    );
  }
  // 이름 → 그 이름을 붙인 값 목록.
  const valuesByLabel = new Map<string, string[]>();
  for (const [value, label] of labels) {
    valuesByLabel.set(label, [...(valuesByLabel.get(label) ?? []), value]);
  }
  const sameAsOtherValue = (value: string, label: string): boolean =>
    values.some((other) => other !== value && other === label);
  const sameAsOtherLabel = (value: string, label: string): boolean =>
    (valuesByLabel.get(label) ?? []).some((other) => other !== value);
  const ambiguous = labels.filter(
    ([value, label]) =>
      sameAsOtherValue(value, label) || sameAsOtherLabel(value, label),
  );
  if (ambiguous.length > 0) {
    ctx.issues.error(
      'ambiguous-value-label',
      at,
      {
        need: name,
        labels: ambiguous
          .map(([value, label]) => `${value}=${label}`)
          .join(', '),
      },
      path,
    );
  }
}

/**
 * `default` 단계가 쓸 기본값을 읽을 수 있는가. runner 가 기본값을 읽을 때 쓰는 함수로 본다. 읽지 못하는 값은 실행할 때마다
 * 버려진다. `strict-default` 와 `enum-without-values` 가 이미 걸리는 값은 그쪽을 먼저 고쳐야 하므로 겹쳐 내지 않는다.
 * 근거: NERV `CLE-SOP-BOOK-CHECK-DEFINITION` 「읽을 수 없는 기본값」.
 */
function checkDefaultReadable(
  ctx: DefinitionCheckContext,
  at: CheckTarget,
  name: string,
  need: ProcedureBookNeed,
): void {
  if (need.default === undefined || !need.acquire.includes('default')) return;
  if (need.grounding === 'strict') return;
  if (need.type.kind === 'enum' && (need.type.values ?? []).length === 0) {
    return;
  }
  const checked = checkNeedSchema(need, need.default);
  if (checked.ok) return;
  const reason =
    checked.reason === 'empty' || checked.reason === 'enum'
      ? checked.reason
      : 'type';
  ctx.issues.error(
    `unreadable-default:${reason}`,
    at,
    { need: name },
    formatDefinitionPath(['needs', name, 'default']),
  );
}

/** 필요한 값 하나에 걸리는 검사. 그 값을 적은 절차에서 한 번만 본다. */
function checkOwnNeed(
  ctx: DefinitionCheckContext,
  at: CheckTarget,
  name: string,
  need: ProcedureBookNeed,
  internalNeeds: ReadonlySet<string>,
): void {
  const needPath = (...rest: (string | number)[]): string =>
    formatDefinitionPath(['needs', name, ...rest]);
  if (need.type.kind === 'enum' && (need.type.values ?? []).length === 0) {
    ctx.issues.error(
      'enum-without-values',
      at,
      { need: name },
      needPath('type'),
    );
  }
  if (need.type.kind === 'enum') checkValueLabels(ctx, at, name, need);
  if (need.grounding === 'strict') {
    const generated = need.acquire.filter(
      (step) => step === 'classify' || step === 'compose',
    );
    if (generated.length > 0) {
      ctx.issues.error(
        'strict-with-llm-acquire',
        at,
        { need: name, steps: generated.join(', ') },
        needPath('acquire'),
      );
    }
    if (need.acquire.includes('default')) {
      ctx.issues.error(
        'strict-default',
        at,
        { need: name },
        needPath('acquire'),
      );
    }
  }
  checkDefaultReadable(ctx, at, name, need);
  need.acquire.forEach((step, stepIndex) => {
    if (typeof step === 'string') return;
    const stepPath = needPath('acquire', stepIndex);
    const tool = ctx.toolById.get(step.api);
    if (tool === undefined) {
      ctx.issues.error(
        'dangling-tool:acquire',
        at,
        { need: name, tool: step.api },
        stepPath,
      );
      return;
    }
    if (tool.type !== 'read') {
      ctx.issues.error(
        'acquire-not-read',
        at,
        { need: name, tool: tool.id },
        stepPath,
      );
    }
    searchMisplaced(ctx, at, tool, stepPath);
    if (step.select === true && tool.access !== 'owner') {
      ctx.issues.error(
        'select-not-owner',
        at,
        { need: name, tool: tool.id },
        stepPath,
      );
    }
    checkToolFields(ctx, at, tool, step.params, (field) =>
      needPath('acquire', stepIndex, 'params', field),
    );
  });
  if (internalNeeds.has(name) && need.acquire.includes('ask')) {
    const asked = howIdentifierIsAsked(ctx, need);
    if (asked.how === 'list-and-lookup') {
      ctx.issues.warning(
        'ask-internal-identifier:list-and-lookup',
        at,
        { need: name, tools: asked.tools.join(', ') },
        needPath('acquire'),
      );
    } else if (asked.how !== 'list') {
      ctx.issues.warning(
        `ask-internal-identifier:${asked.how}`,
        at,
        { need: name },
        needPath('acquire'),
      );
    }
  }
}

/**
 * 내부용 필드를 읽는 값을 고객에게 어떻게 묻는가. 목록에서 고르는 단계가 있으면 가져온 목록이 있을 때 되묻기에 목록
 * 카드를 붙이므로 고객이 식별자를 적지 않는다(`list`). 획득 순서에 `extract` 도 있으면 고객이 글로 적은 식별자가 값이
 * 된다(`list-or-utterance`). 고르지 않는 단계가 내부용 필드를 함께 읽으면 `list-and-lookup` 이고 `tools` 가 그 단계들의
 * 계약이다. 목록에서 고르는 단계가 없으면 `identifier` 다. runner 가 실행하는 첫 `ask` 앞의 단계만 본다.
 */
function howIdentifierIsAsked(
  ctx: DefinitionCheckContext,
  need: ProcedureBookNeed,
):
  | { how: 'list' | 'list-or-utterance' | 'identifier' }
  | { how: 'list-and-lookup'; tools: string[] } {
  const beforeAsk = stepsBeforeAsk(need);
  const lookups = beforeAsk.filter((step) => typeof step !== 'string');
  if (!lookups.some((step) => step.select)) return { how: 'identifier' };
  const readsWithoutPicking = lookups.filter(
    (step) =>
      !step.select &&
      stepReadsInternalField(step, (id) => ctx.toolById.get(id)),
  );
  if (readsWithoutPicking.length > 0) {
    const tools = [...new Set(readsWithoutPicking.map((step) => step.api))];
    return { how: 'list-and-lookup', tools };
  }
  return {
    how: beforeAsk.includes('extract') ? 'list-or-utterance' : 'list',
  };
}

/** 원본 절차로 보는 검사 */
export function checkProcedureDefinitions(ctx: DefinitionCheckContext): void {
  const internalNeeds = needNamesReadingInternalField(ctx.definition);
  ctx.definition.procedures.forEach((procedure, index) => {
    const at = procedureTarget(index, procedure.id);
    checkProcedureLinks(ctx, at, procedure);
    checkConditionSyntax(ctx, at, procedure);
    checkAction(ctx, at, procedure);
    checkGuideSearch(ctx, at, procedure);
    for (const [name, need] of Object.entries(procedure.needs)) {
      checkOwnNeed(ctx, at, name, need, internalNeeds);
    }
  });

  for (const cycle of findPointerCycles(
    ctx.definition.procedures.map((procedure) => procedure.id),
    (id) => ctx.procedureById.get(id)?.extends,
    ctx.procedureOrder,
  )) {
    ctx.issues.error(
      'extends-cycle',
      procedureTarget(ctx.procedureOrder.get(cycle[0]) ?? 0, cycleLabel(cycle)),
      {},
    );
  }
}
