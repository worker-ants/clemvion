import { stepsBeforeAsk } from './procedure-book-acquire-steps';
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
  ProcedureBookProcedure,
  ProcedureBookTool,
} from './procedure-book-definition.schema';
import { formatDefinitionPath } from './procedure-book-errors';

/**
 * 상속을 푼 절차의 정의 검사: 입력 값 출처, 필요한 값 이름 참조, 앞 절차 출력, 종료 조건, 불가 사유.
 * 근거: NERV `CLE-SOP-BOOK-CHECK` 「정의 검사」. 원본 절차로 보는 검사는 `procedure-book-check-procedures.ts` 가 맡는다.
 * 상속받은 필요한 값에서 나온 발견은 이 절차에 고칠 자리가 없어서 `path` 를 싣지 않고 설명에 상속한 절차를 적는다
 * (`params.origin`). 그래서 문장 키가 `<코드>:own` 과 `<코드>:inherited` 둘이다.
 */

/**
 * 절차가 남기는 출력 이름. runner 는 action 을 끝낼 때만 출력을 값으로 넣으므로 action 이 없는 절차의 `outputs` 는 세지
 * 않는다. 결과 확인 조회의 `outputs` 도 실행된 것으로 볼 때 절차 출력 대신 남으므로 센다.
 */
function outputNames(
  procedure: Pick<ProcedureBookProcedure, 'action' | 'outputs'>,
): string[] {
  if (procedure.action === undefined) return [];
  return [
    ...Object.keys(procedure.outputs),
    ...Object.keys(procedure.action.outcomeCheck?.outputs ?? {}),
  ];
}

/** 절차마다 앞선 절차가 남긴 출력 이름. 앞선 절차의 출력은 요청 건에 남으므로 `next` 로 간접적으로 닿는 것까지 센다. */
export function upstreamOutputNames(
  compiled: readonly CompiledEntry[],
): Map<string, Set<string>> {
  const upstream = new Map<string, Set<string>>();
  for (let grew = true; grew;) {
    grew = false;
    for (const { compiled: procedure } of compiled) {
      const carried = [
        ...outputNames(procedure),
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

/**
 * 값을 얻을 단계가 있는가. `ask` 는 되묻기만 하고 답을 받아 적는 것은 `extract` 다. runner 는 `ask` 에서 멈추므로 그 뒤의
 * 단계는 세지 않는다.
 */
function canFill(need: ProcedureBookNeed): boolean {
  return stepsBeforeAsk(need).some(
    (step) =>
      typeof step !== 'string' ||
      step === 'extract' ||
      step === 'compose' ||
      (step === 'classify' && (need.type.values ?? []).length > 0) ||
      (step === 'default' && need.default !== undefined),
  );
}

/**
 * 절차집 어딘가에서 요청 건의 값이 되는 이름. 값은 다음 절차까지 이름으로 이어지므로 절차를 가리지 않고 모은다. 확인 카드는
 * 이미 있는 값만 보여 주므로 `action.params` 는 채우는 길이 아니다. 상속한 값은 조상 절차에서 센다.
 */
function fillableNames(
  procedures: readonly ProcedureBookProcedure[],
): Set<string> {
  return new Set(
    procedures.flatMap((procedure) => [
      ...Object.keys(procedure.needs).filter((name) =>
        canFill(procedure.needs[name]),
      ),
      ...outputNames(procedure),
    ]),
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
      if (origin === undefined) {
        ctx.issues.error('unknown-param-source:own', at, { value, path }, path);
      } else {
        ctx.issues.error('unknown-param-source:inherited', at, {
          value,
          path,
          origin,
        });
      }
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
          { key },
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
      { field },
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
        { field },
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
      if (kind === 'shadowed') {
        const code = 'compose-conversation-shadows-need';
        if (origin === undefined) {
          ctx.issues.warning(`${code}:own`, at, { path }, path);
        } else {
          ctx.issues.warning(`${code}:inherited`, at, { path, origin });
        }
        return;
      }
      if (origin === undefined) {
        ctx.issues.warning(
          'compose-unknown-source:own',
          at,
          { source, path },
          path,
        );
      } else {
        ctx.issues.warning('compose-unknown-source:inherited', at, {
          source,
          path,
          origin,
        });
      }
    });
  }
  for (const [name, need] of Object.entries(procedure.needs)) {
    if (!need.required || upstream.has(name) || canFill(need)) continue;
    const origin = needOrigin(ctx, entry, name);
    if (origin === undefined) {
      ctx.issues.warning(
        'unfillable-need:own',
        at,
        { need: name },
        formatDefinitionPath(['needs', name, 'acquire']),
      );
    } else {
      ctx.issues.warning('unfillable-need:inherited', at, {
        need: name,
        origin,
      });
    }
  }
}

/** 상속을 푼 결과로 보는 검사. 상속 순환에 걸린 절차는 보지 않는다. */
export function checkCompiledProcedures(ctx: DefinitionCheckContext): void {
  const upstream = upstreamOutputNames(ctx.compiled);
  const fillable = fillableNames(ctx.definition.procedures);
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
      ctx.issues.warning('terminal-before-next', at, {}, 'terminal');
    }
    for (const field of procedureBookConditionFields(procedure.terminal)) {
      if (fillable.has(field)) continue;
      ctx.issues.warning(
        'terminal-unfillable-field',
        at,
        { field },
        'terminal',
      );
    }
    if (
      procedure.condition !== undefined &&
      !procedure.unavailable &&
      !ctx.extendedIds.has(procedure.id)
    ) {
      ctx.issues.warning('missing-unavailable', at, {}, 'unavailable');
    }
  }
}
