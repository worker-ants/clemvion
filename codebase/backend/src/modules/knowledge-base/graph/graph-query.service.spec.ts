import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { NotFoundException } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { GraphQueryService } from './graph-query.service';
import { KnowledgeBase } from '../entities/knowledge-base.entity';
import { GraphEntity } from '../entities/entity.entity';
import { GraphRelation } from '../entities/relation.entity';
import { KbStatsHelper } from './kb-stats.helper';

describe('GraphQueryService', () => {
  let service: GraphQueryService;
  let mockKbRepo: Record<string, jest.Mock>;
  let mockEntityRepo: Record<string, jest.Mock>;
  let mockRelationRepo: Record<string, jest.Mock>;
  let mockDataSource: Record<string, jest.Mock>;

  beforeEach(async () => {
    const qbStub = {
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      leftJoinAndSelect: jest.fn().mockReturnThis(),
      take: jest.fn().mockReturnThis(),
      skip: jest.fn().mockReturnThis(),
      getCount: jest.fn().mockResolvedValue(0),
      getMany: jest.fn().mockResolvedValue([]),
    };

    mockKbRepo = {
      findOne: jest.fn(),
    };
    mockEntityRepo = {
      createQueryBuilder: jest.fn(() => ({ ...qbStub })),
      findOne: jest.fn(),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    mockRelationRepo = {
      createQueryBuilder: jest.fn(() => ({ ...qbStub })),
      findOne: jest.fn(),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    mockDataSource = {
      query: jest.fn().mockResolvedValue([]),
    };

    const mockKbStats = {
      refresh: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GraphQueryService,
        { provide: getRepositoryToken(KnowledgeBase), useValue: mockKbRepo },
        { provide: getRepositoryToken(GraphEntity), useValue: mockEntityRepo },
        {
          provide: getRepositoryToken(GraphRelation),
          useValue: mockRelationRepo,
        },
        { provide: DataSource, useValue: mockDataSource },
        { provide: KbStatsHelper, useValue: mockKbStats },
      ],
    }).compile();
    service = module.get(GraphQueryService);
  });

  it('throws KB_NOT_GRAPH_MODE for vector-mode KB', async () => {
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      ragMode: 'vector',
    });

    await expect(
      service.listEntities('kb-1', 'ws-1', {}),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'KB_NOT_GRAPH_MODE' }),
    });
  });

  it('throws NotFoundException when KB does not exist', async () => {
    mockKbRepo.findOne.mockResolvedValue(null);
    await expect(
      service.listEntities('missing', 'ws-1', {}),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  // 정렬은 CONV-URL §4.1 규칙 2 를 따른다. 기본 요청의 정렬(등장 횟수 · 가중치 내림차순)은 정렬을 받기 전과 같다.
  describe('목록 정렬', () => {
    type OrderCall = [column: string, direction: 'ASC' | 'DESC'];

    /** 목록을 한 번 부르고 ORDER BY 를 쌓은 순서대로 돌려준다. */
    async function orderOf(
      list: 'listEntities' | 'listRelations',
      query: { sort?: string; order?: 'asc' | 'desc' },
    ): Promise<OrderCall[]> {
      mockKbRepo.findOne.mockResolvedValue({
        id: 'kb-1',
        workspaceId: 'ws-1',
        ragMode: 'graph',
      });
      const calls: OrderCall[] = [];
      const qb: Record<string, jest.Mock> = {
        getCount: jest.fn().mockResolvedValue(0),
        getMany: jest.fn().mockResolvedValue([]),
      };
      for (const m of ['where', 'leftJoinAndSelect', 'skip', 'take']) {
        qb[m] = jest.fn().mockReturnThis();
      }
      for (const m of ['orderBy', 'addOrderBy']) {
        qb[m] = jest.fn((...args: OrderCall) => {
          calls.push(args);
          return qb;
        });
      }
      mockEntityRepo.createQueryBuilder = jest.fn(() => qb);
      mockRelationRepo.createQueryBuilder = jest.fn(() => qb);
      await service[list]('kb-1', 'ws-1', query);
      return calls;
    }

    it('엔티티 기본 정렬은 등장 횟수 내림차순, 이름 오름차순이다', async () => {
      const expected = [
        ['e.mentionCount', 'DESC'],
        ['e.name', 'ASC'],
        ['e.id', 'ASC'],
      ];
      expect(await orderOf('listEntities', {})).toEqual(expected);
      expect(
        await orderOf('listEntities', { sort: 'mention_count', order: 'desc' }),
      ).toEqual(expected);
    });

    it('관계 기본 정렬은 가중치 내림차순, 서술어 오름차순이다', async () => {
      const expected = [
        ['r.weight', 'DESC'],
        ['r.predicate', 'ASC'],
        ['r.id', 'ASC'],
      ];
      expect(await orderOf('listRelations', {})).toEqual(expected);
      expect(
        await orderOf('listRelations', { sort: 'weight', order: 'desc' }),
      ).toEqual(expected);
    });

    it.each([
      ['listEntities', 'type', 'e.type', 'e.name'],
      ['listRelations', 'created_at', 'r.createdAt', 'r.predicate'],
    ] as const)(
      '%s 는 sort=%s 를 order 방향으로 정렬한다',
      async (list, sort, column, tieBreaker) => {
        for (const order of ['asc', 'desc'] as const) {
          expect(await orderOf(list, { sort, order })).toEqual([
            [column, order.toUpperCase()],
            [tieBreaker, 'ASC'],
            [`${column[0]}.id`, 'ASC'],
          ]);
        }
      },
    );

    // 같은 컬럼을 addOrderBy 로 다시 쌓으면 TypeORM 이 앞의 방향을 덮어쓴다.
    it.each([
      ['listEntities', 'name', 'e.name'],
      ['listRelations', 'predicate', 'r.predicate'],
    ] as const)(
      '%s 의 sort=%s 는 동순위 컬럼과 같아도 방향을 지킨다',
      async (list, sort, column) => {
        expect(await orderOf(list, { sort, order: 'desc' })).toEqual([
          [column, 'DESC'],
          [`${column[0]}.id`, 'ASC'],
        ]);
      },
    );

    it.each(['created_at', 'unknown_col', 'constructor', 'predicate'])(
      '엔티티 목록은 허용 밖 sort=%s 를 등장 횟수로 폴백하고 order 는 반영한다',
      async (sort) => {
        expect(
          (await orderOf('listEntities', { sort, order: 'asc' }))[0],
        ).toEqual(['e.mentionCount', 'ASC']);
      },
    );

    it.each(['mention_count', 'unknown_col', 'constructor'])(
      '관계 목록은 허용 밖 sort=%s 를 가중치로 폴백하고 order 는 반영한다',
      async (sort) => {
        expect(
          (await orderOf('listRelations', { sort, order: 'asc' }))[0],
        ).toEqual(['r.weight', 'ASC']);
      },
    );
  });

  it('clamps visualization limit between 1 and 200', async () => {
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      ragMode: 'graph',
    });
    const takeSpy = jest.fn().mockReturnThis();
    const qb = {
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockReturnThis(),
      addOrderBy: jest.fn().mockReturnThis(),
      take: takeSpy,
      getMany: jest.fn().mockResolvedValue([]),
    };
    mockEntityRepo.createQueryBuilder = jest.fn(() => qb);

    // 999 입력 → 상한 200 으로 클램핑. take 인자는 limit + 1 (truncated 검사용).
    await service.getGraphVisualization('kb-1', 'ws-1', 999);
    expect(takeSpy).toHaveBeenCalledWith(201);

    // 0/음수 입력 → 하한 1 로 클램핑.
    await service.getGraphVisualization('kb-1', 'ws-1', 0);
    expect(takeSpy).toHaveBeenLastCalledWith(2);
  });

  it('cascade-removes entity and delegates stats refresh to KbStatsHelper', async () => {
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      ragMode: 'graph',
    });
    mockEntityRepo.findOne.mockResolvedValue({
      id: 'ent-1',
      knowledgeBaseId: 'kb-1',
    });

    await service.deleteEntity('kb-1', 'ent-1', 'ws-1');

    expect(mockEntityRepo.remove).toHaveBeenCalled();
    // Stats 갱신은 KbStatsHelper.refresh 로 위임됨 — graph-query.service 가 직접 SQL 실행 안 함.
    // 본 테스트는 cascade 호출 흐름만 검증.
  });
});
