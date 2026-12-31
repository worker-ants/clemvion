/**
 * 도구 호출 한도에 닿은 뒤의 AI 에이전트. 근거: NERV `CLE-NODE-AGENT-EXEC` 「단일 턴」 9단계 h.
 *
 * LLM 과 지식 저장소 검색은 가짜다.
 */
import { makeExecutionContext } from '../../../modules/execution-engine/__test__/make-execution-context';
import type {
  ChatMessage,
  ChatParams,
} from '../../../modules/llm/interfaces/llm-client.interface';
import { AiAgentHandler } from './ai-agent.handler';
import { KbToolProvider, kbToolName } from './tool-providers/kb-tool-provider';
import { RenderToolProvider } from './tool-providers/render-tool-provider';

type Json = Record<string, unknown>;
type TurnDebug = { llmCalls: Array<{ requestPayload: ChatParams }> };
type Result = {
  port?: string;
  status?: string;
  output: { result: Json };
  meta: Json & { turnDebug?: TurnDebug[] };
  _resumeState?: {
    toolCalls: number;
    messages: ChatMessage[];
    turnDebugHistory: TurnDebug[];
    pendingFormToolCall?: unknown;
  };
};

const LIMIT = 2;
const SEARCH = kbToolName('kb-1');
const DONE = { id: 'done', label: '완료', prompt: '문의가 끝나면' };
const CONFIG: Json = {
  model: 'gpt-4o',
  systemPrompt: '도와준다',
  knowledgeBases: ['kb-1'],
  maxToolCalls: LIMIT,
  conditions: [DONE],
};

const chat = jest.fn();
const search = jest.fn();
/** LLM 호출마다 받은 인자. 핸들러가 메시지 배열을 이어서 고치므로 부를 때 복사해 둔다 */
let sent: Array<{
  messages: ChatMessage[];
  toolChoice?: string;
  tools: number;
}>;
let ids = 0;

const reply = (content: string, ...tools: string[]) => ({
  content,
  toolCalls: tools.map((name) => ({
    id: `call-${++ids}`,
    name,
    arguments: name === SEARCH ? '{"query":"배송"}' : '{}',
  })),
  usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
  model: 'gpt-4o',
  finishReason: tools.length > 0 ? 'tool_calls' : 'stop',
});

/** 응답을 차례로 돌려주고 다 쓰면 마지막 응답을 되풀이한다 */
function llmReplies(...replies: Array<ReturnType<typeof reply>>): void {
  let turn = 0;
  chat.mockImplementation((_config: unknown, params: ChatParams) => {
    sent.push({
      messages: structuredClone(params.messages),
      toolChoice: params.toolChoice,
      tools: params.tools?.length ?? 0,
    });
    return Promise.resolve(replies[Math.min(turn++, replies.length - 1)]);
  });
}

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
          findById: jest
            .fn()
            .mockImplementation((id: string) =>
              Promise.resolve({ id, name: id, description: '' }),
            ),
        } as never,
      ),
      new RenderToolProvider(),
    ],
    { emitExecution: jest.fn() } as never,
  );

async function singleTurn(config: Json = {}): Promise<Result> {
  return (await handlerOf().execute(
    {},
    { ...CONFIG, userPrompt: '배송은요?', ...config },
    makeExecutionContext({
      executionId: 'exec-1',
      workflowId: 'wf-1',
      variables: { __workspaceId: 'ws-1' },
    }),
  )) as unknown as Result;
}

/** 대화 전체에서 도구를 `used` 번 쓴 뒤 고객 메시지가 하나 더 온다 */
async function nextTurn(used: number, state: Json = {}): Promise<Result> {
  return (await handlerOf().processMultiTurnMessage('이제 됐어요', {
    ...CONFIG,
    turnCount: 1,
    maxTurns: 20,
    toolCalls: used,
    workspaceId: 'ws-1',
    executionId: 'exec-1',
    nodeId: 'agent-1',
    nodeExecutionId: 'ne-1',
    workflowId: 'wf-1',
    llmConfigId: 'config-1',
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalThinkingTokens: 0,
    ragSources: [],
    turnDebugHistory: [],
    messages: [
      { role: 'system', content: '도와준다' },
      { role: 'user', content: '배송은요?' },
      { role: 'assistant', content: '내일 도착해요' },
    ],
    ...state,
  })) as unknown as Result;
}

/** 단일 턴은 `response` 에, 멀티턴은 `message` 에 마지막 답변을 남긴다 */
const answerOf = ({ output: { result } }: Result) =>
  result.response ?? result.message;

/** 끝난 노드는 `meta` 에, 다음 메시지를 기다리는 노드는 재개 상태에 도구 호출 수를 남긴다 */
const toolCallsOf = (result: Result) =>
  result._resumeState?.toolCalls ?? result.meta.toolCalls;

/** 두 경로를 같은 상태(한도를 다 씀)로 만든다 */
const paths: Array<{
  name: string;
  run: () => Promise<Result>;
  /** 한도를 채우는 데 드는 LLM 호출 수 */
  before: number;
  /** 조건 없이 끝났을 때의 모습 */
  unrouted: Json;
}> = [
  {
    name: '단일 턴',
    run: () => singleTurn(),
    // 검색 두 번을 한 번에 불러 한도를 채운다
    before: 1,
    unrouted: { port: 'out', status: 'ended' },
  },
  {
    name: '멀티턴',
    run: () => nextTurn(LIMIT),
    before: 0,
    unrouted: { port: undefined, status: 'waiting_for_input' },
  },
];
const fill = (calls: number) => (calls > 0 ? [reply('', SEARCH, SEARCH)] : []);

beforeEach(() => {
  sent = [];
  ids = 0;
  chat.mockReset();
  search.mockReset().mockResolvedValue({ results: [] });
});

describe.each(paths)('도구 호출 한도에 닿은 뒤 — $name', (path) => {
  const { run, before, unrouted } = path;

  it('LLM 이 조건만 고르면 그 포트로 끝낸다', async () => {
    llmReplies(...fill(before), reply('', 'cond_done'));

    const result = await run();

    expect(result.port).toBe('done');
    expect(chat).toHaveBeenCalledTimes(before + 1);
  });

  it('도구를 고르면 실행하지 않고 한도를 넘었다고 알린 뒤 한 번 더 부른다', async () => {
    llmReplies(...fill(before), reply('', SEARCH), reply('내일 도착해요'));

    const result = await run();

    expect(search).toHaveBeenCalledTimes(before > 0 ? LIMIT : 0);
    expect(chat).toHaveBeenCalledTimes(before + 2);
    const last = sent.at(-1)!;
    expect(last.toolChoice).toBeUndefined();
    expect(JSON.parse(last.messages.at(-1)!.content as string)).toEqual({
      error: 'tool_call_budget_exceeded',
    });
    expect(JSON.stringify(result.output.result)).toContain('내일 도착해요');
    expect(toolCallsOf(result)).toBe(LIMIT);
  });

  it('도구 결과를 받고 조건을 고르면 그 포트로 끝낸다', async () => {
    llmReplies(...fill(before), reply('', SEARCH), reply('', 'cond_done'));

    expect((await run()).port).toBe('done');
    expect(chat).toHaveBeenCalledTimes(before + 2);
  });

  it('조건과 도구를 함께 고르면 조건을 보류하고 다시 묻는다', async () => {
    llmReplies(
      ...fill(before),
      reply('', SEARCH, 'cond_done'),
      reply('', 'cond_done'),
    );

    expect((await run()).port).toBe('done');
    // 도구 호출마다 결과가 있어야 다음 요청이 받아들여진다
    const messages = sent.at(-1)!.messages;
    const asked = messages.flatMap((m) => m.toolCalls?.map((c) => c.id) ?? []);
    const answered = messages.flatMap((m) => m.toolCallId ?? []);
    expect([...answered].sort()).toEqual([...asked].sort());
  });

  it('한도를 넘었다고 알린 뒤에도 조건과 도구를 함께 고르면 조건으로 끝낸다', async () => {
    llmReplies(...fill(before), reply('', SEARCH, 'cond_done'));

    expect((await run()).port).toBe('done');
    expect(chat).toHaveBeenCalledTimes(before + 2);
  });

  it('도구를 또 고르면 두 번째에는 도구를 끄고 부른다', async () => {
    llmReplies(
      ...fill(before),
      reply('', SEARCH),
      reply('', SEARCH),
      reply('내일 도착해요'),
    );

    const result = await run();

    expect(sent.slice(before).map((s) => s.toolChoice)).toEqual([
      undefined,
      undefined,
      'none',
    ]);
    // 실행 기록에도 도구를 끄고 불렀다고 남는다
    const turns =
      result._resumeState?.turnDebugHistory ?? result.meta.turnDebug;
    const recorded = turns!.at(-1)!.llmCalls.map((c) => c.requestPayload);
    expect(recorded.map((p) => p.toolChoice)).toEqual(
      sent.map((s) => s.toolChoice),
    );
    // 도구 정의는 줄이지 않는다
    expect(new Set(sent.map((s) => s.tools)).size).toBe(1);
    expect(JSON.stringify(result.output.result)).toContain('내일 도착해요');
  });

  it('도구를 꺼도 도구만 고르는 LLM 은 거기서 멈춘다', async () => {
    llmReplies(...fill(before), reply('찾아볼게요', SEARCH));

    const result = await run();

    expect(chat).toHaveBeenCalledTimes(before + 3);
    expect(toolCallsOf(result)).toBe(LIMIT);
    // 조건으로 끝나지 않고 마지막 응답의 텍스트가 답변이 된다
    expect({ port: result.port, status: result.status }).toEqual(unrouted);
    expect(answerOf(result)).toBe('찾아볼게요');
  });
});

it('마지막 응답의 도구 호출은 대화에 남기지 않는다', async () => {
  llmReplies(reply('', SEARCH));

  const { messages } = (await nextTurn(LIMIT))._resumeState!;

  expect(messages.at(-1)).toEqual({ role: 'assistant', content: '' });
  const asked = messages.flatMap((m) => m.toolCalls?.map((c) => c.id) ?? []);
  expect(messages.flatMap((m) => m.toolCallId ?? [])).toEqual(asked);
});

it('이미 한도를 넘긴 대화에서도 도구를 실행하지 않는다', async () => {
  llmReplies(reply('', SEARCH, SEARCH, SEARCH, SEARCH), reply('내일 도착해요'));

  const result = await nextTurn(LIMIT + 3);

  expect(search).not.toHaveBeenCalled();
  expect(chat).toHaveBeenCalledTimes(2);
  expect(toolCallsOf(result)).toBe(LIMIT + 3);
});

it.each([
  ['한도를 다 썼으면 띄우지 않는다', LIMIT, false],
  ['한도가 남았으면 띄운다', LIMIT - 1, true],
])('입력 폼은 %s', async (_name, used, shown) => {
  const form = reply('', 'render_form');
  form.toolCalls[0].arguments = JSON.stringify({
    fields: [{ name: 'email', type: 'email', label: '이메일' }],
  });
  llmReplies(form, reply('이메일을 적어 주세요'));

  const result = await nextTurn(used, {
    mode: 'multi_turn',
    presentationTools: [{ type: 'form' }],
  });

  expect(result._resumeState!.pendingFormToolCall !== undefined).toBe(shown);
  expect(chat).toHaveBeenCalledTimes(shown ? 1 : 2);
  // 띄우지 않은 폼은 한도를 넘었다는 결과로 LLM 에 알린다
  const last = sent.at(-1)!.messages.at(-1)!;
  if (shown) expect(last.role).toBe('user');
  else {
    expect(JSON.parse(last.content as string)).toEqual({
      error: 'tool_call_budget_exceeded',
    });
  }
});

it('한도가 남아 있으면 도구 선택을 막지 않는다', async () => {
  llmReplies(reply('', SEARCH), reply('', SEARCH), reply('내일 도착해요'));

  await nextTurn(0);

  expect(search).toHaveBeenCalledTimes(2);
  expect(sent.map((s) => s.toolChoice)).toEqual([
    undefined,
    undefined,
    undefined,
  ]);
});
