import { Logger } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { DelayedError, type Job } from 'bullmq';
import {
  CONTINUATION_DELIVERY_CLAIM,
  ContinuationExecutionProcessor,
  SOP_APPROVAL_TURN_MAX_WAIT_MS,
  SOP_APPROVAL_TURN_RECHECK_MS,
} from './continuation-execution.processor';
import { ExecutionEngineService } from '../execution-engine.service';
import {
  RETRY_LAST_TURN_DELIVERY_CLAIM,
  RetryTurnService,
} from '../retry-turn.service';
import {
  continuationBackoffStrategy,
  resolveContinuationWorkerConcurrency,
  type ContinuationJob,
} from '../queues/continuation-execution.queue';

/**
 * C5 — ContinuationExecutionProcessor 단위 테스트.
 *
 * 검증 범위:
 *   1. 5개 type dispatch (continue / cancel / button_click / ai_message /
 *      ai_end_conversation) 가 ExecutionEngineService 의 대응 메서드를 호출.
 *   2. type !== 'cancel' 인 경우 claimResumeEntry=false 이면 ack-and-discard
 *      (applyContinuation 호출 없음).
 *   3. cancel 은 claimResumeEntry 체크를 건너뜀.
 *   4. default exhaustiveness guard — 알 수 없는 type 은 warn 만 하고 throw 없음.
 */

function makeJob(
  data: Omit<Partial<ContinuationJob>, 'type'> & { type: string },
  id = 'job-1',
): Job<ContinuationJob> {
  return {
    id,
    data: {
      executionId: 'exec-1',
      nodeExecutionId: 'ne-1',
      payload: undefined,
      ...data,
    } as ContinuationJob,
  } as unknown as Job<ContinuationJob>;
}

describe('ContinuationExecutionProcessor', () => {
  let processor: ContinuationExecutionProcessor;
  let engine: jest.Mocked<
    Pick<
      ExecutionEngineService,
      | 'applyContinuation'
      | 'applyCancellation'
      | 'claimResumeEntry'
      | 'claimSopApprovalEntry'
      | 'sopApprovalTookWait'
    >
  >;
  // C-1 후속 ④ — retry_last_turn 재진입은 엔진 delegator 제거 후 RetryTurnService
  // 가 직접 표면. 처리기가 본 서비스를 호출한다.
  let retry: jest.Mocked<Pick<RetryTurnService, 'applyRetryLastTurn'>>;

  beforeEach(async () => {
    const engineMock = {
      applyContinuation: jest.fn().mockResolvedValue(undefined),
      applyCancellation: jest.fn().mockResolvedValue(undefined),
      claimResumeEntry: jest.fn().mockResolvedValue(true),
      claimSopApprovalEntry: jest.fn().mockResolvedValue(true),
      sopApprovalTookWait: jest.fn().mockResolvedValue(false),
    };
    const retryMock = {
      applyRetryLastTurn: jest.fn().mockResolvedValue(undefined),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        ContinuationExecutionProcessor,
        {
          provide: ExecutionEngineService,
          useValue: engineMock,
        },
        {
          provide: RetryTurnService,
          useValue: retryMock,
        },
      ],
    }).compile();

    processor = module.get(ContinuationExecutionProcessor);
    engine = module.get(ExecutionEngineService);
    retry = module.get(RetryTurnService);
  });

  // ── idempotency guard ─────────────────────────────────────────────────────

  describe('ack-and-discard (claimResumeEntry=false)', () => {
    it.each([
      'continue',
      'button_click',
      'ai_message',
      'ai_end_conversation',
    ] as const)(
      'type=%s — ack-and-discard when claimResumeEntry fails (이미 claim/terminal)',
      async (type) => {
        engine.claimResumeEntry.mockResolvedValueOnce(false);
        await processor.process(makeJob({ type }));
        expect(engine.applyContinuation).not.toHaveBeenCalled();
        expect(engine.applyCancellation).not.toHaveBeenCalled();
      },
    );

    it('cancel skips claimResumeEntry check entirely', async () => {
      await processor.process(makeJob({ type: 'cancel' }));
      expect(engine.claimResumeEntry).not.toHaveBeenCalled();
      expect(engine.applyCancellation).toHaveBeenCalledWith('exec-1');
    });
  });

  // ── 배달 claim 표 (CLE-T-ZZ9TKQ) ──────────────────────────────────────────

  describe('CONTINUATION_DELIVERY_CLAIM', () => {
    // 표가 claim 방식을 정하는 단일 지점이다. 값을 바꾸면 이 단언이 먼저 깨진다.
    it('타입마다 claim 방식을 정하고 retry_last_turn 은 재시도 서비스의 자체 claim 을 가리킨다', () => {
      expect(CONTINUATION_DELIVERY_CLAIM).toEqual({
        continue: 'resume-entry',
        button_click: 'resume-entry',
        ai_message: 'resume-entry',
        ai_end_conversation: 'resume-entry',
        sop_approval: 'resume-entry',
        cancel: 'none',
        retry_last_turn: RETRY_LAST_TURN_DELIVERY_CLAIM,
      });
      expect(Object.isFrozen(CONTINUATION_DELIVERY_CLAIM)).toBe(true);
    });

    it.each([
      'continue',
      'button_click',
      'ai_message',
      'ai_end_conversation',
    ] as const)(
      'type=%s 는 처리 전에 claimResumeEntry 로 재개 진입을 얻는다',
      async (type) => {
        await processor.process(makeJob({ type }));
        expect(engine.claimResumeEntry).toHaveBeenCalledTimes(1);
        expect(engine.claimResumeEntry).toHaveBeenCalledWith('exec-1', 'ne-1');
      },
    );

    // 표에 없는 타입(롤링 배포 중 다른 버전이 넣은 job)은 처리할 분기가 없다.
    // claim 하면 대기 행을 running 으로 바꿔 놓고 끝나서 그 행이 멈춘다.
    it('표에 없는 타입은 claimResumeEntry 를 부르지 않는다', async () => {
      await processor.process(makeJob({ type: 'unknown_future_type' }));
      expect(engine.claimResumeEntry).not.toHaveBeenCalled();
    });
  });

  // ── dispatch table ────────────────────────────────────────────────────────

  describe('continue dispatch', () => {
    it('calls applyContinuation with executionId, nodeExecutionId, payload', async () => {
      const payload = { type: 'form_submitted', formData: { answer: 42 } };
      await processor.process(makeJob({ type: 'continue', payload }));
      expect(engine.applyContinuation).toHaveBeenCalledWith(
        'exec-1',
        'ne-1',
        payload,
      );
    });

    it('passes undefined payload when absent', async () => {
      await processor.process(
        makeJob({ type: 'continue', payload: undefined }),
      );
      expect(engine.applyContinuation).toHaveBeenCalledWith(
        'exec-1',
        'ne-1',
        undefined,
      );
    });
  });

  describe('cancel dispatch', () => {
    it('calls applyCancellation with executionId (await — Phase B PR-B1: async)', async () => {
      await processor.process(makeJob({ type: 'cancel' }));
      expect(engine.applyCancellation).toHaveBeenCalledWith('exec-1');
    });
  });

  describe('button_click dispatch', () => {
    it('calls applyContinuation with button_click payload wrapping buttonId', async () => {
      await processor.process(
        makeJob({ type: 'button_click', payload: { buttonId: 'btn-yes' } }),
      );
      expect(engine.applyContinuation).toHaveBeenCalledWith('exec-1', 'ne-1', {
        type: 'button_click',
        buttonId: 'btn-yes',
      });
    });

    it('buttonId is undefined when payload omits it', async () => {
      await processor.process(makeJob({ type: 'button_click', payload: {} }));
      expect(engine.applyContinuation).toHaveBeenCalledWith('exec-1', 'ne-1', {
        type: 'button_click',
        buttonId: undefined,
      });
    });
  });

  describe('ai_message dispatch', () => {
    it('calls applyContinuation with ai_message payload wrapping message', async () => {
      await processor.process(
        makeJob({
          type: 'ai_message',
          payload: { message: 'hello world' },
        }),
      );
      expect(engine.applyContinuation).toHaveBeenCalledWith('exec-1', 'ne-1', {
        type: 'ai_message',
        message: 'hello world',
      });
    });

    it('message is undefined when payload omits it', async () => {
      await processor.process(makeJob({ type: 'ai_message', payload: {} }));
      expect(engine.applyContinuation).toHaveBeenCalledWith('exec-1', 'ne-1', {
        type: 'ai_message',
        message: undefined,
      });
    });
  });

  describe('ai_end_conversation dispatch', () => {
    it('calls applyContinuation with ai_end_conversation payload', async () => {
      await processor.process(makeJob({ type: 'ai_end_conversation' }));
      expect(engine.applyContinuation).toHaveBeenCalledWith('exec-1', 'ne-1', {
        type: 'ai_end_conversation',
      });
    });
  });

  // 고객 요청 승인의 결정 신호. 정본은 저장된 요청이라 job 은 요청 ID 만 싣는다.
  describe('sop_approval dispatch', () => {
    const job = (payload: unknown) =>
      makeJob({ type: 'sop_approval', payload });

    it('요청을 함께 확인하는 claim 을 얻은 뒤 요청 ID 만 넘긴다', async () => {
      await processor.process(
        job({ approvalRequestId: 'apr-1', decision: 'approved' }),
      );

      expect(engine.claimResumeEntry).not.toHaveBeenCalled();
      expect(engine.claimSopApprovalEntry).toHaveBeenCalledWith(
        'exec-1',
        'ne-1',
        'apr-1',
      );
      expect(engine.applyContinuation).toHaveBeenCalledWith('exec-1', 'ne-1', {
        type: 'sop_approval',
        approvalRequestId: 'apr-1',
      });
    });

    it('claim 을 얻지 못하면 아무것도 하지 않고 job 을 끝낸다', async () => {
      engine.claimSopApprovalEntry.mockResolvedValueOnce(false);

      await expect(
        processor.process(job({ approvalRequestId: 'apr-1' })),
      ).resolves.toBeUndefined();

      expect(engine.applyContinuation).not.toHaveBeenCalled();
    });

    it.each([
      ['payload 없음', undefined],
      ['키 없음', {}],
      ['문자열 아님', { approvalRequestId: 1 }],
    ])(
      '요청 ID 를 읽을 수 없으면 빈 ID 로 claim 한다: %s',
      async (_l, payload) => {
        engine.claimSopApprovalEntry.mockResolvedValueOnce(false);

        await processor.process(job(payload));

        expect(engine.claimSopApprovalEntry).toHaveBeenCalledWith(
          'exec-1',
          'ne-1',
          '',
        );
        expect(engine.applyContinuation).not.toHaveBeenCalled();
      },
    );
  });

  // 고객 입력을 받은 뒤 결정 신호가 같은 대기를 먼저 가져간 경우다. 고객에게는 이미 받았다고 답했다.
  describe('결정 턴이 먼저 재개한 대기로 온 고객 입력', () => {
    const NOW = new Date('2026-12-27T00:00:00.000Z').getTime();
    const TOKEN = 'worker-token';
    let moveToDelayed: jest.Mock;
    let warn: jest.SpyInstance;

    const waitingJob = (over: Partial<Job<ContinuationJob>> = {}) =>
      Object.assign(makeJob({ type: 'ai_message' }), {
        timestamp: NOW - 1_000,
        attemptsMade: 0,
        stalledCounter: 0,
        moveToDelayed,
        ...over,
      });

    beforeEach(() => {
      jest.useFakeTimers().setSystemTime(NOW);
      moveToDelayed = jest.fn().mockResolvedValue(undefined);
      warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
      engine.claimResumeEntry.mockResolvedValue(false);
      engine.sopApprovalTookWait.mockResolvedValue(true);
    });

    afterEach(() => {
      warn.mockRestore();
      jest.useRealTimers();
    });

    it.each([
      'continue',
      'button_click',
      'ai_message',
      'ai_end_conversation',
    ] as const)('type=%s 는 버리지 않고 미룬다', async (type) => {
      const job = Object.assign(waitingJob(), makeJob({ type }));

      await expect(processor.process(job, TOKEN)).rejects.toBeInstanceOf(
        DelayedError,
      );

      expect(engine.sopApprovalTookWait).toHaveBeenCalledWith(
        'ne-1',
        new Date(NOW - 1_000),
      );
      expect(moveToDelayed).toHaveBeenCalledWith(
        NOW + SOP_APPROVAL_TURN_RECHECK_MS,
        TOKEN,
      );
      expect(engine.applyContinuation).not.toHaveBeenCalled();
    });

    it('다시 배달돼 claim 을 얻으면 처리한다', async () => {
      engine.claimResumeEntry.mockResolvedValue(true);

      await processor.process(waitingJob(), TOKEN);

      expect(engine.sopApprovalTookWait).not.toHaveBeenCalled();
      expect(moveToDelayed).not.toHaveBeenCalled();
      expect(engine.applyContinuation).toHaveBeenCalledTimes(1);
    });

    it.each<[string, () => Job<ContinuationJob>, string | undefined]>([
      [
        '기다리는 한도가 지난 입력',
        () => waitingJob({ timestamp: NOW - SOP_APPROVAL_TURN_MAX_WAIT_MS }),
        TOKEN,
      ],
      [
        '멈춘 worker 의 job 을 다시 받은 배달',
        () => waitingJob({ stalledCounter: 1 }),
        TOKEN,
      ],
      ['실패해서 다시 도는 배달', () => waitingJob({ attemptsMade: 1 }), TOKEN],
      ['worker 토큰이 없는 호출', () => waitingJob(), undefined],
    ])('%s 은 미루지 않고 버린다', async (_label, job, token) => {
      await expect(processor.process(job(), token)).resolves.toBeUndefined();

      expect(moveToDelayed).not.toHaveBeenCalled();
      expect(engine.applyContinuation).not.toHaveBeenCalled();
    });

    it('같은 대기로 두 번 온 입력은 둘 다 미루고 claim 을 얻는 대로 처리한다', async () => {
      const [first, second] = [waitingJob(), waitingJob()];
      for (const job of [first, second]) {
        await expect(processor.process(job, TOKEN)).rejects.toBeInstanceOf(
          DelayedError,
        );
      }

      engine.claimResumeEntry.mockResolvedValue(true);
      await processor.process(first, TOKEN);
      await processor.process(second, TOKEN);

      expect(engine.applyContinuation).toHaveBeenCalledTimes(2);
    });

    it('결정 턴을 확인하지 못하면 그 오류로 실패해 재시도에 맡긴다', async () => {
      const failure = new Error('db down');
      engine.sopApprovalTookWait.mockRejectedValue(failure);

      await expect(processor.process(waitingJob(), TOKEN)).rejects.toBe(
        failure,
      );

      expect(moveToDelayed).not.toHaveBeenCalled();
      expect(engine.applyContinuation).not.toHaveBeenCalled();
    });

    it('미루지 못하면 미뤘다고 하지 않고 그 오류로 실패한다', async () => {
      const failure = new Error('redis down');
      moveToDelayed.mockRejectedValue(failure);

      await expect(processor.process(waitingJob(), TOKEN)).rejects.toBe(
        failure,
      );

      expect(engine.applyContinuation).not.toHaveBeenCalled();
    });

    it('기다리는 한도가 지나 버리는 입력은 경고로 남긴다', async () => {
      await processor.process(
        waitingJob({ timestamp: NOW - SOP_APPROVAL_TURN_MAX_WAIT_MS }),
        TOKEN,
      );
      expect(warn).toHaveBeenCalledTimes(1);

      await expect(
        processor.process(
          waitingJob({ timestamp: NOW - SOP_APPROVAL_TURN_MAX_WAIT_MS + 1 }),
          TOKEN,
        ),
      ).rejects.toBeInstanceOf(DelayedError);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('결정 턴 때문이 아니면 한도가 지난 입력도 경고 없이 버린다', async () => {
      engine.sopApprovalTookWait.mockResolvedValue(false);

      await processor.process(
        waitingJob({ timestamp: NOW - SOP_APPROVAL_TURN_MAX_WAIT_MS }),
        TOKEN,
      );

      expect(warn).not.toHaveBeenCalled();
      expect(engine.applyContinuation).not.toHaveBeenCalled();
    });

    it('한도가 지난 입력은 결정 턴과 겹쳤는지 읽지 못해도 버린다', async () => {
      engine.sopApprovalTookWait.mockRejectedValue(new Error('db down'));

      await expect(
        processor.process(
          waitingJob({ timestamp: NOW - SOP_APPROVAL_TURN_MAX_WAIT_MS }),
          TOKEN,
        ),
      ).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(moveToDelayed).not.toHaveBeenCalled();
      expect(engine.applyContinuation).not.toHaveBeenCalled();
    });

    it('한도 전에 결정 턴과 겹쳤는지 읽지 못하면 job 을 실패시킨다', async () => {
      engine.sopApprovalTookWait.mockRejectedValue(new Error('db down'));

      await expect(processor.process(waitingJob(), TOKEN)).rejects.toThrow(
        'db down',
      );

      expect(moveToDelayed).not.toHaveBeenCalled();
    });

    it('한도 전의 입력도 결정 턴 때문이 아니면 버린다', async () => {
      engine.sopApprovalTookWait.mockResolvedValue(false);

      await expect(
        processor.process(waitingJob(), TOKEN),
      ).resolves.toBeUndefined();

      expect(moveToDelayed).not.toHaveBeenCalled();
      expect(engine.applyContinuation).not.toHaveBeenCalled();
    });

    it('결정 신호 자신은 미루지 않는다', async () => {
      engine.claimSopApprovalEntry.mockResolvedValue(false);
      const job = Object.assign(
        waitingJob(),
        makeJob({
          type: 'sop_approval',
          payload: { approvalRequestId: 'apr-1' },
        }),
      );

      await expect(processor.process(job, TOKEN)).resolves.toBeUndefined();

      expect(moveToDelayed).not.toHaveBeenCalled();
    });
  });

  // ── retry_last_turn dispatch (spec WS §4.2 worker handoff) ───────────────
  describe('retry_last_turn dispatch', () => {
    it('calls applyRetryLastTurn with the spawned nodeExecutionId from payload', async () => {
      await processor.process(
        makeJob({
          type: 'retry_last_turn',
          nodeExecutionId: 'ne-spawned',
          payload: { spawnedNodeExecutionId: 'ne-spawned' },
        }),
      );
      expect(retry.applyRetryLastTurn).toHaveBeenCalledWith(
        'exec-1',
        'ne-spawned',
      );
      expect(engine.applyContinuation).not.toHaveBeenCalled();
    });

    it('falls back to job.nodeExecutionId when payload omits spawnedNodeExecutionId', async () => {
      await processor.process(
        makeJob({ type: 'retry_last_turn', nodeExecutionId: 'ne-spawned' }),
      );
      expect(retry.applyRetryLastTurn).toHaveBeenCalledWith(
        'exec-1',
        'ne-spawned',
      );
    });

    it('bypasses claimResumeEntry guard (spawned row is RUNNING, not WAITING)', async () => {
      // even when the guard would report not-waiting, retry must still proceed.
      engine.claimResumeEntry.mockResolvedValueOnce(false);
      await processor.process(
        makeJob({
          type: 'retry_last_turn',
          payload: { spawnedNodeExecutionId: 'ne-spawned' },
        }),
      );
      expect(engine.claimResumeEntry).not.toHaveBeenCalled();
      expect(retry.applyRetryLastTurn).toHaveBeenCalledWith(
        'exec-1',
        'ne-spawned',
      );
    });
  });

  // ── exhaustiveness guard ─────────────────────────────────────────────────

  describe('default exhaustiveness guard', () => {
    it('unknown type emits logger.warn and does not throw', async () => {
      // 'string' type in makeJob already accepts arbitrary values for
      // exhaustiveness testing without a cast.
      const job = makeJob({ type: 'unknown_future_type' });
      engine.claimResumeEntry.mockResolvedValueOnce(true);
      await expect(processor.process(job)).resolves.not.toThrow();
      expect(engine.applyContinuation).not.toHaveBeenCalled();
      expect(engine.applyCancellation).not.toHaveBeenCalled();
    });
  });

  // ── Phase 3.1 — retry 율 / dead-letter 가시성 ─────────────────────────────
  describe('onFailed (retry-rate 로깅)', () => {
    function failJob(
      attemptsMade: number,
      attempts: number,
    ): Job<ContinuationJob> {
      return {
        id: 'job-x',
        data: { type: 'continue', executionId: 'e1', nodeExecutionId: 'ne1' },
        attemptsMade,
        opts: { attempts },
      } as unknown as Job<ContinuationJob>;
    }

    function warnSpy(): jest.SpyInstance {
      return jest
        .spyOn(
          (processor as unknown as { logger: { warn: jest.Mock } }).logger,
          'warn',
        )
        .mockImplementation(() => undefined);
    }

    it('attemptsMade < attempts → RETRY 태그로 warn', () => {
      const spy = warnSpy();
      processor.onFailed(failJob(1, 3), new Error('boom'));
      expect(spy).toHaveBeenCalledWith(
        expect.stringContaining('[continuation RETRY]'),
      );
    });

    it('attemptsMade >= attempts → DEAD-LETTER 태그로 warn', () => {
      const spy = warnSpy();
      processor.onFailed(failJob(3, 3), new Error('exhausted'));
      expect(spy).toHaveBeenCalledWith(
        expect.stringContaining('[continuation DEAD-LETTER]'),
      );
    });

    it('job 핸들 없음 → 안전하게 warn 후 반환 (throw 없음)', () => {
      const spy = warnSpy();
      expect(() =>
        processor.onFailed(undefined, new Error('no handle')),
      ).not.toThrow();
      expect(spy).toHaveBeenCalled();
    });
  });
});

// 근거: [큐 워커와 동시 실행 제한 「재개 큐」](CLE-EXEC-WORKER#재개-큐), NERV Task `CLE-T-EQDYC1`.
// job 옵션의 사용자 정의 backoff 이름은 worker 의 `settings.backoffStrategy` 가 있어야 계산된다.
// 없으면 BullMQ 가 재시도할 때 `Unknown backoff strategy` 로 실패한다.
describe('ContinuationExecutionProcessor worker 옵션', () => {
  const workerOptions = Reflect.getMetadata(
    'bullmq:worker_metadata',
    ContinuationExecutionProcessor,
  ) as { concurrency?: number; settings?: { backoffStrategy?: unknown } };

  it('재개 큐의 사용자 정의 backoff 전략을 worker 설정에 건다', () => {
    expect(typeof continuationBackoffStrategy).toBe('function');
    expect(workerOptions.settings?.backoffStrategy).toBe(
      continuationBackoffStrategy,
    );
  });

  it('동시성 설정은 그대로 둔다', () => {
    expect(workerOptions.concurrency).toBe(
      resolveContinuationWorkerConcurrency(),
    );
  });
});
