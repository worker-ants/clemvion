import type { ProcedureBookBinding } from './procedure-book-definition.schema';

/**
 * 템플릿으로 게시하기 전에 사람이 확인할 자리를 정하는 표. 근거: NERV `CLE-SOP-TEMPLATE` 「확인할 자리」.
 *
 * - 정의 형식의 필드마다 「보여 준다」(`show`)와 「보여 주지 않는다」(`hide`) 가운데 하나를 적는다. 정의 형식에 필드를 더하면
 *   여기에도 더한다. 빠진 필드나 형식에 없는 항목이 있으면 `procedure-book-review-fields.spec.ts` 가 실패한다.
 * - `collectReviewItems` 가 이 표를 그대로 읽어 값을 모은다. 여기서 분류를 바꾸면 화면에 나오는 자리도 바뀐다.
 * - 사람이 지은 이름과 글은 다른 자리에서 이미 보일 때만 숨긴다. `procedure-book-review-items.spec.ts` 가 숨긴 글이 정말
 *   다른 자리에서 보이는지 확인한다.
 */

/** 확인할 자리의 종류 */
export type ReviewItemKind =
  | 'guide'
  | 'customer_message'
  | 'procedure'
  | 'condition'
  | 'ontology'
  | 'tool'
  | 'http'
  | 'email'
  | 'webhook'
  | 'mcp'
  | 'workflow'
  | 'shop';

/** 글이 있는 요소의 종류 */
export type ReviewElementType =
  'procedure' | 'tool' | 'guide' | 'class' | 'instance' | 'relation';

/**
 * 값을 사람이 읽을 글로 바꾸는 방법.
 *
 * - `text`: 문자열은 그대로, 나머지는 JSON 으로 적은 글
 * - `list`: 목록을 쉼표로 이은 글
 * - `labels`: `코드값: 이름` 을 쉼표로 이은 글
 * - `json`: JSON 문자열
 * - `fixed`: 값 식의 고정 값. 배열 · 객체는 잎마다 한 자리이고 참조 식은 뺀다. 객체의 키는 `path` 에만 나오므로 키를 사람이
 *   짓지 않는 자리에만 쓴다
 * - `keyed`: 깊은 객체까지 사람이 지은 키를 쉼표로 이은 한 자리와 `fixed` 의 자리
 * - `constants`: 조건식의 상수를 쉼표로 이은 글. 읽는 값의 이름은 빼고 정의에 없는 이름은 상수처럼 넣는다
 * - `unknown`: 작성 재료 가운데 정의에 없는 이름만 쉼표로 이은 글
 * - `id`: 요소의 ID. 모든 항목의 `element.id` 로 보이고 다른 글이 없는 요소에서는 항목 하나가 된다
 */
export type ReviewValueForm =
  | 'text'
  | 'list'
  | 'labels'
  | 'json'
  | 'fixed'
  | 'keyed'
  | 'constants'
  | 'unknown'
  | 'id';

/**
 * 보여 주지 않는 이유.
 *
 * - `setting`: 형식이 정한 값이나 숫자 · 불리언 설정이다. 자유로운 글을 적는 필드에는 쓰지 못한다
 * - `service`: 바인딩의 서비스가 정한 이름이다. 쇼핑몰의 operation ID · 입력 이름 · 응답 필드와 이메일 발송 결과의 필드다
 * - `reference`: 다른 요소나 값을 가리키는 이름이다. 가리키는 대상의 자리에서 보인다
 * - `path`: 계약 출력이나 응답 안의 값을 가리키는 경로다. 첫 이름이 계약의 출력 이름이나 응답 예시에서 보인다
 */
export type ReviewHideReason = 'setting' | 'service' | 'reference' | 'path';

/** 필드 하나의 분류. 목록과 레코드에 적으면 그 원소와 키 · 값까지 함께 분류한다. */
export type ReviewFieldRule =
  | { type: 'show'; kind: ReviewItemKind; form: ReviewValueForm }
  | { type: 'hide'; reason: ReviewHideReason };

type FieldTables = Readonly<Record<string, ReviewFieldTable>>;

/** 정의 형식과 같은 모양으로 겹친 분류표 */
export type ReviewFieldTable =
  | ReviewFieldRule
  /** 객체. `scalar` 는 같은 자리에 객체 대신 단일 값이 올 때의 분류다. */
  | { type: 'fields'; fields: FieldTables; scalar?: ReviewFieldRule }
  /** 요소의 목록. 안에서 모은 항목이 이 요소에 딸린다. */
  | {
      type: 'elements';
      element: ReviewElementType;
      kind: ReviewItemKind;
      idField: 'id' | 'name';
      fields: FieldTables;
    }
  | { type: 'list'; item: ReviewFieldTable }
  | { type: 'map'; key: ReviewFieldRule; value: ReviewFieldTable }
  | {
      type: 'services';
      services: Readonly<
        Record<ProcedureBookBinding['service'], ReviewFieldTable>
      >;
    };

const show = (
  kind: ReviewItemKind,
  form: ReviewValueForm = 'text',
): ReviewFieldRule => ({ type: 'show', kind, form });
const hide = (reason: ReviewHideReason): ReviewFieldRule => ({
  type: 'hide',
  reason,
});
const fields = (
  tables: FieldTables,
  scalar?: ReviewFieldRule,
): ReviewFieldTable => ({ type: 'fields', fields: tables, scalar });
const list = (item: ReviewFieldTable): ReviewFieldTable => ({
  type: 'list',
  item,
});
const map = (
  key: ReviewFieldRule,
  value: ReviewFieldTable,
): ReviewFieldTable => ({ type: 'map', key, value });

const SETTING = hide('setting');
const SERVICE = hide('service');
const REFERENCE = hide('reference');
const PATH = hide('path');

/** 종류와 값 목록. 필요한 값의 `type` 과 계약의 입력 · 출력 · 행 필드가 함께 쓴다. */
const valueType = (kind: ReviewItemKind): FieldTables => ({
  kind: SETTING,
  values: show(kind, 'list'),
});

const labeledValueType = (kind: ReviewItemKind): FieldTables => ({
  ...valueType(kind),
  labels: show(kind, 'labels'),
});

const TOOL_OUTPUT = map(
  show('tool'),
  fields({
    ...labeledValueType('tool'),
    optional: SETTING,
    internal: SETTING,
  }),
);

/**
 * 모든 바인딩에 있는 필드. 사전 조회의 `params` 에도 고정 값을 적을 수 있다. 그 키는 사전 조회 계약의 입력 이름이고 승인 검증이
 * 대조한다(`binding-owner-check-invalid`).
 */
const bindingCommon = (
  kind: ReviewItemKind,
  responsePath = PATH,
): FieldTables => ({
  output: map(REFERENCE, responsePath),
  rows: fields({ path: responsePath, fields: map(REFERENCE, responsePath) }),
  owner: fields({
    path: responsePath,
    check: REFERENCE,
    params: map(REFERENCE, show(kind, 'fixed')),
  }),
});

const SHOP_BINDING = fields({
  service: SETTING,
  operation: SERVICE,
  params: map(SERVICE, show('shop', 'fixed')),
  ...bindingCommon('shop', SERVICE),
});

const BINDINGS: ReviewFieldTable = {
  type: 'services',
  services: {
    cafe24: SHOP_BINDING,
    makeshop: SHOP_BINDING,
    http: fields({
      service: SETTING,
      method: SETTING,
      path: show('http'),
      params: fields({
        // 키는 경로의 자리표시자다. 경로 글에서 보인다.
        path: map(REFERENCE, show('http', 'fixed')),
        query: show('http', 'keyed'),
        body: show('http', 'keyed'),
      }),
      responseExample: show('http', 'json'),
      ...bindingCommon('http'),
    }),
    email: fields({
      service: SETTING,
      params: fields({
        to: show('email', 'fixed'),
        subject: show('email', 'fixed'),
        text: show('email', 'fixed'),
      }),
      ...bindingCommon('email', SERVICE),
    }),
    webhook: fields({
      service: SETTING,
      params: fields({ body: show('webhook', 'keyed') }),
      responseExample: show('webhook', 'json'),
      ...bindingCommon('webhook'),
    }),
    mcp: fields({
      service: SETTING,
      operation: show('mcp'),
      params: show('mcp', 'keyed'),
      inputSchema: show('mcp', 'json'),
      responseExample: show('mcp', 'json'),
      ...bindingCommon('mcp'),
    }),
    workflow: fields({
      service: SETTING,
      operation: show('workflow'),
      params: show('workflow', 'keyed'),
      responseExample: show('workflow', 'json'),
      ...bindingCommon('workflow'),
    }),
  },
};

const ONTOLOGY = fields({
  classes: {
    type: 'elements',
    element: 'class',
    kind: 'ontology',
    idField: 'id',
    fields: {
      id: show('ontology', 'id'),
      label: show('ontology'),
      parent: REFERENCE,
      anchorable: SETTING,
      identifier: show('ontology'),
      owner: show('ontology'),
      verifyTool: REFERENCE,
      properties: show('ontology', 'list'),
    },
  },
  instances: {
    type: 'elements',
    element: 'instance',
    kind: 'ontology',
    idField: 'id',
    fields: {
      id: show('ontology', 'id'),
      classId: REFERENCE,
      label: show('ontology'),
      description: show('ontology'),
      guides: REFERENCE,
    },
  },
  relations: {
    type: 'elements',
    element: 'relation',
    kind: 'ontology',
    idField: 'name',
    fields: {
      name: show('ontology'),
      traversable: SETTING,
      direction: SETTING,
      description: show('ontology'),
    },
  },
  edges: list(fields({ from: REFERENCE, to: REFERENCE, name: REFERENCE })),
});

const NEED = fields({
  type: fields(labeledValueType('procedure')),
  required: SETTING,
  grounding: SETTING,
  description: show('procedure'),
  default: show('procedure'),
  acquire: list(
    fields(
      {
        api: REFERENCE,
        params: REFERENCE,
        path: PATH,
        select: SETTING,
        pick: REFERENCE,
      },
      SETTING,
    ),
  ),
  compose: fields({ from: show('procedure', 'unknown'), maxLength: SETTING }),
});

const PROCEDURES: ReviewFieldTable = {
  type: 'elements',
  element: 'procedure',
  kind: 'procedure',
  idField: 'id',
  fields: {
    id: show('procedure', 'id'),
    label: show('procedure'),
    entry: SETTING,
    extends: REFERENCE,
    semanticCondition: show('procedure'),
    condition: show('condition', 'constants'),
    unavailable: show('customer_message'),
    needs: map(show('procedure'), NEED),
    automation: SETTING,
    escalateTo: fields({
      level: SETTING,
      when: show('condition', 'constants'),
      reason: show('customer_message'),
    }),
    action: fields({
      toolId: REFERENCE,
      type: SETTING,
      params: REFERENCE,
      idempotencyKey: REFERENCE,
      outcomeCheck: fields({
        toolId: REFERENCE,
        params: REFERENCE,
        succeeded: show('condition', 'constants'),
        outputs: map(show('procedure'), PATH),
      }),
    }),
    outputs: map(show('procedure'), PATH),
    failure: fields({ retries: SETTING, onBusiness: REFERENCE }),
    terminal: show('condition', 'constants'),
    next: REFERENCE,
    guides: fields({
      inject: REFERENCE,
      search: fields({ toolId: REFERENCE, topK: SETTING }),
    }),
  },
};

const TOOLS: ReviewFieldTable = {
  type: 'elements',
  element: 'tool',
  kind: 'tool',
  idField: 'id',
  fields: {
    id: show('tool', 'id'),
    type: SETTING,
    description: show('tool'),
    access: SETTING,
    owner: fields({ class: REFERENCE, via: show('tool') }),
    requiredRoles: show('tool', 'list'),
    input: map(
      show('tool'),
      fields({ ...valueType('tool'), optional: SETTING }),
    ),
    output: TOOL_OUTPUT,
    rows: TOOL_OUTPUT,
    returns: SETTING,
    source: SETTING,
    binding: BINDINGS,
  },
};

const GUIDES: ReviewFieldTable = {
  type: 'elements',
  element: 'guide',
  kind: 'guide',
  idField: 'id',
  fields: {
    id: show('guide', 'id'),
    title: show('guide'),
    body: show('guide'),
    acl: fields({ roles: show('guide', 'list') }),
  },
};

export const PROCEDURE_BOOK_REVIEW_FIELDS: ReviewFieldTable = fields({
  formatVersion: SETTING,
  ontology: ONTOLOGY,
  procedures: PROCEDURES,
  tools: TOOLS,
  guides: GUIDES,
});
