import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { AUDIT_ACTIONS } from '../../audit-logs/audit-action.const';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { ChangeSharedTemplateTargetsDto } from './dto/change-shared-template-targets.dto';
import {
  SharedProcedureBookTemplateDetailDto,
  SharedProcedureBookTemplateListDto,
} from './dto/responses/shared-procedure-book-template-response.dto';
import {
  deletePublishedTemplate,
  leaveSharedTemplate,
  lockPublishedTemplate,
} from './shared-procedure-book-template.store';
import {
  checkShareTargetChange,
  writeShareTargetChange,
} from './shared-procedure-book-template-targets';
import {
  findPublishedTemplateDetail,
  findUsableSharedTemplates,
} from './shared-procedure-book-template.query';
import { recordSharedTemplateAudit } from './shared-procedure-book-template-audit';

/**
 * 공유 템플릿의 목록 · 조회 · 공유 대상 바꾸기 · 게시 거두기 · 공유 끊기. 근거: NERV `CLE-SOP-TEMPLATE` 「API」.
 *
 * - 템플릿은 역할에 맞는 쪽에서만 찾는다. 조회 · 바꾸기 · 거두기는 게시한 워크스페이스에서, 끊기는 공유받은 워크스페이스에서
 *   찾고 없으면 404 다.
 * - 게시는 절차집을 읽으므로 `ProcedureBookPublishService` 에 있다. 이 폴더는 절차집 폴더를 import 하지 않는다.
 * - 감사 로그는 트랜잭션이 성공한 뒤에 남긴다.
 */
@Injectable()
export class SharedProcedureBookTemplatesService {
  constructor(
    @InjectDataSource()
    private readonly dataSource: DataSource,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  /** 지금 워크스페이스가 게시했거나 공유받은 템플릿. 근거: REQ-SOPTEMPLATE-007. */
  async findAll(
    workspaceId: string,
  ): Promise<SharedProcedureBookTemplateListDto> {
    return {
      items: await findUsableSharedTemplates(
        this.dataSource.manager,
        workspaceId,
      ),
    };
  }

  /** 지금 워크스페이스가 게시한 템플릿 하나와 공유 대상. */
  findPublished(
    templateId: string,
    workspaceId: string,
    userId: string,
  ): Promise<SharedProcedureBookTemplateDetailDto> {
    return findPublishedTemplateDetail(this.dataSource.manager, templateId, {
      workspaceId,
      userId,
    });
  }

  /**
   * 공유 대상을 바꾼다. 게시 버전은 오르지 않는다. 검사와 저장은 템플릿 행을 잠근 한 트랜잭션에서 하고 하나라도 거절되면
   * 아무것도 바꾸지 않는다. 바뀐 것이 없으면 감사 로그도 남기지 않는다.
   */
  async changeTargets(
    templateId: string,
    workspaceId: string,
    userId: string,
    dto: ChangeSharedTemplateTargetsDto,
  ): Promise<SharedProcedureBookTemplateDetailDto> {
    const { change, template } = await this.dataSource.transaction(
      async (manager) => {
        await lockPublishedTemplate(manager, templateId, workspaceId);
        const scope = { manager, templateId, workspaceId, userId };
        const checked = await checkShareTargetChange(
          dto.addWorkspaceIds,
          dto.removeWorkspaceIds,
          scope,
        );
        await writeShareTargetChange(checked, scope);
        return {
          change: checked,
          template: await findPublishedTemplateDetail(
            manager,
            templateId,
            scope,
          ),
        };
      },
    );
    if (change.added.length > 0 || change.removed.length > 0) {
      await recordSharedTemplateAudit(this.auditLogsService, {
        workspaceId,
        userId,
        templateId: template.id,
        action: AUDIT_ACTIONS.PROCEDURE_BOOK_SHARED_TEMPLATE_TARGETS_UPDATED,
        details: {
          addedWorkspaceIds: change.added,
          removedWorkspaceIds: change.removed,
        },
      });
    }
    return template;
  }

  /** 게시를 거둔다. 이미 만든 절차집은 바꾸지 않는다. 근거: REQ-SOPTEMPLATE-012. */
  async withdraw(
    templateId: string,
    workspaceId: string,
    userId: string,
  ): Promise<void> {
    const { procedureBookId, publishVersion } = await deletePublishedTemplate(
      this.dataSource.manager,
      templateId,
      workspaceId,
    );
    await recordSharedTemplateAudit(this.auditLogsService, {
      workspaceId,
      userId,
      templateId,
      action: AUDIT_ACTIONS.PROCEDURE_BOOK_SHARED_TEMPLATE_WITHDRAWN,
      details: { procedureBookId, publishVersion },
    });
  }

  /** 공유받은 쪽에서 공유를 끊는다. 지금 워크스페이스만 공유 대상에서 빠진다. 근거: REQ-SOPTEMPLATE-015. */
  async leave(
    templateId: string,
    workspaceId: string,
    userId: string,
  ): Promise<void> {
    const { publishVersion } = await this.dataSource.transaction((manager) =>
      leaveSharedTemplate(manager, templateId, workspaceId),
    );
    await recordSharedTemplateAudit(this.auditLogsService, {
      workspaceId,
      userId,
      templateId,
      action: AUDIT_ACTIONS.PROCEDURE_BOOK_SHARED_TEMPLATE_LEFT,
      details: { publishVersion },
    });
  }
}
