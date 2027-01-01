import type { ChatResult } from '../../../modules/llm/interfaces/llm-client.interface';
import { ErrorCode } from '../../core/error-codes';

const CONTENT_FILTERED_EMPTY_REPLY_MESSAGE =
  'The model provider blocked this request or reply under its content policy and returned no text.';

/**
 * 턴을 끝낼 답이 프로바이더 정책으로 막혀 텍스트도 도구 호출도 없으면 그 턴을 실패로 끝낼 에러를 돌려준다. 그 밖의
 * 답이면 `null` 이다. 공백만 있는 텍스트는 없는 것으로 본다. 판정과 에러 값은 NERV `CLE-NODE-AGENT-ERROR` 「막힌 빈
 * 답」이 정한다.
 *
 * `code` 가 있는 에러라 `extractAiTurnErrorPayload` 가 코드를 그대로 두고 재시도할 수 없는 실패로 분류한다.
 */
export function contentFilteredEmptyReplyError(
  reply: Pick<ChatResult, 'content' | 'finishReason' | 'toolCalls'>,
): Error | null {
  if (
    reply.finishReason !== 'content_filter' ||
    reply.toolCalls?.length ||
    reply.content?.trim()
  ) {
    return null;
  }
  return Object.assign(new Error(CONTENT_FILTERED_EMPTY_REPLY_MESSAGE), {
    code: ErrorCode.LLM_RESPONSE_INVALID,
  });
}
