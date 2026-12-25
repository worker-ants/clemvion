import { bindingOperationName } from './procedure-book-binding-operation-name';

describe('bindingOperationName', () => {
  it('HTTP 는 메서드와 경로 템플릿이다', () => {
    expect(
      bindingOperationName({
        service: 'http',
        method: 'GET',
        path: '/orders/{orderNo}',
      }),
    ).toBe('GET /orders/{orderNo}');
  });

  it.each(['cafe24', 'makeshop'] as const)(
    '%s 는 operation ID 다',
    (service) => {
      expect(bindingOperationName({ service, operation: 'order_get' })).toBe(
        'order_get',
      );
    },
  );
});
