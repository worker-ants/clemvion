/**
 * Auto-memory strategy integration tests for AI Agent (single-turn focus).
 *
 * Covers spec/4-nodes/3-ai/1-ai-agent.md §6.1 (1.3 recall / 1.5 summary) and
 * the meta.memory echo (§7), plus the **manual backward-compat regression**
 * invariant (memoryStrategy unset/manual → contextScope path 100% unchanged,
 * no meta.memory).
 */
import { AiAgentHandler } from './ai-agent.handler';
import { aiAgentLlmCallTimeoutMs } from './llm-call-timeout';
import { ConversationThreadService } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import { ExecutionContext } from '../../core/node-handler.interface';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';
import type {
  AgentMemoryService,
  RecalledMemory,
} from '../../../modules/agent-memory/agent-memory.service';

function makeContext(
  overrides: Partial<ExecutionContext> = {},
): ExecutionContext {
  return {
    executionId: 'exec-1',
    workflowId: 'wf-1',
    nodeId: 'agent-1',
    variables: { __workspaceId: 'ws-1' },
    nodeOutputCache: {},
    structuredOutputCache: {},
    engineResolvedConfigCache: {},
    conversationThread: createEmptyConversationThread(),
    recursionDepth: 0,
    ...overrides,
  };
}

/**
 * resume-state 의 증분 추출 watermark 접근자 — **신 namespace `memoryState`
 * 만** 읽는다 (구 평면 키 폴백 없음). 이로써 ai_agent 가 watermark 를
 * memoryState sub-namespace 에 실제로 영속하는지(I12) 회귀로 보장한다.
 */
function getWatermark(state: Record<string, unknown>): number | undefined {
  const ns = state.memoryState as
    { lastExtractionTurnSeq?: number } | undefined;
  return ns?.lastExtractionTurnSeq;
}

describe('AiAgentHandler — auto-memory strategy', () => {
  let mockLlmService: Record<string, jest.Mock>;
  let conversationThreadService: ConversationThreadService;
  let agentMemoryService: {
    resolveScopeKey: jest.Mock;
    recall: jest.Mock;
    scheduleExtraction: jest.Mock;
  };

  function buildHandler(): AiAgentHandler {
    return new AiAgentHandler(
      mockLlmService as never,
      [],
      undefined,
      conversationThreadService,
      agentMemoryService as unknown as AgentMemoryService,
    );
  }

  function seedThreadFromOtherNode(context: ExecutionContext): void {
    conversationThreadService.appendAiAssistantMessage(context, {
      node: { id: 'agent-prev', label: 'PrevAgent', type: 'ai_agent' },
      content: 'Earlier assistant turn',
    });
  }

  beforeEach(() => {
    mockLlmService = {
      // config.id 별 defaultModel — 보조콜(summary/extraction)이 전용 config 의
      // defaultModel 로 호출되는지 검증하기 위해 id 분기 mock.
      resolveConfig: jest.fn().mockImplementation((id?: string) => {
        const byId: Record<
          string,
          { id: string; provider: string; defaultModel: string }
        > = {
          'summary-cfg': {
            id: 'summary-cfg',
            provider: 'openai',
            defaultModel: 'cheap-mini',
          },
          'extract-cfg': {
            id: 'extract-cfg',
            provider: 'openai',
            defaultModel: 'cheap-extract',
          },
        };
        return Promise.resolve(
          (id && byId[id]) ?? {
            id: 'cfg-1',
            provider: 'openai',
            defaultModel: 'gpt-4o',
          },
        );
      }),
      chat: jest.fn().mockResolvedValue({
        content: 'AI response',
        usage: { inputTokens: 50, outputTokens: 20, totalTokens: 70 },
        model: 'gpt-4o',
        finishReason: 'stop',
      }),
      embed: jest.fn(),
    };
    conversationThreadService = new ConversationThreadService();
    agentMemoryService = {
      resolveScopeKey: jest.fn((key: string | undefined, exec: string) =>
        key && key.trim() !== '' ? key : exec,
      ),
      recall: jest.fn().mockResolvedValue([] as RecalledMemory[]),
      // 기본은 enqueue 수락 (true) — M1: 수락된 경우에만 watermark 전진.
      scheduleExtraction: jest.fn().mockResolvedValue(true),
    };
  });

  describe('manual backward-compat regression (CRITICAL invariant)', () => {
    it('memoryStrategy unset → contextScope path unchanged, no meta.memory', async () => {
      const context = makeContext();
      seedThreadFromOtherNode(context);
      const handler = buildHandler();

      const result = await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'You are helpful',
          userPrompt: 'How are you?',
          responseFormat: 'text',
          maxToolCalls: 10,
          contextScope: 'thread',
          contextInjectionMode: 'messages',
          // memoryStrategy intentionally absent (legacy workflow shape).
        },
        context,
      );

      // contextInjection still echoed; meta.memory must NOT appear.
      const meta = (result as { meta?: Record<string, unknown> }).meta ?? {};
      expect(meta.contextInjection).toBeDefined();
      expect(meta.memory).toBeUndefined();
      // No summary mutation on the thread.
      expect(
        conversationThreadService.getThread(context).runningSummary,
      ).toBeUndefined();
      // No recall call for manual strategy.
      expect(agentMemoryService.recall).not.toHaveBeenCalled();

      // Injected thread turns still prepended (manual messages mode unchanged).
      const llmCall = mockLlmService.chat.mock.calls[0][1] as {
        messages: { role: string; content: string }[];
      };
      expect(llmCall.messages[0].role).toBe('system');
      expect(llmCall.messages[1].content).toContain('Earlier assistant turn');
    });

    it("explicit memoryStrategy:'manual' behaves identically (no meta.memory)", async () => {
      const context = makeContext();
      const handler = buildHandler();
      const result = await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: 'Hi',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'manual',
        },
        context,
      );
      const meta = (result as { meta?: Record<string, unknown> }).meta ?? {};
      expect(meta.memory).toBeUndefined();
      expect(agentMemoryService.recall).not.toHaveBeenCalled();
    });
  });

  describe('summary_buffer (single-turn)', () => {
    it('echoes meta.memory with strategy + recalledCount=0 + no summary under budget', async () => {
      const context = makeContext();
      const handler = buildHandler();
      const result = await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: 'Hi',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'summary_buffer',
          memoryTokenBudget: 100000,
        },
        context,
      );
      const meta = (result as { meta?: Record<string, unknown> }).meta ?? {};
      expect(meta.memory).toMatchObject({
        strategy: 'summary_buffer',
        summarized: false,
        recalledCount: 0,
      });
      // summary_buffer never recalls.
      expect(agentMemoryService.recall).not.toHaveBeenCalled();
      // Only the main chat call (no summary LLM call under budget).
      expect(mockLlmService.chat).toHaveBeenCalledTimes(1);
    });

    it('multi_turn: first turn over budget sets runningSummary, second turn reuses it in the stable prefix', async () => {
      const context = makeContext();
      // 예산 초과를 강제하기 위해 다른 노드의 큰 turn 들을 thread 에 seed.
      const big = 'w'.repeat(500);
      for (let i = 0; i < 6; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev', label: 'Prev', type: 'ai_agent' },
          content: big,
        });
      }
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-1',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 20,
          memoryStrategy: 'summary_buffer',
          memoryTokenBudget: 300,
        },
        context,
      );
      const state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;
      // 첫 waiting tick — LLM/요약 콜 없음 (user query 도착 전).
      expect(mockLlmService.chat).not.toHaveBeenCalled();

      // ── Turn 1: 예산 초과 → 요약 콜(1) + 메인 콜(1). ──
      mockLlmService.chat
        .mockResolvedValueOnce({
          content: 'TURN1 ROLLING SUMMARY',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          model: 'gpt-4o',
          finishReason: 'stop',
        })
        .mockResolvedValueOnce({
          content: 'first answer',
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });
      await handler.processMultiTurnMessage('첫 질문', state);

      // runningSummary 가 thread (state.conversationThreadRef) 에 영속.
      expect(conversationThreadService.getThread(context).runningSummary).toBe(
        'TURN1 ROLLING SUMMARY',
      );
      const turn1Calls = mockLlmService.chat.mock.calls.length;

      // ── Turn 2: 동일 thread 재사용. 이미 압축된 turn 은 재요약 금지 →
      //    요약 콜 없이 메인 콜만, 그리고 stable prefix 에 기존 요약이 포함. ──
      mockLlmService.chat.mockResolvedValue({
        content: 'second answer',
        usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
        model: 'gpt-4o',
        finishReason: 'stop',
      });
      const turn2 = await handler.processMultiTurnMessage(
        '두 번째 질문',
        state,
      );

      // 두 번째 turn 은 메인 콜 1회만 추가 (재요약 없음 — 캐시 보호 불변식).
      expect(mockLlmService.chat.mock.calls.length).toBe(turn1Calls + 1);

      // 두 번째 turn 의 system 메시지에 기존 요약이 stable prefix 로 회수돼야 한다.
      const mainCall = mockLlmService.chat.mock.calls.at(-1)?.[1] as {
        messages: { role: string; content: string }[];
      };
      const systemMsg = mainCall.messages.find((m) => m.role === 'system');
      expect(systemMsg?.content).toContain('TURN1 ROLLING SUMMARY');

      const meta = (turn2 as { meta?: Record<string, unknown> }).meta ?? {};
      expect(meta.memory).toMatchObject({ strategy: 'summary_buffer' });
    });

    it('multi-turn: summary 압축이 진행되면 누적 _resumeState.messages 를 물리 축소 (system+휘발성 꼬리 유지)', async () => {
      const context = makeContext();
      const big = 'w'.repeat(600);
      // 다른 노드의 큰 turn 들을 seed 해 첫 user turn 에서 예산 초과 → 요약.
      for (let i = 0; i < 6; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev', label: 'Prev', type: 'ai_agent' },
          content: big,
        });
      }
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-1',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 50,
          memoryStrategy: 'summary_buffer',
          memoryTokenBudget: 200,
        },
        context,
      );
      let state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;

      // 매 turn: (요약 콜 발생 시) 요약 + 메인 콜. 요약 콜은 압축이 진행될 때만.
      function queueAnswer(answer: string): void {
        mockLlmService.chat.mockResolvedValueOnce({
          content: answer,
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });
      }
      function queueSummary(): void {
        mockLlmService.chat.mockResolvedValueOnce({
          content: 'ROLLING SUMMARY',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });
      }

      // ── Turn 1: seeded turns 예산 초과 → 요약 콜 + 메인 콜. ──
      queueSummary();
      queueAnswer('answer-1');
      const r1 = await handler.processMultiTurnMessage('질문1', state);
      state = (r1 as { _resumeState: Record<string, unknown> })._resumeState;
      expect(conversationThreadService.getThread(context).runningSummary).toBe(
        'ROLLING SUMMARY',
      );
      const len1 = (state.messages as unknown[]).length;

      // ── Turn 2: 다시 큰 seeded turn 추가 → 재요약 트리거(summarizedUpToSeq
      //    전진) → 직전 누적 user 교환을 물리 압축해야 한다. ──
      for (let i = 0; i < 4; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev2', label: 'Prev2', type: 'ai_agent' },
          content: big,
        });
      }
      queueSummary();
      queueAnswer('answer-2');
      const r2 = await handler.processMultiTurnMessage('질문2', state);
      state = (r2 as { _resumeState: Record<string, unknown> })._resumeState;

      const meta2 = (r2 as { meta?: Record<string, unknown> }).meta ?? {};
      expect(meta2.memory).toMatchObject({
        strategy: 'summary_buffer',
        summarized: true,
      });

      const msgs2 = state.messages as {
        role: string;
        content: string;
        toolCallId?: string;
        toolCalls?: { id: string }[];
      }[];

      // system 메시지 1개 유지 + 요약 포함.
      const systemMsgs = msgs2.filter((m) => m.role === 'system');
      expect(systemMsgs).toHaveLength(1);
      expect(systemMsgs[0].content).toContain('ROLLING SUMMARY');

      // 물리 압축 흔적 — compactedMessages > 0 (직전 turn 의 오래된 exchange 제거).
      expect(
        (meta2.memory as { compactedMessages?: number }).compactedMessages,
      ).toBeGreaterThan(0);

      // 압축으로 누적 messages 가 단조 증가하지 않음 — turn2 길이 ≤ turn1 길이 + 신규.
      // (압축이 없었다면 user2/assistant2 가 더해져 len1+2 였을 것)
      const len2 = msgs2.length;
      expect(len2).toBeLessThanOrEqual(len1);

      // 페어링 불변식 — 모든 tool 메시지는 직전 assistant.toolCalls 와 매칭, 고아 0.
      // (이 시나리오엔 tool 이 없지만 첫 비-system 메시지가 user 인지로 경계 검증)
      const firstNonSystem = msgs2.find((m) => m.role !== 'system');
      expect(firstNonSystem?.role).toBe('user');
    });

    it('multi-turn resume: summary 압축 chat 이 재주입된 state.* 를 llm_usage_log llmContext 로 채운다 (attribution 회귀 고정 — ai-turn-executor.ts:2298~2302)', async () => {
      // single-turn 경로(context.*)는 위 "compresses oldest turns" 회귀 테스트가
      // 이미 실값 검증한다. resume 경로는 핸들러가 context 대신 재구성 state 만
      // 받으므로 `state.workflowId`/`state.executionId`/`state.nodeExecutionId` →
      // 요약 chat 3번째 인자(LlmCallContext) 조립을 별도로 실값 왕복 검증한다.
      // (동일 클래스 오배선 — IE nodeId↔nodeExecutionId 혼용, 커밋 2db810893 — 재발 방지.)
      const context = makeContext();
      const big = 'w'.repeat(600);
      for (let i = 0; i < 6; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev', label: 'Prev', type: 'ai_agent' },
          content: big,
        });
      }
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-1',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 50,
          memoryStrategy: 'summary_buffer',
          memoryTokenBudget: 200,
        },
        context,
      );
      const state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;

      // 엔진 buildRetryReentryState 가 resume 턴마다 재주입하는 attribution 식별자를
      // 시뮬레이션 (checkpoint 미영속 — CREDENTIAL_CONTEXT_FIELDS. 프로덕션은 매 turn
      // 엔진이 현재 NodeExecution row PK 와 함께 state 에 주입한다).
      state.workflowId = 'wf-resume';
      state.executionId = 'exec-resume';
      state.nodeExecutionId = 'ne-resume-row';

      // resume 턴: seeded 예산 초과 → 요약 chat(첫 호출) + 메인 chat.
      mockLlmService.chat.mockClear();
      mockLlmService.chat
        .mockResolvedValueOnce({
          content: 'ROLLING SUMMARY',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          model: 'gpt-4o',
          finishReason: 'stop',
        })
        .mockResolvedValueOnce({
          content: 'answer',
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });

      const r = await handler.processMultiTurnMessage('질문', state);

      // 압축이 실제로 발생(요약 chat 발생)했는지 확인 — 이 단언의 전제.
      const meta = (r as { meta?: Record<string, unknown> }).meta ?? {};
      expect(meta.memory).toMatchObject({
        strategy: 'summary_buffer',
        summarized: true,
      });

      // 요약(압축) chat 이 첫 호출. 그 3번째 인자(LlmCallContext)가 재주입 state.* 를
      // Node 정의 id 가 아니라 그대로 담아야 한다 (workflow_id/execution_id/node_execution_id).
      expect(mockLlmService.chat.mock.calls[0][2]).toMatchObject({
        workflowId: 'wf-resume',
        executionId: 'exec-resume',
        nodeExecutionId: 'ne-resume-row',
      });
    });

    it('multi-turn: manual 전략은 누적 messages 무변경 (물리 압축 회귀 금지)', async () => {
      const context = makeContext();
      const big = 'w'.repeat(600);
      for (let i = 0; i < 6; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev', label: 'Prev', type: 'ai_agent' },
          content: big,
        });
      }
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-1',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 50,
          memoryStrategy: 'manual',
          memoryTokenBudget: 200,
        },
        context,
      );
      let state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;

      function queueAnswer(answer: string): void {
        mockLlmService.chat.mockResolvedValueOnce({
          content: answer,
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });
      }

      queueAnswer('answer-1');
      const r1 = await handler.processMultiTurnMessage('질문1', state);
      state = (r1 as { _resumeState: Record<string, unknown> })._resumeState;
      const len1 = (state.messages as unknown[]).length;

      // 더 많은 seeded turn 을 추가해도 manual 은 요약/압축을 절대 안 한다.
      for (let i = 0; i < 6; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev2', label: 'Prev2', type: 'ai_agent' },
          content: big,
        });
      }
      queueAnswer('answer-2');
      const r2 = await handler.processMultiTurnMessage('질문2', state);
      state = (r2 as { _resumeState: Record<string, unknown> })._resumeState;

      // meta.memory 미출현 (manual 불변식) + messages 는 user2/assistant2 만큼 순증가.
      const meta2 = (r2 as { meta?: Record<string, unknown> }).meta ?? {};
      expect(meta2.memory).toBeUndefined();
      const len2 = (state.messages as unknown[]).length;
      expect(len2).toBe(len1 + 2); // 압축 0 — user2 + assistant2 만 추가.
      // 요약 콜 자체가 없었어야 한다 (manual).
      expect(
        conversationThreadService.getThread(context).runningSummary,
      ).toBeUndefined();
    });

    // CLE-T-0R5SYN: 롤링 요약 chat 도 노드 취소 신호와 턴 응답 호출의 앱 타임아웃을 받는다.
    // 단일 턴은 `context.abortSignal`, 멀티턴 재개는 `options.signal` 이 신호다.
    describe('롤링 요약 chat 의 취소 신호 · 타임아웃', () => {
      const summaryThenAnswer = () =>
        mockLlmService.chat
          .mockResolvedValueOnce({
            content: 'ROLLING SUMMARY',
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            model: 'gpt-4o',
            finishReason: 'stop',
          })
          .mockResolvedValueOnce({
            content: 'answer',
            usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
            model: 'gpt-4o',
            finishReason: 'stop',
          });
      const seedBigTurns = (context: ExecutionContext) => {
        for (let i = 0; i < 6; i++) {
          conversationThreadService.appendAiAssistantMessage(context, {
            node: { id: 'agent-prev', label: 'Prev', type: 'ai_agent' },
            content: 'w'.repeat(600),
          });
        }
      };

      it('단일 턴: 요약 chat 이 context.abortSignal 과 턴 타임아웃을 받는다', async () => {
        const controller = new AbortController();
        const context = makeContext({ abortSignal: controller.signal });
        seedBigTurns(context);
        summaryThenAnswer();

        await buildHandler().execute(
          undefined,
          {
            mode: 'single_turn',
            model: 'gpt-4o',
            systemPrompt: 'Sys',
            userPrompt: 'Hi',
            responseFormat: 'text',
            maxToolCalls: 10,
            memoryStrategy: 'summary_buffer',
            memoryTokenBudget: 300,
          },
          context,
        );

        expect(mockLlmService.chat.mock.calls[0][3]).toEqual({
          signal: controller.signal,
          timeoutMs: aiAgentLlmCallTimeoutMs(),
        });
      });

      it('멀티턴 재개: 요약 chat 이 options.signal 과 턴 타임아웃을 받는다', async () => {
        const context = makeContext();
        seedBigTurns(context);
        const handler = buildHandler();
        const first = await handler.execute(
          undefined,
          {
            mode: 'multi_turn',
            model: 'gpt-4o',
            llmConfigId: 'cfg-1',
            systemPrompt: 'You are helpful',
            maxToolCalls: 10,
            maxTurns: 50,
            memoryStrategy: 'summary_buffer',
            memoryTokenBudget: 200,
          },
          context,
        );
        const state = (first as { _resumeState: Record<string, unknown> })
          ._resumeState;
        mockLlmService.chat.mockClear();
        summaryThenAnswer();
        const controller = new AbortController();

        await handler.processMultiTurnMessage('질문', state, {
          source: 'ai_message',
          signal: controller.signal,
        });

        expect(mockLlmService.chat.mock.calls[0][3]).toEqual({
          signal: controller.signal,
          timeoutMs: aiAgentLlmCallTimeoutMs(),
        });
      });
    });

    it('compresses oldest turns + sets runningSummary when over budget', async () => {
      const context = makeContext({ nodeExecutionId: 'ne-row-1' });
      // Seed many large turns from another node so working memory exceeds budget.
      const big = 'w'.repeat(500);
      for (let i = 0; i < 6; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev', label: 'Prev', type: 'ai_agent' },
          content: big,
        });
      }
      // First chat call = summary LLM call; second = main answer.
      mockLlmService.chat
        .mockResolvedValueOnce({
          content: 'ROLLING SUMMARY',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          model: 'gpt-4o',
          finishReason: 'stop',
        })
        .mockResolvedValueOnce({
          content: 'AI response',
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });
      const handler = buildHandler();
      const result = await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: 'Hi',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'summary_buffer',
          memoryTokenBudget: 300,
        },
        context,
      );
      const meta = (result as { meta?: Record<string, unknown> }).meta ?? {};
      expect(meta.memory).toMatchObject({
        strategy: 'summary_buffer',
        summarized: true,
        recalledCount: 0,
      });
      // runningSummary persisted on the thread for resume reuse.
      expect(conversationThreadService.getThread(context).runningSummary).toBe(
        'ROLLING SUMMARY',
      );
      // The system message carries the summary block (stable prefix).
      const mainCall = mockLlmService.chat.mock.calls[1][1] as {
        messages: { role: string; content: string }[];
      };
      const systemMsg = mainCall.messages.find((m) => m.role === 'system');
      expect(systemMsg?.content).toContain('ROLLING SUMMARY');
      // [Spec 7-llm-usage §1.3] 요약 압축 chat(첫 호출)도 context 의 attribution 을
      // 채워야 한다 — single-turn 은 config 에 workflow/nodeExecution 키가 없어 과거엔
      // NULL 로 적재되던 회귀를 고정한다 (ai-review Critical#1).
      expect(mockLlmService.chat.mock.calls[0][2]).toMatchObject({
        workflowId: 'wf-1',
        executionId: 'exec-1',
        nodeExecutionId: 'ne-row-1',
      });
    });
  });

  describe('persistent (single-turn)', () => {
    it('recalls with resolved scope key + topK/threshold and injects into the stable prefix', async () => {
      const recalledFacts: RecalledMemory[] = [
        { content: 'User prefers concise answers', score: 0.95 },
        { content: 'Account tier is gold', score: 0.88 },
      ];
      agentMemoryService.recall.mockResolvedValue(recalledFacts);
      const context = makeContext();
      const handler = buildHandler();
      const result = await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-xyz',
          systemPrompt: 'Sys',
          userPrompt: 'What plan am I on?',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryKey: 'user-42',
          memoryTopK: 3,
          memoryThreshold: 0.5,
          memoryTokenBudget: 100000,
          embeddingModelConfigId: 'emb-cfg-1',
        },
        context,
      );

      // Scope key resolved from memoryKey (truthy → personalised).
      expect(agentMemoryService.resolveScopeKey).toHaveBeenCalledWith(
        'user-42',
        'exec-1',
      );
      // recall called with workspace, scopeKey, query, embed source, topK/threshold.
      expect(agentMemoryService.recall).toHaveBeenCalledTimes(1);
      const recallArgs = agentMemoryService.recall.mock.calls[0];
      expect(recallArgs[0]).toBe('ws-1'); // workspaceId
      expect(recallArgs[1]).toBe('user-42'); // scopeKey
      expect(recallArgs[2]).toBe('What plan am I on?'); // queryText
      expect(recallArgs[3]).toMatchObject({
        embeddingModelConfigId: 'emb-cfg-1',
      });
      expect(recallArgs[4]).toMatchObject({ topK: 3, threshold: 0.5 });

      // meta.memory echoes recalledCount.
      const meta = (result as { meta?: Record<string, unknown> }).meta ?? {};
      expect(meta.memory).toMatchObject({
        strategy: 'persistent',
        recalledCount: 2,
      });

      // Recalled facts injected into the system message (stable prefix [5a]).
      const mainCall = mockLlmService.chat.mock.calls.at(-1)?.[1] as {
        messages: { role: string; content: string }[];
      };
      const systemMsg = mainCall.messages.find((m) => m.role === 'system');
      expect(systemMsg?.content).toContain('User prefers concise answers');
      expect(systemMsg?.content).toContain('Account tier is gold');
    });

    it('임베딩 config: 노드 config embeddingModelConfigId 를 recall embed source 로 전달', async () => {
      agentMemoryService.recall.mockResolvedValue([] as RecalledMemory[]);
      const context = makeContext();
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-xyz',
          systemPrompt: 'Sys',
          userPrompt: 'What plan am I on?',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryKey: 'user-42',
          embeddingModelConfigId: 'emb-cfg-1',
          memoryTokenBudget: 100000,
        },
        context,
      );
      const recallArgs = agentMemoryService.recall.mock.calls[0];
      // embed source (4번째 인자) 에 노드 config embeddingModelConfigId 가 전달 —
      // 서버가 그 embedding ModelConfig 로 resolve(회수·저장 동일 config).
      expect(recallArgs[3]).toMatchObject({
        embeddingModelConfigId: 'emb-cfg-1',
      });
    });

    it('임베딩 config: 노드 config embeddingModelConfigId 를 scheduleExtraction(추출) 로도 전달', async () => {
      const context = makeContext();
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: '내 이름은 지수',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryKey: 'user-42',
          embeddingModelConfigId: 'emb-cfg-1',
          memoryTokenBudget: 100000,
        },
        context,
      );
      // 회수와 추출이 동일 embedding config 를 써야 차원이 일치한다.
      const arg = agentMemoryService.scheduleExtraction.mock.calls[0][0];
      expect(arg.embeddingModelConfigId).toBe('emb-cfg-1');
    });

    it('M2: userPrompt 가 빈 값이면 systemPrompt 로 recall queryText fallback', async () => {
      agentMemoryService.recall.mockResolvedValue([] as RecalledMemory[]);
      const context = makeContext();
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'You are a billing assistant for premium accounts',
          // userPrompt 누락 (systemPrompt-only run) — 빈 query 면 recall 이
          // early-return [] 이 되어 회수가 무음 no-op 가 되던 버그.
          userPrompt: '',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryKey: 'user-42',
          memoryTokenBudget: 100000,
        },
        context,
      );
      expect(agentMemoryService.recall).toHaveBeenCalledTimes(1);
      const queryText = agentMemoryService.recall.mock.calls[0][2] as string;
      // 빈 userPrompt → systemPrompt 본문으로 fallback (빈 문자열이 아님).
      expect(queryText.trim()).not.toBe('');
      expect(queryText).toContain('billing assistant');
    });

    it('M2: userPrompt 가 있으면 그대로 queryText 로 사용 (fallback 미발동)', async () => {
      agentMemoryService.recall.mockResolvedValue([] as RecalledMemory[]);
      const context = makeContext();
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'System body',
          userPrompt: 'actual user question',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryKey: 'user-42',
          memoryTokenBudget: 100000,
        },
        context,
      );
      expect(agentMemoryService.recall.mock.calls[0][2]).toBe(
        'actual user question',
      );
    });

    it('multi-turn re-recalls every turn and echoes meta.memory (system prefix injection)', async () => {
      agentMemoryService.recall.mockResolvedValue([
        { content: 'Loyalty member since 2020', score: 0.9 },
      ] as RecalledMemory[]);
      const context = makeContext();
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-1',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 20,
          memoryStrategy: 'persistent',
          memoryKey: 'cust-7',
          memoryTokenBudget: 100000,
        },
        context,
      );
      const state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;
      // First waiting tick performs no LLM call / no recall (no user query yet).
      expect(agentMemoryService.recall).not.toHaveBeenCalled();

      const turnResult = await handler.processMultiTurnMessage(
        '주문 상태 알려줘',
        state,
      );

      // Recall happened this turn with the resolved scope key + user query.
      expect(agentMemoryService.recall).toHaveBeenCalledTimes(1);
      expect(agentMemoryService.recall.mock.calls[0][1]).toBe('cust-7');
      expect(agentMemoryService.recall.mock.calls[0][2]).toBe(
        '주문 상태 알려줘',
      );

      // meta.memory echoed on the (waiting-again) turn result.
      const meta =
        (turnResult as { meta?: Record<string, unknown> }).meta ?? {};
      expect(meta.memory).toMatchObject({
        strategy: 'persistent',
        recalledCount: 1,
      });

      // Recalled fact injected into the system message stable prefix.
      const mainCall = mockLlmService.chat.mock.calls.at(-1)?.[1] as {
        messages: { role: string; content: string }[];
      };
      const systemMsg = mainCall.messages.find((m) => m.role === 'system');
      expect(systemMsg?.content).toContain('Loyalty member since 2020');
    });

    it('multi-turn: embeddingModelConfigId 가 _resumeState 에 영속돼 turn2+ recall 에 전달 (C1 회귀)', async () => {
      // 회귀: multiTurnStateBase 에 embeddingModelConfigId 가 누락되면 turn2+ recall 이
      // 워크스페이스 기본 embedding config 로 silent 폴백해 저장·회수 차원이 어긋난다
      // (spec §3 "회수·저장 동일 config" 불변식). summary/extraction 만 영속하고 embedding
      // 을 빠뜨렸던 결함을 잡는다.
      agentMemoryService.recall.mockResolvedValue([] as RecalledMemory[]);
      const context = makeContext();
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-1',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 20,
          memoryStrategy: 'persistent',
          memoryKey: 'cust-7',
          memoryTokenBudget: 100000,
          embeddingModelConfigId: 'emb-cfg-1',
          summaryModelConfigId: 'summary-cfg',
          extractionModelConfigId: 'extract-cfg',
        },
        context,
      );
      const state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;
      // 세 전용 config id 모두 resume state 에 영속돼야 한다 (embedding 누락이 C1).
      expect(state.embeddingModelConfigId).toBe('emb-cfg-1');
      expect(state.summaryModelConfigId).toBe('summary-cfg');
      expect(state.extractionModelConfigId).toBe('extract-cfg');

      // turn2 recall 의 embed source(4번째 인자)가 영속된 config 를 그대로 전달.
      await handler.processMultiTurnMessage('주문 상태 알려줘', state);
      expect(agentMemoryService.recall).toHaveBeenCalledTimes(1);
      expect(agentMemoryService.recall.mock.calls[0][3]).toMatchObject({
        embeddingModelConfigId: 'emb-cfg-1',
      });
    });

    it('multi-turn: persistent + 낮은 budget 도 물리 압축 발생 (compactedMessages>0, 페어링 유지)', async () => {
      // summary_buffer 와 동일하게 persistent 전략 + 낮은 memoryTokenBudget 에서도
      // 누적 messages 물리 압축이 일어나야 한다 (전략 무관 d.6 경로 일관).
      agentMemoryService.recall.mockResolvedValue([
        { content: 'User prefers concise answers', score: 0.9 },
      ] as RecalledMemory[]);
      const context = makeContext();
      const big = 'w'.repeat(600);
      for (let i = 0; i < 6; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev', label: 'Prev', type: 'ai_agent' },
          content: big,
        });
      }
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-1',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 50,
          memoryStrategy: 'persistent',
          memoryKey: 'cust-7',
          memoryTokenBudget: 200,
        },
        context,
      );
      let state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;

      function queueAnswer(answer: string): void {
        mockLlmService.chat.mockResolvedValueOnce({
          content: answer,
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });
      }
      function queueSummary(): void {
        mockLlmService.chat.mockResolvedValueOnce({
          content: 'ROLLING SUMMARY',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });
      }

      // Turn 1: seeded turns 예산 초과 → 요약 콜 + 메인 콜.
      queueSummary();
      queueAnswer('answer-1');
      const r1 = await handler.processMultiTurnMessage('질문1', state);
      state = (r1 as { _resumeState: Record<string, unknown> })._resumeState;
      const len1 = (state.messages as unknown[]).length;

      // Turn 2: 큰 seeded turn 추가 → 재요약 트리거 → 직전 user 교환 물리 압축.
      for (let i = 0; i < 4; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev2', label: 'Prev2', type: 'ai_agent' },
          content: big,
        });
      }
      queueSummary();
      queueAnswer('answer-2');
      const r2 = await handler.processMultiTurnMessage('질문2', state);
      state = (r2 as { _resumeState: Record<string, unknown> })._resumeState;

      const meta2 = (r2 as { meta?: Record<string, unknown> }).meta ?? {};
      expect(meta2.memory).toMatchObject({
        strategy: 'persistent',
        summarized: true,
      });
      // 물리 압축 흔적 — persistent 전략에서도 compactedMessages > 0.
      expect(
        (meta2.memory as { compactedMessages?: number }).compactedMessages,
      ).toBeGreaterThan(0);

      const msgs2 = state.messages as { role: string; content: string }[];
      // system 1개 유지 + 요약 포함 + 단조 증가 차단.
      expect(msgs2.filter((m) => m.role === 'system')).toHaveLength(1);
      expect(msgs2.length).toBeLessThanOrEqual(len1);
      // 페어링 경계 — 첫 비-system 메시지는 user.
      expect(msgs2.find((m) => m.role !== 'system')?.role).toBe('user');
    });

    it('multi-turn: thread service 미주입 시 압축 skip (messages 무변경 — fallback 안전)', async () => {
      // conversationThreadService 미주입 → fullTurns=turns(빈 배열 경로) →
      // keepUserExchanges=0 → 물리 압축 skip. summary 콜이 일어나도 누적 messages
      // 는 user/assistant 만큼만 순증한다 (압축 0).
      const handlerNoThread = new AiAgentHandler(
        mockLlmService as never,
        [],
        undefined,
        undefined, // conversationThreadService 미주입.
        agentMemoryService as unknown as AgentMemoryService,
      );
      const context = makeContext();
      const first = await handlerNoThread.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-1',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 50,
          memoryStrategy: 'summary_buffer',
          // 매우 작은 budget — systemPrompt 만으로도 초과해 요약 시도 유도.
          memoryTokenBudget: 1,
        },
        context,
      );
      let state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;

      function queueAnswer(answer: string): void {
        mockLlmService.chat.mockResolvedValueOnce({
          content: answer,
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });
      }

      queueAnswer('answer-1');
      const r1 = await handlerNoThread.processMultiTurnMessage('질문1', state);
      state = (r1 as { _resumeState: Record<string, unknown> })._resumeState;
      const len1 = (state.messages as unknown[]).length;

      queueAnswer('answer-2');
      const r2 = await handlerNoThread.processMultiTurnMessage('질문2', state);
      state = (r2 as { _resumeState: Record<string, unknown> })._resumeState;

      // thread service 미주입이라 turns 가 비어 keepUserExchanges=0 → 압축 skip.
      const meta2 = (r2 as { meta?: Record<string, unknown> }).meta ?? {};
      expect(
        (meta2.memory as { compactedMessages?: number }).compactedMessages,
      ).toBeUndefined();
      const len2 = (state.messages as unknown[]).length;
      // user2 + assistant2 만 순증 (물리 압축으로 줄지 않음).
      expect(len2).toBe(len1 + 2);
    });

    it('recall 실패 시에도 핸들러는 graceful 하게 정상 응답을 낸다', async () => {
      // recall 이 reject 해도 (서비스 내부 graceful 가드를 우회한 극단 케이스)
      // 핸들러가 throw 하지 않고 빈 회수로 정상 응답을 내보내야 한다.
      agentMemoryService.recall.mockRejectedValue(new Error('recall blew up'));
      const context = makeContext();
      const handler = buildHandler();
      const result = await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: 'What plan am I on?',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryKey: 'user-42',
          memoryTokenBudget: 100000,
        },
        context,
      );

      // 메인 답변은 정상적으로 생성됐다.
      expect(mockLlmService.chat).toHaveBeenCalled();
      const meta = (result as { meta?: Record<string, unknown> }).meta ?? {};
      // 회수 0 으로 graceful — recall 실패가 응답 경로를 깨지 않는다.
      expect(meta.memory).toMatchObject({
        strategy: 'persistent',
        recalledCount: 0,
      });
      // 응답 객체가 정상 반환됐다 (throw 없이 graceful 종결).
      expect(result).toBeDefined();
      expect((result as { meta?: unknown }).meta).toBeDefined();
    });

    it('falls back to executionId scope when memoryKey is empty', async () => {
      const context = makeContext();
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: 'Hi',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryTokenBudget: 100000,
        },
        context,
      );
      expect(agentMemoryService.resolveScopeKey).toHaveBeenCalledWith(
        undefined,
        'exec-1',
      );
      // resolveScopeKey returns exec id when key empty → recall uses it.
      expect(agentMemoryService.recall.mock.calls[0][1]).toBe('exec-1');
    });
  });

  describe('턴 경계 비동기 추출 enqueue (spec §3·§6.1 단계 2.7 — producer)', () => {
    it('persistent single-turn 최종 응답 후 scheduleExtraction 호출 (payload·snapshot)', async () => {
      const context = makeContext();
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-xyz',
          systemPrompt: 'Sys',
          userPrompt: '내 이름은 지수야',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryKey: 'user-42',
          memoryTokenBudget: 100000,
        },
        context,
      );

      expect(agentMemoryService.scheduleExtraction).toHaveBeenCalledTimes(1);
      const arg = agentMemoryService.scheduleExtraction.mock.calls[0][0];
      expect(arg).toMatchObject({
        workspaceId: 'ws-1',
        scopeKey: 'user-42',
        llmConfigId: 'cfg-xyz',
        model: 'gpt-4o',
      });
      // snapshot 에 직전 user↔assistant 교환이 담긴다.
      const texts = (arg.turns as { source: string; text: string }[]).map(
        (t) => `${t.source}:${t.text}`,
      );
      expect(texts).toContain('ai_user:내 이름은 지수야');
      expect(texts).toContain('ai_assistant:AI response');
    });

    it('snapshot 격리 — enqueue 후 thread 에 turn 을 push 해도 snapshot 불변', async () => {
      const context = makeContext();
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: '질문',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryTokenBudget: 100000,
        },
        context,
      );
      const arg = agentMemoryService.scheduleExtraction.mock.calls[0][0];
      const lenAtEnqueue = (arg.turns as unknown[]).length;
      // 이후 메인 루프가 새 turn 을 push 하는 상황을 모사.
      conversationThreadService.appendAiAssistantMessage(context, {
        node: { id: 'other', label: 'Other', type: 'ai_agent' },
        content: 'later turn after extraction enqueue',
      });
      expect((arg.turns as unknown[]).length).toBe(lenAtEnqueue);
    });

    it.each([
      [true, 0],
      [false, 1],
    ])(
      '단일 턴: dry-run %s 이면 회수는 하고 추출은 %i번 예약한다',
      async (dryRun, calls) => {
        const context = makeContext({
          variables: { __workspaceId: 'ws-1', __dryRun: dryRun },
        });
        await buildHandler().execute(
          undefined,
          {
            mode: 'single_turn',
            model: 'gpt-4o',
            systemPrompt: 'Sys',
            userPrompt: 'Hi',
            responseFormat: 'text',
            maxToolCalls: 10,
            memoryStrategy: 'persistent',
            memoryTokenBudget: 100000,
          },
          context,
        );
        expect(agentMemoryService.recall).toHaveBeenCalledTimes(1);
        expect(agentMemoryService.scheduleExtraction).toHaveBeenCalledTimes(
          calls,
        );
      },
    );

    it.each([
      [true, 0],
      [false, 1],
    ])(
      '단일 턴 조건 분기: dry-run %s 이면 추출을 %i번 예약한다',
      async (dryRun, calls) => {
        mockLlmService.chat.mockResolvedValue({
          content: '',
          toolCalls: [
            { id: 'c1', name: 'cond_refund', arguments: '{"reason":"환불"}' },
          ],
          usage: { inputTokens: 5, outputTokens: 2, totalTokens: 7 },
          model: 'gpt-4o',
          finishReason: 'tool_calls',
        });
        const result = await buildHandler().execute(
          undefined,
          {
            mode: 'single_turn',
            model: 'gpt-4o',
            systemPrompt: 'Sys',
            userPrompt: '환불해 주세요',
            responseFormat: 'text',
            maxToolCalls: 10,
            memoryStrategy: 'persistent',
            memoryTokenBudget: 100000,
            conditions: [
              { id: 'refund', label: '환불', prompt: '환불을 요청하면' },
            ],
          },
          makeContext({
            variables: { __workspaceId: 'ws-1', __dryRun: dryRun },
          }),
        );
        expect((result as { port?: string }).port).toBe('refund');
        expect(agentMemoryService.scheduleExtraction).toHaveBeenCalledTimes(
          calls,
        );
      },
    );

    it.each([
      [true, 0],
      [false, 2],
    ])(
      '멀티턴: dry-run %s 이면 재개한 두 턴에서 추출을 %i번 예약한다',
      async (dryRun, calls) => {
        const context = makeContext({
          variables: { __workspaceId: 'ws-1', __dryRun: dryRun },
        });
        const handler = buildHandler();
        const stateOf = (r: unknown) =>
          (r as { _resumeState: Record<string, unknown> })._resumeState;
        let state = stateOf(
          await handler.execute(
            undefined,
            {
              mode: 'multi_turn',
              model: 'gpt-4o',
              systemPrompt: 'Sys',
              maxToolCalls: 10,
              maxTurns: 20,
              memoryStrategy: 'persistent',
              memoryKey: 'k',
              memoryTokenBudget: 100000,
            },
            context,
          ),
        );
        for (const message of ['첫 질문', '둘째 질문']) {
          state = stateOf(
            await handler.processMultiTurnMessage(message, state),
          );
        }
        expect(agentMemoryService.scheduleExtraction).toHaveBeenCalledTimes(
          calls,
        );
      },
    );

    it('summary_buffer 전략은 scheduleExtraction 호출 안 함 (회귀 금지)', async () => {
      const context = makeContext();
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: 'Hi',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'summary_buffer',
          memoryTokenBudget: 100000,
        },
        context,
      );
      expect(agentMemoryService.scheduleExtraction).not.toHaveBeenCalled();
    });

    it('manual 전략은 scheduleExtraction 호출 안 함 (하위호환)', async () => {
      const context = makeContext();
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: 'Hi',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'manual',
        },
        context,
      );
      expect(agentMemoryService.scheduleExtraction).not.toHaveBeenCalled();
    });

    it('persistent multi-turn 매 turn 종료 후 enqueue (user query 도착 turn)', async () => {
      const context = makeContext();
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-1',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 20,
          memoryStrategy: 'persistent',
          memoryKey: 'cust-7',
          memoryTokenBudget: 100000,
        },
        context,
      );
      // 첫 waiting tick (user query 없음) 은 enqueue 안 함.
      expect(agentMemoryService.scheduleExtraction).not.toHaveBeenCalled();

      const state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;
      await handler.processMultiTurnMessage('주문 상태 알려줘', state);

      expect(agentMemoryService.scheduleExtraction).toHaveBeenCalledTimes(1);
      expect(
        agentMemoryService.scheduleExtraction.mock.calls[0][0],
      ).toMatchObject({
        workspaceId: 'ws-1',
        scopeKey: 'cust-7',
      });
    });

    it('AGM-08: multi-turn 증분 추출 — 두 번째 turn 은 신규 turn 만 snapshot 하고 watermark 영속', async () => {
      const context = makeContext();
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 20,
          memoryStrategy: 'persistent',
          memoryKey: 'cust-9',
          memoryTokenBudget: 100000,
        },
        context,
      );
      let state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;

      // 1차 user 메시지 → enqueue #1 (전체 turn snapshot, watermark 미설정).
      const r1 = await handler.processMultiTurnMessage('첫 질문', state);
      const call1 = agentMemoryService.scheduleExtraction.mock.calls[0][0];
      const snap1Len = (call1.turns as unknown[]).length;
      state = (r1 as { _resumeState: Record<string, unknown> })._resumeState;
      // watermark 가 memoryState sub-namespace 로 state 에 영속됐다 (I12).
      expect(typeof getWatermark(state)).toBe('number');
      const wm1 = getWatermark(state) as number;

      // 2차 user 메시지 → enqueue #2 는 seq > wm1 인 신규 turn 만.
      const r2 = await handler.processMultiTurnMessage('둘째 질문', state);
      const call2 = agentMemoryService.scheduleExtraction.mock.calls[1][0];
      const snap2Len = (call2.turns as unknown[]).length;
      state = (r2 as { _resumeState: Record<string, unknown> })._resumeState;
      const wm2 = getWatermark(state) as number;

      // 증분: 2차 snapshot 이 누적 전체보다 작고, watermark 가 전진한다.
      expect(agentMemoryService.scheduleExtraction).toHaveBeenCalledTimes(2);
      expect(snap2Len).toBeLessThan(snap1Len + snap2Len);
      expect(wm2).toBeGreaterThan(wm1);
      // 2차 snapshot 에 1차 turn 텍스트는 없다 (이미 추출됨).
      const texts2 = (call2.turns as { text: string }[]).map((t) => t.text);
      expect(texts2).not.toContain('첫 질문');
      expect(texts2).toContain('둘째 질문');
    });

    it('I12: watermark 영속 시 memoryState 의 기존 타 키를 보존한다 (병합 spread)', async () => {
      const context = makeContext();
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 20,
          memoryStrategy: 'persistent',
          memoryKey: 'cust-9',
          memoryTokenBudget: 100000,
        },
        context,
      );
      const state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;
      // 향후 메모리 상태 키가 추가된 상황을 모사 — watermark 영속이 이를 덮으면 안 된다.
      state.memoryState = { someOtherKey: 'keep' };

      const r1 = await handler.processMultiTurnMessage('첫 질문', state);
      const next = (r1 as { _resumeState: Record<string, unknown> })
        ._resumeState;
      const ns = next.memoryState as {
        someOtherKey?: string;
        lastExtractionTurnSeq?: number;
      };
      expect(ns.someOtherKey).toBe('keep'); // 타 키 보존.
      expect(typeof ns.lastExtractionTurnSeq).toBe('number'); // watermark 도 기록.
    });

    it('M1: enqueue dedup-drop (scheduleExtraction=false) 시 watermark 를 전진시키지 않는다', async () => {
      const context = makeContext();
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 20,
          memoryStrategy: 'persistent',
          memoryKey: 'cust-9',
          memoryTokenBudget: 100000,
        },
        context,
      );
      let state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;

      // 1차: 정상 enqueue 수락 → watermark 전진.
      agentMemoryService.scheduleExtraction.mockResolvedValueOnce(true);
      const r1 = await handler.processMultiTurnMessage('첫 질문', state);
      state = (r1 as { _resumeState: Record<string, unknown> })._resumeState;
      const wm1 = getWatermark(state) as number;
      expect(typeof wm1).toBe('number');

      // 2차: BullMQ dedup-drop (false) → 이 turn 들은 저장되지 않았으므로
      // watermark 를 전진시키면 안 된다 (다음 turn 이 재-snapshot 하도록 보존).
      agentMemoryService.scheduleExtraction.mockResolvedValueOnce(false);
      const r2 = await handler.processMultiTurnMessage('둘째 질문', state);
      state = (r2 as { _resumeState: Record<string, unknown> })._resumeState;
      expect(getWatermark(state)).toBe(wm1); // 전진 안 함.

      // 3차: 다시 정상 수락 → 직전 drop 된 '둘째 질문' 까지 포함해 재-snapshot.
      agentMemoryService.scheduleExtraction.mockResolvedValueOnce(true);
      const r3 = await handler.processMultiTurnMessage('셋째 질문', state);
      const call3 =
        agentMemoryService.scheduleExtraction.mock.calls[
          agentMemoryService.scheduleExtraction.mock.calls.length - 1
        ][0];
      const texts3 = (call3.turns as { text: string }[]).map((t) => t.text);
      // drop 됐던 '둘째 질문' 이 다음 정상 enqueue 의 snapshot 에 다시 들어온다.
      expect(texts3).toContain('둘째 질문');
      expect(texts3).toContain('셋째 질문');
      state = (r3 as { _resumeState: Record<string, unknown> })._resumeState;
      // 이제는 전진 (정상 수락).
      expect(getWatermark(state) as number).toBeGreaterThan(wm1);
    });

    it('AGM-10: 노드 config memoryTtlDays 를 scheduleExtraction payload.ttlDays 로 전달', async () => {
      const context = makeContext();
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: '내 이름은 지수',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryKey: 'user-1',
          memoryTtlDays: 30,
          memoryTokenBudget: 100000,
        },
        context,
      );
      const arg = agentMemoryService.scheduleExtraction.mock.calls[0][0];
      expect(arg.ttlDays).toBe(30);
    });

    it('AGM-10: memoryTtlDays 미설정이면 ttlDays=undefined (무만료)', async () => {
      const context = makeContext();
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: 'Hi',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryKey: 'user-1',
          memoryTokenBudget: 100000,
        },
        context,
      );
      const arg = agentMemoryService.scheduleExtraction.mock.calls[0][0];
      expect(arg.ttlDays).toBeUndefined();
    });

    it('W7: resolveMemoryTtlDays 경계 — 0/-5/NaN/비숫자→undefined, "30"→30, 1.7→1', async () => {
      const cases: { raw: unknown; expected: number | undefined }[] = [
        { raw: 0, expected: undefined },
        { raw: -5, expected: undefined },
        { raw: NaN, expected: undefined },
        { raw: 'abc', expected: undefined },
        { raw: undefined, expected: undefined },
        { raw: '30', expected: 30 }, // 숫자 문자열 파싱.
        { raw: 1.7, expected: 1 }, // floor.
        { raw: 90, expected: 90 },
      ];
      for (const { raw, expected } of cases) {
        agentMemoryService.scheduleExtraction.mockClear();
        const context = makeContext();
        const handler = buildHandler();
        await handler.execute(
          undefined,
          {
            mode: 'single_turn',
            model: 'gpt-4o',
            systemPrompt: 'Sys',
            userPrompt: 'Hi',
            responseFormat: 'text',
            maxToolCalls: 10,
            memoryStrategy: 'persistent',
            memoryKey: 'user-1',
            memoryTtlDays: raw,
            memoryTokenBudget: 100000,
          } as never,
          context,
        );
        const arg = agentMemoryService.scheduleExtraction.mock.calls[0][0];
        expect(arg.ttlDays).toBe(expected);
      }
    });

    it('I20: 신규 turn 이 0개면(watermark 가 최신) scheduleExtraction 을 호출하지 않는다', async () => {
      const context = makeContext();
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 20,
          memoryStrategy: 'persistent',
          memoryKey: 'cust-20',
          memoryTokenBudget: 100000,
        },
        context,
      );
      let state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;

      // 1차 turn → enqueue #1, watermark 영속.
      const r1 = await handler.processMultiTurnMessage('첫 질문', state);
      state = (r1 as { _resumeState: Record<string, unknown> })._resumeState;
      expect(agentMemoryService.scheduleExtraction).toHaveBeenCalledTimes(1);

      // watermark 를 thread 의 최신 seq 이상으로 인위적으로 올려, 신규 turn 이
      // 없는 상태를 만든다 — 다음 추출 시도는 fresh.length===0 으로 skip 되어야.
      // watermark 는 memoryState sub-namespace 에 운반된다 (I12).
      state.memoryState = { lastExtractionTurnSeq: 1_000_000 };
      const r2 = await handler.processMultiTurnMessage('둘째 질문', state);
      // 새 user/assistant turn(seq 작음)은 watermark 초과가 아니므로 enqueue 없음.
      // (processMultiTurnMessage 가 push 하는 turn 의 seq < 1_000_000)
      void r2;
      expect(agentMemoryService.scheduleExtraction).toHaveBeenCalledTimes(1);
    });
  });
  describe('요약/추출 전용 config (summaryModelConfigId / extractionModelConfigId — A3)', () => {
    // C1 회귀 핀: multiTurnStateBase 에 summaryModelConfigId/extractionModelConfigId
    // 미저장 시 resume turn(turn2+)에서 state.summaryModelConfigId /
    // state.extractionModelConfigId 가
    // undefined 가 되어 노드 model 로 silent 폴백한다. 이 테스트는 turn2 의 요약
    // LLM 콜이 summaryModelConfigId config 를, 추출 enqueue payload 가
    // extractionModelConfigId 를 실제로 쓰는지 단언한다 (미수정 시
    // 'cheap-mini'/'cheap-extract' 대신 'gpt-4o' 가 잡혀 실패).
    it('multi-turn resume(turn2): 요약 콜=summaryModelConfigId, 추출 enqueue=extractionModelConfigId (state 영속)', async () => {
      const context = makeContext();
      const big = 'w'.repeat(600);
      // 첫 turn 부터 예산 초과를 만들어 요약 콜이 매 turn 발화하도록 seed.
      for (let i = 0; i < 6; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev', label: 'Prev', type: 'ai_agent' },
          content: big,
        });
      }
      const handler = buildHandler();
      const first = await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-1',
          summaryModelConfigId: 'summary-cfg',
          extractionModelConfigId: 'extract-cfg',
          systemPrompt: 'You are helpful',
          maxToolCalls: 10,
          maxTurns: 50,
          memoryStrategy: 'persistent',
          memoryKey: 'cust-7',
          memoryTokenBudget: 200,
        },
        context,
      );
      let state = (first as { _resumeState: Record<string, unknown> })
        ._resumeState;

      // 전용 config 가 resume state 로 영속되었는지 직접 확인 (C1 핵심).
      expect(state.summaryModelConfigId).toBe('summary-cfg');
      expect(state.extractionModelConfigId).toBe('extract-cfg');

      function queueAnswer(answer: string): void {
        mockLlmService.chat.mockResolvedValueOnce({
          content: answer,
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });
      }
      function queueSummary(): void {
        mockLlmService.chat.mockResolvedValueOnce({
          content: 'ROLLING SUMMARY',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          model: 'cheap-mini',
          finishReason: 'stop',
        });
      }

      // Turn 1: seeded turns 예산 초과 → 요약 콜 + 메인 콜.
      queueSummary();
      queueAnswer('answer-1');
      const r1 = await handler.processMultiTurnMessage('질문1', state);
      state = (r1 as { _resumeState: Record<string, unknown> })._resumeState;

      // Turn 2: 큰 seeded turn 추가 → 재요약 트리거.
      for (let i = 0; i < 4; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev2', label: 'Prev2', type: 'ai_agent' },
          content: big,
        });
      }
      agentMemoryService.scheduleExtraction.mockClear();
      const callsBeforeTurn2 = mockLlmService.chat.mock.calls.length;
      queueSummary();
      queueAnswer('answer-2');
      const r2 = await handler.processMultiTurnMessage('질문2', state);

      const meta2 = (r2 as { meta?: Record<string, unknown> }).meta ?? {};
      // 이 turn 에 요약이 실제로 발생했음을 보장 (요약 콜 단언의 전제).
      expect(meta2.memory).toMatchObject({
        strategy: 'persistent',
        summarized: true,
      });

      // turn2 의 chat 콜들 중 첫 콜 = 요약 콜. summaryModelConfigId config 를 써야 한다.
      const summaryCall = mockLlmService.chat.mock.calls[
        callsBeforeTurn2
      ][1] as {
        model: string;
      };
      expect(summaryCall.model).toBe('cheap-mini');
      // 메인 콜(요약 직후)은 노드 model.
      const mainCall = mockLlmService.chat.mock.calls[
        callsBeforeTurn2 + 1
      ][1] as { model: string };
      expect(mainCall.model).toBe('gpt-4o');

      // turn2 의 추출 enqueue payload 는 extractionModelConfigId 를 그대로 전달.
      expect(agentMemoryService.scheduleExtraction).toHaveBeenCalled();
      expect(
        agentMemoryService.scheduleExtraction.mock.calls.at(-1)?.[0],
      ).toMatchObject({
        extractionModelConfigId: 'extract-cfg',
        model: 'gpt-4o',
      });
    });

    it('summaryModelConfigId set 시 요약 LLM 콜이 그 config 의 모델을 쓴다 (main 콜은 노드 model)', async () => {
      const context = makeContext();
      // 예산 초과를 만들기 위해 큰 turn 들을 seed.
      const big = 'w'.repeat(500);
      for (let i = 0; i < 6; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev', label: 'Prev', type: 'ai_agent' },
          content: big,
        });
      }
      // 1st chat = 요약 콜, 2nd = main 응답.
      mockLlmService.chat
        .mockResolvedValueOnce({
          content: 'ROLLING SUMMARY',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          model: 'cheap-mini',
          finishReason: 'stop',
        })
        .mockResolvedValueOnce({
          content: 'AI response',
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          summaryModelConfigId: 'summary-cfg',
          systemPrompt: 'Sys',
          userPrompt: 'Hi',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'summary_buffer',
          memoryTokenBudget: 300,
        },
        context,
      );
      // 요약 콜(첫 콜)은 summaryModelConfigId config, main 콜(둘째)은 노드 model.
      const summaryCall = mockLlmService.chat.mock.calls[0][1] as {
        model: string;
      };
      const mainCall = mockLlmService.chat.mock.calls[1][1] as {
        model: string;
      };
      expect(summaryCall.model).toBe('cheap-mini');
      expect(mainCall.model).toBe('gpt-4o');
      // 원인 단언: 요약 콜 모델은 summaryModelConfigId 가 가리키는 config 를
      // resolve 한 결과여야 한다 (mock 반환값뿐 아니라 호출 인자도 검증).
      expect(mockLlmService.resolveConfig).toHaveBeenCalledWith(
        'summary-cfg',
        'ws-1',
      );
    });

    it('summaryModelConfigId 미설정 시 요약 LLM 콜은 노드 model 로 폴백 (기존 동작 유지)', async () => {
      const context = makeContext();
      const big = 'w'.repeat(500);
      for (let i = 0; i < 6; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev', label: 'Prev', type: 'ai_agent' },
          content: big,
        });
      }
      mockLlmService.chat
        .mockResolvedValueOnce({
          content: 'ROLLING SUMMARY',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          model: 'gpt-4o',
          finishReason: 'stop',
        })
        .mockResolvedValueOnce({
          content: 'AI response',
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: 'Hi',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'summary_buffer',
          memoryTokenBudget: 300,
          // summaryModelConfigId intentionally absent.
        },
        context,
      );
      const summaryCall = mockLlmService.chat.mock.calls[0][1] as {
        model: string;
      };
      expect(summaryCall.model).toBe('gpt-4o');
    });

    it('summaryModelConfigId·model 모두 미설정 시 요약 LLM 콜은 llmConfig 기본 모델로 폴백 (fallback 3단째)', async () => {
      // fallback 체인 3단째: summaryModelConfigId → model → llmConfig 기본.
      // model 도 생략하면 호출부 `model || llmConfig.defaultModel` 로 합성되어
      // 요약 콜이 llmConfig.defaultModel('gpt-4o')을 써야 한다.
      const context = makeContext();
      const big = 'w'.repeat(500);
      for (let i = 0; i < 6; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev', label: 'Prev', type: 'ai_agent' },
          content: big,
        });
      }
      mockLlmService.chat
        .mockResolvedValueOnce({
          content: 'ROLLING SUMMARY',
          usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
          model: 'gpt-4o',
          finishReason: 'stop',
        })
        .mockResolvedValueOnce({
          content: 'AI response',
          usage: { inputTokens: 5, outputTokens: 5, totalTokens: 10 },
          model: 'gpt-4o',
          finishReason: 'stop',
        });
      const handler = buildHandler();
      await handler.execute(
        undefined,
        {
          mode: 'single_turn',
          // model + summaryModelConfigId 모두 생략 → llmConfig.defaultModel('gpt-4o') 폴백.
          systemPrompt: 'Sys',
          userPrompt: 'Hi',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'summary_buffer',
          memoryTokenBudget: 300,
        },
        context,
      );
      const summaryCall = mockLlmService.chat.mock.calls[0][1] as {
        model: string;
      };
      expect(summaryCall.model).toBe('gpt-4o');
    });

    it('extractionModelConfigId 을 scheduleExtraction payload 로 전달 (set / 미설정 분기)', async () => {
      // (a) set → payload.extractionModelConfigId 그대로.
      const ctxA = makeContext();
      await buildHandler().execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          llmConfigId: 'cfg-xyz',
          extractionModelConfigId: 'extract-cfg',
          systemPrompt: 'Sys',
          userPrompt: '내 이름은 지수야',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryKey: 'user-42',
          memoryTokenBudget: 100000,
        },
        ctxA,
      );
      expect(agentMemoryService.scheduleExtraction).toHaveBeenCalledTimes(1);
      expect(
        agentMemoryService.scheduleExtraction.mock.calls[0][0],
      ).toMatchObject({
        extractionModelConfigId: 'extract-cfg',
        model: 'gpt-4o',
      });

      // (b) 미설정 → payload.extractionModelConfigId undefined (processor 가 노드 llmConfigId/model 로 폴백).
      agentMemoryService.scheduleExtraction.mockClear();
      const ctxB = makeContext();
      await buildHandler().execute(
        undefined,
        {
          mode: 'single_turn',
          model: 'gpt-4o',
          systemPrompt: 'Sys',
          userPrompt: '내 이름은 지수야',
          responseFormat: 'text',
          maxToolCalls: 10,
          memoryStrategy: 'persistent',
          memoryKey: 'user-42',
          memoryTokenBudget: 100000,
        },
        ctxB,
      );
      const argB = agentMemoryService.scheduleExtraction.mock.calls[0][0];
      expect(argB.extractionModelConfigId).toBeUndefined();
      expect(argB.model).toBe('gpt-4o');
    });
  });

  // REQ-AGENT-024 · NERV Task CLE-T-Q38K9F — 단일 턴의 롤링 요약 `chat` 과 요약 모델 설정 해석
  // 실패도 첫 호출 · 도구 반복 실패와 같은 분류로 `error` 포트에 낸다. 노드 취소는 AbortError 다.
  describe('single-turn 요약 실패 → error 포트', () => {
    type SingleTurnErrorOutput = {
      config: Record<string, unknown>;
      output: {
        result?: unknown;
        error?: { code: string; message: string; details: unknown };
      };
      meta: Record<string, unknown>;
      port: string;
      status: string;
    };
    const httpError = (status: number, message: string) =>
      Object.assign(new Error(message), { status });

    /** 다른 노드의 큰 turn 을 넣어 첫 단일 턴에서 롤링 요약이 돌게 한다. */
    function seedOverBudget(context: ExecutionContext): void {
      for (let i = 0; i < 6; i++) {
        conversationThreadService.appendAiAssistantMessage(context, {
          node: { id: 'agent-prev', label: 'Prev', type: 'ai_agent' },
          content: 'w'.repeat(600),
        });
      }
    }

    const singleTurnConfig = (extra: Record<string, unknown>) => ({
      mode: 'single_turn',
      model: 'gpt-4o',
      llmConfigId: 'cfg-1',
      systemPrompt: 'Sys',
      userPrompt: 'Hi',
      responseFormat: 'text',
      maxToolCalls: 10,
      memoryTokenBudget: 200,
      ...extra,
    });

    it.each([
      [
        'summary_buffer',
        httpError(503, '503 Service Unavailable'),
        { code: 'LLM_CALL_FAILED', details: { retryable: true } },
      ],
      [
        'persistent',
        httpError(401, 'Invalid API key'),
        { code: 'LLM_CALL_FAILED', details: { retryable: false } },
      ],
    ])(
      '%s 의 롤링 요약 chat 이 실패하면 메인 호출 없이 error 포트로 끝난다',
      async (strategy, failure, expected) => {
        const context = makeContext({
          abortSignal: new AbortController().signal,
        });
        seedOverBudget(context);
        mockLlmService.chat.mockRejectedValueOnce(failure);

        const result = (await buildHandler().execute(
          undefined,
          singleTurnConfig({
            memoryStrategy: strategy,
            ...(strategy === 'persistent' ? { memoryKey: 'user-1' } : {}),
          }),
          context,
        )) as unknown as SingleTurnErrorOutput;

        expect(result.port).toBe('error');
        expect(result.status).toBe('ended');
        expect(result.config.mode).toBe('single_turn');
        expect(result.output.result).toBeUndefined();
        expect(result.output.error).toMatchObject(expected);
        // 요약 호출에서 멈췄으므로 메인 chat 은 없다.
        expect(mockLlmService.chat).toHaveBeenCalledTimes(1);
        expect(result.meta).toMatchObject({
          model: 'gpt-4o',
          inputTokens: 0,
          totalTokens: 0,
          toolCalls: 0,
        });
        // 주입이 끝나지 않았으므로 memory · contextInjection 메타가 없다.
        expect(result.meta.memory).toBeUndefined();
        expect(result.meta.contextInjection).toBeUndefined();
        // 실패한 턴의 응답은 thread 에 남기지 않고 메모리 추출도 하지 않는다.
        expect(agentMemoryService.scheduleExtraction).not.toHaveBeenCalled();
        expect(
          conversationThreadService
            .getThread(context)
            .turns.filter(
              (t) => t.source === 'ai_assistant' && t.nodeId === 'agent-1',
            ),
        ).toHaveLength(0);
      },
    );

    it('summaryModelConfigId 해석이 실패하면 LLM 호출 없이 non-retryable LLM_CALL_FAILED 로 error 포트에 낸다', async () => {
      const context = makeContext({
        abortSignal: new AbortController().signal,
      });
      const defaultResolve =
        mockLlmService.resolveConfig.getMockImplementation();
      mockLlmService.resolveConfig.mockImplementation((id?: string) =>
        id === 'summary-cfg'
          ? Promise.reject(new Error('Model config summary-cfg not found'))
          : defaultResolve?.(id),
      );

      const result = (await buildHandler().execute(
        undefined,
        singleTurnConfig({
          memoryStrategy: 'summary_buffer',
          summaryModelConfigId: 'summary-cfg',
          memoryTokenBudget: 100000,
        }),
        context,
      )) as unknown as SingleTurnErrorOutput;

      expect(result.port).toBe('error');
      expect(result.status).toBe('ended');
      expect(result.output.error).toEqual({
        code: 'LLM_CALL_FAILED',
        message: 'Model config summary-cfg not found',
        details: { retryable: false },
      });
      expect(mockLlmService.chat).not.toHaveBeenCalled();
      expect(result.meta.memory).toBeUndefined();
    });

    it('노드가 취소된 뒤의 요약 실패는 error 포트가 아니라 AbortError 로 던진다', async () => {
      const controller = new AbortController();
      const context = makeContext({ abortSignal: controller.signal });
      seedOverBudget(context);
      const sdkAbort = new Error('Request was aborted.');
      mockLlmService.chat.mockImplementationOnce(() => {
        controller.abort();
        return Promise.reject(sdkAbort);
      });

      await expect(
        buildHandler().execute(
          undefined,
          singleTurnConfig({ memoryStrategy: 'summary_buffer' }),
          context,
        ),
      ).rejects.toMatchObject({ name: 'AbortError', cause: sdkAbort });
      expect(mockLlmService.chat).toHaveBeenCalledTimes(1);
    });
  });
});
