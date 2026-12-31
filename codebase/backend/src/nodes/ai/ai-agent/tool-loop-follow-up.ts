import type {
  ChatResult,
  ToolCall,
} from '../../../modules/llm/interfaces/llm-client.interface';

/** 도구 호출 한도 때문에 한 턴에 더 부를 수 있는 LLM 호출 수 */
const MAX_LIMIT_CALLS = 2;

/** 한 턴에서 불완전한 답이 이만큼 오면 도구를 끄고 마지막으로 부른다 */
const MAX_INCOMPLETE_REPLIES = 2;

/**
 * 실행하지 않은 도구 호출에 결과 대신 돌려주는 값이다. LLM 만 읽고 노드 출력에는 나가지 않는다.
 * `tool_call_budget_exceeded` 의 소문자는 예외로 등록된 옛 이름이다. 새 코드는 따라 쓰지 않는다
 * (`CLE-API-ERRCODES` 규칙 2 · 7).
 */
const BUDGET_EXCEEDED_RESULT = JSON.stringify({
  error: 'tool_call_budget_exceeded',
});
const INCOMPLETE_REPLY_RESULT = JSON.stringify({
  error: 'TOOL_CALL_INCOMPLETE',
  message:
    'The previous reply ended before its tool calls were complete, so none of them ran. ' +
    'If you still need them, call them again with fewer calls or shorter arguments.',
});

/** 토큰 한도나 프로바이더 정책 같은 사유로 끝까지 나오지 않은 답인가 */
export function isIncompleteReply(
  finishReason: ChatResult['finishReason'] | undefined,
): boolean {
  return (
    finishReason === 'length' ||
    finishReason === 'content_filter' ||
    finishReason === 'other'
  );
}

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

/** 이번 도구 묶음을 어떻게 처리하고 LLM 을 어떻게 다시 부를지 */
export interface ToolLoopStep {
  /** 이 턴의 도구 호출 수가 이 값에 닿으면 나머지 호출은 실행하지 않는다 */
  callLimit: number;
  /** 실행하지 않은 호출에 돌려줄 도구 결과 */
  skippedResult: string;
  /** 다음 LLM 호출에 더할 값 */
  nextChoice: { toolChoice?: 'none' };
}

/**
 * 도구를 실행하지 못한 채 LLM 을 더 부르는 횟수를 센다. 도구 호출 한도(`maxToolCalls`)에 닿은 경우와 불완전한
 * 답을 따로 센다. 합쳐 세면 불완전한 답을 받은 턴이 뒤에 한도에 닿았을 때 조건을 고를 기회가 줄어든다.
 *
 * 한 턴의 도구 반복마다 하나씩 만든다. 규칙의 정본: NERV `CLE-NODE-AGENT-EXEC` 「단일 턴」 9단계 h · i
 */
export class ToolLoopFollowUp {
  private limitCalls = 0;
  private incompleteReplies = 0;
  private toolsOff = false;

  constructor(private readonly maxToolCalls: number) {}

  /** 도구를 끄고 부른 마지막 응답이다. LLM 이 도구를 또 골랐어도 도구 반복을 끝낸다 */
  get exhausted(): boolean {
    return this.toolsOff;
  }

  /**
   * 다른 도구와 섞인 조건 도구를 더 보류하지 않고 보낼 때인가. 보류는 다른 도구의 결과를 보고 다시 판단하게
   * 하려는 것이다. 한도를 다 쓴 뒤이거나 불완전한 답이 또 왔거나 도구를 끄고 부른 답이면 새 결과가 나오지 않는다.
   */
  routesMixedCondition(
    finishReason: ChatResult['finishReason'] | undefined,
  ): boolean {
    return (
      this.toolsOff ||
      this.limitCalls > 0 ||
      (this.incompleteReplies > 0 && isIncompleteReply(finishReason))
    );
  }

  /**
   * 이번 도구 묶음의 처리를 정한다.
   *
   * @param usedBefore 이번 묶음을 실행하기 전까지 쓴 도구 호출 수. 한도를 이번 묶음에서 채웠으면 다음 호출은
   *   평소의 후속 호출이므로 세지 않는다
   */
  next(
    usedBefore: number,
    finishReason: ChatResult['finishReason'] | undefined,
  ): ToolLoopStep {
    if (usedBefore >= this.maxToolCalls) {
      this.limitCalls++;
      this.toolsOff = this.limitCalls >= MAX_LIMIT_CALLS;
    } else if (isIncompleteReply(finishReason)) {
      this.incompleteReplies++;
      this.toolsOff = this.incompleteReplies >= MAX_INCOMPLETE_REPLIES;
      return {
        callLimit: usedBefore,
        skippedResult: INCOMPLETE_REPLY_RESULT,
        nextChoice: this.nextChoice(),
      };
    }
    return {
      callLimit: this.maxToolCalls,
      skippedResult: BUDGET_EXCEEDED_RESULT,
      nextChoice: this.nextChoice(),
    };
  }

  private nextChoice(): { toolChoice?: 'none' } {
    return this.toolsOff ? { toolChoice: 'none' } : {};
  }
}
