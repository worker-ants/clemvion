import { describe, it, expect, beforeEach, afterEach } from '@jest/globals';
import { Queue, QueueEvents, Worker } from 'bullmq';
import { randomUUID } from 'node:crypto';

import { ContinuationExecutionProcessor } from '../src/modules/execution-engine/continuation/continuation-execution.processor';
import type { ContinuationJob } from '../src/modules/execution-engine/queues/continuation-execution.queue';

/**
 * 결정 턴과 겹친 고객 입력을 미루는 동작을 실제 BullMQ · Redis 로 확인한다(NERV Task CLE-T-9DF775, 스펙
 * CLE-EXEC-WORKER-RESUME 「결정 턴과 겹친 고객 입력」).
 *
 * 단위 테스트는 `moveToDelayed` 를 mock 하므로 «미룬 작업은 재시도 횟수에 세지 않고 다시 배달된다» 는 전제를 확인하지
 * 못한다. 처리기는 `attemptsMade` 나 `stalledCounter` 가 0 이 아니면 미루지 않으므로 이 전제가 깨지면 두 번째 확인부터
 * 입력을 버린다. 엔진은 가짜로 두고 큐 이름은 테스트마다 새로 만들어 backend 워커와 겹치지 않게 한다.
 */

const connection = {
  host: process.env.REDIS_HOST ?? 'redis',
  port: Number(process.env.REDIS_PORT ?? '6379'),
  ...(process.env.REDIS_PASSWORD
    ? { password: process.env.REDIS_PASSWORD }
    : {}),
};

const JOB: ContinuationJob = {
  type: 'ai_message',
  executionId: randomUUID(),
  nodeExecutionId: randomUUID(),
  payload: { message: '안녕하세요' },
} as ContinuationJob;

describe('결정 턴과 겹친 고객 입력 (실제 Redis)', () => {
  let queue: Queue<ContinuationJob>;
  let events: QueueEvents;
  let worker: Worker<ContinuationJob>;
  let deliveries: { attemptsMade: number; stalledCounter: number }[];
  let applied: unknown[];
  /** 배달마다 차례로 쓰는 claim 결과. 다 쓰면 마지막 값을 되풀이한다. */
  let claims: boolean[];
  let tookWait: () => Promise<boolean>;

  beforeEach(async () => {
    const name = `e2e-approval-delay-${randomUUID()}`;
    deliveries = [];
    applied = [];
    tookWait = () => Promise.resolve(true);
    const engine = {
      claimResumeEntry: () =>
        Promise.resolve(claims.length > 1 ? claims.shift()! : claims[0]),
      sopApprovalTookWait: () => tookWait(),
      applyContinuation: (
        _execution: string,
        _node: string,
        input: unknown,
      ) => {
        applied.push(input);
        return Promise.resolve();
      },
    };
    const processor = new ContinuationExecutionProcessor(
      engine as never,
      {} as never,
    );
    queue = new Queue(name, { connection });
    events = new QueueEvents(name, { connection });
    await events.waitUntilReady();
    worker = new Worker(
      name,
      (job, token) => {
        const { attemptsMade, stalledCounter } = job;
        deliveries.push({ attemptsMade, stalledCounter });
        return processor.process(job, token);
      },
      { connection },
    );
    await worker.waitUntilReady();
  });

  afterEach(async () => {
    await worker.close();
    await events.close();
    await queue.obliterate({ force: true });
    await queue.close();
  });

  it('미룬 입력은 재시도 횟수를 쓰지 않고 다시 배달되어 한 번 처리된다', async () => {
    claims = [false, false, true];
    const delayed = new Promise<string>((resolve) =>
      events.once('delayed', ({ jobId }) => resolve(jobId)),
    );
    const job = await queue.add('ai_message', JOB, { attempts: 3 });

    expect(await delayed).toBe(job.id);
    expect(applied).toEqual([]);
    await job.waitUntilFinished(events, 20_000);

    const fresh = { attemptsMade: 0, stalledCounter: 0 };
    expect(deliveries).toEqual([fresh, fresh, fresh]);
    expect(applied).toEqual([{ type: 'ai_message', message: '안녕하세요' }]);
  }, 30_000);

  it('결정 턴을 확인하지 못한 입력은 재시도하고 재시도에서는 미루지 않는다', async () => {
    claims = [false];
    let lookups = 0;
    tookWait = () => {
      lookups += 1;
      return Promise.reject(new Error('db down'));
    };
    const job = await queue.add('ai_message', JOB, { attempts: 3 });

    await job.waitUntilFinished(events, 20_000);

    expect(deliveries.map(({ attemptsMade }) => attemptsMade)).toEqual([0, 1]);
    expect(lookups).toBe(1);
    expect(applied).toEqual([]);
  }, 30_000);
});
