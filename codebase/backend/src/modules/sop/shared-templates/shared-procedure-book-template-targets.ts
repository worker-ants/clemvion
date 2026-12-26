import { workspaceRoleRejection } from '../../../common/constants/workspace-roles';
import {
  sharedTemplateTargetLimitExceeded,
  sharedTemplateTargetNotAllowed,
} from './shared-procedure-book-template-exceptions';
import { SHARED_TEMPLATE_TARGET_LIMIT } from './shared-procedure-book-template-limits';
import type { Queryable } from './shared-procedure-book-template-sql';

/**
 * 공유 대상의 검사와 쓰기. 근거: NERV `CLE-SOP-TEMPLATE` 「권한」 · 「API」, `CLE-PLAT-DATA-REFSCOPE` 「참조의 소속」 예외 5.
 *
 * 부르는 쪽이 템플릿 행을 잠근 트랜잭션에서 쓴다. 그래야 두 요청이 함께 더해도 상한을 넘지 않는다.
 */

export interface ShareTargetScope {
  manager: Queryable;
  templateId: string;
  /** 게시한 워크스페이스. 늘 쓸 수 있어서 공유 대상으로 주면 무시한다. */
  workspaceId: string;
  /** 공유 대상을 바꾸는 사람. 새로 더하는 대상마다 이 사람의 역할을 본다. */
  userId: string;
}

/** 실제로 바뀌는 것만 담는다. 이미 있는 대상과 없는 대상은 빠져 있다. */
export interface ShareTargetChange {
  added: string[];
  removed: string[];
}

/**
 * 견줄 수 있는 모양의 워크스페이스 ID. 대문자로 적은 UUID 도 같은 워크스페이스라서 소문자로 맞추고 겹친 값은 하나로 줄인다.
 */
function distinctIds(ids: readonly string[] | undefined): Set<string> {
  return new Set((ids ?? []).map((id) => id.toLowerCase()));
}

/**
 * 공유 대상을 바꾸고 실제로 바뀐 것을 돌려준다. 게시와 공유 대상 바꾸기가 함께 쓴다. 하나라도 어긋나면 예외를 던지고 아무것도
 * 쓰지 않는다.
 */
export async function applyShareTargetChange(
  addWorkspaceIds: readonly string[] | undefined,
  removeWorkspaceIds: readonly string[] | undefined,
  scope: ShareTargetScope,
): Promise<ShareTargetChange> {
  const change = await checkShareTargetChange(
    addWorkspaceIds,
    removeWorkspaceIds,
    scope,
  );
  await writeShareTargetChange(change, scope);
  return change;
}

/**
 * 더할 대상과 뺄 대상을 지금 공유 대상과 견줘 실제로 바뀌는 것을 고르고 상한과 역할을 본다.
 *
 * - 상한은 더하기와 빼기를 함께 적용한 뒤의 수로 본다. 역할보다 먼저 봐서 역할을 조회할 대상이 상한보다 많아지지 않는다.
 * - 역할은 새로 더하는 대상만 본다. 이미 있는 대상을 그대로 두거나 빼는 데는 대상 쪽 역할이 필요 없다.
 */
async function checkShareTargetChange(
  addWorkspaceIds: readonly string[] | undefined,
  removeWorkspaceIds: readonly string[] | undefined,
  scope: ShareTargetScope,
): Promise<ShareTargetChange> {
  const toAdd = distinctIds(addWorkspaceIds);
  toAdd.delete(scope.workspaceId.toLowerCase());
  const toRemove = distinctIds(removeWorkspaceIds);
  if (toAdd.size === 0 && toRemove.size === 0) {
    return { added: [], removed: [] };
  }

  const current = await findShareTargetIds(scope.manager, scope.templateId);
  const added = [...toAdd].filter((id) => !current.has(id));
  const removed = [...toRemove].filter((id) => current.has(id));
  if (
    current.size + added.length - removed.length >
    SHARED_TEMPLATE_TARGET_LIMIT
  ) {
    throw sharedTemplateTargetLimitExceeded();
  }
  await assertEditorOfTargets(added, scope);
  return { added, removed };
}

/** {@link checkShareTargetChange} 가 고른 것을 쓴다. */
async function writeShareTargetChange(
  { added, removed }: ShareTargetChange,
  { manager, templateId, userId }: ShareTargetScope,
): Promise<void> {
  if (removed.length > 0) {
    await manager.query(
      `DELETE FROM procedure_book_shared_template_target
        WHERE template_id = $1 AND workspace_id = ANY($2::uuid[])`,
      [templateId, removed],
    );
  }
  if (added.length > 0) {
    await manager.query(
      `INSERT INTO procedure_book_shared_template_target (template_id, workspace_id, shared_by)
       SELECT $1::uuid, added.workspace_id, $3::uuid
         FROM unnest($2::uuid[]) AS added(workspace_id)`,
      [templateId, added, userId],
    );
  }
}

async function findShareTargetIds(
  manager: Queryable,
  templateId: string,
): Promise<Set<string>> {
  const rows: Array<{ workspaceId: string }> = await manager.query(
    `SELECT workspace_id AS "workspaceId"
       FROM procedure_book_shared_template_target
      WHERE template_id = $1`,
    [templateId],
  );
  return new Set(rows.map((row) => row.workspaceId));
}

/**
 * 요청한 사람이 대상 워크스페이스마다 편집자 이상인지 한 번의 조회로 본다. 역할 가드는 지금 워크스페이스만 보므로 여기서
 * 확인한다. 하나라도 아니면 어긋난 것을 모두 모아 422 로 거절한다. 조회에 없는 ID 는 없는 워크스페이스거나 속하지 않은
 * 워크스페이스다. 둘은 가르지 않는다.
 *
 * 워크스페이스 행에 FK 검사와 같은 잠금을 먼저 건다. 지우는 중인 워크스페이스는 기다린 뒤 결과에서 빠지므로 FK 위반이 나지
 * 않는다. 여러 행은 ID 순서로 잠근다.
 */
async function assertEditorOfTargets(
  targetIds: readonly string[],
  { manager, userId }: ShareTargetScope,
): Promise<void> {
  if (targetIds.length === 0) return;
  const rows: Array<{ workspaceId: string; role: string }> =
    await manager.query(
      `SELECT w.id AS "workspaceId", m.role
         FROM workspace w
         JOIN workspace_member m ON m.workspace_id = w.id AND m.user_id = $2
        WHERE w.id = ANY($1::uuid[])
        ORDER BY w.id
          FOR KEY SHARE OF w`,
      [targetIds, userId],
    );
  const roles = new Map(rows.map((row) => [row.workspaceId, row.role]));
  const rejected = targetIds.filter(
    (id) => workspaceRoleRejection(roles.get(id) ?? null, ['editor']) !== null,
  );
  if (rejected.length > 0) throw sharedTemplateTargetNotAllowed(rejected);
}
