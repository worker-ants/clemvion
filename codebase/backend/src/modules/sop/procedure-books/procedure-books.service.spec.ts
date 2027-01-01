import {
  BadRequestException,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { Node } from '../../nodes/entities/node.entity';
import { User } from '../../users/entities/user.entity';
import { ModelConfigService } from '../../model-config/model-config.service';
import {
  createEmptyProcedureBookDefinition,
  importProcedureBookYaml,
  normalizeProcedureBookDefinition,
  PROCEDURE_BOOK_DEFINITION_INVALID,
  PROCEDURE_BOOK_IMPORT_TIMEOUT,
  PROCEDURE_BOOK_IN_USE,
  PROCEDURE_BOOK_REVISION_CONFLICT,
} from '../book';
import { PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN } from '../book/procedure-book-errors';
import { findProcedureBookTemplate } from '../templates/procedure-book-templates';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import { ProcedureBookChecker } from './procedure-book-checker';
import {
  PROCEDURE_BOOK_IMPORT_MAX_WAITING,
  PROCEDURE_BOOK_IMPORT_TIME_LIMIT_MS,
} from './procedure-book-import-limits';
import { ProcedureBookUsageQuery } from './procedure-book-usage.query';
import { ProcedureBookVersionsService } from './procedure-book-versions.service';
import {
  ProcedureBookYamlImporter,
  ProcedureBookYamlImportQueueFullError,
  ProcedureBookYamlImportTimeoutError,
} from './procedure-book-yaml-importer';
import { ProcedureBooksService } from './procedure-books.service';

const WS = '00000000-0000-4000-8000-000000000001';
const BOOK = '00000000-0000-4000-8000-0000000000b1';
const USER = '00000000-0000-4000-8000-0000000000a1';
const NOW = new Date('2026-12-05T00:00:00.000Z');

function makeBook(over: Partial<ProcedureBook> = {}): ProcedureBook {
  return {
    id: BOOK,
    workspaceId: WS,
    name: 'CS 절차',
    description: null,
    draft: createEmptyProcedureBookDefinition(),
    draftRevision: 3,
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
  if (
    error instanceof ConflictException ||
    error instanceof NotFoundException ||
    error instanceof BadRequestException
  ) {
    return error.getResponse() as Record<string, unknown>;
  }
  throw error;
}

describe('ProcedureBooksService', () => {
  let service: ProcedureBooksService;
  let bookRepo: {
    findOne: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    createQueryBuilder: jest.Mock;
  };
  let versionRepo: { createQueryBuilder: jest.Mock; findOne: jest.Mock };
  let userRepo: { find: jest.Mock };
  let nodeRepo: { createQueryBuilder: jest.Mock };
  let modelConfigService: { findDefault: jest.Mock };
  let manager: {
    getRepository: jest.Mock;
    delete: jest.Mock;
    query: jest.Mock;
  };
  let lockedBookQb: ReturnType<typeof queryBuilderMock>;
  let usageQb: ReturnType<typeof queryBuilderMock>;
  let dataSource: { transaction: jest.Mock };
  let yamlImporter: { import: jest.Mock };

  beforeEach(async () => {
    yamlImporter = {
      import: jest.fn(async (files: Array<{ name: string; content: string }>) =>
        importProcedureBookYaml(files),
      ),
    };
    bookRepo = {
      findOne: jest.fn(),
      create: jest.fn((partial: Partial<ProcedureBook>) => ({ ...partial })),
      save: jest.fn(async (entity: Partial<ProcedureBook>) =>
        makeBook({ ...entity, id: BOOK }),
      ),
      createQueryBuilder: jest.fn(),
    };
    versionRepo = {
      createQueryBuilder: jest.fn(() => queryBuilderMock({ getRawMany: [] })),
      findOne: jest.fn(async () => null),
    };
    userRepo = {
      find: jest.fn(async () => [{ id: USER, name: '김편집' }]),
    };
    usageQb = queryBuilderMock({ getRawMany: [] });
    nodeRepo = { createQueryBuilder: jest.fn(() => usageQb) };
    modelConfigService = { findDefault: jest.fn(async () => null) };
    lockedBookQb = queryBuilderMock({ getOne: makeBook() });
    manager = {
      getRepository: jest.fn((entity: unknown) => {
        if (entity === ProcedureBook) {
          return { createQueryBuilder: () => lockedBookQb };
        }
        if (entity === Node) {
          return { createQueryBuilder: () => usageQb };
        }
        throw new Error('unexpected repository');
      }),
      delete: jest.fn(async () => ({ affected: 1 })),
      // 남은 고객 요청 승인의 수
      query: jest.fn(async () => [{ count: 0 }]),
    };
    dataSource = {
      transaction: jest.fn(
        async (work: (m: typeof manager) => Promise<unknown>) => work(manager),
      ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ProcedureBooksService,
        ProcedureBookUsageQuery,
        ProcedureBookVersionsService,
        ProcedureBookChecker,
        { provide: getRepositoryToken(ProcedureBook), useValue: bookRepo },
        {
          provide: getRepositoryToken(ProcedureBookVersion),
          useValue: versionRepo,
        },
        { provide: getRepositoryToken(User), useValue: userRepo },
        { provide: getRepositoryToken(Node), useValue: nodeRepo },
        { provide: ModelConfigService, useValue: modelConfigService },
        { provide: getDataSourceToken(), useValue: dataSource },
        // 워커 스레드 대신 같은 스레드에서 가져온다. 워커 경로는 procedure-book-yaml-importer.spec.ts 가 본다.
        {
          provide: ProcedureBookYamlImporter,
          useValue: yamlImporter,
        },
      ],
    }).compile();
    service = module.get(ProcedureBooksService);
  });

  describe('create (REQ-SOPBOOK-001)', () => {
    it('빈 정의의 초안과 revision 1 로 만들고 승인 버전은 만들지 않는다', async () => {
      const detail = await service.create(WS, USER, { name: 'CS 절차' });

      expect(bookRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: WS,
          name: 'CS 절차',
          description: null,
          draft: createEmptyProcedureBookDefinition(),
          draftRevision: 1,
          templateKey: null,
          createdBy: USER,
          updatedBy: USER,
        }),
      );
      expect(detail.latestVersion).toBeNull();
      expect(detail.hasUnapprovedChanges).toBe(false);
      expect(detail.updatedBy).toEqual({ id: USER, name: '김편집' });
    });

    it('템플릿 키면 그 템플릿 정의를 초안으로 복사하고 template_key 를 남긴다. 승인 버전은 만들지 않는다 (REQ-SOPBOOK-034)', async () => {
      const template = findProcedureBookTemplate('cafe24-cs-standard')!;

      const detail = await service.create(WS, USER, {
        name: 'Cafe24 CS',
        templateKey: 'cafe24-cs-standard',
      });

      expect(bookRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceId: WS,
          name: 'Cafe24 CS',
          draft: template.definition,
          draftRevision: 1,
          templateKey: 'cafe24-cs-standard',
        }),
      );
      expect(detail.templateKey).toBe('cafe24-cs-standard');
      expect(detail.latestVersion).toBeNull();
    });

    it('만든 초안을 고쳐도 다음에 템플릿으로 만드는 초안은 그대로다', async () => {
      await service.create(WS, USER, {
        name: 'A',
        templateKey: 'cafe24-cs-standard',
      });
      const first = bookRepo.create.mock.calls[0][0] as {
        draft: { procedures: unknown[] };
      };
      first.draft.procedures.length = 0;

      await service.create(WS, USER, {
        name: 'B',
        templateKey: 'cafe24-cs-standard',
      });
      const second = bookRepo.create.mock.calls[1][0] as {
        draft: { procedures: unknown[] };
      };
      expect(second.draft.procedures.length).toBeGreaterThan(0);
    });

    it('없는 템플릿 키면 404 RESOURCE_NOT_FOUND 로 거절하고 저장하지 않는다 (REQ-SOPBOOK-004)', async () => {
      const error = await service
        .create(WS, USER, { name: 'CS', templateKey: 'no-such-template' })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(NotFoundException);
      expect(exceptionBody(error).code).toBe('RESOURCE_NOT_FOUND');
      expect(bookRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('update — 초안 저장 (REQ-SOPBOOK-005 · 006 · 007)', () => {
    it('expectedRevision 이 지금 값과 다르면 409 와 지금 revision 으로 거절한다', async () => {
      const updateQb = queryBuilderMock({ execute: { raw: [], affected: 0 } });
      bookRepo.createQueryBuilder.mockReturnValue(updateQb);
      bookRepo.findOne.mockResolvedValue(makeBook({ draftRevision: 5 }));

      const error = await service
        .update(BOOK, WS, USER, {
          definition: { formatVersion: 1 },
          expectedRevision: 4,
        })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ConflictException);
      expect(exceptionBody(error)).toMatchObject({
        code: PROCEDURE_BOOK_REVISION_CONFLICT,
        details: { currentRevision: 5 },
      });
      // 조건부 UPDATE 가 지금 revision 을 조건으로 걸었다
      const where = updateQb.calls.filter((c) => c.method === 'andWhere');
      expect(where).toContainEqual({
        method: 'andWhere',
        args: ['draft_revision = :expectedRevision', { expectedRevision: 4 }],
      });
    });

    it('조건부 UPDATE 가 0행이고 절차집도 없으면 404 다', async () => {
      bookRepo.createQueryBuilder.mockReturnValue(
        queryBuilderMock({ execute: { raw: [], affected: 0 } }),
      );
      bookRepo.findOne.mockResolvedValue(null);

      const error = await service
        .update(BOOK, WS, USER, {
          definition: { formatVersion: 1 },
          expectedRevision: 1,
        })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(NotFoundException);
      expect(exceptionBody(error).code).toBe('RESOURCE_NOT_FOUND');
    });

    it('구조가 틀린 정의는 400 과 틀린 위치 목록으로 거절하고 DB 를 건드리지 않는다', async () => {
      const error = await service
        .update(BOOK, WS, USER, {
          definition: { formatVersion: 1, procedures: 'not-an-array' },
          expectedRevision: 3,
        })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(BadRequestException);
      const body = exceptionBody(error);
      expect(body.code).toBe(PROCEDURE_BOOK_DEFINITION_INVALID);
      const details = body.details as {
        errors: Array<{ path: string }>;
        totalErrors: number;
        totalErrorsExact: boolean;
      };
      expect(details.errors.length).toBeGreaterThan(0);
      expect(details.errors.map((e) => e.path)).toContain('procedures');
      expect(details.totalErrors).toBe(details.errors.length);
      expect(details.totalErrorsExact).toBe(true);
      expect(bookRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('구조가 맞으면 검증 오류가 있어도 저장하고 revision 을 1 올린 뒤 검증 결과를 싣는다', async () => {
      // 구조는 맞지만 안내 문서 ID 가 겹쳐 정의 검사가 오류(duplicate-id)를 낸다
      const input = {
        formatVersion: 1,
        guides: [
          { id: 'g.a', title: 'A', body: 'a' },
          { id: 'g.a', title: 'B', body: 'b' },
        ],
      };
      const normalized = normalizeProcedureBookDefinition(input);
      if (!normalized.ok) throw new Error('fixture must normalize');
      const saved = makeBook({
        draftRevision: 4,
        draft: normalized.definition,
      });
      const updateQb = queryBuilderMock({
        execute: { raw: [{ id: BOOK }], affected: 1 },
      });
      bookRepo.createQueryBuilder.mockReturnValue(updateQb);
      bookRepo.findOne.mockResolvedValue(saved);

      const result = await service.update(BOOK, WS, USER, {
        definition: input,
        expectedRevision: 3,
      });

      const setCall = updateQb.calls.find((c) => c.method === 'set');
      expect(setCall?.args[0]).toMatchObject({
        draft: normalized.definition,
        updatedBy: USER,
      });
      // revision 증가는 SQL 식으로 한다(읽고 더해 쓰지 않는다)
      const draftRevision = (setCall?.args[0] as Record<string, unknown>)
        .draftRevision as () => string;
      expect(draftRevision()).toBe('draft_revision + 1');
      expect(result.draft.revision).toBe(4);
      expect(result.check.ok).toBe(false);
      expect(result.check.issues).toContainEqual(
        expect.objectContaining({
          severity: 'error',
          code: 'duplicate-id',
          kind: 'guide',
          target: 'g.a',
        }),
      );
    });

    it('저장 응답의 검증 결과에 바인딩 검사도 들어간다(CLE-SOP-BOOK-CHECK 「언제 도는가」)', async () => {
      const normalized = normalizeProcedureBookDefinition({
        formatVersion: 1,
        tools: [
          {
            id: 'products.get',
            type: 'read',
            input: { 상품번호: { kind: 'string' } },
            output: { 상품명: { kind: 'string' } },
            binding: {
              service: 'cafe24',
              operation: 'no_such_operation',
              params: { product_no: '$input.상품번호' },
              output: { 상품명: 'product.product_name' },
            },
          },
        ],
      });
      if (!normalized.ok) throw new Error('fixture');
      const updateQb = queryBuilderMock({
        execute: { raw: [{ id: BOOK }], affected: 1 },
      });
      bookRepo.createQueryBuilder.mockReturnValue(updateQb);
      bookRepo.findOne.mockResolvedValue(
        makeBook({ draft: normalized.definition, draftRevision: 4 }),
      );

      const result = await service.update(BOOK, WS, USER, {
        definition: normalized.definition,
        expectedRevision: 3,
      });

      expect(result.check.issues).toContainEqual(
        expect.objectContaining({
          severity: 'error',
          code: 'binding-unknown-operation',
          target: 'products.get',
        }),
      );
    });

    it('이름만 바꾸면 revision 을 올리지 않는다', async () => {
      const updateQb = queryBuilderMock({
        execute: { raw: [{ id: BOOK }], affected: 1 },
      });
      bookRepo.createQueryBuilder.mockReturnValue(updateQb);
      bookRepo.findOne.mockResolvedValue(makeBook({ name: '새 이름' }));

      const result = await service.update(BOOK, WS, USER, { name: '새 이름' });

      const setCall = updateQb.calls.find((c) => c.method === 'set');
      expect(setCall?.args[0]).toEqual({ name: '새 이름', updatedBy: USER });
      expect(result.name).toBe('새 이름');
      expect(result.draft.revision).toBe(3);
    });

    describe('바꿀 내용이 없는 요청', () => {
      it('{} 만 주면 UPDATE 를 부르지 않고 지금 상태를 돌려준다', async () => {
        bookRepo.findOne.mockResolvedValue(makeBook());

        const result = await service.update(BOOK, WS, USER, {});

        expect(bookRepo.createQueryBuilder).not.toHaveBeenCalled();
        expect(result.draft.revision).toBe(3);
        expect(result.check).toBeDefined();
      });

      it('expectedRevision 이 지금 값과 같으면 쓰지 않고 성공한다', async () => {
        bookRepo.findOne.mockResolvedValue(makeBook({ draftRevision: 3 }));

        const result = await service.update(BOOK, WS, USER, {
          expectedRevision: 3,
        });

        expect(bookRepo.createQueryBuilder).not.toHaveBeenCalled();
        expect(result.draft.revision).toBe(3);
      });

      it('expectedRevision 이 지금 값과 다르면 409 와 지금 revision 이다', async () => {
        bookRepo.findOne.mockResolvedValue(makeBook({ draftRevision: 3 }));

        const error = await service
          .update(BOOK, WS, USER, { expectedRevision: 2 })
          .catch((err: unknown) => err);

        expect(error).toBeInstanceOf(ConflictException);
        expect(exceptionBody(error)).toMatchObject({
          code: PROCEDURE_BOOK_REVISION_CONFLICT,
          details: { currentRevision: 3 },
        });
        expect(bookRepo.createQueryBuilder).not.toHaveBeenCalled();
      });

      it('없는 절차집이면 404 다', async () => {
        bookRepo.findOne.mockResolvedValue(null);

        const error = await service
          .update(BOOK, WS, USER, { expectedRevision: 1 })
          .catch((err: unknown) => err);

        expect(error).toBeInstanceOf(NotFoundException);
        expect(bookRepo.createQueryBuilder).not.toHaveBeenCalled();
      });
    });
  });

  describe('remove — 사용처 계산 (REQ-SOPBOOK-028)', () => {
    it('SOP 에이전트 노드가 참조하면 409 와 워크플로우별로 묶은 사용처로 거절하고 지우지 않는다', async () => {
      usageQb = queryBuilderMock({
        getRawMany: [
          {
            workflow_id: 'wf-a',
            workflow_name: '주문 문의',
            node_id: 'n-1',
            node_label: 'SOP 1',
          },
          {
            workflow_id: 'wf-a',
            workflow_name: '주문 문의',
            node_id: 'n-2',
            node_label: 'SOP 2',
          },
          {
            workflow_id: 'wf-b',
            workflow_name: '배송 문의',
            node_id: 'n-3',
            node_label: 'SOP',
          },
        ],
      });

      const error = await service.remove(BOOK, WS).catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ConflictException);
      expect(exceptionBody(error)).toMatchObject({
        code: PROCEDURE_BOOK_IN_USE,
        details: {
          usages: [
            {
              workflowId: 'wf-a',
              workflowName: '주문 문의',
              nodes: [
                { nodeId: 'n-1', nodeName: 'SOP 1' },
                { nodeId: 'n-2', nodeName: 'SOP 2' },
              ],
            },
            {
              workflowId: 'wf-b',
              workflowName: '배송 문의',
              nodes: [{ nodeId: 'n-3', nodeName: 'SOP' }],
            },
          ],
        },
      });
      expect(manager.delete).not.toHaveBeenCalled();
    });

    it('기다리는 고객 요청 승인이 있으면 409 와 그 수로 거절하고 지우지 않는다', async () => {
      manager.query.mockResolvedValue([{ count: 2 }]);

      const error = await service.remove(BOOK, WS).catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ConflictException);
      expect(exceptionBody(error)).toMatchObject({
        code: PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN,
        details: { openApprovalRequests: 2 },
      });
      expect(manager.query).toHaveBeenCalledWith(expect.any(String), [
        BOOK,
        WS,
      ]);
      expect(manager.delete).not.toHaveBeenCalled();
    });

    it('사용처와 기다리는 승인이 모두 있으면 사용처로 먼저 거절한다', async () => {
      manager.query.mockResolvedValue([{ count: 2 }]);
      usageQb = queryBuilderMock({
        getRawMany: [
          {
            workflow_id: 'wf-a',
            workflow_name: '주문 문의',
            node_id: 'n-1',
            node_label: 'SOP 1',
          },
        ],
      });

      const error = await service.remove(BOOK, WS).catch((err: unknown) => err);

      expect(exceptionBody(error)).toMatchObject({
        code: PROCEDURE_BOOK_IN_USE,
      });
    });

    it('사용처 조회는 같은 워크스페이스의 sop_agent 노드를 config 포함 조건(GIN 인덱스)으로 찾는다', async () => {
      await service.remove(BOOK, WS);

      const conditions = usageQb.calls
        .filter((c) => c.method === 'where' || c.method === 'andWhere')
        .map((c) => c.args);
      expect(conditions).toContainEqual([
        'w.workspace_id = :workspaceId',
        { workspaceId: WS },
      ]);
      expect(conditions).toContainEqual(["n.type = 'sop_agent'"]);
      expect(conditions).toContainEqual([
        'n.config @> :bookProbe::jsonb',
        { bookProbe: JSON.stringify({ procedureBookId: BOOK }) },
      ]);
    });

    it('사용처가 없으면 행을 잠근 트랜잭션 안에서 지운다', async () => {
      await service.remove(BOOK, WS);

      expect(lockedBookQb.calls).toContainEqual({
        method: 'setLock',
        args: ['pessimistic_write'],
      });
      expect(manager.delete).toHaveBeenCalledWith(ProcedureBook, {
        id: BOOK,
        workspaceId: WS,
      });
    });

    it('다른 워크스페이스이거나 없는 절차집이면 404 다', async () => {
      lockedBookQb = queryBuilderMock({ getOne: null });

      const error = await service.remove(BOOK, WS).catch((err: unknown) => err);

      expect(error).toBeInstanceOf(NotFoundException);
      expect(exceptionBody(error).code).toBe('RESOURCE_NOT_FOUND');
      expect(manager.delete).not.toHaveBeenCalled();
    });
  });

  describe('findAll — 정렬 · 페이지 · 승인 상태 섞기', () => {
    const OTHER = '00000000-0000-4000-8000-0000000000b2';
    const latestRow = {
      id: 'ver-1',
      procedure_book_id: BOOK,
      version: 1,
      approved_at: NOW,
      approved_by: USER,
      services: [],
      warning_count: 0,
      embedding_config_id: 'cfg-1',
      embedding_model: 'm',
      source_revision: 3,
      uses_knowledge_base: true,
      workflow_labels: ['교환 접수', '배송지 변경 가능 확인', '교환 접수'],
    };

    function listQb(books: ProcedureBook[], total: number) {
      const qb = queryBuilderMock({ getManyAndCount: [books, total] });
      bookRepo.createQueryBuilder.mockReturnValue(qb);
      return qb;
    }

    it('허용 목록 밖 sort 는 updated_at 으로 돌리고 id 로 동순위를 가른다', async () => {
      const qb = listQb([], 0);

      await service.findAll(WS, { sort: 'constructor', order: 'asc' });

      expect(qb.calls).toContainEqual({
        method: 'orderBy',
        args: ['pb.updated_at', 'ASC'],
      });
      expect(qb.calls).toContainEqual({
        method: 'addOrderBy',
        args: ['pb.id', 'ASC'],
      });
    });

    it('허용한 sort 와 기본 order(desc)를 쓰고 page · limit 으로 건너뛴다', async () => {
      const qb = listQb([], 45);

      const result = await service.findAll(WS, {
        sort: 'name',
        page: 3,
        limit: 20,
      });

      expect(qb.calls).toContainEqual({
        method: 'orderBy',
        args: ['pb.name', 'DESC'],
      });
      expect(qb.calls).toContainEqual({ method: 'skip', args: [40] });
      expect(qb.calls).toContainEqual({ method: 'take', args: [20] });
      expect(result.pagination).toEqual({
        page: 3,
        limit: 20,
        totalItems: 45,
        totalPages: 3,
      });
    });

    it('검색어는 이름 ILIKE 로 건다', async () => {
      const qb = listQb([], 0);

      await service.findAll(WS, { search: '환불' });

      expect(qb.calls).toContainEqual({
        method: 'andWhere',
        args: ['pb.name ILIKE :search', { search: '%환불%' }],
      });
    });

    it('빈 결과면 승인 버전을 조회하지 않는다', async () => {
      listQb([], 0);

      const result = await service.findAll(WS, {});

      expect(result.data).toEqual([]);
      expect(versionRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    // 실제 DB 의 결과는 `test/procedure-book-approve.e2e-spec.ts` 가 본다.
    it('최신 승인 버전을 서브쿼리에서 고른 뒤에만 컴파일 결과를 읽는다', async () => {
      listQb([makeBook({ id: BOOK })], 1);
      const versionQb = queryBuilderMock({ getRawMany: [latestRow] });
      versionRepo.createQueryBuilder.mockReturnValue(versionQb);

      await service.findAll(WS, {});

      expect(versionQb.calls.map((c) => c.method)).not.toContain('distinctOn');
      const where = versionQb.calls.find((c) => c.method === 'where');
      expect(where?.args[0]).toMatch(
        /^v\.id IN \(SELECT DISTINCT ON \(latest\.procedure_book_id\) latest\.id /,
      );
      expect(where?.args[0]).not.toContain('compiled');
      expect(where?.args[1]).toEqual({ bookIds: [BOOK] });
      expect(versionQb.calls).toContainEqual({
        method: 'addSelect',
        args: [expect.stringContaining('v.compiled'), 'uses_knowledge_base'],
      });
      expect(versionQb.calls).toContainEqual({
        method: 'addSelect',
        args: [expect.stringContaining('v.compiled'), 'workflow_labels'],
      });
    });

    it('최신 승인 버전의 경고 수는 따로 저장한 값을 읽고 없으면 저장한 배열의 길이를 센다', async () => {
      listQb([makeBook({ id: BOOK })], 1);
      const versionQb = queryBuilderMock({ getRawMany: [latestRow] });
      versionRepo.createQueryBuilder.mockReturnValue(versionQb);

      await service.findAll(WS, {});

      expect(versionQb.calls).toContainEqual({
        method: 'addSelect',
        args: [
          'COALESCE(v.warning_count, jsonb_array_length(v.warnings))',
          'warning_count',
        ],
      });
    });

    it('승인 버전이 있는 책과 없는 책을 섞어 각각 매핑한다', async () => {
      listQb(
        [
          makeBook({ id: BOOK, draftRevision: 4 }),
          makeBook({ id: OTHER, name: '새 책', draftRevision: 1 }),
        ],
        2,
      );
      versionRepo.createQueryBuilder.mockReturnValue(
        queryBuilderMock({ getRawMany: [latestRow] }),
      );

      const result = await service.findAll(WS, {});

      expect(result.data.map((b) => b.id)).toEqual([BOOK, OTHER]);
      expect(result.data[0].latestVersion?.version).toBe(1);
      expect(result.data[0].latestVersion?.usesKnowledgeBase).toBe(true);
      expect(result.data[0].latestVersion?.workflowLabels).toEqual([
        '교환 접수',
        '배송지 변경 가능 확인',
      ]);
      expect(result.data[0].hasUnapprovedChanges).toBe(true);
      expect(result.data[1].latestVersion).toBeNull();
      expect(result.data[1].hasUnapprovedChanges).toBe(false);
    });
  });

  describe('findById — 상세의 승인 상태', () => {
    const latestRow = {
      id: 'ver-3',
      procedure_book_id: BOOK,
      version: 3,
      approved_at: NOW,
      approved_by: USER,
      services: ['cafe24'],
      warning_count: 2,
      embedding_config_id: 'cfg-1',
      embedding_model: 'text-embedding-3-small',
      source_revision: 3,
      uses_knowledge_base: false,
      workflow_labels: [],
    };

    it('승인 버전이 없으면 latestVersion 은 null, 바뀐 내용 없음, 기본 임베딩 설정 여부를 싣는다', async () => {
      bookRepo.findOne.mockResolvedValue(makeBook());
      modelConfigService.findDefault.mockResolvedValue({
        id: 'cfg-1',
        defaultModel: 'text-embedding-3-small',
      });

      const detail = await service.findById(BOOK, WS);

      expect(detail.latestVersion).toBeNull();
      expect(detail.hasUnapprovedChanges).toBe(false);
      expect(detail.embeddingConfigured).toBe(true);
      expect(detail.draft).toEqual({
        definition: createEmptyProcedureBookDefinition(),
        revision: 3,
      });
    });

    it('최신 승인 버전의 source_revision 이 초안 revision 과 다르면 hasUnapprovedChanges 다', async () => {
      bookRepo.findOne.mockResolvedValue(makeBook({ draftRevision: 4 }));
      versionRepo.createQueryBuilder.mockReturnValue(
        queryBuilderMock({ getRawMany: [latestRow] }),
      );

      const detail = await service.findById(BOOK, WS);

      expect(detail.hasUnapprovedChanges).toBe(true);
      expect(detail.latestVersion).toEqual({
        version: 3,
        versionId: 'ver-3',
        approvedAt: NOW.toISOString(),
        approvedBy: { id: USER, name: '김편집' },
        services: ['cafe24'],
        warningCount: 2,
        embeddingModel: 'text-embedding-3-small',
        needsReapproval: false,
        usesKnowledgeBase: false,
        workflowLabels: [],
      });
    });

    it.each([
      [
        '설정 ID 가 다르면',
        { id: 'cfg-2', defaultModel: 'text-embedding-3-small' },
        true,
      ],
      [
        '모델이 다르면',
        { id: 'cfg-1', defaultModel: 'text-embedding-3-large' },
        true,
      ],
      [
        '둘 다 같으면',
        { id: 'cfg-1', defaultModel: 'text-embedding-3-small' },
        false,
      ],
      ['기본 설정이 없으면', null, false],
    ])('needsReapproval: %s', async (_label, current, expected) => {
      bookRepo.findOne.mockResolvedValue(makeBook());
      versionRepo.createQueryBuilder.mockReturnValue(
        queryBuilderMock({ getRawMany: [latestRow] }),
      );
      modelConfigService.findDefault.mockResolvedValue(current);

      const detail = await service.findById(BOOK, WS);

      expect(detail.latestVersion?.needsReapproval).toBe(expected);
    });

    it('다른 워크스페이스의 절차집이면 404 다 (REQ-SOPBOOK-003 · 004)', async () => {
      bookRepo.findOne.mockResolvedValue(null);

      const error = await service
        .findById(BOOK, WS)
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(NotFoundException);
      expect(bookRepo.findOne).toHaveBeenCalledWith({
        where: { id: BOOK, workspaceId: WS },
      });
    });
  });

  /** 안내 문서 ID 가 겹쳐 구조는 맞지만 정의 검사가 오류(duplicate-id)를 내는 YAML 파일 */
  const duplicateGuideFile = {
    name: 'book.yaml',
    content: [
      'formatVersion: 1',
      'guides:',
      '  - { id: g.a, title: A, body: a }',
      '  - { id: g.a, title: B, body: b }',
    ].join('\n'),
  };
  const brokenFile = {
    name: 'broken.yaml',
    content: ['formatVersion: 1', 'procedures: [', '  { id: p'].join('\n'),
  };

  function importedDefinition(files: Array<{ name: string; content: string }>) {
    const imported = importProcedureBookYaml(files);
    if (!imported.ok) throw new Error('fixture must import');
    return imported.definition;
  }

  function setCallOf(qb: ReturnType<typeof queryBuilderMock>) {
    return qb.calls.find((c) => c.method === 'set')?.args[0] as
      Record<string, unknown> | undefined;
  }

  describe('create — YAML 파일로 만들기', () => {
    it('files 를 주면 가져온 정규형을 초안으로 revision 1 에 저장한다', async () => {
      await service.create(WS, USER, {
        name: 'CS',
        files: [duplicateGuideFile],
      });

      expect(bookRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          draft: importedDefinition([duplicateGuideFile]),
          draftRevision: 1,
        }),
      );
    });

    it('YAML 이 틀리면 400 PROCEDURE_BOOK_DEFINITION_INVALID 와 파일 위치로 거절하고 저장하지 않는다 (REQ-SOPBOOK-007)', async () => {
      const error = await service
        .create(WS, USER, { name: 'CS', files: [brokenFile] })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(BadRequestException);
      const body = exceptionBody(error);
      expect(body.code).toBe(PROCEDURE_BOOK_DEFINITION_INVALID);
      const details = body.details as { errors: Array<{ file?: string }> };
      expect(details.errors[0]).toMatchObject({ file: 'broken.yaml' });
      expect(bookRepo.save).not.toHaveBeenCalled();
    });

    it('파일은 ProcedureBookYamlImporter 가 가져온다', async () => {
      await service.create(WS, USER, {
        name: 'CS',
        files: [duplicateGuideFile],
      });

      expect(yamlImporter.import).toHaveBeenCalledWith([duplicateGuideFile]);
    });

    it('가져오기가 실패하면 그 에러를 그대로 던지고 저장하지 않는다', async () => {
      const failure = new Error('procedure book import worker exited');
      yamlImporter.import.mockRejectedValueOnce(failure);

      const error = await service
        .create(WS, USER, { name: 'CS', files: [duplicateGuideFile] })
        .catch((err: unknown) => err);

      expect(error).toBe(failure);
      expect(bookRepo.save).not.toHaveBeenCalled();
    });

    it('템플릿이나 빈 정의로 만들면 가져오기를 부르지 않는다', async () => {
      await service.create(WS, USER, { name: 'CS' });

      expect(yamlImporter.import).not.toHaveBeenCalled();
    });
  });

  describe('importYaml — 가져오기 (REQ-SOPBOOK-005 · 006 · 007)', () => {
    it('가져온 정규형으로 초안 전체를 바꾸고 revision 을 올린 뒤 검증 결과를 싣는다', async () => {
      const definition = importedDefinition([duplicateGuideFile]);
      const updateQb = queryBuilderMock({
        execute: { raw: [{ id: BOOK }], affected: 1 },
      });
      bookRepo.createQueryBuilder.mockReturnValue(updateQb);
      bookRepo.findOne.mockResolvedValue(
        makeBook({ draftRevision: 4, draft: definition }),
      );

      const result = await service.importYaml(BOOK, WS, USER, {
        files: [duplicateGuideFile],
        expectedRevision: 3,
      });

      const set = setCallOf(updateQb);
      expect(set).toMatchObject({ draft: definition, updatedBy: USER });
      expect((set?.draftRevision as () => string)()).toBe('draft_revision + 1');
      expect(updateQb.calls).toContainEqual({
        method: 'andWhere',
        args: ['draft_revision = :expectedRevision', { expectedRevision: 3 }],
      });
      expect(result.draft.revision).toBe(4);
      expect(result.check.ok).toBe(false);
      expect(result.check.issues).toContainEqual(
        expect.objectContaining({ code: 'duplicate-id', target: 'g.a' }),
      );
    });

    it('YAML 이 틀리면 400 과 파일 · 줄 · 경로 목록으로 거절하고 DB 를 건드리지 않는다', async () => {
      const error = await service
        .importYaml(BOOK, WS, USER, {
          files: [brokenFile],
          expectedRevision: 3,
        })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(BadRequestException);
      const body = exceptionBody(error);
      expect(body.code).toBe(PROCEDURE_BOOK_DEFINITION_INVALID);
      const details = body.details as {
        errors: Array<{ file?: string; line?: number; path: string }>;
      };
      expect(details.errors[0]).toMatchObject({
        file: 'broken.yaml',
        path: '',
      });
      expect(details.errors[0].line).toBeGreaterThanOrEqual(2);
      expect(bookRepo.createQueryBuilder).not.toHaveBeenCalled();
      expect(bookRepo.findOne).not.toHaveBeenCalled();
    });

    it('expectedRevision 이 지금 값과 다르면 409 와 지금 revision 이다', async () => {
      bookRepo.createQueryBuilder.mockReturnValue(
        queryBuilderMock({ execute: { raw: [], affected: 0 } }),
      );
      bookRepo.findOne.mockResolvedValue(makeBook({ draftRevision: 6 }));

      const error = await service
        .importYaml(BOOK, WS, USER, {
          files: [duplicateGuideFile],
          expectedRevision: 5,
        })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ConflictException);
      expect(exceptionBody(error)).toMatchObject({
        code: PROCEDURE_BOOK_REVISION_CONFLICT,
        details: { currentRevision: 6 },
      });
    });

    it('절차집이 없으면 404 다', async () => {
      bookRepo.createQueryBuilder.mockReturnValue(
        queryBuilderMock({ execute: { raw: [], affected: 0 } }),
      );
      bookRepo.findOne.mockResolvedValue(null);

      const error = await service
        .importYaml(BOOK, WS, USER, {
          files: [duplicateGuideFile],
          expectedRevision: 1,
        })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(NotFoundException);
      expect(exceptionBody(error).code).toBe('RESOURCE_NOT_FOUND');
    });

    it('파일은 ProcedureBookYamlImporter 가 가져오고 그 결과로 초안을 바꾼다', async () => {
      const definition = importedDefinition([duplicateGuideFile]);
      yamlImporter.import.mockResolvedValueOnce({
        ok: true,
        definition,
        format: 'clemvion',
      });
      const updateQb = queryBuilderMock({
        execute: { raw: [{ id: BOOK }], affected: 1 },
      });
      bookRepo.createQueryBuilder.mockReturnValue(updateQb);
      bookRepo.findOne.mockResolvedValue(
        makeBook({ draftRevision: 2, draft: definition }),
      );

      await service.importYaml(BOOK, WS, USER, {
        files: [brokenFile],
        expectedRevision: 1,
      });

      expect(yamlImporter.import).toHaveBeenCalledWith([brokenFile]);
      expect(setCallOf(updateQb)).toMatchObject({ draft: definition });
    });

    it('가져오기가 실패하면 그 에러를 그대로 던지고 DB 를 건드리지 않는다', async () => {
      const failure = new Error('procedure book import worker exited');
      yamlImporter.import.mockRejectedValueOnce(failure);

      const error = await service
        .importYaml(BOOK, WS, USER, {
          files: [duplicateGuideFile],
          expectedRevision: 1,
        })
        .catch((err: unknown) => err);

      expect(error).toBe(failure);
      expect(bookRepo.createQueryBuilder).not.toHaveBeenCalled();
    });
  });

  describe('가져오기 한도를 넘었을 때 (REQ-SOPBOOK-048 · 049)', () => {
    const limits = [
      {
        label: '처리 시간을 넘기면 422 PROCEDURE_BOOK_IMPORT_TIMEOUT',
        failure: new ProcedureBookYamlImportTimeoutError(
          PROCEDURE_BOOK_IMPORT_TIME_LIMIT_MS,
        ),
        status: 422,
        code: PROCEDURE_BOOK_IMPORT_TIMEOUT,
      },
      {
        label: '기다리는 가져오기가 가득 차면 503 SERVICE_UNAVAILABLE',
        failure: new ProcedureBookYamlImportQueueFullError(
          PROCEDURE_BOOK_IMPORT_MAX_WAITING,
        ),
        status: 503,
        code: 'SERVICE_UNAVAILABLE',
      },
    ];

    function answerOf(error: unknown): { status: number; code: unknown } {
      if (!(error instanceof HttpException)) throw error;
      const { code } = error.getResponse() as { code: unknown };
      return { status: error.getStatus(), code };
    }

    it.each(limits)(
      '가져오기 — $label 로 거절하고 DB 를 건드리지 않는다',
      async ({ failure, status, code }) => {
        yamlImporter.import.mockRejectedValueOnce(failure);

        const error = await service
          .importYaml(BOOK, WS, USER, {
            files: [duplicateGuideFile],
            expectedRevision: 1,
          })
          .catch((err: unknown) => err);

        expect(answerOf(error)).toEqual({ status, code });
        expect(bookRepo.createQueryBuilder).not.toHaveBeenCalled();
        expect(bookRepo.findOne).not.toHaveBeenCalled();
      },
    );

    it.each(limits)(
      '만들기 — $label 로 거절하고 저장하지 않는다',
      async ({ failure, status, code }) => {
        yamlImporter.import.mockRejectedValueOnce(failure);

        const error = await service
          .create(WS, USER, { name: 'CS', files: [duplicateGuideFile] })
          .catch((err: unknown) => err);

        expect(answerOf(error)).toEqual({ status, code });
        expect(bookRepo.save).not.toHaveBeenCalled();
      },
    );
  });

  describe('restoreVersion — 옛 버전 불러오기 (REQ-SOPBOOK-005 · 026)', () => {
    const versionDefinition = importedDefinition([
      {
        name: 'v1.yaml',
        content: [
          'formatVersion: 1',
          'guides:',
          '  - { id: g.v1, title: V1, body: v1 }',
        ].join('\n'),
      },
    ]);

    it('초안을 그 버전의 정의 원본으로 바꾸고 revision 을 올린다. 버전 행은 읽기만 한다', async () => {
      const updateQb = queryBuilderMock({
        execute: { raw: [{ id: BOOK }], affected: 1 },
      });
      bookRepo.createQueryBuilder.mockReturnValue(updateQb);
      bookRepo.findOne
        .mockResolvedValueOnce(makeBook())
        .mockResolvedValueOnce(
          makeBook({ draftRevision: 4, draft: versionDefinition }),
        );
      versionRepo.findOne.mockResolvedValue({
        id: 'ver-1',
        definition: versionDefinition,
      });

      const result = await service.restoreVersion(BOOK, WS, USER, 1, {
        expectedRevision: 3,
      });

      expect(bookRepo.findOne).toHaveBeenNthCalledWith(1, {
        where: { id: BOOK, workspaceId: WS },
        select: { id: true },
      });
      expect(versionRepo.findOne).toHaveBeenCalledWith({
        where: { procedureBookId: BOOK, version: 1 },
        select: { id: true, definition: true },
      });
      const set = setCallOf(updateQb);
      expect(set).toMatchObject({
        draft: versionDefinition,
        updatedBy: USER,
      });
      expect((set?.draftRevision as () => string)()).toBe('draft_revision + 1');
      expect(updateQb.calls).toContainEqual({
        method: 'andWhere',
        args: ['draft_revision = :expectedRevision', { expectedRevision: 3 }],
      });
      expect(result.draft).toEqual({
        definition: versionDefinition,
        revision: 4,
      });
      expect(result.check.ok).toBe(true);
    });

    it('그 버전이 없으면 404 이고 초안을 바꾸지 않는다 (REQ-SOPBOOK-004)', async () => {
      bookRepo.findOne.mockResolvedValue(makeBook());
      versionRepo.findOne.mockResolvedValue(null);

      const error = await service
        .restoreVersion(BOOK, WS, USER, 9, { expectedRevision: 3 })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(NotFoundException);
      expect(exceptionBody(error)).toMatchObject({
        code: 'RESOURCE_NOT_FOUND',
        message: 'Procedure book version not found',
      });
      expect(bookRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('다른 워크스페이스의 절차집이면 버전을 찾지 않고 404 다', async () => {
      bookRepo.findOne.mockResolvedValue(null);

      const error = await service
        .restoreVersion(BOOK, WS, USER, 1, { expectedRevision: 3 })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(NotFoundException);
      expect(versionRepo.findOne).not.toHaveBeenCalled();
      expect(bookRepo.createQueryBuilder).not.toHaveBeenCalled();
    });

    it('expectedRevision 이 지금 값과 다르면 409 다', async () => {
      bookRepo.createQueryBuilder.mockReturnValue(
        queryBuilderMock({ execute: { raw: [], affected: 0 } }),
      );
      bookRepo.findOne.mockResolvedValue(makeBook({ draftRevision: 7 }));
      versionRepo.findOne.mockResolvedValue({
        id: 'ver-1',
        definition: versionDefinition,
      });

      const error = await service
        .restoreVersion(BOOK, WS, USER, 1, { expectedRevision: 3 })
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(ConflictException);
      expect(exceptionBody(error)).toMatchObject({
        code: PROCEDURE_BOOK_REVISION_CONFLICT,
        details: { currentRevision: 7 },
      });
    });
  });

  describe('findUsages — 사용처 (REQ-SOPBOOK-003)', () => {
    it('같은 워크스페이스의 사용처를 워크플로우별로 묶어 items 로 돌려준다', async () => {
      bookRepo.findOne.mockResolvedValue(makeBook());
      usageQb = queryBuilderMock({
        getRawMany: [
          {
            workflow_id: 'wf-a',
            workflow_name: '주문 문의',
            node_id: 'n-1',
            node_label: 'SOP 1',
          },
        ],
      });
      nodeRepo.createQueryBuilder.mockReturnValue(usageQb);

      const result = await service.findUsages(BOOK, WS);

      expect(result).toEqual({
        items: [
          {
            workflowId: 'wf-a',
            workflowName: '주문 문의',
            nodes: [{ nodeId: 'n-1', nodeName: 'SOP 1' }],
          },
        ],
      });
      expect(usageQb.calls).toContainEqual({
        method: 'where',
        args: ['w.workspace_id = :workspaceId', { workspaceId: WS }],
      });
    });

    it('절차집이 없으면 404 이고 노드를 조회하지 않는다', async () => {
      bookRepo.findOne.mockResolvedValue(null);

      const error = await service
        .findUsages(BOOK, WS)
        .catch((err: unknown) => err);

      expect(error).toBeInstanceOf(NotFoundException);
      expect(nodeRepo.createQueryBuilder).not.toHaveBeenCalled();
    });
  });
});
