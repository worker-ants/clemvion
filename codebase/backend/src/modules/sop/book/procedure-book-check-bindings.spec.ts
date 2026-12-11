import type {
  BindingOperationInfo,
  BindingOperationLookup,
} from './procedure-book-binding-operations';
import { checkProcedureBook } from './procedure-book-check';
import {
  checkProcedureBookBindings,
  PROCEDURE_BOOK_BINDING_CHECK_ERRORS,
  PROCEDURE_BOOK_BINDING_CHECK_WARNINGS,
} from './procedure-book-check-bindings';
import {
  PROCEDURE_BOOK_DEFINITION_CHECK_ERRORS,
  PROCEDURE_BOOK_DEFINITION_CHECK_WARNINGS,
  type ProcedureBookCheckIssue,
  type ProcedureBookCheckResult,
} from './procedure-book-check-issues';
import type { ProcedureBookDefinition } from './procedure-book-definition.schema';
import { normalizeProcedureBookDefinition } from './procedure-book-definition';

/**
 * 바인딩 검사 단위 테스트. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」.
 * 메타데이터는 가짜 lookup 이다. 서버 메타데이터로 만든 lookup 은 `procedure-book-binding-metadata.spec.ts` 가 본다.
 */

const FAKE_OPERATIONS: Readonly<Record<string, BindingOperationInfo>> = {
  'cafe24:order_get': {
    fields: {
      order_id: { type: 'string', location: 'path' },
      embed: { type: 'string', location: 'query' },
    },
    // 경로 입력은 필수 목록에 없어도 꼭 매핑해야 한다(「binding-missing-required」).
    requiredFields: [],
    constraints: [],
    effect: 'read',
    responseFields: [
      'order',
      'order.order_id',
      'order.order_date',
      'order.member_id',
      'order.items',
      'order.items.order_item_code',
    ],
    restrictedApproval: false,
  },
  'cafe24:order_list': {
    fields: {
      start_date: { type: 'string', location: 'query' },
      end_date: { type: 'string', location: 'query' },
      member_id: { type: 'string', location: 'query' },
      order_id: { type: 'string', location: 'query' },
    },
    requiredFields: [],
    constraints: [
      { kind: 'allOrNone', fields: ['start_date', 'end_date'] },
      { kind: 'oneOf', fields: ['member_id', 'order_id'] },
    ],
    effect: 'read',
    responseFields: [
      'orders',
      'orders.order_id',
      'orders.order_date',
      'orders.member_id',
    ],
    restrictedApproval: false,
  },
  'cafe24:returnrequests_create': {
    fields: {
      order_id: { type: 'string', location: 'body' },
      items: { type: 'array', location: 'body' },
      reason_type: { type: 'enum', location: 'body' },
      reason: { type: 'string', location: 'body' },
      request_pickup: { type: 'enum', location: 'body' },
      pickup: { type: 'object', location: 'body' },
    },
    requiredFields: ['order_id', 'reason_type', 'reason', 'request_pickup'],
    constraints: [],
    effect: 'write',
    responseFields: ['returns', 'returns.claim_code'],
    restrictedApproval: false,
  },
  'cafe24:product_get': {
    fields: { product_no: { type: 'number', location: 'path' } },
    requiredFields: ['product_no'],
    constraints: [],
    effect: 'read',
    responseFields: ['product', 'product.product_name', 'product.price'],
    restrictedApproval: false,
  },
  'cafe24:mileage_list': {
    fields: { member_id: { type: 'string', location: 'query' } },
    requiredFields: [],
    constraints: [],
    effect: 'read',
    responseFields: ['mileages', 'mileages.amount'],
    restrictedApproval: true,
  },
  'cafe24:unlisted_get': {
    fields: { id: { type: 'string', location: 'query' } },
    requiredFields: [],
    constraints: [],
    effect: 'read',
    restrictedApproval: false,
  },
  'makeshop:get-order': {
    fields: { order_id: { type: 'string', location: 'query' } },
    requiredFields: ['order_id'],
    constraints: [],
    effect: 'read',
    restrictedApproval: false,
  },
  'makeshop:post-order-cancel': {
    fields: { order_id: { type: 'string', location: 'body' } },
    requiredFields: ['order_id'],
    constraints: [],
    effect: 'write',
    restrictedApproval: false,
  },
};

const operations: BindingOperationLookup = {
  describe: (service, operation) =>
    FAKE_OPERATIONS[`${service}:${operation}`] ?? null,
};

/** 바인딩 검사 발견이 하나도 없는 계약 목록. 테스트마다 한 곳을 바꿔 검사 하나를 건다. */
function baseTools(): any[] {
  return [
    // 스펙 「예시」의 주문 조회: 응답 경로로 소유자를 확인한다.
    {
      id: 'orders.get',
      type: 'read',
      access: 'owner',
      owner: { class: '주문', via: 'member_id' },
      input: { 주문번호: { kind: 'string' } },
      output: { 주문번호: { kind: 'string' }, 주문일: { kind: 'string' } },
      binding: {
        service: 'cafe24',
        operation: 'order_get',
        params: { order_id: '$input.주문번호' },
        output: { 주문번호: 'order.order_id', 주문일: 'order.order_date' },
        owner: { path: 'order.member_id' },
      },
    },
    // 스펙 「예시」의 반품 요청: 쓰기 operation · 사전 조회 · 배열 입력.
    {
      id: 'orders.requestReturn',
      type: 'create',
      access: 'owner',
      owner: { class: '주문', via: 'member_id' },
      input: {
        주문번호: { kind: 'string' },
        품목코드: { kind: 'string' },
        수량: { kind: 'number' },
        사유구분: { kind: 'enum', values: ['A', 'E', 'K', 'J', 'I'] },
        사유: { kind: 'text' },
        수거신청: { kind: 'enum', values: ['T', 'F'] },
      },
      binding: {
        service: 'cafe24',
        operation: 'returnrequests_create',
        params: {
          order_id: '$input.주문번호',
          items: [
            { order_item_code: '$input.품목코드', quantity: '$input.수량' },
          ],
          reason_type: '$input.사유구분',
          reason: '$input.사유',
          request_pickup: '$input.수거신청',
        },
        owner: { check: 'orders.get', params: { 주문번호: '$input.주문번호' } },
      },
    },
    // 스펙 「예시」의 상품 조회: 고객을 가리지 않는다.
    {
      id: 'products.get',
      type: 'read',
      input: { 상품번호: { kind: 'number' } },
      output: { 상품명: { kind: 'string' }, 판매가: { kind: 'string' } },
      binding: {
        service: 'cafe24',
        operation: 'product_get',
        params: { product_no: '$input.상품번호' },
        output: { 상품명: 'product.product_name', 판매가: 'product.price' },
      },
    },
    // 목록 조회: 행 · 항목 기준 소유자 경로 · $principal.userId · 조건부 필수 입력.
    {
      id: 'orders.list',
      type: 'read',
      access: 'owner',
      owner: { class: '주문', via: 'member_id' },
      input: { 시작일: { kind: 'string' }, 종료일: { kind: 'string' } },
      rows: {
        주문번호: { kind: 'string' },
        주문일: { kind: 'string', optional: true },
      },
      binding: {
        service: 'cafe24',
        operation: 'order_list',
        params: {
          start_date: '$input.시작일',
          end_date: '$input.종료일',
          member_id: '$principal.userId',
        },
        rows: { path: 'orders', fields: { 주문번호: 'order_id' } },
        owner: { path: 'member_id' },
      },
    },
    // HTTP 조회: 자리표시자 · 쿼리 · 응답 예시 · 소유자 경로.
    {
      id: 'tracking.get',
      type: 'read',
      access: 'owner',
      owner: { class: '주문', via: 'member_id' },
      input: { 주문번호: { kind: 'string' } },
      output: { 택배사: { kind: 'string' }, 송장번호: { kind: 'string' } },
      binding: {
        service: 'http',
        method: 'GET',
        path: '/orders/{orderId}/tracking',
        params: { path: { orderId: '$input.주문번호' }, query: { lang: 'ko' } },
        responseExample: {
          tracking: { carrier: 'CJ', number: '123', member: 'm1' },
        },
        output: { 택배사: 'tracking.carrier', 송장번호: 'tracking.number' },
        owner: { path: 'tracking.member' },
      },
    },
    // HTTP 목록: 행 필드는 항목 하나에라도 있으면 된다. 값이 null 인 키도 있는 것으로 본다.
    {
      id: 'events.list',
      type: 'read',
      input: {},
      rows: {
        번호: { kind: 'number' },
        이름: { kind: 'string' },
        비고: { kind: 'string', optional: true },
      },
      binding: {
        service: 'http',
        method: 'GET',
        path: '/events',
        responseExample: {
          items: [
            { id: 1, name: 'a', note: null },
            { id: 2, name: 'b' },
          ],
        },
        rows: {
          path: 'items',
          fields: { 번호: 'id', 이름: 'name', 비고: 'note' },
        },
      },
    },
    // HTTP 쓰기: 본문의 배열 값 · $$ 리터럴.
    {
      id: 'tickets.create',
      type: 'create',
      input: { 제목: { kind: 'string' }, 태그: { kind: 'string' } },
      output: { 티켓번호: { kind: 'number' } },
      binding: {
        service: 'http',
        method: 'POST',
        path: '/tickets',
        params: {
          body: { title: '$input.제목', tags: ['$input.태그', '$$vip'] },
        },
        responseExample: { id: 1 },
        output: { 티켓번호: 'id' },
      },
    },
    // MakeShop 읽기: 고객을 가리지 않고 출력 경로가 없다.
    {
      id: 'shop.orderExists',
      type: 'read',
      input: { 주문번호: { kind: 'string' } },
      binding: {
        service: 'makeshop',
        operation: 'get-order',
        params: { order_id: '$input.주문번호' },
      },
    },
    // 안내 문서 검색 계약은 바인딩이 없다.
    { id: 'guides.search', type: 'read', returns: 'guides', input: {} },
  ];
}

function definitionOf(tools: unknown[]): ProcedureBookDefinition {
  const result = normalizeProcedureBookDefinition({ formatVersion: 1, tools });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.definition;
}

function check(
  mutate: (tools: any[]) => void = () => {},
): ProcedureBookCheckResult {
  const tools = baseTools();
  mutate(tools);
  return checkProcedureBookBindings(definitionOf(tools), operations);
}

function tool(tools: any[], id: string): any {
  const found = tools.find((item) => item.id === id);
  if (!found) throw new Error(`no tool ${id}`);
  return found;
}

/** 발견에서 테스트가 견주는 부분 */
function located(issues: readonly ProcedureBookCheckIssue[], code: string) {
  return issues
    .filter((issue) => issue.code === code)
    .map(({ severity, kind, target, path }) => ({
      severity,
      kind,
      target,
      path,
    }));
}

describe('checkProcedureBookBindings', () => {
  it('기준 정의에는 발견이 없다', () => {
    expect(check().issues).toEqual([]);
    expect(check()).toMatchObject({ ok: true, errorCount: 0, warningCount: 0 });
  });

  it('바인딩 코드 목록은 정의 검사 코드와 겹치지 않고 스펙 표의 수와 같다', () => {
    const bindingCodes = [
      ...PROCEDURE_BOOK_BINDING_CHECK_ERRORS,
      ...PROCEDURE_BOOK_BINDING_CHECK_WARNINGS,
    ];
    const definitionCodes = new Set<string>([
      ...PROCEDURE_BOOK_DEFINITION_CHECK_ERRORS,
      ...PROCEDURE_BOOK_DEFINITION_CHECK_WARNINGS,
    ]);
    expect(PROCEDURE_BOOK_BINDING_CHECK_ERRORS).toHaveLength(19);
    expect(PROCEDURE_BOOK_BINDING_CHECK_WARNINGS).toHaveLength(3);
    expect(new Set(bindingCodes).size).toBe(bindingCodes.length);
    expect(bindingCodes.filter((code) => definitionCodes.has(code))).toEqual(
      [],
    );
    expect(bindingCodes.every((code) => code.startsWith('binding-'))).toBe(
      true,
    );
  });

  type Location = { target: string; path?: string };
  interface CodeCase {
    code: string;
    /** 경계 바로 안쪽이라 걸리지 않는 변형 */
    pass: (tools: any[]) => void;
    /** 걸리는 변형과 기대 위치 */
    fail: (tools: any[]) => void;
    expected: Location[];
  }

  const CASES: CodeCase[] = [
    {
      code: 'binding-missing',
      pass: (tools) => {
        delete tool(tools, 'guides.search').binding;
      },
      fail: (tools) => {
        delete tool(tools, 'products.get').binding;
      },
      expected: [{ target: 'products.get', path: 'binding' }],
    },
    {
      code: 'binding-not-allowed',
      pass: (tools) => {
        tool(tools, 'products.get').returns = 'data';
      },
      fail: (tools) => {
        tool(tools, 'guides.search').binding = tool(
          tools,
          'products.get',
        ).binding;
      },
      expected: [{ target: 'guides.search', path: 'binding' }],
    },
    {
      code: 'binding-unknown-operation',
      pass: (tools) => {
        tool(tools, 'shop.orderExists').binding.operation = 'get-order';
      },
      fail: (tools) => {
        tool(tools, 'products.get').binding.operation = 'product_fetch';
        // 같은 operation 이름이라도 서비스가 다르면 모른다.
        tool(tools, 'shop.orderExists').binding.operation = 'order_get';
      },
      expected: [
        { target: 'products.get', path: 'binding.operation' },
        { target: 'shop.orderExists', path: 'binding.operation' },
      ],
    },
    {
      code: 'binding-unknown-field',
      pass: (tools) => {
        tool(tools, 'orders.get').binding.params.embed = 'items';
      },
      fail: (tools) => {
        tool(tools, 'orders.get').binding.params.embedded = 'items';
      },
      expected: [{ target: 'orders.get', path: 'binding.params.embedded' }],
    },
    {
      code: 'binding-field-kind-mismatch',
      pass: (tools) => {
        tool(tools, 'orders.requestReturn').binding.params.pickup = {
          name: '$input.사유',
        };
      },
      fail: (tools) => {
        const params = tool(tools, 'orders.requestReturn').binding.params;
        // 배열 입력에 단일 값 식
        params.items = '$input.품목코드';
        // 객체 입력에 단일 값 식
        params.pickup = '$input.사유';
        // 스칼라 입력에 배열 · 객체
        params.reason = ['$input.사유'];
        params.order_id = { id: '$input.주문번호' };
      },
      expected: [
        { target: 'orders.requestReturn', path: 'binding.params.order_id' },
        { target: 'orders.requestReturn', path: 'binding.params.items' },
        { target: 'orders.requestReturn', path: 'binding.params.reason' },
        { target: 'orders.requestReturn', path: 'binding.params.pickup' },
      ],
    },
    {
      code: 'binding-missing-required',
      pass: (tools) => {
        const params = tool(tools, 'orders.list').binding.params;
        // 전부 아니면 없음: 둘 다 빼도 된다. 한 개 이상: order_id 하나로 채운다.
        delete params.start_date;
        delete params.end_date;
        delete params.member_id;
        params.order_id = '$$20240101-0001';
      },
      fail: (tools) => {
        // 경로 입력
        delete tool(tools, 'orders.get').binding.params.order_id;
        // 필수 입력
        delete tool(tools, 'orders.requestReturn').binding.params.reason;
        // 경로 입력을 선택 계약 입력으로 매핑
        const productsGet = tool(tools, 'products.get');
        productsGet.input.상품번호.optional = true;
        // 조건부 필수 입력 두 가지
        const params = tool(tools, 'orders.list').binding.params;
        delete params.end_date;
        delete params.member_id;
      },
      expected: [
        { target: 'orders.get', path: 'binding.params' },
        { target: 'orders.requestReturn', path: 'binding.params' },
        { target: 'products.get', path: 'binding.params.product_no' },
        { target: 'orders.list', path: 'binding.params' },
        { target: 'orders.list', path: 'binding.params' },
      ],
    },
    {
      code: 'binding-side-effect',
      pass: (tools) => {
        tool(tools, 'tracking.get').binding.method = 'HEAD';
      },
      fail: (tools) => {
        tool(tools, 'tracking.get').binding.method = 'POST';
        const productsGet = tool(tools, 'products.get');
        productsGet.binding.operation = 'returnrequests_create';
        productsGet.binding.params = {
          order_id: '$input.상품번호',
          reason_type: '$$A',
          reason: '$$x',
          request_pickup: '$$F',
        };
        delete productsGet.binding.output;
        productsGet.output = {};
      },
      expected: [
        { target: 'products.get', path: 'binding.operation' },
        { target: 'tracking.get', path: 'binding.method' },
      ],
    },
    {
      code: 'binding-bad-expression',
      pass: (tools) => {
        tool(tools, 'orders.get').binding.params.embed = '$$input.items';
      },
      fail: (tools) => {
        tool(tools, 'orders.get').binding.params.embed = '$inputs.items';
        tool(tools, 'orders.requestReturn').binding.params.items[0].quantity =
          '$input.';
        tool(tools, 'tickets.create').binding.params.body.tags[1] =
          '$principal.memberId';
        tool(tools, 'orders.requestReturn').binding.owner.params.주문번호 =
          '$order';
      },
      expected: [
        { target: 'orders.get', path: 'binding.params.embed' },
        {
          target: 'orders.requestReturn',
          path: 'binding.params.items[0].quantity',
        },
        {
          target: 'orders.requestReturn',
          path: 'binding.owner.params.주문번호',
        },
        { target: 'tickets.create', path: 'binding.params.body.tags[1]' },
      ],
    },
    {
      code: 'binding-unknown-input',
      pass: (tools) => {
        tool(tools, 'orders.get').binding.params.embed = '$input.주문번호';
      },
      fail: (tools) => {
        tool(
          tools,
          'orders.requestReturn',
        ).binding.params.items[0].order_item_code = '$input.품목번호';
        tool(tools, 'tracking.get').binding.params.query.lang = '$input.언어';
      },
      expected: [
        {
          target: 'orders.requestReturn',
          path: 'binding.params.items[0].order_item_code',
        },
        { target: 'tracking.get', path: 'binding.params.query.lang' },
      ],
    },
    {
      code: 'binding-output-unmapped',
      pass: (tools) => {
        const productsGet = tool(tools, 'products.get');
        productsGet.output.판매가.optional = true;
        delete productsGet.binding.output.판매가;
      },
      fail: (tools) => {
        delete tool(tools, 'products.get').binding.output.판매가;
        delete tool(tools, 'events.list').binding.rows.fields.이름;
      },
      expected: [
        { target: 'products.get', path: 'binding.output' },
        { target: 'events.list', path: 'binding.rows.fields' },
      ],
    },
    {
      code: 'binding-output-unknown',
      pass: (tools) => {
        const productsGet = tool(tools, 'products.get');
        productsGet.output.상품번호 = { kind: 'number', optional: true };
      },
      fail: (tools) => {
        tool(tools, 'products.get').binding.output.상품코드 = 'product.price';
        tool(tools, 'events.list').binding.rows.fields.장소 = 'name';
        tool(tools, 'tickets.create').binding.rows = { path: '', fields: {} };
      },
      expected: [
        { target: 'products.get', path: 'binding.output.상품코드' },
        { target: 'events.list', path: 'binding.rows.fields.장소' },
        { target: 'tickets.create', path: 'binding.rows' },
      ],
    },
    {
      code: 'binding-owner-missing',
      pass: (tools) => {
        // 소유자 확인이 아닌 계약에는 owner 가 없어도 된다.
        const ordersGet = tool(tools, 'orders.get');
        ordersGet.access = 'public';
        delete ordersGet.owner;
        delete ordersGet.binding.owner;
        // orders.requestReturn 의 사전 조회 대상이라 그쪽 owner-check-invalid 를 피한다.
        tool(tools, 'orders.requestReturn').binding.owner.check =
          'tracking.get';
      },
      fail: (tools) => {
        delete tool(tools, 'tracking.get').binding.owner;
        delete tool(tools, 'orders.list').binding.owner;
      },
      expected: [
        { target: 'orders.list', path: 'binding.owner' },
        { target: 'tracking.get', path: 'binding.owner' },
      ],
    },
    {
      code: 'binding-owner-path-on-write',
      pass: (tools) => {
        // 읽기 계약은 응답 경로로 소유자를 확인해도 된다.
        tool(tools, 'orders.get').binding.owner = { path: 'order.member_id' };
        // access: owner 가 아닌 쓰기 계약도 사전 조회로는 소유자를 확인할 수 있다.
        tool(tools, 'tickets.create').binding.owner = {
          check: 'tracking.get',
          params: { 주문번호: '$input.제목' },
        };
      },
      fail: (tools) => {
        tool(tools, 'orders.requestReturn').binding.owner = {
          path: 'returns.member_id',
        };
        // access 는 보지 않는다. access: public 쓰기 계약(HTTP)의 owner.path 도 막는다.
        tool(tools, 'tickets.create').binding.owner = { path: 'id' };
        // access: role 쓰기 계약(Cafe24)의 owner.path 도 막는다.
        const staffReturn = structuredClone(
          tool(tools, 'orders.requestReturn'),
        );
        staffReturn.id = 'orders.requestReturnByAgent';
        staffReturn.access = 'role';
        staffReturn.requiredRoles = ['agent'];
        delete staffReturn.owner;
        staffReturn.binding.owner = { path: 'returns.claim_code' };
        tools.push(staffReturn);
      },
      expected: [
        { target: 'orders.requestReturn', path: 'binding.owner' },
        { target: 'tickets.create', path: 'binding.owner' },
        { target: 'orders.requestReturnByAgent', path: 'binding.owner' },
      ],
    },
    {
      code: 'binding-owner-check-invalid',
      pass: (tools) => {
        // HTTP 읽기 계약도 사전 조회 대상이 된다.
        tool(tools, 'orders.requestReturn').binding.owner.check =
          'tracking.get';
      },
      fail: (tools) => {
        const returnOwner = tool(tools, 'orders.requestReturn').binding.owner;
        // 대상의 필수 입력을 채우지 않고 대상 입력에 없는 키를 적었다.
        returnOwner.params = { 주문ID: '$input.주문번호' };
        // 자기 자신
        tool(tools, 'tickets.create').binding.owner = {
          check: 'tickets.create',
        };
        // 없는 계약
        tool(tools, 'events.list').binding.owner = { check: 'orders.find' };
        // read 가 아니고 다시 owner.check 로 사전 조회하는 계약
        tool(tools, 'products.get').binding.owner = {
          check: 'tickets.create',
          params: { 제목: '$input.상품번호', 태그: '$$x' },
        };
        // MakeShop 바인딩은 소유자 규칙 대신 owner-service 를 받는다.
        tool(tools, 'shop.orderExists').binding.owner = {
          check: 'products.get',
          params: { 상품번호: '$input.주문번호' },
        };
      },
      expected: [
        { target: 'orders.requestReturn', path: 'binding.owner.params.주문ID' },
        { target: 'orders.requestReturn', path: 'binding.owner.params' },
        { target: 'products.get', path: 'binding.owner.check' },
        { target: 'products.get', path: 'binding.owner.check' },
        { target: 'events.list', path: 'binding.owner.check' },
        { target: 'tickets.create', path: 'binding.owner.check' },
      ],
    },
    {
      code: 'binding-owner-service',
      pass: (tools) => {
        // Cafe24 바인딩은 access: owner · owner · $principal.userId 를 모두 쓸 수 있다.
        tool(tools, 'products.get').binding.params.product_no =
          '$principal.userId';
      },
      fail: (tools) => {
        const shop = tool(tools, 'shop.orderExists');
        shop.access = 'owner';
        shop.owner = { class: '주문', via: 'member_id' };
        shop.binding.owner = { path: 'order.member_id' };
        shop.binding.params.order_id = '$principal.userId';
      },
      expected: [
        { target: 'shop.orderExists', path: 'access' },
        { target: 'shop.orderExists', path: 'binding.owner' },
        { target: 'shop.orderExists', path: 'binding.params.order_id' },
      ],
    },
    {
      code: 'binding-write-service',
      pass: (tools) => {
        // Cafe24 바인딩은 상태를 바꾸는 계약 · 쓰기 operation 을 쓸 수 있다(기준 정의의 반품 요청).
        tool(tools, 'orders.requestReturn').binding.params.reason =
          '$$단순 변심';
      },
      fail: (tools) => {
        const shop = tool(tools, 'shop.orderExists');
        shop.type = 'update';
        shop.binding.operation = 'post-order-cancel';
      },
      expected: [
        { target: 'shop.orderExists', path: 'type' },
        { target: 'shop.orderExists', path: 'binding.operation' },
      ],
    },
    {
      code: 'binding-http-path',
      pass: (tools) => {
        tool(tools, 'tracking.get').binding.path =
          '/v2/orders/{orderId}/tracking.json';
      },
      fail: (tools) => {
        tool(tools, 'tracking.get').binding.path =
          'https://api.example.com/orders/{orderNo}/../tracking?lang=ko';
        tool(tools, 'events.list').binding.path = '//evil.example.com/events';
        tool(tools, 'events.list').binding.params = { body: { q: '$$x' } };
      },
      expected: [
        // 스킴 · 호스트 · 쿼리 · .. · 자리표시자 어긋남(양쪽)
        { target: 'tracking.get', path: 'binding.path' },
        { target: 'tracking.get', path: 'binding.path' },
        { target: 'tracking.get', path: 'binding.path' },
        { target: 'tracking.get', path: 'binding.path' },
        { target: 'tracking.get', path: 'binding.path' },
        { target: 'tracking.get', path: 'binding.params.path.orderId' },
        { target: 'events.list', path: 'binding.path' },
        { target: 'events.list', path: 'binding.params.body' },
      ],
    },
    {
      code: 'binding-http-no-example',
      pass: (tools) => {
        tool(tools, 'tickets.create').binding.responseExample = null;
        tool(tools, 'tickets.create').output = {};
        delete tool(tools, 'tickets.create').binding.output;
      },
      fail: (tools) => {
        delete tool(tools, 'tickets.create').binding.responseExample;
      },
      expected: [{ target: 'tickets.create', path: 'binding.responseExample' }],
    },
    {
      code: 'binding-path-not-in-example',
      pass: (tools) => {
        // 행이 있으면 소유자 경로는 항목에서 찾는다. 항목 하나에라도 있으면 된다.
        const events = tool(tools, 'events.list');
        events.binding.responseExample.items[1].owner = 'm1';
        events.binding.owner = { path: 'owner' };
        // 첨자가 있는 경로
        events.output = { 첫이름: { kind: 'string' } };
        events.binding.output = { 첫이름: 'items[0].name' };
      },
      fail: (tools) => {
        const tracking = tool(tools, 'tracking.get');
        tracking.binding.output.송장번호 = 'tracking.invoice';
        tracking.binding.owner = { path: 'tracking.member.id' };
        const events = tool(tools, 'events.list');
        events.binding.rows.fields.이름 = 'title';
        events.binding.owner = { path: 'items.owner' };
        events.output = { 셋째이름: { kind: 'string' } };
        events.binding.output = { 셋째이름: 'items[2].name' };
        const tickets = tool(tools, 'tickets.create');
        tickets.rows = { 번호: { kind: 'number' } };
        tickets.binding.rows = { path: 'id', fields: { 번호: 'id' } };
      },
      expected: [
        { target: 'tracking.get', path: 'binding.output.송장번호' },
        { target: 'tracking.get', path: 'binding.owner.path' },
        { target: 'events.list', path: 'binding.output.셋째이름' },
        { target: 'events.list', path: 'binding.rows.fields.이름' },
        { target: 'events.list', path: 'binding.owner.path' },
        { target: 'tickets.create', path: 'binding.rows.path' },
      ],
    },
    {
      code: 'binding-write-no-side-effect',
      pass: (tools) => {
        tool(tools, 'tickets.create').binding.method = 'PUT';
      },
      fail: (tools) => {
        tool(tools, 'tickets.create').binding.method = 'GET';
        delete tool(tools, 'tickets.create').binding.params;
        const returnTool = tool(tools, 'orders.requestReturn');
        returnTool.binding.operation = 'order_get';
        returnTool.binding.params = { order_id: '$input.주문번호' };
      },
      expected: [
        { target: 'orders.requestReturn', path: 'binding.operation' },
        { target: 'tickets.create', path: 'binding.method' },
      ],
    },
    {
      code: 'binding-path-unverified',
      pass: (tools) => {
        // 첨자를 지우고 견주며, 빈 경로(본문 전체)는 확인할 것이 없다.
        const ordersGet = tool(tools, 'orders.get');
        ordersGet.output.품목코드 = { kind: 'string' };
        ordersGet.output.본문 = { kind: 'string', optional: true };
        ordersGet.binding.output.품목코드 = 'order.items[0].order_item_code';
        ordersGet.binding.output.본문 = '';
      },
      fail: (tools) => {
        tool(tools, 'orders.get').binding.output.주문일 = 'order.created_date';
        // 행 필드와 항목 기준 소유자 경로는 rows.path 뒤에 이어 견준다.
        tool(tools, 'orders.list').binding.rows.fields.주문번호 = 'order_no';
        tool(tools, 'orders.list').binding.owner = { path: 'buyer_id' };
        // 응답 필드 목록이 없는 operation(MakeShop 전부)
        const shop = tool(tools, 'shop.orderExists');
        shop.output = { 상태: { kind: 'string' } };
        shop.binding.output = { 상태: 'order.status' };
      },
      expected: [
        { target: 'orders.get', path: 'binding.output.주문일' },
        { target: 'orders.list', path: 'binding.rows.fields.주문번호' },
        { target: 'orders.list', path: 'binding.owner.path' },
        { target: 'shop.orderExists', path: 'binding.operation' },
      ],
    },
    {
      code: 'binding-restricted-operation',
      pass: (tools) => {
        tool(tools, 'orders.list').binding.operation = 'order_list';
      },
      fail: (tools) => {
        const list = tool(tools, 'orders.list');
        list.access = 'public';
        delete list.owner;
        delete list.binding.owner;
        list.rows = { 금액: { kind: 'number' } };
        list.binding = {
          service: 'cafe24',
          operation: 'mileage_list',
          params: { member_id: '$principal.userId' },
          rows: { path: 'mileages', fields: { 금액: 'amount' } },
        };
      },
      expected: [{ target: 'orders.list', path: 'binding.operation' }],
    },
  ];

  it('표가 모든 바인딩 코드를 덮는다', () => {
    expect(CASES.map((item) => item.code).sort()).toEqual(
      [
        ...PROCEDURE_BOOK_BINDING_CHECK_ERRORS,
        ...PROCEDURE_BOOK_BINDING_CHECK_WARNINGS,
      ].sort(),
    );
  });

  describe.each(CASES)('$code', ({ code, pass, fail, expected }) => {
    const severity = (
      PROCEDURE_BOOK_BINDING_CHECK_ERRORS as readonly string[]
    ).includes(code)
      ? 'error'
      : 'warning';

    it('통과 픽스처에서는 걸리지 않는다', () => {
      const result = check(pass);
      expect(located(result.issues, code)).toEqual([]);
      expect(result.issues).toEqual([]);
    });

    it('실패 픽스처에서 걸리는 위치를 알린다', () => {
      const result = check(fail);
      expect(located(result.issues, code)).toEqual(
        expected.map((location) => ({
          severity,
          kind: 'tool',
          target: location.target,
          path: location.path,
        })),
      );
      for (const issue of result.issues.filter((item) => item.code === code)) {
        expect(issue.message).toMatch(/[가-힣]/);
      }
      expect(result.ok).toBe(
        severity === 'warning'
          ? result.issues.every((issue) => issue.severity === 'warning')
          : false,
      );
    });
  });

  describe('배열 · 객체 입력', () => {
    it('잎 값마다 값 식을 보고 MakeShop 잎의 $principal.userId 는 owner-service 다', () => {
      const result = check((tools) => {
        const shop = tool(tools, 'shop.orderExists');
        shop.binding.operation = 'get-order';
        shop.binding.params.order_id = '$input.주문번호';
        // MakeShop 메타데이터에 없는 필드라 unknown-field 도 함께 난다.
        shop.binding.params.filter = {
          members: ['$principal.userId', '$$literal'],
          note: '$bad',
        };
      });
      expect(result.issues.map(({ code, path }) => ({ code, path }))).toEqual([
        { code: 'binding-unknown-field', path: 'binding.params.filter' },
        { code: 'binding-bad-expression', path: 'binding.params.filter.note' },
        {
          code: 'binding-owner-service',
          path: 'binding.params.filter.members[0]',
        },
      ]);
    });

    it('원소 안의 필드 이름은 보지 않는다', () => {
      const result = check((tools) => {
        tool(tools, 'orders.requestReturn').binding.params.items = [
          { not_in_metadata: '$input.품목코드', quantity: 1 },
          { order_item_code: '$input.품목코드' },
        ];
      });
      expect(result.issues).toEqual([]);
    });
  });

  it('모르는 operation 이어도 값 식 · 출력 · 소유자 검사는 한다', () => {
    const result = check((tools) => {
      // 다른 계약이 사전 조회로 가리키지 않는 목록 조회를 바꾼다.
      const list = tool(tools, 'orders.list');
      list.binding.operation = 'order_fetch';
      list.binding.params.start_date = '$input.없는입력';
      delete list.binding.owner;
      delete list.binding.rows.fields.주문번호;
    });
    expect(result.issues.map(({ code }) => code)).toEqual([
      'binding-unknown-operation',
      'binding-unknown-input',
      'binding-output-unmapped',
      'binding-owner-missing',
    ]);
  });

  it('발견은 계약 순서를 따르고 결과 형식으로 센다', () => {
    const result = check((tools) => {
      delete tool(tools, 'tickets.create').binding;
      delete tool(tools, 'products.get').binding;
      tool(tools, 'shop.orderExists').output = { 상태: { kind: 'string' } };
      tool(tools, 'shop.orderExists').binding.output = { 상태: 'status' };
    });
    expect(
      result.issues.map(({ code, target }) => `${target}:${code}`),
    ).toEqual([
      'products.get:binding-missing',
      'tickets.create:binding-missing',
      'shop.orderExists:binding-path-unverified',
    ]);
    expect(result).toMatchObject({ ok: false, errorCount: 2, warningCount: 1 });
  });
});

describe('checkProcedureBook', () => {
  it('정의 검사 발견 뒤에 바인딩 검사 발견을 잇는다', () => {
    const tools = baseTools();
    delete tool(tools, 'products.get').binding;
    const result = normalizeProcedureBookDefinition({
      formatVersion: 1,
      tools,
      // 없는 계약을 부르는 절차라 정의 검사 오류(dangling-tool)가 난다.
      procedures: [
        {
          id: 'lookup',
          label: '주문 조회',
          entry: true,
          action: { toolId: 'orders.missing', type: 'read' },
        },
      ],
    });
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    const checked = checkProcedureBook(result.definition, { operations });

    const firstBinding = checked.issues.findIndex((issue) =>
      issue.code.startsWith('binding-'),
    );
    expect(checked.issues.map(({ code }) => code)).toContain('dangling-tool');
    expect(firstBinding).toBeGreaterThan(0);
    expect(
      checked.issues
        .slice(0, firstBinding)
        .some((issue) => issue.code.startsWith('binding-')),
    ).toBe(false);
    expect(
      checked.issues
        .slice(firstBinding)
        .map(({ code, target }) => `${target}:${code}`),
    ).toEqual(['products.get:binding-missing']);
    expect(checked).toMatchObject({
      ok: false,
      errorCount: checked.issues.filter((issue) => issue.severity === 'error')
        .length,
      warningCount: checked.issues.filter(
        (issue) => issue.severity === 'warning',
      ).length,
    });
  });
});
