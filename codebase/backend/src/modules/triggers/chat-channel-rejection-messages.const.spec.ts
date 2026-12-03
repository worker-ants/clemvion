import {
  CHAT_CHANNEL_BLOCKED_FIELDS,
  CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES,
} from './chat-channel-rejection-messages.const';

/**
 * 차단 5필드의 거부 메시지 상수는 얼어 있다(CLE-T-AJKC48 (e)).
 *
 * 이 상수는 파이프 층(DTO `@IsEmpty({ message })`)과 서비스 층(`rejectBlockedField`)이 함께 읽는다.
 * 런타임에 값이 바뀌면 두 층이 다른 문면을 내서 등가성이 깨진다. 등가성 자체는 두 층의 spec 이
 * 본다(`trigger-dto-validation.spec.ts` · `triggers.service.spec.ts`). 이 파일은 동결만 본다.
 */
describe('CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES', () => {
  it('Object.freeze 로 얼어 있다', () => {
    expect(Object.isFrozen(CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES)).toBe(true);
  });

  it('값을 덮어써도 바뀌지 않는다(strict 모드라 TypeError)', () => {
    const before = CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES.botToken;
    expect(() => {
      (CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES as Record<string, string>).botToken =
        'overwritten';
    }).toThrow(TypeError);
    expect(CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES.botToken).toBe(before);
  });

  it('키 집합이 차단 5필드와 같다', () => {
    expect(Object.keys(CHAT_CHANNEL_BLOCKED_FIELD_MESSAGES).sort()).toEqual(
      [...CHAT_CHANNEL_BLOCKED_FIELDS].sort(),
    );
  });
});
