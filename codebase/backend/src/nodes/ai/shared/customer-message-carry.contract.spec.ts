/**
 * 이어받기 판정이 읽는 다른 AI 노드의 출력 모양. 근거: NERV `CLE-NODE-SOP-CARRY` 「이어받는 메시지」.
 *
 * `customer-message-carry.ts` 는 AI 에이전트 · 정보 추출기 · 텍스트 분류기의 출력을 직접 읽는다. 여기서는 손으로 만든 출력을 쓰지
 * 않고 실제 핸들러를 돌린 출력과 대화 스레드로 판정한다. 판정이 읽는 필드의 이름이나 뜻이 바뀌면 이 시험이 실패한다.
 */
import { ConversationThreadService } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import { makeExecutionContext } from '../../../modules/execution-engine/__test__/make-execution-context';
import { takeFirstTurnInput } from '../../core/first-turn-input';
import type { ExecutionContext } from '../../core/node-handler.interface';
import { AiAgentHandler } from '../ai-agent/ai-agent.handler';
import { InformationExtractorHandler } from '../information-extractor/information-extractor.handler';
import { TextClassifierHandler } from '../text-classifier/text-classifier.handler';
import { carryOverOf } from './customer-message-carry';

const INQUIRY = '신발을 반품하고 싶어요';
const SELF = 'sop-self';
/** `refund` 조건 포트로 나가게 하는 모델의 도구 호출 */
const REFUND_CONDITION_CALL = {
  id: 'tc-1',
  name: 'cond_refund',
  arguments: '{}',
};

type Json = Record<string, unknown>;

describe('carryOverOf 실제 노드의 출력', () => {
  let chat: jest.Mock;
  let threads: ConversationThreadService;
  let shared: ExecutionContext;
  let llm: Record<string, jest.Mock>;

  const answer = (content: string, toolCalls?: Json[]): void => {
    chat.mockResolvedValueOnce({
      content,
      ...(toolCalls ? { toolCalls } : {}),
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      model: 'gpt-4o',
      finishReason: toolCalls ? 'tool_calls' : 'stop',
    });
  };
  /** 같은 실행의 노드들은 대화 스레드와 노드 출력을 함께 쓴다. 엔진은 노드 설정 원본(`rawConfig`)도 넘긴다 */
  const contextOf = (nodeId: string, rawConfig: Json = {}) =>
    ({ ...shared, nodeId, rawConfig }) as ExecutionContext;
  const finish = (nodeId: string, output: unknown): Json => {
    shared.structuredOutputCache[nodeId] = output as never;
    return output as Json;
  };
  const carry = () => carryOverOf(contextOf(SELF));

  beforeEach(() => {
    chat = jest.fn();
    llm = {
      resolveConfig: jest.fn().mockResolvedValue({
        id: 'cfg-1',
        provider: 'openai',
        defaultModel: 'gpt-4o',
      }),
      chat,
      embed: jest.fn(),
    };
    threads = new ConversationThreadService();
    shared = makeExecutionContext({ variables: { __workspaceId: 'ws-1' } });
  });

  const AGENT_CONFIG = {
    model: 'gpt-4o',
    systemPrompt: '상담원',
    maxToolCalls: 10,
    maxTurns: 20,
    conditions: [{ id: 'refund', label: '반품', prompt: '반품 문의' }],
  };
  const agent = () => new AiAgentHandler(llm as never, [], undefined, threads);

  /** 멀티턴 AI 에이전트가 고객 메시지를 차례로 받고 마지막 메시지에서 조건 포트로 나간다 */
  const talkToAgent = async (
    nodeId: string,
    texts: string[],
    config: Json = {},
  ): Promise<Json> => {
    const handler = agent();
    const agentConfig = { mode: 'multi_turn', ...AGENT_CONFIG, ...config };
    let output = (await handler.execute(
      undefined,
      agentConfig,
      contextOf(nodeId, agentConfig),
    )) as unknown as Json;
    for (const [index, text] of texts.entries()) {
      if (index < texts.length - 1) answer('답');
      else answer('', [REFUND_CONDITION_CALL]);
      // 엔진은 대기에 들어갈 때 노드 설정 원본을 재개 상태에도 넣는다.
      output = (await handler.processMultiTurnMessage(text, {
        rawConfig: agentConfig,
        ...(output._resumeState as Json),
      })) as unknown as Json;
    }
    return finish(nodeId, output);
  };

  const classify = async (nodeId: string): Promise<void> => {
    const config = {
      multiLabel: false,
      model: 'gpt-4o',
      inputField: 'text',
      categories: [
        { id: 'refund', name: 'refund', description: '환불' },
        { id: 'shipping', name: 'shipping', description: '배송' },
      ],
    };
    answer(JSON.stringify({ category: 'refund' }));
    finish(
      nodeId,
      await new TextClassifierHandler(llm as never, threads).execute(
        { text: INQUIRY },
        config,
        contextOf(nodeId, config),
      ),
    );
  };

  const extract = async (
    nodeId: string,
    mode: 'single_turn' | 'multi_turn',
    config: Json = {},
  ): Promise<Json> => {
    if (mode === 'single_turn') answer(JSON.stringify({ name: '홍길동' }));
    else {
      answer('', [
        {
          id: 'tc-2',
          name: 'finalize_extraction',
          arguments: JSON.stringify({ name: '홍길동' }),
        },
      ]);
    }
    const extractorConfig = {
      mode,
      model: 'gpt-4o',
      inputField: 'text',
      outputSchema: [{ name: 'name', type: 'string', required: true }],
      ...config,
    };
    return finish(
      nodeId,
      await new InformationExtractorHandler(llm as never, threads).execute(
        { text: '홍길동' },
        extractorConfig,
        contextOf(nodeId, extractorConfig),
      ),
    );
  };

  it('멀티턴 AI 에이전트가 조건 포트로 나가면 마지막 고객 메시지를 이어받는다', async () => {
    const output = await talkToAgent('ai-1', ['안녕하세요', INQUIRY]);

    expect(output.port).toBe('refund');
    expect(carry()).toEqual({
      input: INQUIRY,
      carried: { seq: 2, text: INQUIRY },
    });
  });

  it.each([
    ['single_turn 이면', { mode: 'single_turn' }],
    ['없으면', {}],
  ])(
    '단일 턴 AI 에이전트(mode 가 %s)가 조건 포트로 나가면 프롬프트를 이어받지 않는다',
    async (_name, modeConfig) => {
      answer('', [REFUND_CONDITION_CALL]);
      const config = { ...AGENT_CONFIG, ...modeConfig, userPrompt: INQUIRY };
      const output = finish(
        'ai-1',
        await agent().execute(undefined, config, contextOf('ai-1', config)),
      );

      expect(output.port).toBe('refund');
      expect(shared.conversationThread.turns.at(0)).toMatchObject({
        source: 'ai_user',
        text: INQUIRY,
      });
      expect(carry()).toBeNull();
    },
  );

  it('기록에서 뺀 AI 에이전트가 그 뒤에 고객과 대화했으면 이어받지 않는다', async () => {
    await talkToAgent('ai-1', [INQUIRY]);
    expect(carry()?.input).toBe(INQUIRY);

    await talkToAgent('ai-2', ['그건 됐고 쿠폰이요'], {
      excludeFromConversationThread: true,
    });
    expect(carry()).toBeNull();
  });

  it('텍스트 분류기와 단일 턴 정보 추출기의 결과는 답한 것으로 보지 않는다', async () => {
    await talkToAgent('ai-1', [INQUIRY]);
    await classify('classifier-1');
    await extract('ie-1', 'single_turn');

    expect(
      shared.conversationThread.turns.slice(-2).map((turn) => turn.nodeType),
    ).toEqual(['text_classifier', 'information_extractor']);
    expect(carry()?.input).toBe(INQUIRY);
  });

  it('멀티턴 정보 추출기는 끝날 때 쌓은 결과가 스레드에 있어야 한다', async () => {
    const kept = await extract('ie-1', 'multi_turn');
    expect(kept.port).toBe('completed');
    await talkToAgent('ai-1', [INQUIRY]);
    expect(carry()?.input).toBe(INQUIRY);

    await extract('ie-2', 'multi_turn', {
      excludeFromConversationThread: true,
    });
    expect(carry()).toBeNull();
  });

  describe('이어받아 시작한 AI 에이전트의 출력', () => {
    const MERGED = `쿠폰은 언제 와요\n${INQUIRY}`;

    /** SOP 에이전트가 고객 메시지 두 개를 이어 넘긴다 */
    const sopPassed = (nodeId: string): void => {
      const node = { id: nodeId, label: nodeId, type: 'sop_agent' };
      threads.appendAiUserMessage(shared, {
        node,
        content: '쿠폰은 언제 와요',
      });
      threads.appendAiAssistantMessage(shared, { node, content: '쿠폰이요?' });
      threads.appendAiUserMessage(shared, { node, content: INQUIRY });
      finish(nodeId, {
        config: { procedureBookId: 'book-1' },
        output: {
          result: {
            cases: [],
            messages: [
              { role: 'user', content: '쿠폰은 언제 와요' },
              { role: 'assistant', content: '쿠폰이요?' },
              { role: 'user', content: INQUIRY },
            ],
            turnCount: 2,
            endReason: 'out_of_scope',
            customerMessage: MERGED,
          },
        },
        port: 'out_of_scope',
        status: 'ended',
      });
    };

    /** 이어받기를 켠 AI 에이전트가 첫 턴에 답하고 최대 턴에 이르러 끝난다 */
    const carriedThenEnded = async (
      nodeId: string,
      config: Json,
    ): Promise<Json> => {
      const handler = agent();
      const agentConfig = {
        ...AGENT_CONFIG,
        mode: 'multi_turn',
        maxTurns: 1,
        carryOverMessage: true,
        ...config,
      };
      const waiting = (await handler.execute(
        undefined,
        agentConfig,
        contextOf(nodeId, agentConfig),
      )) as unknown as Json;
      const state = {
        rawConfig: agentConfig,
        ...(waiting._resumeState as Json),
      };
      const first = takeFirstTurnInput(state);
      Object.assign(state, first?.resumeFields);
      answer('답');
      return finish(
        nodeId,
        await handler.processMultiTurnMessage(first?.message ?? '', state),
      );
    };

    it('대화 맥락으로 주입한 고객 메시지가 있어도 그다음 메시지를 이어받는다', async () => {
      await talkToAgent('ai-0', ['안녕하세요']);
      sopPassed('sop-1');
      const output = await carriedThenEnded('ai-1', { contextScope: 'thread' });

      expect(output.port).toBe('max_turns');
      const { messages } = (output.output as { result: { messages: Json[] } })
        .result;
      expect(messages.filter((message) => message.role === 'user')).toEqual([
        { role: 'user', content: '안녕하세요', source: 'injected' },
        { role: 'user', content: MERGED },
      ]);

      await talkToAgent('ai-2', ['배송은 언제 와요']);
      expect(carry()?.input).toBe('배송은 언제 와요');
    });

    it('넘긴 메시지를 이미 이어받은 노드가 있으면 이어받지 않는다', async () => {
      sopPassed('sop-1');
      expect(carry()?.input).toBe(MERGED);

      await carriedThenEnded('ai-1', {});
      expect(carry()).toBeNull();
    });
  });
});
