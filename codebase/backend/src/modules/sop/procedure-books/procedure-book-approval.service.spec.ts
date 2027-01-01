import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { LlmService } from '../../llm/llm.service';
import type { ModelConfig } from '../../model-config/entities/model-config.entity';
import { ModelConfigService } from '../../model-config/model-config.service';
import {
  compileProcedureBook,
  createEmptyProcedureBookDefinition,
  normalizeProcedureBookDefinition,
  PROCEDURE_BOOK_CHECK_FAILED,
  PROCEDURE_BOOK_DEFINITION_INVALID,
  PROCEDURE_BOOK_EMBEDDING_FAILED,
  PROCEDURE_BOOK_REVISION_CONFLICT,
  type ProcedureBookDefinition,
  type ProcedureBookDefinitionInput,
} from '../book';
import { MAX_DEFINITION_ERRORS } from '../book/procedure-book-error-limits';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import { ProcedureBookApprovalService } from './procedure-book-approval.service';
import { ProcedureBookChecker } from './procedure-book-checker';
import { ProcedureBookVersionsService } from './procedure-book-versions.service';

const WS = '00000000-0000-4000-8000-000000000001';
const BOOK = '00000000-0000-4000-8000-0000000000b1';
const USER = '00000000-0000-4000-8000-0000000000a1';
const CONFIG_A = '00000000-0000-4000-8000-0000000000c1';
const CONFIG_B = '00000000-0000-4000-8000-0000000000c2';
const NOW = new Date('2026-12-05T00:00:00.000Z');

function normalize(
  input: ProcedureBookDefinitionInput,
): ProcedureBookDefinition {
  const result = normalizeProcedureBookDefinition(input);
  if (!result.ok) {
    throw new Error(`invalid fixture: ${JSON.stringify(result.errors)}`);
  }
  return result.definition;
}

/** 승인 검증 오류가 없고 경고가 하나 있는 정의. 개념 둘 · 진입 절차 하나 · 안내 문서 하나를 임베딩한다. */
const VALID = normalize({
  formatVersion: 1,
  ontology: {
    classes: [{ id: 'Topic', label: '주제', anchorable: true }],
    instances: [
      {
        id: 'refund',
        classId: 'Topic',
        label: '환불',
        description: '환불 요청',
      },
      { id: 'delivery', classId: 'Topic', label: '배송' },
    ],
  },
  procedures: [
    {
      id: 'refund_start',
      label: '환불 접수',
      entry: true,
      semanticCondition: '고객이 환불을 원한다',
      terminal: true,
    },
  ],
  guides: [{ id: 'refund_policy', title: '환불 정책', body: '7일 이내' }],
});

const EXPECTED_TEXTS = [
  '환불\n환불 요청',
  '배송',
  '환불 접수 고객이 환불을 원한다',
  '환불 정책\n\n7일 이내',
];

/** 안내 문서 ID 가 겹쳐 승인 검증 오류(duplicate-id)가 나는 정의 */
const INVALID = normalize({
  formatVersion: 1,
  guides: [
    { id: 'g.a', title: 'A', body: 'a' },
    { id: 'g.a', title: 'B', body: 'b' },
  ],
});

function makeBook(over: Partial<ProcedureBook> = {}): ProcedureBook {
  return {
    id: BOOK,
    workspaceId: WS,
    name: 'CS 절차',
    description: null,
    draft: VALID,
    draftRevision: 5,
    templateKey: null,
    sharedTemplateId: null,
    sharedTemplateName: null,
    sharedTemplatePublishVersion: null,
    createdBy: USER,
    updatedBy: USER,
    createdAt: NOW,
    updatedAt: NOW,
    ...over,
  };
}

function makeConfig(id: string, defaultModel: string): ModelConfig {
  return { id, defaultModel, workspaceId: WS } as ModelConfig;
}

type LatestRef = Pick<
  ProcedureBookVersion,
  'version' | 'sourceRevision' | 'embeddingConfigId' | 'embeddingModel'
>;

function ref(over: Partial<LatestRef> = {}): LatestRef {
  return {
    version: 2,
    sourceRevision: 5,
    embeddingConfigId: CONFIG_A,
    embeddingModel: 'embed-1',
    ...over,
  };
}

/** 체인 끝(`terminal`)만 값을 돌려주고 나머지 호출은 자기 자신을 돌려주는 쿼리 빌더 대역. 호출 기록은 `calls` 에 남는다. */
function queryBuilderMock(terminal: Record<string, unknown>) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const qb: Record<string, unknown> = new Proxy(
    {},
    {
      get(_target, prop: string) {
        if (prop === 'calls') return calls;
        if (prop === 'then') return undefined;
        return (...args: unknown[]) => {
          calls.push({ method: prop, args });
          if (prop in terminal) return Promise.resolve(terminal[prop]);
          return qb;
        };
      },
    },
  );
  return qb as Record<string, unknown> & {
    calls: Array<{ method: string; args: unknown[] }>;
  };
}

function exceptionBody(error: unknown): Record<string, unknown> {
  if (error instanceof HttpException) {
    return error.getResponse() as Record<string, unknown>;
  }
  throw error;
}

/** 단위 벡터 n 개. 대상마다 값이 달라 짝이 어긋나면 드러난다. */
function vectors(count: number): number[][] {
  return Array.from({ length: count }, (_, i) => [i + 1, 0.5]);
}

describe('ProcedureBookApprovalService', () => {
  let service: ProcedureBookApprovalService;
  let bookRepo: { findOne: jest.Mock };
  /** 트랜잭션 밖(2단계)에서 최신 승인 버전을 읽는다 */
  let versionRepo: { findOne: jest.Mock };
  /** 트랜잭션 안(6단계)의 승인 버전 저장소 */
  let txVersionRepo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
  };
  let lockedBookQb: ReturnType<typeof queryBuilderMock>;
  let dataSource: { transaction: jest.Mock };
  let modelConfigService: {
    findDefault: jest.Mock;
    resolveEmbedding: jest.Mock;
  };
  let llmService: { embed: jest.Mock };
  let versionsService: { findOne: jest.Mock };

  beforeEach(async () => {
    bookRepo = { findOne: jest.fn(async () => makeBook()) };
    versionRepo = { findOne: jest.fn(async () => null) };
    txVersionRepo = {
      findOne: jest.fn(async () => null),
      create: jest.fn((partial: Partial<ProcedureBookVersion>) => ({
        ...partial,
      })),
      save: jest.fn(async (entity: Partial<ProcedureBookVersion>) => entity),
      update: jest.fn(),
    };
    lockedBookQb = queryBuilderMock({
      getOne: { id: BOOK, draftRevision: 5 },
    });
    const manager = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity === ProcedureBook) {
          return { createQueryBuilder: () => lockedBookQb };
        }
        if (entity === ProcedureBookVersion) return txVersionRepo;
        throw new Error('unexpected repository');
      }),
    };
    dataSource = {
      transaction: jest.fn(
        async (work: (m: typeof manager) => Promise<unknown>) => work(manager),
      ),
    };
    modelConfigService = {
      findDefault: jest.fn(async () => makeConfig(CONFIG_A, 'embed-1')),
      resolveEmbedding: jest.fn(),
    };
    llmService = {
      embed: jest.fn(async (_config: unknown, texts: string[]) =>
        vectors(texts.length),
      ),
    };
    versionsService = {
      findOne: jest.fn(async (_book: string, _ws: string, version: number) => ({
        version,
      })),
    };

    const module = await Test.createTestingModule({
      providers: [
        ProcedureBookApprovalService,
        ProcedureBookChecker,
        { provide: getRepositoryToken(ProcedureBook), useValue: bookRepo },
        {
          provide: getRepositoryToken(ProcedureBookVersion),
          useValue: versionRepo,
        },
        { provide: ProcedureBookVersionsService, useValue: versionsService },
        { provide: ModelConfigService, useValue: modelConfigService },
        { provide: LlmService, useValue: llmService },
        { provide: getDataSourceToken(), useValue: dataSource },
      ],
    }).compile();
    service = module.get(ProcedureBookApprovalService);
  });

  it('픽스처: VALID 는 오류 없이 경고만 있고 INVALID 는 오류가 있다', () => {
    const checker = new ProcedureBookChecker();
    const valid = checker.check(VALID);
    expect(valid.ok).toBe(true);
    expect(valid.warningCount).toBeGreaterThan(0);
    expect(checker.check(INVALID).ok).toBe(false);
  });

  describe('check (CLE-SOP-BOOK-UI 「API」 검증 요청)', () => {
    it('정의를 주지 않으면 지금 초안을 검증한다', async () => {
      bookRepo.findOne.mockResolvedValue(makeBook({ draft: INVALID }));

      const result = await service.check(BOOK, WS, {});

      expect(result.ok).toBe(false);
      expect(result.issues).toContainEqual(
        expect.objectContaining({ code: 'duplicate-id', target: 'g.a' }),
      );
    });

    it('정의를 주면 그 정의를 검증하고 초안은 읽지 않는다', async () => {
      bookRepo.findOne.mockResolvedValue({ id: BOOK });

      const result = await service.check(BOOK, WS, {
        definition: INVALID as unknown as Record<string, unknown>,
      });

      expect(result.ok).toBe(false);
      expect(bookRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ select: { id: true } }),
      );
    });

    it('준 정의의 구조가 틀리면 400 PROCEDURE_BOOK_DEFINITION_INVALID', async () => {
      bookRepo.findOne.mockResolvedValue({ id: BOOK });

      const error = await service
        .check(BOOK, WS, { definition: { formatVersion: 99 } })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(BadRequestException);
      expect(exceptionBody(error).code).toBe(PROCEDURE_BOOK_DEFINITION_INVALID);
    });

    it('다른 워크스페이스의 절차집이면 404 이고 정의를 검증하지 않는다', async () => {
      bookRepo.findOne.mockResolvedValue(null);

      await expect(
        service.check(BOOK, WS, { definition: { formatVersion: 99 } }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('검증은 모델을 부르지 않고 아무것도 저장하지 않는다(REQ-SOPBOOK-012)', async () => {
      await service.check(BOOK, WS, {});

      expect(llmService.embed).not.toHaveBeenCalled();
      expect(modelConfigService.findDefault).not.toHaveBeenCalled();
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });
  });

  describe('approve (CLE-SOP-BOOK 「승인」)', () => {
    it('검증 · 컴파일 · 임베딩 뒤 다음 번호의 승인 버전을 저장하고 201 로 돌려준다', async () => {
      versionRepo.findOne.mockResolvedValue(ref({ sourceRevision: 4 }));
      txVersionRepo.findOne.mockResolvedValue(ref({ sourceRevision: 4 }));

      const result = await service.approve(BOOK, WS, USER, {
        expectedRevision: 5,
        note: '환불 기한 추가',
      });

      expect(llmService.embed).toHaveBeenCalledTimes(1);
      const [config, texts, model, opts, inputType] =
        llmService.embed.mock.calls[0];
      expect((config as ModelConfig).id).toBe(CONFIG_A);
      expect(texts).toEqual(EXPECTED_TEXTS);
      expect(model).toBe('embed-1');
      expect(opts).toEqual({ timeoutMs: 60_000 });
      expect(inputType).toBe('document');

      expect(txVersionRepo.save).toHaveBeenCalledTimes(1);
      const row = txVersionRepo.save.mock.calls[0][0] as ProcedureBookVersion;
      const check = new ProcedureBookChecker().check(VALID);
      expect(row).toEqual({
        procedureBookId: BOOK,
        version: 3,
        definition: VALID,
        compiled: compileProcedureBook(VALID),
        services: [],
        warnings: check.issues.filter((i) => i.severity === 'warning'),
        warningCount: check.warningCount,
        embeddingConfigId: CONFIG_A,
        embeddingModel: 'embed-1',
        conceptEmbeddings: { refund: [1, 0.5], delivery: [2, 0.5] },
        procedureEmbeddings: { refund_start: [3, 0.5] },
        guideEmbeddings: { refund_policy: [4, 0.5] },
        sourceRevision: 5,
        note: '환불 기한 추가',
        approvedBy: USER,
      });
      expect(row.warnings.length).toBeGreaterThan(0);
      expect(result).toEqual({ created: true, version: { version: 3 } });
      expect(versionsService.findOne).toHaveBeenCalledWith(BOOK, WS, 3);
    });

    it('경고가 한도보다 많으면 한도까지만 저장하고 전체 경고 수를 따로 남긴다', async () => {
      const count = MAX_DEFINITION_ERRORS + 30;
      const draft = normalize({
        formatVersion: 1,
        procedures: [
          { id: 'start', label: '시작', entry: true },
          ...Array.from({ length: count }, (_, i) => ({
            id: `w${i}`,
            label: '들어오는 연결이 없는 절차',
          })),
        ],
      });
      bookRepo.findOne.mockResolvedValue(makeBook({ draft }));

      await service.approve(BOOK, WS, USER, { expectedRevision: 5 });

      const row = txVersionRepo.save.mock.calls[0][0] as ProcedureBookVersion;
      expect(row.warningCount).toBe(count);
      expect(row.warnings.map((issue) => issue.target)).toEqual(
        Array.from({ length: MAX_DEFINITION_ERRORS }, (_, i) => `w${i}`),
      );
    });

    it('승인 버전이 없으면 1번으로 저장하고 메모가 없으면 null 이다', async () => {
      await service.approve(BOOK, WS, USER, { expectedRevision: 5 });

      const row = txVersionRepo.save.mock.calls[0][0] as ProcedureBookVersion;
      expect(row.version).toBe(1);
      expect(row.note).toBeNull();
    });

    it('행을 잠근 뒤 revision 과 최신 버전을 다시 읽는다', async () => {
      await service.approve(BOOK, WS, USER, { expectedRevision: 5 });

      const methods = lockedBookQb.calls.map((c) => c.method);
      expect(methods).toContain('setLock');
      expect(
        lockedBookQb.calls.find((c) => c.method === 'setLock')?.args,
      ).toEqual(['pessimistic_write']);
      expect(lockedBookQb.calls).toContainEqual({
        method: 'andWhere',
        args: ['pb.workspace_id = :workspaceId', { workspaceId: WS }],
      });
      expect(txVersionRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { procedureBookId: BOOK },
          order: { version: 'DESC' },
        }),
      );
    });

    it('승인 버전은 INSERT 만 한다. 있는 행을 고치지 않는다(REQ-SOPBOOK-016)', async () => {
      versionRepo.findOne.mockResolvedValue(ref({ sourceRevision: 4 }));
      txVersionRepo.findOne.mockResolvedValue(ref({ sourceRevision: 4 }));

      await service.approve(BOOK, WS, USER, { expectedRevision: 5 });

      const row = txVersionRepo.save.mock.calls[0][0] as Record<
        string,
        unknown
      >;
      expect(row).not.toHaveProperty('id');
      expect(txVersionRepo.update).not.toHaveBeenCalled();
    });

    it('임베딩 대상이 없으면 모델을 부르지 않고 빈 표를 저장한다', async () => {
      const empty = createEmptyProcedureBookDefinition();
      bookRepo.findOne.mockResolvedValue(makeBook({ draft: empty }));
      expect(new ProcedureBookChecker().check(empty).ok).toBe(true);

      await service.approve(BOOK, WS, USER, { expectedRevision: 5 });

      expect(llmService.embed).not.toHaveBeenCalled();
      expect(txVersionRepo.save.mock.calls[0][0]).toMatchObject({
        conceptEmbeddings: {},
        procedureEmbeddings: {},
        guideEmbeddings: {},
        embeddingConfigId: CONFIG_A,
        embeddingModel: 'embed-1',
      });
    });

    it('expectedRevision 이 다르면 409 와 지금 revision 이고 아무것도 부르지 않는다', async () => {
      const error = await service
        .approve(BOOK, WS, USER, { expectedRevision: 4 })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ConflictException);
      expect(exceptionBody(error)).toMatchObject({
        code: PROCEDURE_BOOK_REVISION_CONFLICT,
        details: { currentRevision: 5 },
      });
      expect(llmService.embed).not.toHaveBeenCalled();
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('절차집이 없으면 404', async () => {
      bookRepo.findOne.mockResolvedValue(null);

      await expect(
        service.approve(BOOK, WS, USER, { expectedRevision: 5 }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    describe('같은 revision 을 다시 승인', () => {
      it('최신 버전이 같은 revision · 같은 설정 · 같은 모델이면 그 버전을 돌려주고(200) 임베딩 · 저장을 하지 않는다', async () => {
        versionRepo.findOne.mockResolvedValue(ref());

        const result = await service.approve(BOOK, WS, USER, {
          expectedRevision: 5,
        });

        expect(result).toEqual({ created: false, version: { version: 2 } });
        expect(llmService.embed).not.toHaveBeenCalled();
        expect(dataSource.transaction).not.toHaveBeenCalled();
      });

      it('검증 오류가 있는 초안이어도 이미 승인한 revision 이면 그 버전을 돌려준다(단계 2 가 3 보다 앞)', async () => {
        bookRepo.findOne.mockResolvedValue(makeBook({ draft: INVALID }));
        versionRepo.findOne.mockResolvedValue(ref());

        const result = await service.approve(BOOK, WS, USER, {
          expectedRevision: 5,
        });

        expect(result.created).toBe(false);
      });

      it.each([
        ['임베딩 설정이 바뀜', makeConfig(CONFIG_B, 'embed-1')],
        ['같은 설정의 모델이 바뀜', makeConfig(CONFIG_A, 'embed-2')],
      ])('%s 이면 새 버전을 만든다', async (_label, current) => {
        modelConfigService.findDefault.mockResolvedValue(current);
        versionRepo.findOne.mockResolvedValue(ref());
        txVersionRepo.findOne.mockResolvedValue(ref());

        const result = await service.approve(BOOK, WS, USER, {
          expectedRevision: 5,
        });

        expect(result.created).toBe(true);
        expect(txVersionRepo.save.mock.calls[0][0]).toMatchObject({
          version: 3,
          embeddingConfigId: current.id,
          embeddingModel: current.defaultModel,
          sourceRevision: 5,
        });
        expect(llmService.embed.mock.calls[0][0]).toBe(current);
        expect(llmService.embed.mock.calls[0][2]).toBe(current.defaultModel);
      });

      it('최신 버전만 비교한다: 옛 버전이 같아도 최신이 다른 설정이면 새 버전을 만든다', async () => {
        // v2(rev5, A) 뒤에 v3(rev5, B) 를 승인했고 기본 설정이 A 로 돌아왔다. 최신 v3 가 B 라 새 v4 를 만든다.
        const latest = ref({ version: 3, embeddingConfigId: CONFIG_B });
        versionRepo.findOne.mockResolvedValue(latest);
        txVersionRepo.findOne.mockResolvedValue(latest);

        const result = await service.approve(BOOK, WS, USER, {
          expectedRevision: 5,
        });

        expect(result).toEqual({ created: true, version: { version: 4 } });
      });

      it('잠근 뒤 다른 요청이 같은 버전을 먼저 저장했으면 저장하지 않고 그 버전을 돌려준다', async () => {
        versionRepo.findOne.mockResolvedValue(null);
        txVersionRepo.findOne.mockResolvedValue(ref({ version: 1 }));

        const result = await service.approve(BOOK, WS, USER, {
          expectedRevision: 5,
        });

        expect(result).toEqual({ created: false, version: { version: 1 } });
        expect(txVersionRepo.save).not.toHaveBeenCalled();
      });
    });

    it('승인 검증에 오류가 있으면 422 PROCEDURE_BOOK_CHECK_FAILED 와 검증 결과이고 임베딩하지 않는다', async () => {
      bookRepo.findOne.mockResolvedValue(makeBook({ draft: INVALID }));

      const error = await service
        .approve(BOOK, WS, USER, { expectedRevision: 5 })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(UnprocessableEntityException);
      const body = exceptionBody(error);
      expect(body.code).toBe(PROCEDURE_BOOK_CHECK_FAILED);
      const check = (
        body.details as { check: { ok: boolean; issues: unknown[] } }
      ).check;
      expect(check.ok).toBe(false);
      expect(check.issues).toContainEqual(
        expect.objectContaining({ code: 'duplicate-id', severity: 'error' }),
      );
      expect(modelConfigService.resolveEmbedding).not.toHaveBeenCalled();
      expect(llmService.embed).not.toHaveBeenCalled();
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('기본 임베딩 설정이 없으면 resolveEmbedding 의 404 MODEL_CONFIG_NOT_FOUND 를 그대로 내고 저장하지 않는다', async () => {
      modelConfigService.findDefault.mockResolvedValue(null);
      const notFound = new NotFoundException({
        code: 'MODEL_CONFIG_NOT_FOUND',
        message: 'Model config not found',
      });
      modelConfigService.resolveEmbedding.mockRejectedValue(notFound);

      const error = await service
        .approve(BOOK, WS, USER, { expectedRevision: 5 })
        .catch((err: unknown) => err);

      expect(error).toBe(notFound);
      expect(modelConfigService.resolveEmbedding).toHaveBeenCalledWith({
        workspaceId: WS,
      });
      expect(llmService.embed).not.toHaveBeenCalled();
      expect(dataSource.transaction).not.toHaveBeenCalled();
    });

    it('2단계에서 없던 기본 설정이 생겼으면 그 설정으로 임베딩한다', async () => {
      modelConfigService.findDefault.mockResolvedValue(null);
      const created = makeConfig(CONFIG_B, 'embed-9');
      modelConfigService.resolveEmbedding.mockResolvedValue({
        config: created,
        model: 'embed-9',
      });

      await service.approve(BOOK, WS, USER, { expectedRevision: 5 });

      expect(txVersionRepo.save.mock.calls[0][0]).toMatchObject({
        embeddingConfigId: CONFIG_B,
        embeddingModel: 'embed-9',
      });
    });

    describe('임베딩 실패 (REQ-SOPBOOK-037)', () => {
      it('호출이 실패하면 502 PROCEDURE_BOOK_EMBEDDING_FAILED 이고 승인 버전을 만들지 않는다', async () => {
        llmService.embed.mockRejectedValue(
          new Error('provider said: secret-ish detail'),
        );

        const error = await service
          .approve(BOOK, WS, USER, { expectedRevision: 5 })
          .catch((err: unknown) => err);

        expect(error).toBeInstanceOf(BadGatewayException);
        const body = exceptionBody(error);
        expect(body.code).toBe(PROCEDURE_BOOK_EMBEDDING_FAILED);
        expect(JSON.stringify(body)).not.toContain('secret-ish');
        expect(dataSource.transaction).not.toHaveBeenCalled();
        expect(txVersionRepo.save).not.toHaveBeenCalled();
      });

      it.each([
        ['개수가 모자람', () => vectors(3)],
        ['차원이 다름', () => [[1, 2], [1, 2], [1], [1, 2]]],
        ['NaN', () => [[1], [1], [Number.NaN], [1]]],
      ])(
        '돌아온 벡터가 %s 이면 502 이고 저장하지 않는다',
        async (_label, make) => {
          llmService.embed.mockResolvedValue(make());

          const error = await service
            .approve(BOOK, WS, USER, { expectedRevision: 5 })
            .catch((err: unknown) => err);

          expect(error).toBeInstanceOf(BadGatewayException);
          expect(dataSource.transaction).not.toHaveBeenCalled();
        },
      );
    });

    it('임베딩하는 동안 초안이 바뀌었으면(잠근 뒤 revision 이 다름) 409 이고 저장하지 않는다', async () => {
      lockedBookQb = queryBuilderMock({
        getOne: { id: BOOK, draftRevision: 6 },
      });

      const error = await service
        .approve(BOOK, WS, USER, { expectedRevision: 5 })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ConflictException);
      expect(exceptionBody(error)).toMatchObject({
        details: { currentRevision: 6 },
      });
      expect(txVersionRepo.save).not.toHaveBeenCalled();
    });

    it('임베딩하는 동안 절차집이 지워졌으면 404 이고 저장하지 않는다', async () => {
      lockedBookQb = queryBuilderMock({ getOne: null });

      await expect(
        service.approve(BOOK, WS, USER, { expectedRevision: 5 }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(txVersionRepo.save).not.toHaveBeenCalled();
    });
  });
});
