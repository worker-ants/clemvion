/**
 * SlackMessage renderer 단위 테스트 — EIA event → ChannelMessage[] (Phase 3).
 */
import { escapeSlackMrkdwn, renderSlackEvent } from './slack-message.renderer';
import type { ChatChannelConfig, EiaEvent } from '../../types';
import { distinct } from '../__test-utils__/distinct-text';

const CONFIG: ChatChannelConfig = {
  provider: 'slack',
  botTokenRef: 'r',
  languageHints: {
    executionCompleted: '완료!',
    executionCancelled: '취소됨',
  },
};

const BASE: Omit<
  Extract<EiaEvent, { type: 'execution.ai_message' }>,
  'message' | 'turnCount'
> = {
  type: 'execution.ai_message',
  executionId: 'e1',
  triggerId: 't1',
  workflowId: 'w1',
  seq: 1,
  timestamp: '2026-05-24T00:00:00Z',
};

describe('escapeSlackMrkdwn', () => {
  it('<, >, & 만 escape', () => {
    expect(escapeSlackMrkdwn('a & b < c > d')).toBe('a &amp; b &lt; c &gt; d');
  });
  it('일반 markdown chars 는 그대로', () => {
    expect(escapeSlackMrkdwn('*bold* _italic_ `code`')).toBe(
      '*bold* _italic_ `code`',
    );
  });
});

describe('renderSlackEvent — basic event types', () => {
  it('ai_message → text', () => {
    const msgs = renderSlackEvent(
      { ...BASE, message: 'hello', turnCount: 1 },
      CONFIG,
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0].body).toEqual({ kind: 'text', text: 'hello' });
  });

  it('completed → languageHints text', () => {
    const msgs = renderSlackEvent(
      {
        type: 'execution.completed',
        status: 'completed',
        executionId: 'e',
        triggerId: 't',
        workflowId: 'w',
        seq: 1,
        timestamp: '2026-05-24T00:00:00Z',
      },
      CONFIG,
    );
    expect(msgs[0].body).toEqual({ kind: 'text', text: '완료!' });
  });

  it('failed → 사용자 안전 안내 (CCH-ERR-03: 민감정보 미노출)', () => {
    const msgs = renderSlackEvent(
      {
        type: 'execution.failed',
        status: 'failed',
        executionId: 'exec-secret',
        triggerId: 'trig-1',
        workflowId: 'wf-secret',
        seq: 1,
        timestamp: '2026-05-24T00:00:00Z',
        error: {
          code: 'HTTP_TRANSPORT_FAILED',
          message: 'ENOTFOUND api.internal.example.com',
          nodeId: 'node-secret',
        },
      },
      CONFIG,
    );
    expect(msgs[0].body).toMatchObject({ kind: 'text' });
    const text = (msgs[0].body as { text: string }).text;
    // generic 안내 — 분류 helper 가 HTTP_TRANSPORT_FAILED → executionFailedThirdParty
    expect(text.length).toBeGreaterThan(0);
    // 민감정보 strip 검증
    expect(text).not.toContain('ENOTFOUND');
    expect(text).not.toContain('api.internal');
    expect(text).not.toContain('HTTP_TRANSPORT_FAILED');
    expect(text).not.toContain('exec-secret');
    expect(text).not.toContain('node-secret');
    expect(text).not.toContain('wf-secret');
  });

  it('failed (HTTP_4XX with statusCode) → {statusCode} placeholder 치환 (KO default)', () => {
    const msgs = renderSlackEvent(
      {
        type: 'execution.failed',
        status: 'failed',
        executionId: 'e',
        triggerId: 't',
        workflowId: 'w',
        seq: 1,
        timestamp: '2026-05-24T00:00:00Z',
        error: {
          code: 'HTTP_4XX',
          message: 'should-not-leak',
          details: { statusCode: 404, url: 'https://internal' },
        },
      },
      CONFIG,
    );
    const text = (msgs[0].body as { text: string }).text;
    expect(text).toContain('404');
    expect(text).not.toContain('should-not-leak');
    expect(text).not.toContain('https://internal');
  });

  it('failed (HTTP_5XX with languageLocale=en) → EN default', () => {
    const msgs = renderSlackEvent(
      {
        type: 'execution.failed',
        status: 'failed',
        executionId: 'e',
        triggerId: 't',
        workflowId: 'w',
        seq: 1,
        timestamp: '2026-05-24T00:00:00Z',
        error: {
          code: 'HTTP_5XX',
          message: 'should-not-leak',
          details: { statusCode: 502 },
        },
      },
      { ...CONFIG, languageLocale: 'en' },
    );
    const text = (msgs[0].body as { text: string }).text;
    expect(text).toContain('502');
    expect(text.toLowerCase()).toContain('try again');
  });

  it('failed (user override) → languageHints[key] 우선', () => {
    const msgs = renderSlackEvent(
      {
        type: 'execution.failed',
        status: 'failed',
        executionId: 'e',
        triggerId: 't',
        workflowId: 'w',
        seq: 1,
        timestamp: '2026-05-24T00:00:00Z',
        error: { code: 'HTTP_5XX', message: 'x', details: { statusCode: 503 } },
      },
      {
        ...CONFIG,
        languageHints: {
          executionFailedThirdParty5xx: '커스텀 안내 ({statusCode})',
        },
      },
    );
    const text = (msgs[0].body as { text: string }).text;
    expect(text).toBe('커스텀 안내 (503)');
  });

  it('cancelled → languageHints text', () => {
    const msgs = renderSlackEvent(
      {
        type: 'execution.cancelled',
        status: 'cancelled',
        executionId: 'e',
        triggerId: 't',
        workflowId: 'w',
        seq: 1,
        timestamp: '2026-05-24T00:00:00Z',
        result: {},
      },
      CONFIG,
    );
    expect(msgs[0].body).toEqual({ kind: 'text', text: '취소됨' });
  });
});

// NERV Task CLE-T-ZEWGJP — 3500자 안에서 줄바꿈 → 공백 → 고정 길이 순으로 자를 자리를 고른다(REQ-SLACK-018).
describe('renderSlackEvent — chunking (3500자)', () => {
  const LIMIT = 3500;
  const SUFFIX = '\n_(continued…)_';

  /** 자리마다 글자가 다르고 공백 · escape 대상이 없는 문자열. */

  function bodiesOf(message: string): string[] {
    const msgs = renderSlackEvent({ ...BASE, message, turnCount: 1 }, CONFIG);
    const texts = msgs.map((m) => (m.body as { text: string }).text);
    for (let i = 0; i < msgs.length - 1; i += 1) {
      expect(texts[i].endsWith(SUFFIX)).toBe(true);
      expect((msgs[i].body as { chunked: boolean }).chunked).toBe(true);
    }
    expect(texts[texts.length - 1].endsWith(SUFFIX)).toBe(false);
    const bodies = texts.map((t, i) =>
      i < texts.length - 1 ? t.slice(0, -SUFFIX.length) : t,
    );
    for (const b of bodies) expect(b.length).toBeLessThanOrEqual(LIMIT);
    return bodies;
  }

  it('3500자 이하 → 1 chunk', () => {
    const text = distinct(3500);
    const msgs = renderSlackEvent(
      { ...BASE, message: text, turnCount: 1 },
      CONFIG,
    );
    expect(msgs).toHaveLength(1);
    expect((msgs[0].body as { text: string }).text).toBe(text);
  });

  it('경계 없는 7001자 → 3500자씩 고정 길이로 나누고 이으면 원문', () => {
    const text = distinct(7001, 5);
    const bodies = bodiesOf(text);
    expect(bodies.map((b) => b.length)).toEqual([3500, 3500, 1]);
    expect(bodies.join('')).toBe(text);
  });

  it('3500자 안의 마지막 줄바꿈 바로 뒤에서 자른다', () => {
    const first = `${distinct(2000)}\n${distinct(1000, 1)} ${distinct(300, 2)}`;
    const text = `${first}\n${distinct(2000, 3)}`;
    const bodies = bodiesOf(text);
    expect(bodies[0]).toBe(`${first}\n`);
    expect(bodies.join('')).toBe(text);
  });

  it('줄바꿈이 없으면 3500자 안의 마지막 공백 바로 뒤에서 자른다', () => {
    const text = `${distinct(2000)} ${distinct(1400, 1)} ${distinct(900, 2)}`;
    const bodies = bodiesOf(text);
    expect(bodies[0]).toBe(`${distinct(2000)} ${distinct(1400, 1)} `);
    expect(bodies.join('')).toBe(text);
  });

  it('경계에서 자르면 조각이 1750자보다 짧아질 때 고정 길이로 자른다', () => {
    const text = `${distinct(1000)} ${distinct(5000, 1)}`;
    const bodies = bodiesOf(text);
    expect(bodies[0]).toHaveLength(LIMIT);
    expect(bodies.join('')).toBe(text);
  });

  it('줄바꿈 경계 앞뒤에 escape 엔티티가 있어도 escape 결과를 그대로 잇는다', () => {
    const raw = `${distinct(3000)}<&>\n${distinct(2000, 1)}`;
    const bodies = bodiesOf(raw);
    expect(bodies[0]).toBe(`${distinct(3000)}&lt;&amp;&gt;\n`);
    expect(bodies.join('')).toBe(escapeSlackMrkdwn(raw));
  });

  it('공백 경계가 엔티티 바로 뒤면 엔티티를 앞 조각에 온전히 남긴다', () => {
    const raw = `${distinct(3000)}& ${distinct(1000, 1)}`;
    const bodies = bodiesOf(raw);
    expect(bodies[0]).toBe(`${distinct(3000)}&amp; `);
    expect(bodies.join('')).toBe(escapeSlackMrkdwn(raw));
  });

  it('조각이 엔티티로 시작해도 그 엔티티 앞으로 되돌아가지 않는다', () => {
    const raw = `${distinct(3500)}&${distinct(4000, 1)}`;
    const bodies = bodiesOf(raw);
    expect(bodies.map((b) => b.length)).toEqual([3500, 3500, 505]);
    expect(bodies[1].startsWith('&amp;')).toBe(true);
    expect(bodies.join('')).toBe(escapeSlackMrkdwn(raw));
  });
});

describe('renderSlackEvent — buttons (CCH-MP-02)', () => {
  it('waiting_for_input(buttons) → buttons body', () => {
    const msgs = renderSlackEvent(
      {
        type: 'execution.waiting_for_input',
        executionId: 'e',
        triggerId: 't',
        workflowId: 'w',
        seq: 1,
        timestamp: '2026-05-24T00:00:00Z',
        node: { id: 'n', type: 'button', interactionType: 'buttons' },
        interaction: {},
        context: {
          buttonConfig: {
            prompt: '선택?',
            buttons: [
              { id: 'b1', label: 'OK', style: 'primary' },
              { id: 'b2', label: 'Cancel', style: 'danger' },
            ],
          },
        },
      },
      CONFIG,
    );
    expect(msgs[0].body).toMatchObject({
      kind: 'buttons',
      text: '선택?',
      buttons: [
        { id: 'b1', label: 'OK', style: 'primary' },
        { id: 'b2', label: 'Cancel', style: 'danger' },
      ],
    });
  });

  it('buttons 없으면 빈 배열', () => {
    const msgs = renderSlackEvent(
      {
        type: 'execution.waiting_for_input',
        executionId: 'e',
        triggerId: 't',
        workflowId: 'w',
        seq: 1,
        timestamp: '2026-05-24T00:00:00Z',
        node: { id: 'n', type: 'button', interactionType: 'buttons' },
        interaction: {},
        context: { buttonConfig: { buttons: [] } },
      },
      CONFIG,
    );
    expect(msgs).toEqual([]);
  });

  it('chart nodeOutput → text fallback 메시지 + buttons message (2건)', () => {
    const msgs = renderSlackEvent(
      {
        type: 'execution.waiting_for_input',
        executionId: 'e',
        triggerId: 't',
        workflowId: 'w',
        seq: 1,
        timestamp: '2026-05-24T00:00:00Z',
        node: { id: 'n', type: 'button', interactionType: 'buttons' },
        interaction: {},
        context: {
          buttonConfig: {
            buttons: [{ id: 'b1', label: 'OK' }],
            nodeOutput: {
              nodeType: 'chart',
              payload: {
                title: 'Q1',
                labels: ['Jan', 'Feb'],
                series: [10, 20],
              },
            },
          },
        },
      },
      CONFIG,
    );
    expect(msgs).toHaveLength(2);
    expect(msgs[0].body.kind).toBe('text');
    expect((msgs[0].body as { text: string }).text).toContain('Q1');
    expect(msgs[1].body.kind).toBe('buttons');
  });
});

function formEvent(
  fields: Array<Record<string, unknown>>,
): Extract<EiaEvent, { type: 'execution.waiting_for_input' }> {
  return {
    type: 'execution.waiting_for_input',
    executionId: 'e',
    triggerId: 't',
    workflowId: 'w',
    seq: 1,
    timestamp: '2026-05-24T00:00:00Z',
    node: { id: 'n', type: 'form', interactionType: 'form' },
    interaction: {},
    context: { formConfig: { fields } },
  };
}

describe('renderSlackEvent — form 다단계 (CCH-MP-03)', () => {
  it('multi_step opt-out → 첫 필드 form_prompt + hint', () => {
    const msgs = renderSlackEvent(
      formEvent([
        { name: 'email', label: 'Email', type: 'email', required: true },
        { name: 'age', label: 'Age', type: 'number' },
      ]),
      { ...CONFIG, uiMapping: { formMode: 'multi_step' } },
    );
    expect(msgs[0].body).toMatchObject({
      kind: 'form_prompt',
      fieldName: 'email',
      hint: 'email',
    });
    expect((msgs[0].body as { label: string }).label).toContain('Email *');
  });
});

describe('renderSlackEvent — form §4.1 native modal 게이팅', () => {
  it('≤5 non-file fields + formMode auto → form_modal (openLabel)', () => {
    const msgs = renderSlackEvent(
      formEvent([
        { name: 'email', label: 'Email', type: 'email', required: true },
        { name: 'age', label: 'Age', type: 'number' },
      ]),
      CONFIG,
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0].body).toMatchObject({
      kind: 'form_modal',
      openLabel: '양식 작성하기',
    });
    expect((msgs[0].body as { formConfig: unknown }).formConfig).toBeDefined();
  });

  it('file 필드 포함 → form_prompt (multi-step, Slack file 비수용)', () => {
    const msgs = renderSlackEvent(
      formEvent([
        { name: 'email', label: 'Email', type: 'email' },
        { name: 'doc', label: 'Doc', type: 'file' },
      ]),
      CONFIG,
    );
    expect(msgs[0].body).toMatchObject({ kind: 'form_prompt' });
  });

  it('6 fields → form_prompt (modal max 5 초과)', () => {
    const fields = Array.from({ length: 6 }, (_, i) => ({
      name: `f${i}`,
      label: `F${i}`,
      type: 'text',
    }));
    const msgs = renderSlackEvent(formEvent(fields), CONFIG);
    expect(msgs[0].body).toMatchObject({ kind: 'form_prompt' });
  });

  it('formMode=multi_step → form_prompt (opt-out)', () => {
    const msgs = renderSlackEvent(
      formEvent([{ name: 'email', label: 'Email', type: 'email' }]),
      { ...CONFIG, uiMapping: { formMode: 'multi_step' } },
    );
    expect(msgs[0].body).toMatchObject({ kind: 'form_prompt' });
  });
});

describe('renderSlackEvent — ai_conversation / ai_form_render (R-CCA-6)', () => {
  // chat channel 에서 ai_conversation / ai_form_render waiting 은 silent (빈 array) —
  // ai_message event 가 응답 본문 단독 발송 책임. 중복 발송 회귀 fix (R-CCA-6, 2026-05-25).
  it('ai_conversation → silent (빈 array) — conversationConfig.message 가 ai_message 와 중복이라 발송 안 함', () => {
    const msgs = renderSlackEvent(
      {
        type: 'execution.waiting_for_input',
        executionId: 'e',
        triggerId: 't',
        workflowId: 'w',
        seq: 1,
        timestamp: '2026-05-24T00:00:00Z',
        node: { id: 'n', type: 'ai', interactionType: 'ai_conversation' },
        interaction: {},
        context: { conversationConfig: { message: 'hi' } },
      },
      CONFIG,
    );
    expect(msgs).toEqual([]);
  });

  it('ai_form_render → silent (빈 array, ai_conversation 과 동일 정책)', () => {
    const msgs = renderSlackEvent(
      {
        type: 'execution.waiting_for_input',
        executionId: 'e',
        triggerId: 't',
        workflowId: 'w',
        seq: 1,
        timestamp: '2026-05-24T00:00:00Z',
        node: { id: 'n', type: 'ai', interactionType: 'ai_form_render' },
        interaction: {},
        context: { conversationConfig: { message: '폼 작성' } },
      },
      CONFIG,
    );
    expect(msgs).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 2026-05-25 — CCH-MP-06 / CCH-MP-01 보강 (회귀 ①+② 해소).
// SoT: spec/conventions/chat-channel-adapter.md §3 / §1.3 / §R-CCA-7.
// ---------------------------------------------------------------------------
describe('renderSlackEvent — execution.node.completed (CCH-MP-06)', () => {
  const BASE_NODE = {
    executionId: 'e1',
    triggerId: 't1',
    workflowId: 'w1',
    seq: 1,
    timestamp: '2026-05-25T07:00:00.000Z',
  };

  it('template + output.rendered → text 1건', () => {
    const msgs = renderSlackEvent(
      {
        ...BASE_NODE,
        type: 'execution.node.completed',
        node: { id: 'tpl-1', type: 'template' },
        output: { rendered: '카페24와 날씨에 대한 문의가 가능해요.' },
      },
      CONFIG,
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0].body.kind).toBe('text');
    if (msgs[0].body.kind === 'text') {
      expect(msgs[0].body.text).toContain('카페24');
    }
  });

  it('template + 빈 rendered → 빈 array (guard)', () => {
    const msgs = renderSlackEvent(
      {
        ...BASE_NODE,
        type: 'execution.node.completed',
        node: { id: 'tpl-1', type: 'template' },
        output: { rendered: '' },
      },
      CONFIG,
    );
    expect(msgs).toHaveLength(0);
  });

  it('carousel → mrkdwn fallback text 발화', () => {
    const msgs = renderSlackEvent(
      {
        ...BASE_NODE,
        type: 'execution.node.completed',
        node: { id: 'car-1', type: 'carousel' },
        output: { payload: { items: [{ title: 'Card A' }] } },
      },
      CONFIG,
    );
    expect(msgs.length).toBeGreaterThan(0);
  });
});

describe('renderSlackEvent — execution.ai_message presentations[] (CCH-MP-01 보강)', () => {
  it('text + presentations 4종 → sequential 추가 발송', () => {
    const msgs = renderSlackEvent(
      {
        ...BASE,
        message: 'AI 응답',
        turnCount: 1,
        presentations: [
          {
            type: 'template',
            toolCallId: 't1',
            renderedAt: '2026-05-25T07:00:00.000Z',
            payload: { rendered: '템플릿 결과' },
          },
        ],
      },
      CONFIG,
    );
    expect(msgs.length).toBeGreaterThan(1);
    const allTexts = msgs
      .map((m) => (m.body.kind === 'text' ? m.body.text : ''))
      .join('\n');
    expect(allTexts).toContain('AI 응답');
    expect(allTexts).toContain('템플릿 결과');
  });

  it('presentations 미정의 → text 1건만 (기존 동작)', () => {
    const msgs = renderSlackEvent(
      { ...BASE, message: 'plain', turnCount: 1 },
      CONFIG,
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0].body.kind).toBe('text');
  });

  it('render_form (type === form) → v1 임시 fallback text 발화 (회귀 ④ fix, 2026-05-25)', () => {
    // 직전 정책 (skip) 은 사용자에게 메시지 안 보이는 회귀.
    // SoT: spec/conventions/chat-channel-adapter.md §3 (2026-05-25 갱신).
    const msgs = renderSlackEvent(
      {
        ...BASE,
        message: 'with form',
        turnCount: 1,
        presentations: [
          {
            type: 'form',
            toolCallId: 't1',
            renderedAt: '2026-05-25T07:00:00.000Z',
            payload: {
              fields: [
                { name: 'name', label: '이름', type: 'text', required: true },
              ],
            },
          },
        ],
      },
      CONFIG,
    );
    expect(msgs.length).toBeGreaterThan(1);
    const all = msgs
      .map((m) => (m.body.kind === 'text' ? m.body.text : ''))
      .join('\n');
    expect(all).toContain('with form');
    expect(all).toContain('이름');
  });
});

// ---------------------------------------------------------------------------
// 2026-05-25 — 회귀 ⑤ (Slack): handler structured return shape 처리.
// ---------------------------------------------------------------------------
describe('renderSlackEvent — execution.node.completed structured return shape (회귀 ⑤)', () => {
  const BASE_NODE = {
    executionId: 'e1',
    triggerId: 't1',
    workflowId: 'w1',
    seq: 1,
    timestamp: '2026-05-25T07:00:00.000Z',
  };

  it('template — nodeOutput.output.rendered 추출', () => {
    const msgs = renderSlackEvent(
      {
        ...BASE_NODE,
        type: 'execution.node.completed',
        node: { id: 'tpl-1', type: 'template' },
        output: {
          config: { template: '본문 raw' },
          output: { rendered: '카페24와 날씨에 대한 문의가 가능해요.' },
        },
      },
      CONFIG,
    );
    expect(msgs).toHaveLength(1);
    if (msgs[0].body.kind === 'text') {
      expect(msgs[0].body.text).toContain('카페24');
    }
  });

  it('carousel — config.items (static mode) 추출', () => {
    const msgs = renderSlackEvent(
      {
        ...BASE_NODE,
        type: 'execution.node.completed',
        node: { id: 'car-1', type: 'carousel' },
        output: {
          config: { items: [{ title: '카드 X' }] },
          output: {},
        },
      },
      CONFIG,
    );
    const all = msgs
      .map((m) => (m.body.kind === 'text' ? m.body.text : ''))
      .join('\n');
    expect(all.length).toBeGreaterThan(0);
  });
});

// 근거: NERV Task `CLE-T-FQTQ7K`(2026-11-14 사람 결정). Template 본문과 AI 응답은 `{{ }}` 로 들어온 사용자 입력을
// 담을 수 있다. `<!channel>` · `<!here>` · `<@U…>` 가 채널 전체 · 사용자 알림을 울리지 않게 `<` `>` `&` 를 escape
// 해서 보낸다(REQ-SLACK-018). 작성자가 일부러 넣은 멘션과 `<url|라벨>` 링크도 글자로 보인다.
describe('renderSlackEvent — 멘션 무력화 (CLE-T-FQTQ7K)', () => {
  const RAW = '<!channel> 공지 <!here> <@U123> & <https://ex.com|링크>';
  const ESCAPED =
    '&lt;!channel&gt; 공지 &lt;!here&gt; &lt;@U123&gt; &amp; &lt;https://ex.com|링크&gt;';
  const textsOf = (msgs: ReturnType<typeof renderSlackEvent>) =>
    msgs.map((m) => (m.body.kind === 'text' ? m.body.text : null));

  it('ai_message 본문을 escape 한다', () => {
    const msgs = renderSlackEvent(
      { ...BASE, message: RAW, turnCount: 1 },
      CONFIG,
    );
    expect(textsOf(msgs)).toEqual([ESCAPED]);
  });

  it('표시 전용 Template(execution.node.completed) 본문을 escape 한다', () => {
    const msgs = renderSlackEvent(
      {
        type: 'execution.node.completed',
        executionId: 'e1',
        triggerId: 't1',
        workflowId: 'w1',
        seq: 1,
        timestamp: '2026-11-14T00:00:00.000Z',
        node: { id: 'tpl-1', type: 'template' },
        output: { output: { rendered: RAW } },
      },
      CONFIG,
    );
    expect(textsOf(msgs)).toEqual([ESCAPED]);
  });

  it('AI presentations 의 Template 본문을 escape 한다', () => {
    const msgs = renderSlackEvent(
      {
        ...BASE,
        message: '안내',
        turnCount: 1,
        presentations: [
          {
            type: 'template',
            toolCallId: 'tc1',
            renderedAt: '2026-11-14T00:00:00.000Z',
            payload: { rendered: RAW },
          },
        ],
      },
      CONFIG,
    );
    expect(textsOf(msgs)).toEqual(['안내', ESCAPED]);
  });

  it('서식 문자(`*` `_` `~` 백틱)와 맨 URL 은 그대로 둔다', () => {
    const text = '*굵게* _기울임_ ~취소~ `코드` https://ex.com/a?b=1';
    const msgs = renderSlackEvent(
      { ...BASE, message: text, turnCount: 1 },
      CONFIG,
    );
    expect(textsOf(msgs)).toEqual([text]);
  });

  // NERV Task CLE-T-VE7QVM — 엔티티 3종 × 경계 오프셋. 엔티티가 3500자 경계에 걸치는 모든 자리와
  // 경계 바로 앞 · 뒤에 놓이는 자리를 함께 본다.
  describe.each([
    ['&', '&amp;'],
    ['<', '&lt;'],
    ['>', '&gt;'],
  ])('엔티티 %s → %s', (raw, entity) => {
    const LIMIT = 3500;
    const SUFFIX = '\n_(continued…)_';
    const offsets = Array.from(
      { length: entity.length + 2 },
      (_, i) => LIMIT - entity.length + i - 1,
    );
    it.each(offsets)(
      '엔티티가 escape 결과의 %i 번째 글자에서 시작하면 가운데를 자르지 않는다',
      (offset) => {
        const message = `${'a'.repeat(offset)}${raw}${'b'.repeat(LIMIT)}`;
        const escaped = escapeSlackMrkdwn(message);
        const texts = textsOf(
          renderSlackEvent({ ...BASE, message, turnCount: 1 }, CONFIG),
        ) as string[];
        expect(texts.length).toBeGreaterThan(1);
        const bodies = texts.map((t, i) =>
          i < texts.length - 1 ? t.slice(0, -SUFFIX.length) : t,
        );
        for (const body of bodies) {
          expect(body.length).toBeLessThanOrEqual(LIMIT);
          expect(body).not.toMatch(/&[a-z]{0,3}$/);
          expect(body).not.toMatch(/^[a-z]{1,3};/);
        }
        expect(bodies.join('')).toBe(escaped);
      },
    );
  });

  it('3500자로 나눌 때 escape 결과(&amp; &lt; &gt;)의 중간에서 자르지 않는다', () => {
    const SUFFIX = '\n_(continued…)_';
    // escape 뒤 `&lt;` 가 3498~3501 번째 글자에 놓여 3500자 경계가 그 가운데를 지난다.
    const raw = `${'a'.repeat(3498)}<${'b'.repeat(10)}&${'c'.repeat(3494)}>z`;
    const escaped = escapeSlackMrkdwn(raw);
    const msgs = renderSlackEvent(
      { ...BASE, message: raw, turnCount: 1 },
      CONFIG,
    );
    const texts = textsOf(msgs) as string[];
    expect(texts.length).toBeGreaterThan(1);
    const bodies = texts.map((t, i) =>
      i < texts.length - 1 ? t.slice(0, -SUFFIX.length) : t,
    );
    for (let i = 0; i < texts.length - 1; i += 1) {
      expect(texts[i].endsWith(SUFFIX)).toBe(true);
    }
    for (const body of bodies) {
      expect(body.length).toBeLessThanOrEqual(3500);
      // 조각 끝에 잘린 엔티티(`&`, `&l`, `&am` …)가 없다.
      expect(body).not.toMatch(/&[a-z]{0,3}$/);
      // 조각 앞이 잘린 엔티티의 나머지(`t;`, `p;` …)로 시작하지 않는다.
      expect(body).not.toMatch(/^[a-z]{1,3};/);
    }
    expect(bodies.join('')).toBe(escaped);
  });
});

// NERV Task CLE-T-RYXCFX — 조각 경계가 열린 코드 블록 안이면 앞 조각을 닫고 다음 조각을 다시 연다.
describe('renderSlackEvent — 코드 블록을 지나는 분할', () => {
  const SUFFIX = '\n_(continued…)_';

  function textsOf(message: string): string[] {
    return renderSlackEvent({ ...BASE, message, turnCount: 1 }, CONFIG).map(
      (m) => (m.body as { text: string }).text,
    );
  }

  it('긴 코드 블록을 나누면 조각마다 ``` 짝이 맞고 다음 조각은 같은 언어 태그로 다시 연다', () => {
    const code = Array.from(
      { length: 400 },
      (_, i) => `print("line ${i}")`,
    ).join('\n');
    const texts = textsOf(`설명\n\`\`\`python\n${code}\n\`\`\`\n끝`);
    expect(texts.length).toBeGreaterThan(1);
    texts.forEach((t, i) => {
      expect(t.split('```').length % 2).toBe(1);
      expect(t.length).toBeLessThanOrEqual(4000);
      const body = i < texts.length - 1 ? t.slice(0, -SUFFIX.length) : t;
      expect(body.length).toBeLessThanOrEqual(3500);
    });
    texts
      .slice(1)
      .forEach((t) => expect(t.startsWith('```python\n')).toBe(true));
    expect(texts[0].endsWith('```' + SUFFIX)).toBe(true);
  });
});

// NERV Task `CLE-T-J8M86K` — languageHints 의 빈 문자열 덮어쓰기는 「없는 것」 이라 기본 문구로 넘어간다.
describe('renderSlackEvent — languageHints 빈 문자열 덮어쓰기 → 기본 문구', () => {
  const EVENT_FIELDS = {
    executionId: 'e',
    triggerId: 't',
    workflowId: 'w',
    seq: 1,
    timestamp: '2026-05-24T00:00:00Z',
  };

  it('executionCompleted 가 빈 문자열이면 완료 기본 문구를 보낸다', () => {
    const msgs = renderSlackEvent(
      { ...EVENT_FIELDS, type: 'execution.completed', status: 'completed' },
      { ...CONFIG, languageHints: { executionCompleted: '' } },
    );
    expect(msgs[0].body).toEqual({
      kind: 'text',
      text: '워크플로우가 완료되었습니다.',
    });
  });

  it('executionCancelled 가 빈 문자열이면 취소 기본 문구를 보낸다', () => {
    const msgs = renderSlackEvent(
      {
        ...EVENT_FIELDS,
        type: 'execution.cancelled',
        status: 'cancelled',
      } as EiaEvent,
      { ...CONFIG, languageHints: { executionCancelled: '' } },
    );
    expect(msgs[0].body).toEqual({
      kind: 'text',
      text: '워크플로우가 취소되었습니다.',
    });
  });
});

function sopEvent(
  interactionType: 'sop_confirmation' | 'ai_conversation' | 'ai_form_render',
  conversationConfig: Record<string, unknown>,
): EiaEvent {
  return {
    type: 'execution.waiting_for_input',
    executionId: 'e',
    triggerId: 't',
    workflowId: 'w',
    seq: 1,
    timestamp: '2026-12-13T00:00:00Z',
    node: { id: 'n', type: 'sop_agent', interactionType },
    interaction: {},
    context: { conversationConfig },
  };
}

function sopCard(overrides: Record<string, unknown> = {}) {
  return {
    caseId: 'case_1',
    actionId: 'act_1',
    version: 7,
    procedureName: 'A&B <취소>',
    level: 'confirm',
    summary: '주문 1001 을 취소합니다.',
    values: [
      {
        name: 'orderId',
        label: '주문 번호',
        value: '1001',
        aiGenerated: false,
        needsCheck: true,
      },
    ],
    ...overrides,
  };
}

// CLE-CHAT-SLACK-OUTBOUND 「SOP 확인 카드와 선택지」 · CLE-CHAT-ADAPTER 「SOP 확인 카드와 선택지」(NERV Task CLE-T-E1J87C).
describe('renderSlackEvent — SOP 확인 카드 · 선택지', () => {
  it('sop_confirmation 카드 → mrkdwn escape 한 카드 문구와 확정 · 취소 버튼(sc:)', () => {
    const msgs = renderSlackEvent(
      sopEvent('sop_confirmation', { pendingConfirmations: [sopCard()] }),
      CONFIG,
    );
    expect(msgs).toHaveLength(1);
    expect(msgs[0].body).toEqual({
      kind: 'buttons',
      text: 'A&amp;B &lt;취소&gt;\n\n주문 1001 을 취소합니다.\n\n주문 번호: 1001 (확인 필요)',
      buttons: [
        {
          id: 'sc:c:7:case_1:act_1',
          label: '확정',
          type: 'callback',
          style: 'primary',
        },
        {
          id: 'sc:x:7:case_1:act_1',
          label: '취소',
          type: 'callback',
          style: 'none',
        },
      ],
    });
  });

  it('카드 문구는 3000자 한도로 나누고 버튼은 마지막 조각에만 단다', () => {
    const summary = Array.from({ length: 700 }, (_, i) => `줄${i}`).join(' ');
    const msgs = renderSlackEvent(
      sopEvent('sop_confirmation', {
        pendingConfirmations: [sopCard({ summary })],
      }),
      CONFIG,
    );
    expect(msgs.length).toBeGreaterThan(1);
    for (const m of msgs.slice(0, -1)) expect(m.body.kind).toBe('text');
    const last = msgs[msgs.length - 1].body;
    if (last.kind !== 'buttons')
      throw new Error('last chunk must carry buttons');
    expect(last.text.length).toBeLessThanOrEqual(3000);
    expect(last.buttons).toHaveLength(2);
  });

  it('ai_conversation 의 pendingChoices → sopChoicePrompt 와 선택지 버튼(sp:), 75자를 넘는 글자는 줄인다', () => {
    const longLabel = '가'.repeat(90);
    const msgs = renderSlackEvent(
      sopEvent('ai_conversation', {
        message: 'hi',
        pendingChoices: [
          {
            caseId: 'c1',
            options: [
              { procedureId: 'refund', label: '환불' },
              { procedureId: 'long', label: longLabel },
            ],
          },
        ],
      }),
      CONFIG,
    );
    expect(msgs).toHaveLength(1);
    const body = msgs[0].body;
    if (body.kind !== 'buttons') throw new Error();
    expect(body.text).toBe('아래에서 하나를 골라 주세요.');
    expect(body.buttons.map((b) => b.id)).toEqual([
      'sp:c1:refund',
      'sp:c1:long',
    ]);
    expect(Array.from(body.buttons[1].label)).toHaveLength(75);
  });

  it('languageHints 덮어쓰기 · en 기본값을 쓴다', () => {
    const msgs = renderSlackEvent(
      sopEvent('sop_confirmation', {
        pendingConfirmations: [sopCard({ level: 'approve', summary: null })],
      }),
      {
        ...CONFIG,
        languageLocale: 'en',
        languageHints: { sopConfirmLabel: 'Yes' },
      },
    );
    const body = msgs[0].body;
    if (body.kind !== 'buttons') throw new Error();
    expect(body.text).toContain(
      'Confirming will send this to an agent for approval.',
    );
    expect(body.text).toContain(
      "We couldn't write a summary. Please check the values below.",
    );
    expect(body.buttons.map((b) => b.label)).toEqual(['Yes', 'Cancel']);
  });

  it('ai_form_render 대기는 보낼 것이 없다(R-CCA-6)', () => {
    expect(
      renderSlackEvent(
        sopEvent('ai_form_render', {
          pendingConfirmations: [sopCard()],
          pendingChoices: [
            { caseId: 'c1', options: [{ procedureId: 'p', label: '환불' }] },
          ],
        }),
        CONFIG,
      ),
    ).toEqual([]);
  });

  it('sop_confirmation 에 pendingConfirmations 가 비어 있으면 빈 배열이다', () => {
    expect(
      renderSlackEvent(
        sopEvent('sop_confirmation', { pendingConfirmations: [] }),
        CONFIG,
      ),
    ).toEqual([]);
  });

  it('값이 없는 카드는 머리와 요약만 그리고 버튼은 그대로 단다', () => {
    const msgs = renderSlackEvent(
      sopEvent('sop_confirmation', {
        pendingConfirmations: [sopCard({ values: [] })],
      }),
      CONFIG,
    );
    expect(msgs).toHaveLength(1);
    const body = msgs[0].body;
    if (body.kind !== 'buttons') throw new Error();
    expect(body.text).not.toContain('주문 번호');
    expect(body.text).toContain('주문 1001');
    expect(body.buttons.map((b) => b.id)).toEqual([
      'sc:c:7:case_1:act_1',
      'sc:x:7:case_1:act_1',
    ]);
  });
});
