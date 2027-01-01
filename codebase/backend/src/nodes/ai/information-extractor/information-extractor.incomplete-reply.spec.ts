/**
 * 끝까지 나오지 않은 답을 추출 결과로 쓰지 않는다.
 * 근거: NERV `CLE-NODE-EXTRACTOR-EXEC` 「불완전한 답은 결과로 쓰지 않는다」.
 */
import { makeExecutionContext } from '../../../modules/execution-engine/__test__/make-execution-context';
import { ConversationThreadService } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import type { ChatResult } from '../../../modules/llm/interfaces/llm-client.interface';
import { InformationExtractorHandler } from './information-extractor.handler';

type Json = Record<string, any>;

const CONFIG: Json = {
  model: 'gpt-4o',
  inputField: '저는 지수예요',
  outputSchema: [
    { name: 'name', type: 'string', required: true },
    { name: 'phone', type: 'string', required: true },
  ],
};
const INCOMPLETE = ['length', 'content_filter', 'other'] as const;

const chat = jest.fn();
const threads = new ConversationThreadService();
const handler = new InformationExtractorHandler(
  {
    chat,
    resolveConfig: jest
      .fn()
      .mockResolvedValue({ id: 'config-1', defaultModel: 'gpt-4o' }),
  } as never,
  threads,
);

const reply = (
  content: string | null,
  finishReason: ChatResult['finishReason'],
  args?: Json,
) => ({
  content,
  ...(args
    ? {
        toolCalls: [
          {
            id: 'call-1',
            name: 'finalize_extraction',
            arguments: JSON.stringify(args),
          },
        ],
      }
    : {}),
  usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12 },
  model: 'gpt-4o',
  finishReason,
});

const context = () =>
  makeExecutionContext({
    nodeId: 'ie-1',
    variables: { __workspaceId: 'ws-1' },
  });

beforeEach(() => chat.mockReset());

describe.each(INCOMPLETE)('단일 턴 (%s)', (reason) => {
  it('다시 불러 끝까지 나온 답을 쓴다', async () => {
    chat
      .mockResolvedValueOnce(reply('{"name":"지"}', reason))
      .mockResolvedValueOnce(reply(null, reason))
      .mockResolvedValueOnce(reply('{"name":"지수"}', 'stop'));

    const result = (await handler.execute({}, CONFIG, context())) as Json;

    expect(result.port).toBe('out');
    expect(result.output.result.extracted).toEqual({ name: '지수' });
  });

  it('세 번 모두 불완전하면 error 포트로 끝낸다', async () => {
    chat.mockResolvedValue(reply('{"name":"지"}', reason));
    const ctx = context();

    const result = (await handler.execute({}, CONFIG, ctx)) as Json;

    expect(chat).toHaveBeenCalledTimes(3);
    expect(result.port).toBe('error');
    expect(result.output).toEqual({
      error: {
        code: 'LLM_RESPONSE_INVALID',
        message: expect.stringContaining(reason),
        details: {
          attempts: 3,
          originalInput: '저는 지수예요',
          lastResponse: '{"name":"지"}',
          retryable: false,
        },
      },
    });
    expect(threads.getThread(ctx).turns).toEqual([]);
  });
});

describe.each(INCOMPLETE)('멀티턴 (%s)', (reason) => {
  const multi = { ...CONFIG, mode: 'multi_turn' };

  it('첫 턴의 답이 불완전하면 병합하지 않고 error 포트로 끝낸다', async () => {
    chat.mockResolvedValue(reply('', reason, { name: '지', phone: '010' }));
    const ctx = context();

    const result = (await handler.execute({}, multi, ctx)) as Json;

    expect(chat).toHaveBeenCalledTimes(1);
    expect(result.port).toBe('error');
    expect(result.output.error).toMatchObject({
      code: 'LLM_RESPONSE_INVALID',
      message: expect.stringContaining(reason),
      details: { retryable: false },
    });
    expect(result.output.result).toBeUndefined();
    expect(result.meta).toMatchObject({ inputTokens: 10, outputTokens: 2 });
    expect(result.meta.turnDebug[0].llmCalls).toHaveLength(1);
    expect(threads.getThread(ctx).turns).toEqual([]);
  });

  it('재개한 턴의 답이 불완전하면 앞서 모은 값만 남긴다', async () => {
    chat
      .mockResolvedValueOnce(reply('', 'tool_calls', { name: '지수' }))
      .mockResolvedValueOnce(reply('전화번호를 알려 주세요', 'stop'))
      .mockResolvedValueOnce(reply('', reason, { phone: '01' }));
    const waiting = (await handler.execute({}, multi, context())) as Json;

    const result = (await handler.processMultiTurnMessage(
      '010-0000-0000',
      waiting._resumeState,
    )) as Json;

    expect(result.port).toBe('error');
    expect(result.output.error.code).toBe('LLM_RESPONSE_INVALID');
    expect(result.output.result).toMatchObject({
      extracted: { name: '지수', phone: null },
      endReason: 'error',
      turnCount: 1,
    });
    expect(result.meta).toMatchObject({ inputTokens: 30, outputTokens: 6 });
    expect(result.meta.turnDebug).toHaveLength(2);
  });
});
