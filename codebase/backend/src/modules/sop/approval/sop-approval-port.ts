import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import type {
  SopApprovalPort,
  SopApprovalRecord,
} from '../runner/sop-runner.ports';
import {
  closePendingSopApproval,
  markSopApprovalActionStarted,
  readSopApprovalRecord,
  type SopApprovalRecordRow,
} from './sop-approval-request.store';

/** 드라이버는 시각을 `Date` 로 돌려준다. runner 에는 문자열로 넘긴다. */
const toRecord = (row: SopApprovalRecordRow): SopApprovalRecord => ({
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
    const read = async (id: string): Promise<SopApprovalRecord | null> => {
      const row = await readSopApprovalRecord(db, { id, executionId });
      return row && toRecord(row);
    };
    return {
      read,
      close: async (id, reason) => {
        const closed = await closePendingSopApproval(db, {
          id,
          executionId,
          reason,
        });
        return closed ? toRecord(closed) : read(id);
      },
      markActionStarted: (id) =>
        markSopApprovalActionStarted(db, { id, executionId }),
    };
  }
}
