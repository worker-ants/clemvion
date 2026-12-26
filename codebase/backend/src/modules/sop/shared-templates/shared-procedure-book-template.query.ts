import type { EntityManager } from 'typeorm';
import type {
  SharedProcedureBookTemplateDetailDto,
  SharedProcedureBookTemplateDto,
  SharedProcedureBookTemplateShareDto,
} from './dto/responses/shared-procedure-book-template-response.dto';
import { sharedTemplateNotFound } from './shared-procedure-book-template-exceptions';

/**
 * 공유 템플릿의 읽기. 근거: NERV `CLE-SOP-TEMPLATE` 「API」. 어느 조회도 `definition` 을 읽지 않는다. 내용을 보려면
 * 절차집을 만든다.
 */

type Queryable = Pick<EntityManager, 'query'>;

type SharedTemplateRow = Omit<SharedProcedureBookTemplateDto, 'publishedAt'> & {
  publishedAt: Date;
};

/** 목록 항목의 열. `$1` 은 지금 워크스페이스다. 원본 절차집과 공유 대상 수는 게시한 워크스페이스에만 보인다. */
const ITEM_SELECT = `
SELECT t.id, t.name, t.description, w.name AS "publisherName",
       t.publish_version AS "publishVersion", t.published_at AS "publishedAt",
       t.services, t.workflow_labels AS "workflowLabels",
       t.uses_knowledge_base AS "usesKnowledgeBase",
       t.workspace_id = $1 AS owned,
       CASE WHEN t.workspace_id = $1 THEN t.procedure_book_id END AS "procedureBookId",
       CASE WHEN t.workspace_id = $1 THEN
         (SELECT count(*)::int
            FROM procedure_book_shared_template_target s
           WHERE s.template_id = t.id)
       END AS "shareCount"
  FROM procedure_book_shared_template t
  JOIN workspace w ON w.id = t.workspace_id`;

function toItem(row: SharedTemplateRow): SharedProcedureBookTemplateDto {
  return { ...row, publishedAt: new Date(row.publishedAt).toISOString() };
}

/** 지금 워크스페이스가 게시했거나 공유받은 템플릿. 마지막 게시 시각이 늦은 것부터다. */
export async function findUsableSharedTemplates(
  manager: Queryable,
  workspaceId: string,
): Promise<SharedProcedureBookTemplateDto[]> {
  const rows: SharedTemplateRow[] = await manager.query(
    `${ITEM_SELECT}
      WHERE t.id IN (
        SELECT own.id
          FROM procedure_book_shared_template own
         WHERE own.workspace_id = $1
        UNION ALL
        SELECT s.template_id
          FROM procedure_book_shared_template_target s
         WHERE s.workspace_id = $1)
      ORDER BY t.published_at DESC, t.id DESC`,
    [workspaceId],
  );
  return rows.map(toItem);
}

/**
 * 지금 워크스페이스가 게시한 템플릿 하나와 공유 대상. 게시한 템플릿이 아니면 404 다. 공유받은 템플릿도 404 다.
 *
 * 공유 대상의 이름은 요청한 사람이 그 워크스페이스에 속할 때만 있다. 속하지 않은 워크스페이스의 이름을 알리지 않는다.
 */
export async function findPublishedTemplateDetail(
  manager: Queryable,
  templateId: string,
  { workspaceId, userId }: { workspaceId: string; userId: string },
): Promise<SharedProcedureBookTemplateDetailDto> {
  const [row]: SharedTemplateRow[] = await manager.query(
    `${ITEM_SELECT}
      WHERE t.workspace_id = $1 AND t.id = $2`,
    [workspaceId, templateId],
  );
  if (!row) throw sharedTemplateNotFound();
  const shares: SharedProcedureBookTemplateShareDto[] = await manager.query(
    `SELECT s.workspace_id AS "workspaceId", w.name AS "workspaceName"
       FROM procedure_book_shared_template_target s
       LEFT JOIN workspace_member m
         ON m.workspace_id = s.workspace_id AND m.user_id = $2
       LEFT JOIN workspace w ON w.id = m.workspace_id
      WHERE s.template_id = $1
      ORDER BY s.created_at, s.workspace_id`,
    [templateId, userId],
  );
  return { ...toItem(row), shares };
}

/**
 * 절차집을 만들 때 쓴 공유 템플릿의 지금 게시 버전. 지금 워크스페이스가 게시했거나 공유받고 있는 템플릿만 결과에 있다. 공유가
 * 끊긴 템플릿은 새 버전이 나왔는지도 알리지 않는다. 절차집 여러 개를 한 번에 조회한다.
 */
export async function findCurrentPublishVersions(
  manager: Queryable,
  workspaceId: string,
  templateIds: Iterable<string | null>,
): Promise<ReadonlyMap<string, number>> {
  const ids = [...new Set(templateIds)].filter((id) => id !== null);
  if (ids.length === 0) return new Map();
  const rows: Array<{ id: string; publishVersion: number }> =
    await manager.query(
      `SELECT t.id, t.publish_version AS "publishVersion"
         FROM procedure_book_shared_template t
        WHERE t.id = ANY($1::uuid[])
          AND (t.workspace_id = $2
               OR EXISTS (SELECT 1
                            FROM procedure_book_shared_template_target s
                           WHERE s.template_id = t.id AND s.workspace_id = $2))`,
      [ids, workspaceId],
    );
  return new Map(rows.map((row) => [row.id, row.publishVersion]));
}
