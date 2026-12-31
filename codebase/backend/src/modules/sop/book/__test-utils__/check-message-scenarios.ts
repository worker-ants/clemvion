import type {
  BindingOperationInfo,
  BindingOperationLookup,
} from '../procedure-book-binding-operations';
import { checkProcedureBook } from '../procedure-book-check';
import type { ProcedureBookCheckIssue } from '../procedure-book-check-issues';
import { normalizeProcedureBookDefinition } from '../procedure-book-definition';
import type {
  ProcedureBookDefinition,
  ProcedureBookDefinitionInput,
} from '../procedure-book-definition.schema';

/**
 * 승인 검증의 설명 문장이 모두 한 번 이상 나오는 정의 묶음. `procedure-book-check-messages.spec.ts` 가 영문 표의
 * 문장이 실제 검사에서 나오는지와 끼우는 값이 맞는지 볼 때 쓴다. 영문 표에 문장을 더하면 그 문장이 나오는 정의를
 * 여기에 더한다. 시나리오를 바꾸면 `check-message-expected.ts` 의 같은 이름 배열도 함께 고친다.
 */

type BookInput = Omit<ProcedureBookDefinitionInput, 'formatVersion'>;
type ToolInput = NonNullable<BookInput['tools']>[number];
type ProcedureInput = NonNullable<BookInput['procedures']>[number];
type NeedInput = NonNullable<ProcedureInput['needs']>[string];

const OPERATIONS: Readonly<Record<string, BindingOperationInfo>> = {
  'cafe24:order_get': {
    fields: {
      order_id: { type: 'string', location: 'path' },
      items: { type: 'array', location: 'body' },
      pickup: { type: 'object', location: 'body' },
      reason: { type: 'string', location: 'body' },
    },
    requiredFields: ['shop_no'],
    constraints: [
      { kind: 'oneOf', fields: ['member_id', 'buyer_email'] },
      { kind: 'allOrNone', fields: ['start_date', 'end_date', 'reason'] },
    ],
    effect: 'read',
    responseFields: ['order'],
    restrictedApproval: true,
  },
  'cafe24:order_cancel': {
    fields: {},
    requiredFields: [],
    constraints: [],
    effect: 'write',
    responseFields: [],
    restrictedApproval: false,
  },
  'makeshop:post-order-cancel': {
    fields: {},
    requiredFields: [],
    constraints: [],
    effect: 'write',
    restrictedApproval: false,
  },
};

const operations: BindingOperationLookup = {
  describe: (service, operation) =>
    OPERATIONS[`${service}:${operation}`] ?? null,
};

const string = { kind: 'string' } as const;

/** 고객에게 묻는 필요한 값 */
const need = (
  acquire: NeedInput['acquire'],
  rest: Partial<NeedInput> = {},
): NeedInput => ({ type: string, acquire, ...rest });

const readTool = (id: string, rest: Partial<ToolInput> = {}): ToolInput => ({
  id,
  type: 'read',
  input: { orderNo: string },
  output: { status: string },
  ...rest,
});

const GUIDE_SEARCH: ToolInput = { id: 'kb', type: 'read', returns: 'guides' };

/** 정의 검사: ID · 클래스 · 인스턴스 · 간선 */
const ONTOLOGY: BookInput = {
  ontology: {
    classes: [
      { id: 'Order', identifier: 'orderNo', properties: ['orderNo', 'member'] },
      {
        id: 'Inquiry',
        parent: 'Missing',
        identifier: 'orderNo',
        owner: 'writer',
        verifyTool: 'gone.verify',
        properties: ['title'],
      },
      { id: 'A', parent: 'B', verifyTool: 'orders.cancel' },
      { id: 'B', parent: 'A', verifyTool: 'kb' },
      { id: 'NONE' },
    ],
    instances: [
      { id: 'Order', classId: 'Nope', label: '주문', guides: ['g.gone'] },
    ],
    edges: [{ from: 'gone.from', to: 'gone.to', name: 'undeclared' }],
  },
  procedures: [{ id: '취소', label: '취소', entry: true }],
  tools: [
    { ...readTool('orders.cancel'), type: 'delete' },
    GUIDE_SEARCH,
    readTool('t.noOwner', { access: 'owner' }),
    readTool('t.badClass', {
      access: 'owner',
      owner: { class: 'Nope', via: 'member' },
    }),
    readTool('t.badVia', {
      access: 'owner',
      owner: { class: 'Order', via: 'buyer' },
    }),
    readTool('t.noRoles', { access: 'role' }),
    readTool('t.sourceOnData', { source: 'knowledge_base' }),
    {
      ...GUIDE_SEARCH,
      id: 't.sourceRoles',
      source: 'knowledge_base',
      access: 'role',
    },
    readTool('t.rows', { output: { rows: string } }),
    readTool('t.noOutput', { output: {} }),
    readTool('t.unknownRole', { requiredRoles: ['admin', 'approver'] }),
  ],
  guides: [
    { id: 'g.long', title: '긴 글', body: '가'.repeat(3100) },
    { id: 'g.tag', title: '태그', body: '<history>' },
  ],
};

/** 정의 검사: 개념에서 절차로 가는 길 */
const CONCEPTS: BookInput = {
  ontology: {
    classes: [{ id: 'Topic', anchorable: true }],
    instances: [
      { id: 'toNonEntry', classId: 'Topic', label: '시작하지 않는 절차' },
      { id: 'untraversable', classId: 'Topic', label: '따라가지 않는 관계' },
      { id: 'lonely', classId: 'Topic', label: '이어지지 않은 개념' },
    ],
    relations: [{ name: 'leads', traversable: true }, { name: 'mentions' }],
    edges: [
      { from: 'toNonEntry', to: 'conceptOnly', name: 'leads' },
      { from: 'untraversable', to: 'start', name: 'mentions' },
    ],
  },
  procedures: [
    { id: 'start', label: '시작', entry: true },
    { id: 'conceptOnly', label: '개념만 가리킴' },
    { id: 'alone', label: '홀로 있음' },
  ],
};

/** 정의 검사: 절차 연결 · 조건식 */
const LINKS: BookInput = {
  procedures: [
    {
      id: 'dangling',
      label: '없는 대상',
      entry: true,
      extends: 'gone.parent',
      next: ['gone.next'],
      failure: { onBusiness: 'gone.fallback' },
      guides: { inject: ['g.gone'], search: {} },
    },
    {
      id: 'searchGone',
      label: '없는 검색 계약',
      entry: true,
      guides: { search: { toolId: 'gone.search' } },
    },
    {
      id: 'searchOther',
      label: '검색이 아닌 계약',
      entry: true,
      guides: { search: { toolId: 'orders.get' } },
    },
    { id: 'child', label: '상속 순환', entry: true, extends: 'parent' },
    { id: 'parent', label: '상속 순환', entry: true, extends: 'child' },
    { id: 'first', label: '연결 순환', entry: true, next: ['second'] },
    { id: 'second', label: '연결 순환', next: ['first'] },
    {
      id: 'conditions',
      label: '조건식',
      entry: true,
      unavailable: '조건이 맞지 않습니다',
      condition: {
        and: [
          {},
          { and: [], or: [] },
          { regex: ['a'] },
          { daysSince: ['a', 'b'] },
          { hasSource: ['a', 'guess'] },
        ],
      },
      terminal: { regex: ['a'] },
      escalateTo: {
        level: 'confirm',
        when: { regex: ['a'] },
        reason: '조건식 확인',
      },
    },
    {
      id: 'terminalWins',
      label: '종료 조건',
      entry: true,
      needs: { orderNo: need(['extract']) },
      terminal: { has: 'orderNo' },
      next: ['afterTerminal'],
    },
    { id: 'afterTerminal', label: '종료 조건 뒤' },
    {
      id: 'terminalNeverFilled',
      label: '채울 곳 없는 종료 조건',
      entry: true,
      terminal: { has: 'searchResult' },
    },
    {
      id: 'noReason',
      label: '불가 사유 없음',
      entry: true,
      condition: { '==': [{ var: 'collected.grade' }, 'vip'] },
    },
  ],
  tools: [readTool('orders.get')],
};

/** 정의 검사: 실행 · 자동화 수준 */
const ACTIONS: BookInput = {
  procedures: [
    {
      id: 'actionGone',
      label: '없는 실행 계약',
      entry: true,
      automation: 'approve',
      escalateTo: {
        level: 'confirm',
        when: { '>': [{ var: 'amount' }, 10000] },
        reason: '금액 확인',
      },
      action: { toolId: 'gone.action', type: 'read' },
    },
    {
      id: 'mutating',
      label: '상태를 바꾸는 실행',
      entry: true,
      failure: { retries: 1 },
      action: {
        toolId: 'orders.get',
        type: 'update',
        params: { orderId: '주문' },
        outcomeCheck: {
          toolId: 'orders.cancel',
          succeeded: { regex: ['a'] },
        },
      },
    },
    {
      id: 'reading',
      label: '읽기 실행',
      entry: true,
      action: {
        toolId: 'kb',
        type: 'read',
        idempotencyKey: ['receiptNo'],
        outcomeCheck: {
          toolId: 'gone.outcome',
          succeeded: { '==': [1, 1] },
        },
      },
    },
  ],
  tools: [
    readTool('orders.get'),
    { ...readTool('orders.cancel'), type: 'delete' },
    GUIDE_SEARCH,
  ],
};

/** 정의 검사: 필요한 값. `heir` 는 `needs` 의 값을 상속받아 상속 문장을 낸다. */
const NEEDS: BookInput = {
  procedures: [
    {
      id: 'needs',
      label: '필요한 값',
      entry: true,
      needs: {
        conversation: need(['extract']),
        noValues: need(['extract'], { type: { kind: 'enum' } }),
        grade: need(['extract'], {
          type: {
            kind: 'enum',
            values: ['A', 'B', 'C'],
            labels: { X: '없음', Y: '기타', A: 'B', C: 'A' },
          },
        }),
        strict: need(['extract', 'classify', 'compose', 'default'], {
          grounding: 'strict',
        }),
        lookup: need([
          { api: 'gone.lookup' },
          { api: 'orders.cancel', params: { orderNo: 'unknownValue' } },
          { api: 'orders.list', select: true },
        ]),
        listed: need([
          'extract',
          { api: 'orders.list', select: true, pick: 'code' },
          'ask',
        ]),
        asked: need([{ api: 'orders.list', path: 'code' }, 'ask']),
        listedAndRead: need([
          { api: 'orders.list', select: true, pick: 'code' },
          { api: 'orders.list', path: 'code' },
          'ask',
        ]),
        emptyDefault: need(['default'], { default: '' }),
        numberDefault: need(['default'], {
          type: { kind: 'number' },
          default: '1e3',
        }),
        enumDefault: need(['default'], {
          type: { kind: 'enum', values: ['A'] },
          default: 'B',
        }),
        unfillable: need(['ask']),
        memo: need(['compose'], {
          compose: { from: ['conversation', 'unknownSource'] },
        }),
      },
    },
    { id: 'heir', label: '상속', entry: true, extends: 'needs' },
  ],
  tools: [
    { ...readTool('orders.cancel'), type: 'delete' },
    readTool('orders.list', {
      output: { code: { kind: 'string', internal: true } },
      rows: { code: { kind: 'string', internal: true } },
    }),
  ],
};

/** 바인딩 검사 */
const BINDINGS: BookInput = {
  tools: [
    readTool('b.missing'),
    {
      ...GUIDE_SEARCH,
      binding: { service: 'cafe24', operation: 'order_cancel' },
    },
    readTool('b.unknownOperation', {
      output: {},
      binding: { service: 'cafe24', operation: 'order_fetch' },
    }),
    readTool('b.inputs', {
      input: { orderNo: { kind: 'string', optional: true } },
      binding: {
        service: 'cafe24',
        operation: 'order_get',
        params: {
          order_id: '$input.orderNo',
          items: '$input.itemCode',
          pickup: '$order',
          reason: ['$$x'],
          embed: '$$items',
        },
        output: { state: 'order.state' },
        rows: { path: 'orders', fields: {} },
      },
    }),
    readTool('b.unmappedPath', {
      output: {},
      binding: { service: 'cafe24', operation: 'order_get' },
    }),
    readTool('b.sideEffect', {
      output: {},
      binding: { service: 'cafe24', operation: 'order_cancel' },
    }),
    {
      ...readTool('b.noSideEffect', { output: {} }),
      type: 'update',
      binding: {
        service: 'cafe24',
        operation: 'order_get',
        params: { order_id: '$input.orderNo' },
      },
    },
    readTool('b.rows', {
      rows: { code: string },
      binding: {
        service: 'http',
        method: 'GET',
        path: '/orders',
        responseExample: { list: [{ no: 1 }], total: 1 },
        output: { status: 'state' },
        rows: { path: 'list', fields: { number: 'name' } },
      },
    }),
    readTool('b.noExample', {
      output: {},
      binding: { service: 'http', method: 'GET', path: '/orders' },
    }),
    readTool('b.listMissing', {
      output: {},
      rows: {},
      binding: {
        service: 'http',
        method: 'GET',
        path: '/orders',
        responseExample: { total: 1 },
        rows: { path: 'total', fields: {} },
      },
    }),
    readTool('b.bodyNotList', {
      output: {},
      rows: {},
      binding: {
        service: 'http',
        method: 'GET',
        path: '/orders',
        responseExample: { total: 1 },
        rows: { path: '', fields: {} },
      },
    }),
    readTool('b.httpPath', {
      output: {},
      binding: {
        service: 'http',
        method: 'HEAD',
        path: 'https://example.com/{orderId}/../items?lang=ko',
        params: { path: { orderNo: '$input.orderNo' }, body: { q: '$$x' } },
        responseExample: null,
      },
    }),
    readTool('b.httpHost', {
      output: {},
      binding: {
        service: 'http',
        method: 'GET',
        path: '//example.com/orders',
        responseExample: null,
      },
    }),
    readTool('o.missing', {
      access: 'owner',
      output: {},
      binding: {
        service: 'http',
        method: 'GET',
        path: '/orders',
        responseExample: null,
      },
    }),
    {
      ...readTool('o.pathOnWrite', { output: {} }),
      type: 'update',
      binding: {
        service: 'http',
        method: 'POST',
        path: '/orders',
        responseExample: { member: 'm1' },
        owner: { path: 'member' },
      },
    },
    readTool('o.checkGone', {
      output: {},
      binding: {
        service: 'http',
        method: 'GET',
        path: '/orders',
        responseExample: null,
        owner: { check: 'gone.check' },
      },
    }),
    readTool('o.checkSelf', {
      output: {},
      binding: {
        service: 'http',
        method: 'GET',
        path: '/orders',
        responseExample: null,
        owner: { check: 'o.checkSelf' },
      },
    }),
    {
      ...readTool('o.checkNested', { output: {} }),
      type: 'update',
      binding: {
        service: 'http',
        method: 'POST',
        path: '/orders',
        responseExample: null,
        owner: { check: 'o.checkNested2', params: { orderNo: '$$1' } },
      },
    },
    {
      ...readTool('o.checkNested2', { output: {} }),
      type: 'update',
      binding: {
        service: 'http',
        method: 'POST',
        path: '/orders',
        responseExample: null,
        owner: { check: 'b.noExample', params: { itemCode: '$$1' } },
      },
    },
    {
      ...readTool('m.limits', { access: 'owner', output: { status: string } }),
      type: 'update',
      binding: {
        service: 'makeshop',
        operation: 'post-order-cancel',
        params: { member: '$principal.userId' },
        output: { status: 'order.status' },
        owner: { path: 'member' },
      },
    },
    {
      ...readTool('e.recipients', {
        input: {
          count: { kind: 'number' },
          title: { ...string, optional: true },
        },
      }),
      type: 'create',
      binding: {
        service: 'email',
        params: {
          to: ['CS <cs@shop.example>', 1, '$principal.userId', '$input.count'],
          subject: '$input.title',
          text: '$$x',
        },
        output: { status: 'accepted[0].status' },
      },
    },
    {
      ...readTool('p.arguments', {
        input: { title: { ...string, optional: true } },
        output: {},
      }),
      type: 'create',
      binding: {
        service: 'mcp',
        operation: 'open_case',
        params: { title: '$input.title', count: '$$many', level: 'low' },
        inputSchema: {
          type: 'object',
          required: ['title'],
          properties: {
            title: { type: 'string' },
            count: { type: ['integer', 'null'] },
            level: { type: 'string', enum: ['normal', 'urgent'] },
          },
        },
      },
    },
    ...(
      [
        ['p.noSchema', undefined],
        ['p.listSchema', { type: 'array' }],
        ['p.largeSchema', { type: 'object', description: 'x'.repeat(32_768) }],
      ] as const
    ).map(([id, inputSchema]) =>
      readTool(id, {
        output: {},
        binding: { service: 'mcp', operation: 'find_case', inputSchema },
      }),
    ),
    readTool('p.workflow', {
      output: {},
      binding: { service: 'workflow', operation: '재고 확인' },
    }),
  ],
};

function normalized(book: BookInput): ProcedureBookDefinition {
  const result = normalizeProcedureBookDefinition({
    formatVersion: 1,
    ...book,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.definition;
}

/**
 * `path` 와 `check` 가 모두 없는 소유자 확인. 정의 형식이 막아서 정규화한 정의에는 없다. 형식 검증을 거치지 않은 정의가
 * 들어왔을 때의 문장(`binding-owner-path-on-write` 의 `no-check`)을 보려고 정규화한 뒤에 지운다.
 */
function withEmptyOwner(): ProcedureBookDefinition {
  const definition = normalized({
    tools: [
      {
        ...readTool('o.empty', { access: 'owner', output: {} }),
        type: 'update',
        binding: {
          service: 'http',
          method: 'POST',
          path: '/orders',
          responseExample: null,
          owner: { check: 'o.empty' },
        },
      },
    ],
  });
  delete definition.tools[0].binding?.owner?.check;
  return definition;
}

/** 정의 묶음을 모두 검사한 발견. 정의를 적은 순서로 잇는다. */
export function checkMessageScenarios(): ProcedureBookCheckIssue[] {
  return [
    ...[ONTOLOGY, CONCEPTS, LINKS, ACTIONS, NEEDS, BINDINGS].map(normalized),
    withEmptyOwner(),
  ].flatMap(
    (definition) => checkProcedureBook(definition, { operations }).issues,
  );
}
