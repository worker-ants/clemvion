import { AiAgentHandler } from '../../nodes/ai/ai-agent/ai-agent.handler';
import { InformationExtractorHandler } from '../../nodes/ai/information-extractor/information-extractor.handler';
import type { ExecutionContext } from '../../nodes/core/node-handler.interface';
import { memoryScopeKeyOf } from '../agent-memory/memory-scope-key';
import { ConversationThreadService } from './conversation-thread/conversation-thread.service';
import type { ExecutionEngineService } from './execution-engine.service';
import { createEngineServiceHarness } from './__test-utils__/engine-service-harness';
import { resumeCheckpointSchema } from './utils/resume-state.schema';

/**
 * 멀티턴 AI 노드의 메모리 설정과 한도가 다음 턴에도 남는지 본다(CLE-T-00GXD9).
 *
 * 첫 턴은 실제 핸들러가 돌리고 그 상태를 엔진이 체크포인트로 저장했다가 되살린다. 핸들러의 상태를 그대로 다음 턴에 넘기는
 * 시험은 이 경로를 지나지 않아 저장하지 않는 필드를 알아채지 못한다.
 */
type Row = Record<string, unknown>;
type NodeRef = { id: string; type: string; config: Row };
type Subject = {
  buildResumeCheckpoint: (state: unknown) => Row | undefined;
  buildRetryReentryState: (
    execution: { id: string; workflowId: string; startedAt: Date },
    node: NodeRef,
    context: ExecutionContext,
    saved: Row,
    opts?: { resumeMode?: boolean; nodeExecutionId?: string },
  ) => { resumeState: Row };
  contextService: {
    createContext: (
      executionId: string,
      workflowId: string,
      opts: { initialVariables: Row },
    ) => ExecutionContext;
  };
};

const EXECUTION_ID = 'exec-memory-1';
/** DB 의 JSONB 를 거친 값. `undefined` 인 키는 사라진다. */
const stored = (value: unknown) => JSON.parse(JSON.stringify(value)) as Row;

describe('ExecutionEngineService — 다음 턴의 메모리 설정과 한도', () => {
  let engine: Subject;
  let threads: ConversationThreadService;
  let context: ExecutionContext;
  let llm: Record<string, jest.Mock>;
  let memory: Record<string, jest.Mock>;

  beforeEach(async () => {
    const { service } = await createEngineServiceHarness();
    engine = service as ExecutionEngineService as unknown as Subject;
    threads = new ConversationThreadService();
    context = engine.contextService.createContext(EXECUTION_ID, 'wf-1', {
      initialVariables: { __workspaceId: 'ws-1' },
    });
    llm = {
      resolveConfig: jest.fn((id?: string) =>
        Promise.resolve({
          id: id ?? 'cfg-main',
          provider: 'openai',
          defaultModel: `model-of-${id ?? 'cfg-main'}`,
        }),
      ),
      chat: jest.fn().mockResolvedValue({
        content: '네, 확인했습니다.',
        usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
        model: 'gpt-4o',
        finishReason: 'stop',
      }),
      embed: jest.fn(),
    };
    memory = {
      resolveScopeKey: jest.fn(
        (key: unknown, executionId: string) =>
          memoryScopeKeyOf(key) ?? executionId,
      ),
      recall: jest.fn().mockResolvedValue([]),
      scheduleExtraction: jest.fn().mockResolvedValue(true),
    };
  });

  /** 저장한 값에서 다음 턴의 상태를 만든다. */
  function restore(node: NodeRef, saved: Row): Row {
    return engine.buildRetryReentryState(
      { id: EXECUTION_ID, workflowId: 'wf-1', startedAt: new Date() },
      node,
      context,
      saved,
      { resumeMode: true, nodeExecutionId: 'ne-1' },
    ).resumeState;
  }

  /** 한 턴이 끝난 뒤의 상태를 저장했다가 되살린다. 저장하는 필드는 모두 체크포인트 스키마에 있어야 한다. */
  function throughCheckpoint(node: NodeRef, state: unknown): Row {
    const checkpoint = engine.buildResumeCheckpoint(state);
    expect(
      resumeCheckpointSchema.strict().safeParse(checkpoint).error,
    ).toBeUndefined();
    return restore(node, stored(checkpoint));
  }

  describe('AI 에이전트', () => {
    const settings = {
      memoryStrategy: 'persistent',
      memoryTokenBudget: 900,
      memoryTopK: 7,
      memoryThreshold: 0.42,
      memoryTtlDays: 30,
      embeddingModelConfigId: 'cfg-embedding',
      summaryModelConfigId: 'cfg-summary',
      extractionModelConfigId: 'cfg-extraction',
      contextInjectionMode: 'system_text',
    };
    const nodeOf = (config: Row): NodeRef => ({
      id: 'agent-1',
      type: 'ai_agent',
      config: {
        mode: 'multi_turn',
        model: 'gpt-4o',
        systemPrompt: '상담원입니다.',
        ...config,
      },
    });
    const handlerOf = () =>
      new AiAgentHandler(llm as never, [], undefined, threads, memory as never);

    /** 첫 턴. 엔진이 평가한 설정(`evaluated`)과 저장한 원본 설정을 함께 넘긴다. */
    async function firstTurn(node: NodeRef, evaluated: Row = {}) {
      const result = (await handlerOf().execute(
        undefined,
        { ...node.config, ...evaluated },
        { ...context, nodeId: node.id, rawConfig: node.config },
      )) as { _resumeState: Row };
      return result._resumeState;
    }

    async function nextTurn(state: Row, message: string) {
      const result = (await handlerOf().processMultiTurnMessage(
        message,
        state,
      )) as { _resumeState: Row };
      return result._resumeState;
    }

    it('모든 턴에서 처음 정한 메모리 범위 키와 설정으로 회수하고 추출한다', async () => {
      const node = nodeOf({
        ...settings,
        memoryKey: '{{ $input.customerId }}',
      });
      const first = await firstTurn(node, { memoryKey: 'customer-7' });

      const second = await nextTurn(throughCheckpoint(node, first), '안녕');
      await nextTurn(throughCheckpoint(node, second), '배송은요?');

      expect(memory.recall).toHaveBeenCalledTimes(2);
      for (const call of memory.recall.mock.calls) {
        expect(call[1]).toBe('customer-7');
        expect(call[3]).toEqual({ embeddingModelConfigId: 'cfg-embedding' });
        expect(call[4]).toEqual({ topK: 7, threshold: 0.42 });
      }
      const extractions = memory.scheduleExtraction.mock.calls.map(
        ([job]) => job as Row & { turns: { text: string }[] },
      );
      for (const job of extractions) {
        expect(job).toMatchObject({
          scopeKey: 'customer-7',
          extractionModelConfigId: 'cfg-extraction',
          embeddingModelConfigId: 'cfg-embedding',
          ttlDays: 30,
        });
      }
      // 추출 기준점도 저장한다. 앞 턴에서 이미 추출한 대화를 다시 추출하지 않는다.
      const last = extractions.at(-1)!;
      expect(last.turns.map((turn) => turn.text)).toEqual([
        '배송은요?',
        '네, 확인했습니다.',
      ]);
    });

    it('롤링 요약도 다음 턴에 이어서 적용한다', async () => {
      for (let i = 0; i < 6; i++) {
        threads.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev', label: '앞 노드', type: 'ai_agent' },
          content: 'w'.repeat(500),
        });
      }
      const node = nodeOf({
        memoryStrategy: 'summary_buffer',
        memoryTokenBudget: 300,
        summaryModelConfigId: 'cfg-summary',
      });
      const first = await firstTurn(node);
      llm.chat.mockResolvedValueOnce({
        content: '앞 대화 요약',
        usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
        model: 'gpt-4o-mini',
        finishReason: 'stop',
      });
      await nextTurn(throughCheckpoint(node, first), '첫 번째 질문입니다.');

      const [summaryCall, answerCall] = llm.chat.mock.calls as [
        { id: string },
        { messages: { role: string; content: string }[] },
      ][];
      expect(summaryCall[0].id).toBe('cfg-summary');
      expect(answerCall[1].messages[0].content).toContain('앞 대화 요약');
      expect(memory.recall).not.toHaveBeenCalled();
    });

    it('되살린 설정이 첫 턴의 설정과 같다', async () => {
      const node = nodeOf({ ...settings, memoryKey: 'team-a' });
      const first = await firstTurn(node);
      const restored = throughCheckpoint(node, first);
      const keys = [...Object.keys(settings), 'memoryKey'];
      const pick = (state: Row) =>
        Object.fromEntries(keys.map((key) => [key, state[key]]));
      expect(pick(restored)).toEqual(pick(first));
      expect(pick(restored)).toEqual({ ...settings, memoryKey: 'team-a' });
    });

    it('체크포인트에 모델 설정 ID 를 남기지 않는다', async () => {
      const node = nodeOf({
        ...settings,
        memoryKey: 'team-a',
        llmConfigId: 'cfg-chat',
      });
      const saved = stored(engine.buildResumeCheckpoint(await firstTurn(node)));
      expect(saved.memoryScopeKey).toBe('team-a');
      expect(JSON.stringify(saved)).not.toMatch(/cfg-/);
    });

    it('키를 정하지 않은 대화는 실행 하나로 범위를 좁힌다', async () => {
      const node = nodeOf({
        ...settings,
        memoryKey: '{{ $input.customerId }}',
      });
      const first = await firstTurn(node, { memoryKey: undefined });
      await nextTurn(throughCheckpoint(node, first), '안녕');
      expect(memory.recall.mock.calls.at(-1)![1]).toBe(EXECUTION_ID);
    });

    it('숫자로 평가된 키는 같은 값의 문자열로 쓴다', async () => {
      const node = nodeOf({
        ...settings,
        memoryKey: '{{ $input.customerId }}',
      });
      const first = await firstTurn(node, { memoryKey: 1024 });
      await nextTurn(throughCheckpoint(node, first), '안녕');
      expect(memory.recall.mock.calls.map((call) => call[1] as string)).toEqual(
        ['1024'],
      );
    });

    describe('키를 저장하지 않던 때의 체크포인트', () => {
      const oldCheckpoint = {
        schemaVersion: 1,
        messages: [{ role: 'system', content: '상담원입니다.' }],
        turnCount: 1,
        model: 'gpt-4o',
      };

      it.each([
        ['고정 값이면 그 값', 'team-a', 'team-a'],
        ['비어 있으면 실행 하나', undefined, EXECUTION_ID],
        ['빈 문자열이면 실행 하나', '', EXECUTION_ID],
      ])('%s 범위로 이어 간다', async (_label, memoryKey, scope) => {
        const node = nodeOf({ ...settings, memoryKey });
        await nextTurn(restore(node, oldCheckpoint), '안녕');
        expect(
          memory.recall.mock.calls.map((call) => call[1] as string),
        ).toEqual([scope]);
      });

      it.each([
        '{{ $input.customerId }}',
        'c-{{ $input.customerId }}',
        '{{ $input.customer.id }}',
      ])(
        '표현식(%s)이면 처음 값을 알 수 없어 회수와 추출 없이 요약만 한다',
        async (memoryKey) => {
          const node = nodeOf({ ...settings, memoryKey });
          const second = await nextTurn(restore(node, oldCheckpoint), '안녕');
          const third = throughCheckpoint(node, second);
          expect(third.memoryStrategy).toBe('summary_buffer');
          await nextTurn(third, '배송은요?');
          expect(memory.recall).not.toHaveBeenCalled();
          expect(memory.scheduleExtraction).not.toHaveBeenCalled();
        },
      );
    });

    it('마지막 턴을 다시 시도할 때도 처음 정한 키를 쓴다', async () => {
      const node = nodeOf({
        ...settings,
        memoryKey: '{{ $input.customerId }}',
      });
      const first = await firstTurn(node, { memoryKey: 'customer-7' });
      const second = await nextTurn(throughCheckpoint(node, first), '안녕');
      const failed = handlerOf().endMultiTurnConversation(
        throughCheckpoint(node, second),
        'error',
        {
          code: 'LLM_RATE_LIMIT',
          message: 'rate limited',
          details: { retryable: true },
        },
      ) as { _retryState: Row };

      expect(second.memoryState).toBeDefined();
      const restored = restore(node, stored(failed._retryState));
      expect(restored).toMatchObject({
        memoryStrategy: 'persistent',
        memoryKey: 'customer-7',
        memoryState: second.memoryState,
      });
      memory.recall.mockClear();
      await nextTurn(restored, '안녕');
      expect(memory.recall.mock.calls.map((call) => call[1] as string)).toEqual(
        ['customer-7'],
      );
    });

    // 한도를 채운 뒤에 두 번을 더 부른다. 앞 턴의 횟수를 잃으면 두 경우의 호출 수가 같아진다.
    it.each([
      [1, 4],
      [2, 3],
    ])(
      '도구 호출 한도 2 에서 앞 턴까지 %i 번 불렀으면 다음 턴에 모델을 %i 번 부른다',
      async (toolCalls, modelCalls) => {
        const node = nodeOf({ maxToolCalls: 2 });
        const first = await firstTurn(node);
        llm.chat.mockResolvedValue({
          content: '',
          toolCalls: [{ id: 'call-1', name: 'lookup', arguments: '{}' }],
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          model: 'gpt-4o',
          finishReason: 'tool_calls',
        });
        await nextTurn(
          throughCheckpoint(node, { ...first, toolCalls }),
          '안녕',
        );
        expect(llm.chat).toHaveBeenCalledTimes(modelCalls);
      },
    );

    it.each([0, undefined])(
      '도구 호출 한도가 %s 이면 첫 턴과 다음 턴에 모두 기본값 10 을 쓴다',
      async (maxToolCalls) => {
        const node = nodeOf({ maxToolCalls });
        const first = await firstTurn(node);
        expect(first.maxToolCalls).toBe(10);
        expect(throughCheckpoint(node, first).maxToolCalls).toBe(10);
      },
    );

    it.each([
      [undefined, 20],
      [0, 0],
      [3, 3],
    ])('턴 한도 %s 는 다음 턴에 %i 로 읽는다', async (maxTurns, expected) => {
      const node = nodeOf({ maxTurns });
      const first = await firstTurn(node);
      expect(first.maxTurns).toBe(expected);
      expect(throughCheckpoint(node, first).maxTurns).toBe(expected);
    });
  });

  describe('정보 추출기', () => {
    const settings = {
      memoryStrategy: 'persistent',
      memoryTtlDays: 14,
      embeddingModelConfigId: 'cfg-embedding',
      extractionModelConfigId: 'cfg-extraction',
    };
    const nodeOf = (config: Row): NodeRef => ({
      id: 'ie-1',
      type: 'information_extractor',
      config: {
        mode: 'multi_turn',
        model: 'gpt-4o-mini',
        inputField: 'Alice 입니다.',
        outputSchema: [
          { name: 'name', type: 'string', required: true },
          { name: 'email', type: 'string', required: true },
        ],
        ...config,
      },
    });
    const handlerOf = () =>
      new InformationExtractorHandler(llm as never, threads, memory as never);
    const reply = (over: Row) => ({
      content: '',
      usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
      model: 'gpt-4o-mini',
      finishReason: 'stop',
      ...over,
    });

    async function firstTurn(node: NodeRef, evaluated: Row = {}) {
      llm.chat.mockResolvedValue(reply({ content: '이메일이 무엇인가요?' }));
      const result = (await handlerOf().execute(
        {},
        { ...node.config, ...evaluated },
        { ...context, nodeId: node.id, rawConfig: node.config },
      )) as { _resumeState: Row };
      return result._resumeState;
    }

    it('대화가 끝날 때 처음 정한 메모리 범위 키로 추출한다', async () => {
      const node = nodeOf({
        ...settings,
        llmConfigId: 'cfg-node',
        memoryKey: '{{ $input.customerId }}',
      });
      const first = await firstTurn(node, { memoryKey: 'customer-7' });

      llm.chat.mockResolvedValue(
        reply({
          toolCalls: [
            {
              id: 'call-1',
              name: 'finalize_extraction',
              arguments: JSON.stringify({
                name: 'Alice',
                email: 'alice@example.com',
              }),
            },
          ],
        }),
      );
      await handlerOf().processMultiTurnMessage(
        'alice@example.com',
        throughCheckpoint(node, first),
      );

      expect(memory.scheduleExtraction).toHaveBeenCalledTimes(1);
      expect(memory.scheduleExtraction.mock.calls[0][0]).toMatchObject({
        scopeKey: 'customer-7',
        extractionModelConfigId: 'cfg-extraction',
        embeddingModelConfigId: 'cfg-embedding',
        ttlDays: 14,
        llmConfigId: 'cfg-node',
        model: 'gpt-4o-mini',
      });
    });

    it('이전 대화를 넣은 기록을 끝날 때의 출력까지 남긴다', async () => {
      threads.appendAiAssistantMessage(context, {
        node: { id: 'agent-prev', label: '앞 노드', type: 'ai_agent' },
        content: '앞에서 나눈 대화',
      });
      const node = nodeOf({
        contextScope: 'thread',
        contextInjectionMode: 'messages',
      });
      const first = await firstTurn(node);
      expect(first.contextInjection).toBeDefined();
      expect(throughCheckpoint(node, first).contextInjection).toEqual(
        first.contextInjection,
      );
    });

    it.each([
      [undefined, 10],
      [0, 0],
      [4, 4],
    ])('턴 한도 %s 는 다음 턴에 %i 로 읽는다', async (maxTurns, expected) => {
      const node = nodeOf({ maxTurns });
      const first = await firstTurn(node);
      expect(first.maxTurns).toBe(expected);
      expect(throughCheckpoint(node, first).maxTurns).toBe(expected);
    });

    it('메모리를 쓰지 않으면 메모리 설정을 되살리지 않는다', async () => {
      const node = nodeOf({ memoryKey: 'team-a' });
      const restored = throughCheckpoint(node, await firstTurn(node));
      expect(restored.memoryStrategy).toBe('manual');
      expect(restored.memoryConfig).toBeUndefined();
    });
  });
});
