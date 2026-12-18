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

/** 부수효과 판정(「부수효과 판정」). 읽기 계약은 부수효과가 없는 호출에, 상태를 바꾸는 계약은 있는 호출에 묶는다. */
export function checkEffect(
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
}

function checkRowFields(
  t: ToolCheck,
  rows: ProcedureBookBinding['rows'],
): void {
  const contractRows = t.tool.rows;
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
