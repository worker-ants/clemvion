import { normalizeProcedureBookDefinition } from './procedure-book-definition';
import type { ProcedureBookDefinition } from './procedure-book-definition.schema';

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
      { path: 'formatVersion', message: '필수 항목이 없습니다' },
    ]);
    expect(errorsOf({ formatVersion: 2 })).toEqual([
      { path: 'formatVersion', message: '1 만 쓸 수 있습니다' },
    ]);
  });

  it('최상위가 객체가 아니면 에러다', () => {
    expect(errorsOf([])).toEqual([
      { path: '', message: '객체여야 합니다 (받은 값: 배열)' },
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
      { path: 'procedures[0].version', message: '정의 형식에 없는 키입니다' },
      { path: 'models', message: '정의 형식에 없는 키입니다' },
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
        message: '불리언이어야 합니다 (받은 값: 문자열)',
      },
      {
        path: 'procedures[0].automation',
        message: '"auto" · "confirm" · "approve" 가운데 하나여야 합니다',
      },
      { path: 'procedures[0].failure.retries', message: '0 이상이어야 합니다' },
      {
        path: 'procedures[0].guides.search.topK',
        message: '10 이하여야 합니다',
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
        message: '정수여야 합니다 (받은 값: 숫자)',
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
          message: '앞뒤 공백이 없는 1~100자 문자열이어야 합니다',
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
          message: '앞뒤 공백이 없는 1~100자 문자열이어야 합니다',
        },
        {
          path: 'procedures[0].next[1]',
          message: '앞뒤 공백이 없는 1~100자 문자열이어야 합니다',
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
          message:
            '"previous-output" · "extract" · "classify" · "compose" · "default" · "ask" 가운데 하나여야 합니다',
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
          message: '불리언이어야 합니다 (받은 값: 문자열)',
        },
        {
          path: 'procedures[0].needs.n.acquire[0].extra',
          message: '정의 형식에 없는 키입니다',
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
          message: '문자열 · 객체 가운데 하나여야 합니다 (받은 값: 숫자)',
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
          message: '1자 이상이어야 합니다',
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
          message: '정의 형식에 없는 키입니다',
        },
      ]);
    });
  });

  it('필요한 값에 type 이 없으면 에러다', () => {
    expect(
      errorsOf(withProcedure({ id: 'p', label: 'P', needs: { n: {} } })),
    ).toEqual([
      { path: 'procedures[0].needs.n.type', message: '필수 항목이 없습니다' },
    ]);
  });

  it("'__proto__' 키는 어디에 있어도 에러다", () => {
    const input = JSON.parse(
      '{"formatVersion":1,"procedures":[{"id":"p","label":"P","needs":{"__proto__":{"type":{"kind":"string"}}}}]}',
    ) as unknown;
    expect(errorsOf(input)).toEqual([
      {
        path: 'procedures[0].needs.__proto__',
        message: "'__proto__' 는 키로 쓸 수 없습니다",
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
          message: '자기 자신을 가리키는 값은 쓸 수 없습니다',
        },
      ],
    );
  });

  it('100단계보다 깊은 중첩은 에러다', () => {
    let condition: unknown = true;
    for (let depth = 0; depth < 120; depth += 1) condition = [condition];
    const errors = errorsOf(withProcedure({ id: 'p', label: 'P', condition }));
    expect(errors).toHaveLength(1);
    expect(errors[0].message).toBe('100단계보다 깊게 중첩할 수 없습니다');
    // 최상위가 0단계, procedures · [0] · condition 이 1~3단계라 condition 아래 98번째 배열이 101단계다.
    expect(errors[0].path).toBe(`procedures[0].condition${'[0]'.repeat(98)}`);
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
          message: '정의의 값이 1,000,000개를 넘습니다',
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
        message:
          '문자열 · 숫자 · 불리언 · 배열 · 객체 가운데 하나여야 합니다 (받은 값: null)',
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
        message:
          '문자열 · 숫자 · 불리언 가운데 하나여야 합니다 (받은 값: 배열)',
      },
    ]);
  });

  it('서비스 유형이 틀리면 받을 수 있는 유형을 알린다', () => {
    expect(
      errorsOf(
        withTool({ id: 't', type: 'read', binding: { service: 'shopify' } }),
      ),
    ).toEqual([
      {
        path: 'tools[0].binding.service',
        message: '"cafe24" · "makeshop" · "http" 가운데 하나여야 합니다',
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
        message: '정의 형식에 없는 키입니다',
      },
      { path: 'tools[1].binding.method', message: '정의 형식에 없는 키입니다' },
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
        message: '소유자 확인은 path 와 check 가운데 하나만 적어야 합니다',
      },
      {
        path: 'tools[1].binding.owner',
        message: '소유자 확인은 path 와 check 가운데 하나만 적어야 합니다',
      },
      {
        path: 'tools[2].binding.owner.params',
        message: 'params 는 check 와 함께만 적을 수 있습니다',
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
            message:
              "응답 경로는 'a.b[0].c' 꼴이어야 합니다. 조각마다 키 이름 하나와 [n] 0개 이상을 적고, 빈 문자열은 본문 전체입니다",
          },
        ]);
      },
    );
  });
});
