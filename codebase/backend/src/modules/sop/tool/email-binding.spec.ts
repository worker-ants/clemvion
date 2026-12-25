import type { EmailOpTarget } from '../../../nodes/integration/_ops/integration-ops.types';
import type { BindingTargetOptions } from './binding-adapter';
import { type EmailBinding, emailBindingAdapter } from './email-binding';
import { idempotencyKeyOf } from './sop-tool-keys';
import type { SopValueSource } from './sop-tool.types';
import {
  SopBindingInputError,
  SopBindingInvalidError,
  type ValueExpressionContext,
} from './value-expression';

/** 이메일 바인딩 어댑터(`CLE-SOP-TOOL-SERVICE-MSG` 「이메일 바인딩」) 단위 테스트. */

const actionKey = {
  executionId: 'e-1',
  nodeId: 'n-1',
  caseId: 'c-1',
  pendingActionId: 'p-1',
};
const write: BindingTargetOptions = { write: true, actionKey };

function ctx(
  input: Record<string, unknown>,
  source: SopValueSource = 'api',
): ValueExpressionContext {
  return {
    inputFields: new Set(['이메일', '제목', '내용', '수량', '동의']),
    input,
    inputSources: Object.fromEntries(
      Object.keys(input).map((name) => [name, source]),
    ),
    principalUserId: 'member@shop.example',
  };
}

function binding(params: Partial<EmailBinding['params']> = {}): EmailBinding {
  return {
    service: 'email',
    params: {
      to: ['cs-team@shop.example'],
      subject: '접수',
      text: '내용입니다',
      ...params,
    },
  };
}

function resolved(value: EmailBinding = binding()) {
  const found = emailBindingAdapter(value);
  if (found === null) throw new Error('binding did not resolve');
  return found;
}

function messageOf(
  params: Partial<EmailBinding['params']>,
  context: ValueExpressionContext = ctx({}),
): EmailOpTarget['message'] {
  const target = resolved(binding(params)).buildTarget(context, write);
  return (target as EmailOpTarget).message;
}

/** 입력을 거절한 예외의 필드와 까닭 */
function rejectionOf(
  params: Partial<EmailBinding['params']>,
  context: ValueExpressionContext = ctx({}),
) {
  try {
    messageOf(params, context);
  } catch (err) {
    if (!(err instanceof SopBindingInputError)) throw err;
    return { field: err.field, reason: err.reason };
  }
  throw new Error('expected a rejection');
}

describe('emailBindingAdapter', () => {
  it('operation 은 send 이고 늘 쓰기다', () => {
    expect(resolved()).toMatchObject({
      operation: 'send',
      operationWrite: true,
      scopeOperation: null,
      mainWriteContext: {},
    });
  });

  it('일반 글 한 통과 실행 키로 만든 Message-ID 를 싣는다', () => {
    expect(resolved().buildTarget(ctx({}), write)).toEqual({
      service: 'email',
      message: {
        to: ['cs-team@shop.example'],
        subject: '접수',
        text: '내용입니다',
        messageId: `<${idempotencyKeyOf(actionKey)}@sop.clemvion>`,
      },
    });
  });

  it('실행 키가 없으면 바인딩 결함이다', () => {
    expect(() => resolved().buildTarget(ctx({}), { write: true })).toThrow(
      SopBindingInvalidError,
    );
  });

  it('응답 본문을 그대로 응답 경로의 뿌리로 쓴다', () => {
    const body = {
      messageId: '<a@b>',
      accepted: ['a@b.example'],
      rejected: [],
    };
    expect(resolved().readBody(body)).toEqual({ ok: true, body });
  });

  describe('제목과 본문', () => {
    it('숫자와 불리언은 글자로 바꾸고 제목의 줄바꿈은 빈칸 하나로 바꾼다', () => {
      expect(
        messageOf(
          { subject: '$input.제목', text: '$input.수량' },
          ctx({ 제목: '취소\r\nBcc: x@evil.example\n끝', 수량: 3 }, 'user'),
        ),
      ).toMatchObject({ subject: '취소 Bcc: x@evil.example 끝', text: '3' });
      expect(messageOf({ subject: 7, text: false })).toMatchObject({
        subject: '7',
        text: 'false',
      });
    });

    it('본문의 줄바꿈은 그대로 둔다', () => {
      expect(
        messageOf({ text: '$input.내용' }, ctx({ 내용: '가\n나' }, 'user'))
          .text,
      ).toBe('가\n나');
    });

    it.each(['subject', 'text'] as const)(
      '%s 가 비면 보내지 않는다',
      (part) => {
        expect(rejectionOf({ [part]: '' })).toEqual({
          field: part,
          reason: 'empty',
        });
        expect(rejectionOf({ [part]: ' \n ' })).toEqual({
          field: part,
          reason: 'empty',
        });
        expect(
          rejectionOf({ [part]: '$input.내용' }, ctx({ 내용: '' })),
        ).toEqual({ field: '내용', reason: 'empty' });
        // 값이 없는 선택 입력
        expect(rejectionOf({ [part]: '$input.내용' })).toEqual({
          field: '내용',
          reason: 'empty',
        });
      },
    );
  });

  describe('받는 주소', () => {
    it('출처가 api 인 입력만 쓴다', () => {
      expect(
        messageOf(
          { to: ['$input.이메일'] },
          ctx({ 이메일: 'kim@example.com' }, 'api'),
        ).to,
      ).toEqual(['kim@example.com']);
    });

    it.each([
      'user',
      'user-classified',
      'previous-output',
      'llm-composed',
      'default',
    ] as const)('출처가 %s 인 입력이면 보내지 않는다', (source) => {
      expect(
        rejectionOf(
          { to: ['cs-team@shop.example', '$input.이메일'] },
          ctx({ 이메일: 'kim@example.com' }, source),
        ),
      ).toEqual({ field: '이메일', reason: 'recipient_source' });
    });

    it('출처를 모르면 보내지 않는다', () => {
      const unknown: ValueExpressionContext = {
        ...ctx({ 이메일: 'kim@example.com' }),
        inputSources: undefined,
      };
      expect(rejectionOf({ to: ['$input.이메일'] }, unknown)).toEqual({
        field: '이메일',
        reason: 'recipient_source',
      });
    });

    it.each([
      ['주소가 아닌 글자', '홍길동'],
      ['쉼표로 이은 주소', 'kim@example.com,lee@example.com'],
      ['표시 이름', '김 <kim@example.com>'],
      ['줄바꿈', 'kim@example.com\r\nBcc: x@evil.example'],
      ['빈 문자열', ''],
      ['숫자', 1],
    ])('출처가 api 여도 %s 면 보내지 않는다', (_label, value) => {
      expect(
        rejectionOf({ to: ['$input.이메일'] }, ctx({ 이메일: value })),
      ).toEqual({ field: '이메일', reason: 'recipient_format' });
    });

    it('값이 없는 선택 입력은 빼고 남은 주소가 없으면 보내지 않는다', () => {
      expect(
        messageOf({ to: ['$input.이메일', 'cs-team@shop.example'] }).to,
      ).toEqual(['cs-team@shop.example']);
      expect(rejectionOf({ to: ['$input.이메일'] })).toEqual({
        field: 'to',
        reason: 'recipient_missing',
      });
    });

    it('같은 주소는 하나로 줄인다', () => {
      expect(
        messageOf(
          {
            to: [
              'cs-team@shop.example',
              '$input.이메일',
              'kim@example.com',
              'cs-team@shop.example',
            ],
          },
          ctx({ 이메일: 'kim@example.com' }),
        ).to,
      ).toEqual(['cs-team@shop.example', 'kim@example.com']);
    });

    it.each([
      ['형식이 틀린 고정 주소', 'cs-team'],
      ['주소처럼 생긴 회원 ID', '$principal.userId'],
      ['숫자', 1],
    ])('%s 는 바인딩 결함이다', (_label, recipient) => {
      expect(() => messageOf({ to: [recipient] })).toThrow(
        SopBindingInvalidError,
      );
    });
  });
});
