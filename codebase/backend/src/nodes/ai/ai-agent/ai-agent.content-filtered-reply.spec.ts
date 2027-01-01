/**
 * 프로바이더가 정책으로 막아 텍스트도 도구 호출도 없는 답.
 * 근거: NERV `CLE-NODE-AGENT-ERROR` 「막힌 빈 답」.
 *
 * LLM 과 지식 저장소 검색은 가짜다.
 */
import { makeExecutionContext } from '../../../modules/execution-engine/__test__/make-execution-context';
import { ConversationThreadService } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import type {
  ChatMessage,
  ChatParams,
  ChatResult,
} from '../../../modules/llm/interfaces/llm-client.interface';
import {
  createEmptyConversationThread,
  type ConversationThread,
} from '../../../shared/conversation-thread/conversation-thread.types';
import { AiAgentHandler } from './ai-agent.handler';
import { KbToolProvider, kbToolName } from './tool-providers/kb-tool-provider';
import { RenderToolProvider } from './tool-providers/render-tool-provider';

type Json = Record<string, unknown>;
type Output = {
  port?: string;
  status?: string;
  output: { error?: Json; result?: Json & { messages?: ChatMessage[] } };
  meta: Json & { turnDebug?: Array<{ llmCalls: unknown[] }> };
  _retryState?: unknown;
};

const SEARCH = kbToolName('kb-1');
const TABLE = 'render_table';
const CONFIG: Json = {
  model: 'gpt-4o',
  systemPrompt: '도와준다',
  knowledgeBases: ['kb-1'],
  presentationTools: [{ type: 'table' }],
  maxToolCalls: 5,
};
const ARGUMENTS: Record<string, string> = {
  [SEARCH]: '{"query":"배송"}',
  [TABLE]: JSON.stringify({
    columns: [{ field: 'name', label: '이름' }],
    rows: [{ name: '운동화' }],
  }),
};
const BLOCKED_ERROR = {
  code: 'LLM_RESPONSE_INVALID',
  message:
    'The model provider blocked this request or reply under its content policy and returned no text.',
  details: { retryable: false },
};

const chat = jest.fn();
const search = jest.fn();
let ids = 0;
/** 핸들러가 턴을 적는 워크플로우 대화 */
let thread: ConversationThread;
let abort: AbortController;

const reply = (
  content: string | null,
  finishReason: ChatResult['finishReason'],
  ...tools: string[]
) => ({
  content,
  toolCalls: tools.map((name) => ({
    id: `call-${++ids}`,
    name,
    arguments: ARGUMENTS[name],
  })),
  usage: { inputTokens: 10, outputTokens: 1, totalTokens: 11 },
  model: 'gpt-4o',
  finishReason,
});
const blocked = (content: string | null = '') =>
  reply(content, 'content_filter');

const llmReplies = (...replies: Array<ReturnType<typeof reply>>) =>
  replies.forEach((each) => chat.mockResolvedValueOnce(each));

const handlerOf = () =>
  new AiAgentHandler(
    {
      chat,
      resolveConfig: jest.fn().mockResolvedValue({
        id: 'config-1',
        provider: 'openai',
        defaultModel: 'gpt-4o',
      }),
    } as never,
    [
      new KbToolProvider(
        { searchWithMeta: search } as never,
        {
          findById: (id: string) =>
            Promise.resolve({ id, name: id, description: '' }),
        } as never,
      ),
      new RenderToolProvider(),
    ],
    { emitExecution: jest.fn() } as never,
    new ConversationThreadService(),
  );

const singleTurn = async () =>
  (await handlerOf().execute(
    {},
    { ...CONFIG, mode: 'single_turn', userPrompt: '배송은요?' },
    makeExecutionContext({
      executionId: 'exec-1',
      workflowId: 'wf-1',
      variables: { __workspaceId: 'ws-1' },
      conversationThread: thread,
      abortSignal: abort.signal,
    }),
  )) as unknown as Output;

const paths = [
  {
    name: '단일 턴',
    run: singleTurn,
    failed: singleTurn,
    normal: { port: 'out', status: 'ended' },
  },
];
const answerOf = ({ output: { result } }: Output) => result?.response;
const aiTurns = () =>
  thread.turns.filter((turn) => turn.source === 'ai_assistant');

beforeEach(() => {
  ids = 0;
  thread = createEmptyConversationThread();
  abort = new AbortController();
  chat.mockReset();
  search.mockReset().mockResolvedValue({ results: [] });
});

describe.each(paths)('막힌 빈 답 — $name', ({ run, failed, normal }) => {
  it.each([
    ['빈 문자열', ''],
    ['null', null],
    ['공백', ' \n\t'],
  ])('첫 답이 막혀 %s 이면 에러로 끝낸다', async (_label, content) => {
    llmReplies(blocked(content));

    const result = await failed();

    expect([result.port, result.status]).toEqual(['error', 'ended']);
    expect(result.output.error).toEqual(BLOCKED_ERROR);
    expect(chat).toHaveBeenCalledTimes(1);
    expect(result).not.toHaveProperty('_retryState');
  });

  it('막힌 답의 토큰과 호출 기록을 남긴다', async () => {
    llmReplies(blocked());

    const { port, meta } = await failed();

    expect(port).toBe('error');
    expect(meta).toMatchObject({ inputTokens: 10, outputTokens: 1 });
    expect(meta.turnDebug!.at(-1)!.llmCalls).toHaveLength(1);
  });

  it('도구를 부른 뒤의 답이 막혀도 에러로 끝내고 앞 호출까지 남긴다', async () => {
    llmReplies(reply('', 'tool_calls', SEARCH), blocked());

    const { port, output, meta } = await failed();

    expect(port).toBe('error');
    expect(output.error).toEqual(BLOCKED_ERROR);
    expect(search).toHaveBeenCalledTimes(1);
    expect(meta).toMatchObject({
      inputTokens: 20,
      outputTokens: 2,
      toolCalls: 1,
    });
    expect(meta.turnDebug!.at(-1)!.llmCalls).toHaveLength(2);
  });

  it('빈 AI 메시지를 대화에 남기지 않는다', async () => {
    llmReplies(blocked());

    await failed();

    expect(aiTurns()).toEqual([]);
  });

  it('그 턴에 만든 표시물은 에러 출력에 싣지 않는다', async () => {
    llmReplies(reply('', 'tool_calls', TABLE), blocked());

    const { output } = await failed();

    expect(output.error).toEqual(BLOCKED_ERROR);
    expect(output.result?.presentations).toBeUndefined();
  });

  it('막혔어도 텍스트가 있으면 그 텍스트로 끝낸다', async () => {
    llmReplies(blocked('내일 도착'));

    const result = await run();

    expect({ port: result.port, status: result.status }).toEqual(normal);
    expect(answerOf(result)).toBe('내일 도착');
    expect(aiTurns()).toHaveLength(1);
  });

  it.each(['stop', 'length', 'other'] as const)(
    '%s 로 끝난 빈 답은 지금처럼 정상으로 끝낸다',
    async (finishReason) => {
      llmReplies(reply('', finishReason));

      const result = await run();

      expect({ port: result.port, status: result.status }).toEqual(normal);
      expect(answerOf(result)).toBe('');
    },
  );

  it('도구를 끄고 부른 답에 도구 호출이 있으면 지금처럼 정상으로 끝낸다', async () => {
    llmReplies(
      reply('', 'content_filter', SEARCH),
      reply('', 'content_filter', SEARCH),
      reply('', 'content_filter', SEARCH),
    );

    const result = await run();

    expect(chat).toHaveBeenCalledTimes(3);
    expect({ port: result.port, status: result.status }).toEqual(normal);
  });
});

describe('막힌 빈 답이 오기 전에 취소된 노드', () => {
  beforeEach(() => {
    chat.mockImplementationOnce((_config: unknown, _params: ChatParams) => {
      abort.abort();
      return Promise.resolve(blocked());
    });
  });

  it('단일 턴은 취소로 끝낸다', async () => {
    await expect(singleTurn()).rejects.toMatchObject({ name: 'AbortError' });
  });
});
