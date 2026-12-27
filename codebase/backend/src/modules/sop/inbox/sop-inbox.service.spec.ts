import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import { StatisticsDateRangeResolver } from '../../statistics/statistics-date-range';
import type { WorkspacesService } from '../../workspaces/workspaces.service';
import {
  BOOK_ID,
  EMBEDDING_CONFIG_ID,
  inboxEntry,
  inboxVersion,
  USER_ID,
  WORKSPACE_ID,
} from './__test-utils__/sop-inbox-fixtures';
import type { SopInboxBooks } from './sop-inbox-books';
import { findInboxItemRefs, listInboxEntries } from './sop-inbox-item.query';
import { changeInboxStatus } from './sop-inbox-record.store';
import { findSimilarInboxPairs } from './sop-inbox-similarity.query';
import { SopInboxService } from './sop-inbox.service';

jest.mock('./sop-inbox-item.query', () => ({
  ...jest.requireActual<object>('./sop-inbox-item.query'),
  listInboxEntries: jest.fn(),
  findInboxItemRefs: jest.fn(),
}));
jest.mock('./sop-inbox-similarity.query', () => ({
  findSimilarInboxPairs: jest.fn(),
}));
jest.mock('./sop-inbox-record.store', () => ({ changeInboxStatus: jest.fn() }));

const listEntries = jest.mocked(listInboxEntries);
const findRefs = jest.mocked(findInboxItemRefs);
const findPairs = jest.mocked(findSimilarInboxPairs);
const change = jest.mocked(changeInboxStatus);

const manager = { query: jest.fn() };
const dataSource = { manager } as unknown as DataSource;
const scope = { workspaceId: WORKSPACE_ID, bookId: BOOK_ID };
const setting = { configId: EMBEDDING_CONFIG_ID, model: 'embed-1' };

const books = {
  assertExists: jest.fn(),
  latest: jest.fn(),
  usableEmbedding: jest.fn(),
};
const getWorkspaceTimezone = jest.fn();
const service = new SopInboxService(
  dataSource,
  books as unknown as SopInboxBooks,
  new StatisticsDateRangeResolver({
    getWorkspaceTimezone,
  } as unknown as WorkspacesService),
);

beforeEach(() => {
  jest.resetAllMocks();
  books.latest.mockResolvedValue(inboxVersion());
  books.usableEmbedding.mockResolvedValue({ setting, config: {} });
  listEntries.mockResolvedValue([]);
  findPairs.mockResolvedValue([]);
  getWorkspaceTimezone.mockResolvedValue('Asia/Seoul');
});

describe('목록', () => {
  const list = (query = {}) => service.list(WORKSPACE_ID, BOOK_ID, query);

  it('절차집이 없으면 이벤트를 읽지 않고 그 에러로 끝낸다 (REQ-SOPINBOX-013)', async () => {
    books.assertExists.mockRejectedValue(new NotFoundException());
    await expect(list()).rejects.toBeInstanceOf(NotFoundException);
    expect(listEntries).not.toHaveBeenCalled();
  });

  it.each([
    [undefined, ['new', 'reviewing']],
    ['open', ['new', 'reviewing']],
    ['resolved', ['resolved']],
    ['dismissed', ['dismissed']],
    ['all', ['new', 'reviewing', 'resolved', 'dismissed']],
  ] as const)('status 가 %s 이면 %j 만 읽는다', async (status, statuses) => {
    await list({ status });
    expect(listEntries).toHaveBeenCalledWith(
      manager,
      scope,
      setting,
      expect.objectContaining({ statuses }),
    );
  });

  it('시각까지 온 기간은 받은 시작 · 끝 시각을 그대로 쓴다', async () => {
    await list({
      period: 'custom',
      startDate: '2026-12-01T01:00:00.000Z',
      endDate: '2026-12-05T02:00:00.000Z',
    });
    expect(listEntries.mock.calls[0][3]).toMatchObject({
      from: new Date('2026-12-01T01:00:00.000Z'),
      to: new Date('2026-12-05T02:00:00.000Z'),
    });
  });

  // 조회는 끝 시각을 뺀다. 그래서 종료일 다음 날 0시를 넘기면 종료일 당일이 모두 들어간다.
  it.each([
    ['Asia/Seoul', '2026-11-30T15:00:00.000Z', '2026-12-05T15:00:00.000Z'],
    [
      'America/New_York',
      '2026-12-01T05:00:00.000Z',
      '2026-12-06T05:00:00.000Z',
    ],
  ])(
    '날짜만 온 기간은 워크스페이스 시간대로 종료일이 끝날 때까지다: %s',
    async (timezone, from, to) => {
      getWorkspaceTimezone.mockResolvedValue(timezone);
      await list({
        period: 'custom',
        startDate: '2026-12-01',
        endDate: '2026-12-05',
      });
      expect(getWorkspaceTimezone).toHaveBeenCalledWith(WORKSPACE_ID);
      expect(listEntries.mock.calls[0][3]).toMatchObject({
        from: new Date(from),
        to: new Date(to),
      });
    },
  );

  // 두 날을 넣어 센 날 수로 잰다. 이 기간의 뉴욕에는 25시간인 날이 있어 길이로 재면 90일도 막힌다.
  it.each([
    ['Asia/Seoul', '2026-10-03', '2026-12-31', '2027-01-01'],
    ['America/New_York', '2026-10-03', '2026-12-31', '2027-01-01'],
  ])(
    '날짜로 고른 90일은 읽고 91일은 400 이다: %s %s',
    async (timezone, startDate, day90, day91) => {
      getWorkspaceTimezone.mockResolvedValue(timezone);
      const custom = (endDate: string) =>
        list({ period: 'custom', startDate, endDate });
      await expect(custom(day91)).rejects.toBeInstanceOf(BadRequestException);
      expect(listEntries).not.toHaveBeenCalled();
      await expect(custom(day90)).resolves.toBeDefined();
    },
  );

  it('시각으로 고른 기간이 90일보다 길면 400 이고 이벤트를 읽지 않는다', async () => {
    const custom = (endDate: string) =>
      list({
        period: 'custom',
        startDate: '2026-01-01T00:00:00.000Z',
        endDate,
      });
    await expect(custom('2026-04-01T00:00:00.001Z')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(listEntries).not.toHaveBeenCalled();
    await expect(custom('2026-04-01T00:00:00.000Z')).resolves.toBeDefined();
  });

  it('300건을 넘으면 최신 300건만 싣고 limited 로 알린다', async () => {
    const entries = Array.from({ length: 301 }, (_, index) =>
      inboxEntry(301 - index),
    );
    listEntries.mockResolvedValue(entries.slice(0, 300));
    expect((await list()).limited).toBe(false);
    expect(listEntries.mock.calls[0][3].limit).toBe(301);

    listEntries.mockResolvedValue(entries);
    const result = await list();
    expect(result.limited).toBe(true);
    const ids = result.groups.flatMap((group) => group.items).map((i) => i.id);
    expect(ids).toHaveLength(300);
    expect(ids).not.toContain(1);
  });

  it('비슷한 글을 한 묶음으로 만들고 개념 이름은 최신 승인 버전에서 찾는다', async () => {
    listEntries.mockResolvedValue([
      inboxEntry(3, { kind: 'procedure', conceptId: 'gone' }),
      inboxEntry(2, {
        kind: 'procedure',
        conceptId: 'refund',
        embedded: true,
      }),
      inboxEntry(1, {
        kind: 'procedure',
        conceptId: 'refund',
        embedded: true,
      }),
    ]);
    findPairs.mockResolvedValue([{ a: 1, b: 2, similarity: 0.9 }]);
    const result = await list();
    expect(findPairs).toHaveBeenCalledWith(
      manager,
      setting,
      expect.objectContaining({ ids: [1, 2], buckets: [0, 0] }),
      0.75,
    );
    expect(
      result.groups.map((group) => ({
        concept: group.concept,
        ids: group.items.map((item) => item.id),
      })),
    ).toEqual([
      { concept: { id: 'refund', label: '환불' }, ids: [2, 1] },
      { concept: { id: 'gone', label: 'gone' }, ids: [3] },
    ]);
  });

  it('임베딩이 없는 항목 수를 센다. 글이 없는 항목은 세지 않는다', async () => {
    listEntries.mockResolvedValue([
      inboxEntry(3, { text: null, textState: 'missing' }),
      inboxEntry(2),
      inboxEntry(1, { embedded: true }),
    ]);
    expect((await list()).similarity).toEqual({ state: 'pending', missing: 1 });
    listEntries.mockResolvedValue([inboxEntry(1, { embedded: true })]);
    expect((await list()).similarity).toEqual({ state: 'ready', missing: 0 });
  });

  it('임베딩 설정을 쓸 수 없으면 글이 같은 항목끼리만 묶는다 (REQ-SOPINBOX-002)', async () => {
    books.usableEmbedding.mockResolvedValue(null);
    listEntries.mockResolvedValue([
      inboxEntry(3, { text: '환불' }),
      inboxEntry(2, { text: '배송' }),
      inboxEntry(1, { text: ' 환불 ' }),
    ]);
    const result = await list();
    expect(listEntries.mock.calls[0][2]).toBeNull();
    expect(findPairs).not.toHaveBeenCalled();
    expect(result.similarity).toEqual({ state: 'unavailable', missing: null });
    expect(
      result.groups.map((group) => group.items.map((item) => item.id)),
    ).toEqual([[3, 1], [2]]);
  });

  it('승인 버전이 없으면 latestVersion 이 null 이다', async () => {
    books.latest.mockResolvedValue(null);
    books.usableEmbedding.mockResolvedValue(null);
    expect(await list()).toEqual({
      latestVersion: null,
      limited: false,
      similarity: { state: 'unavailable', missing: null },
      groups: [],
    });
  });

  it('값이 없는 필드는 null 로 싣는다', async () => {
    listEntries.mockResolvedValue([
      inboxEntry(1, { text: null, textState: 'missing' }),
    ]);
    const [group] = (await list()).groups;
    expect(group).toMatchObject({ kind: 'concept', concept: null });
    expect(group.items[0]).toMatchObject({
      text: null,
      dismissReason: null,
      changedBy: null,
      changedAt: null,
      result: null,
      lastFailureReason: null,
    });
  });

  it('판정한 뒤 실패한 항목은 앞서 판정한 결과와 실패 이유를 함께 싣는다 (REQ-SOPINBOX-010)', async () => {
    listEntries.mockResolvedValue([
      inboxEntry(1, {
        kind: 'procedure',
        conceptId: 'refund',
        result: {
          outcome: 'concept_only',
          version: 3,
          conceptId: 'refund',
          procedureId: null,
          at: new Date('2026-12-02T00:00:00.000Z'),
        },
        lastFailureReason: 'time_limit',
      }),
    ]);
    const [item] = (await list()).groups[0].items;
    expect(item.result).toEqual({
      outcome: 'concept_only',
      version: 3,
      concept: { id: 'refund', label: '환불' },
      procedure: null,
      at: '2026-12-02T00:00:00.000Z',
    });
    expect(item.lastFailureReason).toBe('time_limit');
  });

  it('판정한 적 없이 실패한 항목은 결과 없이 실패 이유만 싣는다', async () => {
    listEntries.mockResolvedValue([
      inboxEntry(1, { lastFailureReason: 'provider_error' }),
    ]);
    const [item] = (await list()).groups[0].items;
    expect(item).toMatchObject({
      result: null,
      lastFailureReason: 'provider_error',
    });
  });

  it('원문의 자격 증명을 가리고 결과의 개념 · 절차에 이름을 붙인다', async () => {
    listEntries.mockResolvedValue([
      inboxEntry(1, {
        text: '토큰은 Bearer abcdefghijklmnopqrstuvwxyz0123456789 입니다',
        status: 'resolved',
        changedBy: { id: USER_ID, name: '김편집' },
        changedAt: new Date('2026-12-02T00:00:00.000Z'),
        result: {
          outcome: 'procedure_found',
          version: 4,
          conceptId: 'refund',
          procedureId: 'refund.request',
          at: new Date('2026-12-02T00:00:00.000Z'),
        },
      }),
    ]);
    const [item] = (await list({ status: 'all' })).groups[0].items;
    expect(item.text).toContain('토큰은');
    expect(item.text).not.toContain('abcdefghijklmnopqrstuvwxyz0123456789');
    expect(item).toMatchObject({
      changedBy: { id: USER_ID, name: '김편집' },
      changedAt: '2026-12-02T00:00:00.000Z',
      result: {
        outcome: 'procedure_found',
        version: 4,
        concept: { id: 'refund', label: '환불' },
        procedure: { id: 'refund.request', label: '환불 접수' },
        at: '2026-12-02T00:00:00.000Z',
      },
    });
    // 내부에서만 쓰는 값은 싣지 않는다
    expect(item).not.toHaveProperty('principalUserId');
    expect(item).not.toHaveProperty('nodeId');
  });
});

describe('상태 변경', () => {
  it('이 절차집의 항목만 바꾸고 나머지는 이유를 붙여 건너뛴다 (REQ-SOPINBOX-005 · 013)', async () => {
    const { executionId } = inboxEntry(1);
    findRefs.mockResolvedValue([
      { id: 2, executionId },
      { id: 1, executionId },
    ]);
    change.mockResolvedValue([1]);
    const result = await service.changeStatus(WORKSPACE_ID, BOOK_ID, USER_ID, {
      items: [
        { id: 1, from: 'new' },
        { id: 2, from: 'reviewing' },
        { id: 9, from: 'new' },
      ],
      status: 'dismissed',
      dismissReason: '광고 문의',
    });
    expect(findRefs).toHaveBeenCalledWith(manager, scope, [1, 2, 9]);
    expect(change).toHaveBeenCalledWith(dataSource, scope, {
      items: [
        { id: 1, executionId, from: 'new' },
        { id: 2, executionId, from: 'reviewing' },
      ],
      status: 'dismissed',
      dismissReason: '광고 문의',
      userId: USER_ID,
    });
    expect(result).toEqual({
      changed: [1],
      skipped: [
        { id: 2, reason: 'status_changed' },
        { id: 9, reason: 'not_found' },
      ],
    });
  });

  it('제외가 아닌 상태로 바꾸면 요청에 실린 사유를 저장하지 않는다', async () => {
    findRefs.mockResolvedValue([{ id: 1, executionId: 'exec-1' }]);
    change.mockResolvedValue([1]);
    await service.changeStatus(WORKSPACE_ID, BOOK_ID, USER_ID, {
      items: [{ id: 1, from: 'dismissed' }],
      status: 'reviewing',
      dismissReason: '남은 사유',
    });
    expect(change.mock.calls[0][2].dismissReason).toBeNull();
  });

  it('절차집이 없으면 아무것도 바꾸지 않는다', async () => {
    books.assertExists.mockRejectedValue(new NotFoundException());
    await expect(
      service.changeStatus(WORKSPACE_ID, BOOK_ID, USER_ID, {
        items: [{ id: 1, from: 'new' }],
        status: 'reviewing',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(change).not.toHaveBeenCalled();
  });
});
