import type {
  BindingOperationInfo,
  BindingOperationLookup,
} from './procedure-book-binding-operations';
import {
  PRINCIPAL_USER_ID_PARAM,
  toolTarget,
} from './procedure-book-check-context';
import {
  CheckIssueCollector,
  type CheckTarget,
  type ProcedureBookCheckResult,
  summarizeProcedureBookCheck,
} from './procedure-book-check-issues';
import type {
  BindingParamValue,
  ProcedureBookBinding,
  ProcedureBookDefinition,
  ProcedureBookTool,
  ValueExpression,
} from './procedure-book-definition.schema';
import {
  findResponsePath,
  joinResponsePath,
  stripResponsePathIndexes,
} from './procedure-book-response-path';

/**
 * 승인 검증의 바인딩 검사. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」 · 「결과 형식」.
 *
 * 정규형 정의와 operation 메타데이터({@link BindingOperationLookup})만 본다. 연결 · 외부 API 를 부르지 않는다.
 * 실행할 때 같은 종류를 다시 확인하는 것은 도구 실행기의 몫이다(`CLE-SOP-TOOL`).
 */

/** 바인딩 검사의 오류 코드. 정의 검사 코드와 겹치지 않는다. */
export const PROCEDURE_BOOK_BINDING_CHECK_ERRORS = [
  'binding-missing',
  'binding-not-allowed',
  'binding-unknown-operation',
  'binding-unknown-field',
  'binding-field-kind-mismatch',
  'binding-missing-required',
  'binding-side-effect',
  'binding-bad-expression',
  'binding-unknown-input',
  'binding-output-unmapped',
  'binding-output-unknown',
  'binding-owner-missing',
  'binding-owner-path-on-write',
  'binding-owner-check-invalid',
  'binding-owner-service',
  'binding-write-service',
  'binding-http-path',
  'binding-http-no-example',
  'binding-path-not-in-example',
] as const;

/** 바인딩 검사의 경고 코드. 승인을 막지 않는다. */
export const PROCEDURE_BOOK_BINDING_CHECK_WARNINGS = [
  'binding-write-no-side-effect',
  'binding-path-unverified',
  'binding-restricted-operation',
] as const;

export type BindingCheckErrorCode =
  (typeof PROCEDURE_BOOK_BINDING_CHECK_ERRORS)[number];
export type BindingCheckWarningCode =
  (typeof PROCEDURE_BOOK_BINDING_CHECK_WARNINGS)[number];

type BindingIssueCollector = CheckIssueCollector<
  BindingCheckErrorCode,
  BindingCheckWarningCode
>;
type HttpBinding = Extract<ProcedureBookBinding, { service: 'http' }>;
type OperationBinding = Exclude<ProcedureBookBinding, HttpBinding>;

const SERVICE_LABEL: Readonly<Record<OperationBinding['service'], string>> = {
  cafe24: 'Cafe24',
  makeshop: 'MakeShop',
};

/** 부수효과가 없는 HTTP 메서드(「부수효과 판정」) */
const HTTP_READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD']);

const INPUT_EXPRESSION_PREFIX = '$input.';
const LITERAL_ESCAPE_PREFIX = '$$';

/** 계약 하나를 검사하는 동안 함께 쓰는 값 */
interface ToolCheck {
  issues: BindingIssueCollector;
  tool: ProcedureBookTool;
  at: CheckTarget;
  /** 같은 정의 안의 계약. 같은 ID 가 여럿이면 뒤의 것이다(`duplicate-id` 가 따로 막는다). */
  toolById: ReadonlyMap<string, ProcedureBookTool>;
  /** 값 식 `$principal.userId` 를 쓴 잎의 경로. MakeShop 바인딩이 `binding-owner-service` 로 쓴다. */
  principalPaths: string[];
}

/** 바인딩 검사를 돌려 발견을 정의 순서(계약 순서)로 돌려준다. */
export function checkProcedureBookBindings(
  definition: ProcedureBookDefinition,
  operations: BindingOperationLookup,
): ProcedureBookCheckResult {
  const issues: BindingIssueCollector = new CheckIssueCollector();
  const toolById = new Map(definition.tools.map((tool) => [tool.id, tool]));
  definition.tools.forEach((tool, index) => {
    checkToolBinding(
      {
        issues,
        tool,
        at: toolTarget(index, tool.id),
        toolById,
        principalPaths: [],
      },
      operations,
    );
  });
  return summarizeProcedureBookCheck(issues.issues());
}

function checkToolBinding(
  t: ToolCheck,
  operations: BindingOperationLookup,
): void {
  const { binding } = t.tool;
  if (t.tool.returns === 'guides') {
    if (binding) {
      t.issues.error(
        'binding-not-allowed',
        t.at,
        '안내 문서 검색 계약(returns: guides)에는 바인딩을 적지 않습니다',
        'binding',
      );
    }
    return;
  }
  if (!binding) {
    t.issues.error('binding-missing', t.at, '바인딩이 없습니다', 'binding');
    return;
  }

  if (binding.service === 'http') {
    checkHttpBinding(t, binding);
    checkOutputMapping(t, binding);
    checkOwner(t, binding);
    return;
  }

  const info = operations.describe(binding.service, binding.operation);
  if (!info) {
    t.issues.error(
      'binding-unknown-operation',
      t.at,
      `${SERVICE_LABEL[binding.service]} 메타데이터에 없는 operation 입니다: ${binding.operation}`,
      'binding.operation',
    );
  }
  checkOperationParams(t, binding, info);
  checkOutputMapping(t, binding);
  checkOwner(t, binding);
  if (binding.service === 'makeshop') checkMakeshopLimits(t, binding, info);
  if (info) {
    checkResponseFields(t, binding, info);
    if (info.restrictedApproval) {
      t.issues.warning(
        'binding-restricted-operation',
        t.at,
        `별도 승인이 필요한 권한 범위의 operation 입니다: ${binding.operation}. 연결에 그 승인이 없으면 실행 때 실패합니다`,
        'binding.operation',
      );
    }
  }
}

// ── 값 식 ──

function forEachLeaf(
  value: BindingParamValue,
  path: string,
  visit: (leaf: ValueExpression, path: string) => void,
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      forEachLeaf(item, `${path}[${index}]`, visit),
    );
  } else if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      forEachLeaf(item, `${path}.${key}`, visit);
    }
  } else {
    visit(value, path);
  }
}

/**
 * 값 식 잎마다 `binding-bad-expression` · `binding-unknown-input` 을 본다. `$input` 은 이 계약의 입력이다.
 * 배열 · 객체 값은 잎 값만 본다(「배열 · 객체 입력」).
 */
function checkValueExpressions(
  t: ToolCheck,
  value: BindingParamValue,
  path: string,
): void {
  forEachLeaf(value, path, (leaf, leafPath) => {
    if (
      typeof leaf !== 'string' ||
      !leaf.startsWith('$') ||
      leaf.startsWith(LITERAL_ESCAPE_PREFIX)
    ) {
      return;
    }
    if (leaf === PRINCIPAL_USER_ID_PARAM) {
      t.principalPaths.push(leafPath);
      return;
    }
    if (
      leaf.startsWith(INPUT_EXPRESSION_PREFIX) &&
      leaf.length > INPUT_EXPRESSION_PREFIX.length
    ) {
      const field = leaf.slice(INPUT_EXPRESSION_PREFIX.length);
      if (!Object.hasOwn(t.tool.input, field)) {
        t.issues.error(
          'binding-unknown-input',
          t.at,
          `계약 입력에 없는 필드입니다: ${field}`,
          leafPath,
        );
      }
      return;
    }
    t.issues.error(
      'binding-bad-expression',
      t.at,
      `값 식은 $input.<필드> · $principal.userId 가운데 하나입니다. $ 로 시작하는 글자 그대로의 값은 $$ 로 적습니다: ${leaf}`,
      leafPath,
    );
  });
}

// ── Cafe24 · MakeShop ──

function checkOperationParams(
  t: ToolCheck,
  binding: OperationBinding,
  info: BindingOperationInfo | null,
): void {
  const params = binding.params ?? {};
  for (const [key, value] of Object.entries(params)) {
    const path = `binding.params.${key}`;
    if (info) checkParamField(t, info, key, value, path);
    checkValueExpressions(t, value, path);
  }
  if (!info) return;
  checkRequiredParams(t, info, params);
  checkEffect(
    t,
    info.effect === 'write',
    'binding.operation',
    binding.operation,
  );
}

function checkParamField(
  t: ToolCheck,
  info: BindingOperationInfo,
  key: string,
  value: BindingParamValue,
  path: string,
): void {
  const field = Object.hasOwn(info.fields, key) ? info.fields[key] : undefined;
  if (!field) {
    t.issues.error(
      'binding-unknown-field',
      t.at,
      `operation 입력 필드에 없는 이름입니다: ${key}`,
      path,
    );
    return;
  }
  const expectsStructured = field.type === 'array' || field.type === 'object';
  const isStructured = typeof value === 'object';
  if (expectsStructured && !isStructured) {
    t.issues.error(
      'binding-field-kind-mismatch',
      t.at,
      `${key} 는 ${field.type} 입력이라 JSON ${field.type === 'array' ? '배열' : '객체'}로 적어야 합니다`,
      path,
    );
  } else if (!expectsStructured && isStructured) {
    t.issues.error(
      'binding-field-kind-mismatch',
      t.at,
      `${key} 는 단일 값 입력이라 값 식 하나를 적어야 합니다`,
      path,
    );
  }
}

/** 필수 입력 · 경로 입력 · 조건부 필수 입력(한 개 이상 · 전부 아니면 없음)을 매핑했는지 본다. */
function checkRequiredParams(
  t: ToolCheck,
  info: BindingOperationInfo,
  params: Readonly<Record<string, BindingParamValue>>,
): void {
  const mapped = (key: string): boolean => Object.hasOwn(params, key);
  const pathFields = Object.entries(info.fields)
    .filter(([, field]) => field.location === 'path')
    .map(([key]) => key);
  const required = [...new Set([...info.requiredFields, ...pathFields])];
  for (const key of required) {
    if (!mapped(key)) {
      t.issues.error(
        'binding-missing-required',
        t.at,
        `매핑하지 않은 필수 입력: ${key}`,
        'binding.params',
      );
    }
  }
  for (const key of pathFields) {
    const value = params[key];
    if (!mapped(key) || typeof value !== 'string') continue;
    if (!value.startsWith(INPUT_EXPRESSION_PREFIX)) continue;
    const input = t.tool.input[value.slice(INPUT_EXPRESSION_PREFIX.length)];
    if (input?.optional) {
      t.issues.error(
        'binding-missing-required',
        t.at,
        `경로 입력 ${key} 를 선택 계약 입력으로 매핑했습니다. 값이 없으면 요청 경로를 만들지 못합니다`,
        `binding.params.${key}`,
      );
    }
  }
  for (const constraint of info.constraints) {
    const present = constraint.fields.filter(mapped);
    const names = constraint.fields.join(' · ');
    if (constraint.kind === 'oneOf' && present.length === 0) {
      t.issues.error(
        'binding-missing-required',
        t.at,
        `다음 입력 가운데 하나 이상을 매핑해야 합니다: ${names}`,
        'binding.params',
      );
    } else if (
      constraint.kind === 'allOrNone' &&
      present.length > 0 &&
      present.length < constraint.fields.length
    ) {
      const missing = constraint.fields.filter((key) => !mapped(key));
      t.issues.error(
        'binding-missing-required',
        t.at,
        `다음 입력은 함께 매핑하거나 모두 빼야 합니다: ${names}. 빠진 입력: ${missing.join(' · ')}`,
        'binding.params',
      );
    }
  }
}

/** 1단계 MakeShop 바인딩은 고객을 가리지 않고 상태를 바꾸지 않는다(「Cafe24 와 MakeShop」). */
function checkMakeshopLimits(
  t: ToolCheck,
  binding: OperationBinding,
  info: BindingOperationInfo | null,
): void {
  if (t.tool.access === 'owner') {
    t.issues.error(
      'binding-owner-service',
      t.at,
      'MakeShop 바인딩은 1단계에서 소유자 확인 계약(access: owner)에 쓰지 못합니다',
      'access',
    );
  }
  if (binding.owner) {
    t.issues.error(
      'binding-owner-service',
      t.at,
      'MakeShop 바인딩은 1단계에서 owner 를 적지 못합니다',
      'binding.owner',
    );
  }
  for (const path of t.principalPaths) {
    t.issues.error(
      'binding-owner-service',
      t.at,
      `MakeShop 바인딩은 1단계에서 ${PRINCIPAL_USER_ID_PARAM} 를 쓰지 못합니다`,
      path,
    );
  }
  if (t.tool.type !== 'read') {
    t.issues.error(
      'binding-write-service',
      t.at,
      'MakeShop 바인딩은 1단계에서 상태를 바꾸는 계약에 쓰지 못합니다',
      'type',
    );
  }
  if (info?.effect === 'write') {
    t.issues.error(
      'binding-write-service',
      t.at,
      `MakeShop 바인딩은 1단계에서 부수효과가 있는 operation 을 부르지 못합니다: ${binding.operation}`,
      'binding.operation',
    );
  }
}

/**
 * 출력 · 행 · 소유자 경로가 응답 필드 목록에 있는지 본다. 목록이 없거나 목록에 없는 경로는 경고만 낸다.
 * 목록은 배열 첨자 없이 점으로 잇는 표기라 바인딩 경로의 `[n]` 을 지우고 견준다. 행 필드와 행이 있을 때의
 * 소유자 경로는 목록 항목 안의 경로라 `rows.path` 뒤에 이어 견준다.
 */
function checkResponseFields(
  t: ToolCheck,
  binding: OperationBinding,
  info: BindingOperationInfo,
): void {
  const rowsPath = binding.rows?.path ?? '';
  const paths = [
    ...Object.entries(binding.output ?? {}).map(([name, path]) => ({
      at: `binding.output.${name}`,
      path,
    })),
    ...(binding.rows
      ? [
          { at: 'binding.rows.path', path: binding.rows.path },
          ...Object.entries(binding.rows.fields).map(([name, path]) => ({
            at: `binding.rows.fields.${name}`,
            path: joinResponsePath(rowsPath, path),
          })),
        ]
      : []),
    ...(binding.owner?.path !== undefined
      ? [
          {
            at: 'binding.owner.path',
            path: joinResponsePath(rowsPath, binding.owner.path),
          },
        ]
      : []),
  ]
    .map((entry) => ({ ...entry, path: stripResponsePathIndexes(entry.path) }))
    .filter((entry) => entry.path !== '');
  if (paths.length === 0) return;

  if (!info.responseFields) {
    t.issues.warning(
      'binding-path-unverified',
      t.at,
      `응답 필드 목록이 없는 operation 이라 출력 · 행 경로를 확인하지 못했습니다: ${binding.operation}`,
      'binding.operation',
    );
    return;
  }
  const known = new Set(info.responseFields);
  for (const { at, path } of paths) {
    if (!known.has(path)) {
      t.issues.warning(
        'binding-path-unverified',
        t.at,
        `operation 의 응답 필드 목록에 없는 경로입니다: ${path}`,
        at,
      );
    }
  }
}

// ── HTTP ──

function checkHttpBinding(t: ToolCheck, binding: HttpBinding): void {
  checkHttpPath(t, binding);
  const params = binding.params ?? {};
  for (const [part, values] of [
    ['path', params.path],
    ['query', params.query],
    ['body', params.body],
  ] as const) {
    for (const [key, value] of Object.entries(values ?? {})) {
      checkValueExpressions(t, value, `binding.params.${part}.${key}`);
    }
  }
  checkEffect(
    t,
    !HTTP_READ_METHODS.has(binding.method),
    'binding.method',
    `HTTP ${binding.method}`,
  );
  checkResponseExample(t, binding);
}

function checkHttpPath(t: ToolCheck, binding: HttpBinding): void {
  const { path, method } = binding;
  const pathError = (message: string, at = 'binding.path'): void =>
    t.issues.error('binding-http-path', t.at, message, at);

  if (!path.startsWith('/')) {
    pathError('HTTP path 는 / 로 시작해야 합니다');
  } else if (path.startsWith('//')) {
    pathError(
      'HTTP path 에 호스트를 적지 못합니다. 주소는 연결의 base_url 에서 옵니다',
    );
  }
  if (path.includes('://')) {
    pathError(
      'HTTP path 에 스킴을 적지 못합니다. 주소는 연결의 base_url 에서 옵니다',
    );
  }
  if (path.includes('?')) {
    pathError(
      'HTTP path 에 쿼리 문자열을 적지 못합니다. params.query 에 적습니다',
    );
  }
  if (path.includes('..')) {
    pathError('HTTP path 에 .. 을 적지 못합니다');
  }

  const placeholders = [
    ...new Set([...path.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1])),
  ];
  const pathParams = binding.params?.path ?? {};
  for (const name of placeholders) {
    if (!Object.hasOwn(pathParams, name)) {
      pathError(`params.path 에 값이 없는 자리표시자입니다: {${name}}`);
    }
  }
  for (const key of Object.keys(pathParams)) {
    if (!placeholders.includes(key)) {
      pathError(
        `path 에 없는 자리표시자입니다: {${key}}`,
        `binding.params.path.${key}`,
      );
    }
  }
  if (HTTP_READ_METHODS.has(method) && binding.params?.body !== undefined) {
    pathError(
      `${method} 요청에는 params.body 를 적지 못합니다`,
      'binding.params.body',
    );
  }
}

/**
 * 출력 · 행 · 소유자 경로가 응답 예시에 있는지 본다. 행이 있으면 행 필드와 소유자 경로는 예시 목록의 항목에서
 * 찾고, 항목 하나에라도 있으면 통과다. 키가 있고 값이 `null` 이어도 있는 것으로 본다.
 */
function checkResponseExample(t: ToolCheck, binding: HttpBinding): void {
  const example = binding.responseExample;
  if (example === undefined) {
    t.issues.error(
      'binding-http-no-example',
      t.at,
      'HTTP 바인딩에 응답 예시(responseExample)가 없습니다',
      'binding.responseExample',
    );
    return;
  }
  const notInExample = (path: string, at: string, inItems: boolean): void =>
    t.issues.error(
      'binding-path-not-in-example',
      t.at,
      inItems
        ? `응답 예시 목록의 항목에 없는 경로입니다: ${path}`
        : `응답 예시에 없는 경로입니다: ${path}`,
      at,
    );

  for (const [name, path] of Object.entries(binding.output ?? {})) {
    if (!findResponsePath(example, path).found) {
      notInExample(path, `binding.output.${name}`, false);
    }
  }

  let items: readonly unknown[] | undefined;
  if (binding.rows) {
    const list = findResponsePath(example, binding.rows.path);
    if (list.found && Array.isArray(list.value)) {
      items = list.value;
    } else {
      t.issues.error(
        'binding-path-not-in-example',
        t.at,
        `응답 예시에서 목록을 찾지 못했습니다: ${binding.rows.path === '' ? '(본문 전체)' : binding.rows.path}`,
        'binding.rows.path',
      );
    }
  }
  const inSomeItem = (rows: readonly unknown[], path: string): boolean =>
    rows.some((item) => findResponsePath(item, path).found);

  if (items) {
    for (const [name, path] of Object.entries(binding.rows?.fields ?? {})) {
      if (!inSomeItem(items, path)) {
        notInExample(path, `binding.rows.fields.${name}`, true);
      }
    }
  }
  const ownerPath = binding.owner?.path;
  if (ownerPath === undefined) return;
  if (!binding.rows) {
    if (!findResponsePath(example, ownerPath).found) {
      notInExample(ownerPath, 'binding.owner.path', false);
    }
  } else if (items && !inSomeItem(items, ownerPath)) {
    notInExample(ownerPath, 'binding.owner.path', true);
  }
}

// ── 공통 ──

/** 부수효과 판정(「부수효과 판정」). 읽기 계약은 부수효과가 없는 호출에, 상태를 바꾸는 계약은 있는 호출에 묶는다. */
function checkEffect(
  t: ToolCheck,
  hasSideEffect: boolean,
  path: string,
  callLabel: string,
): void {
  if (t.tool.type === 'read' && hasSideEffect) {
    t.issues.error(
      'binding-side-effect',
      t.at,
      `읽기 계약이 부수효과가 있는 호출에 바인딩됐습니다: ${callLabel}`,
      path,
    );
  } else if (t.tool.type !== 'read' && !hasSideEffect) {
    t.issues.warning(
      'binding-write-no-side-effect',
      t.at,
      `상태를 바꾸는 계약이 부수효과가 없는 호출에 바인딩됐습니다: ${callLabel}`,
      path,
    );
  }
}

/** 계약 `output` · `rows` 와 바인딩 매핑이 맞는지 본다. */
function checkOutputMapping(t: ToolCheck, binding: ProcedureBookBinding): void {
  const output = binding.output ?? {};
  for (const [name, field] of Object.entries(t.tool.output)) {
    if (!field.optional && !Object.hasOwn(output, name)) {
      t.issues.error(
        'binding-output-unmapped',
        t.at,
        `매핑하지 않은 필수 출력: ${name}`,
        'binding.output',
      );
    }
  }
  for (const name of Object.keys(output)) {
    if (!Object.hasOwn(t.tool.output, name)) {
      t.issues.error(
        'binding-output-unknown',
        t.at,
        `계약 output 에 없는 필드입니다: ${name}`,
        `binding.output.${name}`,
      );
    }
  }

  const contractRows = t.tool.rows;
  const rows = binding.rows;
  if (!contractRows) {
    if (rows) {
      t.issues.error(
        'binding-output-unknown',
        t.at,
        '계약에 rows 가 없는데 바인딩에 rows 가 있습니다',
        'binding.rows',
      );
    }
    return;
  }
  const rowFields = rows?.fields ?? {};
  for (const [name, field] of Object.entries(contractRows)) {
    if (!field.optional && !Object.hasOwn(rowFields, name)) {
      t.issues.error(
        'binding-output-unmapped',
        t.at,
        `매핑하지 않은 필수 행 필드: ${name}`,
        rows ? 'binding.rows.fields' : 'binding.rows',
      );
    }
  }
  for (const name of Object.keys(rowFields)) {
    if (!Object.hasOwn(contractRows, name)) {
      t.issues.error(
        'binding-output-unknown',
        t.at,
        `계약 rows 에 없는 필드입니다: ${name}`,
        `binding.rows.fields.${name}`,
      );
    }
  }
}

/**
 * 소유자 확인. 사전 조회 `params` 의 값 식은 모든 바인딩에서 본다. 소유자 규칙(`binding-owner-missing` ·
 * `binding-owner-path-on-write` · `binding-owner-check-invalid`)은 Cafe24 · HTTP 바인딩만 받는다. MakeShop 바인딩의
 * 소유자 확인은 1단계에서 `binding-owner-service` 가 막는다(「Cafe24 와 MakeShop」).
 *
 * `binding-owner-path-on-write` 는 상태를 바꾸는 계약의 바인딩에 `owner.path` 가 있으면 `access` 와 무관하게 낸다.
 * 상태를 바꾸는 `access: owner` 계약에 `owner.check` 가 없을 때도 낸다(「쓰기 계약의 소유자는 사전 조회로만 확인한다」).
 * 실행기도 같은 조합을 외부 호출 없이 막는다(`sop-tool-owner.ts` `findBindingConflict`).
 */
function checkOwner(t: ToolCheck, binding: ProcedureBookBinding): void {
  const owner = binding.owner;
  for (const [key, value] of Object.entries(owner?.params ?? {})) {
    checkValueExpressions(t, value, `binding.owner.params.${key}`);
  }
  if (binding.service === 'makeshop') return;

  const ownerAccess = t.tool.access === 'owner';
  if (ownerAccess && !owner) {
    t.issues.error(
      'binding-owner-missing',
      t.at,
      '소유자 확인 계약(access: owner)에 owner.path 와 owner.check 가 모두 없습니다',
      'binding.owner',
    );
  } else if (owner && t.tool.type !== 'read') {
    if (owner.path !== undefined) {
      t.issues.error(
        'binding-owner-path-on-write',
        t.at,
        '상태를 바꾸는 계약의 바인딩에는 owner.path 를 쓰지 못합니다. 소유자는 owner.check 사전 조회로 확인합니다',
        'binding.owner',
      );
    } else if (ownerAccess && owner.check === undefined) {
      t.issues.error(
        'binding-owner-path-on-write',
        t.at,
        '상태를 바꾸는 소유자 확인 계약은 owner.check 로 사전 조회해야 합니다',
        'binding.owner',
      );
    }
  }
  if (owner?.check !== undefined) {
    checkOwnerCheck(t, owner.check, owner.params ?? {});
  }
}

function checkOwnerCheck(
  t: ToolCheck,
  checkId: string,
  params: Readonly<Record<string, ValueExpression>>,
): void {
  const invalid = (message: string, at = 'binding.owner.check'): void =>
    t.issues.error('binding-owner-check-invalid', t.at, message, at);

  const target = t.toolById.get(checkId);
  if (!target) {
    invalid(`사전 조회 계약이 없습니다: ${checkId}`);
    return;
  }
  if (checkId === t.tool.id) {
    invalid('사전 조회 계약으로 자기 자신을 가리키지 못합니다');
    return;
  }
  if (target.type !== 'read') {
    invalid(`사전 조회 계약은 read 계약이어야 합니다: ${checkId}`);
  }
  const targetOwner = target.binding?.owner;
  if (targetOwner?.check !== undefined) {
    invalid(`사전 조회 계약이 다시 owner.check 로 사전 조회합니다: ${checkId}`);
  } else if (targetOwner?.path === undefined) {
    invalid(`사전 조회 계약의 바인딩에 owner.path 가 없습니다: ${checkId}`);
  }
  for (const key of Object.keys(params)) {
    if (!Object.hasOwn(target.input, key)) {
      invalid(
        `사전 조회 계약 입력에 없는 필드입니다: ${key}`,
        `binding.owner.params.${key}`,
      );
    }
  }
  for (const [name, field] of Object.entries(target.input)) {
    if (!field.optional && !Object.hasOwn(params, name)) {
      invalid(
        `사전 조회 계약의 필수 입력을 채우지 않았습니다: ${name}`,
        'binding.owner.params',
      );
    }
  }
}
