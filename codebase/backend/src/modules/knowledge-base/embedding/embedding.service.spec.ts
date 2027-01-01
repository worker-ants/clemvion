import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { EmbeddingService } from './embedding.service';
import { Document } from '../entities/document.entity';
import { DocumentChunk } from '../entities/document-chunk.entity';
import { KnowledgeBase } from '../entities/knowledge-base.entity';
import { S3Service } from '../../../common/services/s3.service';
import { LlmService } from '../../llm/llm.service';
import { ModelConfigService } from '../../model-config/model-config.service';
import { WebsocketService } from '../../websocket/websocket.service';
import { chunkText } from '../chunking/text-chunker';
import { DocumentError } from '../document-error';
import { KbPdfReader } from '../parsers/kb-pdf-reader';

jest.mock('../parsers/parser.factory', () => ({
  parseDocument: jest.fn().mockReturnValue('parsed text body'),
  parseDocumentSegments: jest
    .fn()
    .mockReturnValue([{ text: 'parsed text body', metadata: {} }]),
}));

jest.mock('../chunking/text-chunker', () => ({
  chunkText: jest.fn(() => [
    { content: 'chunk-a', index: 0, tokenCount: 3 },
    { content: 'chunk-b', index: 1, tokenCount: 3 },
  ]),
}));

const chunkTextMock = chunkText as jest.MockedFunction<typeof chunkText>;

// PR4b: KB 의 legacy embeddingModel 컬럼이 은퇴됨. embed 모델은 이제
// resolveEmbedding 이 (embeddingModelConfigId 기준으로) 돌려주는 model 에서만 온다.
// embeddingModelConfigId → model 매핑. 미등록/undefined 면 기본 모델로 resolve.
const MODEL_BY_CONFIG: Record<string, string> = {
  'emb-cfg-1': 'cfg-model',
};
const DEFAULT_EMBEDDING_MODEL = 'text-embedding-3-small';

describe('EmbeddingService - dimension consistency', () => {
  let service: EmbeddingService;
  let mockDocRepo: Record<string, jest.Mock>;
  let mockKbRepo: Record<string, jest.Mock>;
  let mockChunkRepo: Record<string, jest.Mock>;
  let mockS3: Record<string, jest.Mock>;
  let mockPdfReader: Record<string, jest.Mock>;
  let mockModelConfig: Record<string, jest.Mock>;
  let mockLlm: Record<string, jest.Mock>;
  let mockWs: Record<string, jest.Mock>;
  let mockDataSource: Record<string, jest.Mock>;

  const findUpdateDimCall = (mock: jest.Mock) =>
    mock.mock.calls.find((c) =>
      String(c[0]).includes('UPDATE knowledge_base SET embedding_dimension'),
    );

  beforeEach(async () => {
    chunkTextMock.mockReturnValue([
      { content: 'chunk-a', index: 0, tokenCount: 3 },
      { content: 'chunk-b', index: 1, tokenCount: 3 },
    ]);

    mockDocRepo = {
      findOne: jest.fn(),
      update: jest.fn().mockResolvedValue(undefined),
      increment: jest.fn().mockResolvedValue(undefined),
    };
    mockKbRepo = {
      findOne: jest.fn(),
    };
    mockChunkRepo = {
      delete: jest.fn().mockResolvedValue(undefined),
    };
    mockS3 = {
      download: jest.fn().mockResolvedValue(Buffer.from('hello')),
    };
    mockPdfReader = { read: jest.fn() };
    mockLlm = {
      resolveConfig: jest.fn().mockResolvedValue({
        id: 'cfg',
        provider: 'openai',
        workspaceId: 'ws-1',
      }),
      embed: jest.fn(),
    };
    // PR4b: embedding.service 는 modelConfigService.resolveEmbedding 으로 (config, model) 해석.
    // legacy embeddingModel 컬럼이 은퇴됐으므로 model 은 embeddingModelConfigId 기준으로
    // 돌려준다(MODEL_BY_CONFIG). config id 없거나 미등록이면 ws default embedding 모델.
    mockModelConfig = {
      resolveEmbedding: jest
        .fn()
        .mockImplementation(
          (opts: { embeddingModelConfigId?: string | null }) =>
            Promise.resolve({
              // resolved config id 는 요청한 embeddingModelConfigId(있으면)를 반영 —
              // 1급 config 경로에서 그 config 가 그대로 embed 에 흐르는지 검증 가능.
              config: {
                id: opts.embeddingModelConfigId ?? 'cfg',
                provider: 'openai',
                workspaceId: 'ws-1',
              },
              model:
                MODEL_BY_CONFIG[opts.embeddingModelConfigId ?? ''] ??
                DEFAULT_EMBEDDING_MODEL,
            }),
        ),
    };
    mockWs = {
      emitExecutionEvent: jest.fn(),
      emitKbEvent: jest.fn(),
    };

    mockDataSource = {
      query: jest.fn().mockResolvedValue([]),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EmbeddingService,
        { provide: getRepositoryToken(Document), useValue: mockDocRepo },
        { provide: getRepositoryToken(DocumentChunk), useValue: mockChunkRepo },
        { provide: getRepositoryToken(KnowledgeBase), useValue: mockKbRepo },
        { provide: S3Service, useValue: mockS3 },
        { provide: KbPdfReader, useValue: mockPdfReader },
        { provide: LlmService, useValue: mockLlm },
        { provide: ModelConfigService, useValue: mockModelConfig },
        { provide: WebsocketService, useValue: mockWs },
        { provide: DataSource, useValue: mockDataSource },
      ],
    }).compile();
    service = module.get(EmbeddingService);
  });

  it.each([
    ['undefined', undefined as unknown as string],
    ['null', null as unknown as string],
    ['empty string', ''],
    ['whitespace only', '   '],
  ])(
    'returns early without touching the repository when documentId is %s',
    async (_label, input) => {
      await service.processDocument(input);
      expect(mockDocRepo.findOne).not.toHaveBeenCalled();
      expect(mockDocRepo.update).not.toHaveBeenCalled();
      expect(mockDocRepo.increment).not.toHaveBeenCalled();
    },
  );

  it('persists embedding_dimension when KB has none yet', async () => {
    mockDocRepo.findOne.mockResolvedValue({
      id: 'd1',
      knowledgeBaseId: 'kb-1',
      fileUrl: 's3://x',
      fileType: 'txt',
    });
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      embeddingDimension: null,
      chunkSize: 1000,
      chunkOverlap: 200,
    });
    mockLlm.embed.mockResolvedValue([
      [0.1, 0.2, 0.3],
      [0.4, 0.5, 0.6],
    ]);

    await service.processDocument('d1');

    const update = findUpdateDimCall(mockDataSource.query);
    expect(update).toBeDefined();
    expect(update?.[1]).toEqual([3, 'kb-1']);
  });

  it('chunks each segment and feeds all segments through embedding (multi-segment)', async () => {
    const { parseDocumentSegments } = jest.requireMock(
      '../parsers/parser.factory',
    );
    (parseDocumentSegments as jest.Mock).mockReturnValueOnce([
      { text: 'seg-a', metadata: { section: 'A' } },
      { text: 'seg-b', metadata: { section: 'B' } },
    ]);
    // One chunk per segment, echoing the segment text so we can assert that
    // both segments were chunked and forwarded to embed in order.
    chunkTextMock.mockImplementation((text) => [
      { content: String(text), index: 0, tokenCount: 1, metadata: {} },
    ]);

    mockDocRepo.findOne.mockResolvedValue({
      id: 'd1',
      knowledgeBaseId: 'kb-1',
      fileUrl: 's3://x',
      fileType: 'md',
    });
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      embeddingDimension: 3,
      chunkSize: 1000,
      chunkOverlap: 200,
    });
    mockLlm.embed.mockResolvedValue([
      [0.1, 0.2, 0.3],
      [0.4, 0.5, 0.6],
    ]);

    await service.processDocument('d1');

    // Both segments produced a chunk and were embedded together (single batch).
    // embed is called as embed(config, texts) — assert the texts argument.
    expect(mockLlm.embed).toHaveBeenCalledTimes(1);
    const embedCall = mockLlm.embed.mock.calls[0] as unknown[];
    const texts = embedCall.find((a) => Array.isArray(a));
    expect(texts).toEqual(['seg-a', 'seg-b']);
    // Final chunkCount reflects chunks from all segments.
    const completed = mockDocRepo.update.mock.calls.find(
      (c) => (c[1] as { chunkCount?: number }).chunkCount === 2,
    );
    expect(completed).toBeDefined();
  });

  it('does not overwrite embedding_dimension when KB already has one', async () => {
    mockDocRepo.findOne.mockResolvedValue({
      id: 'd1',
      knowledgeBaseId: 'kb-1',
      fileUrl: 's3://x',
      fileType: 'txt',
    });
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      embeddingDimension: 3,
      chunkSize: 1000,
      chunkOverlap: 200,
    });
    mockLlm.embed.mockResolvedValue([
      [0.1, 0.2, 0.3],
      [0.4, 0.5, 0.6],
    ]);

    await service.processDocument('d1');

    expect(findUpdateDimCall(mockDataSource.query)).toBeUndefined();
  });

  it('marks document as error when embedding dimension does not match KB', async () => {
    mockDocRepo.findOne.mockResolvedValue({
      id: 'd1',
      knowledgeBaseId: 'kb-1',
      fileUrl: 's3://x',
      fileType: 'txt',
    });
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      embeddingDimension: 3072,
      chunkSize: 1000,
      chunkOverlap: 200,
    });
    mockLlm.embed.mockResolvedValue([
      [0.1, 0.2, 0.3],
      [0.4, 0.5, 0.6],
    ]);

    await service.processDocument('d1');

    // dimension mismatch 는 비재시도성 오류 → retryWithBackoff 가 1회 시도 후 즉시 throw → 'failed'
    expect(mockDocRepo.update).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({
        embeddingStatus: 'failed',
        embeddingErrorMessage:
          'The embedding size does not match this knowledge base. Re-embed the whole knowledge base.',
      }),
    );
  });

  it('marks document as failed when embedding vector is empty (non-retryable)', async () => {
    mockDocRepo.findOne.mockResolvedValue({
      id: 'd1',
      knowledgeBaseId: 'kb-1',
      fileUrl: 's3://x',
      fileType: 'txt',
    });
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      embeddingDimension: null,
      chunkSize: 1000,
      chunkOverlap: 200,
    });
    mockLlm.embed.mockResolvedValue([[], []]);

    await service.processDocument('d1');

    expect(mockDocRepo.update).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({
        embeddingStatus: 'failed',
        embeddingErrorMessage:
          'The embedding model returned an empty vector. Check the model settings.',
      }),
    );
  });

  it('checks dimension consistency across multiple batches (>20 chunks)', async () => {
    // 21 chunks -> 2 batches of 20 + 1 (batchSize=20 in EmbeddingService)
    chunkTextMock.mockReturnValue(
      Array.from({ length: 21 }, (_, i) => ({
        content: `chunk-${i}`,
        index: i,
        tokenCount: 1,
      })),
    );
    mockDocRepo.findOne.mockResolvedValue({
      id: 'd1',
      knowledgeBaseId: 'kb-1',
      fileUrl: 's3://x',
      fileType: 'txt',
    });
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      embeddingDimension: null,
      chunkSize: 1000,
      chunkOverlap: 200,
    });
    // First batch: dim 3, second batch: dim 4 (mismatch)
    mockLlm.embed
      .mockResolvedValueOnce(Array.from({ length: 20 }, () => [0.1, 0.2, 0.3]))
      .mockResolvedValueOnce([[0.4, 0.5, 0.6, 0.7]]);

    await service.processDocument('d1');

    expect(mockDocRepo.update).toHaveBeenCalledWith(
      'd1',
      expect.objectContaining({
        embeddingStatus: 'failed',
        embeddingErrorMessage:
          'The embedding size does not match this knowledge base. Re-embed the whole knowledge base.',
      }),
    );
  });

  describe('PDF 문서', () => {
    function setupPdf() {
      mockDocRepo.findOne.mockResolvedValue({
        id: 'd1',
        knowledgeBaseId: 'kb-1',
        fileUrl: 's3://x',
        fileType: 'pdf',
      });
      mockKbRepo.findOne.mockResolvedValue({
        id: 'kb-1',
        workspaceId: 'ws-1',
        embeddingDimension: 3,
        chunkSize: 1000,
        chunkOverlap: 200,
      });
    }

    it('한도가 있는 워커로 읽고 쪽 번호를 청크에 넘긴다', async () => {
      setupPdf();
      const file = Buffer.from('pdf bytes');
      mockS3.download.mockResolvedValue(file);
      mockPdfReader.read.mockResolvedValue([
        { text: 'one', metadata: { page: 1 } },
        { text: 'three', metadata: { page: 3 } },
      ]);
      chunkTextMock.mockImplementation((text, _options, metadata) => [
        { content: String(text), index: 0, tokenCount: 1, metadata },
      ]);
      mockLlm.embed.mockResolvedValue([
        [0.1, 0.2, 0.3],
        [0.4, 0.5, 0.6],
      ]);

      await service.processDocument('d1');

      expect(mockPdfReader.read).toHaveBeenCalledWith(file);
      const insert = mockDataSource.query.mock.calls.find((c) =>
        String(c[0]).includes('INSERT INTO document_chunk'),
      );
      const params = insert?.[1] as unknown[];
      expect([params[2], params[6]]).toEqual(['one', '{"page":1}']);
      expect([params[9], params[13]]).toEqual(['three', '{"page":3}']);
    });

    it.each([
      [
        'password',
        'This PDF is password-protected. Remove the password and upload it again.',
      ],
      ['corrupt', 'This PDF could not be read. The file may be damaged.'],
      [
        'too_many_pages',
        'This PDF has more than 2,000 pages. Split it into smaller files and upload them again.',
      ],
      [
        'timeout',
        'This PDF took too long to read. Split it into smaller files and upload them again.',
      ],
      [
        'memory',
        'This PDF needs too much memory to read. Split it into smaller files and upload them again.',
      ],
    ] as const)(
      '읽지 못하면(%s) 재시도하지 않고 까닭을 저장한다',
      async (reason, message) => {
        setupPdf();
        mockPdfReader.read.mockRejectedValue(
          new DocumentError(reason, `timed out: ${reason}`),
        );

        await service.processDocument('d1');

        expect(mockPdfReader.read).toHaveBeenCalledTimes(1);
        expect(mockDocRepo.increment).toHaveBeenCalledTimes(1);
        expect(mockDocRepo.update).toHaveBeenLastCalledWith(
          'd1',
          expect.objectContaining({
            embeddingStatus: 'failed',
            embeddingErrorMessage: message,
          }),
        );
        const events = mockWs.emitKbEvent.mock.calls;
        expect(events.map((c) => c[1])).not.toContain(
          'document:embedding_retry',
        );
        expect(events).toContainEqual([
          'd1',
          'document:embedding_failed',
          { error: message },
        ]);
      },
    );
  });

  it.each([
    [
      '파일 저장소의 403 은 모델 설정 문제로 알리지 않는다',
      () => mockS3.download.mockRejectedValue(new Error('403 Forbidden')),
      'Document processing failed. Try again later or check the model settings.',
    ],
    [
      '연결 테스트용 문구는 저장하지 않는다',
      () => mockLlm.embed.mockRejectedValue(new Error('unexpected payload')),
      'Document processing failed. Try again later or check the model settings.',
    ],
    [
      '모델 설정을 찾지 못한 에러는 LLM 서비스의 문구로 알린다',
      () =>
        mockModelConfig.resolveEmbedding.mockRejectedValue(
          new Error('Model config not found'),
        ),
      'Model or endpoint not found. Please check your configuration.',
    ],
  ])('%s', async (_name, fail, message) => {
    mockDocRepo.findOne.mockResolvedValue({
      id: 'd1',
      knowledgeBaseId: 'kb-1',
      fileUrl: 's3://x',
      fileType: 'txt',
    });
    mockKbRepo.findOne.mockResolvedValue({
      id: 'kb-1',
      workspaceId: 'ws-1',
      embeddingDimension: null,
      chunkSize: 1000,
      chunkOverlap: 200,
    });
    fail();

    await service.processDocument('d1');

    expect(mockDocRepo.update).toHaveBeenLastCalledWith(
      'd1',
      expect.objectContaining({
        embeddingStatus: 'failed',
        embeddingErrorMessage: message,
      }),
    );
  });

  describe('retry & failure', () => {
    let randomSpy: jest.SpyInstance;
    beforeEach(() => {
      jest.useFakeTimers();
      // jitter 비활성: 백오프 시간 결정론적으로 1s / 4s / 16s 가 되도록 Math.random=0 고정.
      randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0);
    });
    afterEach(() => {
      randomSpy.mockRestore();
      jest.useRealTimers();
    });

    function setupHappyKb() {
      mockDocRepo.findOne.mockResolvedValue({
        id: 'd1',
        knowledgeBaseId: 'kb-1',
        fileUrl: 's3://x',
        fileType: 'txt',
      });
      mockKbRepo.findOne.mockResolvedValue({
        id: 'kb-1',
        workspaceId: 'ws-1',
        embeddingDimension: null,
        chunkSize: 1000,
        chunkOverlap: 200,
      });
    }

    it('프로바이더가 더 긴 대기 시간을 알리면 그만큼 기다렸다가 다시 부른다', async () => {
      setupHappyKb();
      mockLlm.embed
        .mockRejectedValueOnce(
          Object.assign(new Error('429 Too Many Requests'), {
            headers: new Headers({ 'retry-after': '20' }),
          }),
        )
        .mockResolvedValueOnce([
          [0.1, 0.2, 0.3],
          [0.4, 0.5, 0.6],
        ]);

      const promise = service.processDocument('d1');
      await jest.advanceTimersByTimeAsync(19_999);
      expect(mockLlm.embed).toHaveBeenCalledTimes(1);
      await jest.advanceTimersByTimeAsync(1);
      await promise;

      expect(mockLlm.embed).toHaveBeenCalledTimes(2);
    });

    it('첫 시도 timeout 후 2차에서 성공 → completed + retry_count 리셋', async () => {
      setupHappyKb();
      mockLlm.embed
        .mockRejectedValueOnce(new Error('Request timed out after 60000ms'))
        .mockResolvedValueOnce([
          [0.1, 0.2, 0.3],
          [0.4, 0.5, 0.6],
        ]);

      const promise = service.processDocument('d1');
      // 백오프 1s 대기
      await jest.advanceTimersByTimeAsync(1000);
      await promise;

      expect(mockDocRepo.increment).toHaveBeenCalledWith(
        { id: 'd1' },
        'embeddingRetryCount',
        1,
      );
      // 마지막 update 는 completed 로 retry_count 리셋
      const completedCalls = mockDocRepo.update.mock.calls.filter(
        (c) => c[1]?.embeddingStatus === 'completed',
      );
      expect(completedCalls.length).toBeGreaterThan(0);
      expect(completedCalls[completedCalls.length - 1][1]).toEqual(
        expect.objectContaining({
          embeddingStatus: 'completed',
          embeddingRetryCount: 0,
          embeddingErrorMessage: null,
        }),
      );
      // retry 이벤트 emit 검증
      const retryEvents = mockWs.emitKbEvent.mock.calls.filter(
        (c) => c[1] === 'document:embedding_retry',
      );
      expect(retryEvents.length).toBe(1);
    });

    it('앞선 처리의 횟수와 문구는 처음 시도할 때만 비운다', async () => {
      setupHappyKb();
      mockLlm.embed
        .mockRejectedValueOnce(new Error('Request timed out after 60000ms'))
        .mockResolvedValueOnce([
          [0.1, 0.2, 0.3],
          [0.4, 0.5, 0.6],
        ]);

      const promise = service.processDocument('d1');
      await jest.advanceTimersByTimeAsync(1000);
      await promise;

      const [first, second] = mockDocRepo.update.mock.calls
        .map((c) => c[1] as Record<string, unknown>)
        .filter((values) => values.embeddingStatus === 'processing');
      expect(first).toMatchObject({
        embeddingRetryCount: 0,
        embeddingErrorMessage: null,
      });
      expect(second).not.toHaveProperty('embeddingRetryCount');
      expect(second).not.toHaveProperty('embeddingErrorMessage');
    });

    it('timeout 3회 연속 → failed + document:embedding_failed 이벤트', async () => {
      setupHappyKb();
      const err = new Error('Request timed out after 60000ms');
      mockLlm.embed.mockRejectedValue(err);

      const promise = service.processDocument('d1');
      // 1s + 4s + 16s 백오프 처리
      await jest.advanceTimersByTimeAsync(1000);
      await jest.advanceTimersByTimeAsync(4000);
      await jest.advanceTimersByTimeAsync(16000);
      await promise;

      const failedCalls = mockDocRepo.update.mock.calls.filter(
        (c) => c[1]?.embeddingStatus === 'failed',
      );
      expect(failedCalls.length).toBe(1);
      expect(failedCalls[0][1]).toEqual(
        expect.objectContaining({
          embeddingStatus: 'failed',
          embeddingErrorMessage:
            'Connection timed out. Please check your network or endpoint URL.',
        }),
      );
      const failedEvents = mockWs.emitKbEvent.mock.calls.filter(
        (c) => c[1] === 'document:embedding_failed',
      );
      expect(failedEvents.length).toBe(1);
      // 4회 시도 동안 increment 4회 (initial fail + 3 retries 모두 onAttempt)
      expect(mockDocRepo.increment).toHaveBeenCalledTimes(4);
    });
  });

  describe('1급 embedding config 경로 (W12)', () => {
    it('KB 에 embeddingModelConfigId 가 있으면 resolveEmbedding 이 반환한 config 의 model 로 llm.embed 를 호출한다', async () => {
      // KB fixture: embeddingModelConfigId='emb-cfg-1' 만 설정 (legacy embeddingModel 컬럼 은퇴).
      mockDocRepo.findOne.mockResolvedValue({
        id: 'd1',
        knowledgeBaseId: 'kb-emb',
        fileUrl: 's3://x',
        fileType: 'txt',
      });
      mockKbRepo.findOne.mockResolvedValue({
        id: 'kb-emb',
        workspaceId: 'ws-1',
        embeddingModelConfigId: 'emb-cfg-1',
        embeddingDimension: 3,
        chunkSize: 1000,
        chunkOverlap: 200,
      });
      // resolveEmbedding 은 1급 config('emb-cfg-1') 의 defaultModel 인 'cfg-model' 을 반환
      // (MODEL_BY_CONFIG 매핑 — embeddingModelConfigId 가 model 출처임을 검증).
      mockLlm.embed.mockResolvedValue([
        [0.1, 0.2, 0.3],
        [0.4, 0.5, 0.6],
      ]);

      await service.processDocument('d1');

      // resolveEmbedding 은 KB 의 embeddingModelConfigId 로 호출돼야 한다.
      expect(mockModelConfig.resolveEmbedding).toHaveBeenCalledWith(
        expect.objectContaining({
          embeddingModelConfigId: 'emb-cfg-1',
          workspaceId: 'ws-1',
        }),
      );
      // llm.embed 는 config 의 defaultModel('cfg-model') 로 호출돼야 한다.
      expect(mockLlm.embed).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'emb-cfg-1' }),
        expect.any(Array),
        'cfg-model',
        expect.any(Object),
        'document',
      );
    });
  });
});
