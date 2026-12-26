import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import { AUDIT_ACTIONS } from '../../audit-logs/audit-action.const';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { collectReviewItems } from '../book/procedure-book-review-items';
import type { SharedProcedureBookTemplateDetailDto } from '../shared-templates/dto/responses/shared-procedure-book-template-response.dto';
import {
  findPublishVersionOfBook,
  insertSharedTemplate,
  republishSharedTemplate,
} from '../shared-templates/shared-procedure-book-template.store';
import {
  checkShareTargetChange,
  writeShareTargetChange,
} from '../shared-templates/shared-procedure-book-template-targets';
import { recordSharedTemplateAudit } from '../shared-templates/shared-procedure-book-template-audit';
import {
  sharedTemplateReviewRequired,
  sharedTemplateSourceNotApproved,
  sharedTemplateVersionConflict,
} from '../shared-templates/shared-procedure-book-template-exceptions';
import { findPublishedTemplateDetail } from '../shared-templates/shared-procedure-book-template.query';
import { PublishProcedureBookDto } from './dto/publish-procedure-book.dto';
import type { ProcedureBookPublishReviewDto } from './dto/responses/procedure-book-publish-review.dto';
import { ProcedureBook } from './entities/procedure-book.entity';
import { ProcedureBookVersion } from './entities/procedure-book-version.entity';
import { procedureBookNotFound } from './procedure-book-exceptions';
import { assertProcedureBookExists } from './procedure-book-lookup';

/** 게시할 승인 버전 */
type ApprovedSource = Pick<ProcedureBookVersion, 'version' | 'definition'>;

export interface ProcedureBookPublishResult {
  /** 공유 템플릿을 새로 만들었으면 true(201), 이미 있던 것을 바꿨으면 false(200) */
  created: boolean;
  template: SharedProcedureBookTemplateDetailDto;
}

/** 최신 승인 버전(가장 큰 `version`)의 번호와 정의. 승인 버전이 없으면 409 다. */
async function requireLatestApproved(
  manager: EntityManager,
  procedureBookId: string,
): Promise<ApprovedSource> {
  const latest = await manager.getRepository(ProcedureBookVersion).findOne({
    where: { procedureBookId },
    order: { version: 'DESC' },
    select: { id: true, version: true, definition: true },
  });
  if (!latest) throw sharedTemplateSourceNotApproved();
  return { version: latest.version, definition: latest.definition };
}

/**
 * 절차집을 공유 템플릿으로 게시한다. 근거: NERV `CLE-SOP-TEMPLATE` 「게시」 · 「API」, REQ-SOPTEMPLATE-001 ~ 006.
 *
 * 최신 승인 버전의 정의만 복사한다. 초안과 옛 승인 버전은 게시하지 않고 절차집도 바꾸지 않는다.
 */
@Injectable()
export class ProcedureBookPublishService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  /** 최신 승인 버전의 번호와 확인할 자리. 게시 요청은 여기서 받은 번호를 함께 보낸다. */
  async findReviewItems(
    id: string,
    workspaceId: string,
  ): Promise<ProcedureBookPublishReviewDto> {
    const { manager } = this.dataSource;
    await assertProcedureBookExists(
      manager.getRepository(ProcedureBook),
      id,
      workspaceId,
    );
    const approved = await requireLatestApproved(manager, id);
    return {
      approvedVersion: approved.version,
      items: collectReviewItems(approved.definition),
    };
  }

  /**
   * 게시하거나 다시 게시한다. 하나라도 거절되면 아무것도 바꾸지 않는다.
   *
   * 1. 확인했다는 표시가 없으면 422.
   * 2. 절차집 행을 잠그고 최신 승인 버전을 읽는다. 승인도 같은 행을 잠그므로 확인한 뒤에 승인된 버전은 게시되지 않는다.
   *    요청이 확인한 버전이 최신이 아니면 409.
   * 3. 템플릿을 새로 만들거나 `expectedPublishVersion` 을 조건으로 한 번에 바꾼다. 지금 게시 버전과 다르면 409.
   * 4. 공유 대상을 바꾼다. 3 에서 쓴 템플릿 행이 잠겨 있어 다른 요청이 함께 바꾸지 못한다.
   *
   * 감사 로그는 트랜잭션이 성공한 뒤에 남긴다.
   */
  async publish(
    id: string,
    workspaceId: string,
    userId: string,
    dto: PublishProcedureBookDto,
  ): Promise<ProcedureBookPublishResult> {
    if (dto.reviewed !== true) throw sharedTemplateReviewRequired();

    const template = await this.dataSource.transaction(async (manager) => {
      const approved = await this.lockLatestApproved(manager, id, workspaceId);
      const saved =
        approved.version === dto.approvedVersion
          ? await this.savePublication(manager, approved, {
              id,
              workspaceId,
              userId,
              dto,
            })
          : null;
      if (!saved) {
        throw sharedTemplateVersionConflict({
          approvedVersion: approved.version,
          publishVersion: await findPublishVersionOfBook(manager, id),
        });
      }

      const scope = { manager, templateId: saved.id, workspaceId, userId };
      const change = await checkShareTargetChange(
        dto.addWorkspaceIds,
        dto.removeWorkspaceIds,
        scope,
      );
      await writeShareTargetChange(change, scope);
      return findPublishedTemplateDetail(manager, saved.id, scope);
    });

    await recordSharedTemplateAudit(this.auditLogsService, {
      workspaceId,
      userId,
      templateId: template.id,
      action: AUDIT_ACTIONS.PROCEDURE_BOOK_SHARED_TEMPLATE_PUBLISHED,
      details: {
        procedureBookId: id,
        approvedVersion: dto.approvedVersion,
        publishVersion: template.publishVersion,
        shareWorkspaceIds: template.shares.map((share) => share.workspaceId),
      },
    });
    return { created: dto.expectedPublishVersion === null, template };
  }

  /**
   * 절차집 행을 잠근 뒤 최신 승인 버전을 읽는다. `FOR NO KEY UPDATE` 라서 승인(`FOR UPDATE`)과 삭제 · 다른 게시는 기다리고
   * 절차집을 가리키는 행을 만드는 다른 요청(FK 검사)은 기다리지 않는다.
   */
  private async lockLatestApproved(
    manager: EntityManager,
    id: string,
    workspaceId: string,
  ): Promise<ApprovedSource> {
    const book = await manager.getRepository(ProcedureBook).findOne({
      where: { id, workspaceId },
      select: { id: true },
      lock: { mode: 'for_no_key_update' },
    });
    if (!book) throw procedureBookNotFound();
    return requireLatestApproved(manager, id);
  }

  /** 템플릿을 새로 만들거나 바꾼다. 지금 게시 버전이 요청과 다르면 아무것도 쓰지 않고 `null` 이다. */
  private savePublication(
    manager: EntityManager,
    approved: ApprovedSource,
    request: {
      id: string;
      workspaceId: string;
      userId: string;
      dto: PublishProcedureBookDto;
    },
  ) {
    const { id, workspaceId, userId, dto } = request;
    const publication = {
      procedureBookId: id,
      workspaceId,
      userId,
      name: dto.name,
      description: dto.description ?? null,
      approvedVersion: approved.version,
      definition: approved.definition,
    };
    return dto.expectedPublishVersion === null
      ? insertSharedTemplate(manager, publication)
      : republishSharedTemplate(
          manager,
          publication,
          dto.expectedPublishVersion,
        );
  }
}
