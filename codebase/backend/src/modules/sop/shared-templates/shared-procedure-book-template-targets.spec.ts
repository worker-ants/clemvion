import { queryStub, rejectionOf } from './__test-utils__/query-stub';
import {
  applyShareTargetChange,
  type ShareTargetChange,
} from './shared-procedure-book-template-targets';

const TEMPLATE = '00000000-0000-4000-8000-0000000000c1';
const OWNER_WS = '00000000-0000-4000-8000-000000000001';
const USER = '00000000-0000-4000-8000-0000000000a1';

const CURRENT = 'SELECT workspace_id AS "workspaceId"';
const ROLES = 'JOIN workspace_member m';
const DELETE = 'DELETE FROM procedure_book_shared_template_target';
const INSERT = 'INSERT INTO procedure_book_shared_template_target';

/** 공유 대상으로 쓰는 워크스페이스 ID. 문자가 들어 있어 대소문자를 가릴 수 있다. */
const ws = (n: number): string =>
  `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`;
const range = (count: number, from = 1): string[] =>
  Array.from({ length: count }, (_, index) => ws(from + index));

function setUp(current: string[], roles: Record<string, string> = {}) {
  const { manager, calls } = queryStub([
    [CURRENT, () => current.map((workspaceId) => ({ workspaceId }))],
    [
      ROLES,
      ([ids]) =>
        (ids as string[])
          .filter((id) => roles[id] !== undefined)
          .map((id) => ({ workspaceId: id, role: roles[id] })),
    ],
    [DELETE, () => [[], 1]],
    [INSERT, () => []],
  ]);
  const scope = {
    manager,
    templateId: TEMPLATE,
    workspaceId: OWNER_WS,
    userId: USER,
  };
  return {
    calls,
    apply: (add?: string[], remove?: string[]): Promise<ShareTargetChange> =>
      applyShareTargetChange(add, remove, scope),
    roleQueries: () => calls.filter((call) => call.sql.includes(ROLES)),
    /** 쓴 문장과 매개변수 */
    writes: () =>
      calls
        .filter((call) => /^(DELETE|INSERT)/.test(call.sql))
        .map((call) => [call.sql.slice(0, 6), ...call.params]),
  };
}
const editorOf = (ids: string[]): Record<string, string> =>
  Object.fromEntries(ids.map((id) => [id, 'editor']));

describe('applyShareTargetChange', () => {
  it('실제로 바뀌는 것만 고른다. 이미 있는 대상 · 없는 대상 · 지금 워크스페이스는 무시한다', async () => {
    const t = setUp([ws(1), ws(2)], editorOf([ws(3)]));
    expect(
      await t.apply([ws(1), ws(3), OWNER_WS], [ws(2), ws(9), OWNER_WS]),
    ).toEqual({ added: [ws(3)], removed: [ws(2)] });
    // 고른 것만 한 문장씩 쓰고 더한 사람을 남긴다
    expect(t.writes()).toEqual([
      ['DELETE', TEMPLATE, [ws(2)]],
      ['INSERT', TEMPLATE, [ws(3)], USER],
    ]);
    // 이미 있는 대상과 지금 워크스페이스의 역할은 보지 않는다
    expect(t.roleQueries().map((call) => call.params)).toEqual([
      [[ws(3)], USER],
    ]);
  });

  it('겹친 값과 대문자로 적은 값은 하나로 본다', async () => {
    const t = setUp([ws(1)], editorOf([ws(2)]));
    expect(
      await t.apply(
        [ws(2), ws(2).toUpperCase(), ws(1).toUpperCase()],
        undefined,
      ),
    ).toEqual({ added: [ws(2)], removed: [] });
  });

  it('여러 곳을 더해도 한 문장으로 쓴다', async () => {
    const t = setUp([], editorOf(range(3)));
    await t.apply(range(3));
    expect(t.writes()).toEqual([['INSERT', TEMPLATE, range(3), USER]]);
  });

  it('요청에 적었지만 실제로 바뀌는 것이 없으면 쓰지 않는다', async () => {
    const t = setUp([ws(1)]);
    expect(await t.apply([ws(1)], [ws(9)])).toEqual({ added: [], removed: [] });
    expect(t.writes()).toEqual([]);
  });

  it('바꿀 것을 주지 않으면 아무것도 조회하지 않는다', async () => {
    const t = setUp([ws(1)]);
    expect(await t.apply()).toEqual({ added: [], removed: [] });
    expect(await t.apply([], [])).toEqual({ added: [], removed: [] });
    expect(t.calls).toHaveLength(0);
  });

  it('빼기만 하면 역할을 보지 않는다', async () => {
    const t = setUp([ws(1)]);
    expect(await t.apply(undefined, [ws(1)])).toEqual({
      added: [],
      removed: [ws(1)],
    });
    expect(t.roleQueries()).toHaveLength(0);
  });

  it.each(['editor', 'admin', 'owner'])(
    '대상 워크스페이스에서 %s 면 더할 수 있다',
    async (role) => {
      const t = setUp([], { [ws(1)]: role });
      expect((await t.apply([ws(1)])).added).toEqual([ws(1)]);
    },
  );

  it('뷰어거나 속하지 않은 워크스페이스는 422 이고 어긋난 것을 가르지 않고 모두 싣는다. 역할은 한 번에 조회한다', async () => {
    const t = setUp([], { [ws(1)]: 'editor', [ws(2)]: 'viewer' });
    expect(await rejectionOf(t.apply([ws(1), ws(2), ws(3)]))).toMatchObject({
      status: 422,
      body: {
        code: 'PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_NOT_ALLOWED',
        details: { workspaceIds: [ws(2), ws(3)] },
      },
    });
    expect(t.roleQueries()).toHaveLength(1);
    // 더할 수 있는 대상이 섞여 있어도 쓰지 않는다
    expect(t.writes()).toEqual([]);
    // 지우는 중인 워크스페이스를 기다린 뒤에 본다
    expect(t.roleQueries()[0].sql).toMatch(
      /ORDER BY w\.id FOR KEY SHARE OF w$/,
    );
  });

  describe('상한 50곳', () => {
    const LIMIT_EXCEEDED = {
      status: 422,
      body: {
        code: 'PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_LIMIT_EXCEEDED',
        details: { limit: 50 },
      },
    };

    it('50곳까지는 되고 51번째는 거절한다. 역할을 조회하기 전에 막는다', async () => {
      const full = setUp(range(49), editorOf(range(2, 50)));
      expect((await full.apply([ws(50)])).added).toEqual([ws(50)]);

      const over = setUp(range(49), editorOf(range(2, 50)));
      expect(await rejectionOf(over.apply(range(2, 50)))).toMatchObject(
        LIMIT_EXCEEDED,
      );
      expect(over.roleQueries()).toHaveLength(0);
      expect(over.writes()).toEqual([]);
    });

    it('더하기와 빼기를 함께 적용한 뒤의 수로 본다', async () => {
      const t = setUp(range(50), editorOf([ws(51)]));
      expect(await t.apply([ws(51)], [ws(1)])).toEqual({
        added: [ws(51)],
        removed: [ws(1)],
      });
    });

    it('이미 있는 대상을 더하거나 없는 대상을 빼는 것은 세지 않는다', async () => {
      const t = setUp(range(50), editorOf([ws(51)]));
      expect(await t.apply([ws(1)])).toEqual({ added: [], removed: [] });
      expect(await rejectionOf(t.apply([ws(51)], [ws(99)]))).toMatchObject(
        LIMIT_EXCEEDED,
      );
    });
  });
});
