import type { CompiledProcedure } from './procedure-book-compile';
import {
  type CompiledEntry,
  type DefinitionCheckContext,
  PRINCIPAL_USER_ID_PARAM,
  procedureTarget,
} from './procedure-book-check-context';
import type { CheckTarget } from './procedure-book-check-issues';
import {
  COLLECTED_VARIABLE_PREFIX,
  COMPOSE_CONVERSATION_SOURCE,
  composeSourceValueName,
  PRINCIPAL_VARIABLE,
  procedureBookConditionFields,
} from './procedure-book-condition';
import type {
  ProcedureBookNeed,
  ProcedureBookTool,
} from './procedure-book-definition.schema';
import { formatDefinitionPath } from './procedure-book-errors';

/**
 * 상속을 푼 절차의 정의 검사: 입력 값 출처, 필요한 값 이름 참조, 앞 절차 출력, 종료 조건, 불가 사유.
 * 근거: NERV `CLE-SOP-BOOK-CHECK` 「정의 검사」. 원본 절차로 보는 검사는 `procedure-book-check-procedures.ts` 가 맡는다.
 * 상속받은 필요한 값에서 나온 발견은 이 절차에 고칠 자리가 없어서 `path` 를 싣지 않고 메시지에 상속한 절차를 적는다.
 */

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
  /** `params` 의 값이 필요한 값 이름 · principal ID 인지 본다. 상속받은 값은 고칠 자리가 없어 `path` 를 싣지 않는다. */
  const checkParams = (
    params: Readonly<Record<string, string>>,
    base: readonly (string | number)[],
    origin?: string,
  ): void => {
    for (const [field, value] of Object.entries(params)) {
      if (known(value)) continue;
      const path = formatDefinitionPath([...base, field]);
      ctx.issues.error(
        'unknown-param-source',
        at,
        `입력 값 '${value}' 가 필요한 값 이름도 ${PRINCIPAL_USER_ID_PARAM} 도 아닙니다 (${
          origin === undefined ? path : `${path}, 상속: '${origin}'`
        })`,
        origin === undefined ? path : undefined,
      );
    }
  };
  const action = procedure.action;
  if (action !== undefined) {
    checkParams(action.params, ['action', 'params']);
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
    checkParams(action.outcomeCheck?.params ?? {}, [
      'action',
      'outcomeCheck',
      'params',
    ]);
  }
  for (const [name, need] of Object.entries(procedure.needs)) {
    const origin = needOrigin(ctx, entry, name);
    need.acquire.forEach((step, stepIndex) => {
      if (typeof step === 'string') return;
      checkParams(
        step.params ?? {},
        ['needs', name, 'acquire', stepIndex, 'params'],
        origin,
      );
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
    const origin = needOrigin(ctx, entry, name);
    // 예약어 `conversation` 은 대화 기록이라 같은 이름의 값을 가린다. 그 값 자신의 작성 재료는 대화 기록으로 읽는다.
    const shadowsValue =
      name !== COMPOSE_CONVERSATION_SOURCE &&
      collected(COMPOSE_CONVERSATION_SOURCE);
    (need.compose?.from ?? []).forEach((source, index) => {
      const valueName = composeSourceValueName(source);
      const kind: 'shadowed' | 'unknown' | 'ok' =
        valueName === null
          ? shadowsValue
            ? 'shadowed'
            : 'ok'
          : collected(valueName)
            ? 'ok'
            : 'unknown';
      if (kind === 'ok') return;
      const path = formatDefinitionPath([
        'needs',
        name,
        'compose',
        'from',
        index,
      ]);
      const where = origin === undefined ? path : `${path}, 상속: '${origin}'`;
      const issuePath = origin === undefined ? path : undefined;
      if (kind === 'shadowed') {
        ctx.issues.warning(
          'compose-conversation-shadows-need',
          at,
          `작성 재료 항목 '${COMPOSE_CONVERSATION_SOURCE}' 은 대화 기록이라 이름이 ${COMPOSE_CONVERSATION_SOURCE} 인 값이 재료에 들어가지 않습니다. 그 값을 재료로 쓰려면 '${COLLECTED_VARIABLE_PREFIX}${COMPOSE_CONVERSATION_SOURCE}' 으로 적으세요 (${where})`,
          issuePath,
        );
        return;
      }
      ctx.issues.warning(
        'compose-unknown-source',
        at,
        `작성 재료 항목이 대화 기록(conversation)도 아니고 필요한 값 · 앞 절차 출력에도 없어서 재료에서 빠집니다 ('${source}', ${where})`,
        issuePath,
      );
    });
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
