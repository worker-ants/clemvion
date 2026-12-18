import type {
  BindingOperationConstraint,
  BindingOperationInfo,
  BindingOperationLookup,
} from './procedure-book-binding-operations';
import {
  checkEffect,
  checkOutputMapping,
  checkValueExpressions,
} from './procedure-book-check-binding-common';
import {
  INPUT_EXPRESSION_PREFIX,
  type OperationBinding,
  type ToolCheck,
} from './procedure-book-check-binding-context';
import { checkOwner } from './procedure-book-check-binding-owner';
import { PRINCIPAL_USER_ID_PARAM } from './procedure-book-check-context';
import type { BindingParamValue } from './procedure-book-definition.schema';
import {
  collectBindingResponsePaths,
  joinResponsePath,
  stripResponsePathIndexes,
} from './procedure-book-response-path';

/**
 * Cafe24 · MakeShop 바인딩 검사. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」 · 「Cafe24 와 MakeShop」 · 「메타데이터」.
 * operation 메타데이터는 {@link BindingOperationLookup} 로만 읽는다.
 */

const SERVICE_LABEL: Readonly<Record<OperationBinding['service'], string>> = {
  cafe24: 'Cafe24',
  makeshop: 'MakeShop',
};

type ParamMap = Readonly<Record<string, BindingParamValue>>;

/**
 * Cafe24 · MakeShop 바인딩 하나를 본다. 모르는 operation 이어도 값 식 · 출력 · 소유자 검사는 하고, 메타데이터가 있어야
 * 하는 검사(입력 필드 · 필수 입력 · 부수효과 · 응답 필드 · 별도 승인)만 건너뛴다.
 */
export function checkOperationBinding(
  t: ToolCheck,
  binding: OperationBinding,
  operations: BindingOperationLookup,
): void {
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
  // 소유자 사전 조회 params 의 `$principal.userId` 도 MakeShop 제한이 보므로 소유자 검사 뒤에 둔다.
  checkOwner(t, binding);
  if (binding.service === 'makeshop') checkMakeshopLimits(t, binding, info);
  if (!info) return;
  checkResponseFields(t, binding, info);
  checkRestrictedApproval(t, binding, info);
}

// ── 입력 ──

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

/**
 * `binding-missing-required` 를 본다. 순서는 필수 입력 · 경로 입력의 빠짐, 선택 계약 입력으로 매핑한 경로 입력,
 * 조건부 필수 입력(한 개 이상 · 전부 아니면 없음)이다.
 */
function checkRequiredParams(
  t: ToolCheck,
  info: BindingOperationInfo,
  params: ParamMap,
): void {
  const pathFields = Object.entries(info.fields)
    .filter(([, field]) => field.location === 'path')
    .map(([key]) => key);
  checkUnmappedRequired(t, [...info.requiredFields, ...pathFields], params);
  checkOptionalPathInputs(t, pathFields, params);
  for (const constraint of info.constraints) {
    checkConstraint(t, constraint, params);
  }
}

/** 필수 입력과 경로 입력(`location: path`)을 매핑했는지 본다. 두 목록에 함께 있는 입력은 한 번만 알린다. */
function checkUnmappedRequired(
  t: ToolCheck,
  keys: readonly string[],
  params: ParamMap,
): void {
  for (const key of new Set(keys)) {
    if (!Object.hasOwn(params, key)) {
      t.issues.error(
        'binding-missing-required',
        t.at,
        `매핑하지 않은 필수 입력: ${key}`,
        'binding.params',
      );
    }
  }
}

/** 경로 입력을 선택 계약 입력(`optional: true`)으로 매핑했는지 본다. 값이 없으면 요청 경로를 만들지 못한다. */
function checkOptionalPathInputs(
  t: ToolCheck,
  pathFields: readonly string[],
  params: ParamMap,
): void {
  for (const key of pathFields) {
    if (!Object.hasOwn(params, key)) continue;
    const value = params[key];
    if (typeof value !== 'string') continue;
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
}

/** 조건부 필수 입력 하나를 본다. `oneOf` 는 한 개 이상, `allOrNone` 은 전부 아니면 없음이다. */
function checkConstraint(
  t: ToolCheck,
  constraint: BindingOperationConstraint,
  params: ParamMap,
): void {
  const mapped = (key: string): boolean => Object.hasOwn(params, key);
  const present = constraint.fields.filter(mapped);
  const names = constraint.fields.join(' · ');
  if (constraint.kind === 'oneOf') {
    if (present.length === 0) {
      t.issues.error(
        'binding-missing-required',
        t.at,
        `다음 입력 가운데 하나 이상을 매핑해야 합니다: ${names}`,
        'binding.params',
      );
    }
    return;
  }
  if (present.length === 0 || present.length >= constraint.fields.length) {
    return;
  }
  const missing = constraint.fields.filter((key) => !mapped(key));
  t.issues.error(
    'binding-missing-required',
    t.at,
    `다음 입력은 함께 매핑하거나 모두 빼야 합니다: ${names}. 빠진 입력: ${missing.join(' · ')}`,
    'binding.params',
  );
}

// ── MakeShop 1단계 제한 ──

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

// ── 응답 필드 · 별도 승인 ──

/**
 * 출력 · 행 · 소유자 경로가 응답 필드 목록에 있는지 본다. 목록이 없거나 목록에 없는 경로는 경고만 낸다
 * (`binding-path-unverified`).
 */
function checkResponseFields(
  t: ToolCheck,
  binding: OperationBinding,
  info: BindingOperationInfo,
): void {
  const paths = responseFieldPaths(binding);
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

/**
 * 응답 필드 목록과 견줄 경로. 목록은 배열 첨자 없이 점으로 잇는 표기라 바인딩 경로의 `[n]` 을 지운다. 목록 항목 기준
 * 경로(행 필드, 행이 있을 때의 소유자 경로)는 `rows.path` 뒤에 잇는다. 지운 뒤 빈 경로(응답 전체)는 볼 것이 없어 뺀다.
 */
function responseFieldPaths(
  binding: OperationBinding,
): { at: string; path: string }[] {
  const rowsPath = binding.rows?.path ?? '';
  return collectBindingResponsePaths(binding)
    .map(({ at, path, base }) => ({
      at,
      path: stripResponsePathIndexes(
        base === 'item' ? joinResponsePath(rowsPath, path) : path,
      ),
    }))
    .filter(({ path }) => path !== '');
}

function checkRestrictedApproval(
  t: ToolCheck,
  binding: OperationBinding,
  info: BindingOperationInfo,
): void {
  if (!info.restrictedApproval) return;
  t.issues.warning(
    'binding-restricted-operation',
    t.at,
    `별도 승인이 필요한 권한 범위의 operation 입니다: ${binding.operation}. 연결에 그 승인이 없으면 실행 때 실패합니다`,
    'binding.operation',
  );
}
