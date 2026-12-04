/**
 * `runOperationNode` 단위 테스트. 실행 층은 `OpCall` 대역으로 바꾸고 호출 순서 · 예외 변환 · 출력 모양만 본다.
 * 실제 operation 과 활동 로그 동작은 `ops-pin/*.pin.spec.ts` 와 `_ops/integration-ops.spec.ts` 가 본다.
 */
import type { Integration } from '../../../modules/integrations/entities/integration.entity';
import type { IntegrationOps } from '../_ops/integration-ops';
import type {
  OpCall,
  OpFailure,
  OpResponse,
} from '../_ops/integration-ops.types';
import {
  makeAbortError,
  makeDryRunContext,
  makeNodeContext,
} from '../ops-pin/__test-utils__/ops-pin-fixtures';
import { IntegrationError } from './integration-error';
import { type OperationNodeRun, runOperationNode } from './operation-node';

const INTEGRATION = { id: 'int-1' } as Integration;

function failed(overrides: Partial<OpFailure> = {}): OpFailure {
  return {
    kind: 'failed',
    code: 'X_FAILED',
    message: 'boom',
    requestSent: false,
    ...overrides,
  };
}

interface Stub {
  order: string[];
  call: jest.Mocked<OpCall>;
  ops: IntegrationOps;
  begin: jest.Mock;
}

/** 호출 순서를 `order` 에 쌓는 `OpCall` 대역. 기본은 모두 통과하는 성공 호출이다. */
function makeStub(
  overrides: {
    mock?: boolean;
    begin?: OpCall | OpFailure;
    validate?: OpFailure | null;
    attach?: OpFailure | null;
    send?: OpResponse | OpFailure | (() => never);
  } = {},
): Stub {
  const order: string[] = [];
  const call = {
    api: { label: 'cafe24.product.product_get', method: 'GET', path: 'p' },
    effect: 'read',
    shouldMock: jest.fn(() => {
      order.push('shouldMock');
      return overrides.mock ?? false;
    }),
    preview: jest.fn(() => ({ operation: 'product_get', method: 'GET' })),
    validate: jest.fn(() => {
      order.push('validate');
      return Promise.resolve(overrides.validate ?? null);
    }),
    attach: jest.fn(() => {
      order.push('attach');
      return Promise.resolve(overrides.attach ?? null);
    }),
    send: jest.fn(() => {
      order.push('send');
      const value = overrides.send ?? {
        kind: 'response',
        status: 200,
        body: { ok: true },
        meta: { callLimit: 3 },
        durationMs: 1,
      };
      if (typeof value === 'function') return Promise.resolve(value());
      return Promise.resolve(value);
    }),
  } as unknown as jest.Mocked<OpCall>;
  const begin = jest.fn(() => {
    order.push('begin');
    return overrides.begin ?? call;
  });
  return { order, call, begin, ops: { begin } as unknown as IntegrationOps };
}

function makeRun(
  stub: Stub,
  overrides: Partial<OperationNodeRun> = {},
): OperationNodeRun & { acquire: jest.Mock } {
  const acquire = jest.fn(() => {
    stub.order.push('acquire');
    return Promise.resolve(INTEGRATION);
  });
  return {
    ops: stub.ops,
    service: 'cafe24',
    resource: 'product',
    operationId: 'product_get',
    fields: { product_no: 7 },
    pagination: undefined,
    echo: { echoed: true },
    context: makeNodeContext(),
    started: Date.now(),
    acquire,
    ...overrides,
  } as OperationNodeRun & { acquire: jest.Mock };
}

describe('runOperationNode', () => {
  describe('호출 순서', () => {
    it('begin → shouldMock → validate → acquire → attach → send 다', async () => {
      const stub = makeStub();
      await runOperationNode(makeRun(stub));
      expect(stub.order).toEqual([
        'begin',
        'shouldMock',
        'validate',
        'acquire',
        'attach',
        'send',
      ]);
    });

    it('모의 판정이 validate 보다 먼저다. 필수 필드가 빠져도 dry-run 에서는 모의 출력을 낸다', async () => {
      const stub = makeStub({
        mock: true,
        validate: failed({ code: 'CAFE24_MISSING_FIELDS' }),
      });
      const out = await runOperationNode(
        makeRun(stub, { context: makeDryRunContext() }),
      );
      expect(out.port).toBe('success');
      expect(stub.call.validate).not.toHaveBeenCalled();
      expect(stub.order).toEqual(['begin', 'shouldMock']);
    });

    it('모의 출력은 통합을 얻지 않고 attach · send 도 부르지 않는다', async () => {
      const stub = makeStub({ mock: true });
      const run = makeRun(stub, { context: makeDryRunContext() });
      const out = await runOperationNode(run);
      expect(run.acquire).not.toHaveBeenCalled();
      expect(stub.call.attach).not.toHaveBeenCalled();
      expect(stub.call.send).not.toHaveBeenCalled();
      expect(out).toEqual({
        config: { echoed: true },
        output: {
          _dryRun: true,
          skippedReason: 'dry-run mode',
          wouldHaveCalled: {
            kind: 'cafe24',
            operation: 'product_get',
            method: 'GET',
          },
        },
        meta: { statusCode: 0, durationMs: expect.any(Number) },
        port: 'success',
      });
    });

    it('dry-run 맥락이면 dryRun 을 writes 로, 아니면 off 로 begin 에 넘긴다', async () => {
      const on = makeStub();
      await runOperationNode(makeRun(on, { context: makeDryRunContext() }));
      expect(on.begin.mock.calls[0][1]).toMatchObject({ dryRun: 'writes' });
      const off = makeStub();
      await runOperationNode(makeRun(off));
      expect(off.begin.mock.calls[0][1]).toMatchObject({ dryRun: 'off' });
    });
  });

  describe('성공 출력', () => {
    it('응답 본문을 response 에 싣고 상태 코드와 호출 한도 값을 meta 에 싣는다', async () => {
      const out = await runOperationNode(makeRun(makeStub()));
      expect(out).toEqual({
        config: { echoed: true },
        output: { response: { ok: true } },
        meta: {
          statusCode: 200,
          durationMs: expect.any(Number),
          callLimit: 3,
        },
        port: 'success',
      });
    });
  });

  describe('실패 출력', () => {
    it('begin 실패는 error 포트로 낸다. details 에 resource · operation 이 든다', async () => {
      const stub = makeStub({
        begin: failed({ code: 'CAFE24_UNKNOWN_OPERATION', message: 'nope' }),
      });
      const out = await runOperationNode(makeRun(stub));
      expect(out).toEqual({
        config: { echoed: true },
        output: {
          error: {
            code: 'CAFE24_UNKNOWN_OPERATION',
            message: 'nope',
            details: { resource: 'product', operation: 'product_get' },
          },
        },
        meta: { statusCode: 0, durationMs: expect.any(Number) },
        port: 'error',
      });
    });

    it('validate 실패는 통합을 얻지 않고 끝난다', async () => {
      const stub = makeStub({ validate: failed({ code: 'V' }) });
      const run = makeRun(stub);
      const out = await runOperationNode(run);
      expect(out.port).toBe('error');
      expect(run.acquire).not.toHaveBeenCalled();
    });

    it('attach 실패는 send 를 부르지 않는다', async () => {
      const stub = makeStub({ attach: failed({ code: 'A' }) });
      const out = await runOperationNode(makeRun(stub));
      expect(out.port).toBe('error');
      expect(stub.call.send).not.toHaveBeenCalled();
    });

    it('응답이 있는 실패는 response · 상태 코드 · 서비스 사실 · meta 를 싣는다', async () => {
      const stub = makeStub({
        send: failed({
          code: 'CAFE24_RATE_LIMITED',
          message: 'slow down',
          requestSent: true,
          status: 429,
          response: { error: 'limit' },
          details: { statusCode: 429, mallId: 'm1' },
          meta: { callLimit: 0 },
        }),
      });
      const out = await runOperationNode(makeRun(stub));
      expect(out).toEqual({
        config: { echoed: true },
        output: {
          response: { error: 'limit' },
          error: {
            code: 'CAFE24_RATE_LIMITED',
            message: 'slow down',
            details: {
              resource: 'product',
              operation: 'product_get',
              statusCode: 429,
              mallId: 'm1',
            },
          },
        },
        meta: {
          statusCode: 429,
          durationMs: expect.any(Number),
          callLimit: 0,
        },
        port: 'error',
      });
    });

    it('응답이 없는 실패는 response 키가 없고 meta.statusCode 가 0 이다', async () => {
      const stub = makeStub({ send: failed({ requestSent: true }) });
      const out = await runOperationNode(makeRun(stub));
      expect(out.output).not.toHaveProperty('response');
      expect(out.meta).toMatchObject({ statusCode: 0 });
    });
  });

  describe('예외', () => {
    it('acquire 의 IntegrationError 는 그 코드로 error 포트 출력이 된다', async () => {
      const stub = makeStub();
      const run = makeRun(stub, {
        acquire: jest.fn(() =>
          Promise.reject(new IntegrationError('INTEGRATION_NOT_FOUND', 'gone')),
        ),
      });
      const out = await runOperationNode(run);
      expect(out.port).toBe('error');
      expect(out.output).toMatchObject({
        error: { code: 'INTEGRATION_NOT_FOUND', message: 'gone' },
      });
      expect(stub.call.attach).not.toHaveBeenCalled();
    });

    it('acquire 의 일반 Error 는 INTEGRATION_CALL_FAILED 다', async () => {
      const run = makeRun(makeStub(), {
        acquire: jest.fn(() => Promise.reject(new Error('db down'))),
      });
      const out = await runOperationNode(run);
      expect(out.output).toMatchObject({
        error: { code: 'INTEGRATION_CALL_FAILED', message: 'db down' },
      });
    });

    it('Error 가 아닌 던진 값은 문자열로 바꾼다', async () => {
      const run = makeRun(makeStub(), {
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        acquire: jest.fn(() => Promise.reject('plain')),
      });
      const out = await runOperationNode(run);
      expect(out.output).toMatchObject({
        error: { code: 'INTEGRATION_CALL_FAILED', message: 'plain' },
      });
    });

    it('취소(AbortError)는 출력으로 바꾸지 않고 다시 던진다', async () => {
      const abort = makeAbortError();
      const run = makeRun(makeStub(), {
        acquire: jest.fn(() => Promise.reject(abort)),
      });
      await expect(runOperationNode(run)).rejects.toBe(abort);
    });

    it('send 중의 취소도 다시 던진다', async () => {
      const abort = makeAbortError();
      const stub = makeStub({
        send: () => {
          throw abort;
        },
      });
      await expect(runOperationNode(makeRun(stub))).rejects.toBe(abort);
    });
  });
});
