import type { EntityManager } from 'typeorm';
import { loadExistingProcedureBookIds } from './procedure-book-lookup';

const WS = '99999999-9999-4999-8999-999999999999';
const BOOK = '66666666-6666-4666-8666-666666666666';
const MISSING = '33333333-3333-4333-8333-333333333333';
const NIL = '00000000-0000-0000-0000-000000000000';

function makeRunner(rows: Array<{ id: string }>) {
  const query = jest.fn(async (_sql: string, _params?: unknown[]) => rows);
  // `EntityManager.query` 는 반환형이 제네릭이라 mock 을 그대로 넘기지 못한다.
  return { query } as unknown as Pick<EntityManager, 'query'> & {
    query: typeof query;
  };
}

describe('loadExistingProcedureBookIds', () => {
  it('워크스페이스 안에서 한 번에 조회하고 있는 id 만 돌려준다', async () => {
    const runner = makeRunner([{ id: BOOK }]);
    const found = await loadExistingProcedureBookIds(runner, WS, [
      BOOK,
      MISSING,
      BOOK,
    ]);
    expect(found).toEqual(new Set([BOOK]));
    expect(runner.query).toHaveBeenCalledTimes(1);
    const [sql, params] = runner.query.mock.calls[0];
    expect(sql.replace(/\s+/g, ' ')).toBe(
      'SELECT id FROM procedure_book WHERE id = ANY($1::uuid[]) AND workspace_id = $2',
    );
    expect(params).toEqual([[BOOK, MISSING], WS]);
  });

  it('UUID 모양이 아닌 값은 쿼리에 넣지 않고 nil UUID 는 넣는다', async () => {
    const runner = makeRunner([]);
    expect(
      await loadExistingProcedureBookIds(runner, WS, ['not-a-uuid', '', NIL]),
    ).toEqual(new Set());
    expect(runner.query.mock.calls[0][1]).toEqual([[NIL], WS]);
  });

  it.each<[string, string[]]>([
    ['빈 목록', []],
    ['UUID 모양이 아닌 값뿐인 목록', ['not-a-uuid', '']],
  ])('%s 이면 쿼리를 보내지 않는다', async (_label, ids) => {
    const runner = makeRunner([{ id: BOOK }]);
    expect(await loadExistingProcedureBookIds(runner, WS, ids)).toEqual(
      new Set(),
    );
    expect(runner.query).not.toHaveBeenCalled();
  });
});
