import type { PresentationPayload } from '../../../shared/conversation-thread/conversation-thread.types';
import {
  appendPresentations,
  PAST_PRESENTATIONS_MAX_CHARS,
} from './presentation-history';

const card = (toolCallId: string, size = 10): PresentationPayload =>
  ({
    type: 'template',
    toolCallId,
    payload: { rendered: 'x'.repeat(size) },
  }) as unknown as PresentationPayload;
const ids = (cards: PresentationPayload[]) => cards.map((c) => c.toolCallId);

describe('appendPresentations', () => {
  it('앞 턴의 표시물 뒤에 방금 끝난 턴의 것을 더한다', () => {
    const past = [card('a'), card('b')];
    expect(ids(appendPresentations(past, [card('c')]))).toEqual([
      'a',
      'b',
      'c',
    ]);
    expect(past).toHaveLength(2);
  });

  it.each([[undefined], [[]]])(
    '앞 턴의 것이 없으면(%j) 이 턴의 것만 둔다',
    (past) => {
      expect(ids(appendPresentations(past, [card('a')]))).toEqual(['a']);
    },
  );

  it('앞 턴의 것이 크기 한도를 넘으면 오래된 것부터 뺀다', () => {
    const past = [
      card('a'),
      card('b', PAST_PRESENTATIONS_MAX_CHARS / 2),
      card('c', PAST_PRESENTATIONS_MAX_CHARS / 2),
      card('d'),
    ];
    expect(ids(appendPresentations(past, [card('e')]))).toEqual([
      'c',
      'd',
      'e',
    ]);
  });

  it('방금 끝난 턴의 것은 한도보다 커도 남긴다', () => {
    const big = card('b', PAST_PRESENTATIONS_MAX_CHARS * 2);
    expect(ids(appendPresentations([card('a')], [big]))).toEqual(['a', 'b']);
  });
});
