import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { PaginatedResponseDto } from '../../../common/dto/paginated-response.dto';
import { User } from '../../users/entities/user.entity';
import { exportProcedureBookYaml, type ProcedureBookDefinition } from '../book';
import type { ListProcedureBookVersionsQueryDto } from './dto/list-procedure-book-versions-query.dto';
import type {
  ProcedureBookVersionDetailDto,
  ProcedureBookVersionSummaryDto,
} from './dto/responses/procedure-book-version-response.dto';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import {
  procedureBookNotFound,
  procedureBookVersionNotFound,
} from './procedure-book-exceptions';
import { procedureBookExportFileName } from './procedure-book-export-file-name';
import {
  assertProcedureBookExists,
  VERSION_WARNING_COUNT_SQL,
} from './procedure-book-lookup';
import {
  toVersionDetailDto,
  toVersionSummaryDto,
  type VersionListRow,
} from './procedure-book-presenter';
import { findProcedureBookUserNames } from './procedure-book-user-names';
import type { ProcedureBookExportTarget } from './procedure-book-version-param';

/** 내보낼 파일. 컨트롤러가 첨부 파일로 보낸다. */
export interface ProcedureBookExportFile {
  fileName: string;
  content: string;
}

/**
 * 승인 버전 조회와 YAML 내보내기. 근거: NERV `CLE-SOP-BOOK` 「저장 구조」 · 「되돌리기」, `CLE-SOP-BOOK-UI` 「API」 · 「응답」.
 *
 * - 버전 행은 읽기만 한다. 쓰는 일은 승인(`ProcedureBookApprovalService`)이 맡는다.
 * - 먼저 절차집이 현재 워크스페이스에 있는지 본다. 다른 워크스페이스의 절차집은 없는 것으로 보고 404 다.
 * - 실행용 컴파일 결과(`compiled`)와 임베딩 벡터 열은 읽지 않는다. API 로 내보내지 않는 값이다.
 */
@Injectable()
export class ProcedureBookVersionsService {
  constructor(
    @InjectRepository(ProcedureBook)
    private readonly bookRepository: Repository<ProcedureBook>,
    @InjectRepository(ProcedureBookVersion)
    private readonly versionRepository: Repository<ProcedureBookVersion>,
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
  ) {}

  /**
   * 승인 버전 목록. 정렬 허용 목록과 기본 정렬 컬럼은 `version` 이고 기본 방향은 내림차순이다.
   * `(procedure_book_id, version)` 유일 인덱스가 거르기와 정렬을 받친다. 번호가 유일해 동순위가 없다.
   */
  async findAll(
    bookId: string,
    workspaceId: string,
    query: ListProcedureBookVersionsQueryDto,
  ): Promise<PaginatedResponseDto<ProcedureBookVersionSummaryDto>> {
    await this.requireBook(bookId, workspaceId);
    const { page = 1, limit = 20, order = 'desc' } = query;
    const qb = this.versionRepository
      .createQueryBuilder('v')
      .select('v.id', 'id')
      .addSelect('v.version', 'version')
      .addSelect('v.approved_at', 'approved_at')
      .addSelect('v.approved_by', 'approved_by')
      .addSelect('v.note', 'note')
      .addSelect('v.services', 'services')
      .addSelect(VERSION_WARNING_COUNT_SQL, 'warning_count')
      .addSelect('v.embedding_model', 'embedding_model')
      .where('v.procedure_book_id = :bookId', { bookId })
      .orderBy('v.version', order.toUpperCase() as 'ASC' | 'DESC')
      .offset((page - 1) * limit)
      .limit(limit);
    const [rows, totalItems] = await Promise.all([
      qb.getRawMany<VersionListRow>(),
      qb.getCount(),
    ]);
    const names = await findProcedureBookUserNames(
      this.userRepository,
      rows.map((row) => row.approved_by),
    );
    return PaginatedResponseDto.create(
      rows.map((row) => toVersionSummaryDto(row, names)),
      totalItems,
      page,
      limit,
    );
  }

  /** 승인 버전 하나. 목록 항목에 정의 원본과 경고를 더한다. */
  async findOne(
    bookId: string,
    workspaceId: string,
    version: number,
  ): Promise<ProcedureBookVersionDetailDto> {
    await this.requireBook(bookId, workspaceId);
    const row = await this.versionRepository.findOne({
      where: { procedureBookId: bookId, version },
      select: {
        id: true,
        version: true,
        approvedAt: true,
        approvedBy: true,
        note: true,
        services: true,
        warnings: true,
        warningCount: true,
        embeddingModel: true,
        definition: true,
      },
    });
    if (!row) throw procedureBookVersionNotFound();
    const names = await findProcedureBookUserNames(this.userRepository, [
      row.approvedBy,
    ]);
    return toVersionDetailDto(row, names);
  }

  /**
   * 초안이나 승인 버전의 정의를 clemvion 형식 YAML 파일 하나로 낸다. 내용은 정규형이라 다시 가져오면 같은 정의가 된다.
   * 근거: NERV `CLE-SOP-BOOK-SCHEMA` 「내보내기」.
   */
  async exportYaml(
    bookId: string,
    workspaceId: string,
    target: ProcedureBookExportTarget,
  ): Promise<ProcedureBookExportFile> {
    const book = await this.bookRepository.findOne({
      where: { id: bookId, workspaceId },
      select: { id: true, name: true, draft: target === 'draft' },
    });
    if (!book) throw procedureBookNotFound();
    if (target === 'draft') {
      return {
        fileName: procedureBookExportFileName(book.name, 'draft'),
        content: exportProcedureBookYaml(book.draft),
      };
    }
    const row = await this.versionRepository.findOne({
      where: { procedureBookId: bookId, version: target },
      select: { id: true, definition: true },
    });
    if (!row) throw procedureBookVersionNotFound();
    return {
      fileName: procedureBookExportFileName(book.name, target),
      content: exportProcedureBookYaml(row.definition),
    };
  }

  /**
   * 승인 버전의 정의 원본 하나. 절차집이 현재 워크스페이스에 있는지 먼저 본다.
   * 불러오기(`ProcedureBooksService.restoreVersion`)가 쓴다.
   */
  async findDefinition(
    bookId: string,
    workspaceId: string,
    version: number,
  ): Promise<ProcedureBookDefinition> {
    await this.requireBook(bookId, workspaceId);
    const row = await this.versionRepository.findOne({
      where: { procedureBookId: bookId, version },
      select: { id: true, definition: true },
    });
    if (!row) throw procedureBookVersionNotFound();
    return row.definition;
  }

  private requireBook(id: string, workspaceId: string): Promise<void> {
    return assertProcedureBookExists(this.bookRepository, id, workspaceId);
  }
}
