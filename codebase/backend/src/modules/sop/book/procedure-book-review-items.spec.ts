import { CAFE24_CS_STANDARD_DEFINITION } from '../templates/cafe24-cs-standard';
import {
  classifies,
  type DefinitionText,
  definitionTexts,
  reviewTablePaths,
} from './__test-utils__/schema-field-paths';
import { INPUT_EXPRESSION_PREFIX } from './procedure-book-check-binding-context';
import { PRINCIPAL_USER_ID_PARAM } from './procedure-book-check-context';
import {
  composeSourceValueName,
  procedureBookConditionFields,
} from './procedure-book-condition';
import { normalizeProcedureBookDefinition } from './procedure-book-definition';
import {
  type ProcedureBookDefinition,
  type ProcedureBookDefinitionInput,
  procedureBookDefinitionSchema,
} from './procedure-book-definition.schema';
import {
  PROCEDURE_BOOK_REVIEW_FIELDS,
  type ReviewFieldRule,
} from './procedure-book-review-fields';
import {
  collectReviewItems,
  type ReviewItem,
} from './procedure-book-review-items';

type BookInput = Omit<ProcedureBookDefinitionInput, 'formatVersion'>;
type ProcedureInput = NonNullable<BookInput['procedures']>[number];
type ToolInput = NonNullable<BookInput['tools']>[number];
type NeedInput = NonNullable<ProcedureInput['needs']>[string];

function normalize(book: object): ProcedureBookDefinition {
  const result = normalizeProcedureBookDefinition({
    formatVersion: 1,
    ...book,
  });
  if (!result.ok) throw new Error(JSON.stringify(result.errors));
  return result.definition;
}

const collect = (book: object): ReviewItem[] =>
  collectReviewItems(normalize(book));

/** `[종류, 자리, 값]` 으로 줄인 항목 */
type Row = [string, string, string];
const rows = (items: readonly ReviewItem[]): Row[] =>
  items.map(({ kind, path, value }) => [kind, path, value]);

const ofProcedure = (procedure: Partial<ProcedureInput>): Row[] =>
  rows(collect({ procedures: [{ id: 'p', label: '', ...procedure }] }));
const ofTool = (tool: Partial<ToolInput>): Row[] =>
  rows(collect({ tools: [{ id: 't', type: 'read', ...tool }] }));
const ofBinding = (
  binding: NonNullable<ToolInput['binding']>,
  input: ToolInput['input'] = { 번호: { kind: 'string' } },
): Row[] =>
  ofTool({ input, binding }).filter(([, path]) => path.startsWith('binding.'));

/**
 * 분류표의 「보여 준다」 항목이 모두 한 번 이상 값이 있는 정의. 다른 요소를 가리키는 이름은 모두 이 정의 안에 대상이 있다. 숨기면
 * 안 되는 이름은 한 자리에만 적었다.
 */
const FULL: BookInput = {
  ontology: {
    classes: [
      {
        id: '주문',
        label: '주문 분류',
        parent: '회원',
        verifyTool: 'orders.http',
        properties: ['주문번호', '주문일'],
      },
      { id: '회원', label: '', identifier: '회원번호', owner: '보호자ID' },
    ],
    instances: [
      {
        id: 'inq.cancel',
        classId: '주문',
        label: '취소',
        description: '취소해 달라는 요청',
        guides: ['kb'],
      },
    ],
    relations: [{ name: 'answered-by', description: '문의를 처리하는 절차' }],
    edges: [{ from: 'inq.cancel', to: 'cancel', name: 'answered-by' }],
  },
  procedures: [
    { id: 'base', label: '' },
    { id: 'refund', label: '' },
    {
      id: 'cancel',
      label: '주문 취소',
      extends: 'base',
      semanticCondition: '취소해 달라는 요청',
      condition: { in: [{ var: 'collected.상태' }, ['F', 'W']] },
      unavailable: '배송이 시작되면 취소할 수 없습니다',
      needs: {
        상태: {
          type: {
            kind: 'enum',
            values: ['F', 'W'],
            labels: { F: '배송 전', W: '배송 보류' },
          },
          description: '배송 상태',
          default: 'F',
          acquire: [
            'extract',
            {
              api: 'orders.http',
              params: { 번호: '주문번호', 회원: '$principal.userId' },
              path: '상태',
              pick: '품목',
            },
          ],
          compose: { from: ['conversation', 'collected.금액'] },
        },
        금액: { type: { kind: 'number' } },
      },
      escalateTo: {
        level: 'approve',
        when: { '>': [{ var: '금액' }, 2000000] },
        reason: '담당자 승인이 필요합니다',
      },
      action: {
        toolId: 'orders.http',
        type: 'create',
        params: { 번호: '주문번호' },
        idempotencyKey: ['주문번호'],
        outcomeCheck: {
          toolId: 'orders.http',
          params: { 번호: '주문번호' },
          succeeded: { '==': [{ var: 'output.상태' }, '취소됨'] },
          outputs: { 확인번호: '상태' },
        },
      },
      outputs: { 접수번호: '상태' },
      failure: { onBusiness: 'refund' },
      terminal: { '==': [{ var: '접수번호' }, '끝'] },
      next: ['refund'],
      guides: { inject: ['kb'], search: { toolId: 'kb.search' } },
    },
  ],
  tools: [
    { id: 'kb.search', type: 'read' },
    {
      id: 'orders.http',
      type: 'read',
      description: '주문 조회',
      access: 'owner',
      owner: { class: '주문', via: '가입자ID' },
      requiredRoles: ['customer', 'vip'],
      input: {
        번호: { kind: 'enum', values: ['1', '2'] },
        회원: { kind: 'string' },
      },
      output: {
        상태: { kind: 'enum', values: ['F'], labels: { F: '배송 전' } },
      },
      rows: { 품목: { kind: 'enum', values: ['A'], labels: { A: '가방' } } },
      binding: {
        service: 'http',
        method: 'POST',
        path: '/internal/orders/{no}',
        params: {
          path: { no: 'fixed-no' },
          query: { team: 'cs-1', member: '$input.회원' },
          body: {
            note: '메모',
            nested: [
              { code: 7, orderNo: '$input.번호' },
              { note: '둘째', code: 8 },
            ],
          },
        },
        responseExample: { state: 'F', list: [{ item: 'A' }] },
        output: { 상태: 'state' },
        rows: { path: 'list', fields: { 품목: 'item' } },
        owner: { check: 'orders.cafe24', params: { 번호: 'http-check' } },
      },
    },
    ...(['cafe24', 'makeshop'] as const).map((service): ToolInput => ({
      id: `orders.${service}`,
      type: 'read',
      binding: {
        service,
        operation: 'order_get',
        params: { shop_no: 1, request: { items: ['P1'] } },
        owner: { check: 'orders.http', params: { 번호: `${service}-check` } },
      },
    })),
    {
      id: 'mail',
      type: 'create',
      binding: {
        service: 'email',
        params: { to: ['cs@shop.example'], subject: '제목', text: '본문' },
        owner: { check: 'orders.http', params: { 번호: 'email-check' } },
      },
    },
    {
      id: 'hook',
      type: 'create',
      binding: {
        service: 'webhook',
        params: { body: { event: 'ticket.created', data: { shift: '야간' } } },
        responseExample: { id: 'T-1' },
        owner: { check: 'orders.http', params: { 번호: 'webhook-check' } },
      },
    },
    {
      id: 'ticket',
      type: 'read',
      binding: {
        service: 'mcp',
        operation: 'get_ticket',
        params: { project: 'CS' },
        inputSchema: { type: 'object' },
        responseExample: 'T-1',
        owner: { check: 'orders.http', params: { 번호: 'mcp-check' } },
      },
    },
    {
      id: 'exchange',
      type: 'create',
      binding: {
        service: 'workflow',
        operation: '교환 접수',
        params: { branch: 'cs-2' },
        responseExample: { ticket: 'T-2' },
        owner: { check: 'orders.http', params: { 번호: 'workflow-check' } },
      },
    },
  ],
  guides: [
    {
      id: 'kb',
      title: '안내',
      body: '첫 줄\n둘째 줄',
      acl: { roles: ['vip'] },
    },
  ],
};

/**
 * 바인딩 종류마다 응답을 읽는 자리(출력 · 행 · 소유자 경로)를 모두 적은 정의. 소유자 경로와 사전 조회는 함께 적지 못해
 * {@link FULL} 과 나눴다.
 */
const EXAMPLE = {
  responseExample: { state: 'F', list: [{ item: 'A', who: 'u1' }] },
};
const READS = {
  tools: [
    { service: 'cafe24', operation: 'order_get' },
    { service: 'makeshop', operation: 'order_get' },
    { service: 'http', method: 'GET', path: '/orders', ...EXAMPLE },
    { service: 'email', params: { to: ['a'], subject: 'b', text: 'c' } },
    { service: 'webhook', params: { body: {} }, ...EXAMPLE },
    { service: 'mcp', operation: 'list_orders', ...EXAMPLE },
    { service: 'workflow', operation: '주문 조회', ...EXAMPLE },
  ].map((binding) => ({
    id: `read.${binding.service}`,
    type: 'read',
    output: { 상태: { kind: 'string' } },
    rows: { 품목: { kind: 'string' } },
    binding: {
      ...binding,
      output: { 상태: 'state' },
      rows: { path: 'list', fields: { 품목: 'item' } },
      owner: { path: 'who' },
    },
  })),
};

/** 조건과 작성 재료가 정의에 없는 값을 가리키는 정의. 승인할 때 경고만 하므로 게시할 수 있다. */
const UNKNOWN_NAMES = {
  procedures: [
    {
      id: 'p',
      label: '이름',
      condition: { and: [{ var: '담당팀' }, { has: 'collected.창구' }] },
      needs: {
        본문: {
          type: { kind: 'string' },
          compose: { from: ['collected.내선'] },
        },
      },
      escalateTo: {
        level: 'approve',
        when: { missing: ['지점'] },
        reason: '확인',
      },
    },
  ],
};

/** 스키마의 필드를 분류한 표의 항목 */
function ruleOf(field: string): ReviewFieldRule {
  const entry = reviewTablePaths(PROCEDURE_BOOK_REVIEW_FIELDS).find(
    ({ path }) => classifies(path, field),
  );
  if (!entry) throw new Error(`표에 없는 필드다: ${field}`);
  return entry.rule;
}

type ShowRule = Extract<ReviewFieldRule, { type: 'show' }>;

/** 항목의 값에 글이 통째로 있는가. 일부만 같으면 아니다. `번호` 는 `주문번호` 안에서 보이지 않는다. */
function shows(
  value: string,
  form: ShowRule['form'],
  { text, key }: DefinitionText,
): boolean {
  switch (form) {
    case 'json':
      return value.includes(JSON.stringify(text));
    case 'text':
      return value === text;
    case 'labels':
      return `, ${value}, `.includes(key ? `, ${text}: ` : `: ${text}, `);
    default:
      return `, ${value}, `.includes(`, ${text}, `);
  }
}

/**
 * 글이 다른 자리를 가리키는 이름이나 경로이면 그 이름. 형식이나 서비스가 정한 말이면 빈 목록이고, 사람이 여기에 처음 적은 글이면
 * null 이다.
 */
function namesPointedBy(
  { field, text, key, open }: DefinitionText,
  rule: ReviewFieldRule,
): string[] | null {
  if (rule.type === 'show') {
    switch (rule.form) {
      case 'constants': {
        if (key) return []; // 연산자
        const name = withoutPrefix(text);
        const read = procedureBookConditionFields(open);
        return read.has(text) || read.has(name) ? [name] : null;
      }
      case 'fixed':
      case 'keyed':
        if (key) return rule.kind === 'shop' ? [] : null;
        if (text === PRINCIPAL_USER_ID_PARAM) return [];
        return text.startsWith(INPUT_EXPRESSION_PREFIX)
          ? [text.slice(INPUT_EXPRESSION_PREFIX.length)]
          : null;
      case 'unknown': {
        const name = composeSourceValueName(text);
        return name === null ? [] : [name];
      }
      default:
        return null;
    }
  }
  switch (rule.reason) {
    case 'setting':
    case 'service':
      return [];
    case 'reference': {
      if (text === PRINCIPAL_USER_ID_PARAM) return [];
      const name = composeSourceValueName(text);
      return name === null ? [] : [name];
    }
    case 'path': {
      // 첫 이름 뒤는 그 안의 자리다. 빈 경로는 전체를 가리킨다. 계약 출력의 `rows` 는 행 목록을 담는 정해진 이름이다.
      const steps = text.split(/[.[\]]+/).filter((step) => step !== '');
      const isRows = !isResponsePath(field) && steps[0] === 'rows';
      return steps.slice(0, isRows ? 0 : 1);
    }
  }
}

/** 바인딩이 응답에서 읽는 경로인가. 이런 경로는 보여 준 응답 예시 안의 키를 가리킨다. */
const isResponsePath = (field: string): boolean => field.includes('.binding<');

/** 정의에 없는 이름을 읽는 접두어까지 붙여 보여 주므로 접두어를 뗀 이름도 보인 것으로 본다 */
const withoutPrefix = (name: string): string =>
  name.replace(/^(?:collected|output)\./, '');

/** 확인하는 사람에게 이름으로 보이는 글: 요소 ID, 항목의 값, 쉼표로 이은 값의 한 칸, HTTP 경로의 자리표시자 */
function visibleNames(items: readonly ReviewItem[]): Set<string> {
  return new Set(
    items.flatMap(({ element, path, value }) => [
      element.id,
      value,
      ...value.split(', ').flatMap((part) => [part, withoutPrefix(part)]),
      ...(path === 'binding.path'
        ? [...value.matchAll(/\{([^{}]+)\}/g)].map(([, name]) => name)
        : []),
    ]),
  );
}

/** 보여 준 응답 예시에 있는 모든 키 */
function exampleKeys(items: readonly ReviewItem[]): Set<string> {
  const keys = new Set<string>();
  for (const { path, value } of items) {
    if (path !== 'binding.responseExample') continue;
    JSON.parse(value, (key: string, item: unknown) => {
      keys.add(key);
      return item;
    });
  }
  return keys;
}

/**
 * 정의에 적었지만 확인하는 사람이 보지 못하는 글. 사람이 처음 적은 글은 그 요소의 항목에 있어야 하고, 다른 자리를 가리키는 이름은
 * 그 자리에서 통째로 보여야 한다. 분류표에서 무엇을 숨겼는지가 아니라 숨긴 글이 정말 보이는지 본다.
 */
function unseenTexts(definition: ProcedureBookDefinition): string[] {
  const items = collectReviewItems(definition);
  const names = visibleNames(items);
  const { ontology, procedures, tools, guides } = definition;
  const itemsAt = new Map<string, ReviewItem[]>();
  const group = (
    list: string,
    type: ReviewItem['element']['type'],
    ids: readonly string[],
  ): void =>
    ids.forEach((id, index) =>
      itemsAt.set(
        `${list}[${index}]`,
        items.filter(
          ({ element }) => element.type === type && element.id === id,
        ),
      ),
    );
  const idsOf = (members: readonly { id: string }[]): string[] =>
    members.map(({ id }) => id);
  group('ontology.classes', 'class', idsOf(ontology.classes));
  group('ontology.instances', 'instance', idsOf(ontology.instances));
  group(
    'ontology.relations',
    'relation',
    ontology.relations.map(({ name }) => name),
  );
  group('procedures', 'procedure', idsOf(procedures));
  group('tools', 'tool', idsOf(tools));
  group('guides', 'guide', idsOf(guides));

  const isSeen = (written: DefinitionText): boolean => {
    const { field, owner, text } = written;
    const rule = ruleOf(field);
    const own = itemsAt.get(owner) ?? [];
    const pointed = namesPointedBy(written, rule);
    if (pointed !== null) {
      const inExample =
        rule.type === 'hide' && rule.reason === 'path' && isResponsePath(field);
      const seen = inExample ? exampleKeys(own) : names;
      return pointed.every((name) => seen.has(name));
    }
    if (rule.type === 'hide') return false;
    if (rule.form === 'id') return own.some((item) => item.element.id === text);
    return own.some(
      (item) =>
        item.kind === rule.kind && shows(item.value, rule.form, written),
    );
  };
  return definitionTexts(procedureBookDefinitionSchema, definition)
    .filter((written) => written.text !== '' && !isSeen(written))
    .map(({ field, text }) => `${field}: ${text}`);
}

describe('collectReviewItems', () => {
  it('빈 정의에는 확인할 자리가 없다', () => {
    expect(collect({})).toEqual([]);
  });

  it('요소의 종류와 ID, 정의에 적힌 순서로 모든 자리를 모은다', () => {
    const items = collect(FULL).map(
      ({ kind, element, path, value }) =>
        `${kind} | ${element.type} ${element.id} | ${path} | ${value}`,
    );
    expect(items).toEqual([
      'ontology | class 주문 | label | 주문 분류',
      'ontology | class 주문 | properties | 주문번호, 주문일',
      'ontology | class 회원 | identifier | 회원번호',
      'ontology | class 회원 | owner | 보호자ID',
      'ontology | instance inq.cancel | label | 취소',
      'ontology | instance inq.cancel | description | 취소해 달라는 요청',
      'ontology | relation answered-by | name | answered-by',
      'ontology | relation answered-by | description | 문의를 처리하는 절차',
      'procedure | procedure base |  | base',
      'procedure | procedure refund |  | refund',
      'procedure | procedure cancel | label | 주문 취소',
      'procedure | procedure cancel | semanticCondition | 취소해 달라는 요청',
      'condition | procedure cancel | condition | F, W',
      'customer_message | procedure cancel | unavailable | 배송이 시작되면 취소할 수 없습니다',
      'procedure | procedure cancel | needs.상태 | 상태',
      'procedure | procedure cancel | needs.상태.type.values | F, W',
      'procedure | procedure cancel | needs.상태.type.labels | F: 배송 전, W: 배송 보류',
      'procedure | procedure cancel | needs.상태.description | 배송 상태',
      'procedure | procedure cancel | needs.상태.default | F',
      'procedure | procedure cancel | needs.금액 | 금액',
      'condition | procedure cancel | escalateTo.when | 2000000',
      'customer_message | procedure cancel | escalateTo.reason | 담당자 승인이 필요합니다',
      'condition | procedure cancel | action.outcomeCheck.succeeded | 취소됨',
      'procedure | procedure cancel | action.outcomeCheck.outputs.확인번호 | 확인번호',
      'procedure | procedure cancel | outputs.접수번호 | 접수번호',
      'condition | procedure cancel | terminal | 끝',
      'tool | tool kb.search |  | kb.search',
      'tool | tool orders.http | description | 주문 조회',
      'tool | tool orders.http | owner.via | 가입자ID',
      'tool | tool orders.http | requiredRoles | customer, vip',
      'tool | tool orders.http | input.번호 | 번호',
      'tool | tool orders.http | input.번호.values | 1, 2',
      'tool | tool orders.http | input.회원 | 회원',
      'tool | tool orders.http | output.상태 | 상태',
      'tool | tool orders.http | output.상태.values | F',
      'tool | tool orders.http | output.상태.labels | F: 배송 전',
      'tool | tool orders.http | rows.품목 | 품목',
      'tool | tool orders.http | rows.품목.values | A',
      'tool | tool orders.http | rows.품목.labels | A: 가방',
      'http | tool orders.http | binding.path | /internal/orders/{no}',
      'http | tool orders.http | binding.params.path.no | fixed-no',
      'http | tool orders.http | binding.params.query | team, member',
      'http | tool orders.http | binding.params.query.team | cs-1',
      'http | tool orders.http | binding.params.body | note, nested, code, orderNo',
      'http | tool orders.http | binding.params.body.note | 메모',
      'http | tool orders.http | binding.params.body.nested[0].code | 7',
      'http | tool orders.http | binding.params.body.nested[1].note | 둘째',
      'http | tool orders.http | binding.params.body.nested[1].code | 8',
      'http | tool orders.http | binding.responseExample | {"state":"F","list":[{"item":"A"}]}',
      'http | tool orders.http | binding.owner.params.번호 | http-check',
      'shop | tool orders.cafe24 | binding.params.shop_no | 1',
      'shop | tool orders.cafe24 | binding.params.request.items[0] | P1',
      'shop | tool orders.cafe24 | binding.owner.params.번호 | cafe24-check',
      'shop | tool orders.makeshop | binding.params.shop_no | 1',
      'shop | tool orders.makeshop | binding.params.request.items[0] | P1',
      'shop | tool orders.makeshop | binding.owner.params.번호 | makeshop-check',
      'email | tool mail | binding.params.to[0] | cs@shop.example',
      'email | tool mail | binding.params.subject | 제목',
      'email | tool mail | binding.params.text | 본문',
      'email | tool mail | binding.owner.params.번호 | email-check',
      'webhook | tool hook | binding.params.body | event, data, shift',
      'webhook | tool hook | binding.params.body.event | ticket.created',
      'webhook | tool hook | binding.params.body.data.shift | 야간',
      'webhook | tool hook | binding.responseExample | {"id":"T-1"}',
      'webhook | tool hook | binding.owner.params.번호 | webhook-check',
      'mcp | tool ticket | binding.operation | get_ticket',
      'mcp | tool ticket | binding.params | project',
      'mcp | tool ticket | binding.params.project | CS',
      'mcp | tool ticket | binding.inputSchema | {"type":"object"}',
      'mcp | tool ticket | binding.responseExample | "T-1"',
      'mcp | tool ticket | binding.owner.params.번호 | mcp-check',
      'workflow | tool exchange | binding.operation | 교환 접수',
      'workflow | tool exchange | binding.params | branch',
      'workflow | tool exchange | binding.params.branch | cs-2',
      'workflow | tool exchange | binding.responseExample | {"ticket":"T-2"}',
      'workflow | tool exchange | binding.owner.params.번호 | workflow-check',
      'guide | guide kb | title | 안내',
      'guide | guide kb | body | 첫 줄\n둘째 줄',
      'guide | guide kb | acl.roles | vip',
    ]);
  });

  it('두 정의에 보여 주는 자리와 가리키는 이름이 모두 있다', () => {
    const used = [FULL, READS].flatMap((book) =>
      definitionTexts(procedureBookDefinitionSchema, normalize(book))
        .filter(({ text }) => text !== '')
        .map(({ field }) => field),
    );
    const unused = reviewTablePaths(PROCEDURE_BOOK_REVIEW_FIELDS)
      .filter(
        ({ path, rule }) =>
          (rule.type === 'show' ||
            rule.reason === 'reference' ||
            rule.reason === 'path') &&
          !used.some((field) => classifies(path, field)),
      )
      .map(({ path }) => path);
    expect(unused).toEqual([]);
  });

  describe('사람이 적은 글과 이름은 모두 어느 자리에서든 보인다', () => {
    it.each<[string, object]>([
      ['모든 필드를 쓴 정의', FULL],
      ['응답을 읽는 바인딩', READS],
      ['정의에 없는 값을 가리키는 정의', UNKNOWN_NAMES],
      ['기본 템플릿', CAFE24_CS_STANDARD_DEFINITION],
    ])('%s', (_name, book) => {
      expect(unseenTexts(normalize(book))).toEqual([]);
    });
  });

  describe('기본 템플릿', () => {
    const items = collect(CAFE24_CS_STANDARD_DEFINITION);

    it('종류마다 건수가 맞다', () => {
      const counts: Record<string, number> = {};
      for (const { kind } of items) counts[kind] = (counts[kind] ?? 0) + 1;
      expect(counts).toEqual({
        guide: 14,
        customer_message: 4,
        procedure: 86,
        condition: 4,
        ontology: 26,
        tool: 78,
        shop: 1,
      });
    });

    it.each<ReviewItem>([
      {
        kind: 'condition',
        element: { type: 'procedure', id: 'model.order.cancel' },
        path: 'condition',
        value: 'F, W, X',
      },
      {
        kind: 'condition',
        element: { type: 'procedure', id: 'model.return.create' },
        path: 'escalateTo.when',
        value: '2000000',
      },
      {
        kind: 'customer_message',
        element: { type: 'procedure', id: 'model.return.create' },
        path: 'escalateTo.reason',
        value: '결제 금액이 200만 원을 넘어 담당자 승인이 필요합니다',
      },
      {
        kind: 'procedure',
        element: { type: 'procedure', id: 'model.order.cancel' },
        path: 'needs.취소사유구분.type.labels',
        value: 'A: 고객 변심, B: 배송 지연, G: 서비스 불만족, I: 기타',
      },
      {
        kind: 'shop',
        element: { type: 'tool', id: 'orders.listByCustomer' },
        path: 'binding.params.shop_no',
        value: '1',
      },
      {
        kind: 'guide',
        element: { type: 'guide', id: 'kb.delivery' },
        path: 'title',
        value: '배송 안내',
      },
    ])('$element.id 의 $path 를 보여 준다', (item) => {
      expect(items).toContainEqual(item);
    });
  });

  describe('다른 글이 없는 요소', () => {
    it('ID 를 값으로 하는 항목 하나로 보여 준다', () => {
      expect(
        collect({
          ontology: {
            classes: [{ id: '사내분류' }],
            instances: [{ id: 'i', classId: '사내분류', label: '' }],
          },
          procedures: [{ id: 'p', label: '' }],
          tools: [{ id: 't', type: 'read' }],
          guides: [{ id: 'g', title: '', body: '' }],
        }),
      ).toEqual<ReviewItem[]>([
        {
          kind: 'ontology',
          element: { type: 'class', id: '사내분류' },
          path: '',
          value: '사내분류',
        },
        {
          kind: 'ontology',
          element: { type: 'instance', id: 'i' },
          path: '',
          value: 'i',
        },
        {
          kind: 'procedure',
          element: { type: 'procedure', id: 'p' },
          path: '',
          value: 'p',
        },
        {
          kind: 'tool',
          element: { type: 'tool', id: 't' },
          path: '',
          value: 't',
        },
        {
          kind: 'guide',
          element: { type: 'guide', id: 'g' },
          path: '',
          value: 'g',
        },
      ]);
    });

    it('참조만 있는 요소도 ID 를 보여 준다', () => {
      expect(
        ofTool({
          binding: {
            service: 'cafe24',
            operation: 'order_get',
            params: { member_id: '$principal.userId' },
          },
        }),
      ).toEqual([['tool', '', 't']]);
    });

    it('다른 글이 하나라도 있으면 ID 항목을 더하지 않는다', () => {
      expect(ofTool({ description: '조회' })).toEqual([
        ['tool', 'description', '조회'],
      ]);
    });
  });

  describe('조건식', () => {
    const NEED: NeedInput = { type: { kind: 'string' } };
    const constantsOf = (condition: unknown): string[] =>
      ofProcedure({
        needs: { x: NEED, a: NEED, b: NEED, 주문일: NEED },
        condition: condition as ProcedureInput['condition'],
      }).flatMap(([kind, , value]) => (kind === 'condition' ? [value] : []));

    it.each<[string, unknown, string[]]>([
      ['상수가 없다', { '!!': { var: 'x' } }, []],
      [
        '숫자와 불리언',
        { and: [{ '>': [{ var: 'x' }, 3] }, true] },
        ['3, true'],
      ],
      ['값 목록', { in: [{ var: 'x' }, ['A', 'B']] }, ['A, B']],
      ['식 전체가 상수', '늘', ['늘']],
      ['null 과 빈 문자열', { or: [{ '==': [{ var: 'x' }, null] }, ''] }, []],
      ['var 의 기본값', { '==': [{ var: ['x', 'x'] }, 'y'] }, ['x, y']],
      ['목록이 아닌 인자', { '!': '끝' }, ['끝']],
      ['missing', { missing: ['a', 'b'] }, []],
      ['겹친 목록으로 적은 missing', { missing: [['a', 'b']] }, []],
      [
        'has 와 hasSource',
        { and: [{ has: 'a' }, { hasSource: ['a', 'user'] }] },
        [],
      ],
      ['출처 태그와 같은 상수', { '==': [{ var: 'x' }, 'user'] }, ['user']],
      ['이름과 같은 상수', { '==': [{ var: 'x' }, 'x'] }, ['x']],
      ['이름을 만드는 식 안의 상수', { var: { cat: ['a', 'b'] } }, ['a, b']],
      ['날짜 계산', { '<=': [{ daysSince: { var: '주문일' } }, 14] }, ['14']],
    ])('%s', (_name, condition, expected) => {
      expect(constantsOf(condition)).toEqual(expected);
    });

    it.each<[string, unknown, string[]]>([
      ['var', { '>': [{ var: '담당팀' }, 3] }, ['담당팀, 3']],
      [
        'collected 접두어',
        { '!!': { var: 'collected.담당팀' } },
        ['collected.담당팀'],
      ],
      ['값 안의 자리', { '!!': { var: 'x.담당팀' } }, ['x.담당팀']],
      ['missing 의 일부', { missing: ['a', '담당팀', 'b'] }, ['담당팀']],
      [
        'has 와 hasSource',
        { and: [{ has: '담당팀' }, { hasSource: ['내선', 'user'] }] },
        ['담당팀, 내선'],
      ],
      [
        'principal 의 없는 필드',
        { '!!': { var: 'principal.담당팀' } },
        ['principal.담당팀'],
      ],
      ['객체에 원래 있는 이름', { '!!': { var: 'toString' } }, ['toString']],
    ])('정의에 없는 이름은 보여 준다: %s', (_name, condition, expected) => {
      expect(constantsOf(condition)).toEqual(expected);
    });

    it.each(['principal', 'principal.userId', 'collected.x'])(
      '형식이 정한 변수와 접두어가 붙은 이름은 뺀다: %s',
      (name) => {
        expect(constantsOf({ '!!': { var: name } })).toEqual([]);
      },
    );

    it('다른 절차의 값 · 저장할 값 · 결과 확인의 값 · 클래스 속성 · 도구 출력을 읽는 이름은 뺀다', () => {
      const names = ['필요한값', '저장한값', '확인한값', '속성', 'output.출력'];
      const items = collect({
        ontology: { classes: [{ id: 'c', properties: ['속성'] }] },
        procedures: [
          {
            id: 'p',
            label: '이름',
            condition: { and: names.map((name) => ({ var: name })) },
          },
          {
            id: 'q',
            label: '다른 절차',
            needs: { 필요한값: NEED },
            outputs: { 저장한값: '출력' },
            action: {
              toolId: 't',
              type: 'create',
              outcomeCheck: {
                toolId: 't',
                succeeded: true,
                outputs: { 확인한값: '출력' },
              },
            },
          },
        ],
        tools: [
          { id: 't', type: 'read', output: { 출력: { kind: 'string' } } },
        ],
      });
      expect(items.filter(({ element }) => element.id === 'p')).toEqual([
        {
          kind: 'procedure',
          element: { type: 'procedure', id: 'p' },
          path: 'label',
          value: '이름',
        },
      ]);
    });

    it('담당자에게 넘기는 조건과 종료 조건, 결과 확인 조건도 같게 본다', () => {
      const unknown = { '!!': { var: '담당팀' } };
      expect(
        ofProcedure({
          escalateTo: { level: 'approve', when: unknown, reason: '확인' },
          terminal: unknown,
          action: {
            toolId: 't',
            type: 'create',
            outcomeCheck: {
              toolId: 't',
              succeeded: { '!!': { var: 'output.담당팀' } },
            },
          },
        }).filter(([kind]) => kind === 'condition'),
      ).toEqual([
        ['condition', 'escalateTo.when', '담당팀'],
        ['condition', 'action.outcomeCheck.succeeded', 'output.담당팀'],
        ['condition', 'terminal', '담당팀'],
      ]);
    });
  });

  describe('작성 재료', () => {
    const sourcesOf = (from: string[]): [string, string, string][] =>
      ofProcedure({
        needs: {
          본문: { type: { kind: 'string' }, compose: { from } },
          사유: { type: { kind: 'string' } },
        },
      }).filter(([, path]) => path.endsWith('.from'));

    it('정의에 없는 이름만 보여 준다', () => {
      expect(
        sourcesOf(['conversation', '사유', '담당팀', 'collected.내선']),
      ).toEqual([
        ['procedure', 'needs.본문.compose.from', '담당팀, collected.내선'],
      ]);
    });

    it('모두 정의에 있으면 항목을 만들지 않는다', () => {
      expect(sourcesOf(['conversation', 'collected.사유'])).toEqual([]);
    });
  });

  describe('값 식', () => {
    it('참조 식은 빼고 고정 값은 적힌 그대로 보여 준다', () => {
      expect(
        ofBinding({
          service: 'email',
          params: {
            to: ['$input.번호', 'team@shop.example'],
            subject: '$principal.userId',
            text: '$$100 쿠폰',
          },
        }),
      ).toEqual([
        ['email', 'binding.params.to[1]', 'team@shop.example'],
        ['email', 'binding.params.text', '$$100 쿠폰'],
      ]);
    });

    it('참조가 섞인 글은 전체를 보여 준다', () => {
      expect(
        ofBinding({
          service: 'webhook',
          params: {
            body: {
              title: '주문 $input.번호 접수',
              text: '$input.번호 주문이 접수됐습니다',
              user: '$principal.userId 님',
              price: '$100',
            },
          },
        }),
      ).toEqual([
        ['webhook', 'binding.params.body', 'title, text, user, price'],
        ['webhook', 'binding.params.body.title', '주문 $input.번호 접수'],
        [
          'webhook',
          'binding.params.body.text',
          '$input.번호 주문이 접수됐습니다',
        ],
        ['webhook', 'binding.params.body.user', '$principal.userId 님'],
        ['webhook', 'binding.params.body.price', '$100'],
      ]);
    });

    it('빈칸이 든 이름의 입력을 가리키는 참조 식은 뺀다', () => {
      expect(
        ofBinding(
          { service: 'webhook', params: { body: { a: '$input.주문 번호' } } },
          { '주문 번호': { kind: 'string' } },
        ),
      ).toEqual([['webhook', 'binding.params.body', 'a']]);
    });

    it('객체에 원래 있는 이름은 계약 입력으로 보지 않는다', () => {
      expect(
        ofBinding({
          service: 'webhook',
          params: { body: { a: '$input.constructor' } },
        }),
      ).toEqual([
        ['webhook', 'binding.params.body', 'a'],
        ['webhook', 'binding.params.body.a', '$input.constructor'],
      ]);
    });

    it('숫자와 불리언은 글로 바꾸고 빈 문자열은 뺀다', () => {
      expect(
        ofBinding({
          service: 'workflow',
          operation: '접수',
          params: { count: 0, urgent: false, memo: '', tags: ['a', ['b']] },
        }),
      ).toEqual([
        ['workflow', 'binding.operation', '접수'],
        ['workflow', 'binding.params', 'count, urgent, memo, tags'],
        ['workflow', 'binding.params.count', '0'],
        ['workflow', 'binding.params.urgent', 'false'],
        ['workflow', 'binding.params.tags[0]', 'a'],
        ['workflow', 'binding.params.tags[1][0]', 'b'],
      ]);
    });
  });

  describe('입력에 적은 키', () => {
    it('깊은 객체와 목록 안의 키까지 적힌 순서로 한 번씩 모은다', () => {
      expect(
        ofBinding({
          service: 'mcp',
          operation: 'search',
          params: {
            filter: { orderNo: '$input.번호', channel: '$input.번호' },
            sort: [{ field: '$input.번호' }, { channel: '$input.번호' }],
          },
        }),
      ).toEqual([
        ['mcp', 'binding.operation', 'search'],
        ['mcp', 'binding.params', 'filter, orderNo, channel, sort, field'],
      ]);
    });

    it('키가 없으면 항목을 만들지 않는다', () => {
      expect(
        ofBinding({
          service: 'http',
          method: 'POST',
          path: '/orders',
          params: { query: {}, body: {} },
        }),
      ).toEqual([['http', 'binding.path', '/orders']]);
    });
  });

  describe('문자열이 아닌 값', () => {
    it.each<[string, unknown, string[]]>([
      ['숫자', 1, ['1']],
      ['0', 0, ['0']],
      ['불리언', false, ['false']],
      ['객체', { a: ['b'] }, ['{"a":["b"]}']],
      ['null', null, []],
      ['빈 문자열', '', []],
    ])('기본값이 %s 일 때', (_name, value, expected) => {
      expect(
        ofProcedure({
          needs: {
            n: { type: { kind: 'string' }, default: value as string },
          },
        }).flatMap(([, path, text]) =>
          path === 'needs.n.default' ? [text] : [],
        ),
      ).toEqual(expected);
    });
  });

  it('저장소가 객체의 키 순서를 바꿔도 같은 결과다', () => {
    const reversed = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(reversed);
      if (value === null || typeof value !== 'object') return value;
      return Object.fromEntries(
        Object.entries(value)
          .reverse()
          .map(([key, item]) => [key, reversed(item)]),
      );
    };
    // 이름이 자유로운 레코드와 JSON 값의 순서는 정의에 적힌 순서를 따르므로 하나씩만 둔 정의로 본다.
    const definition = normalize({
      procedures: [{ id: 'p', label: '이름', unavailable: '안내' }],
      guides: [{ id: 'g', title: '제목', body: '본문' }],
    });
    expect(
      collectReviewItems(reversed(definition) as ProcedureBookDefinition),
    ).toEqual(collectReviewItems(definition));
  });

  it('없는 최상위 키와 필드는 건너뛴다', () => {
    const partial = {
      formatVersion: 1,
      procedures: [{ id: 'p', label: '이름' }],
    } as unknown as ProcedureBookDefinition;
    expect(rows(collectReviewItems(partial))).toEqual([
      ['procedure', 'label', '이름'],
    ]);
  });

  it('정의 한도에 가까운 정의도 한 번 순회로 끝낸다', () => {
    const many = Array.from({ length: 200_000 }, (_, index) => index);
    const items = collectReviewItems({
      ...normalize({}),
      procedures: normalize({
        procedures: [{ id: 'p', label: '이름', condition: { or: many } }],
      }).procedures,
      tools: normalize({
        tools: [
          {
            id: 't',
            type: 'create',
            binding: { service: 'webhook', params: { body: { list: many } } },
          },
        ],
      }).tools,
    });
    // 이름과 조건 상수, 본문의 키가 한 항목씩이다.
    expect(items).toHaveLength(3 + many.length);
    expect(items[1].value.split(', ')).toHaveLength(many.length);
  });

  it('입력 정의를 바꾸지 않는다', () => {
    const definition = normalize(FULL);
    const before = structuredClone(definition);
    collectReviewItems(definition);
    expect(definition).toEqual(before);
  });
});
