import type { EntityManager } from 'typeorm';
import type { SopTraceEventInsert } from '../../sop/trace';
import { sopTraceWriteOf } from './sop-agent-engine';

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

describe('sopTraceWriteOf (CLE-SOP-EVAL-TRACE 「저장 시점」)', () => {
  it.each([
    ['반환이 없음', undefined],
    ['내부 필드가 없음', { output: {} }],
    ['행이 비었음', { _sopTraceRows: [] }],
    ['배열이 아님', { _sopTraceRows: 'x' }],
  ])('%s 이면 쓰기가 없다', (_label, result) => {
    expect(sopTraceWriteOf(result)).toBeUndefined();
  });

  it('행이 있으면 넘겨받은 트랜잭션 manager 로 sop_trace_event 에 넣는다', async () => {
    const write = sopTraceWriteOf({ output: {}, _sopTraceRows: [ROW] })!;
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
    const write = sopTraceWriteOf({ _sopTraceRows: [ROW] })!;
    const { manager, query } = txManager(false);

    await expect(write(manager)).rejects.toThrow('트랜잭션 안에서만');
    expect(query).not.toHaveBeenCalled();
  });
});
