import {
  incompleteReplyError,
  IncompleteReplyError,
  isIncompleteReply,
  toolCallsForHistory,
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

describe('toolCallsForHistory', () => {
  const calls = (...args: string[]) =>
    args.map((a, i) => ({ id: `c${i}`, name: 'kb_search', arguments: a }));

  it.each(['stop', 'tool_calls'] as const)(
    '온전한 답(%s)의 호출은 인자가 깨졌어도 그대로 둔다',
    (finishReason) => {
      const toolCalls = calls('{"q":"환불"}', '{"q":"환');
      expect(toolCallsForHistory({ finishReason, toolCalls })).toBe(toolCalls);
    },
  );

  it.each(['length', 'content_filter', 'other'] as const)(
    '불완전한 답(%s)에서 JSON 객체가 아닌 인자는 빈 객체로 바꾼다',
    (finishReason) => {
      const toolCalls = calls(
        '{"q":"환불"}',
        '{"q":"환',
        '[1]',
        'null',
        '3',
        '',
      );
      expect(
        toolCallsForHistory({ finishReason, toolCalls })?.map(
          (c) => c.arguments,
        ),
      ).toEqual(['{"q":"환불"}', '{}', '{}', '{}', '{}', '{}']);
    },
  );

  it('호출이 없으면 그대로 돌려준다', () => {
    expect(
      toolCallsForHistory({ finishReason: 'length', toolCalls: undefined }),
    ).toBeUndefined();
  });
});
