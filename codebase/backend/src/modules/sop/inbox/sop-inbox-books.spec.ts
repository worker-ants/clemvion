import { NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { ModelConfigService } from '../../model-config/model-config.service';
import type { ProcedureBook } from '../procedure-books/entities/procedure-book.entity';
import type { ProcedureBookPortFactory } from '../procedure-books/procedure-book-port';
import {
  BOOK_ID,
  EMBEDDING_CONFIG_ID,
  inboxVersion,
  WORKSPACE_ID,
} from './__test-utils__/sop-inbox-fixtures';
import { SopInboxBooks } from './sop-inbox-books';

const findOne = jest.fn();
const findEntity = jest.fn();
const latest = jest.fn();
const forBook = jest.fn(() => ({ latest }));
const books = new SopInboxBooks(
  { findOne } as unknown as Repository<ProcedureBook>,
  { forBook } as unknown as ProcedureBookPortFactory,
  { findEntity } as unknown as ModelConfigService,
);

beforeEach(() => {
  jest.clearAllMocks();
  findEntity.mockResolvedValue({
    id: EMBEDDING_CONFIG_ID,
    defaultModel: 'embed-1',
  });
});

it('다른 워크스페이스의 절차집은 404 다', async () => {
  findOne.mockResolvedValue(null);
  await expect(books.assertExists(WORKSPACE_ID, BOOK_ID)).rejects.toMatchObject(
    { response: { code: 'RESOURCE_NOT_FOUND' } },
  );
  expect(findOne).toHaveBeenCalledWith(
    expect.objectContaining({
      where: { id: BOOK_ID, workspaceId: WORKSPACE_ID },
    }),
  );
});

it('최신 승인 버전은 워크스페이스와 절차집으로 읽는다', async () => {
  const version = inboxVersion();
  latest.mockResolvedValue(version);
  expect(await books.latest(WORKSPACE_ID, BOOK_ID)).toBe(version);
  expect(forBook).toHaveBeenCalledWith(WORKSPACE_ID, BOOK_ID);
});

describe('usableEmbedding', () => {
  const usable = (version = inboxVersion()) =>
    books.usableEmbedding(WORKSPACE_ID, version);

  it('승인 버전에 적힌 설정과 모델을 돌려준다', async () => {
    expect(await usable()).toEqual({
      setting: { configId: EMBEDDING_CONFIG_ID, model: 'embed-1' },
      config: { id: EMBEDDING_CONFIG_ID, defaultModel: 'embed-1' },
    });
    expect(findEntity).toHaveBeenCalledWith(
      EMBEDDING_CONFIG_ID,
      WORKSPACE_ID,
      'embedding',
    );
  });

  it('설정이 지워졌으면 쓸 수 없다', async () => {
    findEntity.mockRejectedValue(new NotFoundException());
    expect(await usable()).toBeNull();
  });

  it('설정의 모델이 승인 버전과 다르면 쓸 수 없다', async () => {
    findEntity.mockResolvedValue({ defaultModel: 'embed-2' });
    expect(await usable()).toBeNull();
  });

  it('승인 버전이 없거나 임베딩이 없으면 설정을 읽지 않는다', async () => {
    expect(await books.usableEmbedding(WORKSPACE_ID, null)).toBeNull();
    expect(await usable({ ...inboxVersion(), embeddings: null })).toBeNull();
    expect(findEntity).not.toHaveBeenCalled();
  });

  it('설정을 읽다 난 다른 에러는 감추지 않는다', async () => {
    findEntity.mockRejectedValue(new Error('connection lost'));
    await expect(usable()).rejects.toThrow('connection lost');
  });
});
