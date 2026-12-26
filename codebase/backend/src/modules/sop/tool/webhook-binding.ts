import { bindingOperationName, type ProcedureBookBinding } from '../book';
import { readsBindingResponse } from '../book/procedure-book-response-path';
import { type BindingAdapter, writeIdempotencyKey } from './binding-adapter';
import { readHttpResponseBody } from './http-binding';
import { resolveBindingJson, SopBindingInvalidError } from './value-expression';

/**
 * 웹훅 바인딩의 본문 조립과 응답 읽기. 정본은 NERV `CLE-SOP-TOOL-SERVICE-MSG` 「웹훅 바인딩」이다.
 * URL · 메서드 · 헤더 · 서명은 실행 층이 통합에서 읽는다.
 */

export type WebhookBinding = Extract<
  ProcedureBookBinding,
  { service: 'webhook' }
>;

/** JSON 객체의 잎을 푼 값은 늘 객체다. */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 웹훅 바인딩 어댑터. 응답에서 출력을 만들지 않으면 실행 층이 본문을 읽지 않는다. */
export const webhookBindingAdapter: BindingAdapter<WebhookBinding> = (
  binding,
) => ({
  operation: bindingOperationName(binding),
  operationWrite: true,
  mocksReadInDryRun: true,
  scopeOperation: null,
  mainWriteContext: {},
  buildTarget: (ctx, options) => {
    const body = resolveBindingJson(binding.params.body, ctx);
    if (body.kind !== 'value' || !isJsonObject(body.value)) {
      throw new SopBindingInvalidError('webhook body is not a JSON object');
    }
    return {
      service: 'webhook',
      body: body.value,
      idempotencyKey: writeIdempotencyKey(options),
      readResponseBody: readsBindingResponse(binding),
    };
  },
  readBody: (raw) => readHttpResponseBody('POST', raw),
});
