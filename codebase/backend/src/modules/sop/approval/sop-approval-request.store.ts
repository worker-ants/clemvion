/**
 * 고객 요청 승인을 저장하고 닫는다. 근거: NERV `CLE-SOP-APPROVAL` 「저장과 반영」 · 「대화가 끝날 때」,
 * `CLE-SOP-APPROVAL-DATA` 「상태」 · 「실행 시작 표시」.
 *
 * 요청 행을 바꾸는 SQL 은 여기에만 둔다. 여러 서버의 결정 · 만료 · 닫기가 겹치므로 상태는 지금 상태를 조건으로 건
 * UPDATE 로만 바꾼다. 먼저 저장된 쪽이 이긴다. 시각은 DB 시각을 쓴다.
 *
 * 함수는 트랜잭션을 열지 않는다. 호출자의 트랜잭션에서 부를 함수와 트랜잭션 밖에서 바로 커밋해야 하는 함수가 섞여 있으므로
 * 어느 쪽인지 바꾸는 함수마다 적는다.
 */
import type { EntityManager } from 'typeorm';
import { updateReturningRows } from '../../../common/utils/update-returning-rows';
import type { SopApprovalRecord } from '../runner/sop-runner.ports';
import type {
  SopApprovalCloseReason,
  SopApprovalRequested,
  SopApprovalResult,
  SopApprovalSettled,
  SopApprovalStatus,
  SopApproverRole,
} from '../runner/sop-runner.types';
import { actionKeyString } from '../tool/sop-tool-keys';
import { redactSopApprovalAction } from './sop-approval-redact';
import {
  sopApprovalEndedExecutionSql,
  sopApprovalHoldSql,
  sopApprovalOpenSql,
  sopApprovalUnappliedSql,
} from './sop-approval-request.conditions';
import type { SopApprovalSignal } from './sop-approval-signal.port';

/** 원시 SQL 만 쓴다. 서비스는 `DataSource.manager` 나 트랜잭션의 manager 를 넘긴다. */
export type SopApprovalDb = Pick<EntityManager, 'query'>;

/* ─────────── 턴 저장 ─────────── */

export interface SopApprovalTurnWrite {
  executionId: string;
  nodeExecutionId: string;
  nodeId: string;
  workspaceId: string;
  dryRun: boolean;
  requested: SopApprovalRequested[];
  settled: SopApprovalSettled[];
  /** 이 턴으로 노드가 끝나면 남은 요청을 `session_ended` 로 닫는다 */
  nodeEnded: boolean;
}

/**
 * 거절과 만료의 `result` 는 비워 둔다. 닫으면서 `result` 를 채운 행은 바꾸지 않는다. 그때는 담당자에게 이미 실행하지
 * 않았다고 보였다.
 *
 * 실행이 실패했거나 결과를 모르는 채로 반영한 행은 다시 고칠 수 있다. 실행한 뒤 응답 작성이 실패한 턴을 재시도하면 같은
 * 실행 키로 다시 불러 새 결과를 얻는다. 이미 성공한 결과는 바꾸지 않는다.
 */
const SETTLE_SQL = `
UPDATE sop_approval_request ar
   SET applied_at = now(),
       result = CASE WHEN ar.status = 'approved' THEN $3::varchar ELSE NULL END,
       updated_at = now()
 WHERE ar.id = $1 AND ar.execution_id = $2
   AND (${sopApprovalUnappliedSql('ar')}
        OR (ar.applied_at IS NOT NULL AND ar.result IN ('failed', 'unknown')))`;

/** 새 요청에서 값을 정하는 컬럼과 그 값. 나머지 컬럼은 DB 기본값(`now()` 이거나 비움)이다. */
const REQUEST_VALUES: Readonly<Record<string, string>> = {
  id: '$1',
  execution_id: '$2',
  node_execution_id: '$3',
  node_id: '$4',
  procedure_book_id: '$5',
  workspace_id: '$6',
  book_version: '$7',
  case_id: '$8',
  action_id: '$9',
  action: '$10::jsonb',
  approver_role: '$11',
  dry_run: '$12',
  status: `'pending'`,
  expires_at: 'now() + make_interval(hours => $13::int)',
};

/** 새 요청에서 비우거나 지금 시각으로 두는 컬럼 */
const REQUEST_DEFAULTS = [
  'action_started_at',
  'result',
  'close_reason',
  'notified_at',
  'decided_by',
  'decided_at',
  'memo',
  'customer_message',
  'applied_at',
  'created_at',
  'updated_at',
] as const;

/**
 * 닫힌 행을 다시 쓸 때 새로 만든 행과 같게 하는 컬럼. `EXCLUDED` 에는 INSERT 에 적지 않은 컬럼의 기본값이 들어 있다.
 * 컬럼을 더하고 빠뜨리면 앞선 요청의 값이 새 요청에 남으므로 단위 테스트가 엔티티의 컬럼과 견준다.
 */
export const SOP_APPROVAL_REWRITTEN_COLUMNS: readonly string[] = [
  ...Object.keys(REQUEST_VALUES).filter((column) => column !== 'id'),
  ...REQUEST_DEFAULTS,
];

/** 노드를 처음부터 다시 실행하면 앞서 닫은 요청과 ID 가 같을 수 있다. 닫힌 행만 다시 쓰고 나머지는 그대로 둔다. */
const REQUEST_SQL = `
INSERT INTO sop_approval_request
  (${Object.keys(REQUEST_VALUES).join(', ')})
VALUES (${Object.values(REQUEST_VALUES).join(', ')})
ON CONFLICT (id) DO UPDATE
   SET ${SOP_APPROVAL_REWRITTEN_COLUMNS.map((column) => `${column} = EXCLUDED.${column}`).join(',\n       ')}
 WHERE sop_approval_request.status = 'closed'
RETURNING id`;

/** 재구동과 재시도는 새 노드 실행 행을 만든다. 남은 요청이 지금 노드 실행을 가리켜야 재시도가 다시 열 수 있다. */
const ALIGN_SQL = `
UPDATE sop_approval_request ar
   SET node_execution_id = $3, updated_at = now()
 WHERE ar.execution_id = $1 AND ar.node_id = $2 AND ar.node_execution_id <> $3
   AND ${sopApprovalOpenSql('ar')}`;

/**
 * 한 턴의 승인 요청을 저장한다. 노드 실행을 저장하는 트랜잭션에서 부른다. 결정 반영(`applied_at` · `result`) → 새 요청 →
 * 남은 요청의 노드 실행 맞추기 → `nodeEnded` 면 닫기 순서다. 돌려주는 것은 커밋한 뒤 알림을 보낼 요청 ID 다. 시험 실행과
 * 이 턴에 닫은 요청은 뺀다.
 */
export async function saveSopApprovalTurn(
  manager: SopApprovalDb,
  write: SopApprovalTurnWrite,
): Promise<{ createdIds: string[] }> {
  const { executionId, nodeExecutionId, nodeId } = write;
  for (const settled of write.settled) {
    await manager.query(SETTLE_SQL, [
      settled.approvalRequestId,
      executionId,
      settled.result,
    ]);
  }
  const createdIds: string[] = [];
  for (const request of write.requested) {
    const rows: { id: string }[] = await manager.query(REQUEST_SQL, [
      request.approvalRequestId,
      executionId,
      nodeExecutionId,
      nodeId,
      request.bookId,
      write.workspaceId,
      request.bookVersion,
      request.caseId,
      request.actionId,
      JSON.stringify(redactSopApprovalAction(request.action)),
      request.approverRole,
      write.dryRun,
      request.timeoutHours,
    ]);
    createdIds.push(...rows.map(({ id }) => id));
  }
  await manager.query(ALIGN_SQL, [executionId, nodeId, nodeExecutionId]);
  if (write.nodeEnded) {
    await closeOpenSopApprovals(manager, nodeScope(executionId, nodeId), {
      closeReason: 'session_ended',
    });
    return { createdIds: [] };
  }
  return { createdIds: write.dryRun ? [] : createdIds };
}

/* ─────────── 닫기 ─────────── */

/** 닫을 요청의 범위. `where` 는 별칭 `ar` 의 조건이고 자리 표시자는 `params` 를 `$1` 부터 가리킨다. */
interface CloseScope {
  where: string;
  params: readonly unknown[];
}

const nodeScope = (executionId: string, nodeId: string): CloseScope => ({
  where: 'ar.execution_id = $1 AND ar.node_id = $2',
  params: [executionId, nodeId],
});

/** 이미 실행을 시작했을 수 있는 요청 */
interface StartedRow {
  id: string;
  executionId: string;
  nodeId: string;
  caseId: string;
  actionId: string;
}

/**
 * 범위 안의 남은 요청을 닫고 닫은 수를 돌려준다.
 *
 * `pending` 을 먼저 닫는다. 그 사이 담당자가 결정했으면 이 UPDATE 는 그 행을 건너뛰고 다음 UPDATE 가 결정된 행으로
 * 처리한다. `not_applied` 는 실행 시작 표시가 비어 있을 때만 적는다. 그래서 `not_applied` 로 닫은 요청의 쓰기가 뒤늦게
 * 나가지 않는다.
 */
async function closeOpenSopApprovals(
  manager: SopApprovalDb,
  scope: CloseScope,
  { closeReason }: { closeReason: SopApprovalCloseReason },
): Promise<number> {
  const params = [...scope.params];
  const pending = updateReturningRows<{ id: string }>(
    await manager.query(
      `UPDATE sop_approval_request ar
          SET status = 'closed', close_reason = $${params.length + 1}, updated_at = now()
        WHERE ${scope.where} AND ar.status = 'pending'
        RETURNING ar.id`,
      [...params, closeReason],
    ),
    'closeOpenSopApprovals pending',
  );
  const notApplied = updateReturningRows<{ id: string }>(
    await manager.query(
      `UPDATE sop_approval_request ar
          SET result = 'not_applied', updated_at = now()
        WHERE ${scope.where} AND ${sopApprovalUnappliedSql('ar')}
          AND (ar.dry_run OR ar.action_started_at IS NULL)
        RETURNING ar.id`,
      params,
    ),
    'closeOpenSopApprovals not_applied',
  );
  const started: StartedRow[] = await manager.query(
    `SELECT ar.id, ar.execution_id AS "executionId", ar.node_id AS "nodeId",
            ar.case_id AS "caseId", ar.action_id AS "actionId"
       FROM sop_approval_request ar
      WHERE ${scope.where} AND ${sopApprovalUnappliedSql('ar')}
      ORDER BY ar.id
        FOR UPDATE OF ar`,
    params,
  );
  if (started.length > 0) {
    await manager.query(CLOSE_STARTED_SQL, [
      started.map(({ id }) => id),
      started.map((row) =>
        actionKeyString({
          executionId: row.executionId,
          nodeId: row.nodeId,
          caseId: row.caseId,
          pendingActionId: row.actionId,
        }),
      ),
    ]);
  }
  return pending.length + notApplied.length + started.length;
}

/** 실행을 시작한 요청의 결과는 호출 기록으로 정한다. 기록이 없거나 끝나지 않았으면 나갔는지 알 수 없다. */
const CLOSE_STARTED_SQL = `
UPDATE sop_approval_request ar
   SET result = CASE
         (SELECT call.state FROM sop_tool_call call
           WHERE call.workspace_id = ar.workspace_id AND call.action_key = started.action_key)
         WHEN 'succeeded' THEN 'executed'
         WHEN 'not_executed' THEN 'failed'
         ELSE 'unknown' END,
       updated_at = now()
  FROM unnest($1::uuid[], $2::text[]) AS started(id, action_key)
 WHERE ar.id = started.id AND ${sopApprovalUnappliedSql('ar')}`;

/** 노드가 끝나는 저장의 트랜잭션에서 그 노드의 남은 요청을 `session_ended` 로 닫는다. 노드 실행이 없으면 0 이다. */
export async function closeSopApprovalsForNodeEnd(
  manager: SopApprovalDb,
  target: { executionId: string; nodeExecutionId: string },
): Promise<number> {
  const rows: { nodeId: string }[] = await manager.query(
    `SELECT ne.node_id::text AS "nodeId" FROM node_execution ne
      WHERE ne.id = $1 AND ne.execution_id = $2`,
    [target.nodeExecutionId, target.executionId],
  );
  if (rows.length === 0) return 0;
  const [{ nodeId }] = rows;
  await manager.query(ALIGN_SQL, [
    target.executionId,
    nodeId,
    target.nodeExecutionId,
  ]);
  return closeOpenSopApprovals(manager, nodeScope(target.executionId, nodeId), {
    closeReason: 'session_ended',
  });
}

/**
 * 노드가 끝나는 저장을 거치지 않고 끝난 실행의 남은 요청을 `execution_ended` 로 닫는다. 노드를 처음부터 다시 실행할 때는
 * `nodeId` 를 주어 그 노드의 요청만 닫는다. 호출자의 트랜잭션에서 부른다.
 */
export async function closeSopApprovalsForExecutionEnd(
  manager: SopApprovalDb,
  executionId: string,
  nodeId?: string,
): Promise<number> {
  const scope: CloseScope =
    nodeId === undefined
      ? { where: 'ar.execution_id = $1', params: [executionId] }
      : nodeScope(executionId, nodeId);
  return closeOpenSopApprovals(manager, scope, {
    closeReason: 'execution_ended',
  });
}

/**
 * `staleSeconds` 동안 바뀌지 않은 남은 요청만 `execution_ended` 로 닫는다. 재시도 턴이 돌다 멈춘 실행에 쓴다. 호출자의
 * 트랜잭션에서 부른다.
 */
export async function closeStaleSopApprovals(
  manager: SopApprovalDb,
  target: { executionId: string; staleSeconds: number },
): Promise<number> {
  return closeOpenSopApprovals(
    manager,
    {
      where:
        'ar.execution_id = $1 AND ar.updated_at < now() - make_interval(secs => $2::int)',
      params: [target.executionId, target.staleSeconds],
    },
    { closeReason: 'execution_ended' },
  );
}

/* ─────────── 다시 열기 ─────────── */

/**
 * 재시도하는 노드 실행이 끝나면서 닫은 요청을 다시 연다. 재시도 턴이 실행 수준 claim 을 얻는 트랜잭션에서 부른다.
 *
 * 닫으면서 실행하지 않았거나 실패했다고 적은 결정은 실행 시작 표시도 지운다. 남겨 두면 결과를 모르는 실행으로 읽혀 역할과
 * 조건을 다시 판정하지 않는다. 성공했거나 결과를 모르는 결정은 표시를 남겨 같은 실행 키로 결과를 확인한다. 이 구분은
 * `runner/sop-approval-decision.ts` 의 `mayHaveBeenDone` 과 같아야 한다. 한쪽을 고치면 다른 쪽도 고친다.
 *
 * 닫히지 않은 요청도 새 노드 실행으로 옮기고 `updated_at` 을 지금으로 바꾼다. 정리 작업은 재시도 턴이 도는 실행에서
 * 오래 바뀌지 않은 요청을 닫으므로 옛 시각을 두면 턴이 도는 사이에 닫힌다. 돌려주는 것은 다시 연 수다.
 */
export async function reopenSopApprovalsForRetry(
  manager: SopApprovalDb,
  target: { fromNodeExecutionId: string; toNodeExecutionId: string },
): Promise<number> {
  const params = [target.fromNodeExecutionId, target.toNodeExecutionId];
  const pending = updateReturningRows<{ id: string }>(
    await manager.query(
      `UPDATE sop_approval_request
          SET status = 'pending', close_reason = NULL, node_execution_id = $2, updated_at = now()
        WHERE node_execution_id = $1 AND status = 'closed'
          AND close_reason IN ('session_ended', 'execution_ended')
        RETURNING id`,
      params,
    ),
    'reopenSopApprovalsForRetry pending',
  );
  const decided = updateReturningRows<{ id: string }>(
    await manager.query(
      `UPDATE sop_approval_request
          SET result = NULL,
              action_started_at = CASE WHEN result IN ('failed', 'not_applied') THEN NULL
                                       ELSE action_started_at END,
              node_execution_id = $2, updated_at = now()
        WHERE node_execution_id = $1 AND status IN ('approved', 'rejected', 'expired')
          AND applied_at IS NULL AND result IS NOT NULL
        RETURNING id`,
      params,
    ),
    'reopenSopApprovalsForRetry decided',
  );
  await manager.query(
    `UPDATE sop_approval_request ar
        SET node_execution_id = $2, updated_at = now()
      WHERE ar.node_execution_id = $1 AND ${sopApprovalOpenSql('ar')}`,
    params,
  );
  return pending.length + decided.length;
}

/* ─────────── 트랜잭션 밖에서 바꾸기 ─────────── */

/** runner 가 보는 행. 드라이버는 시각을 `Date` 로 돌려준다. */
export type SopApprovalRecordRow = Omit<SopApprovalRecord, 'decidedAt'> & {
  decidedAt: Date | null;
};

/** 요청 하나. 다른 실행의 요청은 없는 것으로 다룬다. */
interface RequestKey {
  id: string;
  executionId: string;
}

const RECORD_COLUMNS = `id AS "approvalRequestId", status, close_reason AS "closeReason",
          result, decided_at AS "decidedAt",
          action_started_at IS NOT NULL AS "actionStarted"`;

const CLOSE_SQL = `
UPDATE sop_approval_request
   SET status = 'closed', close_reason = $3, updated_at = now()
 WHERE id = $1 AND execution_id = $2 AND status = 'pending'
RETURNING ${RECORD_COLUMNS}`;

/**
 * `pending` 인 요청을 닫고 바꾼 행을 돌려준다. 바꾸지 못했으면 다시 읽지 않고 null 을 돌려준다.
 *
 * 턴의 트랜잭션 밖에서 바로 커밋해야 한다. 턴 끝까지 미루면 그 사이 담당자가 결정하거나 정리 작업이 요청을 닫을 수 있다.
 */
export async function closePendingSopApproval(
  db: SopApprovalDb,
  { id, executionId, reason }: RequestKey & { reason: SopApprovalCloseReason },
): Promise<SopApprovalRecordRow | null> {
  const [closed] = updateReturningRows<SopApprovalRecordRow>(
    await db.query(CLOSE_SQL, [id, executionId, reason]),
    `closePendingSopApproval ${id}`,
  );
  return closed ?? null;
}

/**
 * 닫는 쪽은 `action_started_at` 이 비어 있을 때만 `not_applied` 를 적는다. 두 UPDATE 가 겹치면 먼저 저장된 쪽이 이긴다.
 * 같은 결정을 다시 반영하는 턴이면 앞서 적은 시각을 그대로 둔다.
 *
 * 반영까지 마친 실패만 다시 부를 수 있다. 반영하기 전에 닫혀 `failed` 가 된 행은 담당자에게 이미 끝난 것으로 보였다.
 * 다시 부를 때는 결과를 `unknown` 으로 바꿔 둔다. 부르는 사이에 멈추면 앞의 실패가 이번 결과로 읽힌다.
 */
const MARK_STARTED_SQL = `
UPDATE sop_approval_request
   SET action_started_at = COALESCE(action_started_at, now()),
       result = CASE WHEN result = 'failed' THEN 'unknown' ELSE result END,
       updated_at = now()
 WHERE id = $1 AND execution_id = $2 AND status = 'approved'
   AND (result IS NULL OR (result = 'failed' AND applied_at IS NOT NULL))
RETURNING id`;

/**
 * 승인한 action 을 실행하기 시작한다고 저장한다. 저장했으면 참이다.
 *
 * 도구를 부르기 전에 커밋돼 있어야 하므로 턴의 트랜잭션 밖에서 부른다. 커밋되지 않은 표시는 요청을 닫는 쪽에 보이지 않는다.
 */
export async function markSopApprovalActionStarted(
  db: SopApprovalDb,
  { id, executionId }: RequestKey,
): Promise<boolean> {
  const rows = updateReturningRows<{ id: string }>(
    await db.query(MARK_STARTED_SQL, [id, executionId]),
    `markSopApprovalActionStarted ${id}`,
  );
  return rows.length > 0;
}

/** 같은 행을 다른 트랜잭션이 고치고 있으면 다음 분에 다시 본다. */
const EXPIRE_SQL = `
UPDATE sop_approval_request ar
   SET status = 'expired', updated_at = now()
 WHERE ar.status = 'pending' AND ar.id IN (
   SELECT due.id FROM sop_approval_request due
    WHERE due.status = 'pending' AND due.expires_at <= now()
    ORDER BY due.expires_at
    LIMIT $1
    FOR UPDATE SKIP LOCKED)
RETURNING ar.id`;

/** 시한이 지난 요청을 `limit` 건까지 만료로 바꾸고 바꾼 수를 돌려준다. 트랜잭션 밖에서 바로 커밋한다. */
export async function expireDueSopApprovals(
  db: SopApprovalDb,
  limit: number,
): Promise<number> {
  return updateReturningRows<{ id: string }>(
    await db.query(EXPIRE_SQL, [limit]),
    'expireDueSopApprovals',
  ).length;
}

export interface SopApprovalDecisionWrite {
  id: string;
  bookId: string;
  workspaceId: string;
  /** 담당자의 역할을 확인할 때 읽은 값 */
  approverRole: SopApproverRole;
  status: Extract<SopApprovalStatus, 'approved' | 'rejected'>;
  decidedBy: string;
  memo: string | null;
  customerMessage: string | null;
}

/**
 * 결정의 조건을 UPDATE 하나로 판정한다. 두 사람이 함께 결정하거나 정리 작업이 만료로 바꾸는 순간과 겹쳐도 먼저 저장된
 * 쪽만 남는다. `approver_role` 은 역할을 확인한 값과 같아야 한다. 그 사이 닫힌 행이 새 요청으로 바뀌었을 수 있다.
 */
const DECIDE_SQL = `
UPDATE sop_approval_request ar
   SET status = $5, decided_by = $6, decided_at = now(), memo = $7, customer_message = $8,
       updated_at = now()
 WHERE ar.id = $1 AND ar.procedure_book_id = $2 AND ar.workspace_id = $3
   AND ar.approver_role = $4 AND ar.status = 'pending' AND ar.expires_at > now()
   AND NOT EXISTS (
     SELECT 1 FROM execution e
      WHERE e.id = ar.execution_id AND ${sopApprovalEndedExecutionSql('e')})
RETURNING ar.execution_id AS "executionId", ar.node_execution_id AS "nodeExecutionId"`;

/** 재개 신호를 보낼 곳 */
type SopApprovalSignalTarget = Omit<SopApprovalSignal, 'approvalRequestId'>;

/**
 * 담당자의 결정을 저장하고 재개 신호를 보낼 곳을 돌려준다. 결정할 수 없는 요청이면 null 이다. 신호를 보내기 전에 결정이
 * 커밋돼 있어야 하므로 트랜잭션 밖에서 부른다.
 */
export async function decideSopApproval(
  db: SopApprovalDb,
  decision: SopApprovalDecisionWrite,
): Promise<SopApprovalSignalTarget | null> {
  const [saved] = updateReturningRows<SopApprovalSignalTarget>(
    await db.query(DECIDE_SQL, [
      decision.id,
      decision.bookId,
      decision.workspaceId,
      decision.approverRole,
      decision.status,
      decision.decidedBy,
      decision.memo,
      decision.customerMessage,
    ]),
    `decideSopApproval ${decision.id}`,
  );
  return saved ?? null;
}

const MARK_NOTIFIED_SQL = `
UPDATE sop_approval_request
   SET notified_at = now(), updated_at = now()
 WHERE id = $1 AND notified_at IS NULL`;

/** 알림을 보냈다고 적는다. 보낸 뒤 바로 커밋되게 트랜잭션 밖에서 부른다. */
export async function markSopApprovalNotified(
  db: SopApprovalDb,
  id: string,
): Promise<void> {
  await db.query(MARK_NOTIFIED_SQL, [id]);
}

/* ─────────── 읽기 ─────────── */

const READ_SQL = `
SELECT ${RECORD_COLUMNS}
  FROM sop_approval_request
 WHERE id = $1 AND execution_id = $2`;

/** 요청 행을 읽는다. 없으면 null 이다. */
export async function readSopApprovalRecord(
  db: SopApprovalDb,
  { id, executionId }: RequestKey,
): Promise<SopApprovalRecordRow | null> {
  const rows: SopApprovalRecordRow[] = await db.query(READ_SQL, [
    id,
    executionId,
  ]);
  return rows[0] ?? null;
}

/** 재개 신호를 처리할 때 쓰는 결정의 정본 */
export interface SopApprovalSignalRow {
  approvalRequestId: string;
  executionId: string;
  nodeExecutionId: string;
  nodeId: string;
  workspaceId: string;
  status: SopApprovalStatus;
  decidedAt: Date | null;
  customerMessage: string | null;
  appliedAt: Date | null;
  result: SopApprovalResult | null;
}

/** 재개 신호를 처리할 때 결정의 정본을 읽는다. 행이 없으면 null 이다. */
export async function readSopApprovalSignal(
  manager: SopApprovalDb,
  approvalRequestId: string,
): Promise<SopApprovalSignalRow | null> {
  const rows: SopApprovalSignalRow[] = await manager.query(
    `SELECT id AS "approvalRequestId", execution_id AS "executionId",
            node_execution_id AS "nodeExecutionId", node_id AS "nodeId",
            workspace_id AS "workspaceId", status, decided_at AS "decidedAt",
            customer_message AS "customerMessage", applied_at AS "appliedAt", result
       FROM sop_approval_request
      WHERE id = $1`,
    [approvalRequestId],
  );
  return rows[0] ?? null;
}

/**
 * 승인을 기다리거나 아직 반영하지 않은 결정 · 만료가 있거나 가장 늦은 반영 뒤 `graceMs` 가 지나지 않았으면 참이다. 웹채팅
 * 유휴 회수의 조회와 취소가 같은 조건을 쓴다.
 */
export async function sopApprovalHoldsExecution(
  manager: SopApprovalDb,
  executionId: string,
  graceMs: number,
): Promise<boolean> {
  const rows: { held: boolean }[] = await manager.query(
    `SELECT ${sopApprovalHoldSql({ executionId: '$1::uuid', graceMs: '$2' })} AS held`,
    [executionId, graceMs],
  );
  return rows[0]?.held === true;
}

/**
 * `since` 뒤에 이 노드 실행의 입력 대기를 결정 턴이 썼으면 참이다. 아직 반영하지 않은 결정 · 만료와 `since` 뒤에 반영한 것을
 * 센다. 노드 실행이 이미 끝났으면 거짓이다. 같은 대기로 온 고객 입력을 결정 턴 다음 차례로 미룰지 정할 때 쓴다.
 */
export async function sopApprovalTookWait(
  manager: SopApprovalDb,
  nodeExecutionId: string,
  since: Date,
): Promise<boolean> {
  const rows: { took: boolean }[] = await manager.query(
    `SELECT EXISTS (
       SELECT 1
         FROM sop_approval_request ar
         JOIN node_execution ne ON ne.id = ar.node_execution_id
        WHERE ar.node_execution_id = $1
          AND ne.status IN ('running', 'waiting_for_input')
          AND (${sopApprovalUnappliedSql('ar')} OR ar.applied_at >= $2)
     ) AS took`,
    [nodeExecutionId, since],
  );
  return rows[0]?.took === true;
}

/** 절차집에 남은 요청의 수. 하나라도 있으면 절차집을 지우지 못한다. */
export async function countOpenSopApprovalRequests(
  manager: SopApprovalDb,
  book: { bookId: string; workspaceId: string },
): Promise<number> {
  const rows: { count: number }[] = await manager.query(
    `SELECT count(*)::int AS count
       FROM sop_approval_request ar
      WHERE ar.procedure_book_id = $1 AND ar.workspace_id = $2
        AND ${sopApprovalOpenSql('ar')}`,
    [book.bookId, book.workspaceId],
  );
  return rows[0].count;
}
