import {
  comparableSopScenarioExpect,
  hasSopScenarioExpectation,
  SOP_SCENARIO_LIMITS,
  sopScenarioDefinitionSchema,
  type SopScenarioDefinitionInput,
  type SopScenarioExpectedCase,
} from './sop-scenario-definition';

function definition(
  overrides: Partial<SopScenarioDefinitionInput> = {},
): SopScenarioDefinitionInput {
  return {
    now: '2026-12-25T10:00:00+09:00',
    customer: { verified: true, userId: 'member-1' },
    tools: {
      'orders.get': [{ kind: 'output', output: { 상태: '배송 준비' } }],
    },
    turns: [
      {
        input: { kind: 'message', text: '주문 취소해 주세요' },
        expect: {
          cases: [{ concept: 'order-cancel', status: 'awaiting_confirm' }],
        },
      },
      { input: { kind: 'confirm', concept: 'order-cancel' } },
    ],
    ...overrides,
  };
}

const accepts = (value: unknown): boolean =>
  sopScenarioDefinitionSchema.safeParse(value).success;

const message = (text: string) => ({
  input: { kind: 'message' as const, text },
});

/** `definition` 의 JSON 이 정확히 `bytes` 바이트가 되게 도구 값을 채운다. */
function definitionOfBytes(bytes: number): SopScenarioDefinitionInput {
  const make = (filler: string) =>
    definition({
      tools: { t: [{ kind: 'output', output: { 글: filler } }] },
    });
  const base = Buffer.byteLength(JSON.stringify(make('')), 'utf8');
  const rest = bytes - base;
  // 한글은 UTF-8 로 3바이트다. 글자 수로 재면 상한을 넘긴 값이 통과한다.
  return make('가'.repeat(Math.floor(rest / 3)) + 'a'.repeat(rest % 3));
}

describe('시나리오 정의 형식', () => {
  it('고객 · 기준 시각 · 도구 값 · 턴 · 기대를 받는다', () => {
    expect(accepts(definition())).toBe(true);
    expect(
      accepts(
        definition({
          customer: { verified: false },
          tools: {
            list: [
              { kind: 'rows', rows: [] },
              { kind: 'rows', rows: [{ 번호: 1 }], output: { 합계: 1 } },
            ],
            guide: [{ kind: 'guides', guideIds: ['g1'] }],
            knowledge: [
              { kind: 'documents', documents: [] },
              {
                kind: 'documents',
                documents: [{ title: '반품 안내', body: '7일 안에 반품한다' }],
              },
            ],
            write: [{ kind: 'failure', errorClass: 'unavailable' }],
          },
          turns: [
            message('안녕하세요'),
            { input: { kind: 'choose', procedureId: 'p1' } },
            { input: { kind: 'cancel' } },
          ],
        }),
      ),
    ).toBe(true);
  });

  it('검증된 고객이면 회원 ID 가 있어야 한다', () => {
    expect(accepts(definition({ customer: { verified: true } }))).toBe(false);
    expect(
      accepts(definition({ customer: { verified: true, userId: ' ' } })),
    ).toBe(false);
    expect(accepts(definition({ customer: { verified: false } }))).toBe(true);
  });

  it('기준 시각에는 시간대가 있어야 한다', () => {
    expect(accepts(definition({ now: '2026-12-25T01:00:00Z' }))).toBe(true);
    expect(accepts(definition({ now: '2026-12-25T10:00:00' }))).toBe(false);
    expect(accepts(definition({ now: '2026-13-25T10:00:00Z' }))).toBe(false);
  });

  it('모르는 키를 받지 않는다', () => {
    expect(accepts({ ...definition(), limits: {} })).toBe(false);
    expect(
      accepts(
        definition({
          turns: [
            {
              ...message('가'),
              // 골든셋 대본에만 있는 기대
              expect: { caseCount: 1 } as never,
            },
          ],
        }),
      ),
    ).toBe(false);
    expect(
      accepts(
        definition({
          turns: [
            {
              ...message('가'),
              expect: { cases: [{ path: ['p1'] } as never] },
            },
          ],
        }),
      ),
    ).toBe(false);
  });

  it('턴은 하나 이상이고 상한까지 받는다', () => {
    const turns = (count: number) =>
      definition({ turns: Array.from({ length: count }, () => message('가')) });
    expect(accepts(turns(0))).toBe(false);
    expect(accepts(turns(SOP_SCENARIO_LIMITS.turns))).toBe(true);
    expect(accepts(turns(SOP_SCENARIO_LIMITS.turns + 1))).toBe(false);
  });

  it('고객 메시지는 코드 포인트로 세어 상한까지 받는다', () => {
    const turn = (text: string) => definition({ turns: [message(text)] });
    const max = SOP_SCENARIO_LIMITS.messageLength;
    expect(accepts(turn('😀'.repeat(max)))).toBe(true);
    expect(accepts(turn('😀'.repeat(max + 1)))).toBe(false);
    expect(accepts(turn('  '))).toBe(false);
  });

  it('계약 하나의 도구 값과 행 수를 상한까지 받는다', () => {
    const values = (count: number) =>
      definition({
        tools: {
          t: Array.from({ length: count }, () => ({
            kind: 'output' as const,
            output: {},
          })),
        },
      });
    expect(accepts(values(0))).toBe(false);
    expect(accepts(values(SOP_SCENARIO_LIMITS.toolValues))).toBe(true);
    expect(accepts(values(SOP_SCENARIO_LIMITS.toolValues + 1))).toBe(false);

    const rows = (count: number) =>
      definition({
        tools: {
          t: [
            { kind: 'rows', rows: Array.from({ length: count }, () => ({})) },
          ],
        },
      });
    expect(accepts(rows(SOP_SCENARIO_LIMITS.toolRows))).toBe(true);
    expect(accepts(rows(SOP_SCENARIO_LIMITS.toolRows + 1))).toBe(false);

    const documents = (count: number) =>
      definition({
        tools: {
          t: [
            {
              kind: 'documents',
              documents: Array.from({ length: count }, () => ({
                title: '제목',
                body: '본문',
              })),
            },
          ],
        },
      });
    expect(accepts(documents(SOP_SCENARIO_LIMITS.toolDocuments))).toBe(true);
    expect(accepts(documents(SOP_SCENARIO_LIMITS.toolDocuments + 1))).toBe(
      false,
    );
  });

  it.each([
    ['제목이 없다', { body: '본문' }],
    ['본문이 없다', { title: '제목' }],
    ['제목이 비었다', { title: '', body: '본문' }],
    ['본문이 비었다', { title: '제목', body: '' }],
    ['모르는 필드가 있다', { title: '제목', body: '본문', score: 1 }],
  ])('문서 값에는 제목과 본문을 모두 적는다: %s', (_, document) => {
    expect(
      accepts(
        definition({
          tools: { t: [{ kind: 'documents', documents: [document as never] }] },
        }),
      ),
    ).toBe(false);
  });

  it('정의 크기는 UTF-8 바이트로 잰다', () => {
    const max = SOP_SCENARIO_LIMITS.definitionBytes;
    const fits = definitionOfBytes(max);
    expect(Buffer.byteLength(JSON.stringify(fits), 'utf8')).toBe(max);
    expect(accepts(fits)).toBe(true);

    const over = definitionOfBytes(max + 1);
    expect(JSON.stringify(over).length).toBeLessThan(max);
    expect(accepts(over)).toBe(false);
  });

  it('PostgreSQL 이 저장하지 못하는 글자를 받지 않는다', () => {
    const turn = (text: string) => definition({ turns: [message(text)] });
    expect(accepts(turn('가\u0000나'))).toBe(false);
    expect(accepts(turn('가\ud83d'))).toBe(false);
    expect(
      accepts(
        definition({
          tools: { t: [{ kind: 'output', output: { '\u0000': 1 } }] },
        }),
      ),
    ).toBe(false);
  });

  it('검사는 값을 바꾸지 않는다', () => {
    const value = definition();
    expect(sopScenarioDefinitionSchema.parse(value)).toEqual(value);
  });
});

describe('기대가 있는 턴', () => {
  it('견줄 항목이 하나라도 있어야 기대로 본다', () => {
    expect(hasSopScenarioExpectation(undefined)).toBe(false);
    expect(hasSopScenarioExpectation({})).toBe(false);
    expect(hasSopScenarioExpectation({ cases: [] })).toBe(false);
    expect(hasSopScenarioExpectation({ noToolCalls: false })).toBe(false);
    expect(hasSopScenarioExpectation({ noToolCalls: true })).toBe(true);
    expect(hasSopScenarioExpectation({ conceptNone: false })).toBe(true);
    expect(hasSopScenarioExpectation({ turnEnd: 'answered' })).toBe(true);
    expect(hasSopScenarioExpectation({ cases: [{ concept: 'c' }] })).toBe(true);
  });

  it.each<[string, SopScenarioExpectedCase, boolean]>([
    ['아무것도 적지 않음', {}, false],
    ['값이 undefined 뿐', { status: undefined }, false],
    ['받은 값이 비어 있음', { collected: {} }, false],
    ['개념만', { concept: 'c' }, true],
    ['개념 없음', { concept: null }, true],
    ['되묻는 값이 없음', { asks: [] }, true],
    ['선택지가 없음', { options: [] }, true],
    ['받았는지만 봄', { collected: { 주문번호: {} } }, true],
  ])(
    '요청 건에 적은 항목이 있어야 기대로 센다: %s',
    (_name, item, expected) => {
      expect(hasSopScenarioExpectation({ cases: [item] })).toBe(expected);
      expect(hasSopScenarioExpectation({ cases: [{}, item, {}] })).toBe(
        expected,
      );
    },
  );

  it('견줄 때 끝의 빈 요청 건만 빼고 중간의 빈 요청 건은 자리를 지킨다', () => {
    const cases = [{}, { status: 'done' as const }, {}, { collected: {} }];
    expect(comparableSopScenarioExpect({ turnEnd: 'asking', cases })).toEqual({
      turnEnd: 'asking',
      cases: [{}, { status: 'done' }],
    });
    expect(comparableSopScenarioExpect(undefined)).toEqual({ cases: [] });
  });
});
