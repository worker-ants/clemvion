import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import type { App } from 'supertest/types';
import { CustomValidationPipe } from '../../common/pipes/validation.pipe';
import { ENTITY_TYPES } from './entities/entity.entity';
import { GraphController } from './graph.controller';
import { GraphQueryService } from './graph/graph-query.service';
import { KnowledgeBaseService } from './knowledge-base.service';

/**
 * 그래프 목록 두 곳의 쿼리가 전역 검증 파이프를 거쳐 서비스까지 가는지 본다 (CLE-T-VHZWS9 · CLE-T-M1FA32).
 *
 * 파이프는 `forbidNonWhitelisted: true` 라서 DTO 에 없는 쿼리 이름이 하나라도 오면 400 을 낸다. 핸들러를 직접 부르면
 * 파이프를 지나지 않으므로 HTTP 요청으로 본다.
 */
describe('GraphController 목록 쿼리', () => {
  const KB_ID = '11111111-1111-4111-8111-111111111111';
  const WORKSPACE_ID = '22222222-2222-4222-8222-222222222222';
  const service = { listEntities: jest.fn(), listRelations: jest.fn() };
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [GraphController],
      providers: [
        { provide: KnowledgeBaseService, useValue: {} },
        { provide: GraphQueryService, useValue: service },
      ],
    }).compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    // 인증 가드 대신 현재 워크스페이스를 채운다.
    app.use((req: Request, _res: Response, next: NextFunction) => {
      (req as unknown as { user: { workspaceId: string } }).user = {
        workspaceId: WORKSPACE_ID,
      };
      next();
    });
    app.useGlobalPipes(new CustomValidationPipe());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    service.listEntities.mockReset().mockResolvedValue({ data: [] });
    service.listRelations.mockReset().mockResolvedValue({ data: [] });
  });

  const get = (path: string) =>
    request(app.getHttpServer()).get(`/knowledge-bases/${KB_ID}/${path}`);

  describe('GET entities', () => {
    it.each(ENTITY_TYPES)('type=%s 을 받아 서비스에 넘긴다', async (type) => {
      const res = await get(`entities?page=2&limit=5&type=${type}`);
      expect({ status: res.status, body: res.body as unknown }).toEqual({
        status: 200,
        body: { data: [] },
      });
      expect(service.listEntities).toHaveBeenCalledWith(
        KB_ID,
        WORKSPACE_ID,
        expect.objectContaining({ page: 2, limit: 5, type }),
      );
    });

    it('목록에 없는 유형이면 type 을 가리키는 400 VALIDATION_ERROR 다', async () => {
      const res = await get('entities?type=animal');
      expect(res.status).toBe(400);
      expect(res.body).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: [
          {
            field: 'type',
            message: expect.stringContaining('must be one of') as string,
          },
        ],
      });
      expect(service.listEntities).not.toHaveBeenCalled();
    });

    it('sort 가 없으면 기본 정렬 값을 넘긴다', async () => {
      await get('entities').expect(200);
      expect(service.listEntities).toHaveBeenCalledWith(
        KB_ID,
        WORKSPACE_ID,
        expect.objectContaining({ sort: 'mention_count', order: 'desc' }),
      );
    });

    it('sort · order 를 서비스에 넘긴다', async () => {
      await get('entities?sort=name&order=asc').expect(200);
      expect(service.listEntities).toHaveBeenCalledWith(
        KB_ID,
        WORKSPACE_ID,
        expect.objectContaining({ sort: 'name', order: 'asc' }),
      );
    });

    it('모르는 쿼리 이름은 계속 400 이다', async () => {
      await get('entities?kind=person').expect(400);
    });
  });

  describe('GET relations', () => {
    it('sort 가 없으면 기본 정렬 값을 넘긴다', async () => {
      await get('relations').expect(200);
      expect(service.listRelations).toHaveBeenCalledWith(
        KB_ID,
        WORKSPACE_ID,
        expect.objectContaining({ sort: 'weight', order: 'desc' }),
      );
    });

    it('sort · order 를 서비스에 넘긴다', async () => {
      await get('relations?sort=created_at&order=asc').expect(200);
      expect(service.listRelations).toHaveBeenCalledWith(
        KB_ID,
        WORKSPACE_ID,
        expect.objectContaining({ sort: 'created_at', order: 'asc' }),
      );
    });

    it('엔티티 목록에만 있는 type 은 400 이다', async () => {
      await get('relations?type=person').expect(400);
    });
  });

  it.each([
    ['entities', 'sort=name%3BDROP'],
    ['entities', 'order=up'],
    ['relations', 'sort=name%3BDROP'],
    ['relations', 'order=up'],
  ])('%s?%s 는 형식이 틀려 400 이다', async (list, query) => {
    await get(`${list}?${query}`).expect(400);
  });
});
