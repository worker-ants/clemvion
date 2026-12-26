import { queryStub, rejectionOf } from './__test-utils__/query-stub';
import {
  findCurrentPublishVersions,
  findPublishedTemplateDetail,
  findUsableSharedTemplates,
} from './shared-procedure-book-template.query';

const TEMPLATE = '00000000-0000-4000-8000-0000000000c1';
const WS = '00000000-0000-4000-8000-000000000001';
const USER = '00000000-0000-4000-8000-0000000000a1';

const row = {
  id: TEMPLATE,
  name: '본점 CS',
  description: null,
  publisherName: '본점',
  publishVersion: 2,
  publishedAt: new Date('2026-12-20T01:02:03.000Z'),
  services: ['cafe24'],
  workflowLabels: [],
  usesKnowledgeBase: false,
  owned: true,
  procedureBookId: null,
  shareCount: 1,
};
const item = { ...row, publishedAt: '2026-12-20T01:02:03.000Z' };

describe('findUsableSharedTemplates', () => {
  it('마지막 게시 시각이 늦은 것부터 한 번에 조회하고 정의는 읽지 않는다', async () => {
    const { manager, calls } = queryStub([['SELECT', () => [row]]]);
    expect(await findUsableSharedTemplates(manager, WS)).toEqual([item]);
    expect(calls).toHaveLength(1);
    expect(calls[0].params).toEqual([WS]);
    expect(calls[0].sql).toContain('ORDER BY t.published_at DESC');
    expect(calls[0].sql).not.toContain('definition');
  });
});

describe('findPublishedTemplateDetail', () => {
  const scope = { workspaceId: WS, userId: USER };

  it('공유 대상을 함께 싣고 이름은 요청한 사람이 속한 워크스페이스에서만 읽는다', async () => {
    const shares = [
      { workspaceId: 'ws-a', workspaceName: '2호점' },
      { workspaceId: 'ws-b', workspaceName: null },
    ];
    const { manager, calls } = queryStub([
      ['AS "workspaceName"', () => shares],
      ['WHERE t.workspace_id = $1 AND t.id = $2', () => [row]],
    ]);
    expect(await findPublishedTemplateDetail(manager, TEMPLATE, scope)).toEqual(
      { ...item, shares },
    );
    expect(calls[0].params).toEqual([WS, TEMPLATE]);
    expect(calls[1].params).toEqual([TEMPLATE, USER]);
    // 멤버 행을 거쳐서만 워크스페이스 이름에 닿는다
    expect(calls[1].sql).toContain('w.id = m.workspace_id');
    expect(calls[1].sql).toContain('m.user_id = $2');
    expect(calls.map((call) => call.sql).join()).not.toContain('definition');
  });

  it('지금 워크스페이스가 게시한 템플릿이 아니면 404 다', async () => {
    const { manager, calls } = queryStub([['SELECT', () => []]]);
    expect(
      await rejectionOf(findPublishedTemplateDetail(manager, TEMPLATE, scope)),
    ).toMatchObject({ status: 404, body: { code: 'RESOURCE_NOT_FOUND' } });
    expect(calls).toHaveLength(1);
  });
});

describe('findCurrentPublishVersions', () => {
  it('여러 절차집의 템플릿을 겹치지 않게 모아 한 번에 조회한다', async () => {
    const { manager, calls } = queryStub([
      ['SELECT', () => [{ id: 'a', publishVersion: 4 }]],
    ]);
    const versions = await findCurrentPublishVersions(manager, WS, [
      'a',
      null,
      'b',
      'a',
    ]);
    expect([...versions]).toEqual([['a', 4]]);
    expect(calls.map((call) => call.params)).toEqual([[['a', 'b'], WS]]);
  });

  it('공유 템플릿으로 만든 절차집이 없으면 조회하지 않는다', async () => {
    const { manager, calls } = queryStub([]);
    expect(
      (await findCurrentPublishVersions(manager, WS, [null, null])).size,
    ).toBe(0);
    expect(calls).toHaveLength(0);
  });
});
