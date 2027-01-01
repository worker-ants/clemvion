/**
 * 노드 LLM 설정을 조회하지 못한 실행은 `error` 포트로 끝난다.
 * 근거: NERV `CLE-NODE-AGENT-ERROR` 「단일 턴의 error 포트」.
 */
import { makeExecutionContext } from '../../../modules/execution-engine/__test__/make-execution-context';
import { ConversationThreadService } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';
import { AiAgentHandler } from './ai-agent.handler';

type Json = Record<string, unknown>;
type Output = {
  port?: string;
  status?: string;
  config: Json;
  output: Json & { error: { code: string; message: string; details: Json } };
  meta: Json;
  _resumeState?: unknown;
  _retryState?: unknown;
};

const chat = jest.fn();
const resolveConfig = jest.fn();

const run = async (config: Json, abort = new AbortController()) => {
  const thread = createEmptyConversationThread();
  const handler = new AiAgentHandler(
    { chat, resolveConfig } as never,
    [],
    { emitExecution: jest.fn() } as never,
    new ConversationThreadService(),
  );
  const result = (await handler.execute(
    {},
    { systemPrompt: '도와준다', userPrompt: '배송은요?', ...config },
    makeExecutionContext({
      variables: { __workspaceId: 'ws-1' },
      conversationThread: thread,
      abortSignal: abort.signal,
    }),
  )) as unknown as Output;
  return { result, thread };
};

beforeEach(() => {
  chat.mockReset();
  resolveConfig.mockReset().mockRejectedValue(new Error('Model not found'));
});

describe.each(['single_turn', 'multi_turn'])('%s', (mode) => {
  it('error 포트로 끝내고 LLM 을 부르거나 대화에 남기지 않는다', async () => {
    const { result, thread } = await run({ mode, model: 'gpt-4o' });

    expect(result).toMatchObject({ port: 'error', status: 'ended' });
    expect(result.output).toEqual({
      error: {
        code: 'LLM_CALL_FAILED',
        message: 'Model not found',
        details: { retryable: false },
      },
    });
    expect(result.config).toMatchObject({ mode, model: 'gpt-4o' });
    expect(result.meta).toMatchObject({
      model: 'gpt-4o',
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      thinkingTokens: 0,
      toolCalls: 0,
    });
    expect(result.meta.durationMs).toEqual(expect.any(Number));
    expect(result._resumeState).toBeUndefined();
    expect(result._retryState).toBeUndefined();
    expect(thread.turns).toEqual([]);
    expect(chat).not.toHaveBeenCalled();
  });

  it('노드에 모델을 적지 않았으면 모델은 빈 문자열이다', async () => {
    const { result } = await run({ mode });

    expect(result.meta.model).toBe('');
    expect(result.config.model).toBe('');
  });

  it('노드가 취소된 뒤의 실패는 AbortError 로 던진다', async () => {
    const abort = new AbortController();
    resolveConfig.mockImplementation(() => {
      abort.abort();
      return Promise.reject(new Error('connection closed'));
    });

    await expect(run({ mode }, abort)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});
