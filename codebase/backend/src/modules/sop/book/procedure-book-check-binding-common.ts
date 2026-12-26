import {
  INPUT_EXPRESSION_PREFIX,
  type ToolCheck,
} from './procedure-book-check-binding-context';
import { PRINCIPAL_USER_ID_PARAM } from './procedure-book-check-context';
import type {
  BindingParamValue,
  ProcedureBookBinding,
  ValueExpression,
} from './procedure-book-definition.schema';

/**
 * 모든 바인딩이 받는 바인딩 검사: 값 식 · 부수효과 · 출력 매핑. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」.
 * 소유자 확인은 `procedure-book-check-binding-owner.ts` 에 있다.
 */

const LITERAL_ESCAPE_PREFIX = '$$';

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
 * 배열 · 객체 값은 잎 값만 본다(「배열 · 객체 입력」). `$principal.userId` 를 쓴 잎은 `principalPaths` 에 모은다.
 */
export function checkValueExpressions(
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
        t.issues.error('binding-unknown-input', t.at, { field }, leafPath);
      }
      return;
    }
    t.issues.error(
      'binding-bad-expression',
      t.at,
      { expression: leaf },
      leafPath,
    );
  });
}

/** 값 식이 가리키는 계약 입력. `$input` 이 아니거나 없는 필드면 `undefined` 다. */
export function inputSpecOf(
  t: ToolCheck,
  value: BindingParamValue,
): ToolCheck['tool']['input'][string] | undefined {
  if (typeof value !== 'string' || !value.startsWith(INPUT_EXPRESSION_PREFIX)) {
    return undefined;
  }
  const field = value.slice(INPUT_EXPRESSION_PREFIX.length);
  return Object.hasOwn(t.tool.input, field) ? t.tool.input[field] : undefined;
}

/** 부수효과 판정(「부수효과 판정」). 읽기 계약은 부수효과가 없는 호출에, 상태를 바꾸는 계약은 있는 호출에 묶는다. */
export function checkEffect(
  t: ToolCheck,
  hasSideEffect: boolean,
  path: string,
  callLabel: string,
): void {
  if (t.tool.type === 'read' && hasSideEffect) {
    t.issues.error('binding-side-effect', t.at, { call: callLabel }, path);
  } else if (t.tool.type !== 'read' && !hasSideEffect) {
    t.issues.warning(
      'binding-write-no-side-effect',
      t.at,
      { call: callLabel },
      path,
    );
  }
}

/** 계약 `output` · `rows` 와 바인딩 매핑이 맞는지 본다. */
export function checkOutputMapping(
  t: ToolCheck,
  binding: ProcedureBookBinding,
): void {
  checkOutputFields(t, binding.output ?? {});
  checkRowFields(t, binding.rows);
}

function checkOutputFields(
  t: ToolCheck,
  output: Readonly<Record<string, string>>,
): void {
  for (const [name, field] of Object.entries(t.tool.output)) {
    if (!field.optional && !Object.hasOwn(output, name)) {
      t.issues.error(
        'binding-output-unmapped:output',
        t.at,
        { field: name },
        'binding.output',
      );
    }
  }
  for (const name of Object.keys(output)) {
    if (!Object.hasOwn(t.tool.output, name)) {
      t.issues.error(
        'binding-output-unknown:output',
        t.at,
        { field: name },
        `binding.output.${name}`,
      );
    }
  }
}

function checkRowFields(
  t: ToolCheck,
  rows: ProcedureBookBinding['rows'],
): void {
  const contractRows = t.tool.rows;
  if (!contractRows) {
    if (rows) {
      t.issues.error(
        'binding-output-unknown:no-rows',
        t.at,
        {},
        'binding.rows',
      );
    }
    return;
  }
  const rowFields = rows?.fields ?? {};
  for (const [name, field] of Object.entries(contractRows)) {
    if (!field.optional && !Object.hasOwn(rowFields, name)) {
      t.issues.error(
        'binding-output-unmapped:rows',
        t.at,
        { field: name },
        rows ? 'binding.rows.fields' : 'binding.rows',
      );
    }
  }
  for (const name of Object.keys(rowFields)) {
    if (!Object.hasOwn(contractRows, name)) {
      t.issues.error(
        'binding-output-unknown:rows',
        t.at,
        { field: name },
        `binding.rows.fields.${name}`,
      );
    }
  }
}
