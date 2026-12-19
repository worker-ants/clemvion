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

/**
 * 절차의 정의 검사. 근거: NERV `CLE-SOP-BOOK-CHECK` 「정의 검사」. 원형은 agent-demo
 * `packages/core/src/snapshot/builder.ts` `check()` 의 모델별 검사와 컴파일 뒤 검사다.
 *
 * - 절차 자신의 필드만 보는 검사는 원본으로 본다. 필요한 값 하나에 걸리는 검사(조회 단계 계약 · `strict` · `enum`)도
 *   그 값을 적은 절차에서 한 번만 낸다. agent-demo 는 컴파일한 모든 자손에서 다시 냈다.
 * - 상속을 푼 뒤에야 알 수 있는 검사(필요한 값 이름 참조, 앞 절차 출력, 종료 조건)는 컴파일 결과로 보고
 *   `procedure-book-check-compiled.ts` 가 맡는다.
 *   상속받은 필요한 값에서 나온 발견은 이 절차에 고칠 자리가 없어서 `path` 를 싣지 않고 메시지에 상속한 절차를 적는다.
 */

const AUTOMATION_RANK = { auto: 0, confirm: 1, approve: 2 } as const;

/** 응답 경로의 첫 필드 이름. `items[0].id` 면 `items` 다. 빈 경로(출력 전체)면 없다. */
function firstField(path: string | undefined): string | undefined {
  if (path === undefined) return undefined;
  return /^[^.[\]]+/.exec(path)?.[0];
}

/** 출력 경로가 계약의 시스템 식별자(`internal: true`) 필드를 가리키는가. 객체 출력과 목록 행을 모두 본다. */
export function isInternalOutput(
  tool: ProcedureBookTool | undefined,
  path: string | undefined,
): boolean {
  const field = firstField(path);
  if (tool === undefined || field === undefined) return false;
  const output = Object.hasOwn(tool.output, field)
    ? tool.output[field]
    : undefined;
  const row =
    tool.rows !== undefined && Object.hasOwn(tool.rows, field)
      ? tool.rows[field]
      : undefined;
  return output?.internal === true || row?.internal === true;
}

/**
 * 시스템 식별자가 드는 필요한 값 이름. 절차 출력 · 결과 확인 조회 출력 · 조회 단계가 `internal` 필드를 가리킨다.
 * 요청 건의 값은 이름으로 이어지므로 이름으로 모은다.
 */
function internalNeedNames(ctx: DefinitionCheckContext): Set<string> {
  const names = new Set<string>();
  const addInternal = (
    tool: ProcedureBookTool | undefined,
    outputs: Record<string, string>,
  ): void => {
    for (const [name, path] of Object.entries(outputs)) {
      if (isInternalOutput(tool, path)) names.add(name);
    }
  };
  for (const procedure of ctx.definition.procedures) {
    const action = procedure.action;
    addInternal(
      action === undefined ? undefined : ctx.toolById.get(action.toolId),
      procedure.outputs,
    );
    if (action?.outcomeCheck !== undefined) {
      addInternal(
        ctx.toolById.get(action.outcomeCheck.toolId),
        action.outcomeCheck.outputs,
      );
    }
    for (const [name, need] of Object.entries(procedure.needs)) {
      for (const step of need.acquire) {
        if (
          typeof step !== 'string' &&
          isInternalOutput(ctx.toolById.get(step.api), step.path ?? step.pick)
        ) {
          names.add(name);
        }
      }
    }
  }
  return names;
}

function checkConditionSyntax(
  ctx: DefinitionCheckContext,
  at: CheckTarget,
  procedure: ProcedureBookProcedure,
): void {
  for (const message of validateProcedureBookCondition(
    procedure.condition,
    'condition',
  )) {
    ctx.issues.error('bad-condition', at, message, 'condition');
  }
  for (const message of validateProcedureBookCondition(
    procedure.terminal,
    'terminal',
  )) {
    ctx.issues.error('bad-terminal', at, message, 'terminal');
  }
  if (procedure.escalateTo !== undefined) {
    if (
      AUTOMATION_RANK[procedure.escalateTo.level] <=
      AUTOMATION_RANK[procedure.automation]
    ) {
      ctx.issues.error(
        'escalate-not-stricter',
        at,
        `올릴 자동화 수준이 지금 수준보다 높지 않습니다 (escalateTo.level: '${procedure.escalateTo.level}', automation: '${procedure.automation}')`,
        'escalateTo.level',
      );
    }
    for (const message of validateProcedureBookCondition(
      procedure.escalateTo.when,
      'escalateTo.when',
    )) {
      ctx.issues.error(
        'bad-escalate-condition',
        at,
        message,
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
      `상속할 절차를 찾을 수 없습니다 (extends: '${procedure.extends}')`,
      'extends',
    );
  }
  for (const next of procedure.next) {
    if (!ctx.procedureById.has(next)) {
      ctx.issues.error(
        'dangling-next',
        at,
        `다음 절차를 찾을 수 없습니다 (next: '${next}')`,
        'next',
      );
    }
  }
  const fallback = procedure.failure.onBusiness;
  if (fallback !== undefined && !ctx.procedureById.has(fallback)) {
    ctx.issues.error(
      'dangling-fallback',
      at,
      `업무 거절 때 옮겨 갈 절차를 찾을 수 없습니다 (failure.onBusiness: '${fallback}')`,
      'failure.onBusiness',
    );
  }
  for (const guideId of procedure.guides.inject) {
    if (!ctx.guideById.has(guideId)) {
      ctx.issues.error(
        'dangling-guide',
        at,
        `미리 넣을 안내 문서를 찾을 수 없습니다 (guides.inject: '${guideId}')`,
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
        `계약 '${tool.id}' 의 입력에 없는 필드입니다 ('${field}')`,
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
    ctx.issues.error(
      'search-tool-misplaced',
      at,
      `안내 문서 검색 계약은 이 자리에서 부를 수 없습니다. 검색은 guides.search 로만 합니다 ('${tool.id}')`,
      path,
    );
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
      'dangling-tool',
      at,
      `실행할 계약을 찾을 수 없습니다 (action.toolId: '${action.toolId}')`,
      'action.toolId',
    );
  } else {
    if (tool.type !== action.type) {
      ctx.issues.error(
        'action-type-mismatch',
        at,
        `실행 종류가 계약과 다릅니다 (action.type: '${action.type}', 계약 '${tool.id}': '${tool.type}')`,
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
    ctx.issues.error(
      'cud-without-hitl',
      at,
      `상태를 바꾸는 실행은 자동화 수준이 고객 확인(confirm)이나 승인(approve)이어야 합니다`,
      'automation',
    );
  }
  if (
    mutating &&
    procedure.failure.retries > 0 &&
    action.idempotencyKey.length === 0
  ) {
    ctx.issues.error(
      'retry-without-idempotency',
      at,
      `상태를 바꾸는 실행을 다시 시도하는데 대상 키(action.idempotencyKey)가 없습니다`,
      'action.idempotencyKey',
    );
  }

  const check = action.outcomeCheck;
  if (check === undefined) return;
  if (action.type === 'read') {
    ctx.issues.error(
      'outcome-check-on-read',
      at,
      `읽기(read) 실행에는 결과 확인 조회(outcomeCheck)를 둘 수 없습니다`,
      'action.outcomeCheck',
    );
  }
  const checkTool = ctx.toolById.get(check.toolId);
  if (checkTool === undefined) {
    ctx.issues.error(
      'dangling-tool',
      at,
      `결과 확인 계약을 찾을 수 없습니다 (action.outcomeCheck.toolId: '${check.toolId}')`,
      'action.outcomeCheck.toolId',
    );
  } else {
    if (checkTool.type !== 'read') {
      ctx.issues.error(
        'outcome-check-not-read',
        at,
        `결과 확인 계약은 읽기(read) 계약이어야 합니다 ('${checkTool.id}': '${checkTool.type}')`,
        'action.outcomeCheck.toolId',
      );
    }
    searchMisplaced(ctx, at, checkTool, 'action.outcomeCheck.toolId');
    checkToolFields(ctx, at, checkTool, check.params, (field) =>
      formatDefinitionPath(['action', 'outcomeCheck', 'params', field]),
    );
  }
  for (const message of validateProcedureBookCondition(
    check.succeeded,
    'action.outcomeCheck.succeeded',
  )) {
    ctx.issues.error(
      'bad-outcome-condition',
      at,
      message,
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
    ctx.issues.error(
      'search-without-tool',
      at,
      `안내 문서 검색에 부를 계약(guides.search.toolId)이 없습니다`,
      'guides.search',
    );
    return;
  }
  const tool = ctx.toolById.get(search.toolId);
  if (tool === undefined) {
    ctx.issues.error(
      'dangling-tool',
      at,
      `안내 문서 검색 계약을 찾을 수 없습니다 (guides.search.toolId: '${search.toolId}')`,
      'guides.search.toolId',
    );
  } else if (tool.returns !== 'guides') {
    ctx.issues.error(
      'search-without-tool',
      at,
      `안내 문서 검색 계약(returns: guides)이 아닙니다 ('${tool.id}')`,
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
      `선택지(values)에 없는 값에 이름을 붙였습니다 (needs.${name}: ${unknown.map(([value]) => value).join(', ')})`,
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
      `이름이 다른 선택지의 값이나 이름과 같습니다 (needs.${name}: ${ambiguous.map(([value, label]) => `${value}=${label}`).join(', ')})`,
      path,
    );
  }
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
      `선택형(enum)인데 선택지(values)가 없습니다 (needs.${name})`,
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
        `엄격한 참조값(strict)에 LLM 이 값을 만드는 단계가 있습니다 (needs.${name}: ${generated.join(', ')})`,
        needPath('acquire'),
      );
    }
    if (need.acquire.includes('default')) {
      ctx.issues.error(
        'strict-default',
        at,
        `엄격한 참조값(strict)에 기본값 단계가 있습니다 (needs.${name})`,
        needPath('acquire'),
      );
    }
  }
  need.acquire.forEach((step, stepIndex) => {
    if (typeof step === 'string') return;
    const stepPath = needPath('acquire', stepIndex);
    const tool = ctx.toolById.get(step.api);
    if (tool === undefined) {
      ctx.issues.error(
        'dangling-tool',
        at,
        `조회 단계의 계약을 찾을 수 없습니다 (needs.${name}: '${step.api}')`,
        stepPath,
      );
      return;
    }
    if (tool.type !== 'read') {
      ctx.issues.error(
        'acquire-not-read',
        at,
        `조회 단계의 계약은 읽기(read) 계약이어야 합니다 (needs.${name}: '${tool.id}')`,
        stepPath,
      );
    }
    searchMisplaced(ctx, at, tool, stepPath);
    if (step.select === true && tool.access !== 'owner') {
      ctx.issues.error(
        'select-not-owner',
        at,
        `목록에서 고르는 조회 단계는 소유자 계약(access: owner)만 쓸 수 있습니다 (needs.${name}: '${tool.id}')`,
        stepPath,
      );
    }
    checkToolFields(ctx, at, tool, step.params, (field) =>
      needPath('acquire', stepIndex, 'params', field),
    );
  });
  if (internalNeeds.has(name) && need.acquire.includes('ask')) {
    ctx.issues.warning(
      'ask-internal-identifier',
      at,
      `고객이 알 수 없는 시스템 식별자를 고객에게 묻습니다. 조회 단계로 채우세요 (needs.${name})`,
      needPath('acquire'),
    );
  }
}

/** 원본 절차로 보는 검사 */
export function checkProcedureDefinitions(ctx: DefinitionCheckContext): void {
  const internalNeeds = internalNeedNames(ctx);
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
      `상속(extends) 관계가 순환합니다. 이 절차들과 이들을 상속하는 절차는 컴파일에서 빠집니다`,
    );
  }
}
