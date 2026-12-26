import {
  AUDIT_ACTIONS,
  type AuditActionFor,
} from '../../audit-logs/audit-action.const';
import type { AuditLogsService } from '../../audit-logs/audit-logs.service';

/** 감사 로그의 `resource_type`. */
const RESOURCE_TYPE = 'procedure_book_shared_template';

/**
 * 액션마다 `details` 의 모양. 근거: NERV `CLE-SOP-TEMPLATE` 「감사 로그」. 정의의 내용은 싣지 않는다.
 *
 * `targets_updated` 는 실제로 더하거나 뺀 워크스페이스만 싣는다. `published` 의 `shareWorkspaceIds` 는 게시한 뒤의 공유
 * 대상 전체다.
 */
export interface SharedTemplateAuditDetails {
  [AUDIT_ACTIONS.PROCEDURE_BOOK_SHARED_TEMPLATE_PUBLISHED]: {
    procedureBookId: string;
    approvedVersion: number;
    publishVersion: number;
    shareWorkspaceIds: string[];
  };
  [AUDIT_ACTIONS.PROCEDURE_BOOK_SHARED_TEMPLATE_TARGETS_UPDATED]: {
    addedWorkspaceIds: string[];
    removedWorkspaceIds: string[];
  };
  [AUDIT_ACTIONS.PROCEDURE_BOOK_SHARED_TEMPLATE_WITHDRAWN]: {
    procedureBookId: string | null;
    publishVersion: number;
  };
  [AUDIT_ACTIONS.PROCEDURE_BOOK_SHARED_TEMPLATE_LEFT]: {
    publishVersion: number;
  };
}

/** 공유 템플릿의 감사 로그 한 건을 남긴다. 부르는 쪽은 트랜잭션이 성공한 뒤에 부른다. */
export function recordSharedTemplateAudit<
  A extends AuditActionFor<'procedure_book_shared_template'>,
>(
  auditLogsService: Pick<AuditLogsService, 'record'>,
  entry: {
    workspaceId: string;
    userId: string;
    templateId: string;
    action: A;
    details: SharedTemplateAuditDetails[A];
  },
): Promise<void> {
  return auditLogsService.record({
    workspaceId: entry.workspaceId,
    userId: entry.userId,
    action: entry.action,
    resourceType: RESOURCE_TYPE,
    resourceId: entry.templateId,
    details: { ...entry.details },
  });
}
