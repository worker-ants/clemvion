import type {
  BindingParamValue,
  ProcedureBookBinding,
  ValueExpression,
} from '../book';
import type { SopValueSource } from './sop-tool.types';

/**
 * 바인딩 값 식 풀이. 정본은 NERV `CLE-SOP-TOOL-STEPS` 「값 식」 · 「배열 · 객체 입력」이다.
 *
 * 값 식은 값 하나 전체를 차지한다. 문자열 중간의 `$` 는 리터럴 글자다.
 */

/** 승인 검사가 먼저 거르는 바인딩 결함. 실행기는 `auth`(`SOP_TOOL_BINDING_INVALID`)로 바꾼다. */
export class SopBindingInvalidError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'SopBindingInvalidError';
  }
}

/**
 * 규격은 맞지만 이 바인딩으로는 보낼 수 없는 입력 값이다. 실행기는 `invalid_input` 으로 바꾸고 `field` 와 `reason` 만
 * 로그에 남긴다. 그래서 값은 싣지 않는다.
 */
export class SopBindingInputError extends Error {
  constructor(
    readonly field: string,
    readonly reason: string,
  ) {
    super(`input "${field}" is not usable: ${reason}`);
    this.name = 'SopBindingInputError';
  }
}

export const PRINCIPAL_USER_ID_EXPRESSION = '$principal.userId';
const INPUT_PREFIX = '$input.';

export interface ValueExpressionContext {
  /** 계약 입력 규격에 있는 필드 이름. 값이 없는 선택 입력도 든다. */
  inputFields: ReadonlySet<string>;
  /** 규격 검사를 통과한 인자 값. 값이 없는 선택 입력은 키가 없다. */
  input: Readonly<Record<string, unknown>>;
  /** 인자마다의 값 출처. 이메일의 받는 주소가 본다. 없으면 출처를 모르는 값이라 받는 주소로 쓰지 않는다. */
  inputSources?: Readonly<Record<string, SopValueSource | undefined>>;
  principalUserId: string | null;
}

/** 값 식을 푼 값. `absent` 는 값이 없는 선택 입력이라 그 키를 빼야 한다는 뜻이다. */
export type ResolvedValue =
  { kind: 'value'; value: unknown } | { kind: 'absent' };

const ABSENT: ResolvedValue = { kind: 'absent' };

/** `$input.<필드>` 가 가리키는 필드 이름. 다른 값 식과 리터럴이면 null 이다. */
export function inputFieldOf(expression: ValueExpression): string | null {
  return typeof expression === 'string' && expression.startsWith(INPUT_PREFIX)
    ? expression.slice(INPUT_PREFIX.length)
    : null;
}

/** 문자열은 그대로, 숫자는 10진 문자열, 불리언은 `true` · `false`. 그 밖의 값은 바인딩 결함이다. */
export function stringifyScalar(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  throw new SopBindingInvalidError('value is not a scalar');
}

export function resolveValueExpression(
  expression: ValueExpression,
  ctx: ValueExpressionContext,
): ResolvedValue {
  if (typeof expression !== 'string' || !expression.startsWith('$')) {
    return { kind: 'value', value: expression };
  }
  if (expression.startsWith('$$')) {
    return { kind: 'value', value: expression.slice(1) };
  }
  if (expression === PRINCIPAL_USER_ID_EXPRESSION) {
    // principal 이 없으면 2단계가 이미 `not_found` 로 끝냈다. 여기 닿으면 순서가 어긋난 것이다.
    if (ctx.principalUserId === null) {
      throw new SopBindingInvalidError(
        '$principal.userId used without principal',
      );
    }
    return { kind: 'value', value: ctx.principalUserId };
  }
  const field = inputFieldOf(expression);
  if (field !== null) {
    if (!ctx.inputFields.has(field)) {
      throw new SopBindingInvalidError(
        `$input field "${field}" is not in the contract input`,
      );
    }
    return Object.prototype.hasOwnProperty.call(ctx.input, field)
      ? { kind: 'value', value: ctx.input[field] }
      : ABSENT;
  }
  throw new SopBindingInvalidError('unknown value expression form');
}

/**
 * JSON 값의 잎마다 값 식을 푼다. 배열 · 객체의 모양은 적힌 그대로 둔다.
 *
 * - 값이 없는 선택 입력인 잎은 그 키를 뺀다. 배열 원소 안의 키도 같다. 빼서 빈 객체가 된 상위 키는 남긴다.
 * - 배열 원소 자체가 값이 없는 잎이면 그 원소를 뺀다. 스펙은 키만 말하지만 `null` 같은 값을 지어 넣지 않으려는 것이다.
 */
export function resolveBindingJson(
  value: BindingParamValue,
  ctx: ValueExpressionContext,
): ResolvedValue {
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    for (const item of value) {
      const resolved = resolveBindingJson(item, ctx);
      if (resolved.kind === 'value') out.push(resolved.value);
    }
    return { kind: 'value', value: out };
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      const resolved = resolveBindingJson(item, ctx);
      if (resolved.kind === 'value') out[key] = resolved.value;
    }
    return { kind: 'value', value: out };
  }
  return resolveValueExpression(value, ctx);
}

/** JSON 값 어디엔가 `$principal.userId` 가 있는가. */
function jsonUsesPrincipal(value: BindingParamValue | undefined): boolean {
  if (value === undefined) return false;
  if (Array.isArray(value)) return value.some(jsonUsesPrincipal);
  if (value !== null && typeof value === 'object') {
    return Object.values(value).some(jsonUsesPrincipal);
  }
  return value === PRINCIPAL_USER_ID_EXPRESSION;
}

/**
 * 바인딩이 `$principal.userId` 를 어디엔가 쓰는가. 2단계의 principal 필요 판정이 쓴다
 * (`CLE-SOP-TOOL-OWNER` 「2단계 순서」).
 */
export function bindingUsesPrincipal(binding: ProcedureBookBinding): boolean {
  const ownerParams = binding.owner?.params;
  if (ownerParams && jsonUsesPrincipal(ownerParams)) return true;
  // 서비스를 더하면 돌려주는 값이 없다는 타입 오류가 난다.
  switch (binding.service) {
    case 'http': {
      const params = binding.params;
      return (
        jsonUsesPrincipal(params?.path) ||
        jsonUsesPrincipal(params?.query) ||
        jsonUsesPrincipal(params?.body)
      );
    }
    case 'cafe24':
    case 'makeshop':
      return jsonUsesPrincipal(binding.params);
    case 'email': {
      const { to, subject, text } = binding.params;
      return jsonUsesPrincipal([...to, subject, text]);
    }
    case 'webhook':
      return jsonUsesPrincipal(binding.params.body);
  }
}
