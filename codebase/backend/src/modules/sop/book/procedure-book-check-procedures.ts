import type { CompiledProcedure } from './procedure-book-compile';
import {
  type CompiledEntry,
  type DefinitionCheckContext,
  PRINCIPAL_USER_ID_PARAM,
  cycleLabel,
  findPointerCycles,
  procedureTarget,
} from './procedure-book-check-context';
import type { CheckTarget } from './procedure-book-check-issues';
import {
  COLLECTED_VARIABLE_PREFIX,
  PRINCIPAL_VARIABLE,
  procedureBookConditionFields,
  validateProcedureBookCondition,
} from './procedure-book-condition';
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
 * - 상속을 푼 뒤에야 알 수 있는 검사(필요한 값 이름 참조, 앞 절차 출력, 종료 조건)는 컴파일 결과로 본다.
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

/**
 * 절차마다 앞선 절차가 남긴 출력 이름. 앞선 절차의 출력은 요청 건에 남으므로 `next` 로 간접적으로 닿는 것까지 센다.
 * 결과 확인 조회의 `outputs` 도 실행된 것으로 볼 때 절차 출력 대신 남으므로 센다.
 */
export function upstreamOutputNames(
  compiled: readonly CompiledEntry[],
): Map<string, Set<string>> {
  const upstream = new Map<string, Set<string>>();
  for (let grew = true; grew;) {
    grew = false;
    for (const { compiled: procedure } of compiled) {
      const carried = [
        ...Object.keys(procedure.outputs),
        ...Object.keys(procedure.action?.outcomeCheck?.outputs ?? {}),
        ...(upstream.get(procedure.id) ?? []),
      ];
      for (const next of procedure.next) {
        const names = upstream.get(next) ?? new Set<string>();
        const before = names.size;
        for (const name of carried) names.add(name);
        if (names.size !== before) grew = true;
        upstream.set(next, names);
      }
    }
  }
  return upstream;
}

/** `{ '!!': { var } }` · `{ has }` 와 그 `and` 에서 변수 이름을 뽑는다. 다른 모양이 섞이면 null 이다. */
function presenceAtoms(rule: unknown): string[] | null {
  if (rule === null || typeof rule !== 'object' || Array.isArray(rule)) {
    return null;
  }
  const entries = Object.entries(rule as Record<string, unknown>);
  if (entries.length !== 1) return null;
  const [operator, args] = entries[0];
  const first: unknown = Array.isArray(args) ? args[0] : args;
  if (operator === 'and' && Array.isArray(args)) {
    const parts = args.map(presenceAtoms);
    return parts.every((part): part is string[] => part !== null)
      ? parts.flat()
      : null;
  }
  if (
    operator === '!!' &&
    first !== null &&
    typeof first === 'object' &&
    typeof (first as { var?: unknown }).var === 'string'
  ) {
    return [(first as { var: string }).var];
  }
  if (operator === 'has' && typeof first === 'string') return [first];
  return null;
}

/**
 * 종료 조건이 실행에 성공하면 늘 참인가. 늘 채워지는 값(필수 필요한 값, 계약이 늘 돌려주는 출력, principal 필드)에
 * 대한 `!!` · `has` 와 그 `and` 뿐이면 그렇다. 판단하지 못하는 식은 아니라고 본다(경고를 지어내지 않는다).
 */
export function terminalAlwaysTrueAfterSuccess(
  procedure: CompiledProcedure,
  tool: ProcedureBookTool | undefined,
): boolean {
  const atoms = presenceAtoms(procedure.terminal);
  if (atoms === null || atoms.length === 0) return false;
  return atoms.every((variable) => {
    if (variable.startsWith(`${PRINCIPAL_VARIABLE}.`)) return true;
    const name = variable.startsWith(COLLECTED_VARIABLE_PREFIX)
      ? variable.slice(COLLECTED_VARIABLE_PREFIX.length)
      : variable;
    if (Object.hasOwn(procedure.needs, name) && procedure.needs[name].required)
      return true;
    if (!Object.hasOwn(procedure.outputs, name)) return false;
    const path = procedure.outputs[name];
    const field =
      tool !== undefined && Object.hasOwn(tool.output, path)
        ? tool.output[path]
        : undefined;
    return field !== undefined && field.optional !== true;
  });
}

/** 값을 얻을 단계가 있는가. `ask` 는 되묻기만 하고 답을 받아 적는 것은 `extract` 다. */
function canFill(need: ProcedureBookNeed): boolean {
  return need.acquire.some(
    (step) =>
      typeof step !== 'string' ||
      step === 'extract' ||
      step === 'compose' ||
      (step === 'classify' && (need.type.values ?? []).length > 0) ||
      (step === 'default' && need.default !== undefined),
  );
}

/** 상속받은 필요한 값이면 그 값을 적은 가장 가까운 조상 절차 ID */
function needOrigin(
  ctx: DefinitionCheckContext,
  entry: CompiledEntry,
  name: string,
): string | undefined {
  if (Object.hasOwn(entry.source.needs, name)) return undefined;
  return [...entry.compiled.inheritedFrom].reverse().find((id) => {
    const ancestor = ctx.procedureById.get(id);
    return ancestor !== undefined && Object.hasOwn(ancestor.needs, name);
  });
}

function checkParamSources(
  ctx: DefinitionCheckContext,
  at: CheckTarget,
  entry: CompiledEntry,
): void {
  const procedure = entry.compiled;
  const known = (value: string): boolean =>
    value === PRINCIPAL_USER_ID_PARAM || Object.hasOwn(procedure.needs, value);
  const report = (value: string, where: string, path?: string): void => {
    ctx.issues.error(
      'unknown-param-source',
      at,
      `입력 값 '${value}' 가 필요한 값 이름도 ${PRINCIPAL_USER_ID_PARAM} 도 아닙니다 (${where})`,
      path,
    );
  };
  const action = procedure.action;
  if (action !== undefined) {
    for (const [field, value] of Object.entries(action.params)) {
      const path = formatDefinitionPath(['action', 'params', field]);
      if (!known(value)) report(value, path, path);
    }
    for (const key of action.idempotencyKey) {
      if (!Object.hasOwn(procedure.needs, key)) {
        ctx.issues.error(
          'unknown-idempotency-field',
          at,
          `대상 키 항목이 필요한 값에 없습니다 ('${key}')`,
          'action.idempotencyKey',
        );
      }
    }
    for (const [field, value] of Object.entries(
      action.outcomeCheck?.params ?? {},
    )) {
      const path = formatDefinitionPath([
        'action',
        'outcomeCheck',
        'params',
        field,
      ]);
      if (!known(value)) report(value, path, path);
    }
  }
  for (const [name, need] of Object.entries(procedure.needs)) {
    const origin = needOrigin(ctx, entry, name);
    need.acquire.forEach((step, stepIndex) => {
      if (typeof step === 'string') return;
      for (const [field, value] of Object.entries(step.params ?? {})) {
        if (known(value)) continue;
        const path = formatDefinitionPath([
          'needs',
          name,
          'acquire',
          stepIndex,
          'params',
          field,
        ]);
        if (origin === undefined) report(value, path, path);
        else report(value, `${path}, 상속: '${origin}'`);
      }
    });
  }
}

function checkFieldReferences(
  ctx: DefinitionCheckContext,
  at: CheckTarget,
  entry: CompiledEntry,
  upstream: ReadonlySet<string>,
  classProperties: ReadonlySet<string>,
): void {
  const procedure = entry.compiled;
  const collected = (name: string): boolean =>
    Object.hasOwn(procedure.needs, name) || upstream.has(name);
  const ownFields = procedureBookConditionFields(entry.source.condition);
  for (const field of procedureBookConditionFields(procedure.condition)) {
    if (collected(field) || classProperties.has(field)) continue;
    ctx.issues.warning(
      'condition-unknown-field',
      at,
      `조건이 읽는 항목이 필요한 값 · 앞 절차 출력 · 클래스 속성 어디에도 없습니다 ('${field}')`,
      ownFields.has(field) ? 'condition' : undefined,
    );
  }
  if (procedure.escalateTo !== undefined) {
    for (const field of procedureBookConditionFields(
      procedure.escalateTo.when,
    )) {
      if (collected(field)) continue;
      ctx.issues.warning(
        'escalate-unknown-field',
        at,
        `자동화 수준을 올리는 조건이 읽는 항목이 필요한 값 · 앞 절차 출력에 없습니다 ('${field}'). 값이 없으면 늘 올라갑니다`,
        'escalateTo.when',
      );
    }
  }
  for (const [name, need] of Object.entries(procedure.needs)) {
    if (!need.required || upstream.has(name) || canFill(need)) continue;
    const origin = needOrigin(ctx, entry, name);
    ctx.issues.warning(
      'unfillable-need',
      at,
      `필수 값인데 얻을 단계가 없습니다. 추출(extract) · 조회 · 작성(compose) · 값 있는 분류 · 값 있는 기본값 단계나 앞 절차 출력을 더하세요 (needs.${name}${origin === undefined ? '' : `, 상속: '${origin}'`})`,
      origin === undefined
        ? formatDefinitionPath(['needs', name, 'acquire'])
        : undefined,
    );
  }
}

/** 상속을 푼 결과로 보는 검사. 상속 순환에 걸린 절차는 보지 않는다. */
export function checkCompiledProcedures(ctx: DefinitionCheckContext): void {
  const upstream = upstreamOutputNames(ctx.compiled);
  const classProperties = new Set(
    ctx.definition.ontology.classes.flatMap((item) => item.properties),
  );
  for (const entry of ctx.compiled) {
    const procedure = entry.compiled;
    const at = procedureTarget(entry.index, procedure.id);
    checkParamSources(ctx, at, entry);
    checkFieldReferences(
      ctx,
      at,
      entry,
      upstream.get(procedure.id) ?? new Set(),
      classProperties,
    );
    const tool =
      procedure.action === undefined
        ? undefined
        : ctx.toolById.get(procedure.action.toolId);
    if (
      procedure.next.length > 0 &&
      procedure.terminal !== undefined &&
      terminalAlwaysTrueAfterSuccess(procedure, tool)
    ) {
      ctx.issues.warning(
        'terminal-before-next',
        at,
        `다음 절차(next)가 있는데 종료 조건이 실행에 성공하면 늘 참이라 다음 절차로 넘어가지 않습니다. 종료 조건을 지우거나 다음 절차를 빼세요`,
        'terminal',
      );
    }
    if (
      procedure.condition !== undefined &&
      !procedure.unavailable &&
      !ctx.extendedIds.has(procedure.id)
    ) {
      ctx.issues.warning(
        'missing-unavailable',
        at,
        `조건은 있지만 불가 사유(unavailable)가 없습니다. 조건 때문에 고를 수 없을 때 고객에게 이유를 안내하지 못합니다`,
        'unavailable',
      );
    }
  }
}
