/**
 * Unit tests for the node-agnostic ConversationThread injection helper.
 *
 * SoT: spec/conventions/conversation-thread.md §5 ·
 *      spec/4-nodes/3-ai/0-common.md §10.
 *
 * Covers: contextScope none/thread/lastN, messages/system_text modes, self
 * exclusion, and the no-op (missing reader / empty thread) paths. The helper
 * is the shared core extracted from AI Agent's `injectThreadContext` and reused
 * by text_classifier / information_extractor.
 */
import {
  injectConversationContext,
  mapTurnsToChatMessages,
} from './conversation-context-injection';
import { ConversationThreadService } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';
import type { ConversationTurn } from '../../../shared/conversation-thread/conversation-thread.types';
import type { ChatMessage } from '../../../modules/llm/interfaces/llm-client.interface';

/** Minimal ConversationTurn factory for branch tests. */
function turn(partial: Partial<ConversationTurn>): ConversationTurn {
  return {
    seq: 0,
    nodeId: 'n',
    nodeLabel: 'Node',
    nodeType: 'ai_agent',
    timestamp: '2026-06-05T00:00:00.000Z',
    source: 'ai_assistant',
    text: '',
    ...partial,
  };
}

function makeTarget() {
  return { conversationThread: createEmptyConversationThread() };
}

function seedThread(
  service: ConversationThreadService,
  target: {
    conversationThread: ReturnType<typeof createEmptyConversationThread>;
  },
  turns: Array<{
    nodeId: string;
    type: string;
    user?: string;
    assistant?: string;
  }>,
) {
  for (const t of turns) {
    if (t.user !== undefined) {
      service.appendAiUserMessage(target, {
        node: { id: t.nodeId, label: t.nodeId, type: t.type },
        content: t.user,
      });
    }
    if (t.assistant !== undefined) {
      service.appendAiAssistantMessage(target, {
        node: { id: t.nodeId, label: t.nodeId, type: t.type },
        content: t.assistant,
      });
    }
  }
}

function baseMessages(systemPrompt: string, userPrompt: string): ChatMessage[] {
  return [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: userPrompt },
  ];
}

describe('injectConversationContext', () => {
  let service: ConversationThreadService;

  beforeEach(() => {
    service = new ConversationThreadService();
  });

  it('contextScope=none → no-op, messages untouched', () => {
    const target = makeTarget();
    seedThread(service, target, [
      { nodeId: 'other', type: 'ai_agent', assistant: 'hi' },
    ]);
    const messages = baseMessages('sys', 'q');
    const result = injectConversationContext({
      reader: service,
      target,
      selfNodeId: 'self',
      config: { contextScope: 'none' },
      messages,
      finalSystemPrompt: 'sys',
    });
    expect(result.messages).toHaveLength(2);
    expect(result.injection.appliedScope).toBe('none');
    expect(result.injection.injectedTurns).toBe(0);
  });

  it('missing reader → no-op', () => {
    const result = injectConversationContext({
      reader: undefined,
      target: makeTarget(),
      selfNodeId: 'self',
      config: { contextScope: 'thread' },
      messages: baseMessages('sys', 'q'),
      finalSystemPrompt: 'sys',
    });
    expect(result.injection.appliedScope).toBe('none');
    expect(result.messages).toHaveLength(2);
  });

  it('empty thread (only self turns) → no injection', () => {
    const target = makeTarget();
    seedThread(service, target, [
      { nodeId: 'self', type: 'text_classifier', assistant: 'mine' },
    ]);
    const result = injectConversationContext({
      reader: service,
      target,
      selfNodeId: 'self',
      config: { contextScope: 'thread' },
      messages: baseMessages('sys', 'q'),
      finalSystemPrompt: 'sys',
    });
    expect(result.injection.appliedScope).toBe('thread');
    expect(result.injection.injectedTurns).toBe(0);
    expect(result.messages).toHaveLength(2);
  });

  it('contextScope=thread, messages mode → prepends all other-node turns after system', () => {
    const target = makeTarget();
    seedThread(service, target, [
      { nodeId: 'a', type: 'ai_agent', user: 'hello', assistant: 'world' },
      { nodeId: 'self', type: 'text_classifier', assistant: 'mine' },
    ]);
    const result = injectConversationContext({
      reader: service,
      target,
      selfNodeId: 'self',
      config: { contextScope: 'thread', contextInjectionMode: 'messages' },
      messages: baseMessages('sys', 'q'),
      finalSystemPrompt: 'sys',
    });
    expect(result.injection.appliedScope).toBe('thread');
    expect(result.injection.appliedMode).toBe('messages');
    expect(result.injection.injectedTurns).toBe(2); // a's user + assistant
    // [system, injected(user), injected(assistant), original user]
    expect(result.messages.map((m) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
    ]);
    expect(result.messages[1]).toMatchObject({
      role: 'user',
      content: 'hello',
      source: 'injected',
    });
    expect(result.messages[2]).toMatchObject({
      role: 'assistant',
      content: 'world',
      source: 'injected',
    });
    // self turn excluded
    expect(result.messages.some((m) => m.content === 'mine')).toBe(false);
  });

  it('contextScope=lastN respects contextScopeN', () => {
    const target = makeTarget();
    seedThread(service, target, [
      { nodeId: 'a', type: 'ai_agent', assistant: 't1' },
      { nodeId: 'b', type: 'ai_agent', assistant: 't2' },
      { nodeId: 'c', type: 'ai_agent', assistant: 't3' },
    ]);
    const result = injectConversationContext({
      reader: service,
      target,
      selfNodeId: 'self',
      config: { contextScope: 'lastN', contextScopeN: 2 },
      messages: baseMessages('sys', 'q'),
      finalSystemPrompt: 'sys',
    });
    expect(result.injection.injectedTurns).toBe(2);
    const injectedContents = result.messages
      .filter((m) => m.source === 'injected')
      .map((m) => m.content);
    expect(injectedContents).toEqual(['t2', 't3']);
  });

  it('system_text mode appends rendered thread to systemPrompt + mirrors into system message', () => {
    const target = makeTarget();
    seedThread(service, target, [
      { nodeId: 'a', type: 'ai_agent', assistant: 'prior-answer' },
    ]);
    const result = injectConversationContext({
      reader: service,
      target,
      selfNodeId: 'self',
      config: { contextScope: 'thread', contextInjectionMode: 'system_text' },
      messages: baseMessages('sys', 'q'),
      finalSystemPrompt: 'sys',
    });
    expect(result.injection.appliedMode).toBe('system_text');
    expect(result.finalSystemPrompt).toContain('sys');
    expect(result.finalSystemPrompt).toContain('prior-answer');
    // no extra messages inserted in system_text mode
    expect(result.messages).toHaveLength(2);
    // system message mirrors the appended thread text
    const sys = result.messages.find((m) => m.role === 'system');
    expect(sys?.content).toContain('prior-answer');
  });
});

describe('injectConversationContext 뺄 항목', () => {
  const service = new ConversationThreadService();
  /** 고객 메시지 두 개와 응답 하나. 번호는 차례로 0 · 1 · 2 · 3 이다 */
  const inject = (
    config: Record<string, unknown>,
    excludeSeqs?: readonly number[],
  ) => {
    const target = makeTarget();
    seedThread(service, target, [
      { nodeId: 'a', type: 'ai_agent', user: '안녕하세요', assistant: '네' },
      {
        nodeId: 'a',
        type: 'ai_agent',
        user: '취소할래요',
        assistant: '잠시만요',
      },
    ]);
    return injectConversationContext({
      reader: service,
      target,
      selfNodeId: 'self',
      config,
      messages: baseMessages('sys', 'q'),
      finalSystemPrompt: 'sys',
      ...(excludeSeqs ? { excludeSeqs } : {}),
    });
  };
  const injectedOf = (result: ReturnType<typeof inject>) =>
    result.messages
      .filter((m) => m.source === 'injected')
      .map((m) => m.content);

  it('messages 형식에서 고른 항목만 뺀다', () => {
    const result = inject({ contextScope: 'thread' }, [2]);
    expect(injectedOf(result)).toEqual(['안녕하세요', '네', '잠시만요']);
    expect(result.injection.injectedTurns).toBe(3);
  });

  it('system_text 형식에서 고른 항목만 뺀다', () => {
    const { finalSystemPrompt } = inject(
      { contextScope: 'thread', contextInjectionMode: 'system_text' },
      [2],
    );
    expect(finalSystemPrompt).not.toContain('취소할래요');
    expect(finalSystemPrompt).toContain('안녕하세요');
    expect(finalSystemPrompt).toContain('잠시만요');
  });

  it('lastN 은 뺀 뒤에 남은 항목으로 센다', () => {
    const result = inject({ contextScope: 'lastN', contextScopeN: 2 }, [2]);
    expect(injectedOf(result)).toEqual(['네', '잠시만요']);
  });

  it('남은 항목이 없으면 주입하지 않는다', () => {
    const result = inject({ contextScope: 'thread' }, [0, 1, 2, 3]);
    expect(result.messages).toEqual(baseMessages('sys', 'q'));
    expect(result.injection).toMatchObject({
      appliedScope: 'thread',
      injectedTurns: 0,
    });
  });

  it('뺄 항목을 주지 않으면 모두 주입한다', () => {
    expect(injectedOf(inject({ contextScope: 'thread' }))).toEqual([
      '안녕하세요',
      '네',
      '취소할래요',
      '잠시만요',
    ]);
  });
});

describe('mapTurnsToChatMessages — per-source mapping', () => {
  it('presentation_user → user role with [from <label>] prefix', () => {
    const out = mapTurnsToChatMessages([
      turn({
        source: 'presentation_user',
        nodeLabel: 'Form A',
        text: 'submitted',
      }),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      role: 'user',
      content: '[from Form A] submitted',
      source: 'injected',
    });
  });

  it('ai_tool → tool role carrying toolCallId when present', () => {
    const out = mapTurnsToChatMessages([
      turn({
        source: 'ai_assistant',
        text: '',
        toolCalls: [{ id: 'call_1', name: 'kb_search', arguments: '{}' }],
      }),
      turn({ source: 'ai_tool', text: 'tool-result', toolCallId: 'call_1' }),
    ]);
    expect(out[1]).toMatchObject({
      role: 'tool',
      content: 'tool-result',
      toolCallId: 'call_1',
      source: 'injected',
    });
  });

  it('결과가 없는 도구 호출과 호출이 없는 도구 결과는 뺀다', () => {
    const call = (id: string) => ({ id, name: 'kb_search', arguments: '{}' });
    const out = mapTurnsToChatMessages([
      // `lastN` 이 호출한 항목을 잘라 낸 결과
      turn({ source: 'ai_tool', text: '앞 결과', toolCallId: 'call_0' }),
      turn({ source: 'ai_tool', text: '번호 없음' }),
      turn({
        source: 'ai_assistant',
        text: '찾아볼게요',
        toolCalls: [call('call_1'), call('render_1')],
      }),
      turn({ source: 'ai_tool', text: '결과', toolCallId: 'call_1' }),
      turn({
        source: 'ai_assistant',
        text: '표를 보여 드려요',
        toolCalls: [call('render_2')],
      }),
    ]);

    expect(out).toEqual([
      {
        role: 'assistant',
        content: '찾아볼게요',
        toolCalls: [call('call_1')],
        source: 'injected',
      },
      {
        role: 'tool',
        content: '결과',
        toolCallId: 'call_1',
        source: 'injected',
      },
      { role: 'assistant', content: '표를 보여 드려요', source: 'injected' },
    ]);
  });

  describe('도구 호출과 결과의 짝', () => {
    const call = (id: string) => ({ id, name: 'kb_search', arguments: '{}' });
    const asks = (nodeId: string, text: string, ...ids: string[]) =>
      turn({ nodeId, text, toolCalls: ids.map(call) });
    const answers = (nodeId: string, text: string, toolCallId: string) =>
      turn({ nodeId, source: 'ai_tool', text, toolCallId });
    const shape = (turns: ConversationTurn[]) =>
      mapTurnsToChatMessages(turns).map((m) => [
        m.role,
        m.content,
        m.toolCalls?.map((c) => c.id) ?? m.toolCallId,
      ]);

    it('병렬 분기의 항목이 끼어도 결과를 그 호출 바로 뒤에 둔다', () => {
      expect(
        shape([
          asks('a', 'A 호출', 'a_1', 'a_2'),
          asks('b', 'B 호출', 'b_1'),
          answers('a', 'A 결과 1', 'a_1'),
          turn({ nodeId: 'c', source: 'ai_user', text: 'C 질문' }),
          answers('b', 'B 결과', 'b_1'),
          answers('a', 'A 결과 2', 'a_2'),
        ]),
      ).toEqual([
        ['assistant', 'A 호출', ['a_1', 'a_2']],
        ['tool', 'A 결과 1', 'a_1'],
        ['tool', 'A 결과 2', 'a_2'],
        ['assistant', 'B 호출', ['b_1']],
        ['tool', 'B 결과', 'b_1'],
        ['user', 'C 질문', undefined],
      ]);
    });

    it('라운드마다 같은 id 를 다시 써도 자기 결과와 짝짓는다', () => {
      expect(
        shape([
          asks('a', '첫 호출', 'call_0'),
          answers('a', '첫 결과', 'call_0'),
          asks('a', '둘째 호출', 'call_0'),
          answers('a', '둘째 결과', 'call_0'),
          // 결과가 아직 없는 호출이 앞 라운드의 결과를 가져가지 않는다
          asks('a', '셋째 호출', 'call_0'),
        ]),
      ).toEqual([
        ['assistant', '첫 호출', ['call_0']],
        ['tool', '첫 결과', 'call_0'],
        ['assistant', '둘째 호출', ['call_0']],
        ['tool', '둘째 결과', 'call_0'],
        ['assistant', '셋째 호출', undefined],
      ]);
    });

    it('결과를 기록하지 않은 호출과 id 가 같아도 가까운 호출에 짝짓는다', () => {
      expect(
        shape([
          asks('a', '표시 도구', 'call_0'),
          asks('a', '조회 도구', 'call_0'),
          answers('a', '조회 결과', 'call_0'),
        ]),
      ).toEqual([
        ['assistant', '표시 도구', undefined],
        ['assistant', '조회 도구', ['call_0']],
        ['tool', '조회 결과', 'call_0'],
      ]);
    });

    it('병렬 분기 둘이 같은 id 를 쓰면 노드로 가른다', () => {
      expect(
        shape([
          asks('a', 'A 호출', 'call_0'),
          asks('b', 'B 호출', 'call_0'),
          answers('a', 'A 결과', 'call_0'),
          answers('b', 'B 결과', 'call_0'),
        ]),
      ).toEqual([
        ['assistant', 'A 호출', ['call_0']],
        ['tool', 'A 결과', 'call_0'],
        ['assistant', 'B 호출', ['call_0']],
        ['tool', 'B 결과', 'call_0'],
      ]);
    });
  });

  it('system → system role', () => {
    const out = mapTurnsToChatMessages([
      turn({ source: 'system', text: 'sys-note' }),
    ]);
    expect(out[0]).toMatchObject({
      role: 'system',
      content: 'sys-note',
      source: 'injected',
    });
  });

  it('unknown/default source → user role fallback', () => {
    const out = mapTurnsToChatMessages([
      // Force an out-of-enum source to exercise the default branch.
      turn({ source: 'mystery' as ConversationTurn['source'], text: 'x' }),
    ]);
    expect(out[0]).toMatchObject({
      role: 'user',
      content: 'x',
      source: 'injected',
    });
  });
});
