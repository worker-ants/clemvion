/**
 * 「Cafe24 쇼핑몰 CS 표준 절차집」(`cafe24-cs-standard`) 템플릿 정의. 근거: NERV `CLE-SOP-BOOK` 「템플릿」,
 * `CLE-SOP-BOOK-UI` 「템플릿」 「계약과 operation」.
 *
 * - agent-demo 의 이커머스 CS 절차 · 개념 · 안내 문서에서 「계약과 operation」 표의 계약으로 처리할 수 있는 것만 옮겼다.
 *   계약 ID 는 agent-demo 도구 카탈로그의 ID 다. 주문 품목은 agent-demo 에 없어 `orders.listItems` 를 새로 쓴다.
 * - 취소 · 반품 · 교환은 Cafe24 클레임 「요청」 operation 으로 접수만 한다. 처리는 상점이 한다.
 * - 정책 값(반품 기한 · 배송 기간 등)과 안내 문서는 기본값이다. 운영자가 자기 쇼핑몰에 맞게 고친 뒤 승인한다.
 * - 이 정의에 승인 검증 「오류」가 없어야 한다. `procedure-book-templates.spec.ts` 가 확인한다.
 * - 템플릿 시나리오(`eval/sop/scenarios/template.yaml`)가 이 정의의 절차 · 개념 · 도구 계약 id 를 쓴다. id 를 바꾸면 시나리오도 고친다.
 */
import type { BindingParamValue, ProcedureBookDefinitionInput } from '../book';

type ProcedureInput = NonNullable<
  ProcedureBookDefinitionInput['procedures']
>[number];
type NeedInput = NonNullable<ProcedureInput['needs']>[string];
type AcquireStepInput = NonNullable<NeedInput['acquire']>[number];
type ToolInput = NonNullable<ProcedureBookDefinitionInput['tools']>[number];
type ToolOutputInput = NonNullable<ToolInput['output']>[string];
type BindingOwnerInput = NonNullable<
  NonNullable<ToolInput['binding']>['owner']
>;

/** 클레임 요청 계약 셋이 함께 쓰는 소유자 확인. 주문 조회 계약으로 먼저 소유자를 대조한다. */
const ORDER_OWNER_CHECK: BindingOwnerInput = {
  check: 'orders.get',
  params: { 주문번호: '$input.주문번호' },
};

/** 클레임 요청 계약 셋의 `items` 입력. 품목 하나와 수량을 원소 하나로 보낸다. */
const CLAIM_ITEMS: BindingParamValue[] = [
  { order_item_code: '$input.품목코드', quantity: '$input.수량' },
];

/** 주문 조회 계약으로 주문 하나의 값을 읽는 조회 단계. */
function orderLookup(path: string): AcquireStepInput {
  return {
    api: 'orders.get',
    params: { 주문번호: '주문번호' },
    path,
  };
}

/** 클레임 요청 절차가 함께 쓰는 필요한 값. 품목 하나와 수량이다. */
const CLAIM_ITEM_NEEDS: Record<string, NeedInput> = {
  품목코드: {
    type: { kind: 'string' },
    required: true,
    grounding: 'loose',
    description: '요청할 상품. 주문 품목 목록에서 고른다',
    acquire: [
      'previous-output',
      {
        api: 'orders.listItems',
        params: { 주문번호: '주문번호' },
        path: 'rows',
        select: true,
        pick: '품목코드',
      },
      'ask',
    ],
  },
  수량: {
    type: { kind: 'number' },
    required: true,
    grounding: 'loose',
    description: '요청할 수량. 말하지 않으면 1개로 접수한다',
    default: 1,
    acquire: ['extract', 'default'],
  },
};

/** 반품 · 교환의 사유 구분. 값은 Cafe24 `reason_type` 코드이고 뜻은 값 이름(`labels`)에 적는다. */
const RETURN_REASON_TYPE: NeedInput = {
  type: {
    kind: 'enum',
    values: ['A', 'E', 'K', 'J', 'I'],
    labels: {
      A: '고객 변심',
      E: '상품 불만족',
      K: '상품 불량',
      J: '배송 오류(다른 상품이 옴)',
      I: '기타',
    },
  },
  required: true,
  grounding: 'loose',
  description: '사유 구분',
  acquire: ['classify', 'ask'],
};

/** 반품 · 교환 상품을 돌려보내는 방법. 값은 Cafe24 `request_pickup` 코드다. */
const PICKUP_REQUEST: NeedInput = {
  type: {
    kind: 'enum',
    values: ['T', 'F'],
    labels: { T: '택배 기사 방문 수거 신청', F: '고객이 직접 발송' },
  },
  required: true,
  grounding: 'loose',
  description: '상품을 돌려보내는 방법',
  acquire: ['classify', 'ask'],
};

/** Cafe24 배송 상태(`shipping_status`) 코드의 이름. 주문 조회 계약과 그 값을 받는 필요한 값이 함께 쓴다. */
const SHIPPING_STATUS: ToolOutputInput = {
  kind: 'string',
  labels: {
    F: '배송 전',
    M: '배송 중',
    T: '배송 완료',
    W: '배송 보류',
    X: '발주 전',
  },
};

/** 반품 · 교환을 받는 기한(주문일로부터 일수). 정책 기본값이다. */
const CLAIM_DAYS = 14;

/** 담당자 승인으로 올리는 결제 금액(원). 정책 기본값이다. */
const APPROVAL_AMOUNT = 2_000_000;

export const CAFE24_CS_STANDARD_DEFINITION = {
  formatVersion: 1,
  ontology: {
    classes: [
      {
        id: '문의유형',
        label: '문의 유형',
        anchorable: true,
        properties: ['라벨'],
      },
      {
        id: '주문',
        label: '주문',
        identifier: '주문번호',
        owner: '회원ID',
        verifyTool: 'orders.get',
        properties: ['주문번호', '회원ID', '주문일', '결제금액', '배송상태'],
      },
    ],
    relations: [
      {
        name: 'answered-by',
        traversable: true,
        direction: 'out',
        description: '문의를 처리하는 절차',
      },
    ],
    instances: [
      {
        id: 'inq.orders',
        classId: '문의유형',
        label: '주문 내역 조회',
        description: '주문번호를 모르거나 지난 주문 내역을 확인하려는 문의',
      },
      {
        id: 'inq.delivery',
        classId: '문의유형',
        label: '배송 문의',
        description:
          '주문한 상품이 어디까지 왔는지, 언제 오는지, 왜 늦는지 묻는 문의',
        guides: ['kb.delivery'],
      },
      {
        id: 'inq.cancel',
        classId: '문의유형',
        label: '주문 취소',
        description: '아직 받지 않은 주문을 취소하고 싶다는 요청',
        guides: ['kb.cancel'],
      },
      {
        id: 'inq.return',
        classId: '문의유형',
        label: '반품 · 교환 요청',
        description:
          '받은 상품을 반품하거나 같은 상품으로 바꾸고 싶다는 요청. 불량 · 파손 · 오배송 때문이면 「불량 · 오배송」이다',
        guides: ['kb.return-policy', 'kb.exchange'],
      },
      {
        id: 'inq.defect',
        classId: '문의유형',
        label: '불량 · 오배송',
        description:
          '받은 상품이 불량이거나 파손됐거나 주문과 다른 상품이 왔다는 문의. 그래서 반품하거나 교환해 달라는 요청도 여기에 든다',
        guides: ['kb.return-policy', 'kb.exchange'],
      },
      {
        id: 'inq.refund',
        classId: '문의유형',
        label: '환불 문의',
        description: '환불이 언제, 어떤 방법으로 되는지 묻는 문의',
        guides: ['kb.refund'],
      },
      {
        id: 'inq.product',
        classId: '문의유형',
        label: '상품 문의',
        description: '판매 중인 상품의 사양 · 사이즈 · 소재 · 차이를 묻는 문의',
      },
      {
        id: 'inq.stock',
        classId: '문의유형',
        label: '재고 문의',
        description: '상품이 품절인지, 지금 살 수 있는지 묻는 문의',
        guides: ['kb.product-faq'],
      },
      {
        id: 'inq.policy',
        classId: '문의유형',
        label: '이용 안내',
        description:
          '배송비 · 결제 수단 · 회원 혜택처럼 쇼핑몰 이용 규칙을 묻는 문의',
        guides: ['kb.shopping'],
      },
    ],
    edges: [
      { from: 'inq.orders', to: 'model.order.list', name: 'answered-by' },
      { from: 'inq.delivery', to: 'model.order.track', name: 'answered-by' },
      { from: 'inq.delivery', to: 'model.delivery.delay', name: 'answered-by' },
      { from: 'inq.cancel', to: 'model.order.cancel', name: 'answered-by' },
      { from: 'inq.return', to: 'model.return.create', name: 'answered-by' },
      { from: 'inq.return', to: 'model.exchange.create', name: 'answered-by' },
      { from: 'inq.defect', to: 'model.exchange.create', name: 'answered-by' },
      { from: 'inq.defect', to: 'model.return.create', name: 'answered-by' },
      { from: 'inq.refund', to: 'model.refund.info', name: 'answered-by' },
      { from: 'inq.product', to: 'model.product.ask', name: 'answered-by' },
      { from: 'inq.stock', to: 'model.stock.check', name: 'answered-by' },
      { from: 'inq.policy', to: 'model.guide', name: 'answered-by' },
    ],
  },
  procedures: [
    {
      id: 'model.base.order',
      label: '주문 확인',
      needs: {
        주문번호: {
          type: { kind: 'string' },
          required: true,
          grounding: 'strict',
          description: '주문번호 (예: 20261201-0000012)',
          acquire: ['previous-output', 'extract', 'ask'],
        },
        주문일: {
          type: { kind: 'string' },
          required: false,
          acquire: ['previous-output', orderLookup('주문일')],
        },
        결제금액: {
          type: { kind: 'string' },
          required: false,
          acquire: ['previous-output', orderLookup('결제금액')],
        },
        배송상태: {
          type: SHIPPING_STATUS,
          required: false,
          description: '배송 상태',
          acquire: ['previous-output', orderLookup('배송상태')],
        },
      },
    },
    {
      id: 'model.order.list',
      label: '주문 내역 조회',
      entry: true,
      semanticCondition: '주문번호를 모르거나 지난 주문 내역을 확인하려는 요청',
      needs: {
        조회시작일: {
          type: { kind: 'string' },
          required: true,
          description:
            '조회할 기간의 첫날(YYYY-MM-DD). 기간은 3개월을 넘지 못한다',
          acquire: ['extract', 'ask'],
        },
        조회종료일: {
          type: { kind: 'string' },
          required: true,
          description:
            '조회할 기간의 마지막 날(YYYY-MM-DD). 기간은 3개월을 넘지 못한다',
          acquire: ['extract', 'ask'],
        },
      },
      action: {
        toolId: 'orders.listByCustomer',
        type: 'read',
        params: { 시작일: '조회시작일', 종료일: '조회종료일' },
      },
      outputs: { 주문목록: '' },
      failure: { retries: 1 },
      terminal: { '!!': { var: 'collected.주문목록' } },
    },
    {
      id: 'model.order.track',
      label: '배송 조회',
      entry: true,
      extends: 'model.base.order',
      semanticCondition:
        '주문이 지금 어디쯤 있는지, 언제 도착하는지 묻기만 하는 문의. 「아직 안 왔다」는 불만은 배송 지연 안내',
      action: {
        toolId: 'orders.track',
        type: 'read',
        params: { 주문번호: '주문번호' },
      },
      outputs: { 운송장번호: '운송장번호', 택배사코드: '택배사코드' },
      failure: { retries: 1 },
      guides: { inject: ['kb.delivery'] },
    },
    {
      id: 'model.delivery.delay',
      label: '배송 지연 안내',
      entry: true,
      extends: 'model.base.order',
      semanticCondition:
        '「아직도 안 왔다」 「늦는다」처럼 배송이 예정보다 늦어졌다는 불만',
      next: ['model.order.track'],
      guides: { inject: ['kb.delivery'] },
    },
    {
      id: 'model.order.cancel',
      label: '주문 취소 요청',
      entry: true,
      extends: 'model.base.order',
      semanticCondition: '아직 받지 않은 주문을 취소해 달라는 요청',
      condition: {
        in: [{ var: 'collected.배송상태' }, ['F', 'W', 'X']],
      },
      unavailable:
        '배송이 시작되기 전에만 취소를 요청할 수 있습니다. 이미 받으셨다면 반품을 요청해 주세요',
      needs: {
        ...CLAIM_ITEM_NEEDS,
        취소사유구분: {
          type: {
            kind: 'enum',
            values: ['A', 'B', 'G', 'I'],
            labels: {
              A: '고객 변심',
              B: '배송 지연',
              G: '서비스 불만족',
              I: '기타',
            },
          },
          required: true,
          description: '취소 사유 구분',
          acquire: ['classify', 'ask'],
        },
        취소사유: {
          type: { kind: 'text' },
          required: true,
          description: '상점에 전할 취소 사유',
          acquire: ['compose'],
          compose: {
            from: ['conversation', 'collected.취소사유구분'],
            maxLength: 200,
          },
        },
      },
      automation: 'confirm',
      action: {
        toolId: 'orders.cancel',
        type: 'create',
        params: {
          주문번호: '주문번호',
          품목코드: '품목코드',
          수량: '수량',
          사유구분: '취소사유구분',
          사유: '취소사유',
        },
        idempotencyKey: ['주문번호', '품목코드'],
      },
      outputs: { 취소요청주문번호: '주문번호' },
      failure: { onBusiness: 'model.return.create' },
      next: ['model.refund.info'],
      guides: { inject: ['kb.cancel'] },
    },
    {
      id: 'model.return.create',
      label: '반품 요청',
      entry: true,
      extends: 'model.base.order',
      semanticCondition:
        '받은 상품을 불량이나 단순 변심으로 반품해 달라는 요청',
      condition: {
        '<=': [{ daysSince: { var: 'collected.주문일' } }, CLAIM_DAYS],
      },
      unavailable: `주문일로부터 ${CLAIM_DAYS}일 안에만 반품을 요청할 수 있습니다`,
      needs: {
        ...CLAIM_ITEM_NEEDS,
        반품사유구분: RETURN_REASON_TYPE,
        반품사유: {
          type: { kind: 'text' },
          required: true,
          description: '상점에 전할 반품 사유',
          acquire: ['compose'],
          compose: {
            from: ['conversation', 'collected.반품사유구분'],
            maxLength: 200,
          },
        },
        수거신청: PICKUP_REQUEST,
      },
      automation: 'confirm',
      escalateTo: {
        level: 'approve',
        when: { '>': [{ var: 'collected.결제금액' }, APPROVAL_AMOUNT] },
        reason: '결제 금액이 200만 원을 넘어 담당자 승인이 필요합니다',
      },
      action: {
        toolId: 'orders.createReturn',
        type: 'create',
        params: {
          주문번호: '주문번호',
          품목코드: '품목코드',
          수량: '수량',
          사유구분: '반품사유구분',
          사유: '반품사유',
          수거신청: '수거신청',
        },
        idempotencyKey: ['주문번호', '품목코드'],
      },
      outputs: { 반품요청주문번호: '주문번호' },
      next: ['model.refund.info'],
      guides: { inject: ['kb.return-policy'] },
    },
    {
      id: 'model.exchange.create',
      label: '교환 요청',
      entry: true,
      extends: 'model.base.order',
      semanticCondition:
        '받은 상품을 같은 상품으로 바꿔 달라는 요청. 불량 · 파손 · 오배송이면 교환을 먼저 권한다',
      condition: {
        '<=': [{ daysSince: { var: 'collected.주문일' } }, CLAIM_DAYS],
      },
      unavailable: `주문일로부터 ${CLAIM_DAYS}일 안에만 교환을 요청할 수 있습니다`,
      needs: {
        ...CLAIM_ITEM_NEEDS,
        교환사유구분: RETURN_REASON_TYPE,
        교환사유: {
          type: { kind: 'text' },
          required: true,
          description: '상점에 전할 교환 사유',
          acquire: ['compose'],
          compose: {
            from: ['conversation', 'collected.교환사유구분'],
            maxLength: 200,
          },
        },
        수거신청: PICKUP_REQUEST,
      },
      automation: 'confirm',
      action: {
        toolId: 'orders.createExchange',
        type: 'create',
        params: {
          주문번호: '주문번호',
          품목코드: '품목코드',
          수량: '수량',
          사유구분: '교환사유구분',
          사유: '교환사유',
          수거신청: '수거신청',
        },
        idempotencyKey: ['주문번호', '품목코드'],
      },
      outputs: { 교환요청주문번호: '주문번호' },
      failure: { onBusiness: 'model.return.create' },
      guides: { inject: ['kb.exchange'] },
    },
    {
      id: 'model.refund.info',
      label: '환불 안내',
      entry: true,
      semanticCondition: '환불이 언제, 어떤 방법으로 되는지 묻는 문의',
      guides: { inject: ['kb.refund'] },
    },
    {
      id: 'model.product.ask',
      label: '상품 문의',
      entry: true,
      semanticCondition:
        '판매 중인 상품의 사양 · 사이즈 · 소재 · 차이를 설명해야 하는 문의',
      needs: {
        검색질의: {
          type: { kind: 'text' },
          required: true,
          description: '문의 내용을 안내 문서 검색에 쓸 질의로 옮긴 것',
          acquire: ['compose'],
          compose: { from: ['conversation'], maxLength: 120 },
        },
      },
      outputs: { 검색결과: '' },
      failure: { retries: 1 },
      terminal: { '!!': { var: 'collected.검색결과' } },
      guides: { search: { toolId: 'knowledge.search', topK: 3 } },
    },
    {
      id: 'model.stock.check',
      label: '재고 확인',
      entry: true,
      semanticCondition: '상품이 품절인지, 지금 살 수 있는지 묻는 문의',
      needs: {
        상품번호: {
          type: { kind: 'number' },
          required: true,
          grounding: 'strict',
          description:
            '재고를 확인할 상품 번호. 상품 페이지 주소의 product_no 값이다 (예: 123)',
          acquire: ['extract', 'ask'],
        },
      },
      action: {
        toolId: 'products.get',
        type: 'read',
        params: { 상품번호: '상품번호' },
      },
      outputs: {
        상품명: '상품명',
        판매여부: '판매여부',
        품절여부: '품절여부',
      },
      failure: { retries: 1 },
      guides: { inject: ['kb.product-faq'] },
    },
    {
      id: 'model.guide',
      label: '이용 안내',
      entry: true,
      semanticCondition:
        '배송비 · 결제 수단 · 회원 혜택처럼 쇼핑몰 이용 규칙을 묻는 문의',
      guides: { inject: ['kb.shopping'] },
    },
  ],
  tools: [
    {
      id: 'orders.listByCustomer',
      type: 'read',
      description:
        '로그인한 회원의 주문 목록을 기간으로 조회한다. 기간은 3개월을 넘지 못한다',
      access: 'owner',
      owner: { class: '주문', via: '회원ID' },
      requiredRoles: ['customer'],
      input: {
        시작일: { kind: 'string' },
        종료일: { kind: 'string' },
      },
      rows: {
        주문번호: { kind: 'string' },
        주문일: { kind: 'string' },
        결제금액: { kind: 'string' },
        배송상태: SHIPPING_STATUS,
      },
      binding: {
        service: 'cafe24',
        operation: 'order_list',
        params: {
          shop_no: 1,
          member_id: '$principal.userId',
          start_date: '$input.시작일',
          end_date: '$input.종료일',
        },
        rows: {
          path: 'orders',
          fields: {
            주문번호: 'order_id',
            주문일: 'order_date',
            결제금액: 'payment_amount',
            배송상태: 'shipping_status',
          },
        },
        owner: { path: 'member_id' },
      },
    },
    {
      id: 'orders.get',
      type: 'read',
      description:
        '주문번호로 주문을 조회한다. 다른 회원의 주문은 찾을 수 없다고 답한다',
      access: 'owner',
      owner: { class: '주문', via: '회원ID' },
      requiredRoles: ['customer'],
      input: { 주문번호: { kind: 'string' } },
      output: {
        주문번호: { kind: 'string' },
        주문일: { kind: 'string' },
        결제금액: { kind: 'string' },
        배송상태: SHIPPING_STATUS,
      },
      binding: {
        service: 'cafe24',
        operation: 'order_get',
        params: { order_id: '$input.주문번호' },
        output: {
          주문번호: 'order.order_id',
          주문일: 'order.order_date',
          결제금액: 'order.payment_amount',
          배송상태: 'order.shipping_status',
        },
        owner: { path: 'order.member_id' },
      },
    },
    {
      id: 'orders.listItems',
      type: 'read',
      description: '주문에 든 상품(품목) 목록을 조회한다',
      access: 'owner',
      owner: { class: '주문', via: '회원ID' },
      requiredRoles: ['customer'],
      input: { 주문번호: { kind: 'string' } },
      rows: {
        품목코드: { kind: 'string', internal: true },
        상품명: { kind: 'string' },
        옵션: { kind: 'string', optional: true },
        수량: { kind: 'number' },
        주문상태: { kind: 'string', optional: true },
      },
      binding: {
        service: 'cafe24',
        operation: 'order_items_list',
        params: { order_id: '$input.주문번호' },
        rows: {
          path: 'items',
          fields: {
            품목코드: 'order_item_code',
            상품명: 'product_name',
            옵션: 'option_value',
            수량: 'quantity',
            주문상태: 'status_text',
          },
        },
        owner: ORDER_OWNER_CHECK,
      },
    },
    {
      id: 'orders.track',
      type: 'read',
      description: '주문의 운송장 번호와 택배사를 조회한다',
      access: 'owner',
      owner: { class: '주문', via: '회원ID' },
      requiredRoles: ['customer'],
      input: { 주문번호: { kind: 'string' } },
      output: {
        운송장번호: { kind: 'string', optional: true },
        택배사코드: { kind: 'string', optional: true },
      },
      binding: {
        service: 'cafe24',
        operation: 'order_shipments_list',
        params: { order_id: '$input.주문번호' },
        output: {
          운송장번호: 'shipments[0].tracking_no',
          택배사코드: 'shipments[0].shipping_company_code',
        },
        owner: ORDER_OWNER_CHECK,
      },
    },
    {
      id: 'orders.cancel',
      type: 'create',
      description:
        '주문 품목 하나의 취소를 요청한다. 접수만 하고 처리는 상점이 한다',
      access: 'owner',
      owner: { class: '주문', via: '회원ID' },
      requiredRoles: ['customer'],
      input: {
        주문번호: { kind: 'string' },
        품목코드: { kind: 'string' },
        수량: { kind: 'number' },
        사유구분: { kind: 'enum', values: ['A', 'B', 'G', 'I'] },
        사유: { kind: 'text' },
      },
      output: { 주문번호: { kind: 'string' } },
      binding: {
        service: 'cafe24',
        operation: 'cancellationrequests_create',
        params: {
          order_id: '$input.주문번호',
          reason_type: '$input.사유구분',
          reason: '$input.사유',
          items: CLAIM_ITEMS,
        },
        output: { 주문번호: 'cancellationrequests[0].order_id' },
        owner: ORDER_OWNER_CHECK,
      },
    },
    {
      id: 'orders.createReturn',
      type: 'create',
      description:
        '주문 품목 하나의 반품을 요청한다. 접수만 하고 처리는 상점이 한다',
      access: 'owner',
      owner: { class: '주문', via: '회원ID' },
      requiredRoles: ['customer'],
      input: {
        주문번호: { kind: 'string' },
        품목코드: { kind: 'string' },
        수량: { kind: 'number' },
        사유구분: { kind: 'enum', values: ['A', 'E', 'K', 'J', 'I'] },
        사유: { kind: 'text' },
        수거신청: { kind: 'enum', values: ['T', 'F'] },
      },
      output: { 주문번호: { kind: 'string' } },
      binding: {
        service: 'cafe24',
        operation: 'returnrequests_create',
        params: {
          order_id: '$input.주문번호',
          reason_type: '$input.사유구분',
          reason: '$input.사유',
          request_pickup: '$input.수거신청',
          items: CLAIM_ITEMS,
        },
        output: { 주문번호: 'returnrequests[0].order_id' },
        owner: ORDER_OWNER_CHECK,
      },
    },
    {
      id: 'orders.createExchange',
      type: 'create',
      description:
        '주문 품목 하나를 같은 상품으로 교환해 달라고 요청한다. 접수만 하고 처리는 상점이 한다',
      access: 'owner',
      owner: { class: '주문', via: '회원ID' },
      requiredRoles: ['customer'],
      input: {
        주문번호: { kind: 'string' },
        품목코드: { kind: 'string' },
        수량: { kind: 'number' },
        사유구분: { kind: 'enum', values: ['A', 'E', 'K', 'J', 'I'] },
        사유: { kind: 'text' },
        수거신청: { kind: 'enum', values: ['T', 'F'] },
      },
      output: { 주문번호: { kind: 'string' } },
      binding: {
        service: 'cafe24',
        operation: 'exchangerequests_create_bulk',
        params: {
          order_id: '$input.주문번호',
          reason_type: '$input.사유구분',
          reason: '$input.사유',
          request_pickup: '$input.수거신청',
          items: CLAIM_ITEMS,
        },
        output: { 주문번호: 'exchangerequests[0].order_id' },
        owner: ORDER_OWNER_CHECK,
      },
    },
    {
      id: 'products.get',
      type: 'read',
      description:
        '상품 번호로 상품의 판매 여부와 품절 여부를 조회한다. 개인 데이터가 아니라 누구나 볼 수 있다',
      access: 'public',
      input: { 상품번호: { kind: 'number' } },
      output: {
        상품명: { kind: 'string' },
        판매여부: {
          kind: 'string',
          labels: { T: '판매함', F: '판매 안 함' },
          optional: true,
        },
        품절여부: {
          kind: 'string',
          labels: { T: '품절', F: '품절 아님' },
          optional: true,
        },
      },
      binding: {
        service: 'cafe24',
        operation: 'product_get',
        params: { product_no: '$input.상품번호' },
        output: {
          상품명: 'product.product_name',
          판매여부: 'product.selling',
          품절여부: 'product.sold_out',
        },
      },
    },
    {
      id: 'knowledge.search',
      type: 'read',
      description: '정책 · 안내 문서를 검색한다. 개인 데이터는 담기지 않는다',
      access: 'public',
      input: {
        query: { kind: 'string' },
        topK: { kind: 'number', optional: true },
      },
      returns: 'guides',
    },
  ],
  guides: [
    {
      id: 'kb.delivery',
      title: '배송 안내',
      body: [
        '결제가 끝나면 영업일 기준 1~2일 안에 상품을 보냅니다. 보낸 뒤에는 운송장 번호로 배송 상황을 확인할 수 있습니다.',
        '도서 · 산간 지역은 1~2일이 더 걸릴 수 있습니다.',
        '주문한 지 7일이 지나도 상품을 보내지 않았다면 상점이 확인한 뒤 연락드립니다.',
      ].join('\n'),
    },
    {
      id: 'kb.cancel',
      title: '주문 취소 안내',
      body: [
        '상품을 보내기 전(배송 전 · 발주 전 · 배송 보류)에는 주문 취소를 요청할 수 있습니다.',
        '취소 요청은 상점이 확인한 뒤 처리하고, 처리되면 결제 수단으로 환불합니다.',
        '상품을 이미 보냈다면 취소 대신 반품을 요청해 주세요.',
      ].join('\n'),
    },
    {
      id: 'kb.return-policy',
      title: '반품 안내',
      body: [
        `주문일로부터 ${CLAIM_DAYS}일 안에 반품을 요청할 수 있습니다.`,
        '상품 불량이나 오배송으로 반품하면 왕복 배송비를 상점이 냅니다. 단순 변심이면 왕복 배송비를 고객이 냅니다.',
        '상품을 돌려보내는 방법은 택배 기사 방문 수거와 직접 발송 가운데 고를 수 있습니다.',
        '반품 요청은 상점이 확인한 뒤 처리합니다. 돌려받은 상품을 확인하면 환불합니다.',
      ].join('\n'),
    },
    {
      id: 'kb.exchange',
      title: '교환 안내',
      body: [
        `주문일로부터 ${CLAIM_DAYS}일 안에 같은 상품으로 교환을 요청할 수 있습니다.`,
        '다른 옵션(색상 · 사이즈)이나 다른 상품으로 바꾸려면 상담원에게 문의해 주세요.',
        '교환 요청은 상점이 확인한 뒤 처리합니다. 재고가 없으면 상점이 연락해 반품으로 안내할 수 있습니다.',
      ].join('\n'),
    },
    {
      id: 'kb.refund',
      title: '환불 안내',
      body: [
        '취소 · 반품이 처리되면 결제한 수단으로 환불합니다.',
        '카드 결제는 카드사에 따라 영업일 기준 3~5일 뒤에 취소가 반영됩니다.',
        '무통장 입금은 고객이 알려 준 계좌로 영업일 기준 1~3일 안에 돌려드립니다.',
      ].join('\n'),
    },
    {
      id: 'kb.product-faq',
      title: '상품 · 재고 안내',
      body: [
        '품절된 상품은 상품 페이지의 재입고 알림을 신청하면 다시 들어올 때 알려 드립니다.',
        '상품 번호는 상품 페이지 주소의 product_no 값입니다.',
        '상품 사양 · 사이즈는 상품 페이지의 상세 설명을 확인해 주세요.',
      ].join('\n'),
    },
    {
      id: 'kb.shopping',
      title: '쇼핑몰 이용 안내',
      body: [
        '결제는 신용카드 · 무통장 입금 · 간편결제로 할 수 있습니다.',
        '일정 금액 이상 사면 배송비가 무료입니다. 기준 금액은 상점 공지를 확인해 주세요.',
        '회원 등급과 적립금 혜택은 마이페이지에서 확인할 수 있습니다.',
      ].join('\n'),
    },
  ],
} satisfies ProcedureBookDefinitionInput;
