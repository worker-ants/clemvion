import type { EntityManager } from 'typeorm';
import { insertSopTraceEvents } from './sop-trace-event.store';
import type { SopTraceEventInsert } from './sop-trace-event.types';

function row(type: SopTraceEventInsert['type']): SopTraceEventInsert {
  return {
    workspaceId: 'ws',
    workflowId: 'wf',
    executionId: 'ex',
    nodeExecutionId: 'nx',
    nodeId: 'node',
    sessionId: 'session',
    turnIndex: 1,
    caseId: null,
    bookId: 'book',
    bookVersion: 1,
    type,
    data: { a: 1 },
    at: new Date('2026-12-10T00:00:00Z'),
  };
}

function managerReturning(ids: string[], active = true) {
  const query = jest.fn(async (sql: string, _params?: unknown[]) =>
    sql.includes('nextval') ? ids.map((id) => ({ id })) : [],
  );
  const manager = {
    queryRunner: { isTransactionActive: active },
    query,
  } as unknown as EntityManager;
  return { manager, query };
}

describe('insertSopTraceEvents', () => {
  it('활성 트랜잭션이 아니면 아무것도 넣지 않고 던진다', async () => {
    const { manager, query } = managerReturning([], false);

    await expect(
      insertSopTraceEvents(manager, [row('turn_start')]),
    ).rejects.toThrow(/트랜잭션 안에서만/);
    expect(query).not.toHaveBeenCalled();
  });

  it('시퀀스에서 받은 id 를 작은 값부터 버퍼 순서대로 붙인다', async () => {
    // 시퀀스 값이 어떤 순서로 와도(문자열 정렬이면 10 이 9 보다 앞선다) 숫자 순서로 붙인다.
    const { manager, query } = managerReturning(['10', '9', '11']);

    const ids = await insertSopTraceEvents(manager, [
      row('turn_start'),
      row('reply'),
      row('turn_end'),
    ]);

    expect(ids).toEqual(['9', '10', '11']);
    const [sql, params = []] = query.mock.calls[1];
    expect(sql).toMatch(/^INSERT INTO sop_trace_event \(id, /);
    expect(params.filter((_, index) => index % 14 === 0)).toEqual([
      '9',
      '10',
      '11',
    ]);
    expect(params.filter((_, index) => index % 14 === 11)).toEqual([
      'turn_start',
      'reply',
      'turn_end',
    ]);
    expect(params[12]).toBe('{"a":1}');
  });

  it('행이 없으면 쿼리하지 않는다', async () => {
    const { manager, query } = managerReturning([]);

    await expect(insertSopTraceEvents(manager, [])).resolves.toEqual([]);
    expect(query).not.toHaveBeenCalled();
  });

  it('500 행이 넘으면 INSERT 를 나누되 id 는 이어서 붙인다', async () => {
    const ids = Array.from({ length: 501 }, (_, index) => String(index + 1));
    const { manager, query } = managerReturning(ids);

    const result = await insertSopTraceEvents(
      manager,
      ids.map(() => row('llm')),
    );

    expect(result).toEqual(ids);
    const inserts = query.mock.calls.filter(([sql]) =>
      (sql as string).startsWith('INSERT'),
    );
    expect(inserts).toHaveLength(2);
    expect(inserts[1][1]?.[0]).toBe('501');
  });
});
