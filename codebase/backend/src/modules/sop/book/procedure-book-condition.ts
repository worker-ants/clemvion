import type {
  CheckMessageParams,
  ConditionSyntaxReason,
} from './procedure-book-check-messages';

/**
 * 절차집 조건식(JSONLogic 부분집합)의 문법 검사와 변수 이름 모으기. 근거: NERV `CLE-SOP-BOOK-SCHEMA` 「조건식」,
 * `CLE-SOP-TURN-CASE` 「조건식 변수」. 원형은 agent-demo `packages/core/src/condition/validate.ts` 다.
 *
 * `condition` · `terminal` · `escalateTo.when` · `outcomeCheck.succeeded` 가 이 문법을 쓴다. 문법이 틀리면
 * 승인 검증 오류다(`bad-condition` · `bad-terminal` · `bad-escalate-condition` · `bad-outcome-condition`).
 * 작성 재료(`compose.from`) 항목도 조건식 변수와 같은 꼴로 값 이름을 적어서 그 이름 풀기도 여기 둔다.
 */

/** 쓸 수 있는 연산자. 뒤의 셋은 절차집이 더한 연산자다. */
export const PROCEDURE_BOOK_CONDITION_OPERATORS = [
  'var',
  'missing',
  'and',
  'or',
  '!',
  '!!',
  'if',
  '==',
  '===',
  '!=',
  '!==',
  '>',
  '>=',
  '<',
  '<=',
  '+',
  '-',
  '*',
  '/',
  '%',
  'in',
  'cat',
  'length',
  'daysSince',
  'hasSource',
  'has',
] as const;

/**
 * `hasSource` 의 둘째 인자로 쓰는 값 출처 태그. 정본은 NERV `CLE-SOP-TURN-VALID` 「값 출처 태그」다.
 */
export const VALUE_SOURCE_TAGS = [
  'user',
  'user-classified',
  'llm-composed',
  'api',
  'previous-output',
  'default',
] as const;

/** 요청 건이 수집한 필요 값을 읽는 변수의 접두어 */
export const COLLECTED_VARIABLE_PREFIX = 'collected.';
/** 결과 확인 조회의 출력을 읽는 변수의 접두어. `outcomeCheck.succeeded` 에만 쓴다. */
export const OUTPUT_VARIABLE_PREFIX = 'output.';
/** principal 을 읽는 변수. 필요 값 이름으로 세지 않는다. */
export const PRINCIPAL_VARIABLE = 'principal';

/** `principal` 이나 `principal.<필드>` 변수인가 */
export function isPrincipalVariable(name: string): boolean {
  return (
    name === PRINCIPAL_VARIABLE || name.startsWith(`${PRINCIPAL_VARIABLE}.`)
  );
}

/** 이름 앞의 `collected.` 접두어를 뗀다. 조건식 변수와 작성 재료 항목이 같은 꼴을 쓴다. */
function withoutCollectedPrefix(name: string): string {
  return name.startsWith(COLLECTED_VARIABLE_PREFIX)
    ? name.slice(COLLECTED_VARIABLE_PREFIX.length)
    : name;
}

/** 작성 단계에 대화 기록을 넘기라는 `compose.from` 예약어. 요청 건 값 이름이 아니다. */
export const COMPOSE_CONVERSATION_SOURCE = 'conversation';

/**
 * `compose.from` 항목이 가리키는 요청 건 값 이름. 조건식 변수처럼 `collected.<이름>` 과 `<이름>` 이 같은 값이다.
 * 예약어 `conversation` 은 값이 아니라서 null 이고, 이름이 `conversation` 인 값은 `collected.conversation` 으로 적는다.
 * 근거: NERV `CLE-SOP-BOOK-SCHEMA` 「필요한 값」.
 */
export function composeSourceValueName(source: string): string | null {
  if (source === COMPOSE_CONVERSATION_SOURCE) return null;
  return withoutCollectedPrefix(source);
}

const OPERATORS: ReadonlySet<string> = new Set(
  PROCEDURE_BOOK_CONDITION_OPERATORS,
);
const SOURCE_TAGS: ReadonlySet<string> = new Set(VALUE_SOURCE_TAGS);

/** 연산자별 인자 수 [최소, 최대]. 표에 없는 연산자는 인자 수를 보지 않는다. */
const ARITY: Readonly<Record<string, readonly [number, number]>> = {
  var: [1, 2],
  has: [1, 1],
  hasSource: [2, 2],
  daysSince: [1, 1],
  '!': [1, 1],
  '!!': [1, 1],
  length: [1, 1],
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 연산자 객체를 연산자와 인자 목록으로 푼다. 인자가 배열이 아니면 인자 하나로 본다. */
function operands(args: unknown): unknown[] {
  return Array.isArray(args) ? args : [args];
}

/** 조건식 문법 문제 하나. 문장은 승인 검증 영문 표의 `condition-syntax:<reason>` 이다. */
export type ProcedureBookConditionProblem = {
  [Reason in ConditionSyntaxReason]: {
    reason: Reason;
    params: CheckMessageParams<`condition-syntax:${Reason}`>;
  };
}[ConditionSyntaxReason];

/**
 * 조건식의 문법 문제를 찾는다. 빈 배열이면 문법이 맞다. 없는 조건식(`undefined` · `null`)은 문제가 없다.
 *
 * - 연산자 객체에는 키가 하나만 있어야 한다.
 * - 연산자는 {@link PROCEDURE_BOOK_CONDITION_OPERATORS} 가운데 하나다.
 * - `var` · `has` · `hasSource` · `daysSince` · `!` · `!!` · `length` 는 인자 수를 본다.
 * - `hasSource` 의 둘째 인자가 문자열이면 값 출처 태그여야 한다.
 *
 * @param location 설명 앞에 붙일 조건식 안 위치(`params.location`). 문제마다 `<location>.<연산자>[<n>]` 처럼 내려간다.
 */
export function validateProcedureBookCondition(
  rule: unknown,
  location = '$',
): ProcedureBookConditionProblem[] {
  if (rule === null || rule === undefined) return [];
  if (Array.isArray(rule)) {
    return rule.flatMap((item, index) =>
      validateProcedureBookCondition(item, `${location}[${index}]`),
    );
  }
  if (!isPlainObject(rule)) return [];

  const keys = Object.keys(rule);
  if (keys.length !== 1) {
    return [
      keys.length === 0
        ? { reason: 'no-key', params: { location } }
        : {
            reason: 'multiple-keys',
            params: { location, keys: keys.join(', ') },
          },
    ];
  }
  const [operator] = keys;
  if (!OPERATORS.has(operator)) {
    return [{ reason: 'unknown-operator', params: { location, operator } }];
  }

  const args = operands(rule[operator]);
  const problems: ProcedureBookConditionProblem[] = [];
  const arity = ARITY[operator];
  if (arity && (args.length < arity[0] || args.length > arity[1])) {
    const [min, max] = arity;
    problems.push({
      reason: 'argument-count',
      params: { location, operator, min, max, count: args.length },
    });
  }
  if (operator === 'hasSource') {
    const tag = args[1];
    if (typeof tag === 'string' && !SOURCE_TAGS.has(tag)) {
      problems.push({ reason: 'source-tag', params: { location, tag } });
    }
  }
  return problems.concat(
    args.flatMap((arg, index) =>
      validateProcedureBookCondition(arg, `${location}.${operator}[${index}]`),
    ),
  );
}

/** 값 이름으로 쓸 수 있는 인자만 글자로 바꿔 돌려준다. 숫자 이름도 글자로 읽는다. */
export function conditionValueName(raw: unknown): string | null {
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number') return String(raw);
  return null;
}

/**
 * 연산자 하나가 바로 읽는 이름. `var` · `has` · `hasSource` 는 첫 인자이고 `missing` 은 모든 인자다. 적은 그대로
 * 돌려주므로 `collected.` · `principal` · `output.` 을 가리는 일은 부른 쪽이 한다. 승인 검증과 runner 가 같이 쓴다.
 */
export function conditionOperatorNames(
  operator: string,
  raw: unknown,
): string[] {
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
  return names
    .map((name) => conditionValueName(name))
    .filter((name) => name !== null);
}

/**
 * 조건식이 읽는 필요 값 이름을 모은다. 이름은 runner 와 같은 규칙({@link conditionOperatorNames})으로 읽는다.
 * `collected.` 접두어는 떼고, `principal` · `principal.<필드>` 변수는 필요 값이 아니라서 뺀다.
 */
export function procedureBookConditionFields(
  rule: unknown,
  fields: Set<string> = new Set(),
): Set<string> {
  if (Array.isArray(rule)) {
    for (const item of rule) procedureBookConditionFields(item, fields);
    return fields;
  }
  if (!isPlainObject(rule)) return fields;
  const keys = Object.keys(rule);
  if (keys.length !== 1) return fields;
  const [operator] = keys;
  for (const name of conditionOperatorNames(operator, rule[operator])) {
    if (!isPrincipalVariable(name)) fields.add(withoutCollectedPrefix(name));
  }
  for (const arg of operands(rule[operator])) {
    procedureBookConditionFields(arg, fields);
  }
  return fields;
}
