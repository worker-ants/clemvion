import { readResponsePath } from './response-path';
import { SopBindingInvalidError } from './value-expression';

const body = {
  customerId: 'c-1',
  order: { customer: { id: 'm-1' } },
  items: [{ status: 'paid' }, { status: null }],
  data: { list: [[], [], ['x']] },
  zero: 0,
  'a.b': 'dotted',
};

describe('readResponsePath', () => {
  it.each([
    ['', body],
    ['customerId', 'c-1'],
    ['order.customer.id', 'm-1'],
    ['items[0].status', 'paid'],
    ['data.list[2][0]', 'x'],
    ['zero', 0],
  ])('reads %p', (path, value) => {
    expect(readResponsePath(body, path)).toEqual({ found: true, value });
  });

  it.each([
    'missing',
    'Order.customer.id',
    'items[5].status',
    'items[1].status',
    'customerId.length',
    'items.status',
    'order[0]',
  ])('treats %p as absent', (path) => {
    expect(readResponsePath(body, path)).toEqual({ found: false });
  });

  it('treats a null root as absent', () => {
    expect(readResponsePath(null, '')).toEqual({ found: false });
  });

  it('does not read inherited properties', () => {
    expect(readResponsePath({}, 'toString')).toEqual({ found: false });
    expect(readResponsePath({ a: {} }, 'a.constructor')).toEqual({
      found: false,
    });
  });

  it.each(['a..b', '[0]', 'a[x]', 'a[-1]', 'a.', 'a[0]b'])(
    'rejects malformed path %p',
    (path) => {
      expect(() => readResponsePath(body, path)).toThrow(
        SopBindingInvalidError,
      );
    },
  );
});
