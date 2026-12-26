import { Logger } from '@nestjs/common';
import { createEmptyProcedureBookDefinition } from '../book';
import {
  queryStub,
  type RecordedQuery,
  rejectionOf,
} from '../shared-templates/__test-utils__/query-stub';
import type { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBooksService } from './procedure-books.service';

/** 공유 템플릿으로 만들기와 목록 · 상세의 `sharedTemplate`. 근거: NERV `CLE-SOP-TEMPLATE` 「만들기」 · 「새 버전 알림」 · 「API」. */

const WS = '00000000-0000-4000-8000-000000000001';
const USER = '00000000-0000-4000-8000-0000000000a1';
const TEMPLATE = '00000000-0000-4000-8000-0000000000c1';
const NOW = new Date('2026-12-05T00:00:00.000Z');

const LOCK = 'FOR SHARE';
const SHARED_WITH_ME =
  'SELECT 1 FROM procedure_book_shared_template_target WHERE';
const CURRENT_VERSIONS = 'WHERE t.id = ANY($1::uuid[])';

function makeBook(over: Partial<ProcedureBook>): ProcedureBook {
  return {
    id: '00000000-0000-4000-8000-0000000000b1',
    workspaceId: WS,
    name: 'CS 절차',
    description: null,
    draft: createEmptyProcedureBookDefinition(),
    draftRevision: 1,
    templateKey: null,
    sharedTemplateId: null,
    sharedTemplateName: null,
    sharedTemplatePublishVersion: null,
    createdBy: USER,
    updatedBy: USER,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

const DEFINITION = {
  formatVersion: 1,
  procedures: [{ id: 'refund', label: '환불' }],
};

function setUp(
  options: {
    /** 저장된 정의 */
    definition?: unknown;
    /** 지금 워크스페이스에 공유됐는가 */
    shared?: boolean;
    /** 템플릿마다 지금 게시 버전 */
    current?: Record<string, number>;
    books?: ProcedureBook[];
  } = {},
) {
  const { definition = DEFINITION, shared = true } = options;
  const { current = { [TEMPLATE]: 2 }, books = [] } = options;
  const events: string[] = [];
  const { manager: queries, calls } = queryStub([
    [
      LOCK,
      () => [
        {
          id: TEMPLATE,
          name: '본점 CS',
          publishVersion: 2,
          definition,
          owned: false,
        },
      ],
    ],
    [SHARED_WITH_ME, () => (shared ? [{}] : [])],
    [
      CURRENT_VERSIONS,
      ([ids]) =>
        (ids as string[])
          .filter((id) => current[id] !== undefined)
          .map((id) => ({ id, publishVersion: current[id] })),
    ],
  ]);
  const save = jest.fn(async (entity: Partial<ProcedureBook>) => {
    events.push('save');
    return makeBook(entity);
  });
  const chain: Record<string, unknown> = {
    getManyAndCount: async () => [books, books.length],
    getRawMany: async () => [],
  };
  for (const method of 'select addSelect where andWhere orderBy addOrderBy skip take from innerJoin leftJoin distinctOn setParameters'.split(
    ' ',
  )) {
    chain[method] = () => chain;
  }
  const select = jest.fn((_columns: unknown) => chain);
  chain.select = select;
  const bookRepository = {
    create: (partial: Partial<ProcedureBook>) => ({ ...partial }),
    save,
    findOne: async () => books[0] ?? null,
    createQueryBuilder: () => chain,
  };
  const manager = {
    query: queries.query,
    getRepository: () => bookRepository,
  };
  const dataSource = {
    manager,
    transaction: async (work: (m: typeof manager) => Promise<unknown>) => {
      events.push('begin');
      const result = await work(manager);
      events.push('commit');
      return result;
    },
  };
  const none = {} as never;
  const service = new ProcedureBooksService(
    bookRepository as never,
    { createQueryBuilder: () => chain } as never,
    { find: async () => [{ id: USER, name: '김편집' }] } as never,
    none,
    none,
    { findDefault: async () => null } as never,
    none,
    none,
    dataSource as never,
  );
  const versionQueries = (): RecordedQuery[] =>
    calls.filter((call) => call.sql.includes(CURRENT_VERSIONS));
  return { service, save, select, events, calls, versionQueries };
}

const create = (
  t: ReturnType<typeof setUp>,
  over: { description?: string } = {},
) =>
  t.service.create(WS, USER, {
    name: '2호점 CS',
    sharedTemplateId: TEMPLATE,
    ...over,
  });

describe('공유 템플릿으로 만들기', () => {
  it('지금 게시 버전의 정의를 다시 정규화한 초안과 만들 때의 이름 · 게시 버전을 저장한다', async () => {
    const t = setUp();
    const detail = await create(t);

    const saved = t.save.mock.calls[0][0];
    expect(saved).toMatchObject({
      workspaceId: WS,
      name: '2호점 CS',
      description: null,
      draftRevision: 1,
      templateKey: null,
      sharedTemplateId: TEMPLATE,
      sharedTemplateName: '본점 CS',
      sharedTemplatePublishVersion: 2,
      createdBy: USER,
      updatedBy: USER,
    });
    // 저장된 정의에 없던 기본값이 채워진다
    expect(saved.draft).toMatchObject({
      procedures: [{ id: 'refund', label: '환불' }],
      tools: [],
      guides: [],
    });
    expect(detail.sharedTemplate).toEqual({
      name: '본점 CS',
      publishVersion: 2,
      currentPublishVersion: 2,
    });
    expect(detail.latestVersion).toBeNull();
  });

  it('템플릿을 잠근 트랜잭션에서 저장한다', async () => {
    const t = setUp();
    await create(t);
    expect(t.calls[0].sql).toContain(LOCK);
    expect(t.calls[0].params).toEqual([TEMPLATE, WS]);
    expect(t.events).toEqual(['begin', 'save', 'commit']);
  });

  it('요청의 설명을 쓴다. 템플릿의 설명은 옮기지 않는다', async () => {
    const t = setUp();
    await create(t, { description: '2호점용' });
    expect(t.save.mock.calls[0][0].description).toBe('2호점용');
  });

  it('공유되지 않은 템플릿이면 404 이고 저장하지 않는다', async () => {
    const t = setUp({ shared: false });
    expect(await rejectionOf(create(t))).toMatchObject({
      status: 404,
      body: { code: 'RESOURCE_NOT_FOUND' },
    });
    expect(t.save).not.toHaveBeenCalled();
  });

  it('정의가 지금 형식에 맞지 않으면 422 이고 어긋난 자리만 서버 로그에 남긴다', async () => {
    const logged = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      const t = setUp({
        definition: { formatVersion: 1, guides: '비밀 안내 본문' },
      });
      const { status, body } = await rejectionOf(create(t));
      expect(status).toBe(422);
      expect(body).toEqual({
        code: 'PROCEDURE_BOOK_SHARED_TEMPLATE_DEFINITION_INVALID',
        message: expect.any(String),
      });
      expect(t.save).not.toHaveBeenCalled();

      const lines = logged.mock.calls.map(([line]) => String(line));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(TEMPLATE);
      expect(lines[0]).toContain('["guides"]');
      expect(lines[0]).not.toContain('비밀');
    } finally {
      logged.mockRestore();
    }
  });
});

describe('목록과 상세의 sharedTemplate', () => {
  const from = (id: string | null, publishVersion = 1) => ({
    sharedTemplateId: id,
    sharedTemplateName: '본점 CS',
    sharedTemplatePublishVersion: publishVersion,
  });

  it('쓸 수 있는 템플릿의 지금 게시 버전만 싣고 목록 전체를 한 번에 조회한다', async () => {
    const t = setUp({
      current: { [TEMPLATE]: 3 },
      books: [
        makeBook({ id: 'b1', ...from(TEMPLATE) }),
        makeBook({ id: 'b2', ...from(TEMPLATE, 3) }),
        // 공유가 끊긴 템플릿. 조회 결과에 없다
        makeBook({ id: 'b3', ...from('no-longer-shared') }),
        // 게시를 거둬 ID 가 비었다
        makeBook({ id: 'b4', ...from(null) }),
        makeBook({ id: 'b5' }),
      ],
    });
    const { data } = await t.service.findAll(WS, {});
    expect(t.select.mock.calls[0][0]).toEqual(
      expect.arrayContaining([
        'pb.sharedTemplateId',
        'pb.sharedTemplateName',
        'pb.sharedTemplatePublishVersion',
      ]),
    );
    expect(
      data.map(({ sharedTemplate }) =>
        sharedTemplate
          ? [
              sharedTemplate.publishVersion,
              sharedTemplate.currentPublishVersion,
            ]
          : null,
      ),
    ).toEqual([[1, 3], [3, 3], [1, null], [1, null], null]);
    expect(t.versionQueries().map((call) => call.params)).toEqual([
      [[TEMPLATE, 'no-longer-shared'], WS],
    ]);
  });

  it('상세에도 싣는다. 공유 템플릿으로 만들지 않은 절차집은 조회하지 않는다', async () => {
    const made = setUp({
      current: { [TEMPLATE]: 3 },
      books: [makeBook(from(TEMPLATE))],
    });
    expect((await made.service.findById('b', WS)).sharedTemplate).toEqual({
      name: '본점 CS',
      publishVersion: 1,
      currentPublishVersion: 3,
    });

    const plain = setUp({ books: [makeBook({})] });
    expect((await plain.service.findById('b', WS)).sharedTemplate).toBeNull();
    expect(plain.versionQueries()).toHaveLength(0);
  });
});
