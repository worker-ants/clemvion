import type { ExecutionContext } from '../../core/node-handler.interface';
import { buildAiAgentConfigEcho } from './ai-agent-config-echo';
import { AiAgentHandler } from './ai-agent.handler';
import { aiAgentNodeConfigSchema } from './ai-agent.schema';

const USED = { mode: 'multi_turn', model: 'used-model' } as const;

describe('buildAiAgentConfigEcho', () => {
  it('스키마의 모든 필드를 키로 싣고 다른 키는 싣지 않는다', () => {
    const echo = buildAiAgentConfigEcho(
      { apiKey: 'secret', toolNodeIds: ['legacy'] },
      USED,
    );

    expect(Object.keys(echo).sort()).toEqual(
      Object.keys(aiAgentNodeConfigSchema.shape).sort(),
    );
  });

  it('설정하지 않은 필드는 실행 설정 다섯만 기본값을 채우고 나머지는 undefined 로 둔다', () => {
    const echo = buildAiAgentConfigEcho({}, USED);

    // 저장할 때처럼 undefined 인 키를 뺀 모양이다.
    expect(JSON.parse(JSON.stringify(echo))).toStrictEqual({
      mode: 'multi_turn',
      model: 'used-model',
      responseFormat: 'text',
      maxTurns: 20,
      maxToolCalls: 10,
    });
  });

  it('저장한 값을 그대로 싣는다', () => {
    const raw = {
      ...Object.fromEntries(
        Object.keys(aiAgentNodeConfigSchema.shape).map((key) => [
          key,
          `raw ${key}`,
        ]),
      ),
      // 기본값과 같은 값 · 빈 배열 · 0 · 표현식
      includeSystemContext: true,
      systemContextSections: ['time', 'timezone'],
      knowledgeBases: [],
      conditions: [],
      maxTurns: 0,
      maxToolCalls: 0,
      memoryKey: '{{ $input.customerId }}',
    };

    expect(buildAiAgentConfigEcho(raw, USED)).toStrictEqual(raw);
  });
});

describe('AI 에이전트의 모든 출력이 같은 설정을 에코한다', () => {
  type Json = Record<string, unknown>;
  const REFUND = { id: 'refund', label: '환불', prompt: '환불을 원하면' };
  /** 작성자가 저장한 원본. 엔진은 표현식을 평가한 값을 `config` 로 따로 넘긴다 */
  const RAW: Json = {
    model: '{{ vars.model }}',
    llmConfigId: 'llm-1',
    systemPrompt: '{{ vars.persona }}',
    userPrompt: '{{ $input.message }}',
    conditions: [REFUND],
    knowledgeBases: [],
    mcpServers: [],
    includeSystemContext: false,
    contextScope: 'none',
    memoryStrategy: 'manual',
    maxToolCalls: 3,
    apiKey: 'sk-secret',
  };
  const EVALUATED: Json = {
    ...RAW,
    model: 'gpt-4o',
    systemPrompt: '친절하게',
    userPrompt: '안녕하세요',
  };
  const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
  const chat = jest.fn();
  const answer = () =>
    chat.mockResolvedValueOnce({
      content: '답',
      usage,
      model: 'gpt-4o',
      finishReason: 'stop',
    });
  const leaveByCondition = () =>
    chat.mockResolvedValueOnce({
      content: '',
      usage,
      model: 'gpt-4o',
      finishReason: 'tool_calls',
      toolCalls: [
        { id: 'c1', name: 'cond_refund', arguments: '{"reason":"환불"}' },
      ],
    });
  const handler = new AiAgentHandler({
    resolveConfig: jest.fn().mockResolvedValue({
      id: 'llm-1',
      provider: 'openai',
      defaultModel: 'gpt-4o',
    }),
    embed: jest.fn(),
    chat,
  } as never);

  const visit = async (mode: string): Promise<Json> =>
    (await handler.execute(undefined, { ...EVALUATED, mode }, {
      executionId: 'exec-1',
      workflowId: 'wf-1',
      nodeId: 'ai-1',
      variables: { __workspaceId: 'ws-1' },
      nodeOutputCache: {},
      rawConfig: { ...RAW, mode },
    } as unknown as ExecutionContext)) as unknown as Json;
  /** 엔진처럼 원본 설정을 상태에 실어 다음 턴을 부른다 */
  const stateOf = (output: Json): Json => ({
    ...(output._resumeState as Json),
    rawConfig: { ...RAW, mode: 'multi_turn' },
  });
  const say = async (output: Json): Promise<Json> =>
    (await handler.processMultiTurnMessage(
      '환불해 주세요',
      stateOf(output),
    )) as unknown as Json;
  const expected = (mode: 'single_turn' | 'multi_turn') =>
    buildAiAgentConfigEcho({ ...RAW, mode }, { mode, model: 'gpt-4o' });

  beforeEach(() => chat.mockReset());

  it('단일 턴은 정상으로 끝나도 조건으로 나가도 실패해도 같다', async () => {
    answer();
    const done = await visit('single_turn');
    leaveByCondition();
    const left = await visit('single_turn');
    chat.mockRejectedValueOnce(new Error('LLM down'));
    const failed = await visit('single_turn');

    expect([done.port, left.port, failed.port]).toEqual([
      'out',
      'refund',
      'error',
    ]);
    for (const output of [done, left, failed]) {
      expect(output.config).toStrictEqual(expected('single_turn'));
    }
  });

  it('멀티턴은 첫 대기 · 다음 대기 · 조건 · 사용자 종료 · 실패가 모두 같다', async () => {
    const first = await visit('multi_turn');
    answer();
    const next = await say(first);
    leaveByCondition();
    const left = await say(next);
    const ended = handler.endMultiTurnConversation(
      stateOf(next),
      'user_ended',
    ) as unknown as Json;
    const failed = handler.endMultiTurnConversation(stateOf(next), 'error', {
      code: 'LLM_CALL_FAILED',
      message: 'LLM down',
    }) as unknown as Json;

    expect([first.status, next.status, left.port, ended.port]).toEqual([
      'waiting_for_input',
      'waiting_for_input',
      'refund',
      'user_ended',
    ]);
    expect(failed.port).toBe('error');
    for (const output of [first, next, left, ended, failed]) {
      expect(output.config).toStrictEqual(expected('multi_turn'));
    }
  });

  it('상태에 원본이 없는 옛 대화는 모든 출력이 상태에 남은 값을 싣는다', async () => {
    const first = await visit('multi_turn');
    const bare = first._resumeState as Json;
    expect(bare).not.toHaveProperty('rawConfig');
    const turn = async (state: Json) =>
      (await handler.processMultiTurnMessage(
        '환불해 주세요',
        state,
      )) as unknown as Json;

    answer();
    const next = await turn(bare);
    leaveByCondition();
    const left = await turn(bare);
    answer();
    const last = await turn({ ...bare, maxTurns: 1 });
    const ended = handler.endMultiTurnConversation(
      bare,
      'user_ended',
    ) as unknown as Json;

    expect([next.status, left.port, last.port, ended.port]).toEqual([
      'waiting_for_input',
      'refund',
      'max_turns',
      'user_ended',
    ]);
    const kept = {
      mode: 'multi_turn',
      model: 'gpt-4o',
      responseFormat: 'text',
      knowledgeBases: [],
      conditions: [REFUND],
      maxTurns: 20,
      maxToolCalls: 3,
    };
    for (const output of [next, left, ended]) {
      expect(JSON.parse(JSON.stringify(output.config))).toStrictEqual(kept);
    }
    expect(JSON.parse(JSON.stringify(last.config))).toStrictEqual({
      ...kept,
      maxTurns: 1,
    });
  });
});
