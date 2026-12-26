import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository, type UpdateQueryBuilder } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { PaginatedResponseDto } from '../../../common/dto/paginated-response.dto';
import { pickSortColumn } from '../../../common/utils/list-sort';
import { ModelConfigService } from '../../model-config/model-config.service';
import { User } from '../../users/entities/user.entity';
import {
  createEmptyProcedureBookDefinition,
  normalizeProcedureBookDefinition,
  PROCEDURE_BOOK_IN_USE,
  type ProcedureBookDefinition,
  type ProcedureBookImportResult,
  type ProcedureBookYamlFile,
} from '../book';
import { PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN } from '../book/procedure-book-errors';
import { countOpenSopApprovalRequests } from '../approval/sop-approval-request.store';
import { sharedTemplateDefinitionInvalid } from '../shared-templates/shared-procedure-book-template-exceptions';
import { findCurrentPublishVersions } from '../shared-templates/shared-procedure-book-template.query';
import {
  lockUsableSharedTemplate,
  type UsableSharedTemplate,
} from '../shared-templates/shared-procedure-book-template.store';
import { findProcedureBookTemplate } from '../templates/procedure-book-templates';
import { CreateProcedureBookDto } from './dto/create-procedure-book.dto';
import { ImportProcedureBookDto } from './dto/import-procedure-book.dto';
import { ListProcedureBooksQueryDto } from './dto/list-procedure-books-query.dto';
import {
  ProcedureBookDetailDto,
  ProcedureBookSaveResultDto,
  ProcedureBookSummaryDto,
} from './dto/responses/procedure-book-response.dto';
import { ProcedureBookUsageListDto } from './dto/responses/procedure-book-usage.dto';
import { RestoreProcedureBookVersionDto } from './dto/restore-procedure-book-version.dto';
import { UpdateProcedureBookDto } from './dto/update-procedure-book.dto';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import {
  type CurrentEmbeddingConfig,
  type LatestVersionRow,
  toDetailDto,
  toSummaryDto,
} from './procedure-book-presenter';
import {
  definitionInvalid,
  importQueueFull,
  importTimeout,
  procedureBookNotFound,
  revisionConflict,
} from './procedure-book-exceptions';
import { assertProcedureBookExists } from './procedure-book-lookup';
import { ProcedureBookChecker } from './procedure-book-checker';
import { ProcedureBookUsageQuery } from './procedure-book-usage.query';
import { findProcedureBookUserNames } from './procedure-book-user-names';
import { ProcedureBookVersionsService } from './procedure-book-versions.service';
import {
  ProcedureBookYamlImporter,
  ProcedureBookYamlImportQueueFullError,
  ProcedureBookYamlImportTimeoutError,
} from './procedure-book-yaml-importer';

/** 초안 저장 UPDATE 가 바꾸는 열. `draftRevision` 은 SQL 식(`draft_revision + 1`)으로만 올린다. */
interface DraftUpdateSet {
  name?: string;
  description?: string | null;
  draft?: ProcedureBookDefinition;
  draftRevision?: () => string;
  updatedBy?: string;
}

/** 새 절차집의 초안과 그 초안의 출처. 기본 템플릿과 공유 템플릿 가운데 하나만 있거나 둘 다 없다. */
type InitialDraft = Pick<
  ProcedureBook,
  | 'draft'
  | 'templateKey'
  | 'sharedTemplateId'
  | 'sharedTemplateName'
  | 'sharedTemplatePublishVersion'
>;

/** 공유 템플릿으로 만들지 않은 절차집의 세 열 */
const NO_SHARED_TEMPLATE = {
  sharedTemplateId: null,
  sharedTemplateName: null,
  sharedTemplatePublishVersion: null,
} as const;

/** 공유 템플릿의 정의가 맞지 않을 때 서버 로그에 남기는 자리의 수 */
const MAX_LOGGED_PATHS = 10;

/** 목록 정렬 허용 목록. 근거: NERV `CLE-SOP-BOOK-UI` 「목록」. */
const SORT_COLUMNS: Readonly<Record<string, string>> = {
  name: 'pb.name',
  created_at: 'pb.created_at',
  updated_at: 'pb.updated_at',
};

/**
 * 승인 버전에 지식 저장소에서 찾는 계약이 있는가. `searchesKnowledgeBase` 와 같은 판정을 SQL 로 한다. 컴파일 결과를
 * 애플리케이션으로 가져오지 않으려고 데이터베이스에서 판정한다. 데이터베이스는 이 식을 계산할 때 컴파일 결과를 읽으므로
 * 최신 승인 버전의 행에만 쓴다.
 */
const USES_KNOWLEDGE_BASE_SQL = `COALESCE((v.compiled -> 'tools') @> '[{"returns":"guides","source":"knowledge_base"}]'::jsonb, false)`;

/**
 * 승인 버전의 워크플로우 바인딩에 나오는 이름표. `procedureBookWorkflowLabels` 와 같은 바인딩을 도구 순서대로 고른다. 겹치는
 * 이름표는 응답을 만들 때 하나로 줄인다. 위 식과 같은 이유로 데이터베이스에서 뽑는다.
 */
const WORKFLOW_LABELS_SQL = `COALESCE(jsonb_path_query_array(v.compiled, '$.tools[*].binding ? (@.service == "workflow").operation'), '[]'::jsonb)`;

/** `bookIds` 의 절차집마다 가장 큰 `version` 을 가진 승인 버전을 고르는 조건. */
const LATEST_VERSION_IDS_SQL = `v.id IN (SELECT DISTINCT ON (latest.procedure_book_id) latest.id FROM procedure_book_version latest WHERE latest.procedure_book_id IN (:...bookIds) ORDER BY latest.procedure_book_id, latest.version DESC)`;

/** 목록은 초안 정의(`draft`, 최대 1MB)를 읽지 않는다. 항목 모양에 초안이 없다. */
const LIST_COLUMNS = [
  'pb.id',
  'pb.workspaceId',
  'pb.name',
  'pb.description',
  'pb.draftRevision',
  'pb.templateKey',
  'pb.sharedTemplateId',
  'pb.sharedTemplateName',
  'pb.sharedTemplatePublishVersion',
  'pb.createdBy',
  'pb.updatedBy',
  'pb.createdAt',
  'pb.updatedAt',
];

/**
 * 초안 저장 UPDATE 를 쿼리 빌더에 건다. 정의 타입(zod 추론)을 `QueryDeepPartialEntity` 와 견주면 tsc 가 TS2589(타입이 너무
 * 깊음)로 멈춘다. 그래서 단언으로 견주기를 건너뛰고, 그 우회를 이 함수 하나에 가둔다. eslint 는 이 단언을 불필요하다고 보지만
 * tsc 와 판단이 다르다.
 */
function applyDraftUpdate(
  qb: UpdateQueryBuilder<ProcedureBook>,
  set: DraftUpdateSet,
): UpdateQueryBuilder<ProcedureBook> {
  // eslint-disable-next-line @typescript-eslint/no-unnecessary-type-assertion
  return qb.set(set as unknown as QueryDeepPartialEntity<ProcedureBook>);
}

/** 요청이 준 `expectedRevision` 이 지금 값과 다르면 409 로 던진다. 준 값이 없으면 견주지 않는다. */
function assertExpectedRevision(
  expected: number | undefined,
  current: number,
): void {
  if (expected !== undefined && expected !== current) {
    throw revisionConflict(current);
  }
}

/**
 * 초안 전체를 바꾸는 열. 읽어서 더하지 않고 SQL 식으로 revision 을 올린다. 조건(`draft_revision = expected`)과 한 문장이라
 * 동시 저장에도 한 번씩만 오른다.
 */
function replaceDraft(draft: ProcedureBookDefinition): DraftUpdateSet {
  return { draft, draftRevision: () => 'draft_revision + 1' };
}

/** 수정 요청에서 UPDATE 가 바꿀 열을 만든다. 정의 구조가 틀리면 400 이다. */
function buildDraftSet(dto: UpdateProcedureBookDto): DraftUpdateSet {
  const set: DraftUpdateSet = {};
  if (dto.name !== undefined) set.name = dto.name;
  if (dto.description !== undefined) set.description = dto.description;
  if (dto.definition !== undefined) {
    const normalized = normalizeProcedureBookDefinition(dto.definition);
    if (!normalized.ok) throw definitionInvalid(normalized);
    Object.assign(set, replaceDraft(normalized.definition));
  }
  return set;
}

/**
 * 절차집 저장과 조회. 근거: NERV `CLE-SOP-BOOK` 「자원과 권한」 · 「저장 구조」 · 「초안」 · 「되돌리기」 · 「삭제」,
 * `CLE-SOP-BOOK-UI` 「API」.
 *
 * - 모든 조회와 쓰기는 워크스페이스로 거른다. 다른 워크스페이스의 절차집은 없는 것으로 보고 404 다.
 * - 초안을 바꾸는 세 요청(저장 · 가져오기 · 옛 버전 불러오기)은 `expectedRevision` 을 조건으로 건 UPDATE 한 문장으로
 *   쓴다(`writeDraft`). 읽고 견준 뒤 쓰지 않으므로 동시 요청 둘 가운데 하나만 이긴다. 진 쪽은 409
 *   `PROCEDURE_BOOK_REVISION_CONFLICT` 와 지금 revision 을 받는다.
 * - 승인 버전 행은 승인 흐름이 쓴다. 이 서비스는 최신 승인 버전을 읽어 응답에 싣고, 불러오기에서 정의를 읽기만 한다.
 *   버전 목록 · 상세 · 내보내기는 `ProcedureBookVersionsService` 가 맡는다.
 */
@Injectable()
export class ProcedureBooksService {
  private readonly logger = new Logger(ProcedureBooksService.name);

  constructor(
    @InjectRepository(ProcedureBook)
    private readonly bookRepository: Repository<ProcedureBook>,
    @InjectRepository(ProcedureBookVersion)
    private readonly versionRepository: Repository<ProcedureBookVersion>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly usageQuery: ProcedureBookUsageQuery,
    private readonly versionsService: ProcedureBookVersionsService,
    private readonly modelConfigService: ModelConfigService,
    private readonly checker: ProcedureBookChecker,
    private readonly yamlImporter: ProcedureBookYamlImporter,
    @InjectDataSource()
    private readonly dataSource: DataSource,
  ) {}

  async findAll(
    workspaceId: string,
    query: ListProcedureBooksQueryDto,
  ): Promise<PaginatedResponseDto<ProcedureBookSummaryDto>> {
    const { page = 1, limit = 20, search, sort, order = 'desc' } = query;
    const qb = this.bookRepository
      .createQueryBuilder('pb')
      .select(LIST_COLUMNS)
      .where('pb.workspace_id = :workspaceId', { workspaceId });
    if (search) {
      qb.andWhere('pb.name ILIKE :search', { search: `%${search}%` });
    }
    // 정렬 컬럼이 유일하지 않으므로 id 로 동순위를 가린다.
    const direction = order.toUpperCase() as 'ASC' | 'DESC';
    qb.orderBy(pickSortColumn(SORT_COLUMNS, sort, 'pb.updated_at'), direction)
      .addOrderBy('pb.id', direction)
      .skip((page - 1) * limit)
      .take(limit);
    const [books, totalItems] = await qb.getManyAndCount();

    const latest = await this.findLatestVersions(books.map((b) => b.id));
    const [names, current, publishVersions] = await Promise.all([
      findProcedureBookUserNames(this.userRepository, [
        ...books.map((b) => b.updatedBy),
        ...[...latest.values()].map((v) => v.approved_by),
      ]),
      this.findCurrentEmbeddingConfig(workspaceId),
      findCurrentPublishVersions(
        this.dataSource.manager,
        workspaceId,
        books.map((b) => b.sharedTemplateId),
      ),
    ]);
    const items = books.map((book) =>
      toSummaryDto(book, latest.get(book.id), names, current, publishVersions),
    );
    return PaginatedResponseDto.create(items, totalItems, page, limit);
  }

  async findById(
    id: string,
    workspaceId: string,
  ): Promise<ProcedureBookDetailDto> {
    const book = await this.requireBook(id, workspaceId);
    return this.buildDetail(book);
  }

  /**
   * 초안과 revision 1 로 만든다. 승인 버전은 만들지 않는다(REQ-SOPBOOK-001).
   *
   * - `files` 를 주면 가져오기와 같은 규칙으로 읽어 초안을 채운다. 읽지 못하거나 구조가 틀리면 400 이다(REQ-SOPBOOK-007).
   *   셋 다 없으면 빈 정의다. `files` · `templateKey` · `sharedTemplateId` 를 함께 주는 요청은 DTO 가 400 으로 막는다.
   * - `templateKey` 를 주면 그 시점의 템플릿 정의를 초안으로 복사하고 `template_key` 를 남긴다(REQ-SOPBOOK-034).
   *   템플릿을 나중에 바꿔도 이미 만든 절차집은 바뀌지 않는다. 없는 키는 404 `RESOURCE_NOT_FOUND` 다(REQ-SOPBOOK-004).
   * - `sharedTemplateId` 를 주면 지금 게시 버전의 정의를 초안으로 복사하고 만들 때의 이름과 게시 버전을 남긴다. 템플릿 행을
   *   잠근 트랜잭션에서 저장하므로 게시 거두기나 공유 끊기와 겹치면 먼저 끝난 쪽을 따른다. 쓸 수 없는 템플릿은 404,
   *   지금 형식에 맞지 않는 정의는 422 다(NERV `CLE-SOP-TEMPLATE` REQ-SOPTEMPLATE-008 ~ 010).
   */
  async create(
    workspaceId: string,
    userId: string,
    dto: CreateProcedureBookDto,
  ): Promise<ProcedureBookDetailDto> {
    const { sharedTemplateId } = dto;
    if (sharedTemplateId === undefined) {
      const initial = await this.initialDraft(dto);
      const saved = await this.insertBook(
        this.bookRepository,
        workspaceId,
        userId,
        dto,
        initial,
      );
      return this.buildDetail(saved);
    }
    const saved = await this.dataSource.transaction(async (manager) => {
      const template = await lockUsableSharedTemplate(sharedTemplateId, {
        manager,
        workspaceId,
      });
      return this.insertBook(
        manager.getRepository(ProcedureBook),
        workspaceId,
        userId,
        dto,
        this.sharedTemplateDraft(template),
      );
    });
    return this.buildDetail(saved);
  }

  /**
   * 이름 · 설명 수정과 초안 저장. 근거: NERV `CLE-SOP-BOOK` 「초안」, REQ-SOPBOOK-005 · 006 · 007.
   *
   * - `definition` 은 정규화해 구조부터 본다. 구조가 틀리면 400 이고 DB 를 건드리지 않는다.
   * - 구조가 맞으면 승인 검증 오류가 있어도 초안 전체를 바꾸고 revision 을 1 올린다. 응답에 저장한 초안의 검증 결과를 싣는다.
   * - `expectedRevision` 이 있으면 UPDATE 조건에 건다. 0행이면 절차집이 없거나(404) revision 이 다르다(409).
   * - 이름 · 설명만 바꾸면 revision 은 그대로다. 노드가 읽는 것은 승인 버전이라 초안 revision 과 무관하다.
   */
  async update(
    id: string,
    workspaceId: string,
    userId: string,
    dto: UpdateProcedureBookDto,
  ): Promise<ProcedureBookSaveResultDto> {
    const set = buildDraftSet(dto);

    if (Object.keys(set).length === 0) {
      // 바꿀 것이 없으면 쓰지 않는다. revision 을 준 요청이면 그 값은 견준다.
      const book = await this.requireBook(id, workspaceId);
      assertExpectedRevision(dto.expectedRevision, book.draftRevision);
      return this.buildSaveResult(book);
    }
    return this.writeDraft(id, workspaceId, userId, set, dto.expectedRevision);
  }

  /**
   * YAML 가져오기. 근거: NERV `CLE-SOP-BOOK-SCHEMA` 「가져오기」, `CLE-SOP-BOOK` 「초안」, REQ-SOPBOOK-005 · 006 · 007.
   *
   * 파일들을 합쳐 정규형으로 만든 뒤 초안 전체를 바꾸고 revision 을 1 올린다. 읽지 못하거나 구조가 틀리면 400 이고 DB 를
   * 건드리지 않는다. 승인 검증 오류는 저장을 막지 않고 응답의 `check` 에 싣는다.
   */
  async importYaml(
    id: string,
    workspaceId: string,
    userId: string,
    dto: ImportProcedureBookDto,
  ): Promise<ProcedureBookSaveResultDto> {
    const definition = await this.importDefinitionOrThrow(dto.files);
    return this.writeDraft(
      id,
      workspaceId,
      userId,
      replaceDraft(definition),
      dto.expectedRevision,
    );
  }

  /**
   * 옛 승인 버전 불러오기. 근거: NERV `CLE-SOP-BOOK` 「되돌리기」, REQ-SOPBOOK-005 · 026.
   *
   * 초안을 그 버전의 정의 원본으로 바꾸고 revision 을 1 올린다. 버전 행은 읽기만 하므로 최신 승인 버전은 그대로다.
   * 승인 버전의 정의는 승인할 때의 초안이라 이미 정규형이다. 다시 쓰려면 승인을 다시 받는다.
   */
  async restoreVersion(
    id: string,
    workspaceId: string,
    userId: string,
    version: number,
    dto: RestoreProcedureBookVersionDto,
  ): Promise<ProcedureBookSaveResultDto> {
    const definition = await this.versionsService.findDefinition(
      id,
      workspaceId,
      version,
    );
    return this.writeDraft(
      id,
      workspaceId,
      userId,
      replaceDraft(definition),
      dto.expectedRevision,
    );
  }

  /** 사용처. 근거: NERV `CLE-SOP-BOOK-UI` 「사용처 탭」 · 「응답」. 고정 목록이라 페이지로 나누지 않는다. */
  async findUsages(
    id: string,
    workspaceId: string,
  ): Promise<ProcedureBookUsageListDto> {
    await this.requireBookRef(id, workspaceId);
    return { items: await this.usageQuery.find(id, workspaceId) };
  }

  /**
   * 삭제. 근거: NERV `CLE-SOP-BOOK` 「삭제」, REQ-SOPBOOK-028.
   *
   * 절차집 행을 `FOR UPDATE` 로 잠근 트랜잭션 안에서 사용처를 보고 지운다. 사용처는 워크플로우의 현재 정의(`node` 행)만 본다.
   * 워크플로우 버전 스냅샷의 참조는 삭제를 막지 않는다. 노드 저장이 절차집 참조를 검사할 때 같은 행을 잠그면 둘이 순서대로 돈다.
   * 승인 버전은 FK CASCADE 로 함께 지운다.
   *
   * 고객 요청 승인도 함께 지워지므로 기다리는 요청이 있으면 지우지 않는다. 시한 만료가 오지 않아 대화가 계속 기다리게 된다.
   */
  async remove(id: string, workspaceId: string): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const book = await manager
        .getRepository(ProcedureBook)
        .createQueryBuilder('pb')
        .setLock('pessimistic_write')
        .select(['pb.id'])
        .where('pb.id = :id', { id })
        .andWhere('pb.workspace_id = :workspaceId', { workspaceId })
        .getOne();
      if (!book) throw procedureBookNotFound();

      const usages = await this.usageQuery.find(id, workspaceId, manager);
      if (usages.length > 0) {
        throw new ConflictException({
          code: PROCEDURE_BOOK_IN_USE,
          message: 'Procedure book is still used by workflow nodes',
          details: { usages },
        });
      }
      const openApprovalRequests = await countOpenSopApprovalRequests(manager, {
        bookId: id,
        workspaceId,
      });
      if (openApprovalRequests > 0) {
        throw new ConflictException({
          code: PROCEDURE_BOOK_APPROVAL_REQUESTS_OPEN,
          message: 'Procedure book still has open approval requests',
          details: { openApprovalRequests },
        });
      }
      await manager.delete(ProcedureBook, { id, workspaceId });
    });
  }

  /**
   * YAML 파일들을 가져와 정규형 정의를 만든다. 읽지 못하거나 구조가 틀리면 400, 처리 시간이 상한을 넘으면 422,
   * 기다리는 가져오기가 한도만큼 있으면 503 이다. 가져오기는 워커 스레드에서 돈다(`ProcedureBookYamlImporter`).
   */
  private async importDefinitionOrThrow(
    files: readonly ProcedureBookYamlFile[],
  ): Promise<ProcedureBookDefinition> {
    let imported: ProcedureBookImportResult;
    try {
      imported = await this.yamlImporter.import(files);
    } catch (err) {
      if (err instanceof ProcedureBookYamlImportTimeoutError) {
        throw importTimeout();
      }
      if (err instanceof ProcedureBookYamlImportQueueFullError) {
        throw importQueueFull();
      }
      throw err;
    }
    if (!imported.ok) throw definitionInvalid(imported);
    return imported.definition;
  }

  /**
   * 만들기 요청의 첫 초안과 `template_key`. 기본 템플릿 · YAML 파일 · 빈 정의 순으로 본다. 공유 템플릿은 잠근 트랜잭션에서
   * 읽으므로 여기서 보지 않는다(`create`).
   * 템플릿 키가 없으면 404 다. YAML 가져오기의 거절은 `importDefinitionOrThrow` 와 같다.
   */
  private async initialDraft(
    dto: CreateProcedureBookDto,
  ): Promise<InitialDraft> {
    if (dto.templateKey !== undefined) {
      const template = findProcedureBookTemplate(dto.templateKey);
      if (!template) {
        throw new NotFoundException({
          code: 'RESOURCE_NOT_FOUND',
          message: 'Procedure book template not found',
        });
      }
      return {
        draft: template.definition,
        templateKey: template.key,
        ...NO_SHARED_TEMPLATE,
      };
    }
    if (dto.files !== undefined) {
      return {
        draft: await this.importDefinitionOrThrow(dto.files),
        templateKey: null,
        ...NO_SHARED_TEMPLATE,
      };
    }
    return {
      draft: createEmptyProcedureBookDefinition(),
      templateKey: null,
      ...NO_SHARED_TEMPLATE,
    };
  }

  /**
   * 공유 템플릿으로 만드는 초안. 게시한 뒤 정의 형식이 바뀌었을 수 있어서 다시 정규화한다. 맞지 않으면 422 다. 만드는 사람은
   * 그 정의를 볼 수 없으므로 어긋난 자리는 서버 로그에만 남긴다. 정의에 적힌 값은 로그에도 남기지 않는다.
   */
  private sharedTemplateDraft(template: UsableSharedTemplate): InitialDraft {
    const normalized = normalizeProcedureBookDefinition(template.definition);
    if (!normalized.ok) {
      const paths = normalized.errors
        .slice(0, MAX_LOGGED_PATHS)
        .map((error) => error.path);
      this.logger.error(
        `shared template definition is invalid (template ${template.id}, publish version ${template.publishVersion}, ${normalized.totalErrors} errors): ${JSON.stringify(paths)}`,
      );
      throw sharedTemplateDefinitionInvalid();
    }
    return {
      draft: normalized.definition,
      templateKey: null,
      sharedTemplateId: template.id,
      sharedTemplateName: template.name,
      sharedTemplatePublishVersion: template.publishVersion,
    };
  }

  /** 절차집 행을 만든다. 초안 revision 은 1 이다. */
  private insertBook(
    repository: Repository<ProcedureBook>,
    workspaceId: string,
    userId: string,
    dto: CreateProcedureBookDto,
    initial: InitialDraft,
  ): Promise<ProcedureBook> {
    return repository.save(
      repository.create({
        workspaceId,
        name: dto.name,
        description: dto.description ?? null,
        ...initial,
        draftRevision: 1,
        createdBy: userId,
        updatedBy: userId,
      }),
    );
  }

  /**
   * 초안을 바꾸는 UPDATE 를 한 문장으로 쓴다. `expectedRevision` 이 있으면 조건에 건다.
   * 0행이면 절차집이 없거나(404) 조건의 revision 이 다르다(409). revision 조건은 준 요청에만 건다.
   */
  private async writeDraft(
    id: string,
    workspaceId: string,
    userId: string,
    set: DraftUpdateSet,
    expectedRevision: number | undefined,
  ): Promise<ProcedureBookSaveResultDto> {
    const qb = applyDraftUpdate(
      this.bookRepository.createQueryBuilder().update(ProcedureBook),
      { ...set, updatedBy: userId },
    )
      .where('id = :id', { id })
      .andWhere('workspace_id = :workspaceId', { workspaceId });
    if (expectedRevision !== undefined) {
      qb.andWhere('draft_revision = :expectedRevision', { expectedRevision });
    }
    const result = await qb.execute();
    if (result.affected === 0) {
      const current = await this.bookRepository.findOne({
        where: { id, workspaceId },
      });
      if (!current || expectedRevision === undefined) {
        throw procedureBookNotFound();
      }
      throw revisionConflict(current.draftRevision);
    }

    const saved = await this.requireBook(id, workspaceId);
    return this.buildSaveResult(saved);
  }

  private requireBookRef(id: string, workspaceId: string): Promise<void> {
    return assertProcedureBookExists(this.bookRepository, id, workspaceId);
  }

  private async requireBook(
    id: string,
    workspaceId: string,
  ): Promise<ProcedureBook> {
    const book = await this.bookRepository.findOne({
      where: { id, workspaceId },
    });
    if (!book) throw procedureBookNotFound();
    return book;
  }

  private async buildDetail(
    book: ProcedureBook,
  ): Promise<ProcedureBookDetailDto> {
    const latest = (await this.findLatestVersions([book.id])).get(book.id);
    const [names, current, publishVersions] = await Promise.all([
      findProcedureBookUserNames(
        this.userRepository,
        latest ? [book.updatedBy, latest.approved_by] : [book.updatedBy],
      ),
      this.findCurrentEmbeddingConfig(book.workspaceId),
      findCurrentPublishVersions(this.dataSource.manager, book.workspaceId, [
        book.sharedTemplateId,
      ]),
    ]);
    return toDetailDto(book, latest, names, current, publishVersions);
  }

  /** 상세에 저장한 초안의 승인 검증 결과(정의 검사 · 바인딩 검사)를 더한다. 검증 요청 · 승인과 같은 검사다. */
  private async buildSaveResult(
    book: ProcedureBook,
  ): Promise<ProcedureBookSaveResultDto> {
    const detail = await this.buildDetail(book);
    return { ...detail, check: this.checker.check(book.draft) };
  }

  /**
   * 절차집마다 최신 승인 버전(가장 큰 `version`)을 읽는다. 응답에 쓰는 열만 돌려주고 정의 · 컴파일 결과 · 임베딩은 돌려주지
   * 않는다. 최신 버전은 서브쿼리에서 먼저 고른다. 그래서 `USES_KNOWLEDGE_BASE_SQL` 과
   * `WORKFLOW_LABELS_SQL` 이 지난 버전의 컴파일 결과를 읽지 않는다.
   */
  private async findLatestVersions(
    bookIds: readonly string[],
  ): Promise<Map<string, LatestVersionRow>> {
    if (bookIds.length === 0) return new Map();
    const rows: LatestVersionRow[] = await this.versionRepository
      .createQueryBuilder('v')
      .select('v.id', 'id')
      .addSelect('v.procedure_book_id', 'procedure_book_id')
      .addSelect('v.version', 'version')
      .addSelect('v.approved_at', 'approved_at')
      .addSelect('v.approved_by', 'approved_by')
      .addSelect('v.services', 'services')
      .addSelect('jsonb_array_length(v.warnings)', 'warning_count')
      .addSelect('v.embedding_config_id', 'embedding_config_id')
      .addSelect('v.embedding_model', 'embedding_model')
      .addSelect('v.source_revision', 'source_revision')
      .addSelect(USES_KNOWLEDGE_BASE_SQL, 'uses_knowledge_base')
      .addSelect(WORKFLOW_LABELS_SQL, 'workflow_labels')
      .where(LATEST_VERSION_IDS_SQL, { bookIds })
      .getRawMany();
    return new Map(rows.map((row) => [row.procedure_book_id, row]));
  }

  private async findCurrentEmbeddingConfig(
    workspaceId: string,
  ): Promise<CurrentEmbeddingConfig | null> {
    const config = await this.modelConfigService.findDefault(
      workspaceId,
      'embedding',
    );
    return config ? { id: config.id, defaultModel: config.defaultModel } : null;
  }
}
