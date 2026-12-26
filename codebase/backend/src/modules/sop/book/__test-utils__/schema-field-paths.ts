import type { z } from 'zod';
import type {
  ReviewFieldRule,
  ReviewFieldTable,
} from '../procedure-book-review-fields';

/**
 * Zod 스키마와 확인할 자리 분류표를 같은 꼴의 필드 경로로 펼친다. `procedure-book-review-*.spec.ts` 가 둘을 견준다.
 *
 * 경로 표기: 객체 필드는 `.이름`, 배열 원소는 `[]`, 레코드의 키는 `{key}`, 레코드의 값은 `{}`, 바인딩 종류는 `<http>` 다.
 */

type AnySchema = z.core.$ZodType;

/** 감싸는 형식을 벗긴 스키마의 모양 */
type Shape =
  /** 단일 값. `text` 는 아무 글이나 적을 수 있는지다. */
  | { type: 'scalar'; text: boolean }
  /** 아무 JSON 이나 받는 자리. 형식에 이름이 있는 필드가 없다. */
  | { type: 'open' }
  /** 자기 자신을 가리킬 수 있는 자리. 되풀이는 펼치는 쪽이 끊는다. */
  | { type: 'lazy'; self: AnySchema; inner: AnySchema }
  | { type: 'object'; fields: Readonly<Record<string, AnySchema>> }
  | { type: 'array'; item: AnySchema }
  | { type: 'record'; value: AnySchema }
  | { type: 'union'; options: readonly AnySchema[] }
  | { type: 'variants'; by: string; options: ReadonlyMap<string, AnySchema> };

/** 필드의 모양을 바꾸지 않는 형식을 벗긴다. */
function unwrap(schema: AnySchema): z.core.$ZodTypes {
  const current = schema as z.core.$ZodTypes;
  const { def } = current._zod;
  switch (def.type) {
    case 'optional':
    case 'nullable':
    case 'nonoptional':
    case 'default':
    case 'prefault':
    case 'catch':
    case 'readonly':
      return unwrap(def.innerType);
    default:
      return current;
  }
}

function shapeOf(schema: AnySchema): Shape {
  const current = unwrap(schema);
  const { def } = current._zod;
  switch (def.type) {
    case 'pipe': {
      // 변환 함수에는 모양이 없다. 양쪽 가운데 모양이 있는 쪽을 모두 본다.
      const sides = [def.in, def.out].filter(
        (side) => unwrap(side)._zod.def.type !== 'transform',
      );
      // 앞쪽이 단일 값이면 뒤쪽이 받는 값을 더 좁힌다(`z.string().pipe(z.enum(…))`).
      const [first, last] = [sides[0], sides[sides.length - 1]];
      return shapeOf(first).type === 'scalar'
        ? shapeOf(last)
        : { type: 'union', options: sides };
    }
    case 'lazy':
      return isOpenJson(current)
        ? { type: 'open' }
        : { type: 'lazy', self: current, inner: def.getter() };
    case 'object':
      return { type: 'object', fields: def.shape };
    case 'array':
      return { type: 'array', item: def.element };
    case 'record':
      return { type: 'record', value: def.valueType };
    case 'union': {
      const by = (def as z.core.$ZodDiscriminatedUnionDef).discriminator;
      return by === undefined
        ? { type: 'union', options: def.options }
        : { type: 'variants', by, options: variantsOf(def.options, by) };
    }
    case 'any':
    case 'unknown':
      return { type: 'open' };
    case 'string':
      return { type: 'scalar', text: true };
    case 'number':
    case 'boolean':
    case 'null':
    case 'enum':
    case 'literal':
      return { type: 'scalar', text: false };
    default:
      // 모르는 형식을 말없이 넘기면 그 안의 필드가 표에서 빠져도 테스트가 통과한다.
      throw new Error(`펼칠 줄 모르는 스키마 형식이다: ${def.type}`);
  }
}

function variantsOf(
  options: readonly AnySchema[],
  by: string,
): ReadonlyMap<string, AnySchema> {
  const variants = new Map<string, AnySchema>();
  for (const option of options) {
    const shape = shapeOf(option);
    const tag = shape.type === 'object' ? shape.fields[by] : undefined;
    const def = (tag as z.core.$ZodTypes | undefined)?._zod.def;
    if (def?.type !== 'literal') {
      throw new Error(`종류를 가르는 필드가 고정 값이 아니다: ${by}`);
    }
    for (const value of def.values) variants.set(String(value), option);
  }
  return variants;
}

/** 자기 자신을 가리키는 배열 · 레코드 · 단일 값만으로 된 JSON 인가. 이름이 있는 필드가 하나라도 있으면 아니다. */
function isOpenJson(schema: AnySchema, seen = new Set<AnySchema>()): boolean {
  const current = unwrap(schema);
  const { def } = current._zod;
  if (def.type === 'lazy') {
    if (seen.has(current)) return true;
    return isOpenJson(def.getter(), new Set(seen).add(current));
  }
  const shape = shapeOf(current);
  switch (shape.type) {
    case 'array':
      return isOpenJson(shape.item, seen);
    case 'record':
      return isOpenJson(shape.value, seen);
    case 'union':
      return shape.options.every((option) => isOpenJson(option, seen));
    default:
      return shape.type === 'scalar' || shape.type === 'open';
  }
}

function child(path: string, name: string): string {
  return path === '' ? name : `${path}.${name}`;
}

/** 스키마에 있는 모든 필드의 경로. 스키마에 적힌 순서이고 겹치는 경로는 하나만 둔다. */
export function schemaFieldPaths(schema: AnySchema): string[] {
  return [...schemaFields(schema).keys()];
}

/** 필드의 경로 → 아무 글이나 적을 수 있는 자리인가. 레코드의 키도 하나의 자리다. */
export function schemaFields(schema: AnySchema): ReadonlyMap<string, boolean> {
  const paths = new Map<string, boolean>();
  const add = (path: string, text: boolean): void => {
    paths.set(path, text || paths.get(path) === true);
  };
  const walk = (
    current: AnySchema,
    path: string,
    seen: ReadonlySet<AnySchema>,
  ): void => {
    const shape = shapeOf(current);
    switch (shape.type) {
      case 'scalar':
        add(path, shape.text);
        return;
      case 'open':
        add(path, true);
        return;
      case 'lazy':
        if (seen.has(shape.self)) add(path, true);
        else walk(shape.inner, path, new Set(seen).add(shape.self));
        return;
      case 'object':
        for (const [name, field] of Object.entries(shape.fields)) {
          walk(field, child(path, name), seen);
        }
        return;
      case 'array':
        walk(shape.item, `${path}[]`, seen);
        return;
      case 'record':
        add(`${path}{key}`, true);
        walk(shape.value, `${path}{}`, seen);
        return;
      case 'union':
        for (const option of shape.options) walk(option, path, seen);
        return;
      case 'variants':
        for (const [name, option] of shape.options) {
          walk(option, `${path}<${name}>`, seen);
        }
    }
  };
  walk(schema, '', new Set());
  return paths;
}

/** 정의에 실제로 적힌 문자열이나 레코드 키 하나 */
export interface DefinitionText {
  /** 필드 경로. {@link schemaFieldPaths} 와 같은 꼴이다. */
  field: string;
  /** 최상위 목록에서의 자리(예: `procedures[2]`) */
  owner: string;
  text: string;
  /** 레코드나 자유 JSON 객체의 키인가 */
  key: boolean;
  /** 자유 JSON 안의 글이면 그 JSON 전체 */
  open?: unknown;
}

/** 정의에 적힌 모든 문자열 잎과 레코드 키. 분류표를 보지 않고 스키마만 따라간다. */
export function definitionTexts(
  schema: z.ZodType,
  definition: unknown,
): DefinitionText[] {
  const texts: DefinitionText[] = [];
  const openTexts = (
    value: unknown,
    visit: (text: string, key: boolean) => void,
  ): void => {
    if (typeof value === 'string') visit(value, false);
    else if (Array.isArray(value)) {
      for (const item of value) openTexts(item, visit);
    } else if (value !== null && typeof value === 'object') {
      for (const [key, item] of Object.entries(value)) {
        visit(key, true);
        openTexts(item, visit);
      }
    }
  };
  const walk = (
    current: AnySchema,
    value: unknown,
    field: string,
    path: string,
  ): void => {
    if (value === undefined || value === null) return;
    const owner = /^(?:ontology\.)?\w+\[\d+\]/.exec(path)?.[0] ?? '';
    const shape = shapeOf(current);
    switch (shape.type) {
      case 'scalar':
        if (typeof value === 'string')
          texts.push({ field, owner, text: value, key: false });
        return;
      case 'open':
        openTexts(value, (text, key) =>
          texts.push({ field, owner, text, key, open: value }),
        );
        return;
      case 'lazy':
        walk(shape.inner, value, field, path);
        return;
      case 'object':
        for (const [name, fieldSchema] of Object.entries(shape.fields)) {
          walk(
            fieldSchema,
            (value as Record<string, unknown>)[name],
            child(field, name),
            child(path, name),
          );
        }
        return;
      case 'array':
        (value as unknown[]).forEach((item, index) =>
          walk(shape.item, item, `${field}[]`, `${path}[${index}]`),
        );
        return;
      case 'record':
        for (const [key, item] of Object.entries(value)) {
          texts.push({ field: `${field}{key}`, owner, text: key, key: true });
          walk(shape.value, item, `${field}{}`, child(path, key));
        }
        return;
      case 'union': {
        const option = shape.options.find(
          (candidate) => (candidate as z.ZodType).safeParse(value).success,
        );
        if (option) walk(option, value, field, path);
        return;
      }
      case 'variants': {
        const name = String((value as Record<string, unknown>)[shape.by]);
        const option = shape.options.get(name);
        if (option) walk(option, value, `${field}<${name}>`, path);
      }
    }
  };
  walk(schema, definition, '', '');
  return texts;
}

/** 분류표에 적힌 모든 필드의 경로와 분류 */
export function reviewTablePaths(
  table: ReviewFieldTable,
  path = '',
): { path: string; rule: ReviewFieldRule }[] {
  switch (table.type) {
    case 'show':
    case 'hide':
      return [{ path, rule: table }];
    case 'fields':
      return [
        ...(table.scalar ? [{ path, rule: table.scalar }] : []),
        ...fieldPaths(table.fields, path),
      ];
    case 'elements':
      return fieldPaths(table.fields, `${path}[]`);
    case 'list':
      return reviewTablePaths(table.item, `${path}[]`);
    case 'map':
      return [
        { path: `${path}{key}`, rule: table.key },
        ...reviewTablePaths(table.value, `${path}{}`),
      ];
    case 'services':
      return Object.entries(table.services).flatMap(([name, service]) =>
        reviewTablePaths(service, `${path}<${name}>`),
      );
  }
}

function fieldPaths(
  fields: Readonly<Record<string, ReviewFieldTable>>,
  path: string,
): { path: string; rule: ReviewFieldRule }[] {
  return Object.entries(fields).flatMap(([name, field]) =>
    reviewTablePaths(field, child(path, name)),
  );
}

/**
 * 표의 항목이 스키마의 필드를 분류하는가. 목록 원소와 레코드의 키 · 값은 그 필드에 한 번만 적어도 된다. 형식에 이름이 있는
 * 필드는 묶어 적지 못한다. 묶을 수 있으면 나중에 더한 필드가 말없이 옛 분류를 따른다.
 */
export function classifies(tablePath: string, schemaPath: string): boolean {
  return (
    schemaPath.startsWith(tablePath) &&
    /^(?:\[\]|\{\}|\{key\})*$/.test(schemaPath.slice(tablePath.length))
  );
}

/** 표에 없는 스키마 필드(`missing`)와 스키마에 없는 표 항목(`stale`) */
export function compareWithSchema(
  table: ReviewFieldTable,
  schema: AnySchema,
): { missing: string[]; stale: string[] } {
  const fields = schemaFieldPaths(schema);
  const entries = reviewTablePaths(table).map((entry) => entry.path);
  return {
    missing: fields.filter(
      (field) => !entries.some((entry) => classifies(entry, field)),
    ),
    stale: entries.filter(
      (entry) => !fields.some((field) => classifies(entry, field)),
    ),
  };
}
