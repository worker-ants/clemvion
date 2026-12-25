import type {
  SopClassifyRequest,
  SopExtractRequest,
} from '../runner/sop-runner.ports';
import { NUMBER_TEXT_CASES } from '../runner/__tests__/number-text-cases';
import {
  classifyJsonSchema,
  extractJsonSchema,
  parseJsonObject,
  readClassify,
  readExtract,
  readJudge,
} from './sop-llm.output';

const FOCUS = { conceptLabel: '주문 취소' };

function classifyRequest(
  overrides: Partial<SopClassifyRequest> = {},
): SopClassifyRequest {
  return {
    purpose: 'concept',
    utterance: '주문 취소하고 주소도 바꿔 주세요',
    history: [],
    candidates: [
      { id: 'inq.cancel', label: '주문 취소' },
      { id: 'inq.address', label: '배송지 변경' },
      { id: 'HUMAN', label: '사람 상담원 연결', primaryOnly: true },
    ],
    multi: true,
    ...overrides,
  };
}

function extractRequest(
  fields: SopExtractRequest['fields'],
  utterance = '주문번호는 A100 이고 수량은 3개, 선물 포장 해 주세요',
): SopExtractRequest {
  return { utterance, history: [], fields, focus: FOCUS };
}

describe('parseJsonObject', () => {
  it('코드 울타리와 앞뒤 글을 걷어내고 객체를 읽는다', () => {
    expect(
      parseJsonObject('Here you go:\n```json\n{"primary": "NONE"}\n```'),
    ).toEqual({ primary: 'NONE' });
  });

  it.each(['', 'not json', '[1, 2]', '{"a": }', 'null'])(
    '%j 는 객체가 아니라 null 이다',
    (text) => {
      expect(parseJsonObject(text)).toBeNull();
    },
  );
});

describe('readClassify', () => {
  it('후보 ID 와 다른 요청 · 의존 관계를 읽는다', () => {
    const parsed = readClassify(
      '{"primary":"inq.cancel","others":[{"id":"inq.address","dependsOn":"inq.cancel"}]}',
      classifyRequest(),
    );
    expect(parsed).toEqual({
      ok: true,
      value: {
        primary: 'inq.cancel',
        others: [{ id: 'inq.address', dependsOn: 'inq.cancel' }],
      },
    });
  });

  it('NONE 과 후보 밖 ID 는 해당 없음(null)이다. 다시 묻지 않는다', () => {
    expect(readClassify('{"primary":"NONE"}', classifyRequest())).toEqual({
      ok: true,
      value: { primary: null, others: [] },
    });
    expect(
      readClassify('{"primary":"inq.refund","others":[]}', classifyRequest()),
    ).toEqual({ ok: true, value: { primary: null, others: [] } });
  });

  it('다른 요청에서 후보 밖 · 주 요청 전용 · 중복 · 주 요청과 같은 항목을 뺀다', () => {
    const parsed = readClassify(
      JSON.stringify({
        primary: 'inq.cancel',
        others: [
          { id: 'inq.cancel', dependsOn: null },
          { id: 'HUMAN', dependsOn: null },
          { id: 'nope', dependsOn: null },
          { id: 'inq.address', dependsOn: 'nope' },
          { id: 'inq.address', dependsOn: null },
        ],
      }),
      classifyRequest(),
    );
    expect(parsed).toEqual({
      ok: true,
      value: {
        primary: 'inq.cancel',
        others: [{ id: 'inq.address', dependsOn: null }],
      },
    });
  });

  it('multi 가 아니면 others 를 읽지 않는다', () => {
    const parsed = readClassify(
      '{"primary":"inq.cancel","others":[{"id":"inq.address","dependsOn":null}]}',
      classifyRequest({ multi: false }),
    );
    expect(parsed).toEqual({
      ok: true,
      value: { primary: 'inq.cancel', others: [] },
    });
  });

  it.each([
    ['JSON 이 아니다', 'inq.cancel'],
    ['primary 가 없다', '{"others":[]}'],
    ['primary 가 글이 아니다', '{"primary":3}'],
    ['others 가 배열이 아니다', '{"primary":"NONE","others":"x"}'],
    ['others 항목에 id 가 없다', '{"primary":"NONE","others":[{"x":1}]}'],
  ])('%s → 형식 위반', (_label, content) => {
    expect(readClassify(content, classifyRequest()).ok).toBe(false);
  });
});

describe('readExtract', () => {
  const fields: SopExtractRequest['fields'] = [
    { name: '주문번호', type: { kind: 'string' } },
    { name: '수량', type: { kind: 'number' } },
    { name: '포장', type: { kind: 'boolean' } },
    { name: '색상', type: { kind: 'enum', values: ['빨강', '파랑'] } },
  ];
  const quantityOutput = (value: string): string =>
    JSON.stringify({ values: { 수량: { value, quote: null } } });

  it('값과 인용으로 근거 구간을 코드가 계산한다', () => {
    const request = extractRequest(fields);
    const parsed = readExtract(
      JSON.stringify({
        values: {
          주문번호: { value: 'A100', quote: 'A100' },
          수량: { value: 3, quote: '3개' },
          포장: { value: true, quote: '선물 포장' },
          색상: { value: null, quote: null },
        },
      }),
      request,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const start = request.utterance.indexOf('A100');
    expect(parsed.value.values['주문번호']).toEqual({
      value: 'A100',
      evidence: [start, start + 4],
    });
    expect(parsed.value.values['수량']).toEqual({
      value: 3,
      evidence: [
        request.utterance.indexOf('3개'),
        request.utterance.indexOf('3개') + 2,
      ],
    });
    expect(parsed.value.values['포장']?.value).toBe(true);
    expect(parsed.value.values['색상']).toBeUndefined();
  });

  // 「5」 는 「1005」 안에도 나온다. 고객이 쓴 수를 자르지 않는 자리를 찾아야 맞는 값이 근거를 잃지 않는다.
  it.each([
    ['주문 1005 에서 5개', '5', 11],
    ['주문 1005 에서 5개', '5개', 11],
    // 앞뒤 어느 쪽을 잘라도 다음 자리를 본다.
    ['500원짜리 5개', '5', 7],
    ['1.5만원 말고 5만원', '5만원', 9],
    ['-3도 말고 3도로', '3도', 7],
    // 겹쳐 나오는 자리도 본다.
    ['55 55 5', '55 5', 3],
    // 자르지 않는 자리가 없으면 처음 자리다.
    ['15개 주세요', '5개', 1],
    ['15개에서 25개로', '5개', 1],
    ['1055', '5', 2],
    // 자르지 않는 자리가 여럿이면 처음 자리다.
    ['5개, 5개 주세요', '5개', 0],
    // 문장의 쉼표와 마침표는 수가 아니다.
    ['주문은 1005, 다시 1005 요', '1005', 4],
    ['1005. 1005 요', '1005', 0],
    // 수가 아닌 인용은 「3만」 의 단위에서 시작해도 처음 자리다.
    ['3만원 말고 만원짜리', '만원', 1],
    ['교환이요, 교환', '교환', 0],
    ['A100 이요, A100', 'A100', 0],
  ])('「%s」에서 인용 「%s」의 자리는 %d 다', (utterance, quote, start) => {
    const parsed = readExtract(
      JSON.stringify({ values: { 주문번호: { value: 'A100', quote } } }),
      { ...extractRequest(fields), utterance },
    );
    expect(parsed.ok && parsed.value.values['주문번호']?.evidence).toEqual([
      start,
      start + quote.length,
    ]);
  });

  it('메시지에 없는 인용은 근거 구간이 null 이다', () => {
    const parsed = readExtract(
      '{"values":{"주문번호":{"value":"A100","quote":"A-100"}}}',
      extractRequest(fields),
    );
    expect(parsed.ok && parsed.value.values['주문번호']).toEqual({
      value: 'A100',
      evidence: null,
    });
  });

  it('숫자 · 참거짓을 글로 주면 바꿔 읽는다', () => {
    const parsed = readExtract(
      '{"values":{"수량":{"value":" 3 ","quote":null},"포장":{"value":"false","quote":null}}}',
      extractRequest(fields),
    );
    expect(parsed.ok && parsed.value.values['수량']?.value).toBe(3);
    expect(parsed.ok && parsed.value.values['포장']?.value).toBe(false);
  });

  it.each(NUMBER_TEXT_CASES.accepted)(
    '수를 글 %j 로 주면 %d 로 읽는다',
    (given, value) => {
      const parsed = readExtract(quantityOutput(given), extractRequest(fields));
      expect(parsed.ok && parsed.value.values['수량']?.value).toBe(value);
    },
  );

  it.each(NUMBER_TEXT_CASES.rejected)(
    '수를 글 %j 로 주면 형식 위반이다',
    (given) => {
      expect(
        readExtract(quantityOutput(given), extractRequest(fields)).ok,
      ).toBe(false);
    },
  );

  it.each(['', '  '])(
    '수를 빈 글 %j 로 주면 값이 없는 것으로 본다',
    (given) => {
      expect(
        readExtract(quantityOutput(given), extractRequest(fields)),
      ).toEqual({ ok: true, value: { values: {} } });
    },
  );

  it('목록 밖 enum 값과 빈 글은 값이 없는 것으로 본다', () => {
    const parsed = readExtract(
      '{"values":{"색상":{"value":"초록","quote":"초록"},"주문번호":{"value":"  ","quote":null}}}',
      extractRequest(fields),
    );
    expect(parsed).toEqual({ ok: true, value: { values: {} } });
  });

  it('정의에 없는 필드는 버린다', () => {
    const parsed = readExtract(
      '{"values":{"메모":{"value":"x","quote":null}}}',
      extractRequest(fields),
    );
    expect(parsed).toEqual({ ok: true, value: { values: {} } });
  });

  it.each([
    ['values 가 없다', '{}'],
    ['필드 항목이 객체가 아니다', '{"values":{"주문번호":"A100"}}'],
    [
      '숫자로 읽을 수 없다',
      '{"values":{"수량":{"value":"세 개","quote":null}}}',
    ],
    [
      '참거짓으로 읽을 수 없다',
      '{"values":{"포장":{"value":"네","quote":null}}}',
    ],
  ])('%s → 형식 위반', (_label, content) => {
    expect(readExtract(content, extractRequest(fields)).ok).toBe(false);
  });
});

describe('readJudge', () => {
  it('판정과 이유를 읽는다', () => {
    expect(
      readJudge('{"verdict":"false","reason":"주소가 해외입니다."}'),
    ).toEqual({
      ok: true,
      value: { verdict: 'false', reason: '주소가 해외입니다.' },
    });
  });

  it('참거짓 값으로 준 판정도 읽고 이유가 없으면 빈 글이다', () => {
    expect(readJudge('{"verdict":true}')).toEqual({
      ok: true,
      value: { verdict: 'true', reason: '' },
    });
  });

  it.each(['{"verdict":"maybe","reason":""}', '{"reason":"x"}', 'true'])(
    '%s → 형식 위반',
    (content) => {
      expect(readJudge(content).ok).toBe(false);
    },
  );
});

describe('JSON schema', () => {
  it('분류 스키마는 후보 ID 와 NONE 만 받는다', () => {
    const schema = classifyJsonSchema(classifyRequest()) as {
      properties: {
        primary: { enum: string[] };
        others: { items: { properties: { id: { enum: string[] } } } };
      };
      required: string[];
    };
    expect(schema.properties.primary.enum).toEqual([
      'inq.cancel',
      'inq.address',
      'HUMAN',
      'NONE',
    ]);
    expect(schema.properties.others.items.properties.id.enum).toEqual([
      'inq.cancel',
      'inq.address',
    ]);
    expect(schema.required).toEqual(['primary', 'others']);
  });

  it('multi 가 아니면 others 가 없다', () => {
    const schema = classifyJsonSchema(classifyRequest({ multi: false })) as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(Object.keys(schema.properties)).toEqual(['primary']);
    expect(schema.required).toEqual(['primary']);
  });

  it('추출 스키마는 필드마다 값과 인용을 받는다', () => {
    const schema = extractJsonSchema(
      extractRequest([
        { name: '수량', type: { kind: 'number' } },
        { name: '색상', type: { kind: 'enum', values: ['빨강'] } },
      ]),
    ) as {
      properties: {
        values: {
          properties: Record<
            string,
            { properties: { value: Record<string, unknown> } }
          >;
          required: string[];
        };
      };
    };
    const values = schema.properties.values;
    expect(values.required).toEqual(['수량', '색상']);
    expect(values.properties['수량'].properties.value).toEqual({
      type: ['number', 'null'],
    });
    expect(values.properties['색상'].properties.value).toEqual({
      type: ['string', 'null'],
      enum: ['빨강', null],
    });
  });
});
