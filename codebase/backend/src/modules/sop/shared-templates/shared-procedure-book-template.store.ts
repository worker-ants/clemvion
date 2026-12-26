import type { EntityManager } from 'typeorm';
import { updateReturningRows } from '../../../common/utils/update-returning-rows';
import {
  type ProcedureBookDefinition,
  procedureBookServices,
  procedureBookWorkflowLabels,
  searchesKnowledgeBase,
} from '../book';
import { sharedTemplateNotFound } from './shared-procedure-book-template-exceptions';

/**
 * 공유 템플릿 행(`procedure_book_shared_template`)의 잠금과 쓰기. 근거: NERV `CLE-SOP-TEMPLATE` 「게시」 · 「API」.
 *
 * 한 트랜잭션에서 여러 행을 잠글 때는 원본 절차집 → 템플릿 → 대상 워크스페이스 순서다. 나중에 만들어진 행 쪽으로만
 * 기다리므로 서로 기다리는 고리가 생기지 않는다.
 *
 * 템플릿 행을 잠그는 세기는 하는 일마다 다르다.
 *
 * - 절차집 만들기는 `FOR SHARE` 다. 여러 곳에서 함께 만들 수 있고 게시 거두기(DELETE) · 다시 게시(UPDATE) · 공유 대상
 *   변경 · 공유 끊기(`FOR NO KEY UPDATE`)와는 서로 기다린다. `FOR KEY SHARE` 는 거두기만 막는다. 그것으로 잠그면 공유를
 *   끊는 중에도 만들기가 끝나 버린다.
 * - 공유 대상을 바꾸는 쪽은 `FOR NO KEY UPDATE` 다. 두 요청이 함께 더해도 앞 요청이 끝난 뒤의 수로 상한을 본다. FK 검사가
 *   잡는 `FOR KEY SHARE` 는 막지 않는다.
 */

type Queryable = Pick<EntityManager, 'query'>;

/** 게시한 템플릿을 가리키는 값. 감사 로그가 쓴다. */
export interface SharedTemplateRef {
  id: string;
  publishVersion: number;
}

/** 게시할 때 쓰는 값. 정의는 최신 승인 버전에서 읽은 것이다. */
export interface SharedTemplatePublication {
  procedureBookId: string;
  workspaceId: string;
  userId: string;
  name: string;
  description: string | null;
  approvedVersion: number;
  definition: ProcedureBookDefinition;
}

/** 절차집을 만들 때 읽는 값. 정의는 저장된 그대로라 다시 정규화한 뒤에 쓴다. */
export interface UsableSharedTemplate extends SharedTemplateRef {
  name: string;
  definition: unknown;
}

/** INSERT 와 UPDATE 가 같은 순서로 쓰는 매개변수. 목록이 정의를 읽지 않도록 세 열을 정의에서 함께 계산한다. */
function publicationParams(publication: SharedTemplatePublication): unknown[] {
  const { definition } = publication;
  return [
    publication.procedureBookId,
    publication.workspaceId,
    publication.name,
    publication.description,
    publication.approvedVersion,
    JSON.stringify(definition),
    procedureBookServices(definition),
    procedureBookWorkflowLabels(definition.tools.map((tool) => tool.binding)),
    definition.tools.some(searchesKnowledgeBase),
    publication.userId,
  ];
}

/**
 * 처음 게시한다. 게시 버전은 1 이다.
 *
 * 그 절차집의 템플릿이 이미 있으면 아무것도 쓰지 않고 `null` 이다. 부분 UNIQUE 가 겹친 요청 가운데 하나만 받는다. 위반을
 * 예외로 받으면 트랜잭션이 중단돼 지금 게시 버전을 읽을 수 없어서 `ON CONFLICT DO NOTHING` 을 쓴다.
 */
export async function insertSharedTemplate(
  manager: Queryable,
  publication: SharedTemplatePublication,
): Promise<SharedTemplateRef | null> {
  const rows: SharedTemplateRef[] = await manager.query(
    `INSERT INTO procedure_book_shared_template
       (procedure_book_id, workspace_id, name, description, approved_version,
        definition, services, workflow_labels, uses_knowledge_base, published_by,
        publish_version, published_at)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::text[], $8::text[], $9, $10, 1, now())
     ON CONFLICT (procedure_book_id) WHERE procedure_book_id IS NOT NULL DO NOTHING
     RETURNING id, publish_version AS "publishVersion"`,
    publicationParams(publication),
  );
  return rows[0] ?? null;
}

/**
 * 다시 게시한다. 정의 · 이름 · 설명을 바꾸고 게시 버전을 1 올린다. 지금 게시 버전이 `expectedPublishVersion` 이 아니거나
 * 템플릿이 없으면 아무것도 쓰지 않고 `null` 이다. 읽고 견준 뒤 쓰지 않으므로 겹친 요청 가운데 하나만 성공한다.
 */
export async function republishSharedTemplate(
  manager: Queryable,
  publication: SharedTemplatePublication,
  expectedPublishVersion: number,
): Promise<SharedTemplateRef | null> {
  const rows = updateReturningRows<SharedTemplateRef>(
    await manager.query(
      `UPDATE procedure_book_shared_template
          SET name = $3, description = $4, approved_version = $5, definition = $6::jsonb,
              services = $7::text[], workflow_labels = $8::text[], uses_knowledge_base = $9,
              published_by = $10, publish_version = publish_version + 1,
              published_at = now(), updated_at = now()
        WHERE procedure_book_id = $1 AND workspace_id = $2 AND publish_version = $11
        RETURNING id, publish_version AS "publishVersion"`,
      [...publicationParams(publication), expectedPublishVersion],
    ),
    `republishSharedTemplate book=${publication.procedureBookId}`,
  );
  return rows[0] ?? null;
}

/** 그 절차집의 지금 게시 버전. 게시한 적이 없거나 거뒀으면 `null` 이다. */
export async function findPublishVersionOfBook(
  manager: Queryable,
  procedureBookId: string,
): Promise<number | null> {
  const rows: Array<{ publishVersion: number }> = await manager.query(
    `SELECT publish_version AS "publishVersion"
       FROM procedure_book_shared_template
      WHERE procedure_book_id = $1`,
    [procedureBookId],
  );
  return rows[0]?.publishVersion ?? null;
}

/** 공유 대상을 바꾸려고 지금 워크스페이스가 게시한 템플릿을 잠근다. 없으면 404 다. */
export async function lockPublishedTemplate(
  manager: Queryable,
  templateId: string,
  workspaceId: string,
): Promise<void> {
  const rows: Array<{ id: string }> = await manager.query(
    `SELECT id
       FROM procedure_book_shared_template
      WHERE id = $1 AND workspace_id = $2
        FOR NO KEY UPDATE`,
    [templateId, workspaceId],
  );
  if (rows.length === 0) throw sharedTemplateNotFound();
}

/**
 * 게시를 거둔다. 공유 대상은 함께 지워지고 이 템플릿으로 만든 절차집은 `shared_template_id` 만 빈다. 지금 워크스페이스가
 * 게시한 템플릿이 아니면 404 다. 한 문장이라 겹친 요청 가운데 하나만 성공한다.
 */
export async function deletePublishedTemplate(
  manager: Queryable,
  templateId: string,
  workspaceId: string,
): Promise<{ procedureBookId: string | null; publishVersion: number }> {
  const [deleted] = updateReturningRows<{
    procedureBookId: string | null;
    publishVersion: number;
  }>(
    await manager.query(
      `DELETE FROM procedure_book_shared_template
        WHERE id = $1 AND workspace_id = $2
        RETURNING procedure_book_id AS "procedureBookId",
                  publish_version AS "publishVersion"`,
      [templateId, workspaceId],
    ),
    `deletePublishedTemplate template=${templateId}`,
  );
  if (!deleted) throw sharedTemplateNotFound();
  return deleted;
}

/**
 * 공유받은 워크스페이스를 공유 대상에서 뺀다. 공유받은 템플릿이 아니면 404 다. 게시한 워크스페이스에는 공유 대상 행이 없어서
 * 자기 템플릿도 404 다.
 *
 * 템플릿 행을 먼저 잠근다. 같은 템플릿으로 절차집을 만드는 중이면 그 요청이 끝난 뒤에 끊는다.
 */
export async function leaveSharedTemplate(
  manager: Queryable,
  templateId: string,
  workspaceId: string,
): Promise<SharedTemplateRef> {
  const [template]: SharedTemplateRef[] = await manager.query(
    `SELECT t.id, t.publish_version AS "publishVersion"
       FROM procedure_book_shared_template t
      WHERE t.id = $1
        AND EXISTS (SELECT 1
                      FROM procedure_book_shared_template_target s
                     WHERE s.template_id = t.id AND s.workspace_id = $2)
        FOR NO KEY UPDATE OF t`,
    [templateId, workspaceId],
  );
  if (!template) throw sharedTemplateNotFound();
  // 잠금을 기다리는 동안 다른 요청이 먼저 뺐을 수 있어서 지운 행이 있는지 다시 본다.
  const left = updateReturningRows<{ template_id: string }>(
    await manager.query(
      `DELETE FROM procedure_book_shared_template_target
        WHERE template_id = $1 AND workspace_id = $2
        RETURNING template_id`,
      [templateId, workspaceId],
    ),
    `leaveSharedTemplate template=${templateId}`,
  );
  if (left.length === 0) throw sharedTemplateNotFound();
  return template;
}

/**
 * 절차집을 만들려고 공유 템플릿을 잠그고 읽는다. 지금 워크스페이스가 게시했거나 공유받은 템플릿이 아니면 404 다. 없는
 * 템플릿과 공유되지 않은 템플릿을 가르지 않는다. 근거: NERV `CLE-PLAT-DATA-REFSCOPE` 「참조의 소속」 예외 4.
 *
 * 공유 여부는 잠근 뒤에 다음 문장으로 본다. 한 문장으로 묶으면 잠금을 기다리는 동안 공유가 끊겨도 기다리기 전의 공유
 * 대상을 보고 통과한다.
 */
export async function lockUsableSharedTemplate(
  templateId: string,
  { manager, workspaceId }: { manager: Queryable; workspaceId: string },
): Promise<UsableSharedTemplate> {
  const [template]: Array<UsableSharedTemplate & { owned: boolean }> =
    await manager.query(
      `SELECT id, name, publish_version AS "publishVersion", definition,
              workspace_id = $2 AS owned
         FROM procedure_book_shared_template
        WHERE id = $1
          FOR SHARE`,
      [templateId, workspaceId],
    );
  if (!template) throw sharedTemplateNotFound();
  if (!template.owned) {
    const targets: unknown[] = await manager.query(
      `SELECT 1
         FROM procedure_book_shared_template_target
        WHERE template_id = $1 AND workspace_id = $2`,
      [templateId, workspaceId],
    );
    if (targets.length === 0) throw sharedTemplateNotFound();
  }
  return {
    id: template.id,
    name: template.name,
    publishVersion: template.publishVersion,
    definition: template.definition,
  };
}
