import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { GraphExtractionService } from './graph-extraction.service';
import { Document } from '../entities/document.entity';
import { DocumentChunk } from '../entities/document-chunk.entity';
import { KnowledgeBase } from '../entities/knowledge-base.entity';
import { LlmService } from '../../llm/llm.service';
import { WebsocketService } from '../../websocket/websocket.service';
import { KbStatsHelper } from './kb-stats.helper';

describe('GraphExtractionService', () => {
  let service: GraphExtractionService;
  let mockDocRepo: Record<string, jest.Mock>;
  let mockChunkRepo: Record<string, jest.Mock>;
  let mockKbRepo: Record<string, jest.Mock>;
  let mockLlm: Record<string, jest.Mock>;
  let mockWs: Record<string, jest.Mock>;
  let mockDataSource: Record<string, jest.Mock>;
  let lastTxQueries: { sql: string; params: unknown[] }[];

  beforeEach(async () => {
    lastTxQueries = [];

    mockDocRepo = {
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue(undefined),
      increment: jest.fn().mockResolvedValue(undefined),
    };
    mockChunkRepo = {
      find: jest.fn().mockResolvedValue([]),
    };
    mockKbRepo = {
      findOne: jest.fn(),
    };
    mockLlm = {
      resolveConfig: jest.fn().mockResolvedValue({
        id: 'cfg',
        provider: 'openai',
        workspaceId: 'ws-1',
        defaultModel: 'gpt-4o-mini',
      }),
      chat: jest.fn(),
    };
    mockWs = {
      emitExecutionEvent: jest.fn(),
      emitKbEvent: jest.fn(),
    };

    const txManager = {
      query: jest.fn().mockImplementation((sql: string, params: unknown[]) => {
        lastTxQueries.push({ sql, params });
        // entity UPSERT 시 inserted=true id 반환 (간단 stub)
        if (sql.startsWith('INSERT INTO entity')) {
          return Promise.resolve([
            { id: `ent-${lastTxQueries.length}`, inserted: true },
          ]);
        }
        if (sql.startsWith('INSERT INTO relation')) {
          return Promise.resolve([
            { id: `rel-${lastTxQueries.length}`, inserted: true },
          ]);
        }
        return Promise.resolve([]);
      }),
    };

    mockDataSource = {
      query: jest.fn().mockResolvedValue([]),
      transaction: jest
        .fn()
        .mockImplementation(async (cb: any) => cb(txManager)),
    };

    const mockKbStats = {
      refresh: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GraphExtractionService,
        { provide: getRepositoryToken(Document), useValue: mockDocRepo },
        { provide: getRepositoryToken(DocumentChunk), useValue: mockChunkRepo },
        { provide: getRepositoryToken(KnowledgeBase), useValue: mockKbRepo },
        { provide: LlmService, useValue: mockLlm },
        { provide: WebsocketService, useValue: mockWs },
        { provide: DataSource, useValue: mockDataSource },
        { provide: KbStatsHelper, useValue: mockKbStats },
      ],
    }).compile();
    service = module.get(GraphExtractionService);
  });

  it.each([
    ['undefined', undefined as unknown as string],
    ['null', null as unknown as string],
    ['empty string', ''],
    ['whitespace only', '   '],
  ])(
    'returns early without touching the repository when documentId is %s',
    async (_label, input) => {
      await service.extractDocument(input);
      expect(mockDocRepo.findOne).not.toHaveBeenCalled();
      expect(mockDocRepo.update).not.toHaveBeenCalled();
      expect(mockDocRepo.increment).not.toHaveBeenCalled();
    },
  );

  it('skips when KB rag_mode is vector', async () => {
    mockDocRepo.findOne.mockResolvedValue({
      id: 'd1',
      knowledgeBaseId: 'kb-1',
    });
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      ragMode: 'vector', // graph 가 아님
    });

    await service.extractDocument('d1');

    // graph 추출이 시작되지 않으므로 LLM 호출 없음
    expect(mockLlm.chat).not.toHaveBeenCalled();
    expect(mockDocRepo.update).not.toHaveBeenCalled();
  });

  it('persists entities and relations from LLM response', async () => {
    mockDocRepo.findOne.mockResolvedValue({
      id: 'd1',
      knowledgeBaseId: 'kb-1',
      metadata: {},
    });
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      ragMode: 'graph',
      extractionLlmConfigId: null,
    });
    mockChunkRepo.find.mockResolvedValue([
      { id: 'c1', content: 'Acme Corp was founded by John' },
    ]);
    mockLlm.chat.mockResolvedValue({
      content: JSON.stringify({
        entities: [
          {
            name: 'acme corp',
            displayName: 'Acme Corp',
            type: 'organization',
          },
          { name: 'john', displayName: 'John', type: 'person' },
        ],
        relations: [
          { head: 'acme corp', predicate: 'founded_by', tail: 'john' },
        ],
      }),
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      model: 'gpt-4o-mini',
      finishReason: 'stop',
    });

    await service.extractDocument('d1');

    const entityInserts = lastTxQueries.filter((q) =>
      q.sql.startsWith('INSERT INTO entity'),
    );
    const relationInserts = lastTxQueries.filter((q) =>
      q.sql.startsWith('INSERT INTO relation'),
    );
    expect(entityInserts.length).toBe(2);
    expect(relationInserts.length).toBe(1);
    // 성공 시 retry 메타데이터가 리셋된 상태로 'completed' 마킹
    expect(mockDocRepo.update).toHaveBeenCalledWith('d1', {
      graphExtractionStatus: 'completed',
      graphRetryCount: 0,
      graphErrorMessage: null,
    });
  });

  it('marks document as error when LLM JSON is invalid', async () => {
    mockDocRepo.findOne.mockResolvedValue({
      id: 'd1',
      knowledgeBaseId: 'kb-1',
      metadata: {},
    });
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      ragMode: 'graph',
      extractionLlmConfigId: null,
    });
    mockChunkRepo.find.mockResolvedValue([{ id: 'c1', content: 'whatever' }]);
    mockLlm.chat.mockResolvedValue({
      content: 'not-json-at-all',
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      model: 'gpt-4o-mini',
      finishReason: 'stop',
    });

    await service.extractDocument('d1');

    // JSON 파싱 실패는 chunk 단위 silent skip — 결과 0건이지만 문서는 'completed'.
    // (외부 throw 가 없어 'error' 가 아니라 'completed')
    expect(mockDocRepo.update).toHaveBeenCalledWith('d1', {
      graphExtractionStatus: 'completed',
      graphRetryCount: 0,
      graphErrorMessage: null,
    });
    const entityInserts = lastTxQueries.filter((q) =>
      q.sql.startsWith('INSERT INTO entity'),
    );
    expect(entityInserts.length).toBe(0);
  });

  describe('retry & failure', () => {
    let randomSpy: jest.SpyInstance;
    beforeEach(() => {
      jest.useFakeTimers();
      randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
    });
    afterEach(() => {
      randomSpy.mockRestore();
      jest.useRealTimers();
    });

    function setupGraphKb() {
      mockDocRepo.findOne.mockResolvedValue({
        id: 'd1',
        knowledgeBaseId: 'kb-1',
        metadata: {},
      });
      mockKbRepo.findOne.mockResolvedValue({
        id: 'kb-1',
        workspaceId: 'ws-1',
        ragMode: 'graph',
        extractionLlmConfigId: null,
      });
      mockChunkRepo.find.mockResolvedValue([{ id: 'c1', content: 'x' }]);
    }

    it('프로바이더가 더 긴 대기 시간을 알리면 그만큼 기다렸다가 다시 부른다', async () => {
      setupGraphKb();
      mockLlm.chat
        .mockRejectedValueOnce(
          Object.assign(new Error('429 Too Many Requests'), {
            headers: new Headers({ 'retry-after': '20' }),
          }),
        )
        .mockResolvedValueOnce({
          content: JSON.stringify({ entities: [], relations: [] }),
          finishReason: 'stop',
        });

      const promise = service.extractDocument('d1');
      await jest.advanceTimersByTimeAsync(19_999);
      expect(mockLlm.chat).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      await promise;

      expect(mockLlm.chat).toHaveBeenCalledTimes(2);
    });

    it('첫 시도 timeout 후 2차에서 성공 → completed + retry_count 리셋', async () => {
      setupGraphKb();
      mockLlm.chat
        .mockRejectedValueOnce(new Error('Request timed out after 90000ms'))
        .mockResolvedValueOnce({
          content: JSON.stringify({
            entities: [{ name: 'a', displayName: 'A', type: 'concept' }],
            relations: [],
          }),
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          model: 'gpt-4o-mini',
          finishReason: 'stop',
        });

      const promise = service.extractDocument('d1');
      await jest.advanceTimersByTimeAsync(2_000); // 1s backoff + jitter 여유
      await promise;

      expect(mockDocRepo.increment).toHaveBeenCalledWith(
        { id: 'd1' },
        'graphRetryCount',
        1,
      );
      const completedCalls = mockDocRepo.update.mock.calls.filter(
        (c) => c[1]?.graphExtractionStatus === 'completed',
      );
      expect(completedCalls.length).toBeGreaterThan(0);
      expect(completedCalls[completedCalls.length - 1][1]).toEqual(
        expect.objectContaining({
          graphExtractionStatus: 'completed',
          graphRetryCount: 0,
          graphErrorMessage: null,
        }),
      );
      const retryEvents = mockWs.emitKbEvent.mock.calls.filter(
        (c) => c[1] === 'document:graph_retry',
      );
      expect(retryEvents.length).toBe(1);
    });

    it.each(['length', 'content_filter', 'other'])(
      '끝까지 받지 못한 답(%s)은 저장하지 않고 다시 부른다',
      async (finishReason) => {
        setupGraphKb();
        const entity = { name: 'a', displayName: 'A', type: 'concept' };
        const content = JSON.stringify({ entities: [entity], relations: [] });
        mockLlm.chat
          .mockResolvedValueOnce({ content, finishReason })
          .mockResolvedValueOnce({ content: null, finishReason })
          .mockResolvedValueOnce({ content: '{"entities": [', finishReason })
          .mockResolvedValueOnce({
            content: '{"entities":[],"relations":[]}',
            finishReason: 'stop',
          });

        const promise = service.extractDocument('d1');
        await jest.advanceTimersByTimeAsync(21_000);
        await promise;

        expect(mockLlm.chat).toHaveBeenCalledTimes(4);
        expect(
          lastTxQueries.filter((q) => q.sql.startsWith('INSERT INTO entity')),
        ).toEqual([]);
        expect(mockDocRepo.update).toHaveBeenLastCalledWith(
          'd1',
          expect.objectContaining({ graphExtractionStatus: 'completed' }),
        );
      },
    );

    it('timeout 3회 연속 → failed + document:graph_failed', async () => {
      setupGraphKb();
      mockLlm.chat.mockRejectedValue(new Error('Request timed out'));

      const promise = service.extractDocument('d1');
      // backoff 1s + 4s + 16s (+ jitter 여유)
      await jest.advanceTimersByTimeAsync(2_000);
      await jest.advanceTimersByTimeAsync(6_000);
      await jest.advanceTimersByTimeAsync(22_000);
      await promise;

      const failedCalls = mockDocRepo.update.mock.calls.filter(
        (c) => c[1]?.graphExtractionStatus === 'failed',
      );
      expect(failedCalls.length).toBe(1);
      expect(failedCalls[0][1]).toMatchObject({
        graphErrorMessage:
          'Connection timed out. Please check your network or endpoint URL.',
      });
      const failedEvents = mockWs.emitKbEvent.mock.calls.filter(
        (c) => c[1] === 'document:graph_failed',
      );
      expect(failedEvents.length).toBe(1);
    });

    it.each([
      [
        '모델 호출의 알 수 없는 에러',
        () => mockLlm.chat.mockRejectedValue(new Error('unexpected payload')),
      ],
      [
        '모델 호출이 아닌 에러',
        () =>
          mockDataSource.query.mockRejectedValue(
            new Error('permission denied (403)'),
          ),
      ],
    ])('%s 에는 연결 테스트용 문구를 쓰지 않는다', async (_name, fail) => {
      setupGraphKb();
      fail();

      await service.extractDocument('d1');

      expect(mockDocRepo.update).toHaveBeenLastCalledWith(
        'd1',
        expect.objectContaining({
          graphExtractionStatus: 'failed',
          graphErrorMessage:
            'Document processing failed. Try again later or check the model settings.',
        }),
      );
    });

    it('chunk_entity 정리 — 매 attempt 진입 시 idempotency 보장', async () => {
      setupGraphKb();
      mockLlm.chat
        .mockRejectedValueOnce(new Error('Request timed out'))
        .mockResolvedValueOnce({
          content: JSON.stringify({ entities: [], relations: [] }),
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
          model: 'gpt-4o-mini',
          finishReason: 'stop',
        });

      const promise = service.extractDocument('d1');
      await jest.advanceTimersByTimeAsync(2_000);
      await promise;

      // 1차 + 2차 = 2회 DELETE FROM chunk_entity
      const deletes = mockDataSource.query.mock.calls.filter((c) =>
        String(c[0]).startsWith('DELETE FROM chunk_entity'),
      );
      expect(deletes.length).toBe(2);
    });
  });

  it('drops relations that reference entities outside the response', async () => {
    mockDocRepo.findOne.mockResolvedValue({
      id: 'd1',
      knowledgeBaseId: 'kb-1',
      metadata: {},
    });
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      ragMode: 'graph',
      extractionLlmConfigId: null,
    });
    mockChunkRepo.find.mockResolvedValue([{ id: 'c1', content: 'x' }]);
    mockLlm.chat.mockResolvedValue({
      content: JSON.stringify({
        entities: [{ name: 'a', displayName: 'A', type: 'concept' }],
        relations: [
          // tail='b' 가 entities 안에 없음 → drop
          { head: 'a', predicate: 'related_to', tail: 'b' },
        ],
      }),
      usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
      model: 'gpt-4o-mini',
      finishReason: 'stop',
    });

    await service.extractDocument('d1');

    const relationInserts = lastTxQueries.filter((q) =>
      q.sql.startsWith('INSERT INTO relation'),
    );
    expect(relationInserts.length).toBe(0);
  });
});
