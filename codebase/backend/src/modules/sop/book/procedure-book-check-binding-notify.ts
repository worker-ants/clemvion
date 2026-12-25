import { isEmailRecipient } from './email-recipient';
import {
  checkEffect,
  checkOutputMapping,
  checkValueExpressions,
} from './procedure-book-check-binding-common';
import {
  type EmailBinding,
  INPUT_EXPRESSION_PREFIX,
  type ToolCheck,
  type WebhookBinding,
} from './procedure-book-check-binding-context';
import {
  checkEmailResultPaths,
  checkResponseExample,
} from './procedure-book-check-binding-example';
import { checkOwner } from './procedure-book-check-binding-owner';
import { PRINCIPAL_USER_ID_PARAM } from './procedure-book-check-context';
import type { ValueExpression } from './procedure-book-definition.schema';
import { readsBindingResponse } from './procedure-book-response-path';

/**
 * 이메일 · 웹훅 바인딩 검사. 근거: NERV `CLE-SOP-BOOK-CHECK` 「바인딩 검사」 · 「이메일과 웹훅」.
 * 두 바인딩은 늘 밖으로 보내므로 상태를 바꾸는 계약에만 묶는다(`binding-side-effect`).
 */

/** 이메일 바인딩 하나를 본다. */
export function checkEmailBinding(t: ToolCheck, binding: EmailBinding): void {
  const { to, subject, text } = binding.params;
  to.forEach((recipient, index) => {
    const at = `binding.params.to[${index}]`;
    checkValueExpressions(t, recipient, at);
    checkRecipient(t, recipient, at);
  });
  for (const [field, value] of Object.entries({ subject, text })) {
    const at = `binding.params.${field}`;
    checkValueExpressions(t, value, at);
    if (inputFieldOf(t, value)?.optional) {
      t.issues.error(
        'binding-missing-required:optional-email',
        t.at,
        { field },
        at,
      );
    }
  }
  checkEffect(t, true, 'binding.service', 'email');
  checkEmailResultPaths(t, binding);
  checkOutputMapping(t, binding);
  checkOwner(t, binding);
}

/** 웹훅 바인딩 하나를 본다. 응답에서 읽는 출력이 없으면 실행기가 본문을 읽지 않으므로 예시도 보지 않는다. */
export function checkWebhookBinding(
  t: ToolCheck,
  binding: WebhookBinding,
): void {
  for (const [key, value] of Object.entries(binding.params.body)) {
    checkValueExpressions(t, value, `binding.params.body.${key}`);
  }
  checkEffect(t, true, 'binding.service', 'webhook');
  if (readsBindingResponse(binding)) checkResponseExample(t, binding);
  checkOutputMapping(t, binding);
  checkOwner(t, binding);
}

/**
 * 받는 주소 하나. 고정 주소는 형식을, `$input` 은 입력 종류를 본다. 틀린 값 식과 없는 입력은 `checkValueExpressions` 가
 * 알린다. `$input` 값의 출처와 형식은 실행 때 도구 실행기가 본다.
 */
function checkRecipient(
  t: ToolCheck,
  recipient: ValueExpression,
  at: string,
): void {
  if (typeof recipient !== 'string') {
    t.issues.error(
      'binding-email-recipient:not-text',
      t.at,
      { value: String(recipient) },
      at,
    );
    return;
  }
  if (recipient === PRINCIPAL_USER_ID_PARAM) {
    t.issues.error('binding-email-recipient:principal', t.at, {}, at);
    return;
  }
  if (recipient.startsWith('$') && !recipient.startsWith('$$')) {
    const kind = inputFieldOf(t, recipient)?.kind;
    if (kind === 'number' || kind === 'boolean') {
      const field = recipient.slice(INPUT_EXPRESSION_PREFIX.length);
      t.issues.error('binding-email-recipient:input-kind', t.at, { field }, at);
    }
    return;
  }
  const address = recipient.startsWith('$$') ? recipient.slice(1) : recipient;
  if (!isEmailRecipient(address)) {
    t.issues.error('binding-email-recipient:format', t.at, { address }, at);
  }
}

/** 값 식이 가리키는 계약 입력. `$input` 이 아니거나 없는 필드면 `undefined` 다. */
function inputFieldOf(
  t: ToolCheck,
  value: ValueExpression,
): ToolCheck['tool']['input'][string] | undefined {
  if (typeof value !== 'string' || !value.startsWith(INPUT_EXPRESSION_PREFIX)) {
    return undefined;
  }
  const field = value.slice(INPUT_EXPRESSION_PREFIX.length);
  return Object.hasOwn(t.tool.input, field) ? t.tool.input[field] : undefined;
}
