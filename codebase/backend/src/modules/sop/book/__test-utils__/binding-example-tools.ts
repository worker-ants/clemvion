import type { ProcedureBookDefinitionInput } from '../procedure-book-definition.schema';

/**
 * 바인딩 검사 테스트가 함께 쓰는 도구 계약 픽스처. `procedure-book-check-bindings.spec.ts` 와
 * `procedure-book-binding-metadata.spec.ts` 가 쓴다.
 */

/** 정규형이 되기 전의 도구 계약. 테스트가 고친 뒤 `normalizeProcedureBookDefinition` 으로 정규형을 만든다. */
export type ToolFixture = NonNullable<
  ProcedureBookDefinitionInput['tools']
>[number];
export type BindingFixture = NonNullable<ToolFixture['binding']>;
export type HttpBindingFixture = Extract<BindingFixture, { service: 'http' }>;
export type EmailBindingFixture = Extract<BindingFixture, { service: 'email' }>;
export type WebhookBindingFixture = Extract<
  BindingFixture,
  { service: 'webhook' }
>;
export type McpBindingFixture = Extract<BindingFixture, { service: 'mcp' }>;
/** Cafe24 · MakeShop 바인딩 */
export type OperationBindingFixture = Extract<
  BindingFixture,
  { service: 'cafe24' | 'makeshop' }
>;

/**
 * NERV `CLE-SOP-BOOK-SCHEMA-BINDING` 「예시」의 주문 조회 · 반품 요청 · 상품 조회 계약. 모두 Cafe24 바인딩이다.
 * 부를 때마다 새 객체를 만들므로 테스트가 고쳐도 다른 테스트에 번지지 않는다.
 */
export function bindingExampleTools(): ToolFixture[] {
  return [
    // 주문 조회: 응답 경로로 소유자를 확인한다.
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
    // 반품 요청: 쓰기 operation · 사전 조회 · 배열 입력.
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
    // 상품 조회: 고객을 가리지 않는다.
    {
      id: 'products.get',
      type: 'read',
      access: 'public',
      input: { 상품번호: { kind: 'number' } },
      output: { 상품명: { kind: 'string' }, 판매가: { kind: 'string' } },
      binding: {
        service: 'cafe24',
        operation: 'product_get',
        params: { product_no: '$input.상품번호' },
        output: { 상품명: 'product.product_name', 판매가: 'product.price' },
      },
    },
  ];
}
