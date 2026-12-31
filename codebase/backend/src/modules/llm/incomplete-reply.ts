import type { ChatResult } from './interfaces/llm-client.interface';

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
