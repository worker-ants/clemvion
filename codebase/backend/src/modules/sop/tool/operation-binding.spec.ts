import type { BindingOperationInfo } from '../book/procedure-book-binding-operations';
import {
  isOperationBinding,
  operationResponseRoot,
  operationTarget,
  resolveOperationParams,
  type OperationBinding,
} from './operation-binding';
import {
  SopBindingInvalidError,
  type ValueExpressionContext,
} from './value-expression';

const info: BindingOperationInfo = {
  fields: {
    order_id: { type: 'string', location: 'path' },
    shop_no: { type: 'number', location: 'query' },
    reason: { type: 'string', location: 'body' },
    items: { type: 'array', location: 'body' },
    request: { type: 'object', location: 'body' },
  },
  requiredFields: ['order_id'],
  constraints: [],
  effect: 'read',
  restrictedApproval: false,
};

function binding(params: OperationBinding['params']): OperationBinding {
  return { service: 'cafe24', operation: 'order_get', params };
}

function ctx(input: Record<string, unknown>): ValueExpressionContext {
  return {
    inputFields: new Set(['orderId', 'itemCode', 'quantity', 'note']),
    input,
    principalUserId: 'member-1',
  };
}

describe('resolveOperationParams', () => {
  it('resolves scalar inputs and literals and drops an absent optional input', () => {
    expect(
      resolveOperationParams(
        binding({
          order_id: '$input.orderId',
          shop_no: 1,
          reason: '$input.note',
        }),
        info,
        ctx({ orderId: 'A-1' }),
      ),
    ).toEqual({ order_id: 'A-1', shop_no: 1 });
  });

  it('resolves every leaf of an array input and drops absent keys inside elements', () => {
    expect(
      resolveOperationParams(
        binding({
          order_id: '$input.orderId',
          items: [
            { order_item_code: '$input.itemCode', quantity: '$input.quantity' },
          ],
        }),
        info,
        ctx({ orderId: 'A-1', itemCode: 'I-1' }),
      ),
    ).toEqual({ order_id: 'A-1', items: [{ order_item_code: 'I-1' }] });
  });

  it('keeps the shape of an object input and unescapes $$ literals', () => {
    expect(
      resolveOperationParams(
        binding({
          order_id: '$input.orderId',
          request: { memo: '$$input.note', count: 2, nested: ['$input.note'] },
        }),
        info,
        ctx({ orderId: 'A-1', note: 'hello' }),
      ),
    ).toEqual({
      order_id: 'A-1',
      request: { memo: '$input.note', count: 2, nested: ['hello'] },
    });
  });

  it.each([
    ['a JSON value on a scalar input', { order_id: ['$input.orderId'] }],
    ['a single expression on an array input', { items: '$input.itemCode' }],
    ['a single expression on an object input', { request: 'literal' }],
    ['a field the operation does not define', { member_id: '$input.orderId' }],
    ['an unknown value expression', { order_id: '$input.missing' }],
  ])('rejects %s as a binding defect', (_label, params) => {
    expect(() =>
      resolveOperationParams(
        binding(params as OperationBinding['params']),
        info,
        ctx({ orderId: 'A-1' }),
      ),
    ).toThrow(SopBindingInvalidError);
  });

  it('does not add pagination values the binding did not write', () => {
    expect(resolveOperationParams(binding(undefined), info, ctx({}))).toEqual(
      {},
    );
  });
});

describe('operationTarget', () => {
  it('builds a read target without pagination or declared effect', () => {
    expect(operationTarget(binding({}), { order_id: 'A-1' }, false)).toEqual({
      service: 'cafe24',
      operationId: 'order_get',
      params: { order_id: 'A-1' },
    });
  });

  it('declares a write for a write contract', () => {
    expect(operationTarget(binding({}), {}, true)).toMatchObject({
      declaredEffect: 'write',
    });
  });
});

describe('operationResponseRoot', () => {
  it.each([
    [undefined, {}],
    [null, {}],
    [{ product: { product_name: 'x' } }, { product: { product_name: 'x' } }],
  ])('turns %p into %p', (body, root) => {
    expect(operationResponseRoot(body)).toEqual(root);
  });
});

describe('isOperationBinding', () => {
  it('tells Cafe24 and MakeShop bindings from HTTP ones', () => {
    expect(isOperationBinding(binding({}))).toBe(true);
    expect(
      isOperationBinding({ service: 'makeshop', operation: 'get-product' }),
    ).toBe(true);
    expect(
      isOperationBinding({ service: 'http', method: 'GET', path: '/x' }),
    ).toBe(false);
  });
});
