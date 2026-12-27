import { z } from 'zod';
import {
  compareWithSchema,
  reviewTablePaths,
  classifies,
  schemaFieldPaths,
  schemaFields,
} from './__test-utils__/schema-field-paths';
import { procedureBookDefinitionSchema } from './procedure-book-definition.schema';
import {
  PROCEDURE_BOOK_REVIEW_FIELDS,
  type ReviewHideReason,
} from './procedure-book-review-fields';

const shape = procedureBookDefinitionSchema.shape;

/** 절차 하나의 스키마를 바꾼 정의 스키마 */
function withProcedure(
  change: (procedure: z.ZodObject) => z.ZodType,
): z.ZodType {
  const procedure = shape.procedures.unwrap().element;
  return procedureBookDefinitionSchema.extend({
    procedures: z.array(change(procedure)).default(() => []),
  });
}

const pathsHiddenAs = (reason: ReviewHideReason): string[] =>
  reviewTablePaths(PROCEDURE_BOOK_REVIEW_FIELDS).flatMap(({ path, rule }) =>
    rule.type === 'hide' && rule.reason === reason ? [path] : [],
  );

describe('PROCEDURE_BOOK_REVIEW_FIELDS', () => {
  it('정의 형식의 모든 필드를 분류하고 형식에 없는 항목은 두지 않는다', () => {
    expect(
      compareWithSchema(
        PROCEDURE_BOOK_REVIEW_FIELDS,
        procedureBookDefinitionSchema,
      ),
    ).toEqual({ missing: [], stale: [] });
  });

  it('바인딩 종류마다 따로 분류한다', () => {
    const paths = reviewTablePaths(PROCEDURE_BOOK_REVIEW_FIELDS).map(
      (entry) => entry.path,
    );
    for (const service of [
      'cafe24',
      'makeshop',
      'http',
      'email',
      'webhook',
      'mcp',
      'workflow',
    ]) {
      expect(paths).toContain(`tools[].binding<${service}>.owner.check`);
    }
  });

  it('자유로운 글을 적는 필드를 형식이 정한 값으로 숨기지 않는다', () => {
    const fields = [...schemaFields(procedureBookDefinitionSchema)];
    const hidden = pathsHiddenAs('setting');
    expect(hidden.length).toBeGreaterThan(0);
    expect(
      hidden.filter((path) =>
        fields.some(([field, text]) => text && classifies(path, field)),
      ),
    ).toEqual([]);
  });

  it('서비스가 정한 이름으로 숨기는 곳은 쇼핑몰과 이메일 바인딩뿐이다', () => {
    const services = pathsHiddenAs('service').map(
      (path) => /^tools\[\]\.binding<(\w+)>/.exec(path)?.[1],
    );
    expect(new Set(services)).toEqual(new Set(['cafe24', 'makeshop', 'email']));
  });

  describe('형식이 바뀌면 어긋난 필드를 찾는다', () => {
    it.each<[string, z.ZodType, string[]]>([
      [
        '최상위에 더한 필드',
        procedureBookDefinitionSchema.extend({ memo: z.string().optional() }),
        ['memo'],
      ],
      [
        '절차에 더한 필드',
        withProcedure((procedure) => procedure.extend({ memo: z.string() })),
        ['procedures[].memo'],
      ],
      [
        '묶어 적은 필드가 객체로 바뀌었을 때',
        withProcedure((procedure) =>
          procedure.extend({
            next: z.array(z.strictObject({ id: z.string(), why: z.string() })),
          }),
        ),
        ['procedures[].next[].id', 'procedures[].next[].why'],
      ],
      [
        '도구 계약에 더한 바인딩 종류',
        procedureBookDefinitionSchema.extend({
          tools: z.array(
            shape.tools.unwrap().element.extend({
              binding: z.discriminatedUnion('service', [
                ...shape.tools.unwrap().element.shape.binding.unwrap().options,
                z.strictObject({
                  service: z.literal('fax'),
                  number: z.string(),
                }),
              ]),
            }),
          ),
        }),
        ['tools[].binding<fax>.service', 'tools[].binding<fax>.number'],
      ],
    ])('%s', (_name, schema, missing) => {
      expect(
        compareWithSchema(PROCEDURE_BOOK_REVIEW_FIELDS, schema).missing,
      ).toEqual(missing);
    });

    it('형식에서 뺀 필드가 표에 남아 있을 때', () => {
      expect(
        compareWithSchema(
          PROCEDURE_BOOK_REVIEW_FIELDS,
          withProcedure((procedure) => procedure.omit({ unavailable: true })),
        ),
      ).toEqual({ missing: [], stale: ['procedures[].unavailable'] });
    });
  });
});

describe('schemaFields', () => {
  it('아무 글이나 적을 수 있는 자리를 가른다', () => {
    const fields = schemaFields(
      z.strictObject({
        text: z.string().optional(),
        json: z.json(),
        record: z.record(z.string(), z.number()),
        mixed: z.union([z.literal('auto'), z.string()]),
        choice: z.string().pipe(z.enum(['a', 'b'])),
        flag: z.boolean(),
        count: z.number(),
        fixed: z.literal('x'),
      }),
    );
    expect(
      [...fields].filter(([, text]) => text).map(([path]) => path),
    ).toEqual(['text', 'json', 'record{key}', 'mixed']);
  });
});

describe('schemaFieldPaths', () => {
  it('감싸는 형식을 모두 풀어 안쪽 필드를 찾는다', () => {
    const inner = z.strictObject({ a: z.string() });
    expect(
      schemaFieldPaths(
        z.strictObject({
          optional: inner.optional(),
          nullable: inner.nullable(),
          nonoptional: inner.optional().nonoptional(),
          default: inner.default(() => ({ a: '' })),
          prefault: inner.prefault(() => ({ a: '' })),
          caught: inner.catch(() => ({ a: '' })),
          readonly: inner.readonly(),
          refined: inner.refine(() => true),
          transformed: inner.transform((value) => value.a),
          preprocessed: z.preprocess((value) => value, inner),
          piped: inner
            .transform((value) => ({ b: value.a }))
            .pipe(z.strictObject({ b: z.string() })),
          lazy: z.lazy(() => inner),
          array: z.array(inner),
          record: z.record(z.string(), inner),
          union: z.union([
            z.string(),
            inner,
            z.strictObject({ b: z.string() }),
          ]),
          variants: z.discriminatedUnion('type', [
            z.strictObject({ type: z.literal('x'), a: z.string() }),
            z.strictObject({ type: z.literal('y'), b: z.string() }),
          ]),
        }),
      ),
    ).toEqual([
      'optional.a',
      'nullable.a',
      'nonoptional.a',
      'default.a',
      'prefault.a',
      'caught.a',
      'readonly.a',
      'refined.a',
      'transformed.a',
      'preprocessed.a',
      'piped.a',
      'piped.b',
      'lazy.a',
      'array[].a',
      'record{key}',
      'record{}.a',
      'union',
      'union.a',
      'union.b',
      'variants<x>.type',
      'variants<x>.a',
      'variants<y>.type',
      'variants<y>.b',
    ]);
  });

  it('자유 JSON 은 한 자리로 보고 이름이 있는 재귀 필드는 한 번 펼친다', () => {
    const tree: z.ZodType = z.lazy(() =>
      z.strictObject({ label: z.string(), children: z.array(tree) }),
    );
    expect(schemaFieldPaths(z.strictObject({ json: z.json(), tree }))).toEqual([
      'json',
      'tree.label',
      'tree.children[]',
    ]);
  });

  it('펼칠 줄 모르는 형식은 말없이 넘기지 않는다', () => {
    expect(() => schemaFieldPaths(z.strictObject({ when: z.date() }))).toThrow(
      '펼칠 줄 모르는 스키마 형식이다: date',
    );
  });
});
