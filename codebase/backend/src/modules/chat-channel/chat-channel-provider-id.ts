/**
 * 채널 프로바이더 식별자(`provider`) 형식. 소문자 kebab-case 이고 64자 이하다
 * ([채팅 채널 어댑터 규약 「채널 어댑터 레지스트리」](CLE-CHAT-ADAPTER#채널-어댑터-레지스트리)).
 *
 * listener bus 의 수신 검증(`ChannelListenerBus`)이 쓴다. 입력 DTO 는 지원 목록
 * (`CHAT_CHANNEL_PROVIDERS`)을 정확 일치로 받으므로 이 형식보다 좁다. 이 형식을 지키는 값은 줄바꿈 같은
 * 제어 문자를 담지 못하므로 로그에 그대로 넣어도 된다.
 */
export const CHAT_CHANNEL_PROVIDER_ID_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** {@link CHAT_CHANNEL_PROVIDER_ID_PATTERN} 과 함께 보는 길이 상한. */
export const CHAT_CHANNEL_PROVIDER_ID_MAX_LENGTH = 64;

/** 값이 채널 프로바이더 식별자 형식(소문자 kebab-case, 1~64자)인가. */
export function isChatChannelProviderId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= CHAT_CHANNEL_PROVIDER_ID_MAX_LENGTH &&
    CHAT_CHANNEL_PROVIDER_ID_PATTERN.test(value)
  );
}
