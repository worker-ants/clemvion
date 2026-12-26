/**
 * 앞 노드가 처리하지 않고 넘긴 고객 메시지를 고르는 규칙. 근거: NERV `CLE-NODE-SOP-CARRY` 「이어받는 메시지」.
 *
 * 대화 스레드는 실제 `ConversationThreadService` 로 쌓는다. 노드 출력은 엔진이 저장하는 모양(`config` · `output` · `meta` ·
 * `port` · `status`)으로 만든다.
 */
import { ConversationThreadService } from '../../../modules/execution-engine/conversation-thread/conversation-thread.service';
import { createEmptyConversationThread } from '../../../shared/conversation-thread/conversation-thread.types';
import type { ExecutionContext } from '../../core/node-handler.interface';
import {
  carriedMessageBefore,
  carriedTurnSeqs,
  carryOverOf,
  carryStateFields,
  firstTurnInputOf,
  type CarriedMessage,
} from './customer-message-carry';

const SELF = 'sop-self';
type Out = Record<string, unknown>;
type Message = { role: string; content: string };

/** 대화 스레드와 노드 출력을 함께 쌓는 실행 */
class Run {
  readonly service = new ConversationThreadService();
  conversationThread = createEmptyConversationThread();
  readonly outputs: Record<string, Out> = {};

  private node(id: string, type: string, exclude = false) {
    return {
      id,
      label: id,
      type,
      config: exclude ? { excludeFromConversationThread: true } : {},
    };
  }

  user(id: string, type: string, text: string, exclude = false): this {
    this.service.appendAiUserMessage(this, {
      node: this.node(id, type, exclude),
      content: text,
    });
    return this;
  }

  reply(id: string, type: string, text: string, exclude = false): this {
    this.service.appendAiAssistantMessage(this, {
      node: this.node(id, type, exclude),
      content: text,
    });
    return this;
  }

  tool(id: string, type: string, text: string): this {
    this.service.appendAiToolResult(this, {
      node: this.node(id, type),
      toolCallId: 'call-1',
      content: text,
    });
    return this;
  }

  button(id: string): this {
    this.service.appendPresentationInteraction(this, {
      node: this.node(id, 'carousel'),
      interaction: {
        type: 'button_click',
        data: { buttonId: 'b1', buttonLabel: '문의하기' },
        receivedAt: '2026-12-25T00:00:00.000Z',
      },
    });
    return this;
  }

  output(id: string, output: Out): this {
    this.outputs[id] = output;
    return this;
  }

  /** 멀티턴 AI 에이전트가 고객과 대화하고 끝난다 */
  agent(
    id: string,
    texts: string[],
    result: Out = {},
    options: { exclude?: boolean; config?: Out } = {},
  ): this {
    const messages: Message[] = [];
    for (const text of texts) {
      this.user(id, 'ai_agent', text, options.exclude);
      this.reply(id, 'ai_agent', '답', options.exclude);
      messages.push({ role: 'user', content: text });
      messages.push({ role: 'assistant', content: '답' });
    }
    return this.output(id, {
      config: { mode: 'multi_turn', ...options.config },
      output: {
        result: {
          response: '답',
          messages,
          turnCount: texts.length,
          endReason: 'condition',
          ...result,
        },
      },
      meta: { interactionType: 'ai_conversation' },
      port: 'cond-1',
      status: 'ended',
    });
  }

  /** SOP 에이전트가 고객과 대화하고 끝난다. `out_of_scope` 의 마지막 턴에는 답이 없다 */
  sop(
    id: string,
    texts: string[],
    result: Out = {},
    options: { exclude?: boolean } = {},
  ): this {
    const endReason = result.endReason ?? 'out_of_scope';
    const messages: Message[] = [];
    texts.forEach((text, index) => {
      this.user(id, 'sop_agent', text, options.exclude);
      messages.push({ role: 'user', content: text });
      if (endReason === 'out_of_scope' && index === texts.length - 1) return;
      this.reply(id, 'sop_agent', '답', options.exclude);
      messages.push({ role: 'assistant', content: '답' });
    });
    return this.output(
      id,
      sopOutput({
        messages,
        turnCount: texts.length,
        endReason,
        ...(endReason === 'out_of_scope'
          ? { customerMessage: texts.slice(-2).join('\n') }
          : {}),
        ...result,
      }),
    );
  }

  extractor(
    id: string,
    mode: 'single_turn' | 'multi_turn',
    extracted: Out,
    options: { exclude?: boolean; push?: boolean; turnCount?: number } = {},
  ): this {
    if (options.push !== false) {
      this.reply(
        id,
        'information_extractor',
        JSON.stringify(extracted),
        options.exclude,
      );
    }
    return this.output(id, {
      config: { mode },
      output: {
        result: {
          extracted,
          endReason: mode === 'multi_turn' ? 'completed' : 'out',
          turnCount: options.turnCount ?? 1,
          ...(mode === 'multi_turn' ? { messages: [] } : {}),
        },
      },
      meta: {},
      port: 'out',
      status: 'ended',
    });
  }

  context(): ExecutionContext {
    return {
      executionId: 'exec-1',
      nodeId: SELF,
      variables: {},
      nodeOutputCache: {},
      structuredOutputCache: this.outputs,
      conversationThread: this.conversationThread,
    } as unknown as ExecutionContext;
  }

  carry() {
    return carryOverOf(this.context());
  }
}

function sopOutput(result: Out): Out {
  return {
    config: { procedureBookId: 'book-1' },
    output: {
      result: { sessionId: 'session-1', cases: [], handoff: null, ...result },
    },
    meta: { interactionType: 'ai_conversation' },
    port: result.endReason,
    status: 'ended',
  };
}

describe('carryOverOf 넘긴 메시지', () => {
  it('AI 에이전트가 조건 포트로 나가면 마지막 고객 메시지를 이어받는다', () => {
    const run = new Run().agent('ai-1', ['안녕하세요', '주문 취소할래요']);
    expect(run.carry()).toEqual({
      input: '주문 취소할래요',
      carried: { seq: 2, text: '주문 취소할래요' },
    });
  });

  it('SOP 에이전트가 out_of_scope 로 나가면 합친 글로 시작하고 기록에는 마지막 항목만 적는다', () => {
    const run = new Run().sop('sop-1', ['쿠폰은 언제 와요', '네, 그거요']);
    expect(run.carry()).toEqual({
      input: '쿠폰은 언제 와요\n네, 그거요',
      carried: { seq: 2, text: '네, 그거요' },
    });
  });

  it('글을 자르거나 다듬지 않는다', () => {
    const text = `  ${'가'.repeat(3000)}\n끝  `;
    expect(new Run().agent('ai-1', [text]).carry()).toEqual({
      input: text,
      carried: { seq: 0, text },
    });
  });

  it('조건 포트로 나가면서 함께 낸 글과 도구 결과는 답한 것으로 보지 않는다', () => {
    const run = new Run()
      .agent('ai-1', ['주문 취소할래요'])
      .tool('ai-1', 'ai_agent', '{}');
    expect(run.carry()?.input).toBe('주문 취소할래요');
  });

  it('사이에 텍스트 분류기와 단일 턴 정보 추출기가 있어도 이어받는다', () => {
    const run = new Run()
      .agent('ai-1', ['주문 취소할래요'])
      .reply('tc-1', 'text_classifier', '취소')
      .extractor('ie-1', 'single_turn', { orderNo: 'A100' });
    expect(run.carry()?.input).toBe('주문 취소할래요');
  });

  it('같은 노드가 여러 번 돌았으면 마지막 출력을 본다', () => {
    const run = new Run()
      .agent('ai-1', ['첫 문의'], { endReason: 'user_ended' })
      .agent('ai-1', ['두 번째 문의']);
    expect(run.carry()?.input).toBe('두 번째 문의');
    run.agent('ai-1', ['세 번째 문의'], { endReason: 'max_turns' });
    expect(run.carry()).toBeNull();
  });
});

describe('carryOverOf 이어받지 않는 경우', () => {
  it('대화 스레드가 없거나 비었으면 이어받지 않는다', () => {
    expect(new Run().carry()).toBeNull();
    const context = new Run().context() as unknown as Out;
    delete context.conversationThread;
    delete context.structuredOutputCache;
    expect(carryOverOf(context as unknown as ExecutionContext)).toBeNull();
  });

  it('마지막 입력이 버튼이나 폼이면 이어받지 않는다', () => {
    const run = new Run().agent('ai-1', ['주문 취소할래요']).button('car-1');
    expect(run.carry()).toBeNull();
  });

  it.each(['user_ended', 'max_turns', 'error', null])(
    'AI 에이전트의 종료 사유가 %s 면 이어받지 않는다',
    (endReason) => {
      expect(
        new Run().agent('ai-1', ['문의'], { endReason }).carry(),
      ).toBeNull();
    },
  );

  it.each(['completed', 'handoff', 'user_ended', 'max_turns', 'error'])(
    'SOP 에이전트의 종료 사유가 %s 면 이어받지 않는다',
    (endReason) => {
      expect(
        new Run().sop('sop-1', ['문의'], { endReason }).carry(),
      ).toBeNull();
    },
  );

  it('SOP 에이전트가 넘긴 글이 없으면 이어받지 않는다', () => {
    const run = new Run().sop('sop-1', ['문의', '문의'], {
      customerMessage: undefined,
    });
    expect(run.carry()).toBeNull();
  });

  it.each(['', '  \n\t '])('글이 비었으면(%j) 이어받지 않는다', (text) => {
    expect(new Run().agent('ai-1', [text]).carry()).toBeNull();
    expect(
      new Run()
        .sop('sop-1', ['문의', '문의'], { customerMessage: text })
        .carry(),
    ).toBeNull();
  });

  it('출력에 남은 마지막 고객 메시지가 항목의 글과 다르면 이어받지 않는다', () => {
    const run = new Run().agent('ai-1', ['저장된 문의'], {
      messages: [{ role: 'user', content: '나중 문의' }],
    });
    // 나중 문의가 다른 노드 항목으로 스레드에 있어도 이 항목의 것은 아니다.
    expect(run.carry()).toBeNull();
  });

  it('항목을 남긴 노드의 출력이 없으면 이어받지 않는다', () => {
    const run = new Run().user('ai-1', 'ai_agent', '문의');
    expect(run.carry()).toBeNull();
  });

  it.each([
    ['단일 턴 AI 에이전트', 'ai_agent'],
    ['다른 SOP 에이전트', 'sop_agent'],
    ['멀티턴 정보 추출기', 'information_extractor'],
  ])('그 뒤에 %s 가 답했으면 이어받지 않는다', (_label, type) => {
    const run = new Run()
      .agent('ai-1', ['문의'])
      .reply('other', type, '답했습니다');
    expect(run.carry()).toBeNull();
  });

  it('그 뒤에 다른 노드가 도구 결과를 남겼으면 이어받지 않는다', () => {
    const run = new Run()
      .agent('ai-1', ['문의'])
      .tool('ai-2', 'ai_agent', '{}');
    expect(run.carry()).toBeNull();
  });
});

describe('carryOverOf 단일 턴 AI 에이전트의 조건 포트', () => {
  it('작성자가 쓴 프롬프트는 이어받지 않는다', () => {
    const run = new Run().agent(
      'ai-1',
      ['{{ $input.text }} 를 분류해'],
      {},
      { config: { mode: 'single_turn', userPrompt: '…' } },
    );
    expect(run.carry()).toBeNull();
  });

  it('mode 를 적지 않은 단일 턴은 에코에 multi_turn 으로 남지만 이어받지 않는다', () => {
    const run = new Run().agent(
      'ai-1',
      ['작성자 프롬프트'],
      {},
      { config: { userPrompt: '작성자 프롬프트' } },
    );
    expect(run.carry()).toBeNull();
  });

  it('두 턴 이상 돌았으면 멀티턴이 분명하므로 userPrompt 가 남아 있어도 이어받는다', () => {
    const run = new Run().agent(
      'ai-1',
      ['안녕하세요', '문의'],
      {},
      { config: { userPrompt: '옛 설정' } },
    );
    expect(run.carry()?.input).toBe('문의');
  });
});

describe('carryOverOf 대화 스레드에 빠진 대화', () => {
  it('기록에서 뺀 AI 에이전트가 그 뒤에 고객과 대화했으면 이어받지 않는다', () => {
    const run = new Run()
      .agent('ai-1', ['문의'])
      .agent('ai-2', ['다른 답'], {}, { exclude: true });
    expect(run.carry()).toBeNull();
  });

  it('기록에서 뺀 SOP 에이전트가 그 뒤에 고객과 대화했으면 이어받지 않는다', () => {
    const run = new Run()
      .agent('ai-1', ['문의'])
      .sop('sop-1', ['다른 답'], { endReason: 'completed' }, { exclude: true });
    expect(run.carry()).toBeNull();
  });

  it('기록에서 뺀 노드가 고객과 한 턴도 대화하지 않고 끝났으면 이어받는다', () => {
    const run = new Run()
      .agent('ai-1', ['문의'])
      .sop('sop-1', [], { endReason: 'user_ended' }, { exclude: true })
      .output('sop-2', {
        config: {},
        output: { error: { code: 'X' }, result: { cases: [], turnCount: 0 } },
        meta: {},
        port: 'error',
        status: 'ended',
      });
    expect(run.carry()?.input).toBe('문의');
  });

  it('마지막 고객 메시지를 읽을 수 없는 대화가 있으면 이어받지 않는다', () => {
    const run = new Run().agent('ai-1', ['문의']).output('ai-2', {
      config: { mode: 'multi_turn' },
      output: {
        result: { messages: [], turnCount: 1, endReason: 'condition' },
      },
      meta: {},
      port: 'cond-1',
      status: 'ended',
    });
    expect(run.carry()).toBeNull();
  });

  it('이 노드가 앞서 한 대화가 스레드에 없어도 이어받지 않는다', () => {
    const run = new Run()
      .agent('ai-1', ['문의'])
      .sop(SELF, ['다른 답'], { endReason: 'completed' }, { exclude: true });
    expect(run.carry()).toBeNull();
  });

  it('멀티턴 정보 추출기는 끝날 때 쌓은 항목이 있어야 한다', () => {
    const extracted = { name: '홍길동', orderNo: 'A100' };
    const before = new Run().extractor('ie-1', 'multi_turn', extracted);
    // DB(jsonb)를 거치면 키 순서가 바뀐다.
    (before.outputs['ie-1'].output as { result: Out }).result.extracted = {
      orderNo: 'A100',
      name: '홍길동',
    };
    expect(before.agent('ai-1', ['문의']).carry()?.input).toBe('문의');

    const missing = new Run()
      .agent('ai-1', ['문의'])
      .extractor('ie-1', 'multi_turn', extracted, { push: false });
    expect(missing.carry()).toBeNull();

    // 앞 방문의 항목만 남고 마지막 방문의 항목은 빠졌다.
    const stale = new Run()
      .extractor('ie-1', 'multi_turn', { orderNo: 'A1' })
      .agent('ai-1', ['문의'])
      .extractor('ie-1', 'multi_turn', extracted, { push: false });
    expect(stale.carry()).toBeNull();
  });

  it('정보 추출기의 항목 가운데 JSON 이 아닌 글이 있어도 판정을 이어 간다', () => {
    const run = new Run()
      .reply('ie-1', 'information_extractor', '이름을 알려 주세요')
      .extractor('ie-1', 'multi_turn', { name: '홍길동' })
      .agent('ai-1', ['문의']);
    expect(run.carry()?.input).toBe('문의');
  });

  it('단일 턴 정보 추출기는 고객과 대화하지 않으므로 기록에서 빼도 이어받는다', () => {
    const run = new Run()
      .agent('ai-1', ['문의'])
      .extractor('ie-1', 'single_turn', { a: 1 }, { exclude: true });
    expect(run.carry()?.input).toBe('문의');
  });
});

describe('carryOverOf 이미 이어받은 메시지', () => {
  /** 이어받은 SOP 노드가 끝난 출력. 고객 메시지는 스레드에 다시 쌓지 않는다 */
  function carriedOutput(
    carriedMessage: CarriedMessage,
    messages: Message[],
    result: Out = {},
  ): Out {
    return sopOutput({
      messages,
      turnCount: messages.filter((m) => m.role === 'user').length,
      endReason: 'completed',
      carriedMessage,
      ...result,
    });
  }

  it.each([SELF, 'sop-other'])(
    '%s 가 이어받은 메시지는 다시 이어받지 않는다',
    (id) => {
      const run = new Run().agent('ai-1', ['문의']);
      // 답이 스레드에 없는 경우(기록에서 뺀 노드 · 크래시)에도 출력으로 가른다.
      run.output(
        id,
        carriedOutput({ seq: 0, text: '문의' }, [
          { role: 'user', content: '문의' },
        ]),
      );
      expect(run.carry()).toBeNull();
    },
  );

  it('번호가 같아도 글이 다르면 새 메시지로 본다', () => {
    // 되살린 스레드가 번호를 다시 매겨 새 메시지가 이미 쓴 번호를 받았다.
    const run = new Run()
      .agent('ai-1', ['옛 문의', '새 문의'])
      .output(
        SELF,
        carriedOutput({ seq: 2, text: '옛 문의' }, [
          { role: 'user', content: '옛 문의' },
        ]),
      );
    expect(run.carry()?.carried).toEqual({ seq: 2, text: '새 문의' });
  });

  it('글이 같아도 번호가 다르면 새 메시지로 본다', () => {
    const run = new Run()
      .agent('ai-1', ['취소해 주세요', '취소해 주세요'])
      .output(
        SELF,
        carriedOutput({ seq: 0, text: '취소해 주세요' }, [
          { role: 'user', content: '취소해 주세요' },
        ]),
      );
    expect(run.carry()?.carried).toEqual({ seq: 2, text: '취소해 주세요' });
  });

  it('합친 글을 이어받아 첫 턴에 끝난 노드가 있어도 다음 메시지를 이어받는다', () => {
    const run = new Run()
      .sop('sop-1', ['쿠폰은 언제 와요', '네, 그거요'])
      .output(
        'sop-2',
        carriedOutput({ seq: 2, text: '네, 그거요' }, [
          { role: 'user', content: '쿠폰은 언제 와요\n네, 그거요' },
          { role: 'assistant', content: '답' },
        ]),
      );
    expect(run.carry()).toBeNull();

    run.agent('ai-1', ['다른 문의']);
    expect(run.carry()?.input).toBe('다른 문의');
  });

  it.each([
    [true, '새 문의'],
    [false, undefined],
  ])(
    '두 턴 이상 대화한 노드는 마지막 글이 이어받은 메시지로 끝나도 그 글을 스레드에서 찾는다(남아 있음 %s)',
    (kept, expected) => {
      const run = new Run().agent('ai-1', ['문의']);
      if (kept) run.user('sop-2', 'sop_agent', '추가\n문의');
      run
        .output(
          'sop-2',
          carriedOutput({ seq: 0, text: '문의' }, [
            { role: 'user', content: '문의' },
            { role: 'assistant', content: '답' },
            { role: 'user', content: '추가\n문의' },
          ]),
        )
        .agent('ai-2', ['새 문의']);
      expect(run.carry()?.input).toBe(expected);
    },
  );

  it('합친 글의 마지막 항목이 스레드에 없으면 이어받지 않는다', () => {
    const run = new Run()
      .agent('ai-1', ['다른 문의'])
      .output(
        'sop-2',
        carriedOutput({ seq: 2, text: '네, 그거요' }, [
          { role: 'user', content: '쿠폰은 언제 와요\n네, 그거요' },
        ]),
      );
    expect(run.carry()).toBeNull();
  });
});

describe('carryOverOf 대화 맥락에서 주입한 고객 메시지', () => {
  // AI 에이전트의 `messages` 에는 앞 노드의 고객 메시지가 `source: 'injected'` 로 함께 들어 있다.
  const injected = { role: 'user', content: '안녕하세요', source: 'injected' };

  it('합친 글을 이어받아 한 턴에 끝난 노드의 메시지로 세지 않는다', () => {
    const run = new Run()
      .sop('sop-1', ['쿠폰은 언제 와요', '네, 그거요'])
      .reply('ai-2', 'ai_agent', '답')
      .output('ai-2', {
        config: { mode: 'multi_turn' },
        output: {
          result: {
            messages: [
              injected,
              { role: 'user', content: '쿠폰은 언제 와요\n네, 그거요' },
              { role: 'assistant', content: '답' },
            ],
            turnCount: 1,
            endReason: 'max_turns',
            carriedMessage: { seq: 2, text: '네, 그거요' },
          },
        },
      })
      .agent('ai-3', ['주문 취소할래요']);

    expect(run.carry()?.input).toBe('주문 취소할래요');
  });

  it('노드가 받은 마지막 메시지로 보지 않는다', () => {
    const run = new Run()
      .user('ai-1', 'ai_agent', '안녕하세요')
      .output('ai-1', {
        config: { mode: 'multi_turn' },
        output: {
          result: {
            messages: [injected],
            turnCount: 1,
            endReason: 'condition',
          },
        },
      });
    expect(run.carry()).toBeNull();
  });
});

describe('carriedTurnSeqs', () => {
  const seqsOf = (run: Run): number[] =>
    carriedTurnSeqs(run.context(), run.carry()!);

  it('항목 하나를 이어받았으면 그 항목만 고른다', () => {
    expect(
      seqsOf(new Run().agent('ai-1', ['안녕하세요', '취소할래요'])),
    ).toEqual([2]);
  });

  it('SOP 에이전트가 이은 글이면 이은 고객 항목을 모두 고르고 사이의 응답은 고르지 않는다', () => {
    const run = new Run().sop('sop-1', [
      '안녕하세요',
      '쿠폰이요',
      '네, 그거요',
    ]);
    expect(run.carry()?.input).toBe('쿠폰이요\n네, 그거요');
    expect(seqsOf(run)).toEqual([2, 4]);
  });

  it('이은 글의 앞쪽을 다른 노드가 남겼어도 고른다', () => {
    // SOP 노드가 이어받은 메시지와 그 뒤에 직접 받은 메시지를 이어 넘긴 경우다.
    const run = new Run()
      .user('ai-1', 'ai_agent', '쿠폰이요')
      .reply('sop-1', 'sop_agent', '쿠폰을 물어보신 건가요?')
      .user('sop-1', 'sop_agent', '네, 그거요')
      .output(
        'sop-1',
        sopOutput({
          messages: [
            { role: 'user', content: '쿠폰이요' },
            { role: 'assistant', content: '쿠폰을 물어보신 건가요?' },
            { role: 'user', content: '네, 그거요' },
          ],
          turnCount: 2,
          endReason: 'out_of_scope',
          customerMessage: '쿠폰이요\n네, 그거요',
          carriedMessage: { seq: 0, text: '쿠폰이요' },
        }),
      );
    expect(seqsOf(run)).toEqual([0, 2]);
  });

  it('고객이 줄바꿈을 넣어 적은 글은 항목 하나로 본다', () => {
    const run = new Run().agent('ai-1', ['쿠폰이요', '쿠폰이요\n네, 그거요']);
    expect(seqsOf(run)).toEqual([2]);
  });

  it('이은 글과 항목이 맞지 않으면 마지막 항목만 고른다', () => {
    const run = new Run().sop('sop-1', ['쿠폰이요', '네, 그거요'], {
      customerMessage: '다른 글\n네, 그거요',
    });
    expect(seqsOf(run)).toEqual([2]);
  });
});

describe('firstTurnInputOf', () => {
  it('넘긴 글을 입력으로 쓰고 첫 턴의 상태에 더할 값을 함께 돌려준다', () => {
    expect(
      firstTurnInputOf({
        input: '쿠폰은 언제 와요\n주문 취소할래요',
        carried: { seq: 2, text: '주문 취소할래요' },
      }),
    ).toEqual({
      message: '쿠폰은 언제 와요\n주문 취소할래요',
      resumeFields: {
        carriedOver: true,
        carriedMessage: { seq: 2, text: '주문 취소할래요' },
      },
    });
  });

  it('이어받을 메시지가 없으면 null 이다', () => {
    expect(firstTurnInputOf(null)).toBeNull();
  });
});

describe('carryStateFields', () => {
  const carriedMessage = { seq: 3, text: '문의' };

  it('재개 상태에서 두 값만 고른다', () => {
    expect(
      carryStateFields({ messages: [], carriedOver: true, carriedMessage }),
    ).toEqual({ carriedOver: true, carriedMessage });
    expect(carryStateFields({ turnCount: 1, carriedMessage })).toEqual({
      carriedMessage,
    });
  });

  it.each([
    ['이어받지 않은 상태', { messages: [], turnCount: 1 }],
    ['값이 비었을 때', { carriedOver: false, carriedMessage: null }],
    [
      '모양이 맞지 않을 때',
      { carriedOver: 'true', carriedMessage: { seq: 'x', text: '문의' } },
    ],
  ])('%s에는 키도 두지 않는다', (_label, state) => {
    expect(Object.keys(carryStateFields(state))).toEqual([]);
  });
});

describe('carriedMessageBefore', () => {
  const contextOf = (result: unknown): ExecutionContext =>
    ({
      nodeId: SELF,
      structuredOutputCache: { [SELF]: { output: { result } } },
    }) as unknown as ExecutionContext;

  it('이 노드의 앞 출력에서 읽는다', () => {
    const carriedMessage = { seq: 3, text: '문의' };
    expect(carriedMessageBefore(contextOf({ carriedMessage }))).toEqual(
      carriedMessage,
    );
  });

  it.each([
    undefined,
    null,
    'x',
    {},
    { seq: 1 },
    { seq: '1', text: 'a' },
    { seq: -1, text: 'a' },
    { seq: 1.5, text: 'a' },
    { seq: 1, text: 3 },
  ])('모양이 맞지 않으면(%j) null 이다', (carriedMessage) => {
    expect(carriedMessageBefore(contextOf({ carriedMessage }))).toBeNull();
  });

  it('처음 들어왔으면 null 이다', () => {
    expect(
      carriedMessageBefore({ nodeId: SELF } as unknown as ExecutionContext),
    ).toBeNull();
  });
});
