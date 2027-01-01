import { NotFoundException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { User } from '../../users/entities/user.entity';
import {
  createEmptyProcedureBookDefinition,
  exportProcedureBookYaml,
  importProcedureBookYaml,
} from '../book';
import {
  cutText,
  MAX_DEFINITION_ERRORS,
  MAX_ERROR_PATH_LENGTH,
} from '../book/procedure-book-error-limits';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import { ProcedureBookVersionsService } from './procedure-book-versions.service';

const WS = '00000000-0000-4000-8000-000000000001';
const BOOK = '00000000-0000-4000-8000-0000000000b1';
const USER = '00000000-0000-4000-8000-0000000000a1';
const NOW = new Date('2026-12-05T00:00:00.000Z');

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

function notFoundBody(error: unknown): Record<string, unknown> {
  if (error instanceof NotFoundException) {
    return error.getResponse() as Record<string, unknown>;
  }
  throw error;
}

const versionDefinition = (() => {
  const imported = importProcedureBookYaml([
    {
      name: 'v3.yaml',
      content: [
        'formatVersion: 1',
        'guides:',
        '  - { id: g.v3, title: V3, body: v3 }',
      ].join('\n'),
    },
  ]);
  if (!imported.ok) throw new Error('fixture must import');
  return imported.definition;
})();

const versionRow = {
  id: 'ver-3',
  version: 3,
  approved_at: NOW,
  approved_by: USER,
  note: '반품 절차 추가',
  services: ['cafe24'],
  warning_count: '2',
  embedding_model: 'text-embedding-3-small',
};

describe('ProcedureBookVersionsService', () => {
  let service: ProcedureBookVersionsService;
  let bookRepo: { findOne: jest.Mock };
  let versionRepo: { createQueryBuilder: jest.Mock; findOne: jest.Mock };
  let userRepo: { find: jest.Mock };
  let listQb: ReturnType<typeof queryBuilderMock>;

  beforeEach(async () => {
    bookRepo = {
      findOne: jest.fn(async () => ({
        id: BOOK,
        name: 'CS 절차',
        draft: createEmptyProcedureBookDefinition(),
      })),
    };
    listQb = queryBuilderMock({ getRawMany: [versionRow], getCount: 21 });
    versionRepo = {
      createQueryBuilder: jest.fn(() => listQb),
      findOne: jest.fn(async () => null),
    };
    userRepo = { find: jest.fn(async () => [{ id: USER, name: '김승인' }]) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProcedureBookVersionsService,
        { provide: getRepositoryToken(ProcedureBook), useValue: bookRepo },
        {
          provide: getRepositoryToken(ProcedureBookVersion),
          useValue: versionRepo,
        },
        { provide: getRepositoryToken(User), useValue: userRepo },
      ],
    }).compile();
    service = module.get(ProcedureBookVersionsService);
  });

  describe('findAll — 승인 버전 목록', () => {
    it('항목은 버전 번호 · 승인자 · 메모 · 경고 수 · 임베딩 모델이고 페이지 메타를 싣는다', async () => {
      const result = await service.findAll(BOOK, WS, { page: 2, limit: 10 });

      expect(result.data).toEqual([
        {
          version: 3,
          versionId: 'ver-3',
          approvedAt: NOW.toISOString(),
          approvedBy: { id: USER, name: '김승인' },
          note: '반품 절차 추가',
          services: ['cafe24'],
          warningCount: 2,
          embeddingModel: 'text-embedding-3-small',
        },
      ]);
      expect(result.pagination).toEqual({
        page: 2,
        limit: 10,
        totalItems: 21,
        totalPages: 3,
      });
      expect(listQb.calls).toContainEqual({ method: 'offset', args: [10] });
      expect(listQb.calls).toContainEqual({ method: 'limit', args: [10] });
    });

    it('경고 수는 따로 저장한 값을 읽고 없으면 저장한 배열의 길이를 센다', async () => {
      await service.findAll(BOOK, WS, {});

      expect(listQb.calls).toContainEqual({
        method: 'addSelect',
        args: [
          'COALESCE(v.warning_count, jsonb_array_length(v.warnings))',
          'warning_count',
        ],
      });
    });

    it('정의 · 컴파일 결과 · 임베딩 열은 읽지 않고 이 절차집의 버전만 본다', async () => {
      await service.findAll(BOOK, WS, {});

      const selected = listQb.calls
        .filter((c) => c.method === 'select' || c.method === 'addSelect')
        .map((c) => String(c.args[0]));
      expect(selected.join(' ')).not.toMatch(/definition|compiled|_embeddings/);
      expect(listQb.calls).toContainEqual({
        method: 'where',
        args: ['v.procedure_book_id = :bookId', { bookId: BOOK }],
      });
    });

    it.each([
      ['기본 정렬은 version 내림차순이다', {}, 'DESC'],
      ['order=asc 면 오름차순이다', { order: 'asc' as const }, 'ASC'],
      [
        '허용 목록 밖 sort 도 version 으로 정렬한다',
        { sort: 'approved_at', order: 'asc' as const },
        'ASC',
      ],
    ])('%s', async (_label, query, direction) => {
      await service.findAll(BOOK, WS, query);

      expect(listQb.calls).toContainEqual({
        method: 'orderBy',
        args: ['v.version', direction],
      });
    });

    it('절차집이 현재 워크스페이스에 없으면 404 이고 버전을 조회하지 않는다 (REQ-SOPBOOK-003 · 004)', async () => {
      bookRepo.findOne.mockResolvedValue(null);

      const error = await service
        .findAll(BOOK, WS, {})
        .catch((err: unknown) => err);

      expect(notFoundBody(error).code).toBe('RESOURCE_NOT_FOUND');
      expect(bookRepo.findOne).toHaveBeenCalledWith({
        where: { id: BOOK, workspaceId: WS },
        select: { id: true },
      });
      expect(versionRepo.createQueryBuilder).not.toHaveBeenCalled();
    });
  });

  describe('findOne — 승인 버전 하나', () => {
    it('목록 항목에 정의 원본과 경고를 더한다', async () => {
      const warnings = [
        {
          severity: 'warning',
          code: 'unused-guide',
          kind: 'guide',
          target: 'g.v3',
          message: '쓰지 않는 안내 문서입니다',
        },
      ];
      versionRepo.findOne.mockResolvedValue({
        id: 'ver-3',
        version: 3,
        approvedAt: NOW,
        approvedBy: USER,
        note: null,
        services: [],
        warnings,
        warningCount: null,
        embeddingModel: 'text-embedding-3-small',
        definition: versionDefinition,
      });

      const result = await service.findOne(BOOK, WS, 3);

      expect(result).toEqual({
        version: 3,
        versionId: 'ver-3',
        approvedAt: NOW.toISOString(),
        approvedBy: { id: USER, name: '김승인' },
        note: null,
        services: [],
        warningCount: 1,
        embeddingModel: 'text-embedding-3-small',
        definition: versionDefinition,
        warnings,
      });
      const options = versionRepo.findOne.mock.calls[0][0] as {
        where: unknown;
        select: Record<string, boolean>;
      };
      expect(options.where).toEqual({ procedureBookId: BOOK, version: 3 });
      // 실행용 컴파일 결과와 임베딩 벡터는 API 로 내보내지 않는다
      expect(Object.keys(options.select)).not.toEqual(
        expect.arrayContaining(['compiled']),
      );
      expect(
        Object.keys(options.select).filter((key) => /Embeddings$/.test(key)),
      ).toEqual([]);
    });

    const warningAt = (index: number) => ({
      severity: 'warning',
      code: 'unused-guide',
      kind: 'guide',
      target: `g.${index}`,
      message: 'The guide is not used.',
    });
    const storedRow = (values: Record<string, unknown>) => ({
      id: 'ver-3',
      version: 3,
      approvedAt: NOW,
      approvedBy: USER,
      note: null,
      services: [],
      embeddingModel: 'text-embedding-3-small',
      definition: versionDefinition,
      ...values,
    });

    it('따로 저장한 전체 경고 수가 있으면 그 수를 싣는다', async () => {
      const warnings = [warningAt(0), warningAt(1)];
      versionRepo.findOne.mockResolvedValue(
        storedRow({ warnings, warningCount: 230 }),
      );

      const result = await service.findOne(BOOK, WS, 3);

      expect(result.warningCount).toBe(230);
      expect(result.warnings).toEqual(warnings);
      const { select } = versionRepo.findOne.mock.calls[0][0] as {
        select: Record<string, boolean>;
      };
      expect(select.warningCount).toBe(true);
    });

    it('한도를 두기 전에 저장한 경고는 읽을 때 한도에 맞추고 수는 저장한 배열의 길이다', async () => {
      const long = 'a'.repeat(MAX_ERROR_PATH_LENGTH + 1);
      const warnings = [
        { ...warningAt(0), target: long },
        ...Array.from({ length: MAX_DEFINITION_ERRORS }, (_, i) =>
          warningAt(i + 1),
        ),
      ];
      versionRepo.findOne.mockResolvedValue(
        storedRow({ warnings, warningCount: null }),
      );

      const result = await service.findOne(BOOK, WS, 3);

      expect(result.warningCount).toBe(MAX_DEFINITION_ERRORS + 1);
      expect(result.warnings).toEqual([
        {
          ...warningAt(0),
          target: cutText(long, MAX_ERROR_PATH_LENGTH),
          targetTruncated: true,
        },
        ...warnings.slice(1, MAX_DEFINITION_ERRORS),
      ]);
    });

    it('그 버전이 없으면 404 다', async () => {
      const error = await service
        .findOne(BOOK, WS, 9)
        .catch((err: unknown) => err);

      expect(notFoundBody(error)).toMatchObject({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Procedure book version not found',
      });
    });

    it('다른 워크스페이스의 절차집이면 버전을 찾지 않고 404 다', async () => {
      bookRepo.findOne.mockResolvedValue(null);

      const error = await service
        .findOne(BOOK, WS, 3)
        .catch((err: unknown) => err);

      expect(notFoundBody(error).code).toBe('RESOURCE_NOT_FOUND');
      expect(versionRepo.findOne).not.toHaveBeenCalled();
    });
  });

  describe('exportYaml — 내보내기', () => {
    it('draft 면 초안을 정규형 YAML 로 내고 파일 이름은 <이름>-draft.yaml 이다', async () => {
      const result = await service.exportYaml(BOOK, WS, 'draft');

      expect(result).toEqual({
        fileName: 'CS 절차-draft.yaml',
        content: exportProcedureBookYaml(createEmptyProcedureBookDefinition()),
      });
      expect(bookRepo.findOne).toHaveBeenCalledWith({
        where: { id: BOOK, workspaceId: WS },
        select: { id: true, name: true, draft: true },
      });
      expect(versionRepo.findOne).not.toHaveBeenCalled();
    });

    it('버전 번호면 그 승인 버전의 정의 원본을 내고 파일 이름은 <이름>-v<번호>.yaml 이다', async () => {
      versionRepo.findOne.mockResolvedValue({
        id: 'ver-3',
        definition: versionDefinition,
      });

      const result = await service.exportYaml(BOOK, WS, 3);

      expect(result).toEqual({
        fileName: 'CS 절차-v3.yaml',
        content: exportProcedureBookYaml(versionDefinition),
      });
      expect(bookRepo.findOne).toHaveBeenCalledWith({
        where: { id: BOOK, workspaceId: WS },
        select: { id: true, name: true, draft: false },
      });
      expect(versionRepo.findOne).toHaveBeenCalledWith({
        where: { procedureBookId: BOOK, version: 3 },
        select: { id: true, definition: true },
      });
    });

    it('그 버전이 없으면 404 다', async () => {
      const error = await service
        .exportYaml(BOOK, WS, 4)
        .catch((err: unknown) => err);

      expect(notFoundBody(error).message).toBe(
        'Procedure book version not found',
      );
    });

    it('절차집이 없으면 404 다', async () => {
      bookRepo.findOne.mockResolvedValue(null);

      const error = await service
        .exportYaml(BOOK, WS, 'draft')
        .catch((err: unknown) => err);

      expect(notFoundBody(error)).toMatchObject({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Procedure book not found',
      });
    });
  });
});
