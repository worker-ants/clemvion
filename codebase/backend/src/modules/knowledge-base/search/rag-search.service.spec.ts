import {
  BadGatewayException,
  HttpException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { RagSearchService, type SearchOneRequest } from './rag-search.service';

// PR4b: KB 의 legacy embeddingModel / embeddingLlmConfigId 컬럼이 은퇴됨.
// query 임베딩 모델은 이제 resolveEmbedding 이 (embeddingModelConfigId 기준으로)
// 돌려주는 model 에서만 온다. KbRow(SQL SELECT)는 embeddingModelConfigId·embeddingDimension
// 만 임베딩 관련 필드로 보유한다.
//
// embeddingModelConfigId → model 매핑. mockModelConfigService.resolveEmbedding 이
// 이 맵으로 model 을 돌려준다. embeddingModelConfigId 가 null 이거나 미등록이면
// ws default embedding 모델(DEFAULT_EMBEDDING_MODEL).
const MODEL_BY_CONFIG: Record<string, string> = {
  'emb-large': 'text-embedding-3-large',
  'emb-cfg-A': 'text-embedding-3-large',
};
const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small';

// 테스트의 KB row mock 을 만들 때 새 컬럼 default 를 자동 채워주는 helper.
// vector 모드 KB 가 기본. graph 모드 KB 는 ragMode='graph' 를 명시적으로 override.
function makeKbRow(overrides: Partial<KbRowFixture>): KbRowFixture {
  return {
    embeddingDimension: 1536,
    ragMode: 'vector',
    maxHops: 1,
    vectorSeedTopK: 5,
    expandedChunkLimit: 15,
    reembedStatus: 'idle',
    embeddingModelConfigId: null,
    rerankMode: 'off',
    rerankConfigId: null,
    rerankCandidateK: 50,
    rerankScoreThreshold: null,
    rerankLlmConfigId: null,
    ...overrides,
  } as KbRowFixture;
}

interface KbRowFixture {
  id: string;
  name?: string;
  embeddingDimension: number | null;
  ragMode: 'vector' | 'graph';
  maxHops: number;
  vectorSeedTopK: number;
  expandedChunkLimit: number;
  reembedStatus: 'idle' | 'in_progress';
  embeddingModelConfigId: string | null;
  rerankMode: 'off' | 'cross_encoder' | 'cross_encoder_llm';
  rerankConfigId: string | null;
  rerankCandidateK: number;
  rerankScoreThreshold: number | null;
  rerankLlmConfigId: string | null;
}

describe('RagSearchService', () => {
  let service: RagSearchService;
  let mockDataSource: Record<string, jest.Mock>;
  let mockEm: { query: jest.Mock };
  let mockLlmService: Record<string, jest.Mock>;
  let mockModelConfigService: Record<string, jest.Mock>;
  let mockRerankService: Record<string, jest.Mock>;

  beforeEach(() => {
    mockDataSource = {
      query: jest.fn(),
      transaction: jest.fn(),
    };
    // searchVectorGroup 의 recall 은 트랜잭션 안에서 `SET LOCAL hnsw.ef_search` 후 실행된다.
    // em.query 는 SET LOCAL 을 흡수(빈 결과)하고 recall SQL 은 mockDataSource.query 로 위임 —
    // 기존 recall mock(mockResolvedValueOnce)·SQL 호출 인덱스 단언이 그대로 유지된다.
    mockEm = {
      query: jest.fn((sql: string, params?: unknown[]) =>
        /^\s*SET LOCAL/i.test(sql)
          ? Promise.resolve([])
          : mockDataSource.query(sql, params),
      ),
    };
    mockDataSource.transaction.mockImplementation(
      (cb: (em: { query: jest.Mock }) => unknown) => cb(mockEm),
    );

    mockLlmService = {
      resolveConfig: jest.fn().mockResolvedValue({
        id: 'config-1',
        provider: 'openai',
        workspaceId: 'ws-1',
      }),
      embed: jest.fn(),
    };

    mockRerankService = {
      rerankCandidates: jest.fn(),
    };

    // PR4b: rag-search 는 modelConfigService.resolveEmbedding 으로 (config, model) 해석.
    // legacy embeddingModel 컬럼이 은퇴됐으므로 model 은 embeddingModelConfigId 기준으로
    // 돌려준다(MODEL_BY_CONFIG). config id 없거나 미등록이면 ws default embedding 모델 —
    // 같은 (embeddingModelConfigId, dim) 그룹이 같은 query 임베딩(=단일 embed 호출)을 공유.
    mockModelConfigService = {
      resolveEmbedding: jest
        .fn()
        .mockImplementation(
          (opts: { embeddingModelConfigId?: string | null }) =>
            Promise.resolve({
              config: {
                id: 'config-1',
                provider: 'openai',
                workspaceId: 'ws-1',
              },
              model:
                MODEL_BY_CONFIG[opts.embeddingModelConfigId ?? ''] ??
                DEFAULT_EMBEDDING_MODEL,
            }),
        ),
    };

    service = new RagSearchService(
      mockDataSource as never,
      mockLlmService as never,
      mockModelConfigService as never,
      mockRerankService as never,
    );
  });

  describe('search (vector mode)', () => {
    it('should return empty array for empty knowledgeBaseIds', async () => {
      const result = await service.search('query', [], 'ws-1');
      expect(result).toEqual([]);
      expect(mockLlmService.embed).not.toHaveBeenCalled();
    });

    it('should return empty array for empty query', async () => {
      const result = await service.search('   ', ['kb-1'], 'ws-1');
      expect(result).toEqual([]);
      expect(mockLlmService.embed).not.toHaveBeenCalled();
    });

    it('should pass the 404 for a missing embedding config through', async () => {
      const missing = new NotFoundException({ code: 'MODEL_CONFIG_NOT_FOUND' });
      mockDataSource.query.mockResolvedValueOnce([makeKbRow({ id: 'kb-1' })]);
      mockModelConfigService.resolveEmbedding.mockRejectedValue(missing);

      await expect(service.search('query', ['kb-1'], 'ws-1')).rejects.toBe(
        missing,
      );
    });

    // 제공자 SDK 오류의 `status` 가 이 API 의 응답 상태가 되면 안 된다.
    it('should answer a query embedding failure with a 502 that hides the provider error', async () => {
      mockDataSource.query.mockResolvedValueOnce([makeKbRow({ id: 'kb-1' })]);
      mockLlmService.embed.mockRejectedValue(
        Object.assign(
          new Error('401 Incorrect API key provided: sk-secret-1234567890ab'),
          { status: 401 },
        ),
      );

      const error: unknown = await service
        .search('query', ['kb-1'], 'ws-1')
        .catch((err: unknown) => err);
      expect(error).toBeInstanceOf(BadGatewayException);
      const response = (error as BadGatewayException).getResponse();
      expect(response).toMatchObject({ code: 'KB_SEARCH_EMBEDDING_FAILED' });
      expect(JSON.stringify(response)).not.toContain('sk-secret');
      // `cause` 로 원본을 달면 제공자의 상태와 문장이 다시 따라 나간다.
      expect((error as Error).cause).toBeUndefined();
      expect((error as Error).stack).not.toContain('sk-secret');
    });

    it('should answer 502 when a graph knowledge base fails to embed the query', async () => {
      mockDataSource.query.mockResolvedValueOnce([
        makeKbRow({ id: 'kb-1', ragMode: 'graph' }),
      ]);
      mockLlmService.embed.mockRejectedValue(new Error('boom'));

      await expect(
        service.search('query', ['kb-1'], 'ws-1'),
      ).rejects.toMatchObject({
        status: 502,
        response: { code: 'KB_SEARCH_EMBEDDING_FAILED' },
      });
    });

    // 상태가 없으면 공용 예외 필터가 500 `INTERNAL_ERROR` 로 답한다.
    it('should turn a database failure into an error without a status', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([makeKbRow({ id: 'kb-1' })])
        .mockRejectedValueOnce(
          Object.assign(new Error('secret row'), { status: 400 }),
        );
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      const error: unknown = await service
        .search('query', ['kb-1'], 'ws-1')
        .catch((err: unknown) => err);
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toBeInstanceOf(HttpException);
      expect(error).not.toHaveProperty('status');
      expect(error).not.toHaveProperty('cause');
      expect((error as Error).message).not.toContain('secret row');
      expect(mockDataSource.query).toHaveBeenCalledTimes(2);
    });

    // AI 에이전트 노드는 원래 오류의 종류와 코드를 로그에 남긴다.
    it('searchWithMeta should keep the original query embedding error', async () => {
      const providerError = Object.assign(new Error('boom'), { status: 401 });
      mockDataSource.query.mockResolvedValueOnce([makeKbRow({ id: 'kb-1' })]);
      mockLlmService.embed.mockRejectedValue(providerError);

      await expect(
        service.searchWithMeta('query', ['kb-1'], 'ws-1'),
      ).rejects.toBe(providerError);
    });

    // 찾은 것만 돌려주면 부르는 쪽은 나머지 저장소에 자료가 없다고 읽는다.
    it('should throw when only one of the embedding groups fails', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({ id: 'kb-1' }),
          makeKbRow({
            id: 'kb-2',
            embeddingModelConfigId: 'emb-large',
            embeddingDimension: 3072,
          }),
        ])
        .mockResolvedValue([
          {
            chunkId: 'c1',
            documentId: 'd1',
            documentName: 'A.txt',
            content: 'ok',
            metadata: {},
            score: '0.9',
          },
        ]);
      mockLlmService.embed.mockImplementation(
        (_cfg: unknown, _texts: string[], model: string) =>
          model === 'text-embedding-3-large'
            ? Promise.reject(new Error('boom'))
            : Promise.resolve([new Array(1536).fill(0.1)]),
      );

      await expect(
        service.searchWithMeta('query', ['kb-1', 'kb-2'], 'ws-1'),
      ).rejects.toThrow('boom');
      expect(mockLlmService.embed).toHaveBeenCalledTimes(2);
    });

    // 빈 결과로 바꾸면 부르는 쪽이 「자료에 없다」와 「찾지 못했다」를 가를 수 없다. 사유가 필요한 쪽은 searchOne 을 쓴다.
    it.each([
      [
        'knowledge base lookup',
        () => mockDataSource.query.mockRejectedValue(new Error('boom')),
      ],
      [
        'query embedding',
        () => {
          mockDataSource.query.mockResolvedValueOnce([
            makeKbRow({ id: 'kb-1' }),
          ]);
          mockLlmService.embed.mockRejectedValue(new Error('boom'));
        },
      ],
      [
        'chunk lookup',
        () => {
          mockDataSource.query
            .mockResolvedValueOnce([makeKbRow({ id: 'kb-1' })])
            .mockRejectedValueOnce(new Error('boom'));
          mockLlmService.embed.mockResolvedValue([
            Array.from({ length: 1536 }, () => 0.1),
          ]);
        },
      ],
    ])(
      'searchWithMeta should throw when the %s fails',
      async (_label, arrange) => {
        arrange();
        await expect(
          service.searchWithMeta('query', ['kb-1'], 'ws-1'),
        ).rejects.toThrow('boom');
      },
    );

    it("should pass each group's resolved embedding model to llmService.embed", async () => {
      // embeddingModelConfigId='emb-large' → resolveEmbedding 이 'text-embedding-3-large' 반환.
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({
            id: 'kb-1',
            embeddingModelConfigId: 'emb-large',
            embeddingDimension: 3072,
          }),
        ])
        .mockResolvedValueOnce([]);
      mockLlmService.embed.mockResolvedValue([new Array(3072).fill(0.1)]);

      await service.search('query', ['kb-1'], 'ws-1');

      expect(mockLlmService.embed).toHaveBeenCalledWith(
        expect.anything(),
        ['query'],
        'text-embedding-3-large',
        undefined,
        'query',
      );
    });

    it('should split KBs by (embeddingModelConfigId, dimension) and embed each group separately', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({ id: 'kb-1' }),
          makeKbRow({
            id: 'kb-2',
            embeddingModelConfigId: 'emb-large',
            embeddingDimension: 3072,
          }),
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);

      mockLlmService.embed.mockImplementation(
        async (_cfg: unknown, _texts: string[], model: string) => {
          if (model === 'text-embedding-3-small') {
            return [new Array(1536).fill(0.1)];
          }
          return [new Array(3072).fill(0.1)];
        },
      );

      await service.search('query', ['kb-1', 'kb-2'], 'ws-1');

      expect(mockLlmService.embed).toHaveBeenCalledTimes(2);
      const models = mockLlmService.embed.mock.calls.map((c) => c[2]);
      expect(models).toEqual(
        expect.arrayContaining([
          'text-embedding-3-small',
          'text-embedding-3-large',
        ]),
      );
    });

    it('should skip KBs with null embedding_dimension (not yet embedded)', async () => {
      mockDataSource.query.mockResolvedValueOnce([
        makeKbRow({ id: 'kb-1', embeddingDimension: null }),
      ]);

      const result = await service.search('query', ['kb-1'], 'ws-1');

      expect(result).toEqual([]);
      expect(mockLlmService.embed).not.toHaveBeenCalled();
    });

    it('should surface unsearchable (reembedding_required) for idle KB with null dimension', async () => {
      mockDataSource.query.mockResolvedValueOnce([
        makeKbRow({
          id: 'kb-1',
          embeddingDimension: null,
          reembedStatus: 'idle',
        }),
      ]);

      const meta = await service.searchWithMeta('query', ['kb-1'], 'ws-1');

      expect(meta.results).toEqual([]);
      expect(meta.unsearchable).toEqual([
        { kbId: 'kb-1', reason: 'reembedding_required' },
      ]);
      // 사전 차단 — vector 쿼리/임베딩을 아예 실행하지 않는다.
      expect(mockLlmService.embed).not.toHaveBeenCalled();
    });

    it('should surface unsearchable (reembedding_in_progress) while re-embedding', async () => {
      mockDataSource.query.mockResolvedValueOnce([
        makeKbRow({
          id: 'kb-1',
          embeddingDimension: null,
          reembedStatus: 'in_progress',
        }),
      ]);

      const meta = await service.searchWithMeta('query', ['kb-1'], 'ws-1');

      expect(meta.results).toEqual([]);
      expect(meta.unsearchable).toEqual([
        { kbId: 'kb-1', reason: 'reembedding_in_progress' },
      ]);
    });

    it('should omit unsearchable when all KBs are searchable', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([makeKbRow({ id: 'kb-1' })])
        .mockResolvedValueOnce([]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      const meta = await service.searchWithMeta('query', ['kb-1'], 'ws-1');

      expect(meta.unsearchable).toBeUndefined();
    });

    it('should search searchable KBs and still report the unsearchable one (mixed)', async () => {
      // kb-1 searchable (1536), kb-2 null dimension → unsearchable.
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({ id: 'kb-1' }),
          makeKbRow({ id: 'kb-2', embeddingDimension: null }),
        ])
        .mockResolvedValueOnce([
          {
            chunkId: 'c1',
            documentId: 'd1',
            documentName: 'doc',
            content: 'hit',
            metadata: {},
            score: '0.9',
          },
        ]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      const meta = await service.searchWithMeta(
        'query',
        ['kb-1', 'kb-2'],
        'ws-1',
      );

      expect(meta.results).toHaveLength(1);
      expect(meta.unsearchable).toEqual([
        { kbId: 'kb-2', reason: 'reembedding_required' },
      ]);
    });

    describe('찾다가 빠진 저장소를 알린다', () => {
      const MODES = [
        { ragMode: 'vector', rerankMode: 'off' },
        { ragMode: 'graph', rerankMode: 'off' },
        { ragMode: 'vector', rerankMode: 'cross_encoder' },
        { ragMode: 'graph', rerankMode: 'cross_encoder' },
      ] as const;

      it.each(MODES)(
        '지원하지 않는 벡터 길이는 dimension_unsupported 다 ($ragMode · $rerankMode)',
        async (mode) => {
          mockDataSource.query.mockResolvedValueOnce([
            makeKbRow({ id: 'kb-1', embeddingDimension: 999, ...mode }),
          ]);

          const meta = await service.searchWithMeta('query', ['kb-1'], 'ws-1');

          expect(meta).toEqual({
            results: [],
            unsearchable: [{ kbId: 'kb-1', reason: 'dimension_unsupported' }],
          });
          expect(mockLlmService.embed).not.toHaveBeenCalled();
          expect(mockDataSource.query).toHaveBeenCalledTimes(1);
        },
      );

      it.each(MODES)(
        '검색어 벡터의 길이가 다르면 dimension_mismatch 다 ($ragMode · $rerankMode)',
        async (mode) => {
          mockDataSource.query.mockResolvedValueOnce([
            makeKbRow({ id: 'kb-1', ...mode }),
          ]);
          mockLlmService.embed.mockResolvedValue([new Array(1280).fill(0.1)]);

          const meta = await service.searchWithMeta('query', ['kb-1'], 'ws-1');

          expect(meta.results).toEqual([]);
          expect(meta.unsearchable).toEqual([
            { kbId: 'kb-1', reason: 'dimension_mismatch' },
          ]);
          expect(mockDataSource.query).toHaveBeenCalledTimes(1);
        },
      );

      it('사유가 다른 저장소를 모두 알리고 나머지의 결과는 그대로 돌려준다', async () => {
        mockDataSource.query
          .mockResolvedValueOnce([
            makeKbRow({
              id: 'kb-ok',
              embeddingModelConfigId: 'emb-large',
              embeddingDimension: 3072,
            }),
            makeKbRow({ id: 'kb-null', embeddingDimension: null }),
            makeKbRow({ id: 'kb-999', embeddingDimension: 999 }),
            makeKbRow({ id: 'kb-short-1' }),
            makeKbRow({ id: 'kb-short-2' }),
          ])
          .mockResolvedValue([
            {
              chunkId: 'c1',
              documentId: 'd1',
              documentName: 'A.txt',
              content: 'ok',
              metadata: {},
              score: '0.9',
            },
          ]);
        mockLlmService.embed.mockImplementation(
          (_cfg: unknown, _texts: string[], model: string) =>
            Promise.resolve([
              new Array(model === 'text-embedding-3-large' ? 3072 : 1280).fill(
                0.1,
              ),
            ]),
        );

        const meta = await service.searchWithMeta(
          'query',
          ['kb-ok', 'kb-null', 'kb-999', 'kb-short-1', 'kb-short-2'],
          'ws-1',
        );

        expect(meta.results.map((r) => r.chunkId)).toEqual(['c1']);
        expect(meta.unsearchable).toEqual([
          { kbId: 'kb-null', reason: 'reembedding_required' },
          { kbId: 'kb-999', reason: 'dimension_unsupported' },
          { kbId: 'kb-short-1', reason: 'dimension_mismatch' },
          { kbId: 'kb-short-2', reason: 'dimension_mismatch' },
        ]);
      });
    });

    it('should use halfvec cast for 3072-dim group (matches V023 partial index)', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({
            id: 'kb-1',
            embeddingDimension: 3072,
          }),
        ])
        .mockResolvedValueOnce([]);
      mockLlmService.embed.mockResolvedValue([new Array(3072).fill(0.1)]);

      await service.search('query', ['kb-1'], 'ws-1');

      const searchSql = mockDataSource.query.mock.calls[1][0] as string;
      expect(searchSql).toContain('halfvec(3072)');
      expect(searchSql).not.toContain('vector(3072)');
      expect(searchSql).toContain('vector_dims(dc.embedding) = 3072');
    });

    it('should use vector cast for sub-2000-dim groups (matches V022 partial indexes)', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([makeKbRow({ id: 'kb-1' })])
        .mockResolvedValueOnce([]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      await service.search('query', ['kb-1'], 'ws-1');

      const searchSql = mockDataSource.query.mock.calls[1][0] as string;
      expect(searchSql).toContain('vector(1536)');
      expect(searchSql).not.toContain('halfvec(1536)');
    });

    it('should skip KBs with unsupported embedding_dimension (no partial index)', async () => {
      // 999 차원은 SUPPORTED_EMBEDDING_DIMS 에 없으므로 partial HNSW 인덱스가 없다.
      // 새 차원이 추가되면 본 테스트는 다시 SUPPORTED 외 값으로 갱신한다.
      mockDataSource.query.mockResolvedValueOnce([
        makeKbRow({
          id: 'kb-1',
          embeddingDimension: 999,
        }),
      ]);

      const result = await service.search('query', ['kb-1'], 'ws-1');

      expect(result).toEqual([]);
      expect(mockLlmService.embed).not.toHaveBeenCalled();
    });

    it('should gracefully skip a group when embed returns a vector of unexpected dimension', async () => {
      // embed 가 kb.embeddingDimension 과 다른 길이의 벡터를 반환하면(모델/엔드포인트
      // 불일치 등) 해당 그룹을 경고 후 스킵하고 chunk 검색 SQL 을 실행하지 않는다.
      mockDataSource.query.mockResolvedValueOnce([
        makeKbRow({ id: 'kb-1', embeddingDimension: 1536 }),
      ]);
      // 기대 1536 인데 1280 반환 → length 불일치 → graceful skip.
      mockLlmService.embed.mockResolvedValue([new Array(1280).fill(0.1)]);

      const result = await service.search('query', ['kb-1'], 'ws-1');

      expect(result).toEqual([]);
      expect(mockLlmService.embed).toHaveBeenCalledTimes(1);
      // KB 메타 조회(1회)만 일어나고 chunk 검색 SQL 은 실행되지 않아야 한다.
      expect(mockDataSource.query).toHaveBeenCalledTimes(1);
    });

    it('should skip only the dimension-mismatched group and keep other group results', async () => {
      // 두 그룹 중 한 그룹만 dim 불일치로 스킵되고, 정상 그룹 결과는 유지된다.
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({ id: 'kb-1', embeddingDimension: 1536 }),
          makeKbRow({
            id: 'kb-2',
            embeddingModelConfigId: 'emb-large',
            embeddingDimension: 3072,
          }),
        ])
        .mockImplementation((sql: string) => {
          // 정상 그룹(3072)의 chunk 검색만 결과를 돌려준다.
          if (sql.includes('vector_dims(dc.embedding) = 3072')) {
            return Promise.resolve([
              {
                chunkId: 'c1',
                documentId: 'd1',
                documentName: 'A.txt',
                content: 'ok',
                metadata: {},
                score: '0.9',
              },
            ]);
          }
          return Promise.resolve([]);
        });
      mockLlmService.embed.mockImplementation(
        (_cfg: unknown, _texts: string[], model: string) =>
          // 1536 그룹은 차원 불일치 벡터, 3072 그룹은 정상 벡터.
          model === 'text-embedding-3-large'
            ? Promise.resolve([new Array(3072).fill(0.1)])
            : Promise.resolve([new Array(1280).fill(0.1)]),
      );

      const result = await service.search('query', ['kb-1', 'kb-2'], 'ws-1');

      expect(mockLlmService.embed).toHaveBeenCalledTimes(2);
      expect(result).toHaveLength(1);
      expect(result[0].chunkId).toBe('c1');
    });

    it('should merge results across groups and respect topK', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({ id: 'kb-1' }),
          makeKbRow({
            id: 'kb-2',
            embeddingModelConfigId: 'emb-large',
            embeddingDimension: 3072,
          }),
        ])
        .mockImplementation((sql: string) => {
          if (sql.includes('vector_dims(dc.embedding) = 1536')) {
            return Promise.resolve([
              {
                chunkId: 'c1',
                documentId: 'd1',
                documentName: 'A.txt',
                content: 'a',
                metadata: {},
                score: '0.95',
              },
            ]);
          }
          if (sql.includes('vector_dims(dc.embedding) = 3072')) {
            return Promise.resolve([
              {
                chunkId: 'c2',
                documentId: 'd2',
                documentName: 'B.txt',
                content: 'b',
                metadata: {},
                score: '0.99',
              },
            ]);
          }
          return Promise.resolve([]);
        });

      mockLlmService.embed.mockImplementation(
        async (_cfg: unknown, _texts: string[], model: string) => {
          if (model === 'text-embedding-3-small') {
            return [new Array(1536).fill(0.1)];
          }
          return [new Array(3072).fill(0.1)];
        },
      );

      const result = await service.search('query', ['kb-1', 'kb-2'], 'ws-1', {
        topK: 1,
      });

      expect(result).toHaveLength(1);
      expect(result[0].chunkId).toBe('c2');
      expect(result[0].score).toBeCloseTo(0.99);
    });

    it('off 경로: wide 회수(RAG_RECALL_K=50) + 동적 컷 ceiling(미지정 시 12)', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([makeKbRow({ id: 'kb-1' })])
        .mockResolvedValueOnce(
          Array.from({ length: 20 }, (_, i) => ({
            chunkId: `c${i}`,
            documentId: `d${i}`,
            documentName: 'D',
            content: 'short',
            metadata: {},
            score: String(0.95 - i * 0.01),
          })),
        );
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      // topK 미지정 → 동적 컷 ceiling(12) 이 주입 수를 결정.
      const result = await service.search('query', ['kb-1'], 'ws-1');

      // wide 회수 SQL 의 $4(LIMIT) = RAG_RECALL_K(50).
      const vecParams = mockDataSource.query.mock.calls[1][1] as unknown[];
      expect(vecParams[3]).toBe(50);
      // 20개 회수됐지만 ceiling 12 로 컷.
      expect(result).toHaveLength(12);
    });

    it('off 경로: 명시 topK 는 inject-cap override', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([makeKbRow({ id: 'kb-1' })])
        .mockResolvedValueOnce(
          Array.from({ length: 20 }, (_, i) => ({
            chunkId: `c${i}`,
            documentId: `d${i}`,
            documentName: 'D',
            content: 'short',
            metadata: {},
            score: String(0.95 - i * 0.01),
          })),
        );
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      const result = await service.search('query', ['kb-1'], 'ws-1', {
        topK: 3,
      });

      expect(result).toHaveLength(3);
    });

    it('off 경로: wide 회수 시 트랜잭션 안에서 SET LOCAL hnsw.ef_search 를 LIMIT 비례 상향', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([makeKbRow({ id: 'kb-1' })])
        .mockResolvedValueOnce([]); // recall 0건 (em.query 위임)
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      await service.search('query', ['kb-1'], 'ws-1');

      // recall 은 트랜잭션 안에서 실행되고, 직전에 SET LOCAL hnsw.ef_search 가 호출돼야 한다.
      // off 경로 LIMIT = RAG_RECALL_K(50) → ef_search = clamp(50×2, 40, 1000) = 100.
      expect(mockDataSource.transaction).toHaveBeenCalled();
      // 순서 단언: [0] SET LOCAL → [1] recall SELECT (역전 시 ef_search 무효).
      expect(mockEm.query.mock.calls[0][0]).toContain(
        'SET LOCAL hnsw.ef_search = 100',
      );
      expect(mockEm.query.mock.calls[1][0]).toContain('FROM document_chunk');
    });
  });

  describe('1급 embeddingModelConfigId 그룹 키 분리/병합 (W13, W15)', () => {
    it('동일 embeddingModelConfigId + 동일 dim → 1 그룹 (단일 embed 호출)', async () => {
      // PR4b 핵심: 그룹 키는 (embeddingModelConfigId, dim). 같은 config·차원이면
      // query 임베딩을 공유하므로 한 그룹으로 묶여 embed 가 단 1번만 호출된다.
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({
            id: 'kb-1',
            embeddingModelConfigId: 'emb-cfg',
            embeddingDimension: 1536,
          }),
          makeKbRow({
            id: 'kb-2',
            embeddingModelConfigId: 'emb-cfg',
            embeddingDimension: 1536,
          }),
        ])
        .mockResolvedValueOnce([]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      await service.search('query', ['kb-1', 'kb-2'], 'ws-1');

      // 두 KB 가 같은 embeddingModelConfigId·dim 을 공유하므로 embed 는 딱 1번만 호출돼야 한다
      expect(mockLlmService.embed).toHaveBeenCalledTimes(1);
    });

    it('서로 다른 embeddingModelConfigId → 별도 그룹 (두 번 embed 호출)', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({
            id: 'kb-1',
            embeddingModelConfigId: 'emb-cfg-A',
            embeddingDimension: 1536,
          }),
          makeKbRow({
            id: 'kb-2',
            embeddingModelConfigId: 'emb-cfg-B',
            embeddingDimension: 1536,
          }),
        ])
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      await service.search('query', ['kb-1', 'kb-2'], 'ws-1');

      expect(mockLlmService.embed).toHaveBeenCalledTimes(2);
    });

    it('embeddingModelConfigId 있는 KB 에서 resolveEmbedding 이 올바른 인자로 호출된다 (W15)', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({
            id: 'kb-1',
            embeddingModelConfigId: 'emb-1',
            embeddingDimension: 1536,
          }),
        ])
        .mockResolvedValueOnce([]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      await service.search('query', ['kb-1'], 'ws-1');

      expect(mockModelConfigService.resolveEmbedding).toHaveBeenCalledWith(
        expect.objectContaining({
          embeddingModelConfigId: 'emb-1',
          workspaceId: 'ws-1',
        }),
      );
    });
  });

  describe('search (graph mode)', () => {
    // 벡터 저장소의 결과가 있어도 그래프 조회의 실패를 빈 결과로 덮지 않는다.
    it('should throw when the graph expansion fails next to a vector KB that has results', async () => {
      mockDataSource.query.mockImplementation((sql: string) => {
        if (sql.includes('FROM knowledge_base')) {
          return Promise.resolve([
            makeKbRow({ id: 'kb-1' }),
            makeKbRow({ id: 'kb-2', ragMode: 'graph' }),
          ]);
        }
        if (sql.includes('expanded')) return Promise.reject(new Error('boom'));
        return Promise.resolve([
          {
            chunkId: 'c1',
            documentId: 'd1',
            documentName: 'A.txt',
            content: 'ok',
            metadata: {},
            score: '0.9',
          },
        ]);
      });
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      await expect(
        service.searchWithMeta('query', ['kb-1', 'kb-2'], 'ws-1'),
      ).rejects.toThrow('boom');
    });

    it('routes graph KB through searchGraphKb (Hybrid SQL with seed/expanded CTEs)', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({
            id: 'kb-1',
            ragMode: 'graph',
            maxHops: 2,
            vectorSeedTopK: 3,
            expandedChunkLimit: 7,
          }),
        ])
        .mockResolvedValueOnce([
          {
            chunkId: 'c1',
            documentId: 'd1',
            documentName: 'A.txt',
            content: 'seed chunk',
            metadata: {},
            score: '0.91',
            origin: 'seed',
          },
        ])
        .mockResolvedValueOnce([{ count: 5 }]); // traversed entity count

      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      const { results, graphTraversal } = await service.searchWithMeta(
        'query',
        ['kb-1'],
        'ws-1',
        { topK: 5 },
      );

      const graphSql = mockDataSource.query.mock.calls[1][0] as string;
      // expanded_entities CTE 가 자기 자신을 참조하므로 WITH RECURSIVE 가 필수.
      // PostgreSQL 은 RECURSIVE 가 없으면 self-reference 를 외부 relation 으로 해석해
      // "relation 'expanded_entities' does not exist" 로 실패한다.
      expect(graphSql).toContain('WITH RECURSIVE seed AS');
      expect(graphSql).toContain('expanded_entities');
      expect(graphSql).toContain('chunk_entity');

      // traversed entity count 메타 SQL 도 동일하게 재귀 CTE — RECURSIVE 키워드 누락 시
      // "relation 'expanded' does not exist" 로 실패한다.
      const metaSql = mockDataSource.query.mock.calls[2][0] as string;
      expect(metaSql).toContain('WITH RECURSIVE seed_entities AS');
      expect(metaSql).toMatch(/expanded\s+AS/);

      expect(results).toHaveLength(1);
      expect(results[0].origin).toBe('seed');
      // graph seed 는 ef_search 미상향(seedTopK<40) — 트랜잭션 래핑 안 함 (의도 코드 가드).
      expect(mockDataSource.transaction).not.toHaveBeenCalled();
      expect(graphTraversal).toEqual(
        expect.objectContaining({
          mode: 'graph',
          seedChunkCount: 1,
          traversedEntityCount: 5,
          maxDepth: 2,
        }),
      );

      // graph 모드 query 임베딩(searchGraphKb 경로)도 vector 경로와 동일하게
      // inputType='query' 로 호출돼야 한다 — 비대칭 모델에서 query/passage 공간이
      // 어긋나지 않게 하는 핵심 계약. resolveEmbedding 이 돌려준 model(여기선 ws
      // default embedding = text-embedding-3-small)을 그대로 전달.
      expect(mockLlmService.embed).toHaveBeenCalledWith(
        expect.anything(),
        ['query'],
        'text-embedding-3-small',
        undefined,
        'query',
      );
    });

    it('skips graph KB with null embedding_dimension', async () => {
      mockDataSource.query.mockResolvedValueOnce([
        makeKbRow({
          id: 'kb-1',
          ragMode: 'graph',
          embeddingDimension: null,
        }),
      ]);

      const result = await service.search('query', ['kb-1'], 'ws-1');
      expect(result).toEqual([]);
      expect(mockLlmService.embed).not.toHaveBeenCalled();
    });

    it('returns empty graphTraversal when no graph KB participates', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([makeKbRow({ id: 'kb-1' })])
        .mockResolvedValueOnce([]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      const { graphTraversal } = await service.searchWithMeta(
        'query',
        ['kb-1'],
        'ws-1',
      );
      expect(graphTraversal).toBeUndefined();
    });
  });

  describe('buildContext', () => {
    it('should return empty context for no results', () => {
      const result = service.buildContext([]);
      expect(result.context).toBe('');
      expect(result.sources).toEqual([]);
    });

    it('should format context string correctly', () => {
      const results = [
        {
          chunkId: 'c1',
          documentId: 'doc-1',
          documentName: 'Manual.txt',
          content: 'This is relevant content about the topic.',
          score: 0.92,
          metadata: {},
        },
      ];

      const result = service.buildContext(results);
      expect(result.context).toContain('### Relevant Knowledge');
      expect(result.context).toContain('[Source: Manual.txt]');
      expect(result.context).toContain('relevance: 0.92');
      expect(result.context).toContain(
        'This is relevant content about the topic.',
      );
      expect(result.sources).toHaveLength(1);
    });
  });

  describe('search (cross_encoder rerank)', () => {
    function wideRow(i: number, score: number) {
      return {
        chunkId: `c${i}`,
        documentId: `d${i}`,
        documentName: `Doc ${i}`,
        content: `content ${i}`,
        score: String(score),
        metadata: {},
      };
    }

    it('rerank wide 회수도 candidateK 비례로 ef_search 상향 (candidateK=200 → 400)', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({
            id: 'kb-1',
            rerankMode: 'cross_encoder',
            rerankCandidateK: 200,
          }),
        ])
        .mockResolvedValueOnce([wideRow(1, 0.6)]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);
      mockRerankService.rerankCandidates.mockResolvedValue({
        results: [],
        diagnostics: {
          mode: 'cross_encoder',
          candidateCount: 1,
          returnedCount: 0,
          llmGradingApplied: false,
          gradingNoGrounding: false,
          cutoffApplied: false,
          error: null,
        },
      });

      await service.searchWithMeta('q', ['kb-1'], 'ws-1');

      // wide 회수 LIMIT = candidateK(200) → ef_search = clamp(200×2,40,1000) = 400.
      const setLocal = mockEm.query.mock.calls.find((c) =>
        /SET LOCAL hnsw\.ef_search/i.test(c[0] as string),
      );
      expect(setLocal![0]).toContain('hnsw.ef_search = 400');
    });

    it('단일 KB cross_encoder: wide 회수(cosine 임계 0) 후 RerankService 위임 + 리랭크 결과/진단 반환', async () => {
      mockDataSource.query
        // 1) KB 메타
        .mockResolvedValueOnce([
          makeKbRow({
            id: 'kb-1',
            rerankMode: 'cross_encoder',
            rerankConfigId: 'rc-1',
            rerankCandidateK: 50,
          }),
        ])
        // 2) wide vector 회수 (후보 3건)
        .mockResolvedValueOnce([
          wideRow(1, 0.6),
          wideRow(2, 0.55),
          wideRow(3, 0.5),
        ]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      mockRerankService.rerankCandidates.mockResolvedValue({
        results: [
          {
            chunkId: 'c3',
            documentId: 'd3',
            documentName: 'Doc 3',
            content: 'content 3',
            score: 0.95,
            metadata: {},
            origin: 'reranked',
          },
          {
            chunkId: 'c1',
            documentId: 'd1',
            documentName: 'Doc 1',
            content: 'content 1',
            score: 0.8,
            metadata: {},
            origin: 'reranked',
          },
        ],
        diagnostics: {
          mode: 'cross_encoder',
          candidateCount: 3,
          returnedCount: 2,
          llmGradingApplied: false,
          cutoffApplied: false,
          error: null,
        },
      });

      const result = await service.searchWithMeta('q', ['kb-1'], 'ws-1', {
        topK: 5,
      });

      // wide 회수 SQL 은 threshold 0, LIMIT candidateK(50) 로 호출돼야 한다.
      const vectorCall = mockDataSource.query.mock.calls[1];
      expect(vectorCall[1]).toEqual(
        expect.arrayContaining([0, 50]), // $3 threshold=0, $4 topK=candidateK
      );

      expect(mockRerankService.rerankCandidates).toHaveBeenCalledWith(
        expect.objectContaining({
          query: 'q',
          workspaceId: 'ws-1',
          rerankConfigId: 'rc-1',
          // 명시 top_k=5 → injectCap, token-budget 동반 (§3.4).
          injectCap: 5,
          tokenBudget: 8000,
          // rerankScoreThreshold=null → 런타임 threshold(default 0.7) fallback (R1).
          scoreThreshold: 0.7,
          mode: 'cross_encoder',
          candidates: expect.arrayContaining([
            expect.objectContaining({ chunkId: 'c1' }),
          ]),
        }),
      );

      expect(result.results.map((r) => r.chunkId)).toEqual(['c3', 'c1']);
      expect(result.results[0].origin).toBe('reranked');
      expect(result.rerank).toEqual(
        expect.objectContaining({ mode: 'cross_encoder', returnedCount: 2 }),
      );
    });

    it('후보 0건이면 RerankService 호출 없이 빈 결과 + 진단 반환', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({ id: 'kb-1', rerankMode: 'cross_encoder' }),
        ])
        .mockResolvedValueOnce([]); // wide 회수 0건
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      const result = await service.searchWithMeta('q', ['kb-1'], 'ws-1');

      expect(mockRerankService.rerankCandidates).not.toHaveBeenCalled();
      expect(result.results).toEqual([]);
      expect(result.rerank?.candidateCount).toBe(0);
    });

    it('R1: rerankScoreThreshold(KB 설정) 가 있으면 그것을 우선해 scoreThreshold 로 전달', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({
            id: 'kb-1',
            rerankMode: 'cross_encoder',
            rerankScoreThreshold: 0.42,
          }),
        ])
        .mockResolvedValueOnce([wideRow(1, 0.6)]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);
      mockRerankService.rerankCandidates.mockResolvedValue({
        results: [],
        diagnostics: {
          mode: 'cross_encoder',
          candidateCount: 1,
          returnedCount: 0,
          llmGradingApplied: false,
          cutoffApplied: true,
          error: null,
        },
      });

      // 런타임 threshold(0.9)를 넘겨도 KB 설정(0.42)이 우선해야 한다.
      await service.searchWithMeta('q', ['kb-1'], 'ws-1', {
        topK: 5,
        threshold: 0.9,
      });

      expect(mockRerankService.rerankCandidates).toHaveBeenCalledWith(
        expect.objectContaining({ scoreThreshold: 0.42 }),
      );
    });

    it('R1: rerankScoreThreshold 미설정(NULL)이면 런타임/LLM threshold 로 fallback', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({
            id: 'kb-1',
            rerankMode: 'cross_encoder',
            rerankScoreThreshold: null,
          }),
        ])
        .mockResolvedValueOnce([wideRow(1, 0.6)]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);
      mockRerankService.rerankCandidates.mockResolvedValue({
        results: [],
        diagnostics: {
          mode: 'cross_encoder',
          candidateCount: 1,
          returnedCount: 0,
          llmGradingApplied: false,
          cutoffApplied: true,
          error: null,
        },
      });

      await service.searchWithMeta('q', ['kb-1'], 'ws-1', {
        topK: 5,
        threshold: 0.33,
      });

      expect(mockRerankService.rerankCandidates).toHaveBeenCalledWith(
        expect.objectContaining({ scoreThreshold: 0.33 }),
      );
    });

    it('R2: cross_encoder_llm 도 cross-encoder 재점수화 분기를 타고 mode 가 진단에 보존됨 (cosine 무음 강등 아님)', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({
            id: 'kb-1',
            rerankMode: 'cross_encoder_llm',
            rerankConfigId: 'rc-1',
          }),
        ])
        .mockResolvedValueOnce([wideRow(1, 0.6), wideRow(2, 0.55)]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);
      mockRerankService.rerankCandidates.mockResolvedValue({
        results: [
          {
            chunkId: 'c1',
            documentId: 'd1',
            documentName: 'Doc 1',
            content: 'content 1',
            score: 0.9,
            metadata: {},
            origin: 'reranked',
          },
        ],
        diagnostics: {
          mode: 'cross_encoder_llm',
          candidateCount: 2,
          returnedCount: 1,
          llmGradingApplied: false,
          cutoffApplied: false,
          error: null,
        },
      });

      const result = await service.searchWithMeta('q', ['kb-1'], 'ws-1', {
        topK: 5,
      });

      // cross-encoder 레이어를 통째로 skip 하지 않고 RerankService 로 위임돼야 한다.
      expect(mockRerankService.rerankCandidates).toHaveBeenCalledWith(
        expect.objectContaining({ mode: 'cross_encoder_llm' }),
      );
      expect(result.rerank?.mode).toBe('cross_encoder_llm');
      // LLM grading 단계는 후속 — breadcrumb 으로 false 노출 (무음 강등 아님).
      expect(result.rerank?.llmGradingApplied).toBe(false);
    });

    it('R2: cross_encoder_llm 후보 0건이어도 진단 mode 가 cross_encoder_llm 로 노출', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([
          makeKbRow({ id: 'kb-1', rerankMode: 'cross_encoder_llm' }),
        ])
        .mockResolvedValueOnce([]);
      mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);

      const result = await service.searchWithMeta('q', ['kb-1'], 'ws-1');

      expect(mockRerankService.rerankCandidates).not.toHaveBeenCalled();
      expect(result.rerank?.mode).toBe('cross_encoder_llm');
    });

    describe('여러 저장소를 함께 찾을 때', () => {
      const RERANK_ON = {
        rerankMode: 'cross_encoder',
        rerankConfigId: 'rc-1',
        rerankCandidateK: 50,
        rerankScoreThreshold: 0.3,
      } as const;

      const rows = (prefix: string, scores: number[]) =>
        scores.map((score, i) => ({
          ...wideRow(i + 1, score),
          chunkId: `${prefix}${i + 1}`,
        }));

      beforeEach(() => {
        mockLlmService.embed.mockResolvedValue([new Array(1536).fill(0.1)]);
        mockRerankService.rerankCandidates.mockResolvedValue({
          results: [],
          diagnostics: { mode: 'cross_encoder', error: null },
        });
      });

      const sentChunkIds = () =>
        (
          mockRerankService.rerankCandidates.mock.calls[0] as [
            { candidates: { chunkId: string }[] },
          ]
        )[0].candidates.map((c) => c.chunkId);

      it('리랭킹 설정이 모두 같으면 합친 후보를 한 번에 리랭킹한다', async () => {
        mockDataSource.query
          .mockResolvedValueOnce([
            makeKbRow({ id: 'kb-1', ...RERANK_ON }),
            makeKbRow({ id: 'kb-2', ...RERANK_ON }),
          ])
          .mockResolvedValueOnce(rows('a', [0.6, 0.2]));

        const found = await service.searchWithMeta(
          'q',
          ['kb-1', 'kb-2'],
          'ws-1',
        );

        // 후보를 번갈아 뽑는 순서는 넘긴 저장소의 순서다. DB 가 그 순서로 돌려줘야 한다.
        const [kbSql, kbParams] = mockDataSource.query.mock.calls[0] as [
          string,
          unknown[],
        ];
        expect(kbSql).toContain('ORDER BY array_position($1::uuid[], id)');
        expect(kbParams[0]).toEqual(['kb-1', 'kb-2']);
        // 후보는 코사인 하한 없이 rerank_candidate_k 만큼 가져온다.
        expect(mockDataSource.query.mock.calls[1][1]).toEqual([
          expect.any(String),
          ['kb-1', 'kb-2'],
          0,
          50,
          'ws-1',
        ]);
        expect(mockRerankService.rerankCandidates).toHaveBeenCalledTimes(1);
        expect(mockRerankService.rerankCandidates).toHaveBeenCalledWith(
          expect.objectContaining({
            rerankConfigId: 'rc-1',
            scoreThreshold: 0.3,
            mode: 'cross_encoder',
          }),
        );
        expect(sentChunkIds()).toEqual(['a1', 'a2']);
        expect(found.rerank?.mode).toBe('cross_encoder');
      });

      it('임베딩 설정이 다르면 점수를 섞지 않고 순위대로 번갈아 뽑아 후보 수를 지킨다', async () => {
        mockDataSource.query
          .mockResolvedValueOnce([
            makeKbRow({
              id: 'kb-1',
              ...RERANK_ON,
              rerankCandidateK: 3,
              embeddingModelConfigId: 'emb-1',
            }),
            makeKbRow({
              id: 'kb-2',
              ...RERANK_ON,
              rerankCandidateK: 3,
              embeddingModelConfigId: 'emb-2',
            }),
          ])
          .mockResolvedValueOnce(rows('a', [0.9, 0.8, 0.7]))
          .mockResolvedValueOnce(rows('b', [0.3, 0.2, 0.1]));

        await service.searchWithMeta('q', ['kb-1', 'kb-2'], 'ws-1');

        expect(sentChunkIds()).toEqual(['a1', 'b1', 'a2']);
      });

      it.each([
        [
          '한쪽이 짧으면 나머지를 긴 쪽에서 채운다',
          [0.9],
          ['a1', 'b1', 'b2', 'b3'],
        ],
        ['한쪽이 비면 다른 쪽만 쓴다', [], ['b1', 'b2', 'b3']],
      ] as [string, number[], string[]][])(
        '묶음의 후보 수가 다를 때 %s',
        async (_name, first, expected) => {
          mockDataSource.query
            .mockResolvedValueOnce([
              makeKbRow({
                id: 'kb-1',
                ...RERANK_ON,
                embeddingModelConfigId: 'emb-1',
              }),
              makeKbRow({
                id: 'kb-2',
                ...RERANK_ON,
                embeddingModelConfigId: 'emb-2',
              }),
            ])
            .mockResolvedValueOnce(rows('a', first))
            .mockResolvedValueOnce(rows('b', [0.3, 0.2, 0.1]));

          await service.searchWithMeta('q', ['kb-1', 'kb-2'], 'ws-1');

          expect(sentChunkIds()).toEqual(expected);
        },
      );

      it('그래프 저장소의 후보는 점수 순서대로 후보 수까지만 리랭킹한다', async () => {
        const [g1, g2, g3] = rows('g', [0.9, 0.8, 0.7]);
        mockDataSource.query
          .mockResolvedValueOnce([
            makeKbRow({
              id: 'kb-1',
              ...RERANK_ON,
              ragMode: 'graph',
              rerankCandidateK: 2,
            }),
          ])
          .mockResolvedValueOnce([
            { ...g1, origin: 'expanded' },
            { ...g2, origin: 'seed' },
            { ...g3, origin: 'seed' },
          ])
          .mockResolvedValueOnce([{ count: 4 }]);

        const found = await service.searchWithMeta('q', ['kb-1'], 'ws-1');

        expect(sentChunkIds()).toEqual(['g1', 'g2']);
        expect(found.graphTraversal).toMatchObject({
          seedChunkCount: 2,
          expandedChunkCount: 1,
          traversedEntityCount: 4,
        });
      });

      it('벡터 저장소와 그래프 저장소의 후보도 합치고 그래프 요약을 함께 돌려준다', async () => {
        mockDataSource.query
          .mockResolvedValueOnce([
            makeKbRow({ id: 'kb-1', ...RERANK_ON }),
            makeKbRow({ id: 'kb-2', ...RERANK_ON, ragMode: 'graph' }),
          ])
          .mockImplementation((sql: string) =>
            Promise.resolve(
              /\bWITH\b/.test(sql)
                ? rows('g', [0.5]).map((r) => ({ ...r, origin: 'seed' }))
                : rows('a', [0.6]),
            ),
          );

        const found = await service.searchWithMeta(
          'q',
          ['kb-1', 'kb-2'],
          'ws-1',
        );

        expect(sentChunkIds()).toEqual(['a1', 'g1']);
        expect(found.graphTraversal?.mode).toBe('graph');
      });

      it.each([
        ['모드', { rerankMode: 'off' }],
        ['리랭커', { rerankConfigId: 'rc-2' }],
        ['후보 수', { rerankCandidateK: 20 }],
        ['점수 하한', { rerankScoreThreshold: null }],
      ] as const)(
        '%s 설정이 다르면 리랭킹하지 않고 코사인 점수로 합친다',
        async (_name, other) => {
          mockDataSource.query
            .mockResolvedValueOnce([
              makeKbRow({ id: 'kb-1', ...RERANK_ON }),
              makeKbRow({ id: 'kb-2', ...RERANK_ON, ...other }),
            ])
            .mockResolvedValueOnce(rows('a', [0.9, 0.8]));

          const found = await service.searchWithMeta(
            'q',
            ['kb-1', 'kb-2'],
            'ws-1',
          );

          expect(mockRerankService.rerankCandidates).not.toHaveBeenCalled();
          expect(found.results.map((r) => r.chunkId)).toEqual(['a1', 'a2']);
          expect(found.rerank).toBeUndefined();
        },
      );

      it.each([
        ['cross_encoder_llm', 0],
        ['cross_encoder', 1],
      ] as const)(
        '그레이딩 모델이 다를 때 %s 모드의 리랭킹 횟수는 %i 이다',
        async (rerankMode, times) => {
          mockDataSource.query
            .mockResolvedValueOnce([
              makeKbRow({
                id: 'kb-1',
                ...RERANK_ON,
                rerankMode,
                rerankLlmConfigId: 'llm-1',
              }),
              makeKbRow({
                id: 'kb-2',
                ...RERANK_ON,
                rerankMode,
                rerankLlmConfigId: 'llm-2',
              }),
            ])
            .mockResolvedValueOnce(rows('a', [0.9]));

          await service.searchWithMeta('q', ['kb-1', 'kb-2'], 'ws-1');

          expect(mockRerankService.rerankCandidates).toHaveBeenCalledTimes(
            times,
          );
        },
      );

      it('찾을 수 없는 저장소의 설정은 비교하지 않는다', async () => {
        mockDataSource.query
          .mockResolvedValueOnce([
            makeKbRow({ id: 'kb-1', ...RERANK_ON }),
            makeKbRow({ id: 'kb-2', ...RERANK_ON }),
            makeKbRow({ id: 'kb-3', embeddingDimension: null }),
          ])
          .mockResolvedValueOnce(rows('a', [0.9]));

        const found = await service.searchWithMeta(
          'q',
          ['kb-1', 'kb-2', 'kb-3'],
          'ws-1',
        );

        expect(mockRerankService.rerankCandidates).toHaveBeenCalledTimes(1);
        expect(found.unsearchable).toEqual([
          { kbId: 'kb-3', reason: 'reembedding_required' },
        ]);
      });
    });
  });

  /**
   * SOP 도구 실행기가 쓰는 검색(REQ-RAG-043). 같은 흐름을 쓰되 실패를 빈 결과로 바꾸지 않는다.
   */
  describe('searchOne', () => {
    const KB_ID = '6f1d1c1e-0000-4000-8000-000000000001';

    function request(
      overrides: Partial<SearchOneRequest> = {},
    ): SearchOneRequest {
      return {
        query: '배송 기간',
        knowledgeBaseId: KB_ID,
        workspaceId: 'ws-1',
        topK: 3,
        threshold: 0.7,
        signal: new AbortController().signal,
        ...overrides,
      };
    }

    function row(i: number, score: number, origin?: 'seed' | 'expanded') {
      return {
        chunkId: `c${i}`,
        documentId: `d${i}`,
        documentName: `Doc ${i}`,
        content: `content ${i}`,
        score: String(score),
        metadata: {},
        ...(origin ? { origin } : {}),
      };
    }

    const kb = (overrides: Partial<KbRowFixture> = {}) =>
      makeKbRow({ id: KB_ID, name: '고객 안내', ...overrides });
    const vector = (length = 1536): number[] =>
      new Array<number>(length).fill(0.1);

    it('찾은 저장소의 이름과 점수순 결과를 돌려준다', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([kb()])
        .mockResolvedValueOnce([row(1, 0.9), row(2, 0.8)]);
      mockLlmService.embed.mockResolvedValue([vector()]);

      const result = await service.searchOne(request());

      expect(result).toEqual({
        ok: true,
        knowledgeBase: { id: KB_ID, name: '고객 안내' },
        results: [
          expect.objectContaining({ chunkId: 'c1', score: 0.9 }),
          expect.objectContaining({ chunkId: 'c2', score: 0.8 }),
        ],
        rerank: undefined,
      });
      expect(mockDataSource.query.mock.calls[0][1]).toEqual([[KB_ID], 'ws-1']);
    });

    it('topK 를 주입 상한으로 쓰고 임계값 0 을 그대로 넘긴다', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([kb()])
        .mockResolvedValueOnce([row(1, 0.3), row(2, 0.2), row(3, 0.1)]);
      mockLlmService.embed.mockResolvedValue([vector()]);

      const result = await service.searchOne(
        request({ topK: 2, threshold: 0 }),
      );

      expect(result.ok && result.results.map((r) => r.chunkId)).toEqual([
        'c1',
        'c2',
      ]);
      expect((mockDataSource.query.mock.calls[1][1] as unknown[])[2]).toBe(0);
    });

    it('빈 검색어는 임베딩하지 않고 빈 결과다', async () => {
      mockDataSource.query.mockResolvedValueOnce([kb()]);

      const result = await service.searchOne(request({ query: '   ' }));

      expect(result).toMatchObject({ ok: true, results: [] });
      expect(mockLlmService.embed).not.toHaveBeenCalled();
    });

    it('이 워크스페이스에 없는 저장소는 not_found 다', async () => {
      mockDataSource.query.mockResolvedValueOnce([]);

      expect(await service.searchOne(request())).toEqual({
        ok: false,
        reason: 'not_found',
      });
      expect(mockLlmService.embed).not.toHaveBeenCalled();
    });

    it('UUID 모양이 아닌 ID 는 조회하지 않고 not_found 다', async () => {
      expect(
        await service.searchOne(request({ knowledgeBaseId: 'kb-1' })),
      ).toEqual({ ok: false, reason: 'not_found' });
      expect(mockDataSource.query).not.toHaveBeenCalled();
    });

    it.each([
      ['in_progress', 'reembedding_in_progress'],
      ['idle', 'reembedding_required'],
    ] as const)(
      '차원이 비어 있고 재임베딩이 %s 면 %s 다',
      async (reembedStatus, reason) => {
        mockDataSource.query.mockResolvedValueOnce([
          kb({ embeddingDimension: null, reembedStatus }),
        ]);

        expect(await service.searchOne(request())).toEqual({
          ok: false,
          reason,
        });
      },
    );

    it.each([
      ['vector', 'off'],
      ['graph', 'off'],
      ['vector', 'cross_encoder'],
      ['graph', 'cross_encoder'],
    ] as const)(
      '지원하지 않는 차원은 건너뛰지 않고 사유로 돌려준다 (%s · %s)',
      async (ragMode, rerankMode) => {
        mockDataSource.query.mockResolvedValueOnce([
          kb({ embeddingDimension: 999, ragMode, rerankMode }),
        ]);

        expect(await service.searchOne(request())).toEqual({
          ok: false,
          reason: 'dimension_unsupported',
        });
        expect(mockLlmService.embed).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['vector', 'off'],
      ['graph', 'off'],
      ['vector', 'cross_encoder'],
      ['graph', 'cross_encoder'],
    ] as const)(
      '검색어 벡터의 차원이 저장소와 다르면 dimension_mismatch 다 (%s · %s)',
      async (ragMode, rerankMode) => {
        mockDataSource.query.mockResolvedValueOnce([
          kb({ ragMode, rerankMode }),
        ]);
        mockLlmService.embed.mockResolvedValue([vector(8)]);

        expect(await service.searchOne(request())).toEqual({
          ok: false,
          reason: 'dimension_mismatch',
        });
      },
    );

    it('임베딩 설정이 없으면 embedding_unusable 이다', async () => {
      mockDataSource.query.mockResolvedValueOnce([kb()]);
      mockModelConfigService.resolveEmbedding.mockRejectedValue(
        new NotFoundException('MODEL_CONFIG_NOT_FOUND'),
      );

      expect(await service.searchOne(request())).toEqual({
        ok: false,
        reason: 'embedding_unusable',
      });
    });

    it('임베딩 설정을 읽다가 난 다른 에러는 failed 다', async () => {
      mockDataSource.query.mockResolvedValueOnce([kb()]);
      mockModelConfigService.resolveEmbedding.mockRejectedValue(
        new Error('connection terminated'),
      );

      expect(await service.searchOne(request())).toEqual({
        ok: false,
        reason: 'failed',
      });
    });

    it.each([
      [
        '저장소 조회',
        () => mockDataSource.query.mockRejectedValue(new Error()),
      ],
      [
        '임베딩 호출',
        () => {
          mockDataSource.query.mockResolvedValueOnce([kb()]);
          mockLlmService.embed.mockRejectedValue(new Error('boom'));
        },
      ],
      [
        '청크 조회',
        () => {
          mockDataSource.query
            .mockResolvedValueOnce([kb()])
            .mockRejectedValueOnce(new Error('boom'));
          mockLlmService.embed.mockResolvedValue([vector()]);
        },
      ],
    ])('%s 실패는 failed 다', async (_label, arrange) => {
      arrange();
      expect(await service.searchOne(request())).toEqual({
        ok: false,
        reason: 'failed',
      });
    });

    it('실패 로그에 검색어를 싣지 않는다', async () => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      mockDataSource.query.mockResolvedValueOnce([kb()]);
      mockLlmService.embed.mockRejectedValue(
        new Error('invalid input: 배송 기간'),
      );

      await service.searchOne(request());

      const logged = warn.mock.calls.map((c) => String(c[0]));
      warn.mockRestore();
      expect(logged).toHaveLength(1);
      expect(logged[0]).toContain(KB_ID);
      expect(logged[0]).not.toContain('배송 기간');
    });

    it('리랭킹 진단과 신호를 함께 넘긴다', async () => {
      const diagnostics = {
        mode: 'cross_encoder',
        candidateCount: 1,
        returnedCount: 1,
        llmGradingApplied: false,
        gradingNoGrounding: false,
        cutoffApplied: false,
        error: 'RERANK_ENDPOINT_FAILED',
      };
      mockDataSource.query
        .mockResolvedValueOnce([kb({ rerankMode: 'cross_encoder' })])
        .mockResolvedValueOnce([row(1, 0.4)]);
      mockLlmService.embed.mockResolvedValue([vector()]);
      mockRerankService.rerankCandidates.mockResolvedValue({
        results: [{ ...row(1, 0.4), score: 0.4 }],
        diagnostics,
      });
      const { signal } = new AbortController();

      const result = await service.searchOne(request({ signal }));

      expect(result).toMatchObject({ ok: true, rerank: diagnostics });
      expect(mockRerankService.rerankCandidates).toHaveBeenCalledWith(
        expect.objectContaining({ signal, injectCap: 3, scoreThreshold: 0.7 }),
      );
    });

    it('AI 에이전트 노드의 검색은 리랭킹에 신호를 넘기지 않는다', async () => {
      mockDataSource.query
        .mockResolvedValueOnce([kb({ rerankMode: 'cross_encoder' })])
        .mockResolvedValueOnce([row(1, 0.4)]);
      mockLlmService.embed.mockResolvedValue([vector()]);
      mockRerankService.rerankCandidates.mockResolvedValue({
        results: [],
        diagnostics: {},
      });

      await service.searchWithMeta('q', [KB_ID], 'ws-1');

      expect(
        (
          mockRerankService.rerankCandidates.mock.calls[0][0] as {
            signal?: AbortSignal;
          }
        ).signal,
      ).toBeUndefined();
    });

    describe('임베딩 호출의 재시도', () => {
      const rateLimited = () => new Error('429 Too Many Requests');
      const oneAttempt = { disableInnerRetry: true };

      beforeEach(() => {
        jest.useFakeTimers();
        mockDataSource.query
          .mockResolvedValueOnce([kb()])
          .mockResolvedValueOnce([row(1, 0.9)]);
      });
      afterEach(() => jest.useRealTimers());

      it('끊기지 않으면 다시 불러 성공한다', async () => {
        mockLlmService.embed
          .mockRejectedValueOnce(rateLimited())
          .mockResolvedValue([vector()]);

        const pending = service.searchOne(request());
        await jest.runAllTimersAsync();

        expect(await pending).toMatchObject({ ok: true });
        expect(mockLlmService.embed).toHaveBeenCalledTimes(2);
        expect(mockLlmService.embed.mock.calls[0][3]).toEqual(oneAttempt);
        expect(mockLlmService.embed.mock.calls[1][3]).toEqual(oneAttempt);
      });

      it('429 가 이어지면 두 번까지만 다시 부르고 failed 다', async () => {
        mockLlmService.embed.mockRejectedValue(rateLimited());

        const pending = service.searchOne(request());
        await jest.runAllTimersAsync();

        expect(await pending).toEqual({ ok: false, reason: 'failed' });
        expect(mockLlmService.embed).toHaveBeenCalledTimes(3);
      });

      it.each([
        ['없으면 1초 넘게 기다린다', undefined, 999, 1_300],
        ['더 길면 그 시간을 지킨다', '20', 19_999, 20_000],
        ['60초를 넘으면 60초만 기다린다', '3600', 59_999, 60_000],
      ])(
        '`Retry-After` 가 %s',
        async (_label, retryAfter, notYet, retriedBy) => {
          mockLlmService.embed
            .mockRejectedValueOnce(
              Object.assign(rateLimited(), {
                headers: new Headers(
                  retryAfter ? { 'retry-after': retryAfter } : {},
                ),
              }),
            )
            .mockResolvedValue([vector()]);

          const pending = service.searchOne(request());
          await jest.advanceTimersByTimeAsync(notYet);
          expect(mockLlmService.embed).toHaveBeenCalledTimes(1);
          await jest.advanceTimersByTimeAsync(retriedBy - notYet);

          expect(mockLlmService.embed).toHaveBeenCalledTimes(2);
          expect(await pending).toMatchObject({ ok: true });
        },
      );

      it('부르는 동안 끊기고 429 를 받으면 더 부르지 않고 바로 중단 이유를 던진다', async () => {
        const controller = new AbortController();
        const reason = new Error('cancelled');
        mockLlmService.embed.mockImplementation(() => {
          controller.abort(reason);
          return Promise.reject(rateLimited());
        });

        await expect(
          service.searchOne(request({ signal: controller.signal })),
        ).rejects.toBe(reason);
        expect(mockLlmService.embed).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
      });

      it('429 를 기다리는 동안 끊기면 더 부르지 않는다', async () => {
        const controller = new AbortController();
        const reason = new Error('cancelled');
        mockLlmService.embed.mockRejectedValue(rateLimited());

        const settled = expect(
          service.searchOne(request({ signal: controller.signal })),
        ).rejects.toBe(reason);
        await jest.advanceTimersByTimeAsync(10);
        controller.abort(reason);

        await settled;
        expect(jest.getTimerCount()).toBe(0);
        expect(mockLlmService.embed).toHaveBeenCalledTimes(1);
        expect(mockLlmService.embed.mock.calls[0][3]).toEqual(oneAttempt);
      });

      it.each([
        ['503 Service Unavailable', 503],
        ['409 Conflict', 409],
        ['Connection error.', undefined],
        ['Request timed out.', undefined],
      ])('일시 오류 「%s」도 다시 부른다', async (message, status) => {
        mockLlmService.embed
          .mockRejectedValueOnce(Object.assign(new Error(message), { status }))
          .mockResolvedValue([vector()]);

        const pending = service.searchOne(request());
        await jest.runAllTimersAsync();

        expect(await pending).toMatchObject({ ok: true });
        expect(mockLlmService.embed).toHaveBeenCalledTimes(2);
      });

      it('다시 해도 같은 오류는 다시 부르지 않는다', async () => {
        mockLlmService.embed.mockRejectedValue(new Error('401 Unauthorized'));

        const pending = service.searchOne(request());
        await jest.runAllTimersAsync();

        expect(await pending).toEqual({ ok: false, reason: 'failed' });
        expect(mockLlmService.embed).toHaveBeenCalledTimes(1);
        expect(mockLlmService.embed.mock.calls[0][3]).toEqual(oneAttempt);
      });

      it('신호가 없는 검색은 옵션 없이 한 번만 부른다', async () => {
        mockLlmService.embed.mockRejectedValue(rateLimited());

        await expect(
          service.searchWithMeta('query', [KB_ID], 'ws-1'),
        ).rejects.toThrow('429');
        expect(mockLlmService.embed).toHaveBeenCalledTimes(1);
        expect(mockLlmService.embed.mock.calls[0][3]).toBeUndefined();
      });
    });

    describe('중단', () => {
      it('이미 끊긴 신호면 아무것도 부르지 않고 중단 이유를 던진다', async () => {
        const controller = new AbortController();
        const reason = new Error('cancelled');
        controller.abort(reason);

        await expect(
          service.searchOne(request({ signal: controller.signal })),
        ).rejects.toBe(reason);
        expect(mockDataSource.query).not.toHaveBeenCalled();
      });

      it.each(['vector', 'graph'] as const)(
        '임베딩하는 동안 끊기면 청크를 조회하지 않는다 (%s)',
        async (ragMode) => {
          const controller = new AbortController();
          const reason = new Error('cancelled');
          mockDataSource.query.mockResolvedValueOnce([kb({ ragMode })]);
          mockLlmService.embed.mockImplementation(() => {
            controller.abort(reason);
            return Promise.resolve([vector()]);
          });

          await expect(
            service.searchOne(request({ signal: controller.signal })),
          ).rejects.toBe(reason);
          expect(mockDataSource.query).toHaveBeenCalledTimes(1);
        },
      );

      it('임베딩 설정을 읽는 동안 끊기면 임베딩하지 않는다', async () => {
        const controller = new AbortController();
        const reason = new Error('cancelled');
        mockDataSource.query.mockResolvedValueOnce([kb()]);
        mockModelConfigService.resolveEmbedding.mockImplementation(() => {
          controller.abort(reason);
          return Promise.resolve({ config: {}, model: 'm' });
        });

        await expect(
          service.searchOne(request({ signal: controller.signal })),
        ).rejects.toBe(reason);
        expect(mockLlmService.embed).not.toHaveBeenCalled();
      });

      it('후보를 모으는 동안 끊기면 리랭킹하지 않는다', async () => {
        const controller = new AbortController();
        const reason = new Error('cancelled');
        mockDataSource.query
          .mockResolvedValueOnce([kb({ rerankMode: 'cross_encoder' })])
          .mockImplementationOnce(() => {
            controller.abort(reason);
            return Promise.resolve([row(1, 0.9)]);
          });
        mockLlmService.embed.mockResolvedValue([vector()]);

        await expect(
          service.searchOne(request({ signal: controller.signal })),
        ).rejects.toBe(reason);
        expect(mockRerankService.rerankCandidates).not.toHaveBeenCalled();
      });

      it('중단 뒤에 난 에러도 failed 로 바꾸지 않고 중단 이유를 던진다', async () => {
        const controller = new AbortController();
        const reason = new Error('cancelled');
        mockDataSource.query.mockResolvedValueOnce([kb()]);
        mockLlmService.embed.mockImplementation(() => {
          controller.abort(reason);
          return Promise.reject(new Error('socket closed'));
        });

        await expect(
          service.searchOne(request({ signal: controller.signal })),
        ).rejects.toBe(reason);
      });
    });
  });
});
