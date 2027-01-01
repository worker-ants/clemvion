import {
  applyCap,
  cloneThread,
  MAX_INJECTED_CHARS,
  MAX_INJECTED_TURNS,
  MAX_TURN_TEXT_CHARS,
  omitToolTurnsForExternal,
  redactThreadForPublic,
  renderInteractionText,
  renderThreadAsSystemText,
} from './thread-renderer';
import {
  ConversationThread,
  ConversationTurn,
  createEmptyConversationThread,
} from './conversation-thread.types';

function makeTurn(overrides: Partial<ConversationTurn> = {}): ConversationTurn {
  return {
    seq: 0,
    nodeId: 'node-1',
    nodeLabel: 'Form',
    nodeType: 'form',
    timestamp: '2026-05-14T10:00:00.000Z',
    source: 'presentation_user',
    text: '',
    ...overrides,
  };
}

describe('renderInteractionText', () => {
  describe('form_submitted', () => {
    it('renders flat key=value pairs joined by comma (wrapped in user-input marker)', () => {
      const text = renderInteractionText({
        type: 'form_submitted',
        data: { name: 'John', age: 30 },
      });
      // Prompt-injection defense: form values are wrapped so the LLM can
      // distinguish instructions from data.
      expect(text).toBe('[user-input]name=John, age=30[/user-input]');
    });

    it('serializes nested objects/arrays via JSON', () => {
      const text = renderInteractionText({
        type: 'form_submitted',
        data: { tags: ['a', 'b'], meta: { x: 1 } },
      });
      expect(text).toContain('tags=["a","b"]');
      expect(text).toContain('meta={"x":1}');
    });

    it('caps total length at 200 chars with ellipsis (cap applies to inner content)', () => {
      const big = 'x'.repeat(500);
      const text = renderInteractionText({
        type: 'form_submitted',
        data: { huge: big },
      });
      // Inner content capped at 200+ellipsis; outer marker adds fixed overhead.
      const innerLen = text.length - '[user-input][/user-input]'.length;
      expect(innerLen).toBeLessThanOrEqual(200 + 3);
      expect(text.endsWith('...[/user-input]')).toBe(true);
    });

    it('handles empty data as empty string', () => {
      expect(renderInteractionText({ type: 'form_submitted', data: {} })).toBe(
        '',
      );
    });

    it('coerces null/undefined values to literal token', () => {
      expect(
        renderInteractionText({
          type: 'form_submitted',
          data: { a: null, b: undefined },
        }),
      ).toBe('[user-input]a=null, b=undefined[/user-input]');
    });
  });

  describe('button_click', () => {
    it('uses buttonLabel when present (wrapped in marker)', () => {
      expect(
        renderInteractionText({
          type: 'button_click',
          data: { buttonId: 'btn-1', buttonLabel: '동의' },
        }),
      ).toBe('clicked: [user-input]동의[/user-input]');
    });

    it('falls back to buttonId when label missing', () => {
      expect(
        renderInteractionText({
          type: 'button_click',
          data: { buttonId: 'btn-1' },
        }),
      ).toBe('clicked: [user-input]btn-1[/user-input]');
    });

    it('emits empty marker when both label and id missing (I12 fallback)', () => {
      // Defensive: schema guarantees at least one, but the helper must not
      // crash on a malformed payload.
      expect(
        renderInteractionText({
          type: 'button_click',
          data: {},
        }),
      ).toBe('clicked: ');
    });
  });

  describe('button_continue', () => {
    it('renders url when present (wrapped in marker)', () => {
      expect(
        renderInteractionText({
          type: 'button_continue',
          data: { buttonId: 'btn-1', buttonLabel: 'Open', url: 'https://x' },
        }),
      ).toBe('continued: [user-input]https://x[/user-input]');
    });

    it('falls back to bare "continued" when url missing', () => {
      expect(
        renderInteractionText({
          type: 'button_continue',
          data: { buttonId: 'btn-1' },
        }),
      ).toBe('continued');
    });
  });

  it('returns empty string for unknown interaction type', () => {
    expect(
      renderInteractionText({
        type: 'message_received',
        data: { content: 'hi', role: 'user' },
      } as never),
    ).toBe('');
  });
});

describe('renderThreadAsSystemText', () => {
  it('returns empty string when no turns', () => {
    expect(renderThreadAsSystemText([])).toBe('');
  });

  it('wraps turns with header and footer markers', () => {
    const out = renderThreadAsSystemText([
      makeTurn({ seq: 0, source: 'presentation_user', text: 'name=Alice' }),
      makeTurn({
        seq: 1,
        nodeLabel: 'Agent',
        nodeType: 'ai_agent',
        source: 'ai_assistant',
        text: '안녕하세요',
      }),
    ]);
    expect(out.startsWith('[Conversation Context')).toBe(true);
    expect(out.endsWith('[End of Conversation Context]')).toBe(true);
    expect(out).toContain('#0');
    expect(out).toContain('#1');
    expect(out).toContain('Form (form)');
    expect(out).toContain('Agent (ai_agent)');
    expect(out).toContain('name=Alice');
    expect(out).toContain('안녕하세요');
  });

  it('header includes seq, timestamp, label, type, source', () => {
    const out = renderThreadAsSystemText([
      makeTurn({
        seq: 7,
        nodeLabel: 'X',
        nodeType: 'form',
        source: 'presentation_user',
        timestamp: '2026-01-01T00:00:00.000Z',
      }),
    ]);
    expect(out).toMatch(/#7/);
    expect(out).toMatch(/2026-01-01T00:00:00.000Z/);
    expect(out).toMatch(/X \(form\)/);
    expect(out).toMatch(/presentation_user/);
  });

  it('renders empty body line when text is empty', () => {
    const out = renderThreadAsSystemText([
      makeTurn({ seq: 0, text: '' }),
      makeTurn({ seq: 1, text: 'hello' }),
    ]);
    expect(out).toContain('hello');
  });
});

describe('cloneThread (Background isolation §3.2)', () => {
  function makeThread(turnCount = 2): ConversationThread {
    const t = createEmptyConversationThread();
    for (let i = 0; i < turnCount; i++) {
      t.turns.push(makeTurn({ seq: i, text: `t${i}` }));
      t.nextSeq = i + 1;
      t.totalChars += 2;
    }
    return t;
  }

  it('produces a new wrapper object', () => {
    const original = makeThread();
    const clone = cloneThread(original);
    expect(clone).not.toBe(original);
  });

  it('produces a new turns array (push to clone leaves original unchanged)', () => {
    const original = makeThread();
    const clone = cloneThread(original);
    expect(clone.turns).not.toBe(original.turns);
    // Test scenario: assert turns array is a new wrapper — push only via cast
    // since runtime ConversationTurn[] but type is readonly. The runtime mutation
    // is the assertion target.
    (clone.turns as ConversationTurn[]).push(
      makeTurn({ seq: 999, text: 'leaked' }),
    );
    expect(original.turns).toHaveLength(2);
    expect(original.turns.find((t) => t.text === 'leaked')).toBeUndefined();
  });

  it('shares ConversationTurn objects (turns are immutable post-push, deeper clone unnecessary)', () => {
    const original = makeThread();
    const clone = cloneThread(original);
    expect(clone.turns[0]).toBe(original.turns[0]);
  });

  it('preserves totalChars and id', () => {
    const original = makeThread(3);
    const clone = cloneThread(original);
    expect(clone.id).toBe(original.id);
    expect(clone.nextSeq).toBe(original.nextSeq);
    expect(clone.totalChars).toBe(original.totalChars);
  });
});

describe('redactThreadForPublic (EIA egress secret masking §R17)', () => {
  function makeThread(turns: ConversationTurn[]): ConversationThread {
    return {
      id: 'default',
      nextSeq: turns.length,
      turns,
      totalChars: turns.reduce((n, t) => n + t.text.length, 0),
    };
  }

  it('masks Bearer tokens in turn text', () => {
    const thread = makeThread([
      makeTurn({
        source: 'ai_tool',
        text: 'called API with Authorization: Bearer sk-live-abc123DEF.tok',
      }),
    ]);
    const out = redactThreadForPublic(thread);
    expect(out.turns[0].text).not.toContain('sk-live-abc123DEF');
    expect(out.turns[0].text).toContain('***');
  });

  it('masks secret-keyword assignments (api_key / password / secret)', () => {
    const thread = makeThread([
      makeTurn({ text: 'api_key=AKIAIOSFODNN7EXAMPLE and password: hunter2' }),
    ]);
    const out = redactThreadForPublic(thread);
    expect(out.turns[0].text).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(out.turns[0].text).not.toContain('hunter2');
  });

  it('masks toolCalls[].arguments JSON-safely (secret masked, JSON still valid)', () => {
    // A raw JSON string must be parsed → deep-redacted → re-serialized so the
    // secret is masked WITHOUT corrupting the JSON (`{"api_key":"x"}` must not
    // become `{***}`, which fails JSON.parse).
    const argsJson =
      '{"url":"https://x","headers":{"Authorization":"Bearer sk-live-TOOLARG-77"}}';
    const thread = makeThread([
      makeTurn({
        source: 'ai_assistant',
        text: 'calling tool',
        toolCalls: [{ id: 'tc1', name: 'http_request', arguments: argsJson }],
      }),
    ]);
    const out = redactThreadForPublic(thread);
    const masked = out.turns[0].toolCalls![0].arguments;
    expect(masked).not.toContain('sk-live-TOOLARG-77');
    // Still valid JSON, and the non-secret structure/keys survive.
    const parsed = JSON.parse(masked) as {
      url: string;
      headers: { Authorization: string };
    };
    expect(parsed.url).toBe('https://x');
    expect(parsed.headers.Authorization).toContain('***');
  });

  /**
   * 대화 스레드는 사용자 데이터라 공용 기준만 건다. 자격 증명 없는 DB 연결 문자열과 « at » 이 든
   * 문장은 그대로다. 오류 표면(종결 `error` 등)만 연결 문자열을 가린다(NERV Task `CLE-T-MEA38B`,
   * 2026-11-28 사용자 결정 Q9 B). 이 테스트가 RED 면 공용 기준이 넓어진 것이다.
   */
  it('[음의 테스트] 자격 증명 없는 연결 문자열 · « at » 문장은 text · data 에서 그대로다', () => {
    const text =
      'DB 는 postgres://db.internal:5432/prod 이고 at noon (KST) 에 점검해요';
    const data = { dsn: 'redis://cache.internal:6379/0' };
    const thread = makeThread([makeTurn({ text, data })]);
    const out = redactThreadForPublic(thread);
    expect(out.turns[0].text).toBe(text);
    expect(out.turns[0].data).toEqual(data);
  });

  it('deep-masks secrets in structured turn.data (string leaves)', () => {
    const data = { nested: { note: 'key is api_key=AKIAIOSFODNN7EXAMPLE' } };
    const thread = makeThread([makeTurn({ text: 'hi', data })]);
    const out = redactThreadForPublic(thread);
    const outData = out.turns[0].data as { nested: { note: string } };
    expect(outData.nested.note).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(outData.nested.note).toContain('***');
  });

  it('deep-masks secrets in presentations[].payload', () => {
    const thread = makeThread([
      makeTurn({
        source: 'ai_assistant',
        text: 'render',
        presentations: [
          {
            type: 'table',
            toolCallId: 't1',
            renderedAt: 'r',
            payload: { rows: [['token', 'Bearer sk-live-PRES-9']] },
          },
        ],
      }),
    ]);
    const out = redactThreadForPublic(thread);
    expect(JSON.stringify(out.turns[0].presentations)).not.toContain(
      'sk-live-PRES-9',
    );
    expect(JSON.stringify(out.turns[0].presentations)).toContain('***');
  });

  it('masks secret-shaped tokens in runningSummary', () => {
    const thread: ConversationThread = {
      ...makeThread([makeTurn({ text: 'hi' })]),
      runningSummary: 'user shared client_secret=super-secret-value earlier',
    };
    const out = redactThreadForPublic(thread);
    expect(out.runningSummary).not.toContain('super-secret-value');
    expect(out.runningSummary).toContain('***');
  });

  it('returns clean turns by reference (no re-allocation when nothing to mask)', () => {
    const thread = makeThread([
      makeTurn({ seq: 0, text: 'hello there' }),
      makeTurn({ seq: 1, source: 'ai_assistant', text: '반갑습니다' }),
    ]);
    const out = redactThreadForPublic(thread);
    // Wrapper + turns array are fresh (safe to hand outside the boundary)...
    expect(out).not.toBe(thread);
    expect(out.turns).not.toBe(thread.turns);
    // ...but unchanged turn objects are shared (mirrors applyCap copy strategy).
    expect(out.turns[0]).toBe(thread.turns[0]);
    expect(out.turns[1]).toBe(thread.turns[1]);
  });

  it('preserves turn reference when structured fields are present but hold no secret', () => {
    // Copy-on-change must hold even when data/toolCalls/presentations exist —
    // a naive "always re-allocate if field present" would break identity.
    const turn = makeTurn({
      seq: 0,
      source: 'ai_assistant',
      text: 'clean reply',
      data: { choice: 'yes', count: 3 },
      toolCalls: [{ id: 't', name: 'kb', arguments: '{"q":"hours"}' }],
      presentations: [
        {
          type: 'table',
          toolCallId: 't',
          renderedAt: 'r',
          payload: { rows: [['a', 'b']] },
        },
      ],
    });
    const out = redactThreadForPublic(makeThread([turn]));
    expect(out.turns[0]).toBe(turn);
  });

  it('does not mutate the input thread or its turns', () => {
    const turn = makeTurn({
      text: 'Authorization: Bearer secrettoken0987654321',
    });
    const thread = makeThread([turn]);
    redactThreadForPublic(thread);
    expect(thread.turns[0].text).toBe(
      'Authorization: Bearer secrettoken0987654321',
    );
    expect(thread.turns[0]).toBe(turn);
  });

  it('preserves non-text metadata (seq, nodeId, source, timestamp)', () => {
    const thread = makeThread([
      makeTurn({
        seq: 7,
        nodeId: 'node-x',
        source: 'ai_tool',
        text: 'token=Bearer abcdefghijklmnop',
        timestamp: '2026-07-09T00:00:00.000Z',
      }),
    ]);
    const out = redactThreadForPublic(thread);
    expect(out.turns[0]).toMatchObject({
      seq: 7,
      nodeId: 'node-x',
      source: 'ai_tool',
      timestamp: '2026-07-09T00:00:00.000Z',
    });
    expect(out.nextSeq).toBe(thread.nextSeq);
    expect(out.id).toBe(thread.id);
  });
});

describe('omitToolTurnsForExternal', () => {
  const presentations = [
    { type: 'table', config: { columns: [] } },
  ] as unknown as ConversationTurn['presentations'];
  const makeThread = (): ConversationThread => ({
    id: 'default',
    nextSeq: 4,
    totalChars: 20,
    turns: [
      makeTurn({ seq: 0, source: 'ai_user', text: '질문' }),
      makeTurn({
        seq: 1,
        source: 'ai_assistant',
        text: '찾아볼게요',
        toolCalls: [{ id: 't1', name: 'kb_search', arguments: '{"q":"x"}' }],
      }),
      makeTurn({
        seq: 2,
        source: 'ai_tool',
        text: '도구 결과',
        toolCallId: 't1',
      }),
      makeTurn({
        seq: 3,
        source: 'ai_assistant',
        text: '답변',
        presentations,
      }),
    ],
  });

  it('도구 항목과 남은 항목의 toolCalls 만 빼고 문장 · presentations · seq 는 남긴다', () => {
    const out = omitToolTurnsForExternal(makeThread());

    expect(out.turns).toEqual([
      makeTurn({ seq: 0, source: 'ai_user', text: '질문' }),
      makeTurn({ seq: 1, source: 'ai_assistant', text: '찾아볼게요' }),
      makeTurn({ seq: 3, source: 'ai_assistant', text: '답변', presentations }),
    ]);
    expect(out.turns[1]).not.toHaveProperty('toolCalls');
    expect(out.nextSeq).toBe(4);
  });

  it('입력은 바꾸지 않는다', () => {
    const thread = makeThread();
    omitToolTurnsForExternal(thread);
    expect(thread).toEqual(makeThread());
  });

  it('뺄 것이 없으면 입력을 그대로 돌려준다', () => {
    const thread = createEmptyConversationThread();
    expect(omitToolTurnsForExternal(thread)).toBe(thread);
  });

  it('편집기와 함께 쓰는 redactThreadForPublic 은 도구 항목을 남긴다', () => {
    const out = redactThreadForPublic(makeThread());
    expect(out.turns).toHaveLength(4);
    expect(out.turns[1].toolCalls).toHaveLength(1);
  });
});

describe('applyCap', () => {
  function makeBulkTurns(n: number): ConversationTurn[] {
    return Array.from({ length: n }, (_, i) =>
      makeTurn({ seq: i, text: `t${i}` }),
    );
  }

  it('passes through under all caps', () => {
    const turns = makeBulkTurns(5);
    const result = applyCap(turns);
    expect(result.turns).toHaveLength(5);
    expect(result.droppedCount).toBe(0);
  });

  it('drops oldest turns when count exceeds MAX_INJECTED_TURNS', () => {
    const turns = makeBulkTurns(MAX_INJECTED_TURNS + 5);
    const result = applyCap(turns);
    expect(result.turns).toHaveLength(MAX_INJECTED_TURNS);
    expect(result.droppedCount).toBe(5);
    // oldest 5 are dropped — first kept turn should be seq 5
    expect(result.turns[0].seq).toBe(5);
  });

  it('truncates per-turn text exceeding MAX_TURN_TEXT_CHARS', () => {
    const turns = [makeTurn({ text: 'x'.repeat(MAX_TURN_TEXT_CHARS + 100) })];
    const result = applyCap(turns);
    expect(result.turns[0].text.length).toBeLessThanOrEqual(
      MAX_TURN_TEXT_CHARS + 3,
    );
    expect(result.turns[0].text.endsWith('...')).toBe(true);
  });

  it('respects MAX_INJECTED_CHARS as final safety net', () => {
    // 100 turns, each with 4000 char text → 400_000 chars, exceeds 200_000 cap
    const turns = Array.from({ length: 100 }, (_, i) =>
      makeTurn({ seq: i, text: 'x'.repeat(MAX_TURN_TEXT_CHARS) }),
    );
    const result = applyCap(turns);
    expect(result.totalChars).toBeLessThanOrEqual(MAX_INJECTED_CHARS);
    expect(result.droppedCount).toBeGreaterThan(0);
  });

  it('reports totalChars after all caps applied', () => {
    const turns = [
      makeTurn({ text: 'hi' }),
      makeTurn({ seq: 1, text: 'world' }),
    ];
    const result = applyCap(turns);
    expect(result.totalChars).toBe(7);
  });

  it('does not mutate input array', () => {
    const input = makeBulkTurns(3);
    const copy = [...input];
    applyCap(input);
    expect(input).toEqual(copy);
  });
});
