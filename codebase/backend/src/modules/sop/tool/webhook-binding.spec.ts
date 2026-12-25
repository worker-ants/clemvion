import type { WebhookOpTarget } from '../../../nodes/integration/_ops/integration-ops.types';
import { idempotencyKeyOf } from './sop-tool-keys';
import {
  SopBindingInvalidError,
  type ValueExpressionContext,
} from './value-expression';
import { type WebhookBinding, webhookBindingAdapter } from './webhook-binding';

/** 웹훅 바인딩 어댑터(`CLE-SOP-TOOL-SERVICE-MSG` 「웹훅 바인딩」) 단위 테스트. */

const actionKey = {
  executionId: 'e-1',
  nodeId: 'n-1',
  caseId: 'c-1',
  pendingActionId: 'p-1',
};

const ctx: ValueExpressionContext = {
  inputFields: new Set(['접수번호', '태그']),
  input: { 접수번호: 'T-1' },
  principalUserId: 'member-1',
};

function binding(overrides: Partial<WebhookBinding> = {}): WebhookBinding {
  return {
    service: 'webhook',
    params: { body: { ticket: '$input.접수번호' } },
    ...overrides,
  };
}

function resolved(value: WebhookBinding) {
  const found = webhookBindingAdapter(value);
  if (found === null) throw new Error('binding did not resolve');
  return found;
}

function targetOf(value: WebhookBinding): WebhookOpTarget {
  return resolved(value).buildTarget(ctx, {
    write: true,
    actionKey,
  }) as WebhookOpTarget;
}

describe('webhookBindingAdapter', () => {
  it('operation 은 send 이고 늘 쓰기다', () => {
    expect(resolved(binding())).toMatchObject({
      operation: 'send',
      operationWrite: true,
      scopeOperation: null,
      mainWriteContext: {},
    });
  });

  it('본문의 값 식을 풀고 실행 키로 Idempotency-Key 를 만든다', () => {
    const body = {
      event: 'ticket.created',
      ticket: '$input.접수번호',
      member: '$principal.userId',
      tags: ['cs', '$input.태그', { note: '$input.태그' }],
      price: '$$5',
    };
    expect(targetOf(binding({ params: { body } }))).toEqual({
      service: 'webhook',
      body: {
        event: 'ticket.created',
        ticket: 'T-1',
        member: 'member-1',
        tags: ['cs', {}],
        price: '$5',
      },
      idempotencyKey: idempotencyKeyOf(actionKey),
      readResponseBody: false,
    });
  });

  it.each([
    ['출력 매핑이 있으면', { output: { 번호: 'id' } }, true],
    [
      '행 매핑이 있으면',
      { rows: { path: 'items', fields: { 번호: 'id' } } },
      true,
    ],
    ['빈 출력 매핑이면', { output: {} }, false],
  ])('%s 응답 본문을 읽는지가 %s 다', (_label, overrides, reads) => {
    expect(targetOf(binding(overrides)).readResponseBody).toBe(reads);
  });

  it('실행 키가 없으면 바인딩 결함이다', () => {
    expect(() => resolved(binding()).buildTarget(ctx, { write: true })).toThrow(
      SopBindingInvalidError,
    );
  });

  it('응답 본문은 HTTP 바인딩과 같은 규칙으로 읽는다', () => {
    const { readBody } = resolved(binding());
    expect(readBody('{"id":1}')).toEqual({ ok: true, body: { id: 1 } });
    expect(readBody('')).toEqual({ ok: true, body: {} });
    expect(readBody(undefined)).toEqual({ ok: true, body: {} });
    expect(readBody('ok')).toEqual({ ok: false });
  });
});
