import type { ProcedureBookBinding } from '../book';
import {
  bindingUsesPrincipal,
  resolveBindingJson,
  resolveValueExpression,
  SopBindingInvalidError,
  type ValueExpressionContext,
} from './value-expression';

function ctx(
  input: Record<string, unknown>,
  principalUserId: string | null = 'member-1',
  fields: string[] = ['orderId', 'note', 'qty'],
): ValueExpressionContext {
  return { inputFields: new Set(fields), input, principalUserId };
}

describe('resolveValueExpression', () => {
  it('puts literals as written', () => {
    expect(resolveValueExpression('return', ctx({}))).toEqual({
      kind: 'value',
      value: 'return',
    });
    expect(resolveValueExpression(3, ctx({}))).toEqual({
      kind: 'value',
      value: 3,
    });
    expect(resolveValueExpression(false, ctx({}))).toEqual({
      kind: 'value',
      value: false,
    });
  });

  it('unescapes a leading $$ into a literal $', () => {
    expect(resolveValueExpression('$$input.orderId', ctx({}))).toEqual({
      kind: 'value',
      value: '$input.orderId',
    });
  });

  it('reads $input fields and reports absent optional inputs', () => {
    const c = ctx({ orderId: 'A-1' });
    expect(resolveValueExpression('$input.orderId', c)).toEqual({
      kind: 'value',
      value: 'A-1',
    });
    expect(resolveValueExpression('$input.note', c)).toEqual({
      kind: 'absent',
    });
  });

  it('rejects $input fields that the contract does not declare', () => {
    expect(() => resolveValueExpression('$input.other', ctx({}))).toThrow(
      SopBindingInvalidError,
    );
  });

  it('reads the principal user id', () => {
    expect(resolveValueExpression('$principal.userId', ctx({}))).toEqual({
      kind: 'value',
      value: 'member-1',
    });
    expect(() =>
      resolveValueExpression('$principal.userId', ctx({}, null)),
    ).toThrow(SopBindingInvalidError);
  });

  it('rejects other $ forms', () => {
    expect(() => resolveValueExpression('$principal.email', ctx({}))).toThrow(
      SopBindingInvalidError,
    );
    expect(() => resolveValueExpression('$env.SECRET', ctx({}))).toThrow(
      SopBindingInvalidError,
    );
  });
});

describe('resolveBindingJson', () => {
  it('resolves leaves and drops absent keys and array elements', () => {
    const resolved = resolveBindingJson(
      {
        order: '$input.orderId',
        note: '$input.note',
        items: [{ qty: '$input.qty', memo: '$input.note' }, '$input.note'],
        member: '$principal.userId',
      },
      ctx({ orderId: 'A-1', qty: 2 }),
    );
    expect(resolved).toEqual({
      kind: 'value',
      value: {
        order: 'A-1',
        items: [{ qty: 2 }],
        member: 'member-1',
      },
    });
  });
});

describe('bindingUsesPrincipal', () => {
  const http = (params: object): ProcedureBookBinding =>
    ({
      service: 'http',
      method: 'POST',
      path: '/orders',
      params,
    }) as ProcedureBookBinding;

  it('finds $principal.userId in path, query, body leaves', () => {
    expect(
      bindingUsesPrincipal(http({ query: { m: '$principal.userId' } })),
    ).toBe(true);
    expect(
      bindingUsesPrincipal(http({ body: { a: [{ b: '$principal.userId' }] } })),
    ).toBe(true);
    expect(bindingUsesPrincipal(http({ path: { id: '$input.orderId' } }))).toBe(
      false,
    );
  });

  it('does not count an escaped $$principal.userId', () => {
    expect(
      bindingUsesPrincipal(http({ body: { a: '$$principal.userId' } })),
    ).toBe(false);
  });

  it('looks at operation params for service bindings', () => {
    expect(
      bindingUsesPrincipal({
        service: 'cafe24',
        operation: 'orders_list',
        params: { member_id: '$principal.userId' },
      } as ProcedureBookBinding),
    ).toBe(true);
  });

  it('looks at every value of an email and a webhook binding', () => {
    const email = (params: object): ProcedureBookBinding =>
      ({
        service: 'email',
        params: { to: ['a@shop.example'], subject: 's', text: 't', ...params },
      }) as ProcedureBookBinding;
    expect(bindingUsesPrincipal(email({}))).toBe(false);
    for (const params of [
      { to: ['a@shop.example', '$principal.userId'] },
      { subject: '$principal.userId' },
      { text: '$principal.userId' },
    ]) {
      expect(bindingUsesPrincipal(email(params))).toBe(true);
    }
    const webhook = (body: object): ProcedureBookBinding =>
      ({ service: 'webhook', params: { body } }) as ProcedureBookBinding;
    expect(bindingUsesPrincipal(webhook({ a: '$input.orderId' }))).toBe(false);
    expect(bindingUsesPrincipal(webhook({ a: [['$principal.userId']] }))).toBe(
      true,
    );
  });

  it('looks at every argument of an MCP binding', () => {
    const mcp = (extra: object): ProcedureBookBinding =>
      ({ service: 'mcp', operation: 'find', ...extra }) as ProcedureBookBinding;
    expect(bindingUsesPrincipal(mcp({}))).toBe(false);
    expect(bindingUsesPrincipal(mcp({ params: { a: '$input.orderId' } }))).toBe(
      false,
    );
    expect(
      bindingUsesPrincipal(
        mcp({ params: { a: { b: ['$principal.userId'] } } }),
      ),
    ).toBe(true);
    // 규격 사본과 응답 예시에 적힌 글은 값 식이 아니다.
    expect(
      bindingUsesPrincipal(
        mcp({
          inputSchema: { description: '$principal.userId' },
          responseExample: '$principal.userId',
        }),
      ),
    ).toBe(false);
  });
});
