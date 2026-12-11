import type { SopTraceEventEntry } from './sop-trace-event.entity';
import type { SopTraceEventInsert } from './sop-trace-event.types';
import {
  sopTraceIdToNumber,
  toSopTraceEventView,
  toSopTracePayload,
} from './sop-trace-event.view';

const ROW: SopTraceEventInsert = {
  workspaceId: 'ws-1',
  workflowId: 'wf-1',
  executionId: 'exec-1',
  nodeExecutionId: 'ne-1',
  nodeId: 'node-1',
  sessionId: 'session-1',
  turnIndex: 2,
  caseId: 'c1',
  bookId: 'book-1',
  bookVersion: 3,
  type: 'reply',
  data: { text: '안녕하세요' },
  at: new Date('2026-12-11T00:00:00.000Z'),
};

describe('sop-trace-event.view', () => {
  it('sopTraceIdToNumber 는 bigint 문자열을 숫자로 바꾼다', () => {
    expect(sopTraceIdToNumber('42')).toBe(42);
  });

  describe('toSopTracePayload', () => {
    it('행이 없으면 null 이다', () => {
      expect(toSopTracePayload([], [])).toBeNull();
    });

    it('행 수와 id 수가 다르면 null 이다', () => {
      expect(toSopTracePayload([ROW, ROW], ['1'])).toBeNull();
      expect(toSopTracePayload([ROW], ['1', '2'])).toBeNull();
    });

    it('묶음 필드는 첫 행에서 읽고 id 는 행 순서대로 붙인다', () => {
      const payload = toSopTracePayload(
        [ROW, { ...ROW, type: 'acquire', data: { field: 'a' } }],
        ['7', '8'],
      );
      expect(payload).toEqual({
        nodeId: 'node-1',
        nodeExecutionId: 'ne-1',
        sessionId: 'session-1',
        events: [
          {
            id: 7,
            type: 'reply',
            turnIndex: 2,
            caseId: 'c1',
            bookId: 'book-1',
            bookVersion: 3,
            at: '2026-12-11T00:00:00.000Z',
            data: { text: '안녕하세요' },
          },
          expect.objectContaining({ id: 8, type: 'acquire' }),
        ],
      });
    });
  });

  it('toSopTraceEventView 는 저장 행을 조회 API 이벤트로 바꾼다', () => {
    const entry = {
      id: '9',
      executionId: 'exec-1',
      nodeExecutionId: 'ne-1',
      nodeId: 'node-1',
      sessionId: 'session-1',
      turnIndex: 2,
      caseId: null,
      bookId: 'book-1',
      bookVersion: 3,
      type: 'node_end',
      data: { port: 'completed' },
      at: new Date('2026-12-11T00:00:01.000Z'),
    } as unknown as SopTraceEventEntry;
    expect(toSopTraceEventView(entry)).toEqual({
      id: 9,
      type: 'node_end',
      executionId: 'exec-1',
      nodeId: 'node-1',
      nodeExecutionId: 'ne-1',
      sessionId: 'session-1',
      turnIndex: 2,
      caseId: null,
      bookId: 'book-1',
      bookVersion: 3,
      at: '2026-12-11T00:00:01.000Z',
      data: { port: 'completed' },
    });
  });
});
