/**
 * 고객 요청 승인의 상태를 가르는 SQL 조건. 근거: NERV `CLE-SOP-APPROVAL-DATA` 「정리 작업」, `CLE-SOP-APPROVAL` 「실행 유지」.
 *
 * 정리 작업 · 결정 API · 절차집 삭제 · 웹채팅 유휴 회수가 같은 뜻으로 판정하도록 식을 여기에만 둔다. 인자는 SQL 에 그대로
 * 들어간다. 테이블 별칭과 자리 표시자만 넘기고 요청에서 온 값은 넘기지 않는다.
 */

/** 대화에 반영하지 않은 결정이나 만료. 닫으면서 `result` 를 채운 행은 들지 않는다. */
export const sopApprovalUnappliedSql = (alias: string): string =>
  `(${alias}.applied_at IS NULL AND ${alias}.result IS NULL AND ${alias}.status IN ('approved', 'rejected', 'expired'))`;

/** 남은 요청. 결정을 기다리거나 결정 · 만료를 아직 반영하지 않았다. */
export const sopApprovalOpenSql = (alias: string): string =>
  `(${alias}.status = 'pending' OR ${sopApprovalUnappliedSql(alias)})`;

/**
 * 끝난 실행. 재시도 턴이 도는 동안의 실행은 `failed` 여도 `finished_at` 이 비어 있어 들지 않는다.
 */
export const sopApprovalEndedExecutionSql = (alias: string): string =>
  `(${alias}.status IN ('completed', 'failed', 'cancelled') AND ${alias}.finished_at IS NOT NULL)`;

/**
 * 실행을 회수하지 않고 두는 조건. 남은 요청이 있거나 가장 늦은 반영 뒤로 유예가 지나지 않았다. 유예 안에 반영한 행이
 * 하나라도 있으면 가장 늦은 반영도 유예 안이다.
 */
export const sopApprovalHoldSql = (args: {
  /** 실행 ID 를 가리키는 식(`e.id` · `$1::uuid`) */
  executionId: string;
  /** 유예 밀리초를 담은 자리 표시자(`$2` · `:approvalGraceMs`) */
  graceMs: string;
}): string =>
  `EXISTS (
    SELECT 1 FROM sop_approval_request ar
     WHERE ar.execution_id = ${args.executionId}
       AND (${sopApprovalOpenSql('ar')}
            OR ar.applied_at > now() - make_interval(secs => CAST(${args.graceMs} AS double precision) / 1000)))`;
