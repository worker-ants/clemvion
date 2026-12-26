import type { SopConfirmCard } from '../../../modules/sop/runner';
import {
  matchChoice,
  readPendingPrompts,
  toPendingConfirmations,
  type SopPendingChoice,
} from './sop-agent-prompts';

function card(overrides: Partial<SopConfirmCard> = {}): SopConfirmCard {
  return {
    caseId: 'case-1',
    actionId: 'act-1',
    version: 1,
    procedureId: 'cancel_order',
    procedureLabel: '주문 취소',
    toolContractId: 'cafe24.order.cancel',
    effect: 'delete',
    level: 'confirm',
    raisedBy: null,
    params: {},
    summary: null,
    summaryMissing: true,
    lines: [],
    ...overrides,
  };
}

describe('toPendingConfirmations', () => {
  it('카드 순서를 지키고 읽기 카드는 싣지 않는다', () => {
    const out = toPendingConfirmations([
      card({ caseId: 'case-2' }),
      card({ caseId: 'case-3', effect: 'read' }),
      card({ caseId: 'case-1', effect: 'create' }),
    ]);
    expect(out.map((item) => [item.caseId, item.actionKind])).toEqual([
      ['case-2', 'delete'],
      ['case-1', 'create'],
    ]);
  });

  it('요약이 없으면 summary 는 null 이고 raisedBy 키를 싣지 않는다', () => {
    const [out] = toPendingConfirmations([card()]);
    expect(out.summary).toBeNull();
    expect(out).not.toHaveProperty('raisedBy');
  });

  it.each([
    ['user', true],
    ['user-classified', true],
    ['llm-composed', true],
    ['default', true],
    ['api', false],
    ['previous-output', false],
  ] as const)('출처 %s 값의 editable 은 %s 다', (source, editable) => {
    const [out] = toPendingConfirmations([
      card({
        params: {
          v: {
            value: 1,
            source,
            label: 'v',
            aiGenerated: false,
            needsReview: false,
          },
        },
      }),
    ]);
    expect(out.values[0].editable).toBe(editable);
  });
});

describe('승인을 기다리는 카드 (CLE-NODE-SOP-CARD 「확인 카드」)', () => {
  it('고를 수 있는 결정을 카드에서 그대로 옮기고 없으면 키를 만들지 않는다', () => {
    const [waiting, plain] = toPendingConfirmations([
      card({ allowedDecisions: ['cancel'] }),
      card(),
    ]);
    expect(waiting.allowedDecisions).toEqual(['cancel']);
    expect(plain).not.toHaveProperty('allowedDecisions');
  });

  it('직전 대기 출력에서 되돌려 읽어도 고를 수 있는 결정이 남는다', () => {
    const pendingConfirmations = toPendingConfirmations([
      card({ allowedDecisions: ['cancel'] }),
    ]);
    expect(readPendingPrompts({ pendingConfirmations })).toEqual({
      pendingConfirmations,
      pendingChoices: [],
    });
  });
});

describe('matchChoice', () => {
  const choices: SopPendingChoice[] = [
    {
      caseId: 'case-1',
      options: [
        { procedureId: 'cancel_order', label: '주문 취소' },
        { procedureId: 'refund', label: '환불' },
      ],
    },
  ];

  it('앞뒤 공백을 지운 문구가 같으면 그 절차를 고른다', () => {
    expect(matchChoice(' 환불\n', choices)).toEqual({
      caseId: 'case-1',
      procedureId: 'refund',
    });
  });

  it.each([
    ['문구가 다름', '환불해 주세요'],
    ['일부만 같음', '환'],
    ['빈 문구', '   '],
  ])('바꾸지 않는다: %s', (_name, text) => {
    expect(matchChoice(text, choices)).toBeNull();
  });

  it('같은 문구가 두 요청 건에 있으면 바꾸지 않는다', () => {
    expect(
      matchChoice('환불', [
        ...choices,
        {
          caseId: 'case-2',
          options: [{ procedureId: 'refund', label: '환불' }],
        },
      ]),
    ).toBeNull();
  });

  it('한 요청 건 안에서 같은 문구가 두 절차에 있으면 바꾸지 않는다', () => {
    expect(
      matchChoice('환불', [
        {
          caseId: 'case-1',
          options: [
            { procedureId: 'refund', label: '환불' },
            { procedureId: 'refund_partial', label: '환불' },
          ],
        },
      ]),
    ).toBeNull();
  });
});

describe('readPendingPrompts', () => {
  it('키가 없으면 빈 목록이다', () => {
    expect(readPendingPrompts({})).toEqual({
      pendingConfirmations: [],
      pendingChoices: [],
    });
  });

  it('모양이 맞지 않는 항목은 버린다', () => {
    const out = readPendingPrompts({
      pendingConfirmations: [
        { caseId: 'c', actionId: 'a', version: 1, values: [] },
        { caseId: 'c' },
        'x',
      ],
      pendingChoices: [
        { caseId: 'c', options: [{ procedureId: 'p', label: 'l' }] },
        { caseId: 'c', options: [{ procedureId: 1, label: 'l' }] },
      ],
    });
    expect(out.pendingConfirmations).toHaveLength(1);
    expect(out.pendingChoices).toHaveLength(1);
  });
});
