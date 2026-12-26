import { INPUT_EXPRESSION_PREFIX } from './procedure-book-check-binding-context';
import { PRINCIPAL_USER_ID_PARAM } from './procedure-book-check-context';
import {
  COLLECTED_VARIABLE_PREFIX,
  composeSourceValueName,
  conditionOperatorNames,
  conditionValueName,
  OUTPUT_VARIABLE_PREFIX,
  PRINCIPAL_VARIABLE,
  VALUE_SOURCE_TAGS,
} from './procedure-book-condition';
import type {
  BindingParamValue,
  ProcedureBookDefinition,
  ProcedureBookTool,
} from './procedure-book-definition.schema';
import {
  PROCEDURE_BOOK_REVIEW_FIELDS,
  type ReviewElementType,
  type ReviewFieldTable,
  type ReviewItemKind,
  type ReviewValueForm,
} from './procedure-book-review-fields';

export type { ReviewItemKind } from './procedure-book-review-fields';

/**
 * 템플릿으로 게시하기 전에 사람이 확인할 자리를 정의에서 모은다. 근거: NERV `CLE-SOP-TEMPLATE` 「확인할 자리」.
 * 어느 필드를 보여 주는지는 분류표(`procedure-book-review-fields.ts`)가 정하고 여기서는 표를 따라 값을 읽기만 한다.
 */

/** 확인할 자리 하나 */
export interface ReviewItem {
  kind: ReviewItemKind;
  /** 글이 있는 요소의 종류와 ID. 관계는 이름이 ID 다. */
  element: { type: ReviewElementType; id: string };
  /** 요소 안의 자리(예: `needs.orderId.description`). 다른 글이 없는 요소는 빈 문자열이고 `value` 는 ID 다. */
  path: string;
  value: string;
}

/** 지금 읽는 자리 */
interface Place {
  element: ReviewItem['element'] | null;
  /** 요소가 도구 계약일 때의 입력 규격. 값 식이 가리키는 입력이 있는지 본다. */
  input: ProcedureBookTool['input'];
  /** 정의에 적은 값의 이름. 조건과 작성 재료가 가리키는 값이 있는지 본다. */
  names: ReadonlySet<string>;
  path: string;
}

/**
 * 정의에서 확인할 자리를 모은다. 승인 검증을 통과한 정규형을 받는다.
 *
 * - 순서는 정의에 적힌 순서다. 이름이 정해진 필드는 정의 형식의 순서를 따른다.
 * - 빈 문자열과 없는 값은 뺀다. 다른 글이 하나도 없는 요소는 ID 만 적은 항목 하나로 보여 준다.
 */
export function collectReviewItems(
  definition: ProcedureBookDefinition,
): ReviewItem[] {
  const items: ReviewItem[] = [];
  const names = valueNames(definition);
  const place: Place = { element: null, input: {}, names, path: '' };
  collect(PROCEDURE_BOOK_REVIEW_FIELDS, definition, place, items);
  return items;
}

/** 조건과 작성 재료가 읽을 수 있는 값의 이름. 모두 이름을 적은 자리에서 보인다. */
function valueNames({
  ontology,
  procedures = [],
  tools = [],
}: Partial<ProcedureBookDefinition>): Set<string> {
  return new Set([
    ...(ontology?.classes ?? []).flatMap(({ properties }) => properties),
    ...procedures.flatMap(({ needs, outputs, action }) =>
      [needs, outputs, action?.outcomeCheck?.outputs].flatMap((named) =>
        Object.keys(named ?? {}),
      ),
    ),
    ...tools.flatMap(({ output }) => Object.keys(output ?? {})),
  ]);
}

type JsonObject = Readonly<Record<string, unknown>>;

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function below(place: Place, name: string): Place {
  const path = place.path === '' ? name : `${place.path}.${name}`;
  return { ...place, path };
}

function at(place: Place, index: number): Place {
  return { ...place, path: `${place.path}[${index}]` };
}

function collect(
  table: ReviewFieldTable,
  value: unknown,
  place: Place,
  items: ReviewItem[],
): void {
  if (value === undefined || value === null) return;
  switch (table.type) {
    case 'hide':
      return;
    case 'show':
      collectShown(table.kind, table.form, value, place, items);
      return;
    case 'fields':
      if (isObject(value)) {
        collectFields(table.fields, value, place, items);
      } else if (table.scalar) {
        collect(table.scalar, value, place, items);
      }
      return;
    case 'list':
      (value as readonly unknown[]).forEach((item, index) =>
        collect(table.item, item, at(place, index), items),
      );
      return;
    case 'map':
      for (const [key, item] of Object.entries(value)) {
        collect(table.key, key, below(place, key), items);
        collect(table.value, item, below(place, key), items);
      }
      return;
    case 'services': {
      const { service } = value as { service: keyof typeof table.services };
      collect(table.services[service], value, place, items);
      return;
    }
    case 'elements':
      for (const item of value as readonly JsonObject[]) {
        const id = item[table.idField] as string;
        const element = { type: table.element, id };
        const input = (item.input ?? {}) as Place['input'];
        const before = items.length;
        const inside = { ...place, element, input, path: '' };
        collectFields(table.fields, item, inside, items);
        if (items.length === before) {
          items.push({ kind: table.kind, element, path: '', value: id });
        }
      }
  }
}

function collectFields(
  fields: Readonly<Record<string, ReviewFieldTable>>,
  value: JsonObject,
  place: Place,
  items: ReviewItem[],
): void {
  for (const [name, table] of Object.entries(fields)) {
    collect(table, value[name], below(place, name), items);
  }
}

function collectShown(
  kind: ReviewItemKind,
  form: ReviewValueForm,
  value: unknown,
  place: Place,
  items: ReviewItem[],
): void {
  if (form === 'keyed') {
    collectShown(kind, 'list', [...keysIn(value)], place, items);
  }
  if (form === 'fixed' || form === 'keyed') {
    collectFixedValues(kind, value as BindingParamValue, place, items);
    return;
  }
  const text = readableText(form, value, place.names);
  if (text === '') return;
  if (place.element === null) {
    throw new Error(`요소 밖의 필드는 보여 줄 수 없다: ${place.path}`);
  }
  items.push({ kind, element: place.element, path: place.path, value: text });
}

/** 배열 · 객체 입력에 적은 키. 적힌 순서이고 겹치면 한 번만 센다. */
function keysIn(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) keysIn(item, found);
  } else if (isObject(value)) {
    for (const [key, item] of Object.entries(value)) {
      found.add(key);
      keysIn(item, found);
    }
  }
  return found;
}

/** 배열 · 객체 입력의 잎마다 고정 값을 모은다. */
function collectFixedValues(
  kind: ReviewItemKind,
  value: BindingParamValue,
  place: Place,
  items: ReviewItem[],
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) =>
      collectFixedValues(kind, item, at(place, index), items),
    );
  } else if (typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      collectFixedValues(kind, item, below(place, key), items);
    }
  } else if (!isReference(value, place.input)) {
    collectShown(kind, 'text', value, place, items);
  }
}

/**
 * 값 하나 전체가 참조 식인가. `$` 로 시작해도 가리키는 입력이 없으면 사람이 적은 글로 보고 보여 준다. 그런 값은 승인 검증이
 * 막지만 여기서 숨기면 확인하지 않은 글이 게시된다.
 */
function isReference(
  value: string | number | boolean,
  input: Place['input'],
): boolean {
  if (typeof value !== 'string') return false;
  if (value === PRINCIPAL_USER_ID_PARAM) return true;
  return (
    value.startsWith(INPUT_EXPRESSION_PREFIX) &&
    Object.hasOwn(input, value.slice(INPUT_EXPRESSION_PREFIX.length))
  );
}

/** 값을 사람이 읽을 글로 바꾼다. 보여 줄 글이 없으면 빈 문자열이다. */
function readableText(
  form: Exclude<ReviewValueForm, 'fixed' | 'keyed'>,
  value: unknown,
  names: Place['names'],
): string {
  switch (form) {
    case 'id':
      return '';
    case 'text':
      return textOf(value);
    case 'list':
      return joined(value as readonly unknown[]);
    case 'labels':
      return joined(
        Object.entries(value as JsonObject).map(
          ([code, name]) => `${code}: ${textOf(name)}`,
        ),
      );
    case 'json':
      return value === '' ? '' : JSON.stringify(value);
    case 'constants':
      return joined(conditionConstants(value, names));
    case 'unknown':
      return joined(
        (value as readonly string[]).filter((source) => {
          const name = composeSourceValueName(source);
          return name !== null && !names.has(name);
        }),
      );
  }
}

function textOf(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function joined(values: readonly unknown[]): string {
  return values
    .map(textOf)
    .filter((text) => text !== '')
    .join(', ');
}

/** 조건이 읽는 이름이 정의나 형식에 있는가. 접두어가 붙은 이름은 뗀 이름으로 본다. */
function isKnownName(name: string, known: Place['names']): boolean {
  if (name === PRINCIPAL_VARIABLE || `$${name}` === PRINCIPAL_USER_ID_PARAM) {
    return true;
  }
  const prefix = [COLLECTED_VARIABLE_PREFIX, OUTPUT_VARIABLE_PREFIX].find(
    (item) => name.startsWith(item),
  );
  return known.has(name.slice(prefix?.length ?? 0));
}

/**
 * 조건식에 적은 상수를 적힌 순서로 모은다. 연산자가 읽는 값의 이름은 승인 검증 · runner 와 같은 규칙
 * ({@link conditionOperatorNames})으로 가려 뺀다. 정의에 없는 이름은 승인할 때 경고만 하고 다른 자리에서 보이지도 않으므로
 * 상수처럼 보여 준다. `hasSource` 의 출처 태그는 형식이 정한 값이라 뺀다.
 */
function conditionConstants(
  rule: unknown,
  known: Place['names'],
  found: unknown[] = [],
): unknown[] {
  if (Array.isArray(rule)) {
    for (const item of rule) conditionConstants(item, known, found);
    return found;
  }
  if (!isObject(rule)) {
    found.push(rule);
    return found;
  }
  for (const [operator, raw] of Object.entries(rule)) {
    const names = conditionOperatorNames(operator, raw);
    let nameCount = 0;
    // 이름은 인자에 적힌 순서로 나온다. 같은 글자의 상수가 뒤에 있어도 이름만큼만 뺀다.
    for (const arg of [raw].flat(2)) {
      if (
        nameCount < names.length &&
        conditionValueName(arg) === names[nameCount]
      ) {
        if (!isKnownName(names[nameCount], known)) found.push(arg);
        nameCount += 1;
      } else if (operator !== 'hasSource' || !isSourceTag(arg)) {
        conditionConstants(arg, known, found);
      }
    }
  }
  return found;
}

function isSourceTag(value: unknown): boolean {
  return (VALUE_SOURCE_TAGS as readonly unknown[]).includes(value);
}
