import { NotFoundException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import type { ModelConfigService } from '../../model-config/model-config.service';
import type { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import { ModelConfigUsagesService } from './model-config-usages.service';

const WS = '00000000-0000-4000-8000-000000000001';
const CONFIG = '00000000-0000-4000-8000-0000000000c1';
const BOOK_A = '00000000-0000-4000-8000-0000000000b1';
const BOOK_B = '00000000-0000-4000-8000-0000000000b2';

/** 체인 끝(`getRawMany`)만 값을 돌려주는 쿼리 빌더 대역. 부른 메서드와 인자를 `calls` 에 남긴다. */
function queryBuilderMock(rows: unknown[]) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const qb: object = new Proxy(
    {},
    {
      get(_target, prop: string) {
        if (prop === 'then') return undefined;
        return (...args: unknown[]) => {
          calls.push({ method: prop, args });
          return prop === 'getRawMany' ? Promise.resolve(rows) : qb;
        };
      },
    },
  );
  return { qb, calls };
}

// 최신 승인 버전만 고르는 SQL 과 워크스페이스 격리는 실제 DB 로 `model-config-usages.e2e-spec.ts` 가 본다.
describe('ModelConfigUsagesService', () => {
  let findEntity: jest.Mock;
  let createQueryBuilder: jest.Mock;
  let service: ModelConfigUsagesService;

  beforeEach(() => {
    findEntity = jest.fn().mockResolvedValue({ id: CONFIG });
    createQueryBuilder = jest.fn();
    service = new ModelConfigUsagesService(
      { createQueryBuilder } as unknown as Repository<ProcedureBookVersion>,
      { findEntity } as unknown as ModelConfigService,
    );
  });

  it('maps rows to items in query order', async () => {
    const { qb } = queryBuilderMock([
      { book_id: BOOK_A, book_name: '교환 절차', version: 3 },
      { book_id: BOOK_B, book_name: '환불 절차', version: 1 },
    ]);
    createQueryBuilder.mockReturnValue(qb);

    await expect(service.findUsages(CONFIG, WS)).resolves.toEqual({
      items: [
        {
          procedureBookId: BOOK_A,
          procedureBookName: '교환 절차',
          version: 3,
        },
        {
          procedureBookId: BOOK_B,
          procedureBookName: '환불 절차',
          version: 1,
        },
      ],
    });
  });

  it('returns an empty list when no book uses the config', async () => {
    createQueryBuilder.mockReturnValue(queryBuilderMock([]).qb);

    await expect(service.findUsages(CONFIG, WS)).resolves.toEqual({
      items: [],
    });
  });

  it('checks the config in the requested workspace and scopes the books to it', async () => {
    const { qb, calls } = queryBuilderMock([]);
    createQueryBuilder.mockReturnValue(qb);

    await service.findUsages(CONFIG, WS);

    expect(findEntity).toHaveBeenCalledWith(CONFIG, WS);
    expect(calls).toContainEqual({
      method: 'where',
      args: ['b.workspace_id = :workspaceId', { workspaceId: WS }],
    });
    expect(calls).toContainEqual({
      method: 'andWhere',
      args: ['v.embedding_config_id = :configId', { configId: CONFIG }],
    });
  });

  it('propagates MODEL_CONFIG_NOT_FOUND without querying books', async () => {
    const notFound = new NotFoundException({ code: 'MODEL_CONFIG_NOT_FOUND' });
    findEntity.mockRejectedValue(notFound);

    await expect(service.findUsages(CONFIG, WS)).rejects.toBe(notFound);
    expect(createQueryBuilder).not.toHaveBeenCalled();
  });
});
