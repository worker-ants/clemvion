import type { ChannelMessage } from '../types';
import {
  carriableSopCallbackData,
  composeSopCardText,
  composeSopChoiceListText,
  findSopChoiceLabel,
  formatSopValue,
  hasSopCardList,
  isSopCallbackData,
  parseSopCallbackData,
  readSopCards,
  readSopChoices,
  renderSopPrompts,
  resolveSopTexts,
  sopCallbackDataLength,
  sopCardCallbackData,
  sopChoiceCallbackData,
  truncateSopButtonLabel,
  type SopCard,
  type SopRenderOptions,
} from './sop-card';

/**
 * SOP 확인 카드 · 선택지 공용 규칙(NERV Task CLE-T-E1J87C).
 * SoT: CLE-CHAT-ADAPTER 「SOP 확인 카드와 선택지」 · CLE-SOP-TURN-CASE 「ID 형식」.
 */

const TELEGRAM_LIMIT = { max: 64, unit: 'utf8_bytes' } as const;

/** 콜백 데이터를 되읽어 Telegram 한도로 다시 만든다. 한도에 안 들면 null 이다. */
function carriable(data: string): string | null {
  const parsed = parseSopCallbackData(data);
  if (parsed === null) throw new Error(`parse failed: ${data}`);
  return carriableSopCallbackData(parsed, TELEGRAM_LIMIT);
}

function cardRaw(overrides: Record<string, unknown> = {}) {
  return {
    caseId: 'case_0001',
    actionId: 'act-01',
    version: 3,
    procedureName: '주문 취소',
    actionKind: 'update',
    level: 'confirm',
    summary: '주문 1001 을 취소합니다.',
    values: [
      {
        name: 'orderId',
        label: '주문 번호',
        value: '1001',
        source: 'user',
        aiGenerated: false,
        needsCheck: false,
        editable: true,
      },
    ],
    ...overrides,
  };
}

/** 테스트용 프로바이더 규칙. escape 는 `<` 를 `&lt;` 로, 나누기는 10자 단위로 한다. */
function testOptions(
  overrides: Partial<SopRenderOptions> = {},
): SopRenderOptions {
  return {
    escape: (t) => t.replace(/</g, '&lt;'),
    chunk: (t) => [{ conversationKey: '', body: { kind: 'text', text: t } }],
    callbackLimit: TELEGRAM_LIMIT,
    ...overrides,
  };
}

const KO = resolveSopTexts({ languageLocale: 'ko' });

describe('readSopCards · readSopChoices (wire 파싱)', () => {
  it('모양이 맞는 카드만 실린 순서대로 받는다', () => {
    const cards = readSopCards({
      pendingConfirmations: [
        cardRaw(),
        { caseId: 'x' }, // actionId · version 없음
        cardRaw({ caseId: 'case_0002', version: Number.NaN }),
        cardRaw({ caseId: 'case_0003', level: 'approve', summary: null }),
      ],
    });
    expect(cards.map((c) => c.caseId)).toEqual(['case_0001', 'case_0003']);
    expect(cards[1].level).toBe('approve');
    expect(cards[1].summary).toBeNull();
    expect(cards[0].values).toEqual([
      {
        label: '주문 번호',
        value: '1001',
        aiGenerated: false,
        needsCheck: false,
      },
    ]);
  });

  // 승인을 기다리는 카드는 취소만 받는다(CLE-NODE-SOP-CARD 「확인 카드」).
  it('allowedDecisions 는 채널에 버튼이 있는 확정 · 취소만 남긴다', () => {
    const read = (extra: Record<string, unknown>) =>
      readSopCards({ pendingConfirmations: [cardRaw(extra)] })[0]
        .allowedDecisions;
    expect(read({})).toEqual(['confirm', 'cancel']);
    expect(read({ allowedDecisions: ['cancel'] })).toEqual(['cancel']);
    expect(read({ allowedDecisions: ['cancel', 'modify', 'confirm'] })).toEqual(
      ['confirm', 'cancel'],
    );
    expect(read({ allowedDecisions: ['modify'] })).toEqual([]);
  });

  it('allowedDecisions 의 모르는 값은 버리고, 남는 값이 없으면 필드가 없는 카드로 본다', () => {
    const read = (allowedDecisions: unknown) =>
      readSopCards({ pendingConfirmations: [cardRaw({ allowedDecisions })] })[0]
        .allowedDecisions;
    expect(read(['cancel', 'postpone', 1, null])).toEqual(['cancel']);
    for (const broken of [[], ['postpone'], 'cancel', null, { 0: 'cancel' }]) {
      expect(read(broken)).toEqual(['confirm', 'cancel']);
    }
  });

  it('공백뿐인 요약은 없는 요약으로 본다', () => {
    expect(
      readSopCards({ pendingConfirmations: [cardRaw({ summary: '  ' })] })[0]
        .summary,
    ).toBeNull();
  });

  it('conversationConfig 가 객체가 아니거나 목록이 없으면 빈 배열이다', () => {
    expect(readSopCards(undefined)).toEqual([]);
    expect(readSopCards({ pendingConfirmations: 'x' })).toEqual([]);
    expect(readSopChoices(null)).toEqual([]);
  });

  it('선택지는 빈 문구 후보와 겹친 절차를 빼고, 후보가 없으면 그 요청 건을 뺀다', () => {
    const choices = readSopChoices({
      pendingChoices: [
        {
          caseId: 'case_1',
          options: [
            { procedureId: 'refund', label: '환불' },
            { procedureId: 'blank', label: '   ' },
            { procedureId: 'refund', label: '환불 다시' },
            { procedureId: 'exchange', label: '교환' },
          ],
        },
        { caseId: 'case_2', options: [{ procedureId: 'p', label: '' }] },
      ],
    });
    expect(choices).toEqual([
      {
        caseId: 'case_1',
        options: [
          { procedureId: 'refund', label: '환불' },
          { procedureId: 'exchange', label: '교환' },
        ],
      },
    ]);
  });

  it('findSopChoiceLabel 은 같은 요청 건 · 절차의 문구를 찾고 없으면 null', () => {
    const conv = {
      pendingChoices: [
        { caseId: 'c1', options: [{ procedureId: 'p1', label: '환불' }] },
        { caseId: 'c2', options: [{ procedureId: 'p1', label: '교환' }] },
      ],
    };
    expect(findSopChoiceLabel(conv, 'c2', 'p1')).toBe('교환');
    expect(findSopChoiceLabel(conv, 'c1', 'p2')).toBeNull();
    expect(findSopChoiceLabel(conv, 'c9', 'p1')).toBeNull();
    expect(findSopChoiceLabel({}, 'c1', 'p1')).toBeNull();
  });
});

describe('콜백 데이터 (sc: · sp:)', () => {
  it('카드 콜백은 sc:<c|x>:<version>:<caseId>:<actionId> 이고 되읽으면 같은 값이다', () => {
    const card = { caseId: 'case_0001', actionId: 'act-01', version: 3 };
    expect(sopCardCallbackData(card, 'confirm')).toBe(
      'sc:c:3:case_0001:act-01',
    );
    expect(sopCardCallbackData(card, 'cancel')).toBe('sc:x:3:case_0001:act-01');
    expect(parseSopCallbackData('sc:x:3:case_0001:act-01')).toEqual({
      kind: 'card',
      decision: 'cancel',
      version: 3,
      caseId: 'case_0001',
      actionId: 'act-01',
    });
  });

  it('선택지 콜백은 sp:<caseId>:<procedureId> 이고 절차 ID 의 `:` 도 되읽는다', () => {
    expect(sopChoiceCallbackData('c1', 'proc:a b')).toBe('sp:c1:proc:a b');
    expect(parseSopCallbackData('sp:c1:proc:a b')).toEqual({
      kind: 'choice',
      caseId: 'c1',
      procedureId: 'proc:a b',
    });
  });

  it('형식이 틀리면 null 이다', () => {
    for (const bad of [
      'sc:y:3:c:a', // 결정 글자
      'sc:c:-1:c:a', // 음수 버전
      'sc:c:01:c:a', // 앞자리 0
      'sc:c:1.5:c:a', // 정수가 아님
      'sc:c:3:c', // actionId 없음
      'sc:c:3:c:a:b', // 자리가 많음
      'sc:c:99999999999999999999:c:a', // 안전한 정수 밖
      'sp:c1', // 절차 없음
      'sp::p', // 요청 건 없음
      '0b8c5a52-6d0e-4f0e-9c3b-2f5f0b6f8e11', // Presentation 버튼 id
    ]) {
      expect(parseSopCallbackData(bad)).toBeNull();
    }
  });

  it('isSopCallbackData 는 접두로만 가른다', () => {
    expect(isSopCallbackData('sc:anything')).toBe(true);
    expect(isSopCallbackData('sp:')).toBe(true);
    expect(isSopCallbackData('0b8c5a52-6d0e-4f0e-9c3b-2f5f0b6f8e11')).toBe(
      false,
    );
  });

  it('스펙의 최대 길이(sc: 49바이트, sp: 52바이트)는 Telegram 64바이트 안이다', () => {
    const id16 = 'A'.repeat(16);
    const sc = sopCardCallbackData(
      { caseId: id16, actionId: id16, version: 9_999_999_999 },
      'confirm',
    );
    const sp = sopChoiceCallbackData(id16, 'P'.repeat(32));
    expect(sc.length).toBe(49);
    expect(sp.length).toBe(52);
    expect(carriable(sc)).toBe(sc);
    expect(carriable(sp)).toBe(sp);
  });

  it('64바이트 경계 — 64 는 싣고 65 는 싣지 않는다', () => {
    const base = 'sp:c1:'; // 6바이트
    const at64 = `${base}${'p'.repeat(58)}`;
    const at65 = `${base}${'p'.repeat(59)}`;
    expect(sopCallbackDataLength(at64, 'utf8_bytes')).toBe(64);
    expect(carriable(at64)).toBe(at64);
    expect(carriable(at65)).toBeNull();
  });

  it('바이트 한도는 UTF-8 로 잰다 — 형식을 어긴 비 ASCII 절차 ID 는 글자 수보다 길다', () => {
    const data = sopChoiceCallbackData('c1', '환'.repeat(20)); // 6 + 60바이트
    expect(data.length).toBe(26);
    expect(sopCallbackDataLength(data, 'utf8_bytes')).toBe(66);
    const choice = {
      kind: 'choice',
      caseId: 'c1',
      procedureId: '환'.repeat(20),
    } as const;
    expect(carriableSopCallbackData(choice, TELEGRAM_LIMIT)).toBeNull();
    expect(carriableSopCallbackData(choice, { max: 100, unit: 'chars' })).toBe(
      data,
    );
  });

  it('되읽으면 다른 값이 되는 ID(빈 값, `:` 가 든 요청 건 ID, 소수 버전)는 한도 안이어도 싣지 않는다', () => {
    const card = { kind: 'card', decision: 'confirm', actionId: 'a' } as const;
    expect(
      carriableSopCallbackData(
        { ...card, caseId: '', version: 1 },
        TELEGRAM_LIMIT,
      ),
    ).toBeNull();
    expect(
      carriableSopCallbackData(
        { ...card, caseId: 'a:b', version: 1 },
        TELEGRAM_LIMIT,
      ),
    ).toBeNull();
    expect(
      carriableSopCallbackData(
        { ...card, caseId: 'c', version: 1.5 },
        TELEGRAM_LIMIT,
      ),
    ).toBeNull();
    // `sp:a:b:p` 는 문자열로는 같게 되돌아오지만 caseId 'a' · procedureId 'b:p' 로 읽힌다.
    expect(
      carriableSopCallbackData(
        { kind: 'choice', caseId: 'a:b', procedureId: 'p' },
        TELEGRAM_LIMIT,
      ),
    ).toBeNull();
    expect(
      carriableSopCallbackData(
        { kind: 'choice', caseId: 'a', procedureId: 'b:p' },
        TELEGRAM_LIMIT,
      ),
    ).toBe('sp:a:b:p');
  });
});

describe('카드 문구', () => {
  const card: SopCard = {
    caseId: 'c',
    actionId: 'a',
    version: 1,
    procedureName: '주문 <취소>',
    level: 'confirm',
    summary: '주문을 취소합니다.',
    values: [
      {
        label: '주문 번호',
        value: '1001',
        aiGenerated: false,
        needsCheck: false,
      },
      {
        label: '사유',
        value: '단순 변심',
        aiGenerated: true,
        needsCheck: true,
      },
      {
        label: '품목',
        value: { sku: 'A' },
        aiGenerated: false,
        needsCheck: false,
      },
    ],
    allowedDecisions: ['confirm', 'cancel'],
  };
  const escape = (t: string) => t.replace(/</g, '&lt;');

  it('머리 · 요약 · 값을 빈 줄로 나누고 표시 문구를 붙이며 escape 한다', () => {
    expect(composeSopCardText(card, KO, escape)).toBe(
      [
        '주문 &lt;취소>',
        '',
        '주문을 취소합니다.',
        '',
        '주문 번호: 1001',
        '사유: 단순 변심 (AI 작성) (확인 필요)',
        '품목: {"sku":"A"}',
      ].join('\n'),
    );
  });

  it('승인 수준이면 머리에 sopApprovalNotice 를, 요약이 없으면 sopNoSummary 를 쓴다', () => {
    const text = composeSopCardText(
      { ...card, level: 'approve', summary: null, values: [] },
      KO,
      escape,
    );
    expect(text).toBe(
      [
        '주문 &lt;취소>',
        '확정하시면 담당자에게 승인을 요청합니다.',
        '',
        '요약을 만들지 못했습니다. 아래 값을 확인해 주세요.',
      ].join('\n'),
    );
  });

  it('덮어쓴 문구와 영어 기본값을 쓴다', () => {
    const texts = resolveSopTexts({
      languageLocale: 'en',
      languageHints: { sopAiGeneratedMark: '[AI]' },
    });
    expect(texts.sopConfirmLabel).toBe('Confirm');
    expect(
      composeSopCardText({ ...card, values: [card.values[1]] }, texts, escape),
    ).toContain('사유: 단순 변심 [AI] (please check)');
  });

  it('formatSopValue — 없는 값은 빈 칸, 숫자 · 불리언은 글, 객체는 JSON', () => {
    expect(formatSopValue(null)).toBe('');
    expect(formatSopValue(undefined)).toBe('');
    expect(formatSopValue(3)).toBe('3');
    expect(formatSopValue(false)).toBe('false');
    expect(formatSopValue(['a', 1])).toBe('["a",1]');
  });

  it('선택지 목록 문구는 안내 아래 후보를 한 줄에 하나씩 적는다', () => {
    expect(
      composeSopChoiceListText(
        {
          caseId: 'c',
          options: [
            { procedureId: 'p1', label: '환불<' },
            { procedureId: 'p2', label: '교환' },
          ],
        },
        KO,
        escape,
      ),
    ).toBe('아래에서 하나를 골라 주세요.\n환불&lt;\n교환');
  });

  it('truncateSopButtonLabel 은 한도를 넘으면 끝을 … 로 바꾼다(글자 단위)', () => {
    expect(truncateSopButtonLabel('가나다라', 4)).toBe('가나다라');
    expect(truncateSopButtonLabel('가나다라마', 4)).toBe('가나다…');
    expect(truncateSopButtonLabel('가나다라마', undefined)).toBe('가나다라마');
  });
});

describe('renderSopPrompts', () => {
  const choiceConv = {
    pendingChoices: [
      {
        caseId: 'c1',
        options: [
          { procedureId: 'refund', label: '환불' },
          { procedureId: 'exchange', label: '교환' },
        ],
      },
    ],
  };

  it('카드 · 선택지가 없으면 빈 배열이다(R-CCA-6)', () => {
    expect(
      renderSopPrompts('ai_conversation', { message: 'hi' }, {}, testOptions()),
    ).toEqual([]);
    expect(
      renderSopPrompts('sop_confirmation', undefined, {}, testOptions()),
    ).toEqual([]);
  });

  it('카드는 카드 문구와 확정 · 취소 버튼 메시지 하나다', () => {
    const out = renderSopPrompts(
      'sop_confirmation',
      { pendingConfirmations: [cardRaw()] },
      {},
      testOptions(),
    );
    expect(out).toHaveLength(1);
    expect(out[0].body).toEqual({
      kind: 'buttons',
      text: '주문 취소\n\n주문 1001 을 취소합니다.\n\n주문 번호: 1001',
      buttons: [
        {
          id: 'sc:c:3:case_0001:act-01',
          label: '확정',
          type: 'callback',
          style: 'primary',
        },
        {
          id: 'sc:x:3:case_0001:act-01',
          label: '취소',
          type: 'callback',
          style: 'none',
        },
      ],
    });
  });

  it('긴 카드는 나누고 버튼은 마지막 조각에만 단다', () => {
    const chunk = (t: string): ChannelMessage[] =>
      [t.slice(0, 5), t.slice(5)].map((text) => ({
        conversationKey: '',
        body: { kind: 'text', text, chunked: true },
      }));
    const out = renderSopPrompts(
      'sop_confirmation',
      { pendingConfirmations: [cardRaw()] },
      {},
      testOptions({ chunk }),
    );
    expect(out.map((m) => m.body.kind)).toEqual(['text', 'buttons']);
    const last = out[1].body;
    if (last.kind !== 'buttons') throw new Error();
    expect(last.text).toBe(
      '주문 취소\n\n주문 1001 을 취소합니다.\n\n주문 번호: 1001'.slice(5),
    );
    expect(last.buttons.map((b) => b.id)).toEqual([
      'sc:c:3:case_0001:act-01',
      'sc:x:3:case_0001:act-01',
    ]);
  });

  it('콜백 데이터가 한도를 넘는 카드는 버튼 없이 sopConfirmUnavailable 을 붙인다(키를 줄이지 않는다)', () => {
    const out = renderSopPrompts(
      'sop_confirmation',
      { pendingConfirmations: [cardRaw({ caseId: 'c'.repeat(60) })] },
      {},
      testOptions(),
    );
    expect(out).toHaveLength(1);
    expect(out[0].body.kind).toBe('text');
    if (out[0].body.kind !== 'text') throw new Error();
    expect(
      out[0].body.text.endsWith('\n\n이 채널에서는 확정할 수 없습니다.'),
    ).toBe(true);
  });

  it('취소만 받는 승인 수준 카드는 취소 버튼만 달고 승인 안내를 붙이지 않는다', () => {
    const out = renderSopPrompts(
      'sop_confirmation',
      {
        pendingConfirmations: [
          cardRaw({ level: 'approve', allowedDecisions: ['cancel'] }),
        ],
      },
      {},
      testOptions(),
    );
    expect(out).toHaveLength(1);
    expect(out[0].body).toEqual({
      kind: 'buttons',
      text: '주문 취소\n\n주문 1001 을 취소합니다.\n\n주문 번호: 1001',
      buttons: [
        {
          id: 'sc:x:3:case_0001:act-01',
          label: '취소',
          type: 'callback',
          style: 'none',
        },
      ],
    });
  });

  it.each([
    ['콜백 데이터가 한도를 넘는', { caseId: 'c'.repeat(60) }, ['cancel']],
    ['채널에 버튼이 없는 응답만 받는', {}, ['modify']],
  ])(
    '%s 카드는 버튼 없이 sopConfirmUnavailable 을 붙인다',
    (_name, extra, allowedDecisions) => {
      const out = renderSopPrompts(
        'sop_confirmation',
        { pendingConfirmations: [cardRaw({ ...extra, allowedDecisions })] },
        {},
        testOptions(),
      );
      expect(out).toHaveLength(1);
      const body = out[0].body;
      if (body.kind !== 'text') throw new Error(`unexpected ${body.kind}`);
      expect(body.text.endsWith(`\n\n${KO.sopConfirmUnavailable}`)).toBe(true);
    },
  );

  it('선택지는 요청 건마다 sopChoicePrompt 와 후보 버튼(sp:) 메시지 하나다', () => {
    const out = renderSopPrompts(
      'ai_conversation',
      choiceConv,
      {},
      testOptions(),
    );
    expect(out).toEqual([
      {
        conversationKey: '',
        body: {
          kind: 'buttons',
          text: '아래에서 하나를 골라 주세요.',
          buttons: [
            {
              id: 'sp:c1:refund',
              label: '환불',
              type: 'callback',
              style: 'none',
            },
            {
              id: 'sp:c1:exchange',
              label: '교환',
              type: 'callback',
              style: 'none',
            },
          ],
        },
      },
    ]);
  });

  it('후보 하나라도 한도를 넘으면 그 요청 건은 문구 목록으로 그린다', () => {
    const out = renderSopPrompts(
      'ai_conversation',
      {
        pendingChoices: [
          {
            caseId: 'c1',
            options: [
              { procedureId: 'refund', label: '환불' },
              { procedureId: 'x'.repeat(70), label: '긴 절차' },
            ],
          },
        ],
      },
      {},
      testOptions(),
    );
    expect(out).toHaveLength(1);
    expect(out[0].body).toEqual({
      kind: 'text',
      text: '아래에서 하나를 골라 주세요.\n환불\n긴 절차',
    });
  });

  it('버튼 글자는 프로바이더 한도로 줄이되 콜백 데이터는 그대로다', () => {
    const out = renderSopPrompts(
      'ai_conversation',
      {
        pendingChoices: [
          {
            caseId: 'c1',
            options: [{ procedureId: 'p', label: '가'.repeat(80) }],
          },
        ],
      },
      {},
      testOptions({ buttonLabelLimit: 75 }),
    );
    const body = out[0].body;
    if (body.kind !== 'buttons') throw new Error();
    expect(Array.from(body.buttons[0].label)).toHaveLength(75);
    expect(body.buttons[0].id).toBe('sp:c1:p');
  });

  it('ai_conversation 대기는 카드가 실려 있어도 선택지만 그리고, 다른 대기는 아무것도 그리지 않는다', () => {
    const conv = { pendingConfirmations: [cardRaw()], ...choiceConv };
    const out = renderSopPrompts('ai_conversation', conv, {}, testOptions());
    expect(out).toHaveLength(1);
    const body = out[0].body;
    if (body.kind !== 'buttons') throw new Error();
    expect(body.buttons.map((b) => b.id)).toEqual([
      'sp:c1:refund',
      'sp:c1:exchange',
    ]);
    expect(renderSopPrompts('ai_form_render', conv, {}, testOptions())).toEqual(
      [],
    );
    expect(renderSopPrompts('buttons', conv, {}, testOptions())).toEqual([]);
  });

  it('maxButtonsPerMessage 를 넘는 선택지는 같은 안내 문구로 메시지를 나눈다', () => {
    const options = Array.from({ length: 27 }, (_, i) => ({
      procedureId: `p${i}`,
      label: `절차 ${i}`,
    }));
    const out = renderSopPrompts(
      'ai_conversation',
      { pendingChoices: [{ caseId: 'c1', options }] },
      {},
      testOptions({ maxButtonsPerMessage: 25 }),
    );
    expect(out).toHaveLength(2);
    const [a, b] = out.map((m) => m.body);
    if (a.kind !== 'buttons' || b.kind !== 'buttons') throw new Error();
    expect(a.buttons).toHaveLength(25);
    expect(b.buttons.map((x) => x.id)).toEqual(['sp:c1:p25', 'sp:c1:p26']);
    expect(b.text).toBe('아래에서 하나를 골라 주세요.');
  });

  it('카드와 선택지가 한 대기에 함께 있으면 카드를 먼저, 선택지를 뒤에 보낸다', () => {
    const out = renderSopPrompts(
      'sop_confirmation',
      { pendingConfirmations: [cardRaw()], ...choiceConv },
      {},
      testOptions(),
    );
    expect(out).toHaveLength(2);
    const [first, second] = out.map((m) => m.body);
    if (first.kind !== 'buttons' || second.kind !== 'buttons')
      throw new Error();
    expect(first.buttons[0].id.startsWith('sc:')).toBe(true);
    expect(second.buttons[0].id.startsWith('sp:')).toBe(true);
  });
});

describe('hasSopCardList', () => {
  it('pendingConfirmations 가 배열이면 비어 있어도 true, 아니면 false 다', () => {
    expect(hasSopCardList({ pendingConfirmations: [] })).toBe(true);
    expect(hasSopCardList({ pendingConfirmations: [{ caseId: 'x' }] })).toBe(
      true,
    );
    expect(hasSopCardList({ pendingChoices: [] })).toBe(false);
    expect(hasSopCardList({ pendingConfirmations: 'x' })).toBe(false);
    expect(hasSopCardList(undefined)).toBe(false);
    expect(hasSopCardList(null)).toBe(false);
  });
});
