import { Logger } from '@nestjs/common';
import type { Queue } from 'bullmq';
import type { DataSource } from 'typeorm';
import type { SopApprovalNotifier } from './sop-approval-notifier';
import { SOP_APPROVAL_RECONCILE_QUEUE } from './sop-approval-reconcile.queue';
import { SopApprovalReconcileService } from './sop-approval-reconcile.service';
import type { SopApprovalSignal } from './sop-approval-signal.port';

type Answer = (sql: string, params: unknown[]) => unknown;

/** 어느 단계의 SQL 인지 가린다. 조건이 맞는지는 e2e 가 실제 DB 로 본다. */
const isExpire = (sql: string) => /SET status = 'expired'/.test(sql);
const isEnded = (sql: string) => /SELECT DISTINCT/.test(sql);
const isResend = (sql: string) => /waiting_for_input/.test(sql);
const isNotify = (sql: string) => /notified_at IS NULL/.test(sql);
const isLock = (sql: string) => /FOR SHARE/.test(sql);

function setup(answer: Answer = () => undefined) {
  const run = (sql: string, params: unknown[] = []) => {
    const reply = answer(sql, params);
    if (reply instanceof Error) return Promise.reject(reply);
    if (reply !== undefined) return Promise.resolve(reply);
    return Promise.resolve(/^\s*(UPDATE|WITH)/.test(sql) ? [[], 0] : []);
  };
  const query = jest.fn(run);
  const txQuery = jest.fn(run);
  const transaction = jest.fn((work: (m: unknown) => Promise<unknown>) =>
    work({ query: txQuery }),
  );
  const send = jest.fn((_signal: SopApprovalSignal) => Promise.resolve(true));
  const notifyCreated = jest.fn((_ids: string[]) => Promise.resolve());
  const upsertJobScheduler = jest.fn();
  const service = new SopApprovalReconcileService(
    { manager: { query }, transaction } as unknown as DataSource,
    { notifyCreated } as unknown as SopApprovalNotifier,
    { send },
    { upsertJobScheduler } as unknown as Queue,
  );
  return {
    service,
    query,
    txQuery,
    transaction,
    send,
    notifyCreated,
    upsertJobScheduler,
  };
}

const signal = (id: string): SopApprovalSignal => ({
  approvalRequestId: id,
  executionId: `exec-${id}`,
  nodeExecutionId: `node-${id}`,
});

describe('SopApprovalReconcileService', () => {
  let warned: jest.SpyInstance;

  beforeEach(() => {
    warned = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    jest.spyOn(Logger.prototype, 'log').mockImplementation();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.AI_RETRY_STATE_TTL_MINUTES;
  });

  it('분마다 도는 작업을 하나 등록한다', async () => {
    const t = setup();
    await t.service.onModuleInit();
    expect(t.upsertJobScheduler).toHaveBeenCalledWith(
      `${SOP_APPROVAL_RECONCILE_QUEUE}-every-minute`,
      { pattern: '* * * * *' },
      expect.objectContaining({
        opts: {
          removeOnComplete: { age: 24 * 60 * 60 },
          removeOnFail: { age: 7 * 24 * 60 * 60 },
        },
      }),
    );
  });

  it('만료, 닫기, 다시 신호, 빠진 알림 순서로 돈다', async () => {
    const t = setup();
    await t.service.process();

    const steps = t.query.mock.calls.map(([sql]) =>
      isExpire(sql)
        ? 'expire'
        : isEnded(sql)
          ? 'close'
          : isResend(sql)
            ? 'resend'
            : isNotify(sql)
              ? 'notify'
              : sql,
    );
    expect(steps).toEqual(['expire', 'close', 'close', 'resend', 'notify']);
  });

  it('끝난 실행마다 실행 행을 다시 확인하고 닫는다. 그 사이 재시도가 시작됐으면 닫지 않는다', async () => {
    let listed = 0;
    const t = setup((sql, params) => {
      if (isEnded(sql)) {
        listed += 1;
        return listed === 1
          ? [{ executionId: 'ended' }, { executionId: 'retried' }]
          : [];
      }
      if (isLock(sql)) return params[0] === 'ended' ? [{ id: 'ended' }] : [];
      return undefined;
    });

    await t.service.reconcile();

    expect(t.transaction).toHaveBeenCalledTimes(2);
    const closes = t.txQuery.mock.calls.filter(([sql]) => !isLock(sql));
    expect(closes.length).toBeGreaterThan(0);
    for (const [, params] of closes) expect(params).toContain('ended');
  });

  it.each([
    [undefined, 3600],
    ['30', 3600],
    ['90', 5400],
  ])(
    '멈춘 재시도 턴은 재시도 유효 시간 %s분이면 %i초가 지나야 닫는다',
    async (ttl, seconds) => {
      if (ttl !== undefined) process.env.AI_RETRY_STATE_TTL_MINUTES = ttl;
      const t = setup();

      await t.service.reconcile();

      const stale = t.query.mock.calls.filter(([sql]) => isEnded(sql))[1];
      expect(stale[1]).toContain(seconds);
    },
  );

  it('반영하지 않은 결정마다 신호를 보내고 하나가 실패해도 나머지를 보낸다', async () => {
    const t = setup((sql) =>
      isResend(sql) ? [signal('a'), signal('b')] : undefined,
    );
    t.send.mockRejectedValueOnce(new Error('redis down'));

    await t.service.reconcile();

    expect(t.send.mock.calls.map(([s]) => s)).toEqual([
      signal('a'),
      signal('b'),
    ]);
    expect(warned).toHaveBeenCalledTimes(1);
  });

  it('빠진 알림을 보낸다', async () => {
    const t = setup((sql) =>
      isNotify(sql) ? [{ id: 'a' }, { id: 'b' }] : undefined,
    );
    await t.service.reconcile();
    expect(t.notifyCreated).toHaveBeenCalledWith(['a', 'b']);
  });

  it('한 단계가 실패해도 다음 단계를 돌고 던지지 않는다', async () => {
    const t = setup((sql) => {
      if (isExpire(sql)) return new Error('db down');
      return isResend(sql) ? [signal('a')] : undefined;
    });

    await expect(t.service.reconcile()).resolves.toBeUndefined();

    expect(t.send).toHaveBeenCalledTimes(1);
    expect(warned).toHaveBeenCalledTimes(1);
  });
});
