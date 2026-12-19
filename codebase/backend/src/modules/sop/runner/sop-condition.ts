/**
 * 절차집 조건식(JSONLogic 부분집합)의 3값 평가기. 문법은 NERV `CLE-SOP-BOOK-SCHEMA` 「조건식」, 변수 이름 공간과
 * 미확정 규칙은 `CLE-SOP-TURN-CASE` 「조건식 변수」가 정한다.
 *
 * - `collected.<이름>` 과 접두어 없는 이름은 요청 건이 수집한 필요 값이다. 없으면 null 이다.
 * - 조건이 읽는 필요 값 가운데 하나라도 없으면 미확정(`undecided`)이다. 값의 유무를 묻는 `missing` · `has` 만
 *   값이 없어도 참이나 거짓을 낸다.
 * - `output.<필드>` 는 결과 확인 조회의 출력이다. `outcomeCheck.succeeded` 에서만 넘긴다.
 * - `principal` · `principal.<필드>` 는 턴 맥락의 principal 이다. 없으면 null 이다.
 *
 * 미확정을 어떻게 다룰지는 조건을 쓰는 자리가 정한다. 이 평가기는 판정만 한다.
 */
import { isPrincipalVariable } from '../book/procedure-book-condition';
import type { SopCaseValue, SopPrincipal } from './sop-runner.types';
import { valueText } from './sop-values';

export type SopConditionVerdict = 'true' | 'false' | 'undecided';

export interface SopConditionInput {
  /** 요청 건의 값 */
  values: Record<string, SopCaseValue>;
  principal: SopPrincipal | null;
  /** `daysSince` 의 오늘. `Clock` 포트의 시각이다. */
  now: Date;
  /** 결과 확인 조회의 출력. `outcomeCheck.succeeded` 에서만 준다. */
  output?: Record<string, unknown> | null;
}

export interface SopConditionResult {
  verdict: SopConditionVerdict;
  /** 미확정의 원인이 된 없는 필요 값 이름 */
  missing: string[];
  /**
   * 조건이 참조한 필요 값 가운데 있는 값. 거절 설명에 쓴다. 내부용 값도 들어 있다. 응답 작성 재료에 실을 때는
   * 내부용 값을 뺀다(`visibleReferencedValues`).
   */
  referenced: Record<string, unknown>;
}

const COLLECTED_PREFIX = 'collected.';
const OUTPUT_PREFIX = 'output.';
const DAY_MS = 86_400_000;

/** 평가를 멈추고 미확정으로 끝낸다 */
class Undecided extends Error {}

type Resolved =
  | { kind: 'need'; name: string }
  | { kind: 'output'; field: string }
  | { kind: 'principal'; path: string[] };

function resolveVariable(name: string): Resolved {
  if (isPrincipalVariable(name)) {
    return { kind: 'principal', path: name.split('.').slice(1) };
  }
  if (name.startsWith(OUTPUT_PREFIX)) {
    return { kind: 'output', field: name.slice(OUTPUT_PREFIX.length) };
  }
  return {
    kind: 'need',
    name: name.startsWith(COLLECTED_PREFIX)
      ? name.slice(COLLECTED_PREFIX.length)
      : name,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function operatorOf(rule: unknown): string | null {
  if (!isPlainObject(rule)) return null;
  const keys = Object.keys(rule);
  return keys.length === 1 ? keys[0] : null;
}

function operands(raw: unknown): unknown[] {
  return Array.isArray(raw) ? raw : [raw];
}

/** 값 이름으로 쓸 수 있는 인자만 글자로 바꿔 돌려준다. 숫자 이름도 글자로 읽는다. */
function nameOf(raw: unknown): string | null {
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number') return String(raw);
  return null;
}

function variableName(raw: unknown): string | null {
  return nameOf(operands(raw)[0]);
}

function hasValue(entry: SopCaseValue | undefined): entry is SopCaseValue {
  return (
    entry !== undefined && entry.value !== null && entry.value !== undefined
  );
}

/** JSONLogic 의 참 판정. 빈 배열은 거짓이다. */
function truthy(value: unknown): boolean {
  if (Array.isArray(value)) return value.length > 0;
  return Boolean(value);
}

/**
 * 연산자 하나가 바로 읽는 필요 값 이름. `var` · `has` · `hasSource` 는 첫 인자이고 `missing` 은 모든 인자다.
 * 이름이 비었거나 필요 값이 아닌 것은 뺀다.
 */
function directNeedNames(operator: string, raw: unknown): string[] {
  const args = operands(raw);
  let names: unknown[] = [];
  if (operator === 'missing') names = args.flat();
  else if (
    operator === 'var' ||
    operator === 'has' ||
    operator === 'hasSource'
  ) {
    names = [args[0]];
  }
  const needs: string[] = [];
  for (const candidate of names) {
    const name = nameOf(candidate);
    if (name === null || name === '') continue;
    const resolved = resolveVariable(name);
    if (resolved.kind === 'need') needs.push(resolved.name);
  }
  return needs;
}

/**
 * 조건이 읽는 필요 값을 미리 훑어 없는 이름과 참조한 값을 모은다. `missing` · `has` 는 값의 유무만 묻으므로
 * 없는 이름으로 세지 않는다. `has` 가 물은 값이 있으면 참조한 값에 넣는다.
 */
function collectReads(
  rule: unknown,
  input: SopConditionInput,
  missing: Set<string>,
  referenced: Record<string, unknown>,
): void {
  if (Array.isArray(rule)) {
    for (const item of rule) collectReads(item, input, missing, referenced);
    return;
  }
  const operator = operatorOf(rule);
  if (operator === null) return;
  const raw = (rule as Record<string, unknown>)[operator];
  // `missing` 은 값의 유무만 물어 참조한 값으로도, 없는 값으로도 세지 않는다.
  const names = operator === 'missing' ? [] : directNeedNames(operator, raw);
  for (const name of names) {
    const entry = Object.hasOwn(input.values, name)
      ? input.values[name]
      : undefined;
    if (hasValue(entry)) referenced[name] = entry.value;
    else if (operator !== 'has') missing.add(name);
  }
  if (operator === 'missing' || operator === 'has') return;
  collectReads(operands(raw), input, missing, referenced);
}

/**
 * 조건이 `names` 가운데 하나라도 읽는가. 값을 읽는 `var` · `hasSource` 와 유무를 묻는 `has` · `missing` 을 모두 본다.
 * 유무를 묻는 조건은 값이 없어도 거짓을 내므로, 아직 받지 못한 값을 읽는지 따로 봐야 한다.
 */
export function conditionReadsAny(
  rule: unknown,
  names: readonly string[],
): boolean {
  if (Array.isArray(rule)) {
    return rule.some((item) => conditionReadsAny(item, names));
  }
  const operator = operatorOf(rule);
  if (operator === null) return false;
  const raw = (rule as Record<string, unknown>)[operator];
  if (directNeedNames(operator, raw).some((name) => names.includes(name))) {
    return true;
  }
  return conditionReadsAny(operands(raw), names);
}

function readVariable(name: string, input: SopConditionInput): unknown {
  const resolved = resolveVariable(name);
  if (resolved.kind === 'need') {
    const entry = Object.hasOwn(input.values, resolved.name)
      ? input.values[resolved.name]
      : undefined;
    return hasValue(entry) ? entry.value : null;
  }
  if (resolved.kind === 'output') {
    const output = input.output ?? {};
    return Object.hasOwn(output, resolved.field)
      ? (output[resolved.field] ?? null)
      : null;
  }
  let current: unknown = input.principal;
  for (const segment of resolved.path) {
    if (!isPlainObject(current) || !Object.hasOwn(current, segment)) {
      return null;
    }
    current = current[segment];
  }
  return current ?? null;
}

function needEntry(
  rawName: unknown,
  input: SopConditionInput,
): SopCaseValue | undefined {
  const name = nameOf(rawName);
  if (name === null) return undefined;
  const resolved = resolveVariable(name);
  if (resolved.kind !== 'need') return undefined;
  const entry = Object.hasOwn(input.values, resolved.name)
    ? input.values[resolved.name]
    : undefined;
  return hasValue(entry) ? entry : undefined;
}

function toNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  return parseFloat(String(value));
}

function compare(
  operator: '<' | '<=' | '>' | '>=',
  a: unknown,
  b: unknown,
): boolean {
  // JSONLogic 과 같이 JS 비교 의미를 쓴다.
  const left = a as number;
  const right = b as number;
  switch (operator) {
    case '<':
      return left < right;
    case '<=':
      return left <= right;
    case '>':
      return left > right;
    case '>=':
      return left >= right;
  }
}

function daysSince(value: unknown, now: Date): number {
  if (typeof value !== 'string' && !(value instanceof Date)) {
    throw new Undecided();
  }
  const time =
    value instanceof Date ? value.getTime() : Date.parse(value.trim());
  if (Number.isNaN(time)) throw new Undecided();
  return Math.floor((now.getTime() - time) / DAY_MS);
}

function evaluate(rule: unknown, input: SopConditionInput): unknown {
  if (Array.isArray(rule)) return rule.map((item) => evaluate(item, input));
  const operator = operatorOf(rule);
  if (operator === null) return rule;
  const raw = (rule as Record<string, unknown>)[operator];
  const args = operands(raw);

  switch (operator) {
    case 'var': {
      const name = variableName(raw);
      if (name === null || name === '') return null;
      const value = readVariable(name, input);
      return value === null && args.length > 1
        ? evaluate(args[1], input)
        : value;
    }
    case 'missing': {
      const names = args.flatMap((arg) => {
        const value = evaluate(arg, input);
        return Array.isArray(value) ? (value as unknown[]) : [value];
      });
      return names.filter((name) => needEntry(name, input) === undefined);
    }
    case 'has':
      return needEntry(evaluate(args[0], input), input) !== undefined;
    case 'hasSource': {
      const entry = needEntry(evaluate(args[0], input), input);
      if (entry === undefined) throw new Undecided();
      return entry.source === evaluate(args[1], input);
    }
    case 'and': {
      let last: unknown = true;
      for (const arg of args) {
        last = evaluate(arg, input);
        if (!truthy(last)) return last;
      }
      return last;
    }
    case 'or': {
      let last: unknown = false;
      for (const arg of args) {
        last = evaluate(arg, input);
        if (truthy(last)) return last;
      }
      return last;
    }
    case '!':
      return !truthy(evaluate(args[0], input));
    case '!!':
      return truthy(evaluate(args[0], input));
    case 'if': {
      let index = 0;
      for (; index + 1 < args.length; index += 2) {
        if (truthy(evaluate(args[index], input))) {
          return evaluate(args[index + 1], input);
        }
      }
      return index < args.length ? evaluate(args[index], input) : null;
    }
    case '==':
      return evaluate(args[0], input) == evaluate(args[1], input);
    case '===':
      return evaluate(args[0], input) === evaluate(args[1], input);
    case '!=':
      return evaluate(args[0], input) != evaluate(args[1], input);
    case '!==':
      return evaluate(args[0], input) !== evaluate(args[1], input);
    case '<':
    case '<=':
    case '>':
    case '>=': {
      const values = args.map((arg) => evaluate(arg, input));
      if (values.length === 3 && (operator === '<' || operator === '<=')) {
        return (
          compare(operator, values[0], values[1]) &&
          compare(operator, values[1], values[2])
        );
      }
      return compare(operator, values[0], values[1]);
    }
    case '+':
      return args.reduce<number>(
        (sum, arg) => sum + toNumber(evaluate(arg, input)),
        0,
      );
    case '*':
      return args.reduce<number>(
        (product, arg) => product * toNumber(evaluate(arg, input)),
        1,
      );
    case '-': {
      const values = args.map((arg) => toNumber(evaluate(arg, input)));
      return values.length === 1 ? -values[0] : values[0] - values[1];
    }
    case '/':
      return (
        toNumber(evaluate(args[0], input)) / toNumber(evaluate(args[1], input))
      );
    case '%':
      return (
        toNumber(evaluate(args[0], input)) % toNumber(evaluate(args[1], input))
      );
    case 'in': {
      const needle = evaluate(args[0], input);
      const haystack = evaluate(args[1], input);
      if (typeof haystack === 'string') {
        return haystack.includes(String(needle));
      }
      if (Array.isArray(haystack)) return haystack.includes(needle);
      return false;
    }
    case 'cat':
      return args
        .map((arg) => {
          const value = evaluate(arg, input);
          return valueText(value);
        })
        .join('');
    case 'length': {
      const value = evaluate(args[0], input);
      return typeof value === 'string' || Array.isArray(value)
        ? value.length
        : 0;
    }
    case 'daysSince':
      return daysSince(evaluate(args[0], input), input.now);
    default:
      // 승인 검증이 막는 연산자다. 실행 중에 만나면 판정하지 않는다.
      throw new Undecided();
  }
}

/** 조건식을 참 · 거짓 · 미확정으로 판정한다. 조건이 없으면 참이다. */
export function evaluateSopCondition(
  rule: unknown,
  input: SopConditionInput,
): SopConditionResult {
  if (rule === undefined || rule === null) {
    return { verdict: 'true', missing: [], referenced: {} };
  }
  const missing = new Set<string>();
  const referenced: Record<string, unknown> = {};
  collectReads(rule, input, missing, referenced);
  if (missing.size > 0) {
    return { verdict: 'undecided', missing: [...missing], referenced };
  }
  try {
    return {
      verdict: truthy(evaluate(rule, input)) ? 'true' : 'false',
      missing: [],
      referenced,
    };
  } catch (err) {
    if (err instanceof Undecided) {
      return { verdict: 'undecided', missing: [], referenced };
    }
    throw err;
  }
}
