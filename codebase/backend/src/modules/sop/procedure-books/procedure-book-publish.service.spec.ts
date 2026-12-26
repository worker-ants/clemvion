import { collectReviewItems, normalizeProcedureBookDefinition } from '../book';
import {
  queryStub,
  rejectionOf,
} from '../shared-templates/__test-utils__/query-stub';
import type { PublishProcedureBookDto } from './dto/publish-procedure-book.dto';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import { ProcedureBookPublishService } from './procedure-book-publish.service';

/** 근거: NERV `CLE-SOP-TEMPLATE` 「게시」 · 「확인할 자리」 · 「API」. 겹친 요청은 `test/sop-shared-template-store.e2e-spec.ts` 가 본다. */

const WS = '00000000-0000-4000-8000-000000000001';
const TARGET = '00000000-0000-4000-8000-000000000002';
const SHARED_BEFORE = '00000000-0000-4000-8000-000000000003';
const BOOK = '00000000-0000-4000-8000-0000000000b1';
const USER = '00000000-0000-4000-8000-0000000000a1';
const TEMPLATE = '00000000-0000-4000-8000-0000000000c1';

const normalized = normalizeProcedureBookDefinition({
  formatVersion: 1,
  procedures: [{ id: 'refund', label: '환불' }],
});
if (!normalized.ok) throw new Error('fixture');
const DEFINITION = normalized.definition;

const INSERT = 'INSERT INTO procedure_book_shared_template (';
const UPDATE = 'UPDATE procedure_book_shared_template';
const CURRENT_VERSION =
  'SELECT publish_version AS "publishVersion" FROM procedure_book_shared_template WHERE procedure_book_id = $1';

function setUp(
  state: {
    book?: boolean;
    approvedVersion?: number | null;
    /** 지금 게시 버전. 없으면 `null` */
    published?: number | null;
    /** 요청한 사람이 대상 워크스페이스에서 맡은 역할 */
    role?: string;
    /** 이미 공유한 워크스페이스 */
    sharedBefore?: string[];
  } = {},
) {
  const { book = true, approvedVersion = 3, published = null } = state;
  const { role = 'editor', sharedBefore = [] } = state;
  const events: string[] = [];
  let publishVersion = published;
  const shares = [...sharedBefore];
  const { manager: queries, calls } = queryStub([
    [
      INSERT,
      () => {
        if (publishVersion !== null) return [];
        publishVersion = 1;
        return [{ id: TEMPLATE, publishVersion }];
      },
    ],
    [
      UPDATE,
      (params) => {
        if (publishVersion !== params[10]) return [[], 0];
        publishVersion = (params[10] as number) + 1;
        return [[{ id: TEMPLATE, publishVersion }], 1];
      },
    ],
    [
      CURRENT_VERSION,
      () => (publishVersion === null ? [] : [{ publishVersion }]),
    ],
    [
      'SELECT workspace_id AS "workspaceId"',
      () => shares.map((workspaceId) => ({ workspaceId })),
    ],
    [
      'JOIN workspace_member m ON m.workspace_id = w.id',
      ([ids]) =>
        (ids as string[]).map((workspaceId) => ({ workspaceId, role })),
    ],
    [
      'INSERT INTO procedure_book_shared_template_target',
      ([, added]) => {
        shares.push(...(added as string[]));
        return [];
      },
    ],
    [
      'AS "workspaceName"',
      () =>
        shares.map((workspaceId) => ({ workspaceId, workspaceName: '2호점' })),
    ],
    [
      'AS "publisherName"',
      () => [
        {
          id: TEMPLATE,
          name: '본점 CS',
          publishVersion,
          publishedAt: new Date('2026-12-20T01:02:03.000Z'),
        },
      ],
    ],
  ]);
  const findBook = jest.fn(async (_options: unknown) => {
    events.push('book');
    return book ? { id: BOOK } : null;
  });
  const findVersion = jest.fn(async (_options: unknown) => {
    events.push('version');
    return approvedVersion === null
      ? null
      : { id: 'v', version: approvedVersion, definition: DEFINITION };
  });
  const manager = {
    query: queries.query,
    getRepository: (entity: unknown) => {
      if (entity === ProcedureBook) {
        return { findOne: findBook, exists: async () => book };
      }
      if (entity === ProcedureBookVersion) return { findOne: findVersion };
      throw new Error('unexpected repository');
    },
  };
  const record = jest.fn(async () => {
    events.push('audit');
  });
  const dataSource = {
    manager,
    transaction: async (work: (m: typeof manager) => Promise<unknown>) => {
      const result = await work(manager);
      events.push('commit');
      return result;
    },
  };
  const service = new ProcedureBookPublishService(
    dataSource as never,
    { record } as never,
  );
  const publish = (over: Partial<PublishProcedureBookDto> = {}) =>
    service.publish(BOOK, WS, USER, {
      approvedVersion: 3,
      expectedPublishVersion: published,
      name: '본점 CS',
      reviewed: true,
      ...over,
    });
  const callsOf = (fragment: string) =>
    calls.filter((call) => call.sql.includes(fragment));
  return { service, publish, record, events, findBook, findVersion, callsOf };
}

describe('publish', () => {
  it('처음 게시하면 최신 승인 버전의 정의로 게시 버전 1 을 만든다 (REQ-SOPTEMPLATE-001)', async () => {
    const t = setUp();
    const result = await t.publish({ addWorkspaceIds: [TARGET] });

    expect(result.created).toBe(true);
    expect(result.template).toMatchObject({
      id: TEMPLATE,
      publishVersion: 1,
      shares: [{ workspaceId: TARGET, workspaceName: '2호점' }],
    });
    const [insert] = t.callsOf(INSERT);
    expect(insert.params.slice(0, 6)).toEqual([
      BOOK,
      WS,
      '본점 CS',
      null,
      3,
      JSON.stringify(DEFINITION),
    ]);
    expect(t.findVersion.mock.calls[0][0]).toMatchObject({
      where: { procedureBookId: BOOK },
      order: { version: 'DESC' },
    });
  });

  it('승인과 겹치지 않게 절차집 행을 잠근 뒤에 최신 승인 버전을 읽는다', async () => {
    const t = setUp();
    await t.publish();
    expect(t.events).toEqual(['book', 'version', 'commit', 'audit']);
    expect(t.findBook.mock.calls[0][0]).toMatchObject({
      where: { id: BOOK, workspaceId: WS },
      lock: { mode: 'for_no_key_update' },
    });
  });

  it('다시 게시하면 게시 버전이 오르고 설명을 주지 않으면 비운다 (REQ-SOPTEMPLATE-005)', async () => {
    const t = setUp({ published: 4 });
    const result = await t.publish();
    expect(result.created).toBe(false);
    expect(result.template.publishVersion).toBe(5);
    expect(t.callsOf(UPDATE)[0].params[3]).toBeNull();
    expect(t.callsOf(INSERT)).toHaveLength(0);
  });

  it('커밋한 뒤에 게시한 뒤의 공유 대상 전체를 감사 로그에 남긴다. 정의의 내용은 싣지 않는다', async () => {
    const t = setUp({ published: 4, sharedBefore: [SHARED_BEFORE] });
    await t.publish({ addWorkspaceIds: [TARGET] });
    expect(t.events.slice(-2)).toEqual(['commit', 'audit']);
    expect(t.record.mock.calls).toEqual([
      [
        {
          workspaceId: WS,
          userId: USER,
          action: 'procedure_book_shared_template.published',
          resourceType: 'procedure_book_shared_template',
          resourceId: TEMPLATE,
          details: {
            procedureBookId: BOOK,
            approvedVersion: 3,
            publishVersion: 5,
            shareWorkspaceIds: [SHARED_BEFORE, TARGET],
          },
        },
      ],
    ]);
  });

  describe('거절하면 커밋하지도 감사 로그를 남기지도 않는다', () => {
    const PREFIX = 'PROCEDURE_BOOK_SHARED_TEMPLATE_';
    type Case = [
      label: string,
      state: Parameters<typeof setUp>[0],
      over: Partial<PublishProcedureBookDto>,
      status: number,
      code: string,
      details: unknown,
    ];
    it.each<Case>([
      ...[false, undefined, null, 'true', 1].map((reviewed): Case => [
        `reviewed 가 ${JSON.stringify(reviewed)}`,
        {},
        { reviewed },
        422,
        `${PREFIX}REVIEW_REQUIRED`,
        undefined,
      ]),
      [
        '없는 절차집',
        { book: false },
        {},
        404,
        'RESOURCE_NOT_FOUND',
        undefined,
      ],
      [
        '승인 버전이 없음',
        { approvedVersion: null },
        {},
        409,
        `${PREFIX}SOURCE_NOT_APPROVED`,
        undefined,
      ],
      [
        '옛 승인 버전',
        { published: 4 },
        { approvedVersion: 2 },
        409,
        `${PREFIX}VERSION_CONFLICT`,
        { approvedVersion: 3, publishVersion: 4 },
      ],
      [
        '게시 버전이 다름',
        { published: 4 },
        { expectedPublishVersion: 3 },
        409,
        `${PREFIX}VERSION_CONFLICT`,
        { approvedVersion: 3, publishVersion: 4 },
      ],
      [
        '이미 게시했는데 처음 게시로 보냄',
        { published: 4 },
        { expectedPublishVersion: null },
        409,
        `${PREFIX}VERSION_CONFLICT`,
        { approvedVersion: 3, publishVersion: 4 },
      ],
      [
        '게시를 거뒀는데 다시 게시로 보냄',
        { published: null },
        { expectedPublishVersion: 4 },
        409,
        `${PREFIX}VERSION_CONFLICT`,
        { approvedVersion: 3, publishVersion: null },
      ],
      [
        '더할 수 없는 대상',
        { role: 'viewer' },
        { addWorkspaceIds: [TARGET] },
        422,
        `${PREFIX}TARGET_NOT_ALLOWED`,
        { workspaceIds: [TARGET] },
      ],
    ])('%s', async (_label, state, over, status, code, details) => {
      const t = setUp(state);
      const rejected = await rejectionOf(t.publish(over));
      expect(rejected.status).toBe(status);
      expect(rejected.body.code).toBe(code);
      expect(rejected.body.details).toEqual(details);
      expect(t.events).not.toContain('commit');
      expect(t.record).not.toHaveBeenCalled();
    });
  });
});

describe('findReviewItems', () => {
  it('최신 승인 버전의 번호와 확인할 자리를 준다', async () => {
    const t = setUp();
    expect(await t.service.findReviewItems(BOOK, WS)).toEqual({
      approvedVersion: 3,
      items: collectReviewItems(DEFINITION),
    });
    expect(collectReviewItems(DEFINITION).length).toBeGreaterThan(0);
  });

  it('절차집이 없으면 404, 승인 버전이 없으면 409 다', async () => {
    expect(
      await rejectionOf(
        setUp({ book: false }).service.findReviewItems(BOOK, WS),
      ),
    ).toMatchObject({ status: 404 });
    expect(
      await rejectionOf(
        setUp({ approvedVersion: null }).service.findReviewItems(BOOK, WS),
      ),
    ).toMatchObject({
      status: 409,
      body: { code: 'PROCEDURE_BOOK_SHARED_TEMPLATE_SOURCE_NOT_APPROVED' },
    });
  });
});
