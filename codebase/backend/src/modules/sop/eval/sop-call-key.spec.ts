import { createHash } from 'node:crypto';
import {
  SOP_CALL_KEY_VOLATILE_KEYS,
  sopCallKey,
  sopCallKeyInput,
  stableForCallKey,
} from './sop-call-key';
import type {
  SopClassifyRequest,
  SopComposeRequest,
  SopExtractRequest,
  SopJudgeRequest,
} from '../runner/sop-runner.ports';

describe('sopCallKey', () => {
  it('{ op, prompt, input } 를 정렬한 JSON 의 sha256 앞 24자다', () => {
    const input = {
      utterance: '노트북이 안 켜져요',
      candidates: [{ label: '전원 불량', id: 'sym.power' }],
      turnId: 't_1',
      skipped: undefined,
    };
    const body =
      '{"input":{"candidates":[{"id":"sym.power","label":"전원 불량"}],"utterance":"노트북이 안 켜져요"},' +
      '"op":"classify","prompt":"63bda6107257"}';
    expect(sopCallKey('classify', '63bda6107257', input)).toBe(
      createHash('sha256').update(body).digest('hex').slice(0, 24),
    );
  });

  it('공식이 바뀌면 이미 기록한 키가 모두 어긋나므로 고정 값으로 지킨다', () => {
    expect(
      sopCallKey('judge', 'abc123', { question: '값이 맞나', value: 1 }),
    ).toBe(
      createHash('sha256')
        .update(
          '{"input":{"question":"값이 맞나","value":1},"op":"judge","prompt":"abc123"}',
        )
        .digest('hex')
        .slice(0, 24),
    );
  });

  it('24자 소문자 16진수다', () => {
    expect(sopCallKey('judge', 'abc', { question: 'q' })).toMatch(
      /^[0-9a-f]{24}$/,
    );
  });

  it('연산 · 프롬프트 해시 · 입력이 하나라도 다르면 키가 다르다', () => {
    const base = sopCallKey('judge', 'aaa', { question: 'q' });
    expect(sopCallKey('extract', 'aaa', { question: 'q' })).not.toBe(base);
    expect(sopCallKey('judge', 'bbb', { question: 'q' })).not.toBe(base);
    expect(sopCallKey('judge', 'aaa', { question: 'r' })).not.toBe(base);
  });
});

describe('stableForCallKey', () => {
  it('매번 달라지는 값(요청 건 id · 턴 id · 시각)을 어느 깊이에서든 뺀다', () => {
    expect(SOP_CALL_KEY_VOLATILE_KEYS).toEqual([
      'caseId',
      'turnId',
      'at',
      'createdAt',
      'updatedAt',
    ]);
    expect(
      stableForCallKey({
        caseId: 'c1',
        a: { turnId: 't', at: 'x', keep: 1 },
        list: [{ createdAt: 1, updatedAt: 2, v: 'y' }],
      }),
    ).toEqual({ a: { keep: 1 }, list: [{ v: 'y' }] });
  });

  it('값이 undefined 인 키를 빼고 null 은 남긴다', () => {
    expect(stableForCallKey({ a: undefined, b: null })).toEqual({ b: null });
  });

  it('객체 키를 정렬하고 배열 순서는 그대로 둔다', () => {
    const out = stableForCallKey({ b: 1, a: [3, 1, 2] });
    expect(Object.keys(out as object)).toEqual(['a', 'b']);
    expect((out as { a: number[] }).a).toEqual([3, 1, 2]);
  });

  it('키는 실행 환경 로캘과 상관없이 UTF-16 코드 단위 순서로 정렬한다', () => {
    const out = stableForCallKey({ 가: 1, alpha: 2, Zeta: 3, _x: 4, 나: 5 });
    expect(Object.keys(out as object)).toEqual([
      'Zeta',
      '_x',
      'alpha',
      '가',
      '나',
    ]);
  });
});

describe('sopCallKeyInput', () => {
  const history = [
    { role: 'customer' as const, text: '노트북이 안 켜져요' },
    { role: 'agent' as const, text: '주문번호를 알려 주세요' },
    { role: 'customer' as const, text: '교환', input: 'choice' as const },
  ];

  it('분류 후보를 id 순서로 정렬하고 대화 이력은 역할과 본문만 넣는다', () => {
    const request: SopClassifyRequest = {
      purpose: 'concept',
      utterance: '노트북이 안 켜져요',
      history,
      candidates: [
        { id: 'sym.power', label: '전원 불량' },
        { id: 'NONE', label: '해당 없음', primaryOnly: true },
        { id: 'inq.return', label: '반품 문의', description: '반품' },
      ],
      multi: true,
    };
    const input = sopCallKeyInput('classify', request) as {
      candidates: { id: string }[];
      history: unknown[];
    };
    expect(input.candidates.map((c) => c.id)).toEqual([
      'NONE',
      'inq.return',
      'sym.power',
    ]);
    expect(input.history).toEqual([
      { role: 'customer', text: '노트북이 안 켜져요' },
      { role: 'agent', text: '주문번호를 알려 주세요' },
      { role: 'customer', text: '교환' },
    ]);
    // 요청은 바꾸지 않는다
    expect(request.candidates[0].id).toBe('sym.power');
    expect(request.history[2]).toHaveProperty('input', 'choice');
  });

  it('후보 순서만 다른 분류 요청은 같은 키다', () => {
    const a: SopClassifyRequest = {
      purpose: 'procedure',
      utterance: '반품',
      history: [],
      candidates: [
        { id: 'b', label: 'B' },
        { id: 'a', label: 'A' },
      ],
      multi: false,
    };
    const b = { ...a, candidates: [...a.candidates].reverse() };
    expect(sopCallKey('classify', 'h', sopCallKeyInput('classify', a))).toBe(
      sopCallKey('classify', 'h', sopCallKeyInput('classify', b)),
    );
  });

  it('받은 값은 값과 출처만 넣는다', () => {
    const request: SopComposeRequest = {
      purpose: 'reply',
      materials: {
        cases: [
          {
            caseId: 'c_01',
            values: {
              주문번호: {
                value: 'A1001',
                source: 'api',
                evidence: null,
                needsReview: false,
              },
              메모: {
                value: '하자',
                source: 'llm-composed',
                needsReview: true,
              },
            },
          },
        ],
      },
      history: [],
      lastCustomerMessage: null,
    };
    expect(sopCallKeyInput('compose', request)).toEqual(
      stableForCallKey({
        purpose: 'reply',
        materials: {
          cases: [
            {
              values: {
                주문번호: { value: 'A1001', source: 'api' },
                메모: { value: '하자', source: 'llm-composed' },
              },
            },
          ],
        },
        history: [],
        lastCustomerMessage: null,
      }),
    );
  });

  it('출처 태그가 아닌 source 를 가진 객체는 줄이지 않는다', () => {
    const request: SopJudgeRequest = {
      purpose: 'semantic_value',
      question: '값이 맞나',
      value: { value: 1, source: 'manual', extra: true },
      utterance: 'u',
      history: [],
      focus: { conceptLabel: '전원 불량' },
    };
    expect(
      (sopCallKeyInput('judge', request) as { value: unknown }).value,
    ).toEqual({ extra: true, source: 'manual', value: 1 });
  });

  it('추출 요청은 필드 순서를 그대로 둔다', () => {
    const request: SopExtractRequest = {
      utterance: 'u',
      history: [],
      fields: [
        { name: '나', type: { kind: 'string' } },
        { name: '가', type: { kind: 'string' } },
      ],
      focus: { conceptLabel: 'c' },
    };
    const input = sopCallKeyInput('extract', request) as {
      fields: { name: string }[];
    };
    expect(input.fields.map((f) => f.name)).toEqual(['나', '가']);
  });
});
