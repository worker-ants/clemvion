import { queryStub, rejectionOf } from './__test-utils__/query-stub';
import {
  checkShareTargetChange,
  type ShareTargetChange,
  writeShareTargetChange,
} from './shared-procedure-book-template-targets';

const TEMPLATE = '00000000-0000-4000-8000-0000000000c1';
const OWNER_WS = '00000000-0000-4000-8000-000000000001';
const USER = '00000000-0000-4000-8000-0000000000a1';

const CURRENT = 'SELECT workspace_id AS "workspaceId"';
const ROLES = 'JOIN workspace_member m';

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
  ]);
  const scope = {
    manager,
    templateId: TEMPLATE,
    workspaceId: OWNER_WS,
    userId: USER,
  };
  return {
    calls,
    check: (add?: string[], remove?: string[]): Promise<ShareTargetChange> =>
      checkShareTargetChange(add, remove, scope),
    roleQueries: () => calls.filter((call) => call.sql.includes(ROLES)),
  };
}
const editorOf = (ids: string[]): Record<string, string> =>
  Object.fromEntries(ids.map((id) => [id, 'editor']));

describe('checkShareTargetChange', () => {
  it('실제로 바뀌는 것만 고른다. 이미 있는 대상 · 없는 대상 · 지금 워크스페이스는 무시한다', async () => {
    const t = setUp([ws(1), ws(2)], editorOf([ws(3)]));
    expect(
      await t.check([ws(1), ws(3), OWNER_WS], [ws(2), ws(9), OWNER_WS]),
    ).toEqual({ added: [ws(3)], removed: [ws(2)] });
    // 이미 있는 대상과 지금 워크스페이스의 역할은 보지 않는다
    expect(t.roleQueries().map((call) => call.params)).toEqual([
      [[ws(3)], USER],
    ]);
  });

  it('겹친 값과 대문자로 적은 값은 하나로 본다', async () => {
    const t = setUp([ws(1)], editorOf([ws(2)]));
    expect(
      await t.check(
        [ws(2), ws(2).toUpperCase(), ws(1).toUpperCase()],
        undefined,
      ),
    ).toEqual({ added: [ws(2)], removed: [] });
  });

  it('바꿀 것을 주지 않으면 아무것도 조회하지 않는다', async () => {
    const t = setUp([ws(1)]);
    expect(await t.check()).toEqual({ added: [], removed: [] });
    expect(await t.check([], [])).toEqual({ added: [], removed: [] });
    expect(t.calls).toHaveLength(0);
  });

  it('빼기만 하면 역할을 보지 않는다', async () => {
    const t = setUp([ws(1)]);
    expect(await t.check(undefined, [ws(1)])).toEqual({
      added: [],
      removed: [ws(1)],
    });
    expect(t.roleQueries()).toHaveLength(0);
  });

  it.each(['editor', 'admin', 'owner'])(
    '대상 워크스페이스에서 %s 면 더할 수 있다',
    async (role) => {
      const t = setUp([], { [ws(1)]: role });
      expect((await t.check([ws(1)])).added).toEqual([ws(1)]);
    },
  );

  it('뷰어거나 속하지 않은 워크스페이스는 422 이고 어긋난 것을 가르지 않고 모두 싣는다. 역할은 한 번에 조회한다', async () => {
    const t = setUp([], { [ws(1)]: 'editor', [ws(2)]: 'viewer' });
    expect(await rejectionOf(t.check([ws(1), ws(2), ws(3)]))).toMatchObject({
      status: 422,
      body: {
        code: 'PROCEDURE_BOOK_SHARED_TEMPLATE_TARGET_NOT_ALLOWED',
        details: { workspaceIds: [ws(2), ws(3)] },
      },
    });
    expect(t.roleQueries()).toHaveLength(1);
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
      expect((await full.check([ws(50)])).added).toEqual([ws(50)]);

      const over = setUp(range(49), editorOf(range(2, 50)));
      expect(await rejectionOf(over.check(range(2, 50)))).toMatchObject(
        LIMIT_EXCEEDED,
      );
      expect(over.roleQueries()).toHaveLength(0);
    });

    it('더하기와 빼기를 함께 적용한 뒤의 수로 본다', async () => {
      const t = setUp(range(50), editorOf([ws(51)]));
      expect(await t.check([ws(51)], [ws(1)])).toEqual({
        added: [ws(51)],
        removed: [ws(1)],
      });
    });

    it('이미 있는 대상을 더하거나 없는 대상을 빼는 것은 세지 않는다', async () => {
      const t = setUp(range(50), editorOf([ws(51)]));
      expect(await t.check([ws(1)])).toEqual({ added: [], removed: [] });
      expect(await rejectionOf(t.check([ws(51)], [ws(99)]))).toMatchObject(
        LIMIT_EXCEEDED,
      );
    });
  });
});

describe('writeShareTargetChange', () => {
  const write = async (change: ShareTargetChange) => {
    const { manager, calls } = queryStub([
      ['DELETE FROM procedure_book_shared_template_target', () => [[], 1]],
      ['INSERT INTO procedure_book_shared_template_target', () => []],
    ]);
    await writeShareTargetChange(change, {
      manager,
      templateId: TEMPLATE,
      workspaceId: OWNER_WS,
      userId: USER,
    });
    return calls;
  };

  it('더할 것과 뺄 것을 한 문장씩 쓰고 더한 사람을 남긴다', async () => {
    const calls = await write({ added: range(2), removed: [ws(9)] });
    expect(calls.map((call) => call.params)).toEqual([
      [TEMPLATE, [ws(9)]],
      [TEMPLATE, range(2), USER],
    ]);
  });

  it('바뀌는 것이 없으면 쓰지 않는다', async () => {
    expect(await write({ added: [], removed: [] })).toHaveLength(0);
  });
});
