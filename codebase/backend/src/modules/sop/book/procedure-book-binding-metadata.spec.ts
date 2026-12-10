import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import { listAllCafe24Operations } from '../../../nodes/integration/cafe24/metadata';
import { listAllMakeshopOperations } from '../../../nodes/integration/makeshop/metadata';
import { createBindingOperationLookup } from './procedure-book-binding-metadata';
import { checkProcedureBookBindings } from './procedure-book-check-bindings';
import { normalizeProcedureBookDefinition } from './procedure-book-definition';

/**
 * 서버 메타데이터로 만든 바인딩 lookup. 근거: NERV `CLE-SOP-BOOK-CHECK` 「메타데이터」.
 * 입력 필드는 Cafe24 · MakeShop 메타데이터에서, effect · responseFields 는 공통 실행 층 설명에서 읽는다.
 */
describe('createBindingOperationLookup', () => {
  const ops = new IntegrationOps();
  const lookup = createBindingOperationLookup(ops);

  it('스펙 「예시」의 주문 조회 · 반품 요청 · 상품 조회 바인딩은 지금 메타데이터로 발견이 없다', () => {
    const result = normalizeProcedureBookDefinition({
      formatVersion: 1,
      tools: [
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
            owner: {
              check: 'orders.get',
              params: { 주문번호: '$input.주문번호' },
            },
          },
        },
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
      ],
    });
    if (!result.ok) throw new Error(JSON.stringify(result.errors));
    expect(
      checkProcedureBookBindings(result.definition, lookup).issues,
    ).toEqual([]);
  });

  it('순수 모듈의 index.ts 는 이 어댑터를 내보내지 않는다(통합 노드 모듈 의존을 끌고 오지 않는다)', () => {
    const index = readFileSync(join(__dirname, 'index.ts'), 'utf8');
    expect(index).not.toMatch(
      /from\s+['"]\.\/procedure-book-binding-metadata['"]/,
    );
  });

  it('effect 와 responseFields 는 공통 실행 층 설명과 같다', () => {
    const cafe24 = listAllCafe24Operations();
    const makeshop = listAllMakeshopOperations();
    expect(cafe24.length).toBeGreaterThan(0);
    expect(makeshop.length).toBeGreaterThan(0);
    for (const { operation } of cafe24) {
      const info = lookup.describe('cafe24', operation.id);
      const description = ops.describe('cafe24', operation.id);
      expect(info).not.toBeNull();
      expect(description).not.toBeNull();
      expect(info?.effect).toBe(description?.effect);
      expect(info?.responseFields).toEqual(description?.responseFields);
    }
    for (const { operation } of makeshop) {
      const info = lookup.describe('makeshop', operation.id);
      const description = ops.describe('makeshop', operation.id);
      expect(info).not.toBeNull();
      expect(description).not.toBeNull();
      expect(info?.effect).toBe(description?.effect);
      // 1단계 MakeShop 에는 응답 필드 목록이 없다.
      expect(info?.responseFields).toBeUndefined();
    }
  });

  it('입력 필드 · 필수 입력 · 별도 승인 표시는 operation 메타데이터에서 읽는다', () => {
    const [restricted, plain] = [true, false].map((wanted) =>
      listAllCafe24Operations().find(
        ({ operation }) =>
          (operation.restrictedApproval !== undefined) === wanted,
      ),
    );
    expect(restricted && plain).toBeTruthy();
    const restrictedInfo = lookup.describe('cafe24', restricted!.operation.id);
    expect(restrictedInfo?.restrictedApproval).toBe(true);
    expect(restrictedInfo?.fields).toBe(restricted!.operation.fields);
    expect(restrictedInfo?.requiredFields).toBe(
      restricted!.operation.requiredFields,
    );
    expect(
      lookup.describe('cafe24', plain!.operation.id)?.restrictedApproval,
    ).toBe(false);
  });

  it('조건부 필수 입력은 oneOf · allOrNone 만 옮긴다', () => {
    const withValueConstraint = listAllCafe24Operations().find(
      ({ operation }) =>
        (operation.constraints ?? []).some(
          (constraint) =>
            constraint.kind === 'implies' || constraint.kind === 'impliesValue',
        ),
    );
    expect(withValueConstraint).toBeDefined();
    const { operation } = withValueConstraint!;
    expect(lookup.describe('cafe24', operation.id)?.constraints).toEqual(
      (operation.constraints ?? [])
        .filter(
          (constraint) =>
            constraint.kind === 'oneOf' || constraint.kind === 'allOrNone',
        )
        .map((constraint) => ({
          kind: constraint.kind,
          fields: 'fields' in constraint ? constraint.fields : [],
        })),
    );
  });

  it('모르는 operation 과 다른 서비스의 operation 은 null 이다', () => {
    const makeshopId = listAllMakeshopOperations()[0].operation.id;
    expect(lookup.describe('cafe24', 'no_such_operation')).toBeNull();
    expect(lookup.describe('makeshop', 'order_get')).toBeNull();
    expect(lookup.describe('cafe24', makeshopId)).toBeNull();
  });
});
