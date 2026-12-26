import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { updateReturningRows } from '../../../common/utils/update-returning-rows';
import type {
  SopApprovalPort,
  SopApprovalRecord,
} from '../runner/sop-runner.ports';

/** 드라이버는 시각을 `Date` 로 돌려준다. runner 에는 문자열로 넘긴다. */
type RecordRow = Omit<SopApprovalRecord, 'decidedAt'> & {
  decidedAt: Date | null;
};

const RECORD_COLUMNS = `id AS "approvalRequestId", status, close_reason AS "closeReason",
          result, decided_at AS "decidedAt",
          action_started_at IS NOT NULL AS "actionStarted"`;

const READ_SQL = `
SELECT ${RECORD_COLUMNS}
  FROM sop_approval_request
 WHERE id = $1 AND execution_id = $2`;

const CLOSE_SQL = `
UPDATE sop_approval_request
   SET status = 'closed', close_reason = $3, updated_at = now()
 WHERE id = $1 AND execution_id = $2 AND status = 'pending'
RETURNING ${RECORD_COLUMNS}`;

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

const toRecord = (row: RecordRow): SopApprovalRecord => ({
  approvalRequestId: row.approvalRequestId,
  status: row.status,
  closeReason: row.closeReason,
  result: row.result,
  decidedAt: row.decidedAt?.toISOString() ?? null,
  actionStarted: row.actionStarted,
});

/**
 * runner 의 승인 요청 포트. 근거: NERV `CLE-SOP-APPROVAL-DATA` 「승인 요청만 따로 테이블에 둔다」.
 *
 * 턴의 트랜잭션 밖에서 바로 저장한다. 턴 끝까지 미루면 그 사이 담당자가 결정하거나 정리 작업이 요청을 닫을 수 있다.
 * 다른 실행의 요청은 없는 것으로 다룬다.
 */
@Injectable()
export class SopApprovalPortFactory {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  forExecution(executionId: string): SopApprovalPort {
    const db = this.dataSource.manager;
    const read = async (
      approvalRequestId: string,
    ): Promise<SopApprovalRecord | null> => {
      const rows: RecordRow[] = await db.query(READ_SQL, [
        approvalRequestId,
        executionId,
      ]);
      return rows.length > 0 ? toRecord(rows[0]) : null;
    };
    return {
      read,
      close: async (approvalRequestId, closeReason) => {
        const [closed] = updateReturningRows<RecordRow>(
          await db.query(CLOSE_SQL, [
            approvalRequestId,
            executionId,
            closeReason,
          ]),
          `SopApprovalPort.close ${approvalRequestId}`,
        );
        return closed ? toRecord(closed) : read(approvalRequestId);
      },
      markActionStarted: async (approvalRequestId) => {
        const rows = updateReturningRows<{ id: string }>(
          await db.query(MARK_STARTED_SQL, [approvalRequestId, executionId]),
          `SopApprovalPort.markActionStarted ${approvalRequestId}`,
        );
        return rows.length > 0;
      },
    };
  }
}
