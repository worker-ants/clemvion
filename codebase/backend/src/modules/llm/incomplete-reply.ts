import type { ChatResult, ToolCall } from './interfaces/llm-client.interface';

/** 종료 사유가 늘면 여기서 컴파일이 깨진다. 그때 답이 끝까지 나온 사유인지 정한다 */
const INCOMPLETE: Record<ChatResult['finishReason'], boolean> = {
  stop: false,
  tool_calls: false,
  length: true,
  content_filter: true,
  other: true,
};

/**
 * 토큰 한도나 프로바이더 정책 같은 사유로 끝까지 나오지 않은 답인가. 그런 답의 도구 호출은 인자가 모자랄 수 있다.
 * 정의: NERV `CLE-AI-LLM-IFACE` 「응답 종료 사유」
 */
export function isIncompleteReply(
  finishReason: ChatResult['finishReason'] | undefined,
): boolean {
  return finishReason !== undefined && INCOMPLETE[finishReason];
}

/** 불완전한 답을 실패로 다루는 사용처가 쓰는 오류. 사유를 문구에 남긴다 */
export class IncompleteReplyError extends Error {
  constructor(finishReason: ChatResult['finishReason']) {
    super(`The model reply was incomplete (finishReason=${finishReason})`);
    this.name = 'IncompleteReplyError';
  }
}

export function incompleteReplyError(
  finishReason: ChatResult['finishReason'],
): IncompleteReplyError {
  return new IncompleteReplyError(finishReason);
}

/** 불완전한 답에 실려 실행하지 않은 도구 호출에 결과 대신 돌려주는 값. LLM 만 읽는다 */
export const INCOMPLETE_REPLY_TOOL_RESULT = JSON.stringify({
  error: 'TOOL_CALL_INCOMPLETE',
  message:
    'The previous reply ended before its tool calls were complete, so none of them ran. ' +
    'If you still need them, call them again with fewer calls or shorter arguments.',
});

function isJsonObject(text: string): boolean {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === 'object' && value !== null && !Array.isArray(value);
  } catch {
    return false;
  }
}

/**
 * 대화에 남길 도구 호출. 불완전한 답의 인자가 JSON 객체로 읽히지 않으면 빈 객체로 바꾼다. 그대로 두면 이력의
 * 인자를 다시 읽는 프로바이더에서 다음 호출이 실패한다. 원문은 LLM 호출 기록에 남는다.
 */
export function toolCallsForHistory(
  reply: Pick<ChatResult, 'finishReason' | 'toolCalls'>,
): ToolCall[] | undefined {
  if (!isIncompleteReply(reply.finishReason)) return reply.toolCalls;
  return reply.toolCalls?.map((call) =>
    isJsonObject(call.arguments) ? call : { ...call, arguments: '{}' },
  );
}
