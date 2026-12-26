import {
  cleanModelText,
  SOP_AUTHORING_CONCEPT_FORMAT,
  SOP_AUTHORING_OUTLINE_FORMAT,
  SOP_AUTHORING_PROCEDURE_FORMAT,
} from './sop-authoring-answers';

const candidate = (overrides: Record<string, unknown> = {}) => ({
  kind: 'procedure',
  name: '주문 취소',
  idName: 'cancel order',
  quotes: ['배송 전에는 취소할 수 있다'],
  ...overrides,
});

const outline = (value: unknown) =>
  SOP_AUTHORING_OUTLINE_FORMAT.read(JSON.stringify(value));
const procedure = (value: unknown) =>
  SOP_AUTHORING_PROCEDURE_FORMAT.read(JSON.stringify(value));

describe('후보 뽑기의 답', () => {
  it('코드 울타리 안의 JSON 을 읽는다', () => {
    const content = `\`\`\`json\n${JSON.stringify({ candidates: [candidate()] })}\n\`\`\``;

    expect(SOP_AUTHORING_OUTLINE_FORMAT.read(content)).toEqual({
      candidates: [candidate()],
    });
  });

  it('후보는 20개까지, 인용문은 10개까지 받는다', () => {
    const quotes = Array.from({ length: 12 }, (_, i) => `인용문 ${i}`);
    const answer = outline({
      candidates: Array.from({ length: 25 }, () => candidate({ quotes })),
    });

    expect(answer?.candidates).toHaveLength(20);
    expect(answer?.candidates[0].quotes).toEqual(quotes.slice(0, 10));
  });

  it.each([
    ['글이 JSON 이 아니다', 'JSON 이 아닌 글'],
    ['후보 목록이 없다', '{}'],
    [
      '모르는 종류다',
      JSON.stringify({ candidates: [candidate({ kind: 'tool' })] }),
    ],
    [
      '이름이 비었다',
      JSON.stringify({ candidates: [candidate({ name: ' ' })] }),
    ],
    [
      '인용문이 글이 아니다',
      JSON.stringify({ candidates: [candidate({ quotes: [1] })] }),
    ],
  ])('%s: 형식에 맞지 않는 답이다', (_, content) => {
    expect(SOP_AUTHORING_OUTLINE_FORMAT.read(content)).toBeNull();
  });
});

describe('절차의 답', () => {
  it('의미 조건 말고는 비어 있어도 읽는다', () => {
    expect(
      procedure({ semanticCondition: '취소를 원하는 경우', toolId: null }),
    ).toEqual({
      semanticCondition: '취소를 원하는 경우',
      idName: '',
      needs: [],
      toolId: '',
      neededToolName: '',
      neededToolPurpose: '',
      params: [],
      concepts: [],
      guides: [],
      quotes: [],
    });
  });

  it('코드가 정하는 칸은 적어 보내도 읽지 않는다', () => {
    const answer = procedure({
      semanticCondition: '취소를 원하는 경우',
      automation: 'auto',
      condition: { '==': [1, 1] },
      needs: [
        {
          name: '주문번호',
          kind: 'string',
          grounding: 'loose',
          acquire: ['compose'],
        },
      ],
    });

    expect(answer).not.toHaveProperty('automation');
    expect(answer).not.toHaveProperty('condition');
    expect(answer?.needs).toEqual([
      { name: '주문번호', kind: 'string', description: '', values: [] },
    ]);
  });

  it('필요한 도구의 이름과 쓰임새를 80자와 300자로 자른다', () => {
    const answer = procedure({
      semanticCondition: '취소',
      neededToolName: '가'.repeat(100),
      neededToolPurpose: '나'.repeat(400),
    });

    expect(answer?.neededToolName).toHaveLength(80);
    expect(answer?.neededToolPurpose).toHaveLength(300);
  });

  it.each([
    ['의미 조건이 비었다', { semanticCondition: '' }],
    [
      '값의 종류를 모른다',
      { semanticCondition: '취소', needs: [{ name: '날짜', kind: 'date' }] },
    ],
  ])('%s: 형식에 맞지 않는 답이다', (_, value) => {
    expect(procedure(value)).toBeNull();
  });
});

describe('개념의 답', () => {
  it('설명이 없으면 형식에 맞지 않는 답이다', () => {
    expect(SOP_AUTHORING_CONCEPT_FORMAT.read('{"idName":"refund"}')).toBeNull();
    expect(
      SOP_AUTHORING_CONCEPT_FORMAT.read('{"description":"환불을 묻는 문의"}'),
    ).toEqual({ description: '환불을 묻는 문의', idName: '', quotes: [] });
  });
});

describe('답 형식의 JSON schema', () => {
  it.each([
    ['후보', SOP_AUTHORING_OUTLINE_FORMAT.jsonSchema],
    ['절차', SOP_AUTHORING_PROCEDURE_FORMAT.jsonSchema],
    ['개념', SOP_AUTHORING_CONCEPT_FORMAT.jsonSchema],
  ])('%s: 모든 객체가 키를 전부 요구하고 다른 키를 막는다', (_, schema) => {
    const objects: Record<string, unknown>[] = [];
    const visit = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return;
      if ((value as { type?: unknown }).type === 'object') {
        objects.push(value as Record<string, unknown>);
      }
      Object.values(value).forEach(visit);
    };
    visit(schema);

    expect(objects.length).toBeGreaterThan(0);
    for (const object of objects) {
      expect(object.additionalProperties).toBe(false);
      expect(object.required).toEqual(Object.keys(object.properties as object));
    }
  });
});

describe('cleanModelText', () => {
  it('저장하지 못하는 글자를 빼고 앞뒤 공백을 지운다', () => {
    expect(cleanModelText(' 환\u0000불\ud800 안내\u0007 \n', 100)).toBe(
      '환불 안내',
    );
  });

  it('줄바꿈과 탭은 남긴다', () => {
    expect(cleanModelText('첫 줄\n\t둘째 줄', 100)).toBe('첫 줄\n\t둘째 줄');
  });

  it('이모지를 가르지 않고 글자 수로 자른다', () => {
    expect(cleanModelText('😀😀😀', 2)).toBe('😀😀');
  });
});
