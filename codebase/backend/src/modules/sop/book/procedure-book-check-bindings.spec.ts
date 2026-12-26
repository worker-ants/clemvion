import {
  bindingExampleTools,
  type BindingFixture,
  type EmailBindingFixture,
  type HttpBindingFixture,
  type McpBindingFixture,
  type OperationBindingFixture,
  type ToolFixture,
  type WebhookBindingFixture,
} from './__test-utils__/binding-example-tools';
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
function baseTools(): ToolFixture[] {
  return [
    // 스펙 「예시」의 주문 조회 · 반품 요청 · 상품 조회
    ...bindingExampleTools(),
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
    // 이메일: 고정 주소와 $input 주소, 결과 모양의 목록 안을 가리키는 출력.
    {
      id: 'notify.team',
      type: 'create',
      input: {
        주소: { kind: 'string', optional: true },
        제목: { kind: 'string' },
        내용: { kind: 'text' },
      },
      output: { 메일번호: { kind: 'string' }, 받은주소: { kind: 'string' } },
      binding: {
        service: 'email',
        params: {
          to: ['cs-team@shop.example', '$input.주소'],
          subject: '$input.제목',
          text: '$input.내용',
        },
        output: { 메일번호: 'messageId', 받은주소: 'accepted[1]' },
      },
    },
    // 웹훅: 본문의 배열 값 · $$ 리터럴 · 응답 예시.
    {
      id: 'tickets.notify',
      type: 'create',
      input: { 접수번호: { kind: 'string' } },
      output: { 티켓번호: { kind: 'string' } },
      binding: {
        service: 'webhook',
        params: {
          body: {
            event: 'ticket.created',
            ticket: '$input.접수번호',
            tags: ['$$vip'],
          },
        },
        responseExample: { id: 'T-100' },
        output: { 티켓번호: 'id' },
      },
    },
    // MCP: 규격 사본 · 선택지 · 배열 인자 · 응답 예시.
    {
      id: 'cases.open',
      type: 'create',
      input: {
        제목: { kind: 'text' },
        등급: { kind: 'enum', values: ['일반', '긴급'] },
        건수: { kind: 'number', optional: true },
      },
      output: { 접수번호: { kind: 'string' } },
      binding: {
        service: 'mcp',
        operation: 'open_case',
        params: {
          title: '$input.제목',
          level: '$input.등급',
          member: '$principal.userId',
          count: '$input.건수',
          tags: ['$$vip'],
        },
        inputSchema: {
          type: 'object',
          required: ['title', 'member'],
          additionalProperties: false,
          properties: {
            title: { type: 'string' },
            level: { type: 'string', enum: ['일반', '긴급', '보류'] },
            member: { type: 'string' },
            count: { type: ['integer', 'null'] },
            tags: { type: 'array', items: { type: 'number' } },
            ref: { $ref: '#/$defs/ref', type: 'number' },
            urgent: { type: 'boolean' },
          },
        },
        responseExample: { case: { id: 'C-1' } },
        output: { 접수번호: 'case.id' },
      },
    },
    // 안내 문서 검색 계약은 바인딩이 없다.
    { id: 'guides.search', type: 'read', returns: 'guides', input: {} },
  ];
}

function definitionOf(tools: ToolFixture[]): ProcedureBookDefinition {
  const result = normalizeProcedureBookDefinition({ formatVersion: 1, tools });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.definition;
}

function check(
  mutate: (tools: ToolFixture[]) => void = () => {},
): ProcedureBookCheckResult {
  const tools = baseTools();
  mutate(tools);
  return checkProcedureBookBindings(definitionOf(tools), operations);
}

function tool(tools: ToolFixture[], id: string): ToolFixture {
  const found = tools.find((item) => item.id === id);
  if (!found) throw new Error(`no tool ${id}`);
  return found;
}

/** 계약의 바인딩. 픽스처를 고칠 수 있게 원본을 돌려준다. */
function bindingOf(tools: ToolFixture[], id: string): BindingFixture {
  const { binding } = tool(tools, id);
  if (!binding) throw new Error(`no binding ${id}`);
  return binding;
}

/** 계약의 Cafe24 · MakeShop 바인딩. 픽스처를 고칠 수 있게 원본을 돌려준다. */
function operationBinding(
  tools: ToolFixture[],
  id: string,
): OperationBindingFixture {
  const { binding } = tool(tools, id);
  if (binding?.service !== 'cafe24' && binding?.service !== 'makeshop') {
    throw new Error(`no operation binding ${id}`);
  }
  return binding;
}

/** Cafe24 · MakeShop 바인딩의 입력 매핑 */
function operationParams(
  tools: ToolFixture[],
  id: string,
): NonNullable<OperationBindingFixture['params']> {
  const { params } = operationBinding(tools, id);
  if (!params) throw new Error(`no params ${id}`);
  return params;
}

/** 계약의 HTTP 바인딩. 픽스처를 고칠 수 있게 원본을 돌려준다. */
function httpBinding(tools: ToolFixture[], id: string): HttpBindingFixture {
  const { binding } = tool(tools, id);
  if (binding?.service !== 'http') throw new Error(`no http binding ${id}`);
  return binding;
}

/** 계약의 이메일 바인딩. 픽스처를 고칠 수 있게 원본을 돌려준다. */
function emailBinding(tools: ToolFixture[], id: string): EmailBindingFixture {
  const { binding } = tool(tools, id);
  if (binding?.service !== 'email') throw new Error(`no email binding ${id}`);
  return binding;
}

/** 계약의 웹훅 바인딩. 픽스처를 고칠 수 있게 원본을 돌려준다. */
function webhookBinding(
  tools: ToolFixture[],
  id: string,
): WebhookBindingFixture {
  const { binding } = tool(tools, id);
  if (binding?.service !== 'webhook') {
    throw new Error(`no webhook binding ${id}`);
  }
  return binding;
}

/** 계약의 MCP 바인딩. 픽스처를 고칠 수 있게 원본을 돌려준다. */
function mcpBinding(tools: ToolFixture[], id = 'cases.open') {
  const { binding } = tool(tools, id);
  if (binding?.service !== 'mcp') throw new Error(`no mcp binding ${id}`);
  return binding as McpBindingFixture & {
    params: NonNullable<McpBindingFixture['params']>;
    inputSchema: NonNullable<McpBindingFixture['inputSchema']>;
  };
}

/** `cases.open` 을 다른 ID 로 하나 더 넣는다. */
function addMcpTool(tools: ToolFixture[], id: string) {
  tools.push({ ...structuredClone(tool(tools, 'cases.open')), id });
  return mcpBinding(tools, id);
}

/** JSON 으로 적은 글이 꼭 `bytes` 바이트인 객체 규격 */
function schemaOfBytes(bytes: number): McpBindingFixture['inputSchema'] {
  const empty = { type: 'object', description: '' };
  const rest = bytes - Buffer.byteLength(JSON.stringify(empty), 'utf8');
  return { ...empty, description: '가a'.padEnd(rest - 2, 'a') };
}

/** 배열 · 객체 값 안의 잎 하나를 고칠 때 쓴다. 모양이 다르면 픽스처가 틀린 것이라 던진다. */
function asArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('픽스처 값이 배열이 아닙니다');
  return value;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('픽스처 값이 객체가 아닙니다');
  }
  return value as Record<string, unknown>;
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
    expect(PROCEDURE_BOOK_BINDING_CHECK_ERRORS).toHaveLength(21);
    expect(PROCEDURE_BOOK_BINDING_CHECK_WARNINGS).toHaveLength(5);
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
    pass: (tools: ToolFixture[]) => void;
    /** 걸리는 변형과 기대 위치 */
    fail: (tools: ToolFixture[]) => void;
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
        operationBinding(tools, 'shop.orderExists').operation = 'get-order';
      },
      fail: (tools) => {
        operationBinding(tools, 'products.get').operation = 'product_fetch';
        // 같은 operation 이름이라도 서비스가 다르면 모른다.
        operationBinding(tools, 'shop.orderExists').operation = 'order_get';
      },
      expected: [
        { target: 'products.get', path: 'binding.operation' },
        { target: 'shop.orderExists', path: 'binding.operation' },
      ],
    },
    {
      code: 'binding-unknown-field',
      pass: (tools) => {
        operationParams(tools, 'orders.get').embed = 'items';
        // 규격이 다른 인자를 막지 않으면 `properties` 에 없어도 된다.
        const mcp = mcpBinding(tools);
        delete mcp.inputSchema.additionalProperties;
        mcp.params.extra = '$$x';
      },
      fail: (tools) => {
        operationParams(tools, 'orders.get').embedded = 'items';
        mcpBinding(tools).params.extra = '$$x';
      },
      expected: [
        { target: 'orders.get', path: 'binding.params.embedded' },
        { target: 'cases.open', path: 'binding.params.extra' },
      ],
    },
    {
      code: 'binding-field-kind-mismatch',
      pass: (tools) => {
        operationParams(tools, 'orders.requestReturn').pickup = {
          name: '$input.사유',
        };
        const { params } = mcpBinding(tools);
        params.level = '보류';
        params.count = 3;
        // 조합 규격으로 적은 인자는 종류를 보지 않는다.
        params.ref = 'any';
        params.urgent = true;
      },
      fail: (tools) => {
        const params = operationParams(tools, 'orders.requestReturn');
        // 배열 입력에 단일 값 식
        params.items = '$input.품목코드';
        // 객체 입력에 단일 값 식
        params.pickup = '$input.사유';
        // 스칼라 입력에 배열 · 객체
        params.reason = ['$input.사유'];
        params.order_id = { id: '$input.주문번호' };
        addMcpTool(tools, 'cases.byInput');
        tool(tools, 'cases.byInput').input!.등급.values = ['일반', '낮음'];
        const mcp = mcpBinding(tools).params;
        // 종류를 바꾸지 않으므로 숫자 입력은 문자열 인자에, 문자열은 정수 · 불리언 인자에 쓰지 못한다.
        mcp.title = '$input.건수';
        mcp.member = { id: '$principal.userId' };
        mcp.count = 1.5;
        mcp.tags = '$$vip';
        mcp.urgent = '$principal.userId';
        // 선택지 밖의 값
        mcp.level = '낮음';
      },
      expected: [
        { target: 'orders.requestReturn', path: 'binding.params.order_id' },
        { target: 'orders.requestReturn', path: 'binding.params.items' },
        { target: 'orders.requestReturn', path: 'binding.params.reason' },
        { target: 'orders.requestReturn', path: 'binding.params.pickup' },
        { target: 'cases.open', path: 'binding.params.title' },
        { target: 'cases.open', path: 'binding.params.level' },
        { target: 'cases.open', path: 'binding.params.member' },
        { target: 'cases.open', path: 'binding.params.count' },
        { target: 'cases.open', path: 'binding.params.tags' },
        { target: 'cases.open', path: 'binding.params.urgent' },
        { target: 'cases.byInput', path: 'binding.params.level' },
      ],
    },
    {
      code: 'binding-missing-required',
      pass: (tools) => {
        const params = operationParams(tools, 'orders.list');
        // 전부 아니면 없음: 둘 다 빼도 된다. 한 개 이상: order_id 하나로 채운다.
        delete params.start_date;
        delete params.end_date;
        delete params.member_id;
        params.order_id = '$$20240101-0001';
      },
      fail: (tools) => {
        // 경로 입력
        delete operationParams(tools, 'orders.get').order_id;
        // 필수 입력
        delete operationParams(tools, 'orders.requestReturn').reason;
        // 경로 입력을 선택 계약 입력으로 매핑
        const productsGet = tool(tools, 'products.get');
        productsGet.input!.상품번호.optional = true;
        // 조건부 필수 입력 두 가지
        const params = operationParams(tools, 'orders.list');
        delete params.end_date;
        delete params.member_id;
        // 이메일 제목 · 본문을 선택 계약 입력으로 매핑
        const notify = tool(tools, 'notify.team');
        notify.input!.제목.optional = true;
        notify.input!.내용.optional = true;
        // MCP 규격의 필수 인자
        tool(tools, 'cases.open').input!.제목.optional = true;
        delete mcpBinding(tools).params.member;
      },
      expected: [
        { target: 'orders.get', path: 'binding.params' },
        { target: 'orders.requestReturn', path: 'binding.params' },
        { target: 'products.get', path: 'binding.params.product_no' },
        { target: 'orders.list', path: 'binding.params' },
        { target: 'orders.list', path: 'binding.params' },
        { target: 'notify.team', path: 'binding.params.subject' },
        { target: 'notify.team', path: 'binding.params.text' },
        { target: 'cases.open', path: 'binding.params.title' },
        { target: 'cases.open', path: 'binding.params' },
      ],
    },
    {
      code: 'binding-side-effect',
      pass: (tools) => {
        httpBinding(tools, 'tracking.get').method = 'HEAD';
      },
      fail: (tools) => {
        httpBinding(tools, 'tracking.get').method = 'POST';
        const productsGet = tool(tools, 'products.get');
        const productsBinding = operationBinding(tools, 'products.get');
        productsBinding.operation = 'returnrequests_create';
        productsBinding.params = {
          order_id: '$input.상품번호',
          reason_type: '$$A',
          reason: '$$x',
          request_pickup: '$$F',
        };
        delete productsBinding.output;
        productsGet.output = {};
        // 이메일 · 웹훅은 읽기 계약이면 늘 걸린다.
        tool(tools, 'notify.team').type = 'read';
        tool(tools, 'tickets.notify').type = 'read';
      },
      expected: [
        { target: 'products.get', path: 'binding.operation' },
        { target: 'tracking.get', path: 'binding.method' },
        { target: 'notify.team', path: 'binding.service' },
        { target: 'tickets.notify', path: 'binding.service' },
      ],
    },
    {
      code: 'binding-bad-expression',
      pass: (tools) => {
        operationParams(tools, 'orders.get').embed = '$$input.items';
      },
      fail: (tools) => {
        operationParams(tools, 'orders.get').embed = '$inputs.items';
        asRecord(
          asArray(operationParams(tools, 'orders.requestReturn').items)[0],
        ).quantity = '$input.';
        asArray(httpBinding(tools, 'tickets.create').params!.body!.tags)[1] =
          '$principal.memberId';
        bindingOf(tools, 'orders.requestReturn').owner!.params!.주문번호 =
          '$order';
        const email = emailBinding(tools, 'notify.team').params;
        email.to[1] = '$inputs.주소';
        email.subject = '$input.';
        asArray(webhookBinding(tools, 'tickets.notify').params.body.tags)[0] =
          '$vip';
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
        { target: 'notify.team', path: 'binding.params.to[1]' },
        { target: 'notify.team', path: 'binding.params.subject' },
        { target: 'tickets.notify', path: 'binding.params.body.tags[0]' },
      ],
    },
    {
      code: 'binding-unknown-input',
      pass: (tools) => {
        operationParams(tools, 'orders.get').embed = '$input.주문번호';
      },
      fail: (tools) => {
        asRecord(
          asArray(operationParams(tools, 'orders.requestReturn').items)[0],
        ).order_item_code = '$input.품목번호';
        httpBinding(tools, 'tracking.get').params!.query!.lang = '$input.언어';
        const email = emailBinding(tools, 'notify.team').params;
        email.to[1] = '$input.이메일';
        email.text = '$input.본문';
        webhookBinding(tools, 'tickets.notify').params.body.ticket =
          '$input.번호';
      },
      expected: [
        {
          target: 'orders.requestReturn',
          path: 'binding.params.items[0].order_item_code',
        },
        { target: 'tracking.get', path: 'binding.params.query.lang' },
        { target: 'notify.team', path: 'binding.params.to[1]' },
        { target: 'notify.team', path: 'binding.params.text' },
        { target: 'tickets.notify', path: 'binding.params.body.ticket' },
      ],
    },
    {
      code: 'binding-output-unmapped',
      pass: (tools) => {
        const productsGet = tool(tools, 'products.get');
        productsGet.output!.판매가.optional = true;
        delete bindingOf(tools, 'products.get').output!.판매가;
      },
      fail: (tools) => {
        delete bindingOf(tools, 'products.get').output!.판매가;
        delete bindingOf(tools, 'events.list').rows!.fields.이름;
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
        productsGet.output!.상품번호 = { kind: 'number', optional: true };
      },
      fail: (tools) => {
        bindingOf(tools, 'products.get').output!.상품코드 = 'product.price';
        bindingOf(tools, 'events.list').rows!.fields.장소 = 'name';
        bindingOf(tools, 'tickets.create').rows = { path: '', fields: {} };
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
        delete bindingOf(tools, 'orders.get').owner;
        // orders.requestReturn 의 사전 조회 대상이라 그쪽 owner-check-invalid 를 피한다.
        bindingOf(tools, 'orders.requestReturn').owner!.check = 'tracking.get';
      },
      fail: (tools) => {
        delete bindingOf(tools, 'tracking.get').owner;
        delete bindingOf(tools, 'orders.list').owner;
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
        bindingOf(tools, 'orders.get').owner = { path: 'order.member_id' };
        // access: owner 가 아닌 쓰기 계약도 사전 조회로는 소유자를 확인할 수 있다.
        bindingOf(tools, 'tickets.create').owner = {
          check: 'tracking.get',
          params: { 주문번호: '$input.제목' },
        };
      },
      fail: (tools) => {
        bindingOf(tools, 'orders.requestReturn').owner = {
          path: 'returns.member_id',
        };
        // access 는 보지 않는다. access: public 쓰기 계약(HTTP)의 owner.path 도 막는다.
        bindingOf(tools, 'tickets.create').owner = { path: 'id' };
        // access: role 쓰기 계약(Cafe24)의 owner.path 도 막는다.
        const staffReturn = structuredClone(
          tool(tools, 'orders.requestReturn'),
        );
        staffReturn.id = 'orders.requestReturnByAgent';
        staffReturn.access = 'role';
        staffReturn.requiredRoles = ['agent'];
        delete staffReturn.owner;
        staffReturn.binding!.owner = { path: 'returns.claim_code' };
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
        bindingOf(tools, 'orders.requestReturn').owner!.check = 'tracking.get';
      },
      fail: (tools) => {
        const returnOwner = bindingOf(tools, 'orders.requestReturn').owner!;
        // 대상의 필수 입력을 채우지 않고 대상 입력에 없는 키를 적었다.
        returnOwner.params = { 주문ID: '$input.주문번호' };
        // 자기 자신
        bindingOf(tools, 'tickets.create').owner = {
          check: 'tickets.create',
        };
        // 없는 계약
        bindingOf(tools, 'events.list').owner = { check: 'orders.find' };
        // read 가 아니고 다시 owner.check 로 사전 조회하는 계약
        bindingOf(tools, 'products.get').owner = {
          check: 'tickets.create',
          params: { 제목: '$input.상품번호', 태그: '$$x' },
        };
        // MakeShop 바인딩은 소유자 규칙 대신 owner-service 를 받는다.
        bindingOf(tools, 'shop.orderExists').owner = {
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
        operationParams(tools, 'products.get').product_no = '$principal.userId';
      },
      fail: (tools) => {
        const shop = tool(tools, 'shop.orderExists');
        shop.access = 'owner';
        shop.owner = { class: '주문', via: 'member_id' };
        bindingOf(tools, 'shop.orderExists').owner = {
          path: 'order.member_id',
        };
        operationParams(tools, 'shop.orderExists').order_id =
          '$principal.userId';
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
        operationParams(tools, 'orders.requestReturn').reason = '$$단순 변심';
      },
      fail: (tools) => {
        const shop = tool(tools, 'shop.orderExists');
        shop.type = 'update';
        operationBinding(tools, 'shop.orderExists').operation =
          'post-order-cancel';
      },
      expected: [
        { target: 'shop.orderExists', path: 'type' },
        { target: 'shop.orderExists', path: 'binding.operation' },
      ],
    },
    {
      code: 'binding-http-path',
      pass: (tools) => {
        httpBinding(tools, 'tracking.get').path =
          '/v2/orders/{orderId}/tracking.json';
      },
      fail: (tools) => {
        httpBinding(tools, 'tracking.get').path =
          'https://api.example.com/orders/{orderNo}/../tracking?lang=ko';
        httpBinding(tools, 'events.list').path = '//evil.example.com/events';
        httpBinding(tools, 'events.list').params = { body: { q: '$$x' } };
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
        httpBinding(tools, 'tickets.create').responseExample = null;
        tool(tools, 'tickets.create').output = {};
        delete bindingOf(tools, 'tickets.create').output;
        // 웹훅은 출력이 없으면 예시가 없어도 된다.
        tool(tools, 'tickets.notify').output = {};
        delete bindingOf(tools, 'tickets.notify').output;
        delete webhookBinding(tools, 'tickets.notify').responseExample;
        // MCP 도 응답에서 읽는 것이 없으면 예시가 없어도 된다.
        tool(tools, 'cases.open').output = {};
        delete mcpBinding(tools).output;
        delete mcpBinding(tools).responseExample;
      },
      fail: (tools) => {
        delete httpBinding(tools, 'tickets.create').responseExample;
        delete webhookBinding(tools, 'tickets.notify').responseExample;
        delete mcpBinding(tools).responseExample;
        // 소유자 경로만 있어도 예시가 있어야 한다.
        const byOwner = addMcpTool(tools, 'cases.byOwner');
        tool(tools, 'cases.byOwner').type = 'read';
        tool(tools, 'cases.byOwner').output = {};
        delete byOwner.output;
        delete byOwner.responseExample;
        byOwner.owner = { path: 'member' };
      },
      expected: [
        { target: 'tickets.create', path: 'binding.responseExample' },
        { target: 'tickets.notify', path: 'binding.responseExample' },
        { target: 'cases.open', path: 'binding.responseExample' },
        { target: 'cases.byOwner', path: 'binding.responseExample' },
      ],
    },
    {
      code: 'binding-mcp-schema',
      pass: (tools) => {
        mcpBinding(tools).inputSchema = schemaOfBytes(32_768)!;
      },
      fail: (tools) => {
        delete (addMcpTool(tools, 'cases.none') as McpBindingFixture)
          .inputSchema;
        addMcpTool(tools, 'cases.list').inputSchema.type = 'array';
        delete addMcpTool(tools, 'cases.untyped').inputSchema.type;
        addMcpTool(tools, 'cases.large').inputSchema = schemaOfBytes(32_769)!;
      },
      expected: ['none', 'list', 'untyped', 'large'].map((name) => ({
        target: `cases.${name}`,
        path: 'binding.inputSchema',
      })),
    },
    {
      code: 'binding-email-recipient',
      pass: (tools) => {
        // $$ 를 지운 값이 주소다. text 종류의 입력도 쓸 수 있다.
        const notify = tool(tools, 'notify.team');
        notify.input!.주소.kind = 'text';
        emailBinding(tools, 'notify.team').params.to = [
          '$$kim@shop.example',
          '$input.주소',
        ];
      },
      fail: (tools) => {
        const notify = tool(tools, 'notify.team');
        notify.input!.번호 = { kind: 'number' };
        notify.input!.동의 = { kind: 'boolean' };
        emailBinding(tools, 'notify.team').params.to = [
          'cs-team',
          'CS <cs@shop.example>',
          1,
          true,
          '$principal.userId',
          '$input.번호',
          '$input.동의',
          '$$cs-team',
          'cs@shop.example',
        ];
      },
      expected: Array.from({ length: 8 }, (_, index) => ({
        target: 'notify.team',
        path: `binding.params.to[${index}]`,
      })),
    },
    {
      code: 'binding-path-not-in-example',
      pass: (tools) => {
        // 행이 있으면 소유자 경로는 항목에서 찾는다. 항목 하나에라도 있으면 된다.
        const events = tool(tools, 'events.list');
        const eventsBinding = httpBinding(tools, 'events.list');
        asRecord(
          asArray(asRecord(eventsBinding.responseExample).items)[1],
        ).owner = 'm1';
        eventsBinding.owner = { path: 'owner' };
        // 첨자가 있는 경로
        events.output = { 첫이름: { kind: 'string' } };
        eventsBinding.output = { 첫이름: 'items[0].name' };
        // 이메일 결과의 주소 목록은 길이를 미리 알 수 없어서 순번을 보지 않는다. 항목은 주소 문자열 자체다.
        const notify = tool(tools, 'notify.team');
        notify.rows = { 주소: { kind: 'string' } };
        const email = emailBinding(tools, 'notify.team');
        email.output!.받은주소 = 'accepted[9]';
        email.rows = { path: 'rejected', fields: { 주소: '' } };
      },
      fail: (tools) => {
        const trackingBinding = httpBinding(tools, 'tracking.get');
        trackingBinding.output!.송장번호 = 'tracking.invoice';
        trackingBinding.owner = { path: 'tracking.member.id' };
        const events = tool(tools, 'events.list');
        const eventsBinding = httpBinding(tools, 'events.list');
        eventsBinding.rows!.fields.이름 = 'title';
        eventsBinding.owner = { path: 'items.owner' };
        events.output = { 셋째이름: { kind: 'string' } };
        eventsBinding.output = { 셋째이름: 'items[2].name' };
        const tickets = tool(tools, 'tickets.create');
        tickets.rows = { 번호: { kind: 'number' } };
        bindingOf(tools, 'tickets.create').rows = {
          path: 'id',
          fields: { 번호: 'id' },
        };
        const notify = tool(tools, 'notify.team');
        notify.rows = { 주소: { kind: 'string' } };
        const email = emailBinding(tools, 'notify.team');
        email.output = { 메일번호: 'messageId[0]', 받은주소: 'pending' };
        email.rows = { path: 'accepted', fields: { 주소: 'address' } };
        const webhook = webhookBinding(tools, 'tickets.notify');
        webhook.output = { 티켓번호: 'ticket.id' };
        mcpBinding(tools).output = { 접수번호: 'case.number' };
      },
      expected: [
        { target: 'tracking.get', path: 'binding.output.송장번호' },
        { target: 'tracking.get', path: 'binding.owner.path' },
        { target: 'events.list', path: 'binding.output.셋째이름' },
        { target: 'events.list', path: 'binding.rows.fields.이름' },
        { target: 'events.list', path: 'binding.owner.path' },
        { target: 'tickets.create', path: 'binding.rows.path' },
        { target: 'notify.team', path: 'binding.output.메일번호' },
        { target: 'notify.team', path: 'binding.output.받은주소' },
        { target: 'notify.team', path: 'binding.rows.fields.주소' },
        { target: 'tickets.notify', path: 'binding.output.티켓번호' },
        { target: 'cases.open', path: 'binding.output.접수번호' },
      ],
    },
    {
      code: 'binding-write-no-side-effect',
      pass: (tools) => {
        httpBinding(tools, 'tickets.create').method = 'PUT';
      },
      fail: (tools) => {
        httpBinding(tools, 'tickets.create').method = 'GET';
        delete bindingOf(tools, 'tickets.create').params;
        const returnBinding = operationBinding(tools, 'orders.requestReturn');
        returnBinding.operation = 'order_get';
        returnBinding.params = { order_id: '$input.주문번호' };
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
        ordersGet.output!.품목코드 = { kind: 'string' };
        ordersGet.output!.본문 = { kind: 'string', optional: true };
        const ordersGetOutput = bindingOf(tools, 'orders.get').output!;
        ordersGetOutput.품목코드 = 'order.items[0].order_item_code';
        ordersGetOutput.본문 = '';
      },
      fail: (tools) => {
        bindingOf(tools, 'orders.get').output!.주문일 = 'order.created_date';
        // 행 필드와 항목 기준 소유자 경로는 rows.path 뒤에 이어 견준다.
        bindingOf(tools, 'orders.list').rows!.fields.주문번호 = 'order_no';
        bindingOf(tools, 'orders.list').owner = { path: 'buyer_id' };
        // 응답 필드 목록이 없는 operation(MakeShop 전부)
        const shop = tool(tools, 'shop.orderExists');
        shop.output = { 상태: { kind: 'string' } };
        bindingOf(tools, 'shop.orderExists').output = { 상태: 'order.status' };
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
        operationBinding(tools, 'orders.list').operation = 'order_list';
      },
      fail: (tools) => {
        const list = tool(tools, 'orders.list');
        list.access = 'public';
        delete list.owner;
        delete bindingOf(tools, 'orders.list').owner;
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

  CASES.push({
    code: 'binding-mcp-read-unverified',
    pass: () => {},
    fail: (tools) => {
      tool(tools, 'cases.open').type = 'read';
    },
    expected: [{ target: 'cases.open', path: 'binding.operation' }],
  });

  const askWorkflow = (type: 'create' | 'read'): ToolFixture => ({
    id: 'exchange.open',
    type,
    input: {},
    output: {},
    binding: { service: 'workflow', operation: '교환 접수' },
  });
  CASES.push({
    code: 'binding-workflow-read-unverified',
    pass: (tools) => {
      tools.push(askWorkflow('create'));
    },
    fail: (tools) => {
      tools.push(askWorkflow('read'));
    },
    expected: [{ target: 'exchange.open', path: 'binding.operation' }],
  });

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
        // 끼운 값(필드 이름)은 한국어일 수 있어서 빼고 본다.
        const sentence = Object.values(issue.params ?? {}).reduce<string>(
          (text, value) => text.replaceAll(String(value), ''),
          issue.message,
        );
        expect(sentence).not.toMatch(/[ㄱ-ㆎ가-힣]/);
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
        const shop = operationBinding(tools, 'shop.orderExists');
        shop.operation = 'get-order';
        shop.params!.order_id = '$input.주문번호';
        // MakeShop 메타데이터에 없는 필드라 unknown-field 도 함께 난다.
        shop.params!.filter = {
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
        operationParams(tools, 'orders.requestReturn').items = [
          { not_in_metadata: '$input.품목코드', quantity: 1 },
          { order_item_code: '$input.품목코드' },
        ];
      });
      expect(result.issues).toEqual([]);
    });
  });

  it('출력이 없는 웹훅은 응답 예시가 있어도 소유자 경로를 예시에서 찾지 않는다', () => {
    const result = check((tools) => {
      tool(tools, 'tickets.notify').output = {};
      const webhook = webhookBinding(tools, 'tickets.notify');
      delete webhook.output;
      webhook.owner = { path: 'member' };
    });
    expect(result.issues.map(({ code, path }) => ({ code, path }))).toEqual([
      { code: 'binding-owner-path-on-write', path: 'binding.owner' },
    ]);
  });

  describe('MCP', () => {
    const codesOf = (result: ProcedureBookCheckResult) =>
      result.issues.map(({ code, path }) => ({ code, path }));

    it('규격 사본이 틀리면 인자는 견주지 않고 값 식은 본다', () => {
      const result = check((tools) => {
        const mcp = mcpBinding(tools);
        mcp.inputSchema.type = 'array';
        mcp.params = { extra: '$bad', level: 7 };
      });
      expect(codesOf(result)).toEqual([
        { code: 'binding-mcp-schema', path: 'binding.inputSchema' },
        { code: 'binding-bad-expression', path: 'binding.params.extra' },
      ]);
    });

    it('틀린 값 식과 없는 입력은 종류 불일치로 다시 알리지 않는다', () => {
      const result = check((tools) => {
        const { params } = mcpBinding(tools);
        params.count = '$bad';
        params.level = '$input.없는입력';
      });
      expect(codesOf(result)).toEqual([
        { code: 'binding-unknown-input', path: 'binding.params.level' },
        { code: 'binding-bad-expression', path: 'binding.params.count' },
      ]);
    });

    it('응답에서 읽는 것이 없으면 응답 예시가 있어도 보지 않는다', () => {
      const result = check((tools) => {
        tool(tools, 'cases.open').output = {};
        const mcp = mcpBinding(tools);
        delete mcp.output;
        mcp.responseExample = '예시가 객체가 아니다';
      });
      expect(result.issues).toEqual([]);
    });

    it('조회 계약은 경고만 받고 사전 조회로 쓸 수 있다', () => {
      const result = check((tools) => {
        const lookup = addMcpTool(tools, 'cases.owner');
        Object.assign(tool(tools, 'cases.owner'), {
          type: 'read',
          input: { 접수번호: { kind: 'string' } },
        });
        lookup.params = { id: '$input.접수번호' };
        lookup.inputSchema = { type: 'object', required: ['id'] };
        lookup.responseExample = { case: { id: 'C-1', member: 'm1' } };
        lookup.owner = { path: 'case.member' };
        const open = tool(tools, 'cases.open');
        open.access = 'owner';
        open.owner = { class: '주문', via: 'member_id' };
        mcpBinding(tools).owner = {
          check: 'cases.owner',
          params: { 접수번호: '$input.제목' },
        };
      });
      expect(
        result.issues.map(({ code, target }) => ({ code, target })),
      ).toEqual([
        { code: 'binding-mcp-read-unverified', target: 'cases.owner' },
      ]);
      expect(result.ok).toBe(true);
    });
  });

  it('소유자 계약인 이메일 · 웹훅 바인딩에는 사전 조회가 있어야 한다', () => {
    const owned = (tools: ToolFixture[]) => {
      for (const id of ['notify.team', 'tickets.notify']) {
        tool(tools, id).access = 'owner';
        tool(tools, id).owner = { class: '주문', via: 'member_id' };
        tool(tools, id).input!.주문번호 = { kind: 'string' };
      }
    };
    expect(located(check(owned).issues, 'binding-owner-missing')).toEqual([
      expect.objectContaining({ target: 'notify.team', path: 'binding.owner' }),
      expect.objectContaining({
        target: 'tickets.notify',
        path: 'binding.owner',
      }),
    ]);
    const checked = check((tools) => {
      owned(tools);
      for (const id of ['notify.team', 'tickets.notify']) {
        bindingOf(tools, id).owner = {
          check: 'orders.get',
          params: { 주문번호: '$input.주문번호' },
        };
      }
    });
    expect(checked.issues).toEqual([]);
  });

  it('모르는 operation 이어도 값 식 · 출력 · 소유자 검사는 한다', () => {
    const result = check((tools) => {
      // 다른 계약이 사전 조회로 가리키지 않는 목록 조회를 바꾼다.
      const list = operationBinding(tools, 'orders.list');
      list.operation = 'order_fetch';
      list.params!.start_date = '$input.없는입력';
      delete list.owner;
      delete list.rows!.fields.주문번호;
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
      bindingOf(tools, 'shop.orderExists').output = { 상태: 'status' };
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
