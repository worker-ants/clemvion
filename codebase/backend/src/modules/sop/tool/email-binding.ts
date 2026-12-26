import type { EmailOpMessage } from '../../../nodes/integration/_ops/integration-ops.types';
import { bindingOperationName, type ProcedureBookBinding } from '../book';
import { isEmailRecipient } from '../book/email-recipient';
import {
  type BindingAdapter,
  type BindingTargetOptions,
  writeIdempotencyKey,
} from './binding-adapter';
import {
  inputFieldOf,
  PRINCIPAL_USER_ID_EXPRESSION,
  resolveValueExpression,
  SopBindingInputError,
  SopBindingInvalidError,
  stringifyScalar,
  type ValueExpressionContext,
} from './value-expression';

/**
 * 이메일 바인딩의 메일 조립. 정본은 NERV `CLE-SOP-TOOL-SERVICE-MSG` 「이메일 바인딩」이다. 보내는 일은 실행 층이 한다.
 */

export type EmailBinding = Extract<ProcedureBookBinding, { service: 'email' }>;

/** 메일 하나의 제목 또는 본문 */
type EmailPart = 'subject' | 'text';

/** 통합의 보내는 주소를 바꿔도 같은 action 의 Message-ID 가 달라지지 않게 도메인을 고정한다. */
const MESSAGE_ID_DOMAIN = 'sop.clemvion';

/**
 * 받는 주소. 고정 주소와 조회 응답에서 읽은 입력만 쓴다. 고객이 적었거나 모델이 만든 주소로는 보내지 않는다. 고객이 적은
 * 주소는 조회로 확인돼 출처가 `api` 가 됐어도 쓰지 않는다. 값이 없는 선택 입력은 빼고 같은 주소는 하나로 줄인다.
 */
function buildRecipients(
  binding: EmailBinding,
  ctx: ValueExpressionContext,
): string[] {
  const recipients = new Set<string>();
  for (const expression of binding.params.to) {
    const field = inputFieldOf(expression);
    if (field === null) {
      recipients.add(fixedRecipient(expression, ctx));
      continue;
    }
    const resolved = resolveValueExpression(expression, ctx);
    if (resolved.kind === 'absent') continue;
    if (!ctx.responseInputs?.has(field)) {
      throw new SopBindingInputError(field, 'recipient_source');
    }
    if (!isEmailRecipient(resolved.value)) {
      throw new SopBindingInputError(field, 'recipient_format');
    }
    recipients.add(resolved.value);
  }
  if (recipients.size === 0) {
    throw new SopBindingInputError('to', 'recipient_missing');
  }
  return [...recipients];
}

/** 바인딩에 적힌 고정 주소. 회원 ID 는 주소처럼 생겼어도 쓰지 않는다. 형식은 승인 검사가 먼저 본다. */
function fixedRecipient(
  expression: EmailBinding['params']['to'][number],
  ctx: ValueExpressionContext,
): string {
  if (expression !== PRINCIPAL_USER_ID_EXPRESSION) {
    const resolved = resolveValueExpression(expression, ctx);
    if (resolved.kind === 'value' && isEmailRecipient(resolved.value)) {
      return resolved.value;
    }
  }
  throw new SopBindingInvalidError('fixed recipient is not an email address');
}

/** 제목 또는 본문. 값이 없거나 빈칸뿐이면 보내지 않는다. */
function buildPart(
  binding: EmailBinding,
  part: EmailPart,
  ctx: ValueExpressionContext,
): string {
  const expression = binding.params[part];
  const resolved = resolveValueExpression(expression, ctx);
  const text = resolved.kind === 'value' ? stringifyScalar(resolved.value) : '';
  if (text.trim() === '') {
    throw new SopBindingInputError(inputFieldOf(expression) ?? part, 'empty');
  }
  return text;
}

/**
 * 실행 층에 넘길 메일 한 통을 만든다.
 *
 * @throws SopBindingInputError 받는 주소의 출처나 형식이 맞지 않다, 남은 주소가 없다, 제목이나 본문이 비었다
 * @throws SopBindingInvalidError 승인 검사가 거르는 바인딩 결함
 */
export function buildEmailMessage(
  binding: EmailBinding,
  ctx: ValueExpressionContext,
  options: BindingTargetOptions,
): EmailOpMessage {
  return {
    to: buildRecipients(binding, ctx),
    subject: buildPart(binding, 'subject', ctx).replace(/[\r\n]+/g, ' '),
    text: buildPart(binding, 'text', ctx),
    messageId: `<${writeIdempotencyKey(options)}@${MESSAGE_ID_DOMAIN}>`,
  };
}

/** 이메일 바인딩 어댑터. 응답 경로의 뿌리는 실행 층이 돌려준 `{ messageId, accepted, rejected }` 다. */
export const emailBindingAdapter: BindingAdapter<EmailBinding> = (binding) => ({
  operation: bindingOperationName(binding),
  operationWrite: true,
  mocksReadInDryRun: true,
  scopeOperation: null,
  mainWriteContext: {},
  buildTarget: (ctx, options) => ({
    service: 'email',
    message: buildEmailMessage(binding, ctx, options),
  }),
  readBody: (raw) => ({ ok: true, body: raw }),
});
