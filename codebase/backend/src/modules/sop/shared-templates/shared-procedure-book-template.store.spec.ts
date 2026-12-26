import { normalizeProcedureBookDefinition } from '../book';
import { queryStub, rejectionOf } from './__test-utils__/query-stub';
import {
  deletePublishedTemplate,
  findPublishVersionOfBook,
  insertSharedTemplate,
  leaveSharedTemplate,
  lockPublishedTemplate,
  lockUsableSharedTemplate,
  republishSharedTemplate,
  type SharedTemplatePublication,
} from './shared-procedure-book-template.store';

const TEMPLATE = '00000000-0000-4000-8000-0000000000c1';
const WS = '00000000-0000-4000-8000-000000000001';
const BOOK = '00000000-0000-4000-8000-0000000000b1';
const USER = '00000000-0000-4000-8000-0000000000a1';

const NOT_FOUND = { status: 404, body: { code: 'RESOURCE_NOT_FOUND' } };

function publication(): SharedTemplatePublication {
  const normalized = normalizeProcedureBookDefinition({
    formatVersion: 1,
    tools: [
      {
        id: 'products.get',
        type: 'read',
        binding: {
          service: 'cafe24',
          operation: 'product_get',
          params: { product_no: '1' },
        },
      },
      {
        id: 'exchange.start',
        type: 'create',
        binding: { service: 'workflow', operation: '교환 접수' },
      },
      {
        id: 'guide.search',
        type: 'read',
        returns: 'guides',
        source: 'knowledge_base',
      },
    ],
  });
  if (!normalized.ok) throw new Error(JSON.stringify(normalized.errors));
  return {
    procedureBookId: BOOK,
    workspaceId: WS,
    userId: USER,
    name: '본점 CS',
    description: null,
    approvedVersion: 3,
    definition: normalized.definition,
  };
}

describe('게시', () => {
  it('처음 게시하면 정의와 목록이 쓰는 값을 함께 저장한다', async () => {
    const source = publication();
    const { manager, calls } = queryStub([
      [
        'INSERT INTO procedure_book_shared_template',
        () => [{ id: TEMPLATE, publishVersion: 1 }],
      ],
    ]);

    expect(await insertSharedTemplate(manager, source)).toEqual({
      id: TEMPLATE,
      publishVersion: 1,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].params).toEqual([
      BOOK,
      WS,
      '본점 CS',
      null,
      3,
      JSON.stringify(source.definition),
      ['cafe24'],
      ['교환 접수'],
      true,
      USER,
    ]);
  });

  it('이미 게시한 절차집이면 예외 없이 null 이다', async () => {
    const { manager, calls } = queryStub([['INSERT', () => []]]);
    expect(await insertSharedTemplate(manager, publication())).toBeNull();
    // 위반을 예외로 받으면 트랜잭션이 중단돼 지금 버전을 읽을 수 없다
    expect(calls[0].sql).toContain(
      'ON CONFLICT (procedure_book_id) WHERE procedure_book_id IS NOT NULL DO NOTHING',
    );
  });

  it('다시 게시는 게시 버전 · 워크스페이스 · 절차집을 조건으로 한 UPDATE 한 번이다', async () => {
    const { manager, calls } = queryStub([
      [
        'UPDATE procedure_book_shared_template',
        () => [[{ id: TEMPLATE, publishVersion: 5 }], 1],
      ],
    ]);

    expect(await republishSharedTemplate(manager, publication(), 4)).toEqual({
      id: TEMPLATE,
      publishVersion: 5,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain('publish_version = publish_version + 1');
    expect(calls[0].sql).toContain(
      'WHERE procedure_book_id = $1 AND workspace_id = $2 AND publish_version = $11',
    );
    expect(calls[0].params.slice(0, 2)).toEqual([BOOK, WS]);
    expect(calls[0].params[10]).toBe(4);
  });

  it('게시 버전이 다르면 null 이다', async () => {
    const { manager } = queryStub([['UPDATE', () => [[], 0]]]);
    expect(await republishSharedTemplate(manager, publication(), 4)).toBeNull();
  });

  it('게시한 적이 없는 절차집의 게시 버전은 null 이다', async () => {
    const none = queryStub([['SELECT', () => []]]);
    expect(await findPublishVersionOfBook(none.manager, BOOK)).toBeNull();
    const some = queryStub([['SELECT', () => [{ publishVersion: 2 }]]]);
    expect(await findPublishVersionOfBook(some.manager, BOOK)).toBe(2);
  });
});

describe('게시한 워크스페이스에서만 찾는다', () => {
  it('공유 대상을 바꾸려고 잠글 때 다른 워크스페이스의 템플릿은 404 다', async () => {
    const { manager, calls } = queryStub([
      ['FOR NO KEY UPDATE', ([, ws]) => (ws === WS ? [{ id: TEMPLATE }] : [])],
    ]);
    await expect(
      lockPublishedTemplate(manager, TEMPLATE, WS),
    ).resolves.toBeUndefined();
    expect(calls[0].sql).toContain('WHERE id = $1 AND workspace_id = $2');
    expect(
      await rejectionOf(lockPublishedTemplate(manager, TEMPLATE, 'other')),
    ).toMatchObject(NOT_FOUND);
  });

  it('게시를 거두면 원본 절차집과 게시 버전을 돌려주고 지울 것이 없으면 404 다', async () => {
    const deleted = { procedureBookId: null, publishVersion: 3 };
    const { manager, calls } = queryStub([
      [
        'DELETE FROM procedure_book_shared_template WHERE id = $1 AND workspace_id = $2',
        ([, ws]) => (ws === WS ? [[deleted], 1] : [[], 0]),
      ],
    ]);
    expect(await deletePublishedTemplate(manager, TEMPLATE, WS)).toEqual(
      deleted,
    );
    expect(calls).toHaveLength(1);
    expect(
      await rejectionOf(deletePublishedTemplate(manager, TEMPLATE, 'other')),
    ).toMatchObject(NOT_FOUND);
  });
});

describe('공유 끊기', () => {
  const LOCK = 'FOR NO KEY UPDATE OF t';
  const DELETE = 'DELETE FROM procedure_book_shared_template_target';
  const template = { id: TEMPLATE, publishVersion: 2 };

  it('템플릿 행을 잠근 뒤에 지금 워크스페이스만 뺀다', async () => {
    const { manager, calls } = queryStub([
      [LOCK, () => [template]],
      [DELETE, () => [[{ template_id: TEMPLATE }], 1]],
    ]);
    expect(await leaveSharedTemplate(manager, TEMPLATE, WS)).toEqual(template);
    expect(calls.map((call) => call.params)).toEqual([
      [TEMPLATE, WS],
      [TEMPLATE, WS],
    ]);
    expect(calls[0].sql).toContain(LOCK);
    expect(calls[1].sql).toContain(DELETE);
  });

  it('공유받은 템플릿이 아니면 404 이고 아무것도 지우지 않는다', async () => {
    const { manager, calls } = queryStub([[LOCK, () => []]]);
    expect(
      await rejectionOf(leaveSharedTemplate(manager, TEMPLATE, WS)),
    ).toMatchObject(NOT_FOUND);
    expect(calls).toHaveLength(1);
  });

  it('잠금을 기다리는 동안 다른 요청이 먼저 뺐으면 404 다', async () => {
    const { manager } = queryStub([
      [LOCK, () => [template]],
      [DELETE, () => [[], 0]],
    ]);
    expect(
      await rejectionOf(leaveSharedTemplate(manager, TEMPLATE, WS)),
    ).toMatchObject(NOT_FOUND);
  });
});

describe('절차집을 만들 때의 잠금', () => {
  const LOCK = 'FOR SHARE';
  const TARGET = 'FROM procedure_book_shared_template_target';
  const row = {
    id: TEMPLATE,
    name: '본점 CS',
    publishVersion: 2,
    definition: { formatVersion: 1 },
  };
  const usable = (owned: boolean, shared: boolean) =>
    queryStub([
      [LOCK, () => [{ ...row, owned }]],
      [TARGET, () => (shared ? [{ '?column?': 1 }] : [])],
    ]);

  it('게시한 워크스페이스는 공유 대상을 보지 않고 쓴다', async () => {
    const { manager, calls } = usable(true, false);
    expect(
      await lockUsableSharedTemplate(TEMPLATE, { manager, workspaceId: WS }),
    ).toEqual(row);
    expect(calls).toHaveLength(1);
  });

  it('공유받은 워크스페이스는 잠근 뒤에 다음 문장으로 공유 여부를 본다', async () => {
    const { manager, calls } = usable(false, true);
    expect(
      await lockUsableSharedTemplate(TEMPLATE, { manager, workspaceId: WS }),
    ).toEqual(row);
    // 한 문장으로 묶으면 잠금을 기다리기 전의 공유 대상을 본다
    expect(calls).toHaveLength(2);
    expect(calls[0].sql).toContain(LOCK);
    expect(calls[0].sql).not.toContain(TARGET);
    expect(calls[1].params).toEqual([TEMPLATE, WS]);
  });

  it('공유되지 않은 템플릿과 없는 템플릿은 같은 404 다', async () => {
    const notShared = await rejectionOf(
      lockUsableSharedTemplate(TEMPLATE, {
        manager: usable(false, false).manager,
        workspaceId: WS,
      }),
    );
    const missing = await rejectionOf(
      lockUsableSharedTemplate(TEMPLATE, {
        manager: queryStub([[LOCK, () => []]]).manager,
        workspaceId: WS,
      }),
    );
    expect(notShared).toMatchObject(NOT_FOUND);
    expect(missing).toEqual(notShared);
  });
});
