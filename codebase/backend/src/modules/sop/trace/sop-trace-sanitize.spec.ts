import { sanitizeSopTraceData } from './sop-trace-sanitize';
import { SOP_TRACE_STRING_LIMIT } from './sop-trace-event.types';

describe('sanitizeSopTraceData — 자르기', () => {
  it('2,000자를 넘는 문자열만 자르고 그 경로를 truncated 에 적는다', () => {
    const long = 'ㄱ'.repeat(SOP_TRACE_STRING_LIMIT + 5);
    const exact = 'ㄴ'.repeat(SOP_TRACE_STRING_LIMIT);
    const out = sanitizeSopTraceData({
      input: { kind: 'message', text: long },
      args: { memo: { value: exact, source: 'user' } },
      calls: [{ operation: 'GET /a' }, { operation: long }],
    });

    expect((out.input as { text: string }).text).toBe(
      'ㄱ'.repeat(SOP_TRACE_STRING_LIMIT),
    );
    expect((out.args as { memo: { value: string } }).memo.value).toBe(exact);
    expect((out.calls as { operation: string }[])[1].operation).toHaveLength(
      SOP_TRACE_STRING_LIMIT,
    );
    expect(out.truncated).toEqual(['input.text', 'calls[1].operation']);
  });

  it('코드 포인트로 세어 서로게이트 쌍을 가르지 않는다', () => {
    const emoji = '😀'.repeat(SOP_TRACE_STRING_LIMIT + 1);
    const out = sanitizeSopTraceData({ text: emoji });

    const text = out.text as string;
    expect(Array.from(text)).toHaveLength(SOP_TRACE_STRING_LIMIT);
    expect(text).toBe('😀'.repeat(SOP_TRACE_STRING_LIMIT));
    expect(out.truncated).toEqual(['text']);
  });

  it('UTF-16 길이는 한도를 넘어도 코드 포인트가 한도 이하면 자르지 않는다', () => {
    const emoji = '😀'.repeat(SOP_TRACE_STRING_LIMIT);
    const out = sanitizeSopTraceData({ text: emoji });

    expect(out.text).toBe(emoji);
    expect(out).not.toHaveProperty('truncated');
  });

  it('자른 것이 없으면 truncated 를 싣지 않고 입력을 바꾸지 않는다', () => {
    const data = { reason: 'completed', stages: { reply: 3 }, list: [1, 'a'] };
    const before = structuredClone(data);
    const out = sanitizeSopTraceData(data);

    expect(out).toEqual(before);
    expect(out).not.toHaveProperty('truncated');
    expect(data).toEqual(before);
  });

  it('잘라도 입력 객체는 그대로 둔다', () => {
    const data = { text: 'x'.repeat(SOP_TRACE_STRING_LIMIT + 1) };
    sanitizeSopTraceData(data);

    expect(data.text).toHaveLength(SOP_TRACE_STRING_LIMIT + 1);
  });
});

describe('sanitizeSopTraceData — 자격 증명 가림', () => {
  it('문자열 속 Bearer 토큰과 자격 증명 이름 키의 값을 가린다', () => {
    const out = sanitizeSopTraceData({
      text: '토큰은 Bearer sk-live-abc123.DEF-456 입니다',
      args: {
        apiKey: { value: 'plain-key-value', source: 'user' },
        orderNo: { value: 'A100', source: 'user' },
      },
    });

    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain('sk-live-abc123.DEF-456');
    expect(serialized).not.toContain('plain-key-value');
    expect((out.args as { orderNo: { value: string } }).orderNo.value).toBe(
      'A100',
    );
  });

  it('가린 뒤에 자르므로 한도 경계에 걸친 JWT 도 남지 않는다', () => {
    const header = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9';
    const jwt = `${header}.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U`;
    // 먼저 자르면 페이로드가 5자만 남아 JWT 패턴(각 10자 이상)에 걸리지 않는다.
    const prefix = 'a'.repeat(SOP_TRACE_STRING_LIMIT - header.length - 7) + ' ';
    const out = sanitizeSopTraceData({ text: `${prefix}${jwt} 끝` });

    expect(out.text as string).not.toContain(header);
  });
});
