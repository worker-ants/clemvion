import type { EntityManager } from 'typeorm';
import type { SopTraceEventInsert } from '../../sop/trace';
import { sopTraceRecordOf } from './sop-agent-engine';

const ROW: SopTraceEventInsert = {
  workspaceId: 'ws-1',
  workflowId: 'wf-1',
  executionId: 'exec-1',
  nodeExecutionId: 'ne-1',
  nodeId: 'node-1',
  sessionId: 'session-1',
  turnIndex: 1,
  caseId: null,
  bookId: 'book-1',
  bookVersion: 3,
  type: 'node_end',
  data: { port: 'completed', cases: [], turns: 1 },
  at: new Date('2026-12-10T00:00:00.000Z'),
};

function txManager(active: boolean): {
  manager: EntityManager;
  query: jest.Mock;
} {
  const query = jest.fn((sql: string) =>
    Promise.resolve(sql.includes('nextval') ? [{ id: '41' }] : []),
  );
  return {
    manager: {
      queryRunner: { isTransactionActive: active },
      query,
    } as unknown as EntityManager,
    query,
  };
}

describe('sopTraceRecordOf (CLE-SOP-EVAL-TRACE 「저장 시점」 「실시간 전달」)', () => {
  it.each([
    ['반환이 없음', undefined],
    ['내부 필드가 없음', { output: {} }],
    ['행이 비었음', { _sopTraceRows: [] }],
    ['배열이 아님', { _sopTraceRows: 'x' }],
  ])('%s 이면 기록이 없다', (_label, result) => {
    expect(sopTraceRecordOf(result)).toBeUndefined();
  });

  it('행이 있으면 넘겨받은 트랜잭션 manager 로 sop_trace_event 에 넣는다', async () => {
    const { write } = sopTraceRecordOf({ output: {}, _sopTraceRows: [ROW] })!;
    const { manager, query } = txManager(true);

    await write(manager);

    const insert = query.mock.calls.find(([sql]) =>
      String(sql).includes('INSERT INTO sop_trace_event'),
    );
    expect(insert).toBeDefined();
    expect(insert![1]).toEqual(
      expect.arrayContaining(['41', 'exec-1', 'ne-1', 'session-1', 'node_end']),
    );
  });

  it('활성 트랜잭션이 아닌 manager 로는 넣지 않고 던진다', async () => {
    const record = sopTraceRecordOf({ _sopTraceRows: [ROW] })!;
    const { manager, query } = txManager(false);

    await expect(record.write(manager)).rejects.toThrow('트랜잭션 안에서만');
    expect(query).not.toHaveBeenCalled();
    // 넣지 못했으므로 보낼 것도 없다.
    expect(record.payloadAfterCommit()).toBeNull();
  });

  it('쓰기 전에는 발행 페이로드가 없다', () => {
    expect(
      sopTraceRecordOf({ _sopTraceRows: [ROW] })!.payloadAfterCommit(),
    ).toBeNull();
  });

  it('쓰기가 끝나면 넣을 때 매긴 id 로 execution.sop_trace 페이로드를 만든다', async () => {
    const second: SopTraceEventInsert = {
      ...ROW,
      type: 'reply',
      caseId: 'c1',
      data: { text: '취소했습니다.' },
      at: new Date('2026-12-10T00:00:01.500Z'),
    };
    const record = sopTraceRecordOf({ _sopTraceRows: [ROW, second] })!;
    const query = jest.fn((sql: string) =>
      Promise.resolve(
        sql.includes('nextval') ? [{ id: '41' }, { id: '42' }] : [],
      ),
    );

    await record.write({
      queryRunner: { isTransactionActive: true },
      query,
    } as unknown as EntityManager);

    expect(record.payloadAfterCommit()).toEqual({
      nodeId: 'node-1',
      nodeExecutionId: 'ne-1',
      sessionId: 'session-1',
      events: [
        {
          id: 41,
          type: 'node_end',
          turnIndex: 1,
          caseId: null,
          bookId: 'book-1',
          bookVersion: 3,
          at: '2026-12-10T00:00:00.000Z',
          data: { port: 'completed', cases: [], turns: 1 },
        },
        {
          id: 42,
          type: 'reply',
          turnIndex: 1,
          caseId: 'c1',
          bookId: 'book-1',
          bookVersion: 3,
          at: '2026-12-10T00:00:01.500Z',
          data: { text: '취소했습니다.' },
        },
      ],
    });
  });

  it('트랜잭션을 다시 돌리면 마지막으로 넣은 id 로만 발행한다', async () => {
    const record = sopTraceRecordOf({ _sopTraceRows: [ROW] })!;
    let next = 41;
    const query = jest.fn((sql: string) =>
      Promise.resolve(sql.includes('nextval') ? [{ id: String(next++) }] : []),
    );
    const manager = {
      queryRunner: { isTransactionActive: true },
      query,
    } as unknown as EntityManager;

    await record.write(manager);
    await record.write(manager);

    expect(record.payloadAfterCommit()!.events.map((e) => e.id)).toEqual([42]);
  });

  it('다시 돈 쓰기가 실패하면 앞서 받은 id 로 발행하지 않는다', async () => {
    const record = sopTraceRecordOf({ _sopTraceRows: [ROW] })!;
    const ok = txManager(true);
    await record.write(ok.manager);
    expect(record.payloadAfterCommit()).not.toBeNull();

    const failing = {
      queryRunner: { isTransactionActive: true },
      query: jest.fn(() => Promise.reject(new Error('deadlock'))),
    } as unknown as EntityManager;
    await expect(record.write(failing)).rejects.toThrow('deadlock');

    expect(record.payloadAfterCommit()).toBeNull();
  });
});
