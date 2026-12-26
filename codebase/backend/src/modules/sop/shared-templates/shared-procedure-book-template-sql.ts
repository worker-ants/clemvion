import type { EntityManager } from 'typeorm';

/** 쿼리만 보내는 자리. 트랜잭션 안에서는 그 트랜잭션의 `manager` 다. */
export type Queryable = Pick<EntityManager, 'query'>;

/**
 * 워크스페이스가 쓸 수 있는 템플릿의 ID 를 고르는 하위 질의. 게시한 템플릿과 공유받은 템플릿이다. 근거: NERV
 * `CLE-SOP-TEMPLATE` 「권한」.
 *
 * 목록 · 지금 게시 버전 · 절차집 만들기가 모두 이 조건을 쓴다. 누가 쓸 수 있는지는 여기에만 적는다. `workspaceParam` 은
 * 워크스페이스 ID 를 싣는 매개변수 자리(`$1`)다.
 */
export function usableTemplateIds(workspaceParam: `$${number}`): string {
  return `SELECT own.id
          FROM procedure_book_shared_template own
         WHERE own.workspace_id = ${workspaceParam}
        UNION ALL
        SELECT shared.template_id
          FROM procedure_book_shared_template_target shared
         WHERE shared.workspace_id = ${workspaceParam}`;
}
