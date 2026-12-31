import type { PresentationPayload } from '../../../shared/conversation-thread/conversation-thread.types';

/** 앞 턴까지 모은 표시물의 최대 크기. 표시물마다 `JSON.stringify` 결과의 길이를 재서 더한다. */
export const PAST_PRESENTATIONS_MAX_CHARS = 1_000_000;

/**
 * 앞 턴까지 모은 표시물에 방금 끝난 턴의 것을 더한다. 앞 턴의 것이 {@link PAST_PRESENTATIONS_MAX_CHARS} 를 넘으면
 * 오래된 것부터 뺀다. 방금 끝난 턴의 것은 크기와 상관없이 남긴다. 받은 배열은 바꾸지 않는다.
 *
 * 재개 상태에 본문째 싣는 배열이라 크기를 제한한다. 규칙과 근거의 정본은 CLE-NODE-AGENT-OUTPUT-DEBUG
 * 「멀티턴 표시물 모으기」다.
 */
export function appendPresentations(
  past: readonly PresentationPayload[] | undefined,
  current: readonly PresentationPayload[],
): PresentationPayload[] {
  const kept: PresentationPayload[] = [];
  let size = 0;
  for (const presentation of [...(past ?? [])].reverse()) {
    size += JSON.stringify(presentation).length;
    if (size > PAST_PRESENTATIONS_MAX_CHARS) break;
    kept.push(presentation);
  }
  return [...kept.reverse(), ...current];
}
