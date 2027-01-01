import { NotFoundException } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { LlmService } from '../../llm/llm.service';
import {
  BOOK_ID,
  EMBEDDING_CONFIG_ID,
  inboxEntry,
  inboxVersion,
  WORKSPACE_ID,
} from './__test-utils__/sop-inbox-fixtures';
import type { SopInboxBooks } from './sop-inbox-books';
import { SopInboxEmbedService } from './sop-inbox-embed.service';
import { findInboxEntries } from './sop-inbox-item.query';
import { saveInboxEmbeddings } from './sop-inbox-record.store';

jest.mock('./sop-inbox-item.query', () => ({
  ...jest.requireActual<object>('./sop-inbox-item.query'),
  findInboxEntries: jest.fn(),
}));
jest.mock('./sop-inbox-record.store', () => ({
  saveInboxEmbeddings: jest.fn(),
}));

const findEntries = jest.mocked(findInboxEntries);
const save = jest.mocked(saveInboxEmbeddings);

const manager = { query: jest.fn() };
const dataSource = { manager } as unknown as DataSource;
const scope = { workspaceId: WORKSPACE_ID, bookId: BOOK_ID };
const setting = { configId: EMBEDDING_CONFIG_ID, model: 'embed-1' };
const config = { id: EMBEDDING_CONFIG_ID };
const embedTexts = jest.fn();
const books = {
  assertExists: jest.fn(),
  latest: jest.fn(),
  usableEmbedding: jest.fn(),
};
const service = new SopInboxEmbedService(
  dataSource,
  books as unknown as SopInboxBooks,
  { embed: embedTexts } as unknown as LlmService,
);
const embed = (ids: number[]) => service.embed(WORKSPACE_ID, BOOK_ID, ids);

beforeEach(() => {
  jest.resetAllMocks();
  books.latest.mockResolvedValue(inboxVersion());
  books.usableEmbedding.mockResolvedValue({ setting, config });
  embedTexts.mockImplementation((_config: unknown, texts: string[]) =>
    Promise.resolve(texts.map((_text, index) => [index + 1, 1])),
  );
  save.mockImplementation((_db, _scope, _setting, items) =>
    Promise.resolve(items.length),
  );
});

it('정리한 글이 같은 항목은 한 번만 계산해 함께 저장한다', async () => {
  const { executionId } = inboxEntry(1);
  findEntries.mockResolvedValue([
    inboxEntry(3, { text: '배송은요' }),
    inboxEntry(2, { text: '환불  해 주세요 ' }),
    inboxEntry(1, { text: '환불 해 주세요' }),
  ]);
  expect(await embed([1, 2, 3])).toEqual({ state: 'done', embedded: 3 });
  expect(findEntries).toHaveBeenCalledWith(manager, scope, setting, [1, 2, 3]);
  expect(embedTexts).toHaveBeenCalledTimes(1);
  expect(embedTexts).toHaveBeenCalledWith(
    config,
    ['환불 해 주세요', '배송은요'],
    'embed-1',
    { timeoutMs: 10_000, disableInnerRetry: true },
    'query',
  );
  expect(save.mock.calls[0]).toEqual([
    dataSource,
    scope,
    setting,
    [
      { id: 1, executionId, vector: [1, 1] },
      { id: 2, executionId, vector: [1, 1] },
      { id: 3, executionId, vector: [2, 1] },
    ],
  ]);
});

it('원문이 없거나 이미 임베딩이 있는 항목은 계산하지 않는다', async () => {
  findEntries.mockResolvedValue([
    inboxEntry(3, { embedded: true }),
    inboxEntry(2, { text: '   ' }),
    inboxEntry(1, { text: null, textState: 'missing' }),
  ]);
  expect(await embed([1, 2, 3, 99])).toEqual({ state: 'done', embedded: 0 });
  expect(embedTexts).not.toHaveBeenCalled();
});

it('임베딩 설정을 쓸 수 없으면 모델을 부르지 않는다', async () => {
  books.usableEmbedding.mockResolvedValue(null);
  expect(await embed([1])).toEqual({ state: 'unavailable', embedded: 0 });
  expect(findEntries).not.toHaveBeenCalled();
  expect(embedTexts).not.toHaveBeenCalled();
});

it('절차집이 없으면 그 에러로 끝낸다', async () => {
  books.assertExists.mockRejectedValue(new NotFoundException());
  await expect(embed([1])).rejects.toBeInstanceOf(NotFoundException);
  expect(embedTexts).not.toHaveBeenCalled();
});

describe('20건씩 계산하고 저장한다', () => {
  const entries = Array.from({ length: 45 }, (_, index) =>
    inboxEntry(index + 1),
  );

  it('앞의 묶음을 저장한 뒤 다음 묶음을 계산한다', async () => {
    findEntries.mockResolvedValue(entries);
    expect(await embed([1])).toEqual({ state: 'done', embedded: 45 });
    expect(
      embedTexts.mock.calls.map((call) => (call[1] as string[]).length),
    ).toEqual([20, 20, 5]);
    expect(save).toHaveBeenCalledTimes(3);
  });

  it.each([
    ['호출이 실패하면', () => Promise.reject(new Error('401'))],
    ['개수가 다르면', () => Promise.resolve([[1, 1]])],
    [
      '숫자가 아닌 값이 있으면',
      () => Promise.resolve(Array.from({ length: 20 }, () => [Number.NaN])),
    ],
  ])('%s failed 이고 앞서 저장한 수를 알린다', async (_label, second) => {
    findEntries.mockResolvedValue(entries);
    embedTexts
      .mockImplementationOnce((_config: unknown, texts: string[]) =>
        Promise.resolve(texts.map(() => [1, 1])),
      )
      .mockImplementationOnce(second);
    expect(await embed([1])).toEqual({ state: 'failed', embedded: 20 });
    expect(embedTexts).toHaveBeenCalledTimes(2);
    expect(save).toHaveBeenCalledTimes(1);
  });
});

describe('모델 호출의 재시도', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Math, 'random').mockReturnValue(0);
    findEntries.mockResolvedValue([inboxEntry(1)]);
  });
  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  it.each(['429 Too Many Requests', '503', 'Connection error.'])(
    '일시 오류 「%s」는 1초 · 4초 뒤에 두 번까지 다시 부른다',
    async (message) => {
      /** 시각(ms)마다 그때까지 부른 횟수를 확인한다 */
      const expectCalls = async (steps: [at: number, calls: number][]) => {
        let now = 0;
        for (const [at, calls] of steps) {
          await jest.advanceTimersByTimeAsync(at - now);
          now = at;
          expect(embedTexts).toHaveBeenCalledTimes(calls);
        }
      };
      const steps: [number, number][] = [
        [999, 1],
        [1_000, 2],
        [4_999, 2],
        [5_000, 3],
      ];

      embedTexts
        .mockRejectedValueOnce(new Error(message))
        .mockRejectedValueOnce(new Error(message));
      const pending = embed([1]);
      await expectCalls(steps);
      expect(await pending).toEqual({ state: 'done', embedded: 1 });

      embedTexts.mockClear();
      embedTexts.mockRejectedValue(new Error(message));
      const failed = embed([1]);
      await expectCalls([...steps, [9_999, 3]]);
      expect(await failed).toEqual({ state: 'failed', embedded: 0 });
    },
  );

  it('응답이 없는 호출도 10초가 지나면 실패로 끝내고 다시 부르지 않는다', async () => {
    embedTexts.mockReturnValue(new Promise(() => undefined));
    const settled = jest.fn();
    const pending = embed([1]).then(settled);

    await jest.advanceTimersByTimeAsync(9_999);
    expect(settled).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await pending;

    expect(settled).toHaveBeenCalledWith({ state: 'failed', embedded: 0 });
    expect(embedTexts).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });

  it('재시도를 합쳐 10초가 지나면 더 부르지 않고 실패로 끝낸다', async () => {
    embedTexts.mockRejectedValue(
      Object.assign(new Error('429'), {
        headers: new Headers({ 'retry-after': '30' }),
      }),
    );
    const pending = embed([1]);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(await pending).toEqual({ state: 'failed', embedded: 0 });
    await jest.advanceTimersByTimeAsync(60_000);
    expect(embedTexts).toHaveBeenCalledTimes(1);
  });
});
