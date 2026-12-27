import { MAX_REDACT_DEPTH } from '../../../shared/utils/sanitize-error-message';
import type { SopTraceEvent } from '../runner/sop-runner.ports';
import { SopTraceCollector } from './sop-trace-collector';
import {
  SOP_TRACE_ARRAY_LIMIT,
  SOP_TRACE_DATA_BYTE_LIMIT,
  SOP_TRACE_STRING_LIMIT,
} from './sop-trace-event.types';

const CTX = {
  workspaceId: '00000000-0000-4000-8000-0000000000a1',
  workflowId: '00000000-0000-4000-8000-0000000000a2',
  sessionId: '00000000-0000-4000-8000-0000000000a3',
};

function event(
  type: SopTraceEvent['type'],
  data: Record<string, unknown>,
  overrides: Partial<SopTraceEvent> = {},
): SopTraceEvent {
  return {
    type,
    executionId: 'ex-1',
    nodeId: 'node-1',
    nodeExecutionId: 'nx-1',
    turnIndex: 2,
    caseId: null,
    bookId: 'book-1',
    bookVersion: 4,
    at: '2026-12-10T09:00:00.125Z',
    data,
    ...overrides,
  };
}

describe('SopTraceCollector', () => {
  it('runner 이벤트와 node_end 를 받은 순서대로 저장 행으로 바꾸고 버퍼를 비운다', () => {
    const collector = new SopTraceCollector();
    collector.emit(
      event('turn_start', { input: { kind: 'message', text: '안녕' } }),
    );
    collector.emit(
      event('case', { status: 'active', prev: null }, { caseId: 'c1' }),
    );
    collector.nodeEnd({
      executionId: 'ex-1',
      nodeId: 'node-1',
      nodeExecutionId: 'nx-1',
      turnIndex: 2,
      bookId: 'book-1',
      bookVersion: 4,
      at: new Date('2026-12-10T09:00:01.000Z'),
      data: {
        port: 'completed',
        handoffReason: undefined,
        cases: [{ caseId: 'c1', status: 'done' }],
        turns: 2,
      },
    });

    const rows = collector.takeRows(CTX);

    expect(rows.map((row) => row.type)).toEqual([
      'turn_start',
      'case',
      'node_end',
    ]);
    expect(rows[1]).toEqual({
      ...CTX,
      executionId: 'ex-1',
      nodeExecutionId: 'nx-1',
      nodeId: 'node-1',
      turnIndex: 2,
      caseId: 'c1',
      bookId: 'book-1',
      bookVersion: 4,
      type: 'case',
      data: { status: 'active', prev: null },
      at: new Date('2026-12-10T09:00:00.125Z'),
    });
    expect(rows[2].caseId).toBeNull();
    expect(rows[2].data).toEqual({
      port: 'completed',
      cases: [{ caseId: 'c1', status: 'done' }],
      turns: 2,
    });
    expect(collector.events).toHaveLength(0);
    expect(collector.takeRows(CTX)).toEqual([]);
  });

  it('남긴 뒤 runner 가 data 의 객체를 바꿔도 버퍼의 이벤트는 그대로다', () => {
    const collector = new SopTraceCollector();
    const offered = ['A100'];
    collector.emit(event('acquire', { field: 'orderNo', offered }));
    offered.push('A200');

    expect(collector.events[0].data.offered).toEqual(['A100']);
  });

  it('저장 행의 data 는 자격 증명을 가리고 2,000자에서 자른 값이다', () => {
    const collector = new SopTraceCollector();
    collector.emit(
      event('reply', {
        text: `Bearer sk-live-abc123.DEF-456 ${'x'.repeat(SOP_TRACE_STRING_LIMIT)}`,
      }),
    );

    const [row] = collector.takeRows(CTX);
    const text = row.data.text as string;
    expect(text).not.toContain('sk-live-abc123.DEF-456');
    expect(Array.from(text)).toHaveLength(SOP_TRACE_STRING_LIMIT);
    expect(row.data.truncated).toEqual(['text']);
  });

  it('이름이 자격 증명을 뜻하는 필요 값과 도구 입력을 가린다', () => {
    const collector = new SopTraceCollector();
    const acquire = event('acquire', {
      field: '회원 비밀번호',
      resolver: 'user',
      ok: true,
      source: 'user',
      value: 'hunter2',
    });
    collector.emit(acquire);
    collector.emit(
      event('tool_call', {
        contractId: 'login',
        args: {
          비밀번호: { value: 'hunter2', source: 'user' },
          password: { value: 'hunter2', source: 'user' },
          주문번호: { value: 'A100', source: 'user' },
        },
      }),
    );

    const rows = collector.takeRows(CTX);
    expect(rows.map((row) => row.data)).toEqual([
      {
        field: '회원 비밀번호',
        resolver: 'user',
        ok: true,
        source: 'user',
        value: '***',
      },
      {
        contractId: 'login',
        args: {
          비밀번호: { value: '***', source: 'user' },
          // 공용 마스킹도 아는 이름은 그 마스킹이 통째로 가린다.
          password: '***',
          주문번호: { value: 'A100', source: 'user' },
        },
      },
    ]);
    // 실행기가 들고 있는 값은 바꾸지 않는다.
    expect(acquire.data.value).toBe('hunter2');
  });

  it('저장하지 못하는 글자를 고친 뒤에 가린다', () => {
    const collector = new SopTraceCollector();
    collector.emit(event('reply', { text: 'Bearer abcdef\0ghijkl \uD800' }));
    collector.emit(event('acquire', { field: '비밀\0번호', value: 'hunter2' }));

    const [reply, acquire] = collector.takeRows(CTX);
    expect(reply.data.text).not.toMatch(/abcdef|ghijkl|\0/);
    expect(reply.data.text).toContain('\uFFFD');
    expect(acquire.data).toEqual({ field: '비밀번호', value: '***' });
  });

  it('고객이 아주 깊은 값을 보내도 저장 행을 만든다', () => {
    const deep = JSON.parse(
      `${'['.repeat(50_000)}${']'.repeat(50_000)}`,
    ) as unknown;
    const collector = new SopTraceCollector();
    collector.emit(event('turn_start', { input: { changes: { 메모: deep } } }));

    const [row] = collector.takeRows(CTX);
    // `data` 아래로 공용 마스킹이 살피는 깊이까지만 남는다.
    let value = (row.data.input as { changes: { 메모: unknown } }).changes.메모;
    let depth = 3;
    while (Array.isArray(value)) {
      value = (value as unknown[])[0];
      depth += 1;
    }
    expect({ value, depth }).toEqual({ value: '***', depth: MAX_REDACT_DEPTH });
  });

  it('저장 행의 data 에는 배열 50개 상한과 16 KiB 상한도 걸린다', () => {
    const collector = new SopTraceCollector();
    const rows = Array.from(
      { length: SOP_TRACE_ARRAY_LIMIT + 10 },
      (_, i) => i,
    );
    const parts = Array.from({ length: 10 }, (_, i) => 'x'.repeat(1_900 + i));
    collector.emit(event('candidates', { rows, parts, note: 'keep' }));

    const [row] = collector.takeRows(CTX);
    expect(row.data.rows).toHaveLength(SOP_TRACE_ARRAY_LIMIT);
    expect(row.data.parts).toBeUndefined();
    expect(row.data.note).toBe('keep');
    expect(row.data.truncated).toEqual(['rows', 'parts']);
    expect(
      Buffer.byteLength(JSON.stringify(row.data), 'utf8'),
    ).toBeLessThanOrEqual(SOP_TRACE_DATA_BYTE_LIMIT);
  });

  it('절차집 승인 버전이 없는 이벤트가 있으면 행을 만들지 않고 던진다', () => {
    const collector = new SopTraceCollector();
    collector.emit(
      event('turn_start', {}, { bookId: null, bookVersion: null }),
    );

    expect(() => collector.takeRows(CTX)).toThrow(/절차집 승인 버전이 없다/);
  });

  it('takeRows 가 던지면 버퍼는 그대로 남는다', () => {
    const collector = new SopTraceCollector();
    collector.emit(event('turn_start', {}));
    collector.emit(event('case', {}, { bookId: null, bookVersion: null }));

    expect(() => collector.takeRows(CTX)).toThrow(/절차집 승인 버전이 없다/);
    expect(collector.events.map((item) => item.type)).toEqual([
      'turn_start',
      'case',
    ]);
  });

  it('discard 는 저장하지 않을 턴의 버퍼를 버린다', () => {
    const collector = new SopTraceCollector();
    collector.emit(event('turn_start', {}));
    collector.discard();

    expect(collector.takeRows(CTX)).toEqual([]);
  });
});
