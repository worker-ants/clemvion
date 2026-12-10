import {
  buildHttpRequest,
  httpOperationLabel,
  parseRetryAfter,
  readHttpResponseBody,
  SopHttpPlaceholderError,
  type HttpBinding,
} from './http-binding';
import { idempotencyKeyOf } from './sop-tool-keys';
import {
  SopBindingInvalidError,
  type ValueExpressionContext,
} from './value-expression';

const actionKey = {
  executionId: 'e-1',
  nodeId: 'n-1',
  caseId: 'c-1',
  pendingActionId: 'p-1',
};

function ctx(input: Record<string, unknown>): ValueExpressionContext {
  return {
    inputFields: new Set(['orderId', 'reason', 'page']),
    input,
    principalUserId: 'member-1',
  };
}

function binding(overrides: Partial<HttpBinding>): HttpBinding {
  return {
    service: 'http',
    method: 'GET',
    path: '/orders/{id}',
    params: { path: { id: '$input.orderId' } },
    ...overrides,
  } as HttpBinding;
}

describe('buildHttpRequest', () => {
  it('builds a relative GET with encoded path and query', () => {
    expect(
      buildHttpRequest(
        binding({
          params: {
            path: { id: '$input.orderId' },
            query: {
              member: '$principal.userId',
              page: '$input.page',
              limit: 10,
            },
          },
        }),
        ctx({ orderId: 'A/100' }),
        { write: false },
      ),
    ).toEqual({
      method: 'GET',
      url: '/orders/A%2F100',
      query: { member: 'member-1', limit: '10' },
      headers: { Accept: 'application/json' },
      responseType: 'text',
    });
  });

  it.each(['', '.', '..'])('rejects placeholder value %p', (value) => {
    expect(() =>
      buildHttpRequest(binding({}), ctx({ orderId: value }), { write: false }),
    ).toThrow(SopHttpPlaceholderError);
  });

  it('rejects an absent placeholder value', () => {
    expect(() =>
      buildHttpRequest(binding({}), ctx({}), { write: false }),
    ).toThrow(SopHttpPlaceholderError);
  });

  it('encodes ?, # and % in a placeholder value', () => {
    const req = buildHttpRequest(binding({}), ctx({ orderId: 'a?b#c%d' }), {
      write: false,
    });
    expect(req.url).toBe('/orders/a%3Fb%23c%25d');
  });

  it('rejects a placeholder with no path param', () => {
    expect(() =>
      buildHttpRequest(binding({ params: {} }), ctx({ orderId: 'A' }), {
        write: false,
      }),
    ).toThrow(SopBindingInvalidError);
  });

  it('sends a JSON body and an Idempotency-Key for writes', () => {
    const req = buildHttpRequest(
      binding({
        method: 'POST',
        path: '/orders/{id}/returns',
        params: {
          path: { id: '$input.orderId' },
          body: { reason: '$input.reason', memo: '$input.page' },
        },
      }),
      ctx({ orderId: 'A-1', reason: 'broken' }),
      { write: true, actionKey },
    );
    expect(req).toEqual({
      method: 'POST',
      url: '/orders/A-1/returns',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKeyOf(actionKey),
      },
      body: { reason: 'broken' },
      bodyType: 'json',
      responseType: 'text',
    });
  });

  it('refuses a write without an action key', () => {
    expect(() =>
      buildHttpRequest(binding({ method: 'DELETE' }), ctx({ orderId: 'A' }), {
        write: true,
      }),
    ).toThrow(SopBindingInvalidError);
  });

  it('refuses a GET binding with a body', () => {
    expect(() =>
      buildHttpRequest(
        binding({ params: { path: { id: '$input.orderId' }, body: { a: 1 } } }),
        ctx({ orderId: 'A' }),
        { write: false },
      ),
    ).toThrow(SopBindingInvalidError);
  });

  it('labels the operation with method and path template', () => {
    expect(httpOperationLabel(binding({}))).toBe('GET /orders/{id}');
  });
});

describe('readHttpResponseBody', () => {
  it('parses JSON text and treats empty bodies as {}', () => {
    expect(readHttpResponseBody('GET', '{"a":1}')).toEqual({
      ok: true,
      body: { a: 1 },
    });
    expect(readHttpResponseBody('POST', '')).toEqual({ ok: true, body: {} });
    expect(readHttpResponseBody('HEAD', 'ignored')).toEqual({
      ok: true,
      body: {},
    });
  });

  it('reports a non-JSON body', () => {
    expect(readHttpResponseBody('GET', '<html>')).toEqual({ ok: false });
  });
});

describe('parseRetryAfter', () => {
  const now = Date.parse('2026-12-10T00:00:00Z');

  it('reads seconds and HTTP dates', () => {
    expect(parseRetryAfter('3', now)).toBe(3000);
    expect(parseRetryAfter('0', now)).toBe(0);
    expect(parseRetryAfter('1.5', now)).toBe(1500);
    expect(parseRetryAfter('Thu, 10 Dec 2026 00:00:05 GMT', now)).toBe(5000);
  });

  it.each([
    undefined,
    '',
    '-1',
    'soon',
    'Wed, 09 Dec 2026 23:00:00 GMT',
    '9'.repeat(400),
  ])('drops %p', (value) => {
    expect(parseRetryAfter(value, now)).toBeUndefined();
  });
});
