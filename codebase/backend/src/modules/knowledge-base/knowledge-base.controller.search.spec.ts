import {
  Logger,
  NotFoundException,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import type { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { GlobalExceptionFilter } from '../../common/filters/http-exception.filter';
import { CustomValidationPipe } from '../../common/pipes/validation.pipe';
import { LlmService } from '../llm/llm.service';
import { ModelConfigService } from '../model-config/model-config.service';
import { KnowledgeBaseController } from './knowledge-base.controller';
import { KnowledgeBaseService } from './knowledge-base.service';
import { RagSearchService } from './search/rag-search.service';
import { RerankService } from './search/rerank.service';

/**
 * `POST /knowledge-bases/search` 의 실패 응답을 본다 (CLE-T-PWERWS). 컨트롤러 · `RagSearchService` · 전역 예외 필터는
 * 진짜이고 DB · 임베딩 호출 · 모델 설정만 가짜다. 상태와 문구는 서비스의 예외와 필터가 함께 정하므로 HTTP 로 본다.
 */
describe('POST /knowledge-bases/search 실패 응답', () => {
  const KB_ID = '11111111-1111-4111-8111-111111111111';
  const WORKSPACE_ID = '22222222-2222-4222-8222-222222222222';
  const MASKED_MESSAGE =
    'An unexpected error occurred. Please try again later.';
  const SECRET = 'sk-secret-1234567890ab';
  const INTERNAL_URL = 'http://tei.internal:8080/embed';

  const dataSource = {
    query: jest.fn(),
    // 벡터 조회는 `SET LOCAL` 과 함께 트랜잭션 안에서 돈다. 조회만 `query` 로 넘긴다.
    transaction: jest.fn(
      (run: (em: { query: (sql: string) => unknown }) => unknown) =>
        run({
          query: (sql) =>
            sql.startsWith('SET LOCAL') ? [] : dataSource.query(sql),
        }),
    ),
  };
  const llm = { embed: jest.fn() };
  const modelConfig = { resolveEmbedding: jest.fn() };
  let app: INestApplication<App>;
  let errorLog: jest.SpyInstance;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      controllers: [KnowledgeBaseController],
      providers: [
        RagSearchService,
        { provide: KnowledgeBaseService, useValue: {} },
        { provide: DataSource, useValue: dataSource },
        { provide: LlmService, useValue: llm },
        { provide: ModelConfigService, useValue: modelConfig },
        { provide: RerankService, useValue: {} },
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
    app.useGlobalFilters(new GlobalExceptionFilter());
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    errorLog = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    dataSource.query.mockReset().mockResolvedValueOnce([
      {
        id: KB_ID,
        name: 'FAQ',
        embeddingDimension: 1536,
        embeddingModelConfigId: null,
        ragMode: 'vector',
        reembedStatus: 'idle',
        rerankMode: 'off',
      },
    ]);
    llm.embed.mockReset().mockResolvedValue([new Array(1536).fill(0.1)]);
    modelConfig.resolveEmbedding.mockReset().mockResolvedValue({
      config: { id: 'config-1' },
      model: 'text-embedding-3-small',
    });
  });

  afterEach(() => {
    errorLog.mockRestore();
  });

  const search = () =>
    request(app.getHttpServer())
      .post('/knowledge-bases/search')
      .send({ query: '환불 정책', knowledgeBaseIds: [KB_ID] });

  const failure = (code: string) => ({
    error: {
      code,
      message: MASKED_MESSAGE,
      requestId: expect.any(String) as string,
    },
  });

  // 제공자가 준 상태(401 · 429)가 이 API 의 상태가 되면 안 된다.
  it.each([401, 429, 500, undefined])(
    '제공자가 %s 로 실패해도 502 KB_SEARCH_EMBEDDING_FAILED 이고 원문이 없다',
    async (status) => {
      llm.embed.mockRejectedValue(
        Object.assign(
          new Error(`Incorrect API key provided: ${SECRET} (${INTERNAL_URL})`),
          status === undefined ? {} : { status },
        ),
      );

      const res = await search();

      expect({ status: res.status, body: res.body as unknown }).toEqual({
        status: 502,
        body: failure('KB_SEARCH_EMBEDDING_FAILED'),
      });
      const logged = JSON.stringify(errorLog.mock.calls);
      expect(logged).toContain('KB_SEARCH_EMBEDDING_FAILED');
      expect(logged).not.toContain(SECRET);
      expect(logged).not.toContain(INTERNAL_URL);
    },
  );

  it('청크 조회가 실패하면 500 INTERNAL_ERROR 다', async () => {
    dataSource.query.mockRejectedValueOnce(new Error('relation missing'));

    const res = await search();

    expect({ status: res.status, body: res.body as unknown }).toEqual({
      status: 500,
      body: failure('INTERNAL_ERROR'),
    });
    expect(dataSource.query).toHaveBeenCalledTimes(2);
  });

  it('임베딩 설정이 없으면 404 MODEL_CONFIG_NOT_FOUND 다', async () => {
    modelConfig.resolveEmbedding.mockRejectedValue(
      new NotFoundException({
        code: 'MODEL_CONFIG_NOT_FOUND',
        message: 'Model configuration not found',
      }),
    );

    const res = await search();

    expect(res.status).toBe(404);
    expect(res.body).toMatchObject({
      error: { code: 'MODEL_CONFIG_NOT_FOUND' },
    });
  });

  it('모두 성공하면 200 이다', async () => {
    dataSource.query.mockResolvedValueOnce([]);

    const res = await search();

    expect({ status: res.status, body: res.body as unknown }).toEqual({
      status: 200,
      body: [],
    });
  });
});
