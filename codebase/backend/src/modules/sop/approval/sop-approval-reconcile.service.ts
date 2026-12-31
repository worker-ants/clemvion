import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, type EntityManager } from 'typeorm';
import { processInBatches } from '../../../common/utils/process-in-batches';
import { updateReturningRows } from '../../../common/utils/update-returning-rows';
import { resolveRetryStateTtlMinutes } from '../../../nodes/ai/shared/retry-state-ttl';
import { retryingLastTurnSql } from '../../executions/utils';
import { SopApprovalNotifier } from './sop-approval-notifier';
import {
  SOP_APPROVAL_NOTIFY_DELAY_SECONDS,
  SOP_APPROVAL_RECONCILE_BATCH_LIMIT,
  SOP_APPROVAL_RECONCILE_QUEUE,
  SOP_APPROVAL_STALE_RETRY_MIN_SECONDS,
} from './sop-approval-reconcile.queue';
import {
  sopApprovalEndedExecutionSql,
  sopApprovalOpenSql,
  sopApprovalUnappliedSql,
} from './sop-approval-request.conditions';
import {
  closeSopApprovalsForExecutionEnd,
  closeStaleSopApprovals,
} from './sop-approval-request.store';
import {
  SOP_APPROVAL_SIGNAL,
  type SopApprovalSignal,
  type SopApprovalSignalPort,
} from './sop-approval-signal.port';

const RECONCILE_JOB = 'reconcile-sop-approval-requests';
const REMOVE_ON_COMPLETE_AGE_SEC = 24 * 60 * 60;
const REMOVE_ON_FAIL_AGE_SEC = 7 * 24 * 60 * 60;
const RECONCILE_CONCURRENCY = 10;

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

const ENDED_SQL = `
SELECT DISTINCT ar.execution_id AS "executionId"
  FROM sop_approval_request ar
  JOIN execution e ON e.id = ar.execution_id
 WHERE ${sopApprovalOpenSql('ar')} AND ${sopApprovalEndedExecutionSql('e')}
 LIMIT $1`;

/** 재시도 턴이 도는 중이거나 그 도중에 서버가 멈춘 실행. 고를 때와 잠근 뒤 다시 확인할 때 같은 식을 쓴다. */
const RETRYING_SQL = retryingLastTurnSql('e');

const STALE_SQL = `
SELECT DISTINCT ar.execution_id AS "executionId"
  FROM sop_approval_request ar
  JOIN execution e ON e.id = ar.execution_id
 WHERE ${sopApprovalOpenSql('ar')} AND ${RETRYING_SQL}
   AND ar.updated_at < now() - make_interval(secs => $2::int)
 LIMIT $1`;

const RESEND_SQL = `
SELECT ar.id AS "approvalRequestId", ar.execution_id AS "executionId",
       ar.node_execution_id AS "nodeExecutionId"
  FROM sop_approval_request ar
  JOIN execution e ON e.id = ar.execution_id
 WHERE ${sopApprovalUnappliedSql('ar')} AND e.status = 'waiting_for_input'
 ORDER BY ar.updated_at, ar.id
 LIMIT $1`;

const UNNOTIFIED_SQL = `
SELECT ar.id
  FROM sop_approval_request ar
 WHERE ar.status = 'pending' AND NOT ar.dry_run AND ar.notified_at IS NULL
   AND ar.created_at < now() - make_interval(secs => $2::int)
 ORDER BY ar.created_at, ar.id
 LIMIT $1`;

/**
 * 고객 요청 승인의 정리 작업. 근거: NERV `CLE-SOP-APPROVAL-DATA` 「정리 작업」.
 *
 * 매분 시한이 지난 요청을 만료로 바꾸고, 끝난 실행에 남은 요청을 닫고, 반영하지 않은 결정의 재개 신호를 다시 넣고, 빠진
 * 알림을 보낸다. 서버가 여럿이어도 스케줄러 항목은 하나이고 상태는 모두 조건부 UPDATE 로 바꾼다. 한 단계가 실패해도
 * 나머지를 돌고 다음 분에 다시 시도한다.
 */
@Processor(SOP_APPROVAL_RECONCILE_QUEUE, { concurrency: 1 })
export class SopApprovalReconcileService
  extends WorkerHost
  implements OnModuleInit
{
  private readonly logger = new Logger(SopApprovalReconcileService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly notifier: SopApprovalNotifier,
    @Inject(SOP_APPROVAL_SIGNAL) private readonly signal: SopApprovalSignalPort,
    @InjectQueue(SOP_APPROVAL_RECONCILE_QUEUE) private readonly queue: Queue,
  ) {
    super();
  }

  async onModuleInit(): Promise<void> {
    await this.queue.upsertJobScheduler(
      `${SOP_APPROVAL_RECONCILE_QUEUE}-every-minute`,
      { pattern: '* * * * *' },
      {
        name: RECONCILE_JOB,
        opts: {
          removeOnComplete: { age: REMOVE_ON_COMPLETE_AGE_SEC },
          removeOnFail: { age: REMOVE_ON_FAIL_AGE_SEC },
        },
      },
    );
  }

  async process(): Promise<void> {
    await this.reconcile();
  }

  async reconcile(): Promise<void> {
    const counts = {
      expired: await this.step('expire', () => this.expireDue()),
      closed: await this.step('close', () => this.closeEnded()),
      staleClosed: await this.step('close-stale', () => this.closeStale()),
      resent: await this.step('resend', () => this.resendSignals()),
      notified: await this.step('notify', () => this.notifyMissing()),
    };
    if (Object.values(counts).some((count) => count > 0)) {
      this.logger.log(`sop approval reconcile: ${JSON.stringify(counts)}`);
    }
  }

  private async step(
    name: string,
    work: () => Promise<number>,
  ): Promise<number> {
    try {
      return await work();
    } catch (err) {
      this.warn(name, err);
      return 0;
    }
  }

  private async expireDue(): Promise<number> {
    return updateReturningRows<{ id: string }>(
      await this.dataSource.manager.query(EXPIRE_SQL, [
        SOP_APPROVAL_RECONCILE_BATCH_LIMIT,
      ]),
      'SopApprovalReconcileService.expireDue',
    ).length;
  }

  private async closeEnded(): Promise<number> {
    const rows: { executionId: string }[] = await this.dataSource.manager.query(
      ENDED_SQL,
      [SOP_APPROVAL_RECONCILE_BATCH_LIMIT],
    );
    return this.closeEach(
      rows,
      sopApprovalEndedExecutionSql('e'),
      closeSopApprovalsForExecutionEnd,
    );
  }

  private async closeStale(): Promise<number> {
    const staleSeconds = Math.max(
      SOP_APPROVAL_STALE_RETRY_MIN_SECONDS,
      Math.ceil(resolveRetryStateTtlMinutes() * 60),
    );
    const rows: { executionId: string }[] = await this.dataSource.manager.query(
      STALE_SQL,
      [SOP_APPROVAL_RECONCILE_BATCH_LIMIT, staleSeconds],
    );
    return this.closeEach(rows, RETRYING_SQL, (manager, executionId) =>
      closeStaleSopApprovals(manager, { executionId, staleSeconds }),
    );
  }

  /**
   * 고른 뒤에 재시도 턴이 시작됐을 수 있다. 실행 행을 잠그고 `condition` 을 다시 확인한 다음 닫는다.
   */
  private async closeEach(
    rows: { executionId: string }[],
    condition: string,
    close: (manager: EntityManager, executionId: string) => Promise<number>,
  ): Promise<number> {
    const closed = await processInBatches(
      rows,
      RECONCILE_CONCURRENCY,
      ({ executionId }) =>
        this.dataSource.transaction(async (manager) => {
          const held: unknown[] = await manager.query(
            `SELECT e.id FROM execution e WHERE e.id = $1 AND ${condition} FOR SHARE`,
            [executionId],
          );
          return held.length === 0 ? 0 : close(manager, executionId);
        }),
    );
    return this.sum(closed, (index) => `close ${rows[index].executionId}`);
  }

  private async resendSignals(): Promise<number> {
    const signals: SopApprovalSignal[] = await this.dataSource.manager.query(
      RESEND_SQL,
      [SOP_APPROVAL_RECONCILE_BATCH_LIMIT],
    );
    const sent = await processInBatches(
      signals,
      RECONCILE_CONCURRENCY,
      async (signal) => ((await this.signal.send(signal)) ? 1 : 0),
    );
    return this.sum(
      sent,
      (index) => `resend ${signals[index].approvalRequestId}`,
    );
  }

  private async notifyMissing(): Promise<number> {
    const rows: { id: string }[] = await this.dataSource.manager.query(
      UNNOTIFIED_SQL,
      [SOP_APPROVAL_RECONCILE_BATCH_LIMIT, SOP_APPROVAL_NOTIFY_DELAY_SECONDS],
    );
    await this.notifier.notifyCreated(rows.map((row) => row.id));
    return rows.length;
  }

  /** 성공한 수를 더하고 실패는 하나씩 기록한다. */
  private sum(
    results: PromiseSettledResult<number>[],
    describe: (index: number) => string,
  ): number {
    let total = 0;
    results.forEach((result, index) => {
      if (result.status === 'fulfilled') total += result.value;
      else this.warn(describe(index), result.reason);
    });
    return total;
  }

  private warn(what: string, error: unknown): void {
    this.logger.warn(
      `sop approval reconcile failed (${what}): ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}
