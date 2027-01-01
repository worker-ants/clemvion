/**
 * 앞 노드가 넘긴 고객 메시지로 시작하는 멀티턴 AI 에이전트. 근거: NERV `CLE-NODE-AGENT-CARRY`.
 *
 * 엔진이 하는 일은 `firstTurn` 이 대신한다. 첫 턴의 입력을 재개 상태에서 꺼내고 그 턴에만 쓰는 값을 더한 뒤 재개 턴을 부른다.
 * LLM 과 Cafe24 는 가짜다.
 */
import { ConversationThreadService } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import {
  asIntegrationsService,
  makeIntegrationsServiceMock,
} from '../../../modules/integrations/__test-utils__/integrations-service.mock';
import type { ChatMessage } from '../../../modules/llm/interfaces/llm-client.interface';
import {
  createEmptyConversationThread,
  type ConversationThread,
} from '../../../shared/conversation-thread/conversation-thread.types';
import {
  FIRST_TURN_INPUT_FIELD,
  takeFirstTurnInput,
} from '../../core/first-turn-input';
import type { ExecutionContext } from '../../core/node-handler.interface';
import { IntegrationOps } from '../../integration/_ops/integration-ops';
import type { Cafe24ApiClient } from '../../integration/cafe24/cafe24-api.client';
import { carryOverOf } from '../shared/customer-message-carry';
import { AiAgentHandler } from './ai-agent.handler';
import type { AgentToolProvider } from './tool-providers/agent-tool-provider.interface';
import { Cafe24McpToolProvider } from './tool-providers/cafe24-mcp-tool-provider';

type Json = Record<string, unknown>;
type Output = Json & { port?: string; status?: string; config?: Json };

const INQUIRY = '주문 취소할래요';
const COUPON = '쿠폰은 언제 와요';
const MERGED = `${COUPON}\n${INQUIRY}`;
const CARRIED = { seq: 0, text: INQUIRY };
const REFUND = { id: 'refund', label: '환불', prompt: '환불을 원하면' };
const CONFIG: Json = {
  mode: 'multi_turn',
  model: 'gpt-4o',
  systemPrompt: '도와준다',
  includeSystemContext: false,
  maxToolCalls: 10,
  maxTurns: 20,
};
const CARRY: Json = { ...CONFIG, carryOverMessage: true };

const threads = new ConversationThreadService();
const chat = jest.fn();
const resolveConfig = jest.fn();
/** LLM 호출마다 받은 메시지. 핸들러가 배열을 이어서 고치므로 부를 때 복사해 둔다 */
let sent: ChatMessage[][] = [];

/** 앞 노드가 남긴 대화 스레드와 노드 출력 */
interface Before {
  conversationThread: ConversationThread;
  structuredOutputCache: Record<string, Output>;
}

const empty = (): Before => ({
  conversationThread: createEmptyConversationThread(),
  structuredOutputCache: {},
});

/** AI 에이전트가 고객과 대화하고 조건 포트로 나가면서 마지막 메시지를 넘긴다 */
function agentLeft(before: Before, texts: string[], id = 'ai-0'): Before {
  const node = { id, label: id, type: 'ai_agent' };
  const messages: Json[] = [];
  texts.forEach((text, index) => {
    threads.appendAiUserMessage(before, { node, content: text });
    messages.push({ role: 'user', content: text });
    if (index === texts.length - 1) return;
    threads.appendAiAssistantMessage(before, { node, content: `답${index}` });
    messages.push({ role: 'assistant', content: `답${index}` });
  });
  before.structuredOutputCache[id] = {
    config: { mode: 'multi_turn' },
    output: {
      result: { messages, turnCount: texts.length, endReason: 'condition' },
    },
    meta: { interactionType: 'ai_conversation' },
    port: 'cond-1',
    status: 'ended',
  };
  return before;
}

/** SOP 에이전트가 범위 밖 메시지 두 개를 이어서 넘긴다. 번호는 0 · 1(응답) · 2 다 */
function sopLeft(before: Before): Before {
  const node = { id: 'sop-0', label: 'sop-0', type: 'sop_agent' };
  threads.appendAiUserMessage(before, { node, content: COUPON });
  threads.appendAiAssistantMessage(before, { node, content: '쿠폰이요?' });
  threads.appendAiUserMessage(before, { node, content: INQUIRY });
  before.structuredOutputCache['sop-0'] = {
    config: { procedureBookId: 'book-1' },
    output: {
      result: {
        cases: [],
        messages: [
          { role: 'user', content: COUPON },
          { role: 'assistant', content: '쿠폰이요?' },
          { role: 'user', content: INQUIRY },
        ],
        turnCount: 2,
        endReason: 'out_of_scope',
        customerMessage: MERGED,
      },
    },
    meta: { interactionType: 'ai_conversation' },
    port: 'out_of_scope',
    status: 'ended',
  };
  return before;
}

const contextOf = (
  before: Before,
  nodeId: string,
  over: Json = {},
): ExecutionContext =>
  ({
    executionId: 'exec-1',
    workflowId: 'wf-1',
    nodeId,
    nodeExecutionId: `ne-${nodeId}`,
    variables: { __workspaceId: 'ws-1' },
    nodeOutputCache: {},
    engineResolvedConfigCache: {},
    recursionDepth: 0,
    conversationThread: before.conversationThread,
    structuredOutputCache: before.structuredOutputCache,
    ...over,
  }) as unknown as ExecutionContext;

const handlerOf = (providers: AgentToolProvider[] = []): AiAgentHandler =>
  new AiAgentHandler(
    {
      resolveConfig,
      embed: jest.fn(),
      chat: (config: unknown, params: { messages: ChatMessage[] }) => {
        sent.push(structuredClone(params.messages));
        return chat(config, params) as unknown;
      },
    } as never,
    providers,
    undefined,
    threads,
  );

const usage = { inputTokens: 7, outputTokens: 3, totalTokens: 10 };
const answer = (content: string, toolCalls?: unknown[]): void => {
  chat.mockResolvedValueOnce({
    content,
    usage,
    model: 'gpt-4o',
    finishReason: toolCalls ? 'tool_calls' : 'stop',
    ...(toolCalls ? { toolCalls } : {}),
  });
};
const leaveByCondition = (): void =>
  answer('', [
    { id: 'c1', name: 'cond_refund', arguments: '{"reason":"환불"}' },
  ]);

const visit = async (
  before: Before,
  config: Json = CARRY,
  nodeId = 'ai-1',
  handler = handlerOf(),
  over: Json = {},
): Promise<Output> =>
  (await handler.execute(
    undefined,
    config,
    contextOf(before, nodeId, over),
  )) as unknown as Output;

const stateOf = (output: Output): Json => output._resumeState as Json;
const resultOf = (output: Output): Json =>
  (output.output as { result: Json }).result;
const say = async (
  output: Output,
  text: string,
  handler = handlerOf(),
): Promise<Output> =>
  (await handler.processMultiTurnMessage(text, stateOf(output))) as Output;

/** 엔진이 첫 턴의 입력을 꺼내 재개 턴을 돌린다 */
async function firstTurn(
  waiting: Output,
  config: Json = CARRY,
  handler = handlerOf(),
): Promise<Output> {
  const state = stateOf(waiting);
  state.rawConfig = config;
  const first = takeFirstTurnInput(state);
  expect(first).not.toBeNull();
  Object.assign(state, first!.resumeFields);
  return say(waiting, first!.message, handler);
}

/** 노드가 끝난 출력을 실행 맥락에 남긴다 */
function leave(before: Before, output: Output, nodeId = 'ai-1'): void {
  before.structuredOutputCache[nodeId] = JSON.parse(
    JSON.stringify(output),
  ) as Output;
}

const end = (
  output: Output,
  reason: 'user_ended' | 'error' = 'user_ended',
  ...rest: unknown[]
): Output =>
  handlerOf().endMultiTurnConversation(
    stateOf(output),
    reason,
    ...(rest as []),
  ) as Output;

const threadOf = (before: Before) =>
  before.conversationThread.turns.map((turn) => [turn.source, turn.text]);
/** 마지막 LLM 호출이 받은 메시지 */
const sentMessages = (): ChatMessage[] => sent.at(-1)!;
const timesSent = (text: string): number =>
  JSON.stringify(sentMessages()).split(text).length - 1;

beforeEach(() => {
  sent = [];
  chat.mockReset();
  resolveConfig.mockReset().mockResolvedValue({
    id: 'cfg-1',
    provider: 'openai',
    defaultModel: 'gpt-4o',
  });
});

describe('AiAgentHandler 첫 진입에서 이어받기', () => {
  it('넘긴 메시지가 있으면 대기 출력에 첫 턴의 입력을 함께 돌려준다', async () => {
    const waiting = await visit(agentLeft(empty(), [INQUIRY]));

    expect(waiting.status).toBe('waiting_for_input');
    expect(resultOf(waiting)).toMatchObject({ message: '', turnCount: 0 });
    expect(stateOf(waiting)[FIRST_TURN_INPUT_FIELD]).toEqual({
      message: INQUIRY,
      resumeFields: { carriedOver: true, carriedMessage: CARRIED },
    });
    // 첫 턴을 돌리지 않고 기다리게 되는 자리(Background 본문)에 이어받았다는 표지가 남지 않는다.
    expect(stateOf(waiting)).not.toHaveProperty('carriedOver');
    expect(stateOf(waiting)).not.toHaveProperty('carriedMessage');
    expect(resultOf(waiting)).not.toHaveProperty('carriedMessage');
    expect(chat).not.toHaveBeenCalled();
  });

  it('SOP 에이전트가 넘긴 글은 이은 글로 시작하고 기록에는 마지막 항목만 적는다', async () => {
    const waiting = await visit(sopLeft(empty()));
    expect(stateOf(waiting)[FIRST_TURN_INPUT_FIELD]).toEqual({
      message: MERGED,
      resumeFields: {
        carriedOver: true,
        carriedMessage: { seq: 2, text: INQUIRY },
      },
    });
  });

  it.each([
    ['설정을 적지 않았으면', undefined],
    ['설정을 껐으면', false],
    ['값이 true 가 아니면', 'true'],
  ])('%s 넘긴 메시지가 있어도 기다린다', async (_label, carryOverMessage) => {
    const before = agentLeft(empty(), [INQUIRY]);
    // 앞 방문에서 이어받은 뒤 설정을 끈 노드도 필드를 남기지 않는다.
    before.structuredOutputCache['ai-1'] = {
      output: { result: { carriedMessage: { seq: 9, text: '옛 메시지' } } },
    };
    const waiting = await visit(before, { ...CONFIG, carryOverMessage });

    expect(waiting.status).toBe('waiting_for_input');
    for (const key of [
      FIRST_TURN_INPUT_FIELD,
      'carriedOver',
      'carriedMessage',
    ]) {
      expect(stateOf(waiting)).not.toHaveProperty(key);
    }
    expect(waiting.config).toHaveProperty('carryOverMessage', carryOverMessage);
  });

  it('넘긴 메시지가 없으면 켜도 끈 노드와 같은 상태로 기다린다', async () => {
    const on = await visit(empty());
    const off = await visit(empty(), CONFIG);
    expect(stateOf(on)).toEqual(stateOf(off));
    expect(on.output).toEqual(off.output);
  });

  it('단일 턴은 저장된 값이 있어도 쓰지 않는다', async () => {
    answer('답');
    const output = await visit(agentLeft(empty(), [INQUIRY]), {
      ...CARRY,
      mode: 'single_turn',
      userPrompt: '요약해 주세요',
    });
    expect(output).toMatchObject({ port: 'out', status: 'ended' });
    expect(output).not.toHaveProperty('_resumeState');
    // 저장된 설정은 그대로 에코하고 동작에는 쓰지 않는다.
    expect(output.config).toHaveProperty('carryOverMessage', true);
    expect(resultOf(output)).not.toHaveProperty('carriedMessage');
  });

  it('단일 턴이 조건 포트로 나가도 이어받은 메시지를 싣지 않는다', async () => {
    leaveByCondition();
    const output = await visit(agentLeft(empty(), [INQUIRY]), {
      ...CARRY,
      mode: 'single_turn',
      userPrompt: '요약해 주세요',
      conditions: [REFUND],
    });
    expect(output.port).toBe('refund');
    expect(output.config).toMatchObject({
      mode: 'single_turn',
      userPrompt: '요약해 주세요',
      conditions: [REFUND],
      carryOverMessage: true,
    });
    expect(resultOf(output)).not.toHaveProperty('carriedMessage');
  });
});

describe('AiAgentHandler 이어받은 메시지와 대화 맥락 주입', () => {
  const thread = { ...CARRY, contextScope: 'thread' };

  it('이어받은 항목을 빼고 앞 대화만 주입한다', async () => {
    const before = agentLeft(empty(), ['안녕하세요', INQUIRY]);
    answer('답');
    await firstTurn(await visit(before, thread), thread);

    expect(sentMessages().slice(1)).toMatchObject([
      { role: 'user', content: '안녕하세요' },
      { role: 'assistant', content: '답0' },
      { role: 'user', content: INQUIRY },
    ]);
  });

  it('SOP 에이전트가 이은 글이면 이은 항목을 모두 빼고 사이의 응답은 남긴다', async () => {
    answer('답');
    await firstTurn(await visit(sopLeft(empty()), thread), thread);

    expect(sentMessages().slice(1)).toMatchObject([
      { role: 'assistant', content: '쿠폰이요?' },
      { role: 'user', content: MERGED },
    ]);
    expect(timesSent(COUPON)).toBe(1);
  });

  it('system_text 형식에서도 한 번만 들어간다', async () => {
    const config = { ...thread, contextInjectionMode: 'system_text' };
    answer('답');
    await firstTurn(await visit(sopLeft(empty()), config), config);

    expect(timesSent(COUPON)).toBe(1);
    expect(timesSent(INQUIRY)).toBe(1);
    expect(timesSent('쿠폰이요')).toBe(1);
  });

  it('lastN 은 이어받은 항목을 뺀 뒤에 센다', async () => {
    const config = { ...CARRY, contextScope: 'lastN', contextScopeN: 2 };
    const before = agentLeft(empty(), ['안녕하세요', INQUIRY]);
    answer('답');
    await firstTurn(await visit(before, config), config);

    expect(sentMessages().slice(1)).toMatchObject([
      { role: 'user', content: '안녕하세요' },
      { role: 'assistant', content: '답0' },
      { role: 'user', content: INQUIRY },
    ]);
  });

  it('이어받지 않은 노드에는 마지막 고객 메시지까지 주입한다', async () => {
    const config = { ...CONFIG, contextScope: 'thread' };
    const waiting = await visit(agentLeft(empty(), [INQUIRY]), config);
    expect(resultOf(waiting).messages).toMatchObject([
      { role: 'system' },
      { role: 'user', content: INQUIRY, source: 'injected' },
    ]);
  });
});

describe('AiAgentHandler 이어받은 첫 턴', () => {
  it('고객 메시지로 답하고 대화 스레드에는 응답만 쌓는다', async () => {
    const before = agentLeft(empty(), [INQUIRY]);
    answer('취소해 드릴게요');
    const replied = await firstTurn(await visit(before));

    expect(sentMessages().at(-1)).toEqual({ role: 'user', content: INQUIRY });
    expect(replied.status).toBe('waiting_for_input');
    expect(resultOf(replied)).toMatchObject({
      message: '취소해 드릴게요',
      turnCount: 1,
    });
    expect(stateOf(replied)).toMatchObject({
      totalInputTokens: 7,
      totalOutputTokens: 3,
    });
    expect(threadOf(before)).toEqual([
      ['ai_user', INQUIRY],
      ['ai_assistant', '취소해 드릴게요'],
    ]);
  });

  it('턴이 끝나면 상태에 이어받은 메시지만 남는다. 대기 출력에는 싣지 않는다', async () => {
    const before = agentLeft(empty(), [INQUIRY]);
    answer('답');
    const replied = await firstTurn(await visit(before));

    expect(stateOf(replied)).not.toHaveProperty('carriedOver');
    expect(stateOf(replied)).not.toHaveProperty(FIRST_TURN_INPUT_FIELD);
    expect(stateOf(replied).carriedMessage).toEqual(CARRIED);
    expect(resultOf(replied)).not.toHaveProperty('carriedMessage');
  });

  it('두 번째 턴부터는 고객 메시지도 쌓는다', async () => {
    const before = agentLeft(empty(), [INQUIRY]);
    answer('어느 주문인가요?');
    const replied = await firstTurn(await visit(before));
    answer('취소했어요');
    await say(replied, 'A100 이요');

    expect(threadOf(before).slice(2)).toEqual([
      ['ai_user', 'A100 이요'],
      ['ai_assistant', '취소했어요'],
    ]);
  });

  it('이어받은 메시지도 한 턴으로 센다', async () => {
    const config = { ...CARRY, maxTurns: 1 };
    answer('답');
    const ended = await firstTurn(
      await visit(agentLeft(empty(), [INQUIRY]), config),
      config,
    );
    expect(ended.port).toBe('max_turns');
    expect(resultOf(ended)).toMatchObject({
      turnCount: 1,
      carriedMessage: CARRIED,
    });
  });

  it('조건 포트로 나가면 그 출력에 이어받은 메시지를 남긴다', async () => {
    const config = { ...CARRY, conditions: [REFUND] };
    leaveByCondition();
    const ended = await firstTurn(
      await visit(agentLeft(empty(), [INQUIRY]), config),
      config,
    );
    expect(ended.port).toBe('refund');
    expect(resultOf(ended).carriedMessage).toEqual(CARRIED);
    expect(ended.config).toMatchObject({ carryOverMessage: true });
  });

  it.each(['user_ended', 'error'] as const)(
    '%s 로 끝난 출력에도 이어받은 메시지를 남긴다',
    async (reason) => {
      answer('답');
      const replied = await firstTurn(
        await visit(agentLeft(empty(), [INQUIRY])),
      );
      const ended = end(replied, reason);
      expect(ended.port).toBe(reason);
      expect(resultOf(ended).carriedMessage).toEqual(CARRIED);
    },
  );

  it('켠 노드는 대기 · 재개 · 종결 출력의 설정에 carryOverMessage 를 싣는다', async () => {
    const waiting = await visit(agentLeft(empty(), [INQUIRY]));
    answer('답');
    const replied = await firstTurn(waiting);
    for (const output of [waiting, replied, end(replied)]) {
      expect(output.config).toMatchObject({ carryOverMessage: true });
    }
  });

  it.each([
    ['끈 노드', { ...CONFIG, carryOverMessage: false }, false],
    ['설정이 없는 옛 노드', CONFIG, undefined],
  ])(
    '%s의 출력에는 설정 원본만 있고 상태에는 이어받기 필드가 없다',
    async (_label, config, echoed) => {
      const waiting = await visit(agentLeft(empty(), [INQUIRY]), config);
      stateOf(waiting).rawConfig = config;
      answer('답');
      const replied = await say(waiting, INQUIRY);
      const ended = end(replied);
      for (const output of [waiting, replied, ended]) {
        expect(output.config).toHaveProperty('carryOverMessage', echoed);
        expect(resultOf(output)).not.toHaveProperty('carriedMessage');
      }
      expect(stateOf(replied)).not.toHaveProperty('carriedOver');
      expect(stateOf(replied)).not.toHaveProperty('carriedMessage');
    },
  );
});

describe('AiAgentHandler 이어받은 첫 턴의 실패와 재시도', () => {
  const RETRYABLE = {
    code: 'LLM_CALL_FAILED',
    message: 'x',
    details: { retryable: true },
  };

  it('재시도 상태에 이어받는 중이라는 표지까지 남기고 다시 돌려도 고객 메시지를 쌓지 않는다', async () => {
    const before = agentLeft(empty(), [INQUIRY]);
    const waiting = await visit(before);
    chat.mockRejectedValueOnce(new Error('timeout'));
    await expect(firstTurn(waiting)).rejects.toThrow('timeout');

    // 엔진은 턴 전 상태로 에러 종결 출력을 만든다.
    const failed = end(waiting, 'error', RETRYABLE, INQUIRY, 'ai_message');
    expect(failed.port).toBe('error');
    expect(resultOf(failed)).toMatchObject({
      turnCount: 0,
      carriedMessage: CARRIED,
    });
    expect(failed._retryState).toMatchObject({
      carriedOver: true,
      carriedMessage: CARRIED,
      lastUserMessage: INQUIRY,
    });
    expect(threadOf(before)).toEqual([['ai_user', INQUIRY]]);

    // 엔진은 재시도 상태의 필드를 재개 상태로 옮긴다.
    const retry: Output = {
      _resumeState: {
        ...stateOf(waiting),
        ...(JSON.parse(JSON.stringify(failed._retryState)) as Json),
      },
    };
    answer('취소해 드릴게요');
    const replied = await say(retry, INQUIRY);
    expect(threadOf(before)).toEqual([
      ['ai_user', INQUIRY],
      ['ai_assistant', '취소해 드릴게요'],
    ]);
    expect(stateOf(replied)).not.toHaveProperty('carriedOver');
    expect(stateOf(replied).carriedMessage).toEqual(CARRIED);
  });

  it('이어받지 않은 턴의 재시도 상태에는 두 값이 없다', async () => {
    const waiting = await visit(empty());
    const failed = end(waiting, 'error', RETRYABLE, INQUIRY, 'ai_message');
    expect(failed._retryState).toBeDefined();
    expect(failed._retryState).not.toHaveProperty('carriedOver');
    expect(failed._retryState).not.toHaveProperty('carriedMessage');
  });

  it('첫 진입에서 LLM 설정을 읽지 못하면 첫 턴을 돌리지 않고 error 포트로 끝난다', async () => {
    resolveConfig.mockRejectedValueOnce(new Error('no config'));
    const failed = await visit(agentLeft(empty(), [INQUIRY]));
    expect(failed).toMatchObject({ port: 'error', status: 'ended' });
    expect(failed).not.toHaveProperty('_resumeState');
  });
});

describe('AiAgentHandler 다시 들어온 노드의 이어받은 메시지', () => {
  /** 이어받아 한 턴 답하고 고객이 대화를 끝낸다 */
  async function carriedVisit(before: Before): Promise<void> {
    answer('답');
    leave(before, end(await firstTurn(await visit(before))));
  }

  it('같은 메시지를 다시 이어받지 않고 앞 방문의 값을 그대로 넘긴다', async () => {
    const before = agentLeft(empty(), [INQUIRY]);
    await carriedVisit(before);

    const waiting = await visit(before);
    expect(stateOf(waiting)).not.toHaveProperty(FIRST_TURN_INPUT_FIELD);
    expect(stateOf(waiting)).not.toHaveProperty('carriedOver');
    expect(stateOf(waiting).carriedMessage).toEqual(CARRIED);
    expect(resultOf(end(waiting)).carriedMessage).toEqual(CARRIED);
  });

  it('앞 노드가 새 메시지를 넘기면 그 메시지로 바꾼다', async () => {
    const before = agentLeft(empty(), [INQUIRY]);
    await carriedVisit(before);
    agentLeft(before, ['A200 도 취소해 주세요']);

    answer('답');
    const replied = await firstTurn(await visit(before));
    expect(stateOf(replied).carriedMessage).toEqual({
      seq: 2,
      text: 'A200 도 취소해 주세요',
    });
  });
});

describe('AiAgentHandler 고객 메시지 없이 이어지는 넘김', () => {
  const config = { ...CARRY, conditions: [REFUND] };

  it('서로 넘기는 두 에이전트는 같은 메시지로 다시 돌지 않는다', async () => {
    const before = agentLeft(empty(), [INQUIRY], 'ai-a');
    leaveByCondition();
    leave(
      before,
      await firstTurn(await visit(before, config, 'ai-b'), config),
      'ai-b',
    );
    expect(chat).toHaveBeenCalledTimes(1);

    // 다시 받은 A 도, 그다음 C 도 고객의 새 메시지를 기다린다.
    for (const nodeId of ['ai-a', 'ai-b', 'ai-c']) {
      const waiting = await visit(before, config, nodeId);
      expect(waiting.status).toBe('waiting_for_input');
      expect(stateOf(waiting)).not.toHaveProperty(FIRST_TURN_INPUT_FIELD);
    }
    expect(chat).toHaveBeenCalledTimes(1);
  });

  it('고객이 새로 적으면 그 메시지는 다음 에이전트가 이어받는다', async () => {
    const before = agentLeft(empty(), [INQUIRY], 'ai-a');
    leaveByCondition();
    leave(
      before,
      await firstTurn(await visit(before, config, 'ai-b'), config),
      'ai-b',
    );
    const waiting = await visit(before, config, 'ai-a');
    stateOf(waiting).rawConfig = config;
    leaveByCondition();
    leave(before, await say(waiting, '배송도 물어볼게요'), 'ai-a');

    expect(carryOverOf(contextOf(before, 'ai-b'))).toMatchObject({
      input: '배송도 물어볼게요',
    });
  });
});

describe('AiAgentHandler 이어받은 첫 턴의 dry-run', () => {
  const INTEGRATION_ID = 'abcdef1234567890';
  const config = {
    ...CARRY,
    mcpServers: [
      { integrationId: INTEGRATION_ID, enabledTools: ['product_create'] },
    ],
  };

  function cafe24() {
    const call = jest.fn().mockResolvedValue({
      status: 201,
      body: { product: { product_no: 1 } },
      headers: {},
      retries: 0,
    });
    const integrations = makeIntegrationsServiceMock();
    integrations.getForExecution.mockResolvedValue({
      id: INTEGRATION_ID,
      workspaceId: 'ws-1',
      serviceType: 'cafe24',
      name: '시험 쇼핑몰',
      authType: 'oauth2',
      credentials: {
        mall_id: 'testmall',
        app_type: 'public',
        access_token: 't',
        refresh_token: 'r',
        scopes: ['mall.read_product', 'mall.write_product'],
      },
      scope: 'personal',
      status: 'connected',
      statusReason: null,
      tokenExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    } as never);
    const service = asIntegrationsService(integrations);
    const client = {
      call,
      refreshTokenViaQueue: jest.fn(),
    } as unknown as Cafe24ApiClient;
    const provider = new Cafe24McpToolProvider(
      service,
      client,
      new IntegrationOps({
        integrationsService: service,
        cafe24Client: client,
      }),
    );
    return { call, provider };
  }

  it.each([
    ['dry-run 이면 쓰기 도구를 외부로 보내지 않는다', true, 0],
    ['보통 실행이면 쓰기 도구를 보낸다', false, 1],
  ])('%s', async (_label, dryRun, calls) => {
    const { call, provider } = cafe24();
    const handler = handlerOf([provider]);
    const waiting = await visit(
      agentLeft(empty(), ['상품을 등록해 주세요']),
      config,
      'ai-1',
      handler,
      { variables: { __workspaceId: 'ws-1', __dryRun: dryRun } },
    );
    answer('', [
      {
        id: 't1',
        name: `mcp_${INTEGRATION_ID}__product_create`,
        arguments: JSON.stringify({
          product_name: 'P',
          price: '1000',
          supply_price: '800',
        }),
      },
    ]);
    answer('등록했어요');
    const replied = await firstTurn(waiting, config, handler);

    expect(resultOf(replied).message).toBe('등록했어요');
    expect(call).toHaveBeenCalledTimes(calls);
    const tool = sentMessages().find((message) => message.role === 'tool');
    expect(JSON.parse(tool!.content)._dryRun).toBe(dryRun ? true : undefined);
  });
});

describe('AiAgentHandler 이어받은 메시지와 자동 메모리', () => {
  const memory = {
    ...CARRY,
    memoryStrategy: 'summary_buffer',
    memoryTokenBudget: 100,
  };
  const BIG = '가'.repeat(600);

  /** 앞 대화가 길고, 이어받을 메시지 뒤에 텍스트 분류기 항목이 셋 있다 */
  function longBefore(): Before {
    const before = agentLeft(empty(), [BIG, INQUIRY]);
    for (const id of ['tc-1', 'tc-2', 'tc-3']) {
      threads.appendAiAssistantMessage(before, {
        node: { id, label: id, type: 'text_classifier' },
        content: BIG,
      });
    }
    return before;
  }
  /** 요약 호출이 받은 글 */
  const summaryPrompt = (call: number): string => sent[call][0].content;

  it('롤링 요약에서 이어받은 항목을 뺀다', async () => {
    const before = longBefore();
    answer('앞 대화 요약');
    answer('답');
    await firstTurn(await visit(before, memory), memory);

    expect(chat).toHaveBeenCalledTimes(2);
    expect(before.conversationThread.summarizedUpToSeq).toBeGreaterThan(2);
    expect(summaryPrompt(0)).toContain(BIG);
    expect(summaryPrompt(0)).not.toContain(INQUIRY);
    expect(timesSent(INQUIRY)).toBe(1);
  });

  it('물리 압축에서 이어받은 메시지를 지우지 않는다', async () => {
    const before = longBefore();
    answer('앞 대화 요약');
    answer('어느 주문인가요?');
    const replied = await firstTurn(await visit(before, memory), memory);

    // 다른 분기의 노드가 항목을 더 쌓아 다음 턴에도 요약이 돈다.
    for (const id of ['tc-4', 'tc-5']) {
      threads.appendAiAssistantMessage(before, {
        node: { id, label: id, type: 'text_classifier' },
        content: BIG,
      });
    }
    answer('두 번째 요약');
    answer('취소했어요');
    await say(replied, 'A100 이요');

    expect(chat).toHaveBeenCalledTimes(4);
    expect(summaryPrompt(2)).not.toContain(INQUIRY);
    expect(timesSent(INQUIRY)).toBe(1);
  });

  it('SOP 에이전트가 이은 글은 사용자 메시지에 한 번만 들어간다', async () => {
    answer('답');
    const config = { ...memory, memoryTokenBudget: 4000 };
    await firstTurn(await visit(sopLeft(empty()), config), config);
    expect(timesSent(COUPON)).toBe(1);
    expect(timesSent(INQUIRY)).toBe(1);
  });
});
