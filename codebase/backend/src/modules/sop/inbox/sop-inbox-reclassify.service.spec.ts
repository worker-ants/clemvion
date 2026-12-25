import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { LlmService } from '../../llm/llm.service';
import type { SopLlmAdapterFactory } from '../llm/sop-llm.adapter.factory';
import {
  classifySopMessage,
  SopTurnAbortedError,
  type SopMessageClassification,
  type SopMessageClassifyInput,
  type SopMessageClassifyPorts,
} from '../runner';
import type { SopQueryEmbedder } from '../tool/sop-query-embedder';
import type { SopToolExecutor } from '../tool/sop-tool-executor';
import {
  BOOK_ID,
  inboxEntry,
  inboxVersion,
  NODE_ID,
  USER_ID,
  WORKSPACE_ID,
} from './__test-utils__/sop-inbox-fixtures';
import type { SopInboxBooks } from './sop-inbox-books';
import { readInboxHistoryEvents } from './sop-inbox-history';
import { findInboxEntries } from './sop-inbox-item.query';
import { readInboxNodeModels } from './sop-inbox-model.query';
import { SopInboxReclassifyService } from './sop-inbox-reclassify.service';
import {
  leaseInboxItems,
  releaseInboxLeases,
  saveInboxResult,
} from './sop-inbox-record.store';

jest.mock('../runner', () => ({
  ...jest.requireActual<object>('../runner'),
  classifySopMessage: jest.fn(),
}));
jest.mock('./sop-inbox-item.query', () => ({
  ...jest.requireActual<object>('./sop-inbox-item.query'),
  findInboxEntries: jest.fn(),
}));
jest.mock('./sop-inbox-history', () => ({
  ...jest.requireActual<object>('./sop-inbox-history'),
  readInboxHistoryEvents: jest.fn(),
}));
jest.mock('./sop-inbox-model.query', () => ({
  ...jest.requireActual<object>('./sop-inbox-model.query'),
  readInboxNodeModels: jest.fn(),
}));
jest.mock('./sop-inbox-record.store', () => ({
  leaseInboxItems: jest.fn(),
  saveInboxResult: jest.fn(),
  releaseInboxLeases: jest.fn(),
}));

const classify = jest.mocked(classifySopMessage);
const findEntries = jest.mocked(findInboxEntries);
const readHistory = jest.mocked(readInboxHistoryEvents);
const readModels = jest.mocked(readInboxNodeModels);
const lease = jest.mocked(leaseInboxItems);
const save = jest.mocked(saveInboxResult);
const release = jest.mocked(releaseInboxLeases);

const manager = { query: jest.fn() };
const dataSource = { manager } as unknown as DataSource;
const scope = { workspaceId: WORKSPACE_ID, bookId: BOOK_ID };
const books = { assertExists: jest.fn(), latest: jest.fn() };
const createLlm = jest.fn();
const resolveConfig = jest.fn();
const embedder = { embed: jest.fn() };
const tools = { principalRoles: jest.fn() };
const service = new SopInboxReclassifyService(
  dataSource,
  books as unknown as SopInboxBooks,
  { create: createLlm } as unknown as SopLlmAdapterFactory,
  { resolveConfig } as unknown as LlmService,
  embedder as unknown as SopQueryEmbedder,
  tools as unknown as SopToolExecutor,
);
const reclassify = (ids: number[]) =>
  service.reclassify(WORKSPACE_ID, BOOK_ID, USER_ID, ids);

const found: SopMessageClassification = {
  outcome: 'procedure_found',
  reason: null,
  conceptId: 'refund',
  procedureId: 'refund.request',
};
const none: SopMessageClassification = {
  outcome: 'none',
  reason: null,
  conceptId: null,
  procedureId: null,
};

beforeEach(() => {
  jest.resetAllMocks();
  books.latest.mockResolvedValue(inboxVersion());
  createLlm.mockImplementation(() => ({ classify: jest.fn() }));
  resolveConfig.mockResolvedValue({ defaultModel: 'chat-1' });
  readHistory.mockResolvedValue(new Map());
  readModels.mockResolvedValue(new Map());
  lease.mockImplementation((_db, _scope, items) =>
    Promise.resolve(
      items.map(({ id }) => ({
        id,
        state: 'leased' as const,
        status: 'new' as const,
      })),
    ),
  );
  save.mockImplementation((_db, _scope, input) =>
    Promise.resolve(
      input.classification.outcome === 'procedure_found' ? 'resolved' : 'new',
    ),
  );
  classify.mockResolvedValue(found);
});

const withEntries = (...entries: ReturnType<typeof inboxEntry>[]) =>
  findEntries.mockResolvedValue(entries);

describe('결과', () => {
  it('요청한 순서로 결과와 저장한 뒤의 상태를 싣는다 (REQ-SOPINBOX-009)', async () => {
    withEntries(inboxEntry(2), inboxEntry(1));
    classify.mockImplementation((input) =>
      Promise.resolve(input.text === '글 1' ? found : none),
    );
    expect(await reclassify([2, 1])).toEqual({
      version: 4,
      items: [
        {
          id: 2,
          outcome: 'none',
          reason: null,
          status: 'new',
          concept: null,
          procedure: null,
        },
        {
          id: 1,
          outcome: 'procedure_found',
          reason: null,
          status: 'resolved',
          concept: { id: 'refund', label: '환불' },
          procedure: { id: 'refund.request', label: '환불 접수' },
        },
      ],
    });
    const token = lease.mock.calls[0][3];
    expect(save).toHaveBeenCalledWith(manager, scope, {
      id: 1,
      leaseToken: token,
      version: 4,
      userId: USER_ID,
      classification: found,
    });
  });

  it('승인 버전은 요청마다 한 번 읽는다', async () => {
    withEntries(inboxEntry(1), inboxEntry(2), inboxEntry(3));
    await reclassify([1, 2, 3]);
    expect(books.latest).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['not_open', 'not_open', 'dismissed'],
    ['in_progress', 'in_progress', 'reviewing'],
    ['gone', 'not_found', null],
  ] as const)(
    '점유하지 못한 항목(%s)은 %s 로 건너뛰고 분류하지 않는다',
    async (state, reason, status) => {
      withEntries(inboxEntry(1));
      lease.mockResolvedValue([{ id: 1, state, status }]);
      expect((await reclassify([1])).items).toEqual([
        {
          id: 1,
          outcome: 'skipped',
          reason,
          status,
          concept: null,
          procedure: null,
        },
      ]);
      expect(classify).not.toHaveBeenCalled();
      expect(save).not.toHaveBeenCalled();
    },
  );

  it('일부만 점유하지 못하면 점유한 항목의 원문만 분류해 그 항목에 저장한다', async () => {
    withEntries(inboxEntry(1), inboxEntry(2), inboxEntry(3));
    lease.mockResolvedValue([
      { id: 1, state: 'in_progress', status: 'new' },
      { id: 2, state: 'leased', status: 'new' },
      { id: 3, state: 'leased', status: 'new' },
    ]);
    const { items } = await reclassify([1, 2, 3]);
    expect(items.map(({ id, outcome }) => [id, outcome])).toEqual([
      [1, 'skipped'],
      [2, 'procedure_found'],
      [3, 'procedure_found'],
    ]);
    expect(classify.mock.calls.map(([input]) => input.text)).toEqual([
      '글 2',
      '글 3',
    ]);
    expect(save.mock.calls.map((call) => call[2].id)).toEqual([2, 3]);
  });

  it('이 절차집에 없는 항목은 not_found 다 (REQ-SOPINBOX-013)', async () => {
    withEntries();
    expect((await reclassify([9])).items[0]).toMatchObject({
      outcome: 'skipped',
      reason: 'not_found',
      status: null,
    });
  });

  it.each([
    ['원문이 없으면', { text: null, textState: 'missing' as const }],
    ['고객 정보가 지워졌으면', { principalDropped: true }],
  ])('%s 점유하지 않고 no_input 으로 건너뛴다', async (_label, overrides) => {
    withEntries(inboxEntry(1, { status: 'reviewing', ...overrides }));
    expect((await reclassify([1])).items[0]).toMatchObject({
      outcome: 'skipped',
      reason: 'no_input',
      status: 'reviewing',
    });
    expect(lease.mock.calls.flatMap((call) => call[2])).toEqual([]);
    expect(classify).not.toHaveBeenCalled();
  });

  it('열려 있지 않으면 원문이 없어도 not_open 이다', async () => {
    withEntries(
      inboxEntry(1, { status: 'dismissed', text: null, textState: 'missing' }),
    );
    expect((await reclassify([1])).items[0]).toMatchObject({
      reason: 'not_open',
      status: 'dismissed',
    });
  });

  it('저장하기 전에 점유를 잃었거나 지워졌으면 not_found 로 건너뛴다', async () => {
    withEntries(inboxEntry(1));
    save.mockResolvedValue(null);
    expect((await reclassify([1])).items[0]).toEqual({
      id: 1,
      outcome: 'skipped',
      reason: 'not_found',
      status: null,
      concept: null,
      procedure: null,
    });
  });

  it('승인 버전이 없으면 모두 not_found 이고 version 은 null 이다', async () => {
    books.latest.mockResolvedValue(null);
    expect(await reclassify([1])).toMatchObject({
      version: null,
      items: [{ id: 1, outcome: 'skipped', reason: 'not_found' }],
    });
    expect(lease).not.toHaveBeenCalled();
  });

  it('절차집이 없으면 그 에러로 끝낸다', async () => {
    books.assertExists.mockRejectedValue(new NotFoundException());
    await expect(reclassify([1])).rejects.toBeInstanceOf(NotFoundException);
    expect(findEntries).not.toHaveBeenCalled();
  });
});

describe('분류에 쓰는 값 (REQ-SOPINBOX-009)', () => {
  const inputOf = (call = 0): SopMessageClassifyInput =>
    classify.mock.calls[call][0];

  it('원문 · 기준 개념 · 고객 · 앞 대화를 넘긴다', async () => {
    withEntries(
      inboxEntry(1, {
        kind: 'procedure',
        conceptId: 'refund',
        principalUserId: 'customer-1',
        turnIndex: 2,
      }),
    );
    readHistory.mockResolvedValue(
      new Map([
        [
          1,
          [
            {
              turnIndex: 1,
              type: 'turn_start',
              data: { input: { kind: 'message', text: '안녕하세요' } },
            },
            { turnIndex: 1, type: 'reply', data: { text: '무엇을 도울까요' } },
          ],
        ],
      ]),
    );
    await reclassify([1]);
    expect(inputOf()).toMatchObject({
      version: inboxVersion(),
      workspaceId: WORKSPACE_ID,
      principal: { userId: 'customer-1', source: null },
      history: [
        { role: 'customer', text: '안녕하세요' },
        { role: 'agent', text: '무엇을 도울까요' },
      ],
      text: '글 1',
      baseConceptId: 'refund',
    });
  });

  it('로그인하지 않은 고객은 principal 이 null 이다', async () => {
    withEntries(inboxEntry(1));
    await reclassify([1]);
    expect(inputOf().principal).toBeNull();
  });

  it('역할은 도구 실행기의 principalRoles 로 구하고 임베딩은 신호를 기다리지 않는 포트를 쓴다', async () => {
    withEntries(inboxEntry(1));
    await reclassify([1]);
    const ports: SopMessageClassifyPorts = classify.mock.calls[0][1];
    expect(ports.tools).toBe(tools);
    expect(ports.embedding).toBe(embedder);
  });

  it('모델은 원래 노드의 지금 설정이고 노드가 없으면 워크스페이스 기본이다', async () => {
    const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    withEntries(inboxEntry(1), inboxEntry(2, { nodeId: other }));
    const choice = { llmConfigId: 'config-1', model: 'chat-9' };
    readModels.mockResolvedValue(new Map([[NODE_ID, choice]]));
    await reclassify([1, 2]);
    expect(readModels).toHaveBeenCalledWith(manager, WORKSPACE_ID, [
      NODE_ID,
      other,
    ]);
    expect(createLlm.mock.calls.map((call) => call[0])).toEqual([
      { judgment: choice },
      { judgment: { llmConfigId: null, model: null } },
    ]);
    expect(resolveConfig.mock.calls).toEqual([
      ['config-1', WORKSPACE_ID],
      [undefined, WORKSPACE_ID],
    ]);
  });

  it('어댑터는 항목마다 따로 만든다', async () => {
    withEntries(inboxEntry(1), inboxEntry(2));
    await reclassify([1, 2]);
    expect(createLlm).toHaveBeenCalledTimes(2);
    const [first, second] = classify.mock.calls.map((call) => call[1].llm);
    expect(first).not.toBe(second);
  });
});

describe('실패', () => {
  it.each([
    ['지워진 설정', new NotFoundException()],
    ['기본 설정 없음', new BadRequestException()],
  ])('쓸 모델 설정이 없으면(%s) model_unavailable 이다', async (_l, error) => {
    withEntries(inboxEntry(1));
    resolveConfig.mockRejectedValue(error);
    expect((await reclassify([1])).items[0]).toMatchObject({
      outcome: 'failed',
      reason: 'model_unavailable',
      status: 'new',
    });
    expect(classify).not.toHaveBeenCalled();
    expect(save.mock.calls[0][2].classification).toEqual({
      outcome: 'failed',
      reason: 'model_unavailable',
      conceptId: null,
      procedureId: null,
    });
  });

  it('한 항목이 에러로 끝나도 다른 항목은 저장하고 점유를 모두 푼 뒤 에러를 던진다', async () => {
    withEntries(inboxEntry(1), inboxEntry(2));
    classify.mockImplementation((input) =>
      input.text === '글 1'
        ? Promise.reject(new Error('unexpected'))
        : Promise.resolve(found),
    );
    await expect(reclassify([1, 2])).rejects.toThrow('unexpected');
    expect(save.mock.calls.map((call) => call[2].id)).toEqual([2]);
    expect(release).toHaveBeenCalledWith(
      manager,
      scope,
      [1, 2],
      lease.mock.calls[0][3],
    );
  });

  it('저장한 뒤 점유를 풀지 못해도 결과를 돌려준다', async () => {
    withEntries(inboxEntry(1));
    release.mockRejectedValue(new Error('release down'));
    expect((await reclassify([1])).items[0]).toMatchObject({
      outcome: 'procedure_found',
      status: 'resolved',
    });
  });

  it('분류가 에러로 끝나고 점유도 풀지 못하면 처음 에러를 던진다', async () => {
    withEntries(inboxEntry(1));
    classify.mockRejectedValue(new Error('unexpected'));
    release.mockRejectedValue(new Error('release down'));
    await expect(reclassify([1])).rejects.toThrow('unexpected');
  });

  it('점유한 뒤 앞 대화를 읽다 실패해도 점유를 푼다', async () => {
    withEntries(inboxEntry(1));
    readHistory.mockRejectedValue(new Error('db down'));
    await expect(reclassify([1])).rejects.toThrow('db down');
    expect(release).toHaveBeenCalledWith(
      manager,
      scope,
      [1],
      lease.mock.calls[0][3],
    );
  });
});

describe('동시 실행과 시간 한도 (REQ-SOPINBOX-010)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('한 번에 4건까지 분류하고 하나가 끝나면 다른 항목을 기다리지 않고 저장한다', async () => {
    withEntries(...[1, 2, 3, 4, 5, 6].map((id) => inboxEntry(id)));
    const finish: (() => void)[] = [];
    classify.mockImplementation(
      () => new Promise((resolve) => finish.push(() => resolve(found))),
    );
    const result = reclassify([1, 2, 3, 4, 5, 6]);
    await jest.advanceTimersByTimeAsync(0);
    expect(finish).toHaveLength(4);
    for (let index = 0; index < 6; index += 1) {
      finish[index]();
      await jest.advanceTimersByTimeAsync(0);
      expect(save).toHaveBeenCalledTimes(index + 1);
      expect(finish).toHaveLength(Math.min(6, index + 5));
    }
    expect((await result).items).toHaveLength(6);
  });

  it('45초가 되면 진행 중인 분류를 끊고 남은 항목도 time_limit 로 끝낸다', async () => {
    withEntries(...[1, 2, 3, 4, 5].map((id) => inboxEntry(id)));
    classify.mockImplementation(
      ({ signal }) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () =>
            reject(new SopTurnAbortedError()),
          );
        }),
    );
    const result = reclassify([1, 2, 3, 4, 5]);
    await jest.advanceTimersByTimeAsync(44_999);
    expect(save).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    const { items } = await result;
    expect(items.map((item) => [item.outcome, item.reason])).toEqual(
      Array.from({ length: 5 }, () => ['failed', 'time_limit']),
    );
    expect(classify).toHaveBeenCalledTimes(4);
    expect(save).toHaveBeenCalledTimes(5);
  });

  it('시한이 된 뒤 분류가 끝난 답도 그대로 쓴다', async () => {
    withEntries(inboxEntry(1));
    classify.mockImplementation(
      () =>
        new Promise((resolve) => {
          setTimeout(() => resolve(found), 45_000);
        }),
    );
    const result = reclassify([1]);
    await jest.advanceTimersByTimeAsync(45_000);
    expect((await result).items[0].outcome).toBe('procedure_found');
  });

  it('시한에 끊긴 임베딩 때문에 후보를 추리지 못했으면 time_limit 이다', async () => {
    withEntries(inboxEntry(1));
    classify.mockImplementation(
      ({ signal }) =>
        new Promise((resolve) => {
          signal?.addEventListener('abort', () =>
            resolve({
              outcome: 'failed',
              reason: 'narrow_failed',
              conceptId: null,
              procedureId: null,
            }),
          );
        }),
    );
    const result = reclassify([1]);
    await jest.advanceTimersByTimeAsync(45_000);
    expect((await result).items[0]).toMatchObject({ reason: 'time_limit' });
  });

  it('끝나면 시한 타이머를 남기지 않는다', async () => {
    withEntries(inboxEntry(1));
    await reclassify([1]);
    expect(jest.getTimerCount()).toBe(0);
  });
});
