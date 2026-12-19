import type { ProcedureBookBinding } from '../book';
import type {
  BindingOperationInfo,
  BindingOperationLookup,
} from '../book/procedure-book-binding-operations';
import { createBindingResolver } from './binding-adapters';
import { SopHttpPlaceholderError } from './http-binding';
import {
  SopBindingInvalidError,
  type ValueExpressionContext,
} from './value-expression';

const READ: BindingOperationInfo = {
  fields: { order_id: { type: 'string', location: 'path' } },
  requiredFields: ['order_id'],
  constraints: [],
  effect: 'read',
  restrictedApproval: false,
};

/** 서비스마다 읽기 · 쓰기 operation 하나씩만 아는 메타데이터. */
const lookup: BindingOperationLookup = {
  describe: (service, operation) => {
    if (operation === `${service}_read`) return READ;
    if (operation === `${service}_write`) return { ...READ, effect: 'write' };
    return null;
  },
};

const resolve = createBindingResolver(lookup);

const ctx: ValueExpressionContext = {
  inputFields: new Set(['orderId']),
  input: { orderId: 'A-100' },
  principalUserId: 'member-1',
};

const actionKey = {
  executionId: 'e-1',
  nodeId: 'n-1',
  caseId: 'c-1',
  pendingActionId: 'p-1',
};

function resolved(binding: ProcedureBookBinding) {
  const found = resolve(binding);
  if (found === null) throw new Error('binding did not resolve');
  return found;
}

function operationBinding(
  service: 'cafe24' | 'makeshop',
  operation: string,
): ProcedureBookBinding {
  return { service, operation, params: { order_id: '$input.orderId' } };
}

describe('createBindingResolver', () => {
  describe('HTTP', () => {
    const post = {
      service: 'http',
      method: 'POST',
      path: '/orders/{id}/returns',
      params: { path: { id: '$input.orderId' } },
    } as ProcedureBookBinding;

    it('names the operation by method and path and adds no service rule', () => {
      expect(resolved(post)).toMatchObject({
        operation: 'POST /orders/{id}/returns',
        // 읽기 계약을 POST 에 묶을 수 있다. 메서드만으로 쓰기라고 보지 않는다.
        operationWrite: false,
        scopeOperation: null,
        mainWriteContext: {},
      });
    });

    it('builds a base-url request and declares the effect only for a write contract', () => {
      const write = resolved(post).buildTarget(ctx, { write: true, actionKey });
      expect(write).toMatchObject({
        service: 'http',
        baseUrlOnly: true,
        declaredEffect: 'write',
        request: { method: 'POST', url: '/orders/A-100/returns' },
      });
      const read = resolved(post).buildTarget(ctx, { write: false });
      expect(read).toMatchObject({ service: 'http', baseUrlOnly: true });
      expect(read).not.toHaveProperty('declaredEffect');
    });

    it('reads the body as JSON and reports an unreadable one', () => {
      expect(resolved(post).readBody('{"id":1}')).toEqual({
        ok: true,
        body: { id: 1 },
      });
      expect(resolved(post).readBody('<html>')).toEqual({ ok: false });
    });

    it('throws a placeholder error when the placeholder value is absent', () => {
      // 값이 없는 선택 입력이면 경로를 만들 수 없다. 실행기는 이 오류를 invalid_input 으로 바꾼다.
      const absent: ValueExpressionContext = { ...ctx, input: {} };
      const build = () =>
        resolved(post).buildTarget(absent, { write: true, actionKey });
      expect(build).toThrow(SopHttpPlaceholderError);
      expect(build).toThrow(expect.objectContaining({ placeholder: 'id' }));
    });

    it('throws a binding error when the path placeholder has no param', () => {
      const noParam = { ...post, params: {} } as ProcedureBookBinding;
      expect(() =>
        resolved(noParam).buildTarget(ctx, { write: false }),
      ).toThrow(SopBindingInvalidError);
    });

    it('reads no body from a HEAD response', () => {
      const head = { ...post, method: 'HEAD' } as ProcedureBookBinding;
      expect(resolved(head).readBody('<html>')).toEqual({ ok: true, body: {} });
    });
  });

  describe.each(['cafe24', 'makeshop'] as const)('%s', (service) => {
    it.each([
      ['read', false],
      ['write', true],
    ])(
      'takes the side effect of a %s operation from the metadata',
      (kind, write) => {
        const operation = `${service}_${kind}`;
        expect(resolved(operationBinding(service, operation))).toMatchObject({
          operation,
          operationWrite: write,
        });
      },
    );

    it('builds an operation target from the value expressions', () => {
      const target = resolved(
        operationBinding(service, `${service}_read`),
      ).buildTarget(ctx, { write: false });
      expect(target).toMatchObject({
        service,
        operationId: `${service}_read`,
        params: { order_id: 'A-100' },
      });
    });

    it('reads a parsed body as is and an empty one as an empty object', () => {
      const { readBody } = resolved(
        operationBinding(service, `${service}_read`),
      );
      expect(readBody({ order: 1 })).toEqual({ ok: true, body: { order: 1 } });
      expect(readBody(null)).toEqual({ ok: true, body: {} });
    });

    it('throws a binding error for an input field the metadata does not define', () => {
      const binding: ProcedureBookBinding = {
        service,
        operation: `${service}_read`,
        params: { no_such_field: '$input.orderId' },
      };
      expect(() =>
        resolved(binding).buildTarget(ctx, { write: false }),
      ).toThrow(SopBindingInvalidError);
    });

    it('throws a binding error when a structured value is written for a single-value input', () => {
      const binding: ProcedureBookBinding = {
        service,
        operation: `${service}_read`,
        params: { order_id: ['$input.orderId'] },
      };
      expect(() =>
        resolved(binding).buildTarget(ctx, { write: false }),
      ).toThrow(SopBindingInvalidError);
    });

    it('throws a binding error when a single expression is written for an array input', () => {
      const arrayResolve = createBindingResolver({
        describe: () => ({
          ...READ,
          fields: { order_ids: { type: 'array', location: 'body' } },
          requiredFields: [],
        }),
      });
      const binding: ProcedureBookBinding = {
        service,
        operation: `${service}_read`,
        params: { order_ids: '$input.orderId' },
      };
      const found = arrayResolve(binding);
      if (found === null) throw new Error('binding did not resolve');
      expect(() => found.buildTarget(ctx, { write: false })).toThrow(
        SopBindingInvalidError,
      );
    });

    it('returns null for an operation the metadata does not know', () => {
      expect(resolve(operationBinding(service, 'no_such'))).toBeNull();
    });
  });

  it('checks the scope and turns off the 429 resend for Cafe24 only', () => {
    expect(resolved(operationBinding('cafe24', 'cafe24_write'))).toMatchObject({
      scopeOperation: 'cafe24_write',
      mainWriteContext: { rateLimitRetry: 'off' },
    });
    // 읽기 operation 도 권한 범위는 operation 이름으로 보고 주 호출 문맥은 어댑터 값 그대로다.
    expect(resolved(operationBinding('cafe24', 'cafe24_read'))).toMatchObject({
      scopeOperation: 'cafe24_read',
      mainWriteContext: { rateLimitRetry: 'off' },
    });
    const makeshop = resolved(operationBinding('makeshop', 'makeshop_write'));
    expect(makeshop.scopeOperation).toBeNull();
    expect(makeshop.mainWriteContext).toEqual({});
  });
});
