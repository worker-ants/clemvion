import {
  incompleteReplyError,
  IncompleteReplyError,
  isIncompleteReply,
} from './incomplete-reply';

describe('isIncompleteReply', () => {
  it.each([
    ['stop', false],
    ['tool_calls', false],
    [undefined, false],
    ['length', true],
    ['content_filter', true],
    ['other', true],
  ] as const)('%s → %s', (finishReason, expected) => {
    expect(isIncompleteReply(finishReason)).toBe(expected);
  });
});

it('incompleteReplyError 는 사유를 문구에 남긴 IncompleteReplyError 를 만든다', () => {
  const err = incompleteReplyError('length');
  expect(err).toBeInstanceOf(IncompleteReplyError);
  expect(err.name).toBe('IncompleteReplyError');
  expect(err.message).toBe(
    'The model reply was incomplete (finishReason=length)',
  );
});
