import type { DataSource } from 'typeorm';
import type { AuditLogsService } from '../../audit-logs/audit-logs.service';
import {
  queryStub,
  type RecordedQuery,
  rejectionOf,
} from './__test-utils__/query-stub';
import { SharedProcedureBookTemplatesService } from './shared-procedure-book-templates.service';

const TEMPLATE = '00000000-0000-4000-8000-0000000000c1';
const WS = '00000000-0000-4000-8000-000000000001';
const TARGET = '00000000-0000-4000-8000-000000000002';
const OTHER = '00000000-0000-4000-8000-000000000003';
const BOOK = '00000000-0000-4000-8000-0000000000b1';
const USER = '00000000-0000-4000-8000-0000000000a1';

const row = {
  id: TEMPLATE,
  name: '본점 CS',
  description: null,
  publisherName: '본점',
  publishVersion: 2,
  publishedAt: new Date('2026-12-20T01:02:03.000Z'),
  services: [],
  workflowLabels: [],
  usesKnowledgeBase: false,
  owned: true,
  procedureBookId: BOOK,
  shareCount: 1,
};

/** 쿼리와 커밋 · 감사 로그가 일어난 순서를 남기는 서비스 */
function setUp(handlers: Parameters<typeof queryStub>[0]) {
  const { manager, calls } = queryStub(handlers);
  const events: string[] = [];
  const record = jest.fn(async () => {
    events.push('audit');
  });
  const dataSource = {
    manager,
    transaction: async (work: (m: typeof manager) => Promise<unknown>) => {
      events.push('begin');
      const result = await work(manager);
      events.push('commit');
      return result;
    },
  };
  return {
    service: new SharedProcedureBookTemplatesService(
      dataSource as unknown as DataSource,
      { record } as unknown as AuditLogsService,
    ),
    record,
    events,
    calls,
  };
}

const LOCK = 'FOR NO KEY UPDATE';
const wrote = (calls: RecordedQuery[]): boolean =>
  calls.some(({ sql }) => /^(INSERT|UPDATE|DELETE)/.test(sql));

describe('SharedProcedureBookTemplatesService', () => {
  it('목록은 items 하나에 싣는다 (REQ-SOPTEMPLATE-007)', async () => {
    const t = setUp([['SELECT', () => [row]]]);
    const { items } = await t.service.findAll(WS);
    expect(items.map((item) => item.id)).toEqual([TEMPLATE]);
  });

  describe('changeTargets', () => {
    const handlers = (roles: Record<string, string>) =>
      [
        [LOCK, () => [{ id: TEMPLATE }]],
        ['SELECT workspace_id AS', () => [{ workspaceId: OTHER }]],
        [
          'JOIN workspace_member m ON m.workspace_id = w.id',
          () =>
            Object.entries(roles).map(([workspaceId, role]) => ({
              workspaceId,
              role,
            })),
        ],
        ['DELETE', () => [[], 1]],
        ['INSERT', () => []],
        [
          'AS "workspaceName"',
          () => [{ workspaceId: TARGET, workspaceName: '2호점' }],
        ],
        ['AS "publisherName"', () => [row]],
      ] as Parameters<typeof queryStub>[0];

    it('템플릿을 잠그고 바꾼 뒤 커밋하고 나서 실제로 바뀐 것만 감사 로그에 남긴다', async () => {
      const t = setUp(handlers({ [TARGET]: 'editor' }));
      const result = await t.service.changeTargets(TEMPLATE, WS, USER, {
        addWorkspaceIds: [TARGET, WS],
        removeWorkspaceIds: [OTHER, '00000000-0000-4000-8000-000000000009'],
      });

      expect(result.shares).toEqual([
        { workspaceId: TARGET, workspaceName: '2호점' },
      ]);
      expect(t.calls[0].sql).toContain(LOCK);
      expect(t.events).toEqual(['begin', 'commit', 'audit']);
      expect(t.record.mock.calls).toEqual([
        [
          {
            workspaceId: WS,
            userId: USER,
            action: 'procedure_book_shared_template.targets_updated',
            resourceType: 'procedure_book_shared_template',
            resourceId: TEMPLATE,
            details: {
              addedWorkspaceIds: [TARGET],
              removedWorkspaceIds: [OTHER],
            },
          },
        ],
      ]);
    });

    it('바뀐 것이 없으면 쓰지도 감사 로그를 남기지도 않는다', async () => {
      const t = setUp(handlers({}));
      await t.service.changeTargets(TEMPLATE, WS, USER, {
        addWorkspaceIds: [OTHER],
      });
      expect(wrote(t.calls)).toBe(false);
      expect(t.record).not.toHaveBeenCalled();
    });

    it('더할 수 없는 대상이 하나라도 있으면 빼기까지 하지 않는다', async () => {
      const t = setUp(handlers({ [TARGET]: 'viewer' }));
      const rejected = await rejectionOf(
        t.service.changeTargets(TEMPLATE, WS, USER, {
          addWorkspaceIds: [TARGET],
          removeWorkspaceIds: [OTHER],
        }),
      );
      expect(rejected.status).toBe(422);
      expect(wrote(t.calls)).toBe(false);
      expect(t.events).toEqual(['begin']);
    });
  });

  it('게시를 거두면 원본 절차집과 게시 버전을 감사 로그에 남긴다 (REQ-SOPTEMPLATE-012)', async () => {
    const deleted = { procedureBookId: BOOK, publishVersion: 2 };
    const t = setUp([['DELETE', () => [[deleted], 1]]]);
    await t.service.withdraw(TEMPLATE, WS, USER);
    expect(t.record.mock.calls).toEqual([
      [
        expect.objectContaining({
          workspaceId: WS,
          action: 'procedure_book_shared_template.withdrawn',
          resourceId: TEMPLATE,
          details: deleted,
        }),
      ],
    ]);
  });

  it('공유를 끊으면 공유받은 워크스페이스의 감사 로그에 남긴다 (REQ-SOPTEMPLATE-015)', async () => {
    const t = setUp([
      [LOCK, () => [{ id: TEMPLATE, publishVersion: 2 }]],
      ['DELETE', () => [[{ template_id: TEMPLATE }], 1]],
    ]);
    await t.service.leave(TEMPLATE, TARGET, USER);
    expect(t.events).toEqual(['begin', 'commit', 'audit']);
    expect(t.record.mock.calls).toEqual([
      [
        expect.objectContaining({
          workspaceId: TARGET,
          action: 'procedure_book_shared_template.left',
          resourceId: TEMPLATE,
          details: { publishVersion: 2 },
        }),
      ],
    ]);
  });

  it.each(['withdraw', 'leave'] as const)(
    '%s 할 템플릿이 없으면 404 이고 감사 로그를 남기지 않는다',
    async (method) => {
      const t = setUp([
        [LOCK, () => []],
        ['DELETE', () => [[], 0]],
      ]);
      expect(
        await rejectionOf(t.service[method](TEMPLATE, WS, USER)),
      ).toMatchObject({ status: 404, body: { code: 'RESOURCE_NOT_FOUND' } });
      expect(t.record).not.toHaveBeenCalled();
    },
  );
});
