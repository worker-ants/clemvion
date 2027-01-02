import type { RedisConnectionProvider } from '../../common/redis/redis-connection.provider';
import { AiAgentHandler } from '../../nodes/ai/ai-agent/ai-agent.handler';
import { builtinNodeComponents } from '../../nodes/core/__test-utils__/builtin-node-components';
import { turnErrorOutputOf } from '../../nodes/core/turn-error-output';
import { toChatChannelEvent } from '../chat-channel/chat-channel.dispatcher';
import { renderDiscordEvent } from '../chat-channel/providers/discord/discord-message.renderer';
import { renderSlackEvent } from '../chat-channel/providers/slack/slack-message.renderer';
import { renderTelegramMessages } from '../chat-channel/providers/telegram/telegram-message.renderer';
import { extractFormFields } from '../chat-channel/shared/form-mode';
import { makeExecutionContext } from '../execution-engine/__test__/make-execution-context';
import { ConversationThreadService } from '../execution-engine/conversation-thread/conversation-thread.service';
import {
  ExecutionEventType,
  NodeEventType,
  type ExecutionChannelEvent,
} from '../websocket/websocket-events.types';
import { WebsocketService } from '../websocket/websocket.service';
import { NotificationFanout } from './notification-fanout.service';
import { SseAdapter } from './sse-adapter.service';
import { SseFanoutService } from './sse-fanout.service';

/**
 * 외부로 나가는 AI 노드의 설정과 시스템 메시지([실행 표면 「외부로 나가는 AI 노드의 설정과 시스템 메시지」](CLE-API-EGRESS-SURFACE#313-외부로-나가는-ai-노드의-설정과-시스템-메시지))를 수신자 쪽에서 본다.
 *
 * 실제 `WebsocketService` 가 낸 이벤트를 SSE · 재전송 버퍼 · 알림 웹훅 · 채팅 채널이 받는다. 좁히는 자리는
 * `WebsocketService` 한 곳이므로 수신자가 이벤트를 다른 데서 받게 바뀌면 여기서 드러난다.
 */
describe('외부 수신자가 받는 AI 노드의 출력', () => {
  const EXECUTION_ID = 'exec-1';
  const ROUTING = { triggerId: 'trg-1', workflowId: 'wf-1' };
  const AI_WAITING = {
    ...ROUTING,
    waitingNodeId: 'n-ai',
    waitingNodeType: 'ai_agent',
    interactionType: 'ai_conversation',
    nodeOutput: {
      config: { systemPrompt: '작성자 지시문' },
      conversationConfig: { message: '안녕하세요', maxTurns: 7 },
    },
  };
  const FORM_CONFIG = {
    title: '주문 확인',
    fields: [{ name: 'email', type: 'email', label: '이메일' }],
  };
  const FORM_WAITING = {
    ...ROUTING,
    waitingNodeId: 'n-form',
    waitingNodeType: 'form',
    interactionType: 'form',
    nodeOutput: { config: FORM_CONFIG, output: {} },
  };

  let websocket: WebsocketService;
  let sse: SseAdapter;
  let sseFanout: SseFanoutService;
  let notification: NotificationFanout;
  let enqueue: jest.Mock;
  let events: ExecutionChannelEvent[];
  let broadcastToChannel: jest.Mock;

  beforeEach(() => {
    let seq = 0;
    broadcastToChannel = jest.fn();
    websocket = new WebsocketService(
      { broadcastToChannel } as never,
      { next: () => Promise.resolve(++seq), release: jest.fn() } as never,
      builtinNodeComponents as never,
    );
    events = [];
    websocket.executionEvents$.subscribe((e) => events.push(e));
    sseFanout = new SseFanoutService({
      getClientOrNull: () => null,
    } as unknown as RedisConnectionProvider);
    sse = new SseAdapter(websocket, sseFanout, {
      canOpenStream: () => Promise.resolve(true),
    } as never);
    sse.onModuleInit();
    enqueue = jest.fn().mockResolvedValue(undefined);
    notification = new NotificationFanout(
      websocket,
      { enqueue } as never,
      {
        findOne: jest.fn().mockResolvedValue({
          id: 'trg-1',
          workflowId: 'wf-1',
          config: {
            notification: { events: ['execution.waiting_for_input'] },
          },
        }),
      } as never,
      { revokeAllForExecution: jest.fn() } as never,
    );
    notification.onModuleInit();
  });

  afterEach(async () => {
    notification.onModuleDestroy();
    sse.onModuleDestroy();
    await sseFanout.onModuleDestroy();
  });

  const emitWaiting = async (payload: Record<string, unknown>) => {
    await websocket.emitExecutionEvent(
      EXECUTION_ID,
      ExecutionEventType.EXECUTION_WAITING_FOR_INPUT,
      payload,
    );
    await new Promise((resolve) => setImmediate(resolve));
  };

  const subscribe = async (lastEventId?: number) => {
    const pushed: ExecutionChannelEvent[] = [];
    const sub = {
      id: `sub-${lastEventId ?? 'live'}`,
      executionId: EXECUTION_ID,
      token: { family: 'iext' as const },
      push: (e: ExecutionChannelEvent) => pushed.push(e),
      close: jest.fn(),
    };
    await sse.admit(sub);
    await sse.start(sub, lastEventId);
    return pushed;
  };

  /** 한 이벤트를 수신자마다 받은 값의 글로 돌려준다. */
  const receive = async (emit: () => Promise<unknown>) => {
    const live = await subscribe();
    await emit();
    await new Promise((resolve) => setImmediate(resolve));
    const replayed = await subscribe(0);
    return {
      external: {
        live: JSON.stringify(live),
        replayed: JSON.stringify(replayed),
        webhook: JSON.stringify(enqueue.mock.calls),
        chat: JSON.stringify(events.map((e) => toChatChannelEvent(e))),
      },
      editor: JSON.stringify(broadcastToChannel.mock.calls),
    };
  };

  it('SSE 는 실시간과 재전송 모두 AI 노드의 `config` 없이 받는다', async () => {
    const live = await subscribe();
    await emitWaiting(AI_WAITING);
    const replayed = await subscribe(0);
    for (const received of [live, replayed]) {
      expect(received).toHaveLength(1);
      expect(received[0].payload.nodeOutput).toEqual({
        conversationConfig: { message: '안녕하세요', maxTurns: 7 },
      });
    }
  });

  it('AI 가 띄운 폼의 대기는 외부에 ai_conversation 으로, 에디터와 채팅 채널에는 원래 값으로 간다', async () => {
    const pendingFormToolCall = { toolCallId: 't1', formConfig: FORM_CONFIG };
    const live = await subscribe();
    await emitWaiting({
      ...AI_WAITING,
      interactionType: 'ai_form_render',
      nodeOutput: {
        ...AI_WAITING.nodeOutput,
        interactionType: 'ai_form_render',
        conversationConfig: { message: '적어 주세요', pendingFormToolCall },
      },
    });
    const replayed = await subscribe(0);
    for (const received of [live, replayed]) {
      expect(received).toHaveLength(1);
      expect(received[0].payload.interactionType).toBe('ai_conversation');
      expect(received[0].payload.nodeOutput).toEqual({
        interactionType: 'ai_conversation',
        conversationConfig: { message: '적어 주세요', pendingFormToolCall },
      });
    }
    const webhook = JSON.stringify(enqueue.mock.calls);
    expect(webhook).not.toContain('ai_form_render');
    expect(webhook).toContain('pendingFormToolCall');
    expect(webhook).not.toContain('작성자 지시문');

    expect(JSON.stringify(broadcastToChannel.mock.calls)).toContain(
      'ai_form_render',
    );
    expect(events.map((e) => e.payload.interactionType)).toEqual([
      'ai_form_render',
    ]);
  });

  it('SSE 재전송에도 폼의 `config` 는 남는다', async () => {
    await emitWaiting(FORM_WAITING);
    const replayed = await subscribe(0);
    expect(replayed).toHaveLength(1);
    expect(replayed[0].payload.nodeOutput).toEqual(FORM_WAITING.nodeOutput);
  });

  it('알림 웹훅 본문에는 AI 노드의 `config` 가 없고 폼의 `config` 는 있다', async () => {
    await emitWaiting(AI_WAITING);
    await emitWaiting(FORM_WAITING);
    expect(enqueue).toHaveBeenCalledTimes(2);
    const [ai, form] = enqueue.mock.calls.map((call) => JSON.stringify(call));
    expect(ai).toContain('안녕하세요');
    expect(ai).not.toContain('작성자 지시문');
    expect(form).toContain('주문 확인');
  });

  it('채팅 채널은 대화와 폼을 그릴 값을 그대로 받는다', async () => {
    await emitWaiting(AI_WAITING);
    await emitWaiting(FORM_WAITING);
    const [ai, form] = events.map((e) => toChatChannelEvent(e));
    expect(ai).toMatchObject({
      context: { conversationConfig: { message: '안녕하세요' } },
    });
    const formConfig = (form as { context: { formConfig: unknown } }).context
      .formConfig;
    expect(formConfig).toEqual(FORM_CONFIG);
    expect(extractFormFields(formConfig)).toHaveLength(1);
  });

  it.each(['carousel', 'table', 'chart', 'template'])(
    '채팅 채널은 대기 없이 지나간 `%s` 의 `config` 를 그대로 받는다',
    async (nodeType) => {
      const output = { config: { title: '주문 목록' }, output: { rows: [] } };
      await websocket.emitNodeEvent(
        EXECUTION_ID,
        'n-view',
        NodeEventType.NODE_COMPLETED,
        { ...ROUTING, nodeType, output },
      );
      expect(toChatChannelEvent(events[0])).toMatchObject({
        type: 'execution.node.completed',
        output,
      });
    },
  );

  it.each(['carousel', 'table', 'chart', 'template'])(
    '버튼을 누르기를 기다리는 `%s` 의 `config` 는 모든 수신자가 그대로 받는다',
    async (waitingNodeType) => {
      const config = { title: '주문 목록', items: [{ title: '첫 상품' }] };
      const { external } = await receive(() =>
        emitWaiting({
          ...ROUTING,
          waitingNodeId: 'n-view',
          waitingNodeType,
          interactionType: 'buttons',
          buttonConfig: {
            buttons: [{ id: 'b1', label: '문의', type: 'port' }],
            nodeOutput: { config, output: {} },
          },
        }),
      );
      expect(enqueue).toHaveBeenCalledTimes(1);
      for (const text of Object.values(external)) {
        expect(text).toContain(JSON.stringify(config));
      }
    },
  );

  // 정적 캐러셀의 항목은 `config.items` 에만 있다. `config` 가 빠지면 카드가 빈다.
  it.each([
    ['telegram', renderTelegramMessages],
    ['discord', renderDiscordEvent],
    ['slack', renderSlackEvent],
  ] as const)(
    '%s 에 정적 캐러셀의 카드가 그대로 그려진다',
    async (provider, render) => {
      await websocket.emitNodeEvent(
        EXECUTION_ID,
        'n-view',
        NodeEventType.NODE_COMPLETED,
        {
          ...ROUTING,
          nodeType: 'carousel',
          output: {
            config: { mode: 'static', items: [{ title: '첫상품' }] },
            output: {},
          },
        },
      );
      const messages = render(
        toChatChannelEvent(events[0]) as never,
        { provider } as never,
      );
      expect(JSON.stringify(messages)).toContain('첫상품');
    },
  );

  describe('대화 스레드의 도구 항목', () => {
    const turn = (seq: number, fields: Record<string, unknown>) => ({
      seq,
      nodeId: 'n-ai',
      nodeType: 'ai_agent',
      timestamp: '2027-01-01T00:00:00.000Z',
      ...fields,
    });
    const THREAD = {
      id: 'default',
      nextSeq: 4,
      totalChars: 20,
      turns: [
        turn(0, { source: 'ai_user', text: '고객 질문' }),
        turn(1, {
          source: 'ai_assistant',
          text: '찾아볼게요',
          toolCalls: [
            { id: 'call-1', name: 'kb_search', arguments: '{"q":"검색어"}' },
          ],
        }),
        turn(2, {
          source: 'ai_tool',
          text: '도구가 돌려준 글',
          toolCallId: 'call-1',
        }),
        turn(3, {
          source: 'ai_assistant',
          text: '상담 답변',
          presentations: [{ type: 'table', title: '주문 표' }],
        }),
      ],
    };
    const TOOL_MARKS = ['도구가 돌려준 글', 'call-1', 'kb_search', '검색어'];

    it.each([
      ['AI 대화', AI_WAITING],
      ['폼', FORM_WAITING],
      [
        '버튼',
        {
          ...ROUTING,
          waitingNodeId: 'n-view',
          waitingNodeType: 'carousel',
          interactionType: 'buttons',
          buttonConfig: {
            buttons: [{ id: 'b1', label: '문의', type: 'port' }],
            nodeOutput: { config: {}, output: {} },
          },
        },
      ],
    ])(
      '%s 대기 이벤트의 도구 항목은 에디터만 받는다',
      async (_label, waiting) => {
        const conversationThread = structuredClone(THREAD);
        const { external, editor } = await receive(() =>
          emitWaiting({ ...waiting, conversationThread }),
        );

        expect(enqueue).toHaveBeenCalledTimes(1);
        for (const text of Object.values(external)) {
          for (const mark of TOOL_MARKS) expect(text).not.toContain(mark);
        }
        // 네 수신자는 같은 사본을 받는다. 대화 문장과 표시물은 순번 그대로 남는다.
        expect(events[0].payload.conversationThread).toEqual({
          ...THREAD,
          turns: [
            THREAD.turns[0],
            turn(1, { source: 'ai_assistant', text: '찾아볼게요' }),
            THREAD.turns[3],
          ],
        });
        for (const mark of TOOL_MARKS) {
          expect(editor).toContain(JSON.stringify(mark).slice(1, -1));
        }
        expect(conversationThread).toEqual(THREAD);
      },
    );

    it('SSE 는 실시간과 재전송 모두 나머지 대화를 받는다', async () => {
      const { external } = await receive(() =>
        emitWaiting({ ...AI_WAITING, conversationThread: THREAD }),
      );
      for (const text of [external.live, external.replayed]) {
        for (const said of ['고객 질문', '찾아볼게요', '상담 답변', '주문 표'])
          expect(text).toContain(said);
      }
    });
  });

  describe('대화 기록의 시스템 메시지', () => {
    const MARKER = '작성자 시스템 지시문';
    const AI_OUTPUT = {
      result: {
        response: '답변',
        messages: [
          { role: 'system', content: MARKER },
          { role: 'user', content: '질문' },
          { role: 'assistant', content: '답변' },
          { role: 'tool', content: '도구 결과', toolCallId: 't1' },
        ],
      },
    };

    const emitCompleted = (nodeType: string, fields: Record<string, unknown>) =>
      websocket.emitNodeEvent(
        EXECUTION_ID,
        'n-1',
        NodeEventType.NODE_COMPLETED,
        { ...ROUTING, nodeType, ...fields },
      );

    /** 모델이 정한 답만 하는 실제 AI 에이전트 핸들러 */
    const agentReplying = (
      reply: { content: string; finishReason: string },
      memory?: Record<string, unknown>,
    ) =>
      new AiAgentHandler(
        {
          resolveConfig: jest.fn().mockResolvedValue({
            id: 'cfg-1',
            provider: 'openai',
            defaultModel: 'm-1',
          }),
          chat: jest.fn().mockResolvedValue({
            ...reply,
            usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
            model: 'm-1',
          }),
        } as never,
        [],
        undefined,
        new ConversationThreadService(),
        memory as never,
      );

    it.each<[string, string, Record<string, unknown>]>([
      ['AI 노드의 출력', 'ai_agent', { output: { output: AI_OUTPUT } }],
      ['다음 노드의 입력', 'http_request', { input: AI_OUTPUT }],
      [
        '입력이 여럿인 노드의 입력',
        'merge',
        { input: { 'node-a': AI_OUTPUT, 'node-b': { total: 1 } } },
      ],
      [
        '입력을 그대로 내보내는 노드의 출력',
        'if_else',
        { output: { output: AI_OUTPUT, port: 'true' } },
      ],
      [
        '병합한 배열',
        'merge',
        { output: { output: [AI_OUTPUT, { total: 1 }] } },
      ],
      [
        '반복 결과',
        'loop',
        {
          output: {
            output: { iterations: [{ index: 0, output: AI_OUTPUT }] },
          },
        },
      ],
      [
        '서브 워크플로우 결과',
        'workflow',
        { output: { output: { result: AI_OUTPUT } } },
      ],
    ])(
      '%s에 든 시스템 메시지는 에디터만 받는다',
      async (_label, nodeType, fields) => {
        const { external, editor } = await receive(() =>
          emitCompleted(nodeType, fields),
        );
        for (const text of Object.values(external)) {
          expect(text).not.toContain(MARKER);
        }
        // 나머지 대화는 순서대로 남는다.
        for (const text of [external.live, external.replayed]) {
          expect(text).toContain(
            JSON.stringify(AI_OUTPUT.result.messages.slice(1)),
          );
        }
        expect(editor).toContain(MARKER);
      },
    );

    it('입력 대기 이벤트는 SSE · 알림 웹훅 · 채팅 채널 모두 시스템 메시지 없이 받는다', async () => {
      const { external, editor } = await receive(() =>
        emitWaiting({
          ...AI_WAITING,
          nodeOutput: { ...AI_WAITING.nodeOutput, output: AI_OUTPUT },
        }),
      );
      expect(enqueue).toHaveBeenCalledTimes(1);
      for (const text of Object.values(external)) {
        expect(text).toContain('안녕하세요');
        expect(text).not.toContain(MARKER);
      }
      expect(editor).toContain(MARKER);
    });

    it('`persistent` 기억으로 만든 시스템 메시지도 에디터만 받는다', async () => {
      const RECALLED = '회수한 고객 기억';
      const handler = agentReplying(
        { content: '답변', finishReason: 'stop' },
        {
          resolveScopeKey: (key: string) => key,
          recall: jest
            .fn()
            .mockResolvedValue([{ content: RECALLED, score: 0.9 }]),
          scheduleExtraction: jest.fn().mockResolvedValue(true),
        },
      );
      const opened = (await handler.execute(
        undefined,
        {
          mode: 'multi_turn',
          model: 'm-1',
          systemPrompt: MARKER,
          maxToolCalls: 10,
          maxTurns: 5,
          memoryStrategy: 'persistent',
          memoryKey: 'customer-1',
        },
        makeExecutionContext({
          executionId: EXECUTION_ID,
          nodeId: 'n-ai',
          variables: { __workspaceId: 'ws-1' },
        }),
      )) as { _resumeState: Record<string, unknown> };
      const answered = (await handler.processMultiTurnMessage(
        '질문',
        opened._resumeState,
      )) as Record<string, unknown>;
      const nodeOutput = {
        config: answered.config,
        output: answered.output,
        meta: answered.meta,
      };
      // 준비한 값에 두 표식이 모두 있어야 아래 단언이 뜻을 갖는다.
      expect(JSON.stringify(nodeOutput.output)).toContain(MARKER);
      expect(JSON.stringify(nodeOutput.output)).toContain(RECALLED);

      const { external, editor } = await receive(async () => {
        await emitWaiting({ ...AI_WAITING, nodeOutput });
        await emitCompleted('ai_agent', { output: nodeOutput });
      });
      for (const text of Object.values(external)) {
        expect(text).not.toContain(MARKER);
        expect(text).not.toContain(RECALLED);
      }
      expect(external.live).toContain('답변');
      expect(editor).toContain(MARKER);
      expect(editor).toContain(RECALLED);
    });

    // 모델 제공 회사가 막은 빈 답은 노드를 에러로 끝내고, 엔진은 핸들러가 만든 출력을 노드 실패 이벤트에 그대로 싣는다.
    describe('막힌 빈 답으로 끝난 노드의 에러 출력', () => {
      const CONFIG = {
        model: 'm-1',
        systemPrompt: MARKER,
        maxToolCalls: 10,
        maxTurns: 5,
      };
      const contextOf = () =>
        makeExecutionContext({
          executionId: EXECUTION_ID,
          nodeId: 'n-ai',
          variables: { __workspaceId: 'ws-1' },
        });
      const blockedAgent = () =>
        agentReplying({ content: '', finishReason: 'content_filter' });

      const singleTurn = async () =>
        (await blockedAgent().execute(
          undefined,
          { ...CONFIG, mode: 'single_turn', userPrompt: '질문' },
          contextOf(),
        )) as unknown as Record<string, unknown>;

      const multiTurn = async () => {
        const handler = blockedAgent();
        const opened = (await handler.execute(
          undefined,
          { ...CONFIG, mode: 'multi_turn' },
          contextOf(),
        )) as { _resumeState: Record<string, unknown> };
        const error: unknown = await handler
          .processMultiTurnMessage('질문', {
            ...opened._resumeState,
            // 엔진이 턴마다 싣는 원본 설정. 출력의 `config` 는 이 값에서 나온다.
            rawConfig: { ...CONFIG, mode: 'multi_turn' },
          })
          .catch((err: unknown) => err);
        return turnErrorOutputOf(error)!.output;
      };

      const failedWith = (output: Record<string, unknown>) =>
        receive(() =>
          websocket.emitNodeEvent(
            EXECUTION_ID,
            'n-ai',
            NodeEventType.NODE_FAILED,
            { ...ROUTING, nodeType: 'ai_agent', output },
          ),
        );

      it.each([
        ['단일 턴', singleTurn],
        ['여러 턴', multiTurn],
      ])(
        '%s의 에러는 밖으로 나가고 `config` 는 에디터만 받는다',
        async (_label, run) => {
          const output = await run();
          expect(output).toMatchObject({
            port: 'error',
            config: { systemPrompt: MARKER },
            output: { error: { code: 'LLM_RESPONSE_INVALID' } },
          });

          const { external, editor } = await failedWith(output);

          for (const text of [external.live, external.replayed]) {
            expect(text).toContain('LLM_RESPONSE_INVALID');
            expect(text).not.toContain('"config"');
            expect(text).not.toContain(MARKER);
          }
          // 알림 웹훅과 채팅 채널은 노드 실패 이벤트를 쓰지 않는다.
          expect(enqueue).not.toHaveBeenCalled();
          expect(events.map((e) => toChatChannelEvent(e))).toEqual([null]);
          expect(editor).toContain(MARKER);
        },
      );

      it('여러 턴의 에러 출력에서는 시스템 메시지만 빠지고 고객 메시지는 남는다', async () => {
        const output = await multiTurn();
        expect(output).toMatchObject({
          output: {
            result: {
              messages: [
                { role: 'system', content: expect.stringContaining(MARKER) },
                { role: 'user', content: '질문' },
              ],
            },
          },
        });

        await failedWith(output);

        expect(events[0].payload).toMatchObject({
          output: {
            output: {
              result: { messages: [{ role: 'user', content: '질문' }] },
            },
          },
        });
      });
    });
  });
});
