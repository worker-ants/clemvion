import type { EntityManager, Repository } from 'typeorm';
import { isUuidShaped } from '../../../common/utils/uuid';
import type { ProcedureBook } from './entities/procedure-book.entity';
import { procedureBookNotFound } from './procedure-book-exceptions';

/** 절차집이 현재 워크스페이스에 있는지만 본다. 초안(최대 1MB)은 읽지 않는다. 없으면 404 다. */
export async function assertProcedureBookExists(
  repository: Repository<ProcedureBook>,
  id: string,
  workspaceId: string,
): Promise<void> {
  const book = await repository.findOne({
    where: { id, workspaceId },
    select: { id: true },
  });
  if (!book) throw procedureBookNotFound();
}

/**
 * `ids` 가운데 워크스페이스에 있는 절차집의 id 를 한 번에 읽는다. UUID 모양이 아닌 값은 쿼리에 넣지 않고 결과에도 없다
 * (`isUuidShaped`). 부르는 쪽은 결과에 없는 id 를 없는 절차집으로 다룬다.
 *
 * `query` 하나만 받는다. 노드 저장 검사가 워크플로우 행을 잠근 트랜잭션의 EntityManager 를 넘기고, 부르는 모듈은 절차집
 * 엔티티를 등록하지 않는다.
 */
export async function loadExistingProcedureBookIds(
  runner: Pick<EntityManager, 'query'>,
  workspaceId: string,
  ids: Iterable<string>,
): Promise<Set<string>> {
  const valid = [...new Set(ids)].filter(isUuidShaped);
  if (valid.length === 0) return new Set();
  const rows: Array<{ id: string }> = await runner.query(
    `SELECT id
       FROM procedure_book
      WHERE id = ANY($1::uuid[]) AND workspace_id = $2`,
    [valid, workspaceId],
  );
  return new Set(rows.map((r) => r.id));
}
