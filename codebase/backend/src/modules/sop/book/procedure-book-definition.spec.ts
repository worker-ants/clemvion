import { z } from 'zod';
import { normalizeProcedureBookDefinition } from './procedure-book-definition';
import { definitionErrorText } from './procedure-book-definition-messages';
import type { ProcedureBookDefinition } from './procedure-book-definition.schema';
import { issuesFromZod } from './procedure-book-errors';

/**
 * 절차집 정의의 구조 검사와 정규형. 근거: NERV `CLE-SOP-BOOK-SCHEMA` 「공통 규칙」 · 각 표의 기본값,
 * `CLE-SOP-BOOK` REQ-SOPBOOK-007.
 */

function normalizeOk(input: unknown): ProcedureBookDefinition {
  const result = normalizeProcedureBookDefinition(input);
  if (!result.ok) {
    throw new Error(`expected ok, got ${JSON.stringify(result.errors)}`);
  }
  return result.definition;
}

function errorsOf(input: unknown) {
  const result = normalizeProcedureBookDefinition(input);
  if (result.ok) {
    throw new Error('expected structure errors');
  }
  return result.errors;
}

function withProcedure(procedure: Record<string, unknown>) {
  return { formatVersion: 1, procedures: [procedure] };
}

function withTool(tool: Record<string, unknown>) {
  return { formatVersion: 1, tools: [tool] };
}

describe('normalizeProcedureBookDefinition — 에러의 한도', () => {
  const listOf = (input: unknown) => {
    const result = normalizeProcedureBookDefinition(input);
    if (result.ok) throw new Error('expected structure errors');
    return result;
  };
  /** 정의 형식에 없는 최상위 키 `count` 개 */
  const unknownKeys = (count: number) => ({
    formatVersion: 1,
    ...Object.fromEntries(
      Array.from({ length: count }, (_, index) => [`extra${index}`, 1]),
    ),
  });

  it('한도까지는 모두 싣고 전체 수가 같다', () => {
    const { errors, totalErrors, totalErrorsExact } = listOf(unknownKeys(200));
    expect(errors).toHaveLength(200);
    expect({ totalErrors, totalErrorsExact }).toEqual({
      totalErrors: 200,
      totalErrorsExact: true,
    });
  });

  it('한도를 넘으면 앞에서부터 싣고 찾은 수를 모두 센다', () => {
    const { errors, totalErrors, totalErrorsExact } = listOf(unknownKeys(230));
    expect(errors.map((error) => error.path)).toEqual(
      Array.from({ length: 200 }, (_, index) => `extra${index}`),
    );
    expect({ totalErrors, totalErrorsExact }).toEqual({
      totalErrors: 230,
      totalErrorsExact: true,
    });
  });

  it('여러 모양을 받는 자리의 안쪽 에러도 하나씩 센다', () => {
    const { errors, totalErrors } = listOf(
      withProcedure({
        id: 'p',
        label: 'P',
        needs: {
          값: {
            type: { kind: 'string' },
            acquire: [{ api: 't', ...unknownKeys(230) }],
          },
        },
      }),
    );
    expect(errors).toHaveLength(200);
    // 조회 단계에는 `formatVersion` 도 없는 키다.
    expect(totalErrors).toBe(231);
  });

  it('값의 모양을 보는 검사는 한도를 넘으면 멈추고 그 수 이상이라고 알린다', () => {
    const { errors, totalErrors, totalErrorsExact } = listOf({
      formatVersion: 1,
      guides: Array.from({ length: 230 }, () =>
        JSON.parse('{"acl":{"__proto__":[]}}'),
      ),
    });
    expect(errors).toHaveLength(200);
    expect(errors[199].path).toBe('guides[199].acl.__proto__');
    expect({ totalErrors, totalErrorsExact }).toEqual({
      totalErrors: 201,
      totalErrorsExact: false,
    });
  });

  it('값이 너무 많아 멈췄으면 그 수 이상이라고 알린다', () => {
    const { errors, totalErrors, totalErrorsExact } = listOf({
      formatVersion: 1,
      tools: new Array(1_000_001).fill(0),
    });
    expect(errors.map((error) => error.code)).toEqual(['too-many-values']);
    expect({ totalErrors, totalErrorsExact }).toEqual({
      totalErrors: 1,
      totalErrorsExact: false,
    });
  });

  it('긴 경로는 자르고 잘랐다고 표시한다', () => {
    const at = (length: number) => 'k'.repeat(length);
    const { errors } = listOf({
      formatVersion: 1,
      [at(1_000)]: 1,
      [at(1_001)]: 1,
    });
    expect(errors).toEqual([
      { path: at(1_000), ...definitionErrorText('unknown-key') },
      {
        path: `${at(999)}…`,
        pathTruncated: true,
        ...definitionErrorText('unknown-key'),
      },
    ]);
  });
});

describe('issuesFromZod — 여러 모양을 받는 자리', () => {
  it('종류가 맞는 갈래가 여럿이면 종류가 틀렸다고 하지 않는다', () => {
    const schema = z.union([
      z.string().startsWith('a'),
      z.string().startsWith('b'),
      z.number(),
    ]);
    const parsed = schema.safeParse('c');
    expect(issuesFromZod(parsed.error?.issues ?? [], 'c').items).toEqual([
      { path: [], text: definitionErrorText('unsupported-shape') },
    ]);
  });
});

describe('definitionErrorText — 끼우는 값의 길이', () => {
  it('300자까지는 그대로 끼운다', () => {
    const tag = 't'.repeat(300);
    const text = definitionErrorText('yaml-custom-tag', { tag });
    expect(text.params).toEqual({ tag });
    expect(text.message).toContain(tag);
  });

  it('넘으면 문장과 params 에 같은 자른 값을 싣는다', () => {
    const text = definitionErrorText('yaml-custom-tag', {
      tag: 't'.repeat(301),
    });
    const cut = `${'t'.repeat(299)}…`;
    expect(text.params).toEqual({ tag: cut });
    expect(text.message).toBe(`Custom tags can't be used: ${cut}`);
  });
});

describe('normalizeProcedureBookDefinition — 정규형', () => {
  it('formatVersion 만 있는 정의는 빈 목록과 빈 개념 체계로 채운다', () => {
    expect(normalizeOk({ formatVersion: 1 })).toEqual({
      formatVersion: 1,
      ontology: { classes: [], instances: [], relations: [], edges: [] },
      procedures: [],
      tools: [],
      guides: [],
    });
  });

  it('각 표의 기본값을 채운다', () => {
    const definition = normalizeOk({
      formatVersion: 1,
      ontology: {
        classes: [{ id: '주문' }],
        instances: [{ id: 'c.return', classId: '문의유형', label: '반품' }],
        relations: [{ name: 'handles' }],
        edges: [{ from: 'c.return', to: 'p.return', name: 'handles' }],
      },
      procedures: [
        {
          id: 'p.return',
          label: '반품',
          needs: {
            주문번호: { type: { kind: 'string' } },
            사유: {
              type: { kind: 'text' },
              acquire: ['compose'],
              compose: { from: ['conversation'] },
            },
          },
          action: { toolId: 'orders.return', type: 'create' },
          failure: { onBusiness: 'p.human' },
          guides: { search: { toolId: 'guides.search' } },
        },
      ],
      tools: [{ id: 'orders.return', type: 'create' }],
      guides: [{ id: 'kb.return', title: '반품', body: '14일' }],
    });

    expect(definition.ontology.classes[0]).toEqual({
      id: '주문',
      anchorable: false,
      properties: [],
    });
    expect(definition.ontology.instances[0]).toEqual({
      id: 'c.return',
      classId: '문의유형',
      label: '반품',
      guides: [],
    });
    expect(definition.ontology.relations[0]).toEqual({
      name: 'handles',
      traversable: false,
      direction: 'out',
    });

    const procedure = definition.procedures[0];
    expect(procedure).toEqual({
      id: 'p.return',
      label: '반품',
      entry: false,
      needs: {
        주문번호: {
          type: { kind: 'string' },
          required: true,
          grounding: 'loose',
          acquire: ['ask'],
        },
        사유: {
          type: { kind: 'text' },
          required: true,
          grounding: 'loose',
          acquire: ['compose'],
          compose: { from: ['conversation'], maxLength: 200 },
        },
      },
      automation: 'auto',
      action: {
        toolId: 'orders.return',
        type: 'create',
        params: {},
        idempotencyKey: [],
      },
      outputs: {},
      failure: { retries: 0, onBusiness: 'p.human' },
      next: [],
      guides: { inject: [], search: { toolId: 'guides.search', topK: 3 } },
    });

    expect(definition.tools[0]).toEqual({
      id: 'orders.return',
      type: 'create',
      access: 'public',
      requiredRoles: [],
      input: {},
      output: {},
      returns: 'data',
    });
    expect(definition.guides[0]).toEqual({
      id: 'kb.return',
      title: '반품',
      body: '14일',
      acl: { roles: [] },
    });
  });

  it('계약의 source 는 적은 값만 두고 빼면 키를 만들지 않는다', () => {
    const tools = (source?: string) =>
      normalizeProcedureBookDefinition({
        formatVersion: 1,
        tools: [
          {
            id: 'kb',
            type: 'read',
            returns: 'guides',
            ...(source && { source }),
          },
        ],
      });

    const chosen = tools('knowledge_base');
    expect(chosen.ok && chosen.definition.tools[0].source).toBe(
      'knowledge_base',
    );
    const omitted = tools();
    expect(
      omitted.ok && Object.keys(omitted.definition.tools[0]),
    ).not.toContain('source');
    expect(tools('website').ok).toBe(false);
  });

  it('절차의 failure · guides 를 빼면 { retries: 0 } · { inject: [] } 를 채운다', () => {
    const [procedure] = normalizeOk(
      withProcedure({ id: 'p', label: 'P' }),
    ).procedures;
    expect(procedure.failure).toEqual({ retries: 0 });
    expect(procedure.guides).toEqual({ inject: [] });
  });

  it('결과 확인 조회의 params · outputs 기본값을 채운다', () => {
    const [procedure] = normalizeOk(
      withProcedure({
        id: 'p',
        label: 'P',
        action: {
          toolId: 'orders.cancel',
          type: 'update',
          outcomeCheck: {
            toolId: 'orders.get',
            succeeded: { '==': [{ var: 'output.상태' }, '취소'] },
          },
        },
      }),
    ).procedures;
    expect(procedure.action?.outcomeCheck).toEqual({
      toolId: 'orders.get',
      params: {},
      succeeded: { '==': [{ var: 'output.상태' }, '취소'] },
      outputs: {},
    });
  });

  it('정규형을 다시 넣으면 그대로 나온다', () => {
    const once = normalizeOk({
      formatVersion: 1,
      procedures: [
        {
          id: 'p',
          label: 'P',
          needs: { n: { type: { kind: 'enum', values: ['a', 'b'] } } },
        },
      ],
      guides: [{ id: 'g', title: 't', body: 'b' }],
    });
    expect(normalizeOk(once)).toEqual(once);
  });

  it('조건식과 기본값에는 아무 JSON 값이나 적을 수 있다', () => {
    const [procedure] = normalizeOk(
      withProcedure({
        id: 'p',
        label: 'P',
        condition: { and: [{ has: ['주문번호'] }, true] },
        terminal: null,
        needs: {
          n: { type: { kind: 'number' }, default: { nested: [1, null] } },
        },
      }),
    ).procedures;
    expect(procedure.condition).toEqual({ and: [{ has: ['주문번호'] }, true] });
    expect(procedure.terminal).toBeNull();
    expect(procedure.needs.n.default).toEqual({ nested: [1, null] });
  });

  it('승인 검증이 볼 규칙은 저장에서 막지 않는다', () => {
    // 예약어 ID, 32자를 넘는 절차 ID, 값 없는 enum, 없는 계약을 가리키는 action, toolId 없는 검색
    const definition = normalizeOk({
      formatVersion: 1,
      procedures: [
        {
          id: 'NONE',
          label: '예약어',
          action: { toolId: 'no.such.tool', type: 'read' },
          guides: { search: {} },
        },
        { id: 'p'.repeat(40), label: '긴 ID' },
      ],
      tools: [
        {
          id: 't',
          type: 'read',
          access: 'owner',
          input: { kind: { kind: 'enum' } },
        },
      ],
    });
    expect(definition.procedures[0].guides.search).toEqual({ topK: 3 });
  });
});

describe('normalizeProcedureBookDefinition — 구조 에러', () => {
  it('formatVersion 이 없거나 1 이 아니면 에러다', () => {
    expect(errorsOf({})).toEqual([
      { path: 'formatVersion', ...definitionErrorText('missing-required') },
    ]);
    expect(errorsOf({ formatVersion: 2 })).toEqual([
      {
        path: 'formatVersion',
        ...definitionErrorText('fixed-value', { value: '1' }),
      },
    ]);
  });

  it('최상위가 객체가 아니면 에러다', () => {
    expect(errorsOf([])).toEqual([
      {
        path: '',
        ...definitionErrorText('wrong-type', {
          expected: 'object',
          received: 'array',
        }),
      },
    ]);
  });

  it('표에 없는 키는 그 키의 경로로 알린다', () => {
    expect(
      errorsOf({
        formatVersion: 1,
        models: [],
        procedures: [{ id: 'p', label: 'P', version: 1 }],
      }),
    ).toEqual([
      { path: 'procedures[0].version', ...definitionErrorText('unknown-key') },
      { path: 'models', ...definitionErrorText('unknown-key') },
    ]);
  });

  it('형식이 틀린 값은 기대한 형식과 받은 값을 알린다', () => {
    expect(
      errorsOf(
        withProcedure({
          id: 'p',
          label: 'P',
          entry: 'yes',
          automation: 'manual',
          failure: { retries: -1 },
          guides: { search: { topK: 11 } },
        }),
      ),
    ).toEqual([
      {
        path: 'procedures[0].entry',
        ...definitionErrorText('wrong-type', {
          expected: 'boolean',
          received: 'string',
        }),
      },
      {
        path: 'procedures[0].automation',
        ...definitionErrorText('unlisted-value', {
          allowed: '"auto", "confirm", "approve"',
        }),
      },
      {
        path: 'procedures[0].failure.retries',
        ...definitionErrorText('below-minimum', { min: 0 }),
      },
      {
        path: 'procedures[0].guides.search.topK',
        ...definitionErrorText('above-maximum', { max: 10 }),
      },
    ]);
  });

  it('정수 자리에 소수를 적으면 에러다', () => {
    expect(
      errorsOf(
        withProcedure({ id: 'p', label: 'P', failure: { retries: 1.5 } }),
      ),
    ).toEqual([
      {
        path: 'procedures[0].failure.retries',
        ...definitionErrorText('wrong-type', {
          expected: 'integer',
          received: 'number',
        }),
      },
    ]);
  });

  describe('ID 와 이름', () => {
    it.each([
      ['빈 문자열', ''],
      ['앞 공백', ' p'],
      ['뒤 공백', 'p\t'],
      ['101자', 'a'.repeat(101)],
    ])('%s 는 에러다', (_label, id) => {
      expect(errorsOf(withProcedure({ id, label: 'P' }))).toEqual([
        {
          path: 'procedures[0].id',
          ...definitionErrorText('bad-name', { max: 100 }),
        },
      ]);
    });

    it('100자는 코드 포인트로 센다', () => {
      const astral = '😀'.repeat(100); // UTF-16 으로는 200 단위
      expect(
        normalizeOk(withProcedure({ id: astral, label: 'P' })).procedures[0].id,
      ).toBe(astral);
    });

    it('다른 항목의 ID 를 적는 필드와 레코드 키에도 같은 규칙을 쓴다', () => {
      expect(
        errorsOf(
          withProcedure({
            id: 'p',
            label: 'P',
            next: ['ok', ' bad'],
            needs: { ' 주문번호': { type: { kind: 'string' } } },
          }),
        ),
      ).toEqual([
        {
          path: 'procedures[0].needs. 주문번호',
          ...definitionErrorText('bad-name', { max: 100 }),
        },
        {
          path: 'procedures[0].next[1]',
          ...definitionErrorText('bad-name', { max: 100 }),
        },
      ]);
    });
  });

  describe('필요한 값의 acquire 단계', () => {
    it('이름 단계와 조회 단계를 받는다', () => {
      const [procedure] = normalizeOk(
        withProcedure({
          id: 'p',
          label: 'P',
          needs: {
            주문번호: {
              type: { kind: 'string' },
              grounding: 'strict',
              acquire: [
                'previous-output',
                'extract',
                {
                  api: 'orders.listByCustomer',
                  select: true,
                  pick: '주문번호',
                },
                {
                  api: 'orders.get',
                  params: { 주문번호: '주문번호', 고객: '$principal.userId' },
                  path: 'order.id',
                },
                'ask',
              ],
            },
          },
        }),
      ).procedures;
      expect(procedure.needs.주문번호.acquire).toHaveLength(5);
    });

    it('없는 이름 단계는 쓸 수 있는 이름을 알린다', () => {
      expect(
        errorsOf(
          withProcedure({
            id: 'p',
            label: 'P',
            needs: { n: { type: { kind: 'string' }, acquire: ['guess'] } },
          }),
        ),
      ).toEqual([
        {
          path: 'procedures[0].needs.n.acquire[0]',
          ...definitionErrorText('unlisted-value', {
            allowed:
              '"previous-output", "extract", "classify", "compose", "default", "ask"',
          }),
        },
      ]);
    });

    it('조회 단계 안의 틀린 필드를 짚는다', () => {
      expect(
        errorsOf(
          withProcedure({
            id: 'p',
            label: 'P',
            needs: {
              n: {
                type: { kind: 'string' },
                acquire: [{ api: 'orders.get', select: 'yes', extra: 1 }],
              },
            },
          }),
        ),
      ).toEqual([
        {
          path: 'procedures[0].needs.n.acquire[0].select',
          ...definitionErrorText('wrong-type', {
            expected: 'boolean',
            received: 'string',
          }),
        },
        {
          path: 'procedures[0].needs.n.acquire[0].extra',
          ...definitionErrorText('unknown-key'),
        },
      ]);
    });

    it('문자열도 객체도 아닌 단계는 받을 수 있는 형식을 알린다', () => {
      expect(
        errorsOf(
          withProcedure({
            id: 'p',
            label: 'P',
            needs: { n: { type: { kind: 'string' }, acquire: [3] } },
          }),
        ),
      ).toEqual([
        {
          path: 'procedures[0].needs.n.acquire[0]',
          ...definitionErrorText('unlisted-type', {
            expected: 'string, object',
            received: 'number',
          }),
        },
      ]);
    });
  });

  describe('값 이름(labels)', () => {
    const withTool = (tool: Record<string, unknown>) => ({
      formatVersion: 1,
      tools: [{ id: 'orders.get', type: 'read', ...tool }],
    });

    it('필요한 값의 type 과 계약 output · rows 에 적은 이름을 그대로 남긴다', () => {
      const labels = { A: '고객 변심' };
      const { procedures } = normalizeOk(
        withProcedure({
          id: 'p',
          label: 'P',
          needs: { 사유: { type: { kind: 'enum', values: ['A'], labels } } },
        }),
      );
      expect(procedures[0].needs['사유'].type.labels).toEqual(labels);

      const { tools } = normalizeOk(
        withTool({
          output: { status: { kind: 'string', labels } },
          rows: { status: { kind: 'string', labels } },
        }),
      );
      expect(tools[0].output['status'].labels).toEqual(labels);
      expect(tools[0].rows?.['status'].labels).toEqual(labels);
    });

    it('빈 이름은 에러다', () => {
      expect(
        errorsOf(
          withTool({ output: { s: { kind: 'string', labels: { A: '' } } } }),
        ),
      ).toEqual([
        {
          path: 'tools[0].output.s.labels.A',
          ...definitionErrorText('too-short', { min: 1 }),
        },
      ]);
    });

    it('계약 input 에는 적을 수 없다', () => {
      expect(
        errorsOf(
          withTool({ input: { s: { kind: 'string', labels: { A: '가' } } } }),
        ),
      ).toEqual([
        {
          path: 'tools[0].input.s.labels',
          ...definitionErrorText('unknown-key'),
        },
      ]);
    });
  });

  it('필요한 값에 type 이 없으면 에러다', () => {
    expect(
      errorsOf(withProcedure({ id: 'p', label: 'P', needs: { n: {} } })),
    ).toEqual([
      {
        path: 'procedures[0].needs.n.type',
        ...definitionErrorText('missing-required'),
      },
    ]);
  });

  it("'__proto__' 키는 어디에 있어도 에러다", () => {
    const input = JSON.parse(
      '{"formatVersion":1,"procedures":[{"id":"p","label":"P","needs":{"__proto__":{"type":{"kind":"string"}}}}]}',
    ) as unknown;
    expect(errorsOf(input)).toEqual([
      {
        path: 'procedures[0].needs.__proto__',
        ...definitionErrorText('forbidden-key', { key: '__proto__' }),
      },
    ]);
  });

  it("형제 항목 여러 곳의 '__proto__' 키는 각자 자기 경로로 알린다", () => {
    const input = JSON.parse(
      '{"formatVersion":1,"procedures":[' +
        '{"id":"a","label":"A","needs":{"__proto__":{}}},' +
        '{"id":"b","label":"B","outputs":{"x":"y","__proto__":"z"}}],' +
        '"guides":[{"id":"g","title":"t","body":"b","acl":{"__proto__":[]}}]}',
    ) as unknown;
    expect(errorsOf(input).map((error) => error.path)).toEqual([
      'procedures[0].needs.__proto__',
      'procedures[1].outputs.__proto__',
      'guides[0].acl.__proto__',
    ]);
  });

  it('자기 자신을 가리키는 값은 에러다', () => {
    const condition: Record<string, unknown> = {};
    condition.and = [condition];
    expect(errorsOf(withProcedure({ id: 'p', label: 'P', condition }))).toEqual(
      [
        {
          path: 'procedures[0].condition.and[0]',
          ...definitionErrorText('self-reference'),
        },
      ],
    );
  });

  it('100단계보다 깊은 중첩은 에러다', () => {
    let condition: unknown = true;
    for (let depth = 0; depth < 120; depth += 1) condition = [condition];
    const errors = errorsOf(withProcedure({ id: 'p', label: 'P', condition }));
    expect(errors).toHaveLength(1);
    // 최상위가 0단계, procedures · [0] · condition 이 1~3단계라 condition 아래 98번째 배열이 101단계다.
    expect(errors[0]).toEqual({
      path: `procedures[0].condition${'[0]'.repeat(98)}`,
      ...definitionErrorText('too-deep', { max: 100 }),
    });
  });

  describe('값 개수 한도(1,000,000)', () => {
    // 최상위 객체 · formatVersion · procedures · 절차 · id · label · condition 이 값 7개다.
    const OVERHEAD = 7;
    const withConditionOf = (length: number) =>
      withProcedure({
        id: 'p',
        label: 'P',
        condition: new Array<number>(length).fill(0),
      });

    it('한도까지는 받는다', () => {
      const definition = normalizeOk(withConditionOf(1_000_000 - OVERHEAD));
      expect(definition.procedures[0].condition).toHaveLength(
        1_000_000 - OVERHEAD,
      );
    });

    it('한도를 넘으면 넘긴 자리로 알린다', () => {
      expect(errorsOf(withConditionOf(1_000_000 - OVERHEAD + 1))).toEqual([
        {
          path: `procedures[0].condition[${1_000_000 - OVERHEAD}]`,
          ...definitionErrorText('too-many-values', { max: '1,000,000' }),
        },
      ]);
    });
  });
});

describe('normalizeProcedureBookDefinition — 바인딩', () => {
  it('Cafe24 바인딩의 배열 · 객체 입력은 잎이 값 식인 JSON 값으로 받는다', () => {
    const [tool] = normalizeOk(
      withTool({
        id: 'orders.requestReturn',
        type: 'create',
        access: 'owner',
        owner: { class: '주문', via: 'member_id' },
        input: {
          주문번호: { kind: 'string' },
          품목코드: { kind: 'string' },
          수량: { kind: 'number', optional: true },
        },
        binding: {
          service: 'cafe24',
          operation: 'returnrequests_create',
          params: {
            order_id: '$input.주문번호',
            items: [
              { order_item_code: '$input.품목코드', quantity: '$input.수량' },
            ],
            options: { request_pickup: 'T', limit: 3, dry: false },
          },
          owner: {
            check: 'orders.get',
            params: { 주문번호: '$input.주문번호' },
          },
        },
      }),
    ).tools;
    expect(tool.binding).toEqual({
      service: 'cafe24',
      operation: 'returnrequests_create',
      params: {
        order_id: '$input.주문번호',
        items: [
          { order_item_code: '$input.품목코드', quantity: '$input.수량' },
        ],
        options: { request_pickup: 'T', limit: 3, dry: false },
      },
      owner: { check: 'orders.get', params: { 주문번호: '$input.주문번호' } },
    });
  });

  it('바인딩 입력의 잎에 null 을 적으면 받을 수 있는 형식을 알린다', () => {
    expect(
      errorsOf(
        withTool({
          id: 't',
          type: 'read',
          binding: {
            service: 'makeshop',
            operation: 'product_list',
            params: { items: [{ code: null }] },
          },
        }),
      ),
    ).toEqual([
      {
        path: 'tools[0].binding.params.items[0].code',
        ...definitionErrorText('unlisted-type', {
          expected: 'string, number, boolean, array, object',
          received: 'null',
        }),
      },
    ]);
  });

  it('HTTP 바인딩을 받는다', () => {
    const binding = {
      service: 'http',
      method: 'GET',
      path: '/orders/{id}',
      params: {
        path: { id: '$input.주문번호' },
        query: { lang: 'ko', page: 1 },
      },
      responseExample: { order: { id: 'A1', items: [{ sku: 'x' }] } },
      output: { 주문번호: 'order.id' },
      rows: { path: 'order.items', fields: { 상품: 'sku' } },
      owner: { path: 'member_id' },
    };
    expect(
      normalizeOk(withTool({ id: 't', type: 'read', binding })).tools[0]
        .binding,
    ).toEqual(binding);
  });

  it('HTTP 바인딩의 경로 내용과 응답 예시 유무는 승인 검증이 본다', () => {
    expect(
      normalizeOk(
        withTool({
          id: 't',
          type: 'read',
          binding: {
            service: 'http',
            method: 'GET',
            path: 'https://x/orders?a=1',
          },
        }),
      ).tools[0].binding,
    ).toEqual({ service: 'http', method: 'GET', path: 'https://x/orders?a=1' });
  });

  it('HTTP 경로 · 쿼리 값은 단일 값 식이어야 한다', () => {
    expect(
      errorsOf(
        withTool({
          id: 't',
          type: 'read',
          binding: {
            service: 'http',
            method: 'GET',
            path: '/x',
            params: { query: { ids: ['$input.a'] } },
          },
        }),
      ),
    ).toEqual([
      {
        path: 'tools[0].binding.params.query.ids',
        ...definitionErrorText('unlisted-type', {
          expected: 'string, number, boolean',
          received: 'array',
        }),
      },
    ]);
  });

  it('이메일 바인딩은 받는 주소 · 제목 · 본문만 받는다', () => {
    const binding = {
      service: 'email',
      params: {
        to: ['cs-team@shop.example', '$input.주소'],
        subject: '$input.제목',
        text: 1,
      },
      output: { 메일번호: 'messageId' },
    };
    const withBinding = (value: unknown) =>
      withTool({ id: 't', type: 'create', binding: value });
    expect(normalizeOk(withBinding(binding)).tools[0].binding).toEqual(binding);

    const paramsAt = 'tools[0].binding.params';
    const missing = definitionErrorText('missing-required');
    expect(errorsOf(withBinding({ service: 'email' }))).toEqual([
      { path: paramsAt, ...missing },
    ]);
    expect(errorsOf(withBinding({ service: 'email', params: {} }))).toEqual([
      { path: `${paramsAt}.to`, ...missing },
      { path: `${paramsAt}.subject`, ...missing },
      { path: `${paramsAt}.text`, ...missing },
    ]);
    const withTo = (to: unknown) =>
      errorsOf(
        withBinding({ service: 'email', params: { ...binding.params, to } }),
      );
    expect(withTo([])).toEqual([
      {
        path: `${paramsAt}.to`,
        ...definitionErrorText('too-few-items', { min: 1 }),
      },
    ]);
    const ten = Array.from({ length: 10 }, () => 'a@shop.example');
    normalizeOk(
      withBinding({ service: 'email', params: { ...binding.params, to: ten } }),
    );
    expect(withTo([...ten, 'a@shop.example'])).toEqual([
      {
        path: `${paramsAt}.to`,
        ...definitionErrorText('too-many-items', { max: 10 }),
      },
    ]);
    const extra = { html: '<b>x</b>', cc: [], bcc: [], from: 'a@b.example' };
    expect(
      errorsOf(
        withBinding({
          service: 'email',
          params: { ...binding.params, ...extra },
        }),
      ).map((error) => error.path),
    ).toEqual(Object.keys(extra).map((key) => `${paramsAt}.${key}`));
  });

  it('웹훅 바인딩은 본문과 응답 예시만 받는다', () => {
    const binding = {
      service: 'webhook',
      params: { body: { event: 'x', tags: ['$input.태그', { a: 1 }] } },
      responseExample: null,
      output: { 번호: 'id' },
    };
    const withBinding = (value: unknown) =>
      withTool({ id: 't', type: 'create', binding: value });
    expect(normalizeOk(withBinding(binding)).tools[0].binding).toEqual(binding);
    expect(errorsOf(withBinding({ service: 'webhook', params: {} }))).toEqual([
      {
        path: 'tools[0].binding.params.body',
        ...definitionErrorText('missing-required'),
      },
    ]);
    const extra = { url: 'https://x.example', method: 'POST', path: '/x' };
    expect(
      errorsOf(withBinding({ ...binding, ...extra })).map(
        (error) => error.path,
      ),
    ).toEqual(Object.keys(extra).map((key) => `tools[0].binding.${key}`));
    expect(
      errorsOf(
        withBinding({
          ...binding,
          params: { ...binding.params, headers: { a: 'b' } },
        }),
      ).map((error) => error.path),
    ).toEqual(['tools[0].binding.params.headers']);
  });

  it('MCP 바인딩은 도구 이름 · 인자 · 규격 사본 · 응답 예시만 받는다', () => {
    const binding = {
      service: 'mcp',
      operation: 'find_ticket',
      params: { id: '$input.번호', tags: ['$$vip', { a: 1 }] },
      inputSchema: { type: 'object', properties: { id: { enum: [1, null] } } },
      responseExample: { tickets: [] },
      output: { 상태: 'status' },
      owner: { path: 'member' },
    };
    const withBinding = (value: unknown) =>
      withTool({ id: 't', type: 'read', binding: value });
    expect(normalizeOk(withBinding(binding)).tools[0].binding).toEqual(binding);
    // 사본과 인자가 없어도 초안으로 저장된다. 승인 검증이 사본을 본다.
    const draft = { service: 'mcp', operation: 'x'.repeat(200) };
    expect(normalizeOk(withBinding(draft)).tools[0].binding).toEqual(draft);

    const pathsOf = (extra: Record<string, unknown>) =>
      errorsOf(withBinding({ ...binding, ...extra })).map(({ path }) => path);
    const extra = { url: 'https://x.example', headers: {}, outputSchema: {} };
    expect(pathsOf(extra)).toEqual(
      Object.keys(extra).map((key) => `tools[0].binding.${key}`),
    );
    for (const operation of ['', 'x'.repeat(201), undefined]) {
      expect(pathsOf({ operation })).toEqual(['tools[0].binding.operation']);
    }
    for (const inputSchema of [[], 'object', null]) {
      expect(pathsOf({ inputSchema })).toEqual([
        'tools[0].binding.inputSchema',
      ]);
    }
  });

  describe('워크플로우 바인딩', () => {
    const binding = {
      service: 'workflow',
      operation: '배송지 변경 가능 확인',
      params: { orderId: '$input.번호', _tags: ['$$vip', { a: 1 }] },
      responseExample: { ok: true, memberId: 'm1' },
      output: { 가능: 'ok' },
      owner: { path: 'memberId' },
    };
    const withBinding = (value: unknown) =>
      withTool({ id: 't', type: 'read', binding: value });
    const errors = (extra: Record<string, unknown>) =>
      errorsOf(withBinding({ ...binding, ...extra }));

    it('이름표 · 파라미터 · 응답 예시만 받는다', () => {
      expect(normalizeOk(withBinding(binding)).tools[0].binding).toEqual(
        binding,
      );
      const draft = { service: 'workflow', operation: '교환 접수' };
      expect(normalizeOk(withBinding(draft)).tools[0].binding).toEqual(draft);
      const extra = { workflowId: 'w', async: true, inputSchema: {} };
      expect(errors(extra).map(({ path }) => path)).toEqual(
        Object.keys(extra).map((key) => `tools[0].binding.${key}`),
      );
    });

    it.each(['가', 'a', '7', 'a-b_c d', '가'.repeat(40), '교환 접수 2'])(
      '이름표로 받는다: %s',
      (operation) => {
        const parsed = normalizeOk(withBinding({ ...binding, operation }));
        expect(parsed.tools[0].binding).toMatchObject({ operation });
      },
    );

    it.each([
      '',
      ' 접수',
      '접수 ',
      '-접수',
      '접수_',
      '접수.확인',
      '접수\n확인',
      '접수\t확인',
      '가'.repeat(41),
    ])('이름표의 형식이 아니면 에러다: %j', (operation) => {
      expect(errors({ operation })).toEqual([
        {
          path: 'tools[0].binding.operation',
          ...definitionErrorText('bad-workflow-label', { max: 40 }),
        },
      ]);
    });

    it.each(['주문', '1order', 'order id', 'order-id', 'order.id', ''])(
      '파라미터 이름의 형식이 아니면 에러다: %j',
      (name) => {
        expect(errors({ params: { [name]: '$input.번호' } })).toEqual([
          expect.objectContaining(definitionErrorText('bad-parameter-name')),
        ]);
      },
    );
  });

  it('서비스 유형이 틀리면 받을 수 있는 유형을 알린다', () => {
    expect(
      errorsOf(
        withTool({ id: 't', type: 'read', binding: { service: 'shopify' } }),
      ),
    ).toEqual([
      {
        path: 'tools[0].binding.service',
        ...definitionErrorText('unlisted-value', {
          allowed:
            '"cafe24", "makeshop", "http", "email", "webhook", "mcp", "workflow"',
        }),
      },
    ]);
  });

  it('HTTP 바인딩에 operation 을, Cafe24 바인딩에 method 를 적으면 에러다', () => {
    expect(
      errorsOf({
        formatVersion: 1,
        tools: [
          {
            id: 'a',
            type: 'read',
            binding: {
              service: 'http',
              method: 'GET',
              path: '/a',
              operation: 'x',
            },
          },
          {
            id: 'b',
            type: 'read',
            binding: { service: 'cafe24', operation: 'x', method: 'GET' },
          },
        ],
      }),
    ).toEqual([
      {
        path: 'tools[0].binding.operation',
        ...definitionErrorText('unknown-key'),
      },
      {
        path: 'tools[1].binding.method',
        ...definitionErrorText('unknown-key'),
      },
    ]);
  });

  it('소유자 확인은 path 와 check 가운데 하나만 적는다', () => {
    const base = { service: 'cafe24', operation: 'order_get' };
    expect(
      errorsOf({
        formatVersion: 1,
        tools: [
          { id: 'a', type: 'read', binding: { ...base, owner: {} } },
          {
            id: 'b',
            type: 'read',
            binding: { ...base, owner: { path: 'm', check: 'orders.get' } },
          },
          {
            id: 'c',
            type: 'read',
            binding: {
              ...base,
              owner: { path: 'm', params: { a: '$input.a' } },
            },
          },
        ],
      }),
    ).toEqual([
      {
        path: 'tools[0].binding.owner',
        ...definitionErrorText('owner-path-or-check'),
      },
      {
        path: 'tools[1].binding.owner',
        ...definitionErrorText('owner-path-or-check'),
      },
      {
        path: 'tools[2].binding.owner.params',
        ...definitionErrorText('params-without-check'),
      },
    ]);
  });

  describe('응답 경로', () => {
    it.each([
      '',
      'a',
      'order.member_id',
      'a.b[0].c',
      'list[0][1]',
      '주문.번호',
    ])("'%s' 를 받는다", (path) => {
      expect(
        normalizeOk(
          withTool({
            id: 't',
            type: 'read',
            binding: { service: 'cafe24', operation: 'x', output: { o: path } },
          }),
        ).tools[0].binding?.output,
      ).toEqual({ o: path });
    });

    it.each(['.a', 'a.', 'a..b', '[0]', 'a[x]', 'a[0', 'a]b', 'a.[0]'])(
      "'%s' 는 에러다",
      (path) => {
        expect(
          errorsOf(
            withTool({
              id: 't',
              type: 'read',
              binding: {
                service: 'cafe24',
                operation: 'x',
                rows: { path: 'list', fields: { f: path } },
              },
            }),
          ),
        ).toEqual([
          {
            path: 'tools[0].binding.rows.fields.f',
            ...definitionErrorText('bad-response-path'),
          },
        ]);
      },
    );
  });
});
