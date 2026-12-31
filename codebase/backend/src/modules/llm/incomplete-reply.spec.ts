import { isIncompleteReply } from './incomplete-reply';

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
