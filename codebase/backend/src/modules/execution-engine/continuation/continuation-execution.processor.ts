import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger, forwardRef } from '@nestjs/common';
import { DelayedError, type Job } from 'bullmq';
import {
  CONTINUATION_EXECUTION_QUEUE,
  CONTINUATION_QUEUE_DEFAULT_OPTS,
  continuationBackoffStrategy,
  resolveContinuationWorkerConcurrency,
  type ContinuationJob,
} from '../queues/continuation-execution.queue';
import { ExecutionEngineService } from '../execution-engine.service';
import {
  RETRY_LAST_TURN_DELIVERY_CLAIM,
  RetryTurnService,
} from '../retry-turn.service';

/**
 * 재개 job 타입마다 배달 claim 을 누가 하는지 정한 표다(CLE-T-ZZ9TKQ).
 *
 * - `resume-entry`: 처리기가 `claimResumeEntry`(waiting_for_input → running 조건부
 *   UPDATE)로 재개 진입을 먼저 얻는다. affected=0 이면 ack-and-discard 한다.
 *   `sop_approval` 은 같은 전이를 `claimSopApprovalEntry` 로 얻는다. 승인 요청이 반영할
 *   수 있는 상태인지도 같은 트랜잭션에서 확인한다.
 * - `RETRY_LAST_TURN_DELIVERY_CLAIM`: 대상이 대기 행이 아니라 spawn 된 RUNNING 행이라
 *   위 전이가 성립하지 않는다. `RetryTurnService.applyRetryLastTurn` 이 `_retryState`
 *   키 원자 제거로 배달 claim 을 직접 한다.
 * - `none`: 재개 진입이 없다. `cancel` 은 실행 단위 처리라 대상 노드 실행이 없다.
 *
 * `Record<ContinuationJob['type'], …>` 라 새 타입을 더하면 이 표에 claim 방식을 정하기
 * 전까지 컴파일되지 않는다. 표에 없는 값(롤링 배포 중 다른 버전이 넣은 job 등)은
 * claim 하지 않는다. 처리할 분기가 없는 job 이 대기 행을 running 으로 바꿔 놓고
 * 끝나면 그 행이 멈춘다.
 */
export const CONTINUATION_DELIVERY_CLAIM: Readonly<
  Record<
    ContinuationJob['type'],
    'resume-entry' | typeof RETRY_LAST_TURN_DELIVERY_CLAIM | 'none'
  >
> = Object.freeze({
  continue: 'resume-entry',
  button_click: 'resume-entry',
  ai_message: 'resume-entry',
  ai_end_conversation: 'resume-entry',
  sop_approval: 'resume-entry',
  cancel: 'none',
  retry_last_turn: RETRY_LAST_TURN_DELIVERY_CLAIM,
});

/** 결정 턴 때문에 미룬 고객 입력을 다시 확인하는 간격 */
export const SOP_APPROVAL_TURN_RECHECK_MS = 2_000;
/**
 * 고객 입력을 큐에 넣은 뒤 결정 턴이 끝나기를 기다리는 한도. 지나면 경고를 남기고 버린다. 결정 턴과 겹치지 않은 입력은
 * claim 을 얻지 못한 까닭이 달라서 한도가 지났어도 경고하지 않는다.
 */
export const SOP_APPROVAL_TURN_MAX_WAIT_MS = 180_000;

/** `sop_approval` job 이 가리키는 요청. 모양이 다르면 빈 문자열이고 재개 진입에서 버려진다. */
function approvalRequestIdOf(payload: unknown): string {
  const id = (payload as { approvalRequestId?: unknown } | undefined)
    ?.approvalRequestId;
  return typeof id === 'string' ? id : '';
}

/**
 * Phase 2 — Durable Continuation Worker.
 *
 * SoT: spec/5-system/4-execution-engine.md §7.4 / §7.5.
 *
 * BullMQ `execution-continuation` 큐의 consumer. 옛 Redis pub/sub
 * subscriber (ExecutionEngineService.registerContinuationHandlers) 를 대체.
 *
 * C-1 후속 ④ — `retry_last_turn` 분기는 engine→Retry 순환 DI 제거에 따라
 * 엔진 delegator 가 아니라 `RetryTurnService.applyRetryLastTurn` 을 직접 호출한다.
 * 나머지 분기(continue/cancel/button/ai/sop_approval)는 계속 `ExecutionEngineService` 경유.
 *
 * Worker 동시성은 `CONTINUATION_WORKER_CONCURRENCY` (기본 1, spec §7.4 / §11) 로
 * 설정. 기본 직렬이며, 대량 동시 resume 의 setup latency 가 관측되면 상향한다.
 *
 * 처리 흐름 (spec §7.5):
 * - 임의 인스턴스의 worker 가 job pick up.
 * - 재개 경로는 §7.5 rehydration 하나다(park 가 늘 코루틴을 해제하므로 in-memory
 *   resolver 가 없다):
 *     · 재개 진입 원자 claim (waiting_for_input → running, affected=0 → discard)
 *     · NodeExecution.outputData 에서 체크포인트 로드
 *     · ExecutionContext 재구성
 *     · 대기 노드의 resume 처리기에 payload 전달
 *     · 그래프 순회 재개
 *
 * 실패 처리 (spec §7.5 표):
 * - RESUME_CHECKPOINT_MISSING — NodeExecution.outputData 부재/손상
 * - RESUME_INCOMPATIBLE_STATE — _resumeState deserialize 실패
 * - RESUME_FAILED — BullMQ attempts 소진 (dead-letter)
 *
 * Idempotency:
 * - BullMQ jobId 중복 = 거부 (publisher 측 nextSeq 단조 증가).
 * - 추가 가드(CLE-EXEC-RECOVERY-REHYDRATE 「재개 진입 원자 claim」): 처리 전 재개 진입을 DB 원자 claim
 *   (`claimResumeEntry` — waiting_for_input → running 조건부 UPDATE) 으로 획득.
 *   affected=0(다른 worker 가 이미 claim/terminal) 이면 ack-and-discard. 담당자의 결정 턴과 겹친 고객 입력만
 *   버리지 않고 미룬다(`waitForSopApprovalTurn`).
 *   비원자 SELECT 재검증과 달리 check-then-act 창이 없어 이중 실행 0 을 기계 보장.
 */
// concurrency 는 모듈 로드(데코레이터 평가) 시점에 1회 결정된다 — DI factory
// 주입 불가 배경·env 파싱 규약은 resolveContinuationWorkerConcurrency JSDoc
// (continuation-execution.queue.ts) 참조. env 변경은 인스턴스 재시작 시 반영.
// job 옵션 `backoff.type` 의 사용자 정의 전략은 여기서 건 `settings.backoffStrategy` 로 계산된다.
// 빠지면 재시도 때 BullMQ 가 `Unknown backoff strategy` 로 실패한다(NERV Task `CLE-T-EQDYC1`).
@Processor(CONTINUATION_EXECUTION_QUEUE, {
  concurrency: resolveContinuationWorkerConcurrency(),
  settings: { backoffStrategy: continuationBackoffStrategy },
})
export class ContinuationExecutionProcessor extends WorkerHost {
  private readonly logger = new Logger(ContinuationExecutionProcessor.name);

  constructor(
    @Inject(forwardRef(() => ExecutionEngineService))
    private readonly engine: ExecutionEngineService,
    // C-1 후속 ④ — retry_last_turn 재진입은 엔진 thin delegator 가 아니라
    // RetryTurnService 를 직접 호출(engine→Retry 순환 DI 제거). 나머지 continuation
    // 처리(applyContinuation/applyCancellation 등)는 계속 엔진 경유.
    private readonly retryTurnService: RetryTurnService,
  ) {
    super();
  }

  async process(job: Job<ContinuationJob>, token?: string): Promise<void> {
    const { type, executionId, nodeExecutionId, payload } = job.data;
    this.logger.debug(
      `[${type}] pick up — execution=${executionId} nodeExec=${nodeExecutionId} jobId=${job.id}`,
    );

    // 재개 진입 원자 claim(CLE-EXEC-RECOVERY-REHYDRATE): 처리 전 대상 NodeExecution 을
    // waiting_for_input → running 으로 **조건부 원자 전이**해 재개 진입을 획득한다.
    // affected>=1 인 단일 worker 만 진행, affected=0(다른 worker 가 이미 claim 했거나
    // terminal)이면 ack-and-discard. 예외는 아래 `waitForSopApprovalTurn` 이다. 비원자 SELECT 재검증과 달리 check-then-act 창이
    // 없어 멀티 인스턴스·concurrency 상향에서도 이중 실행 0 을 기계적으로 보장한다.
    //
    // 이 claim 을 하는 타입과 하지 않는 타입, 하지 않을 때 누가 대신 하는지는
    // `CONTINUATION_DELIVERY_CLAIM` 표가 정한다. `retry_last_turn` 은 spawn 된 RUNNING
    // 행이 대상이라 `applyRetryLastTurn` 이 `_retryState` 키를 `status='running'` +
    // `jsonb_exists` 조건부 UPDATE 로 지워 affected=1 인 delivery 만 진행시킨다.
    // (2026-07-28 정정. 예전 주석은 그 자리를 "자체 멱등 가드(RUNNING 검증)" 라고만
    // 적었다. 그 검증은 read-then-branch 라 check-then-act 창이 있었고 ai-review 5차
    // 라운드가 CRITICAL 로 지적했다.)
    if (CONTINUATION_DELIVERY_CLAIM[type] === 'resume-entry') {
      const claimed =
        type === 'sop_approval'
          ? await this.engine.claimSopApprovalEntry(
              executionId,
              nodeExecutionId,
              approvalRequestIdOf(payload),
            )
          : await this.engine.claimResumeEntry(executionId, nodeExecutionId);
      if (!claimed) {
        if (type !== 'sop_approval') {
          await this.waitForSopApprovalTurn(job, token);
        }
        this.logger.debug(
          `[${type}] ack-and-discard — nodeExec=${nodeExecutionId} claim 실패(이미 claim/terminal). (정상 race)`,
        );
        return;
      }
    }

    // 단일 dispatch table. Engine 메서드는 모두 §7.5 rehydration 경로로 재개한다
    // (in-memory resolver 는 없다).
    switch (type) {
      case 'continue':
        await this.engine.applyContinuation(
          executionId,
          nodeExecutionId,
          payload,
        );
        break;
      case 'cancel':
        // applyCancellation 은 durable WAITING 행을 직접 CANCELLED 로 마감한다
        // (async DB write. park 가 코루틴을 늘 해제하므로 깨울 코루틴이 없다).
        // process() 가 반환 전에 cancel 완료를 await 해 job ack 시점에 terminal
        // 마킹을 보장한다.
        // 동일 executionId 의 cancel vs resume 동시 픽업 순서 경합은
        // claimResumeEntry 원자 claim + WAITING_FOR_INPUT andWhere 멱등
        // 가드 + BullMQ jobId 멱등성이 흡수한다.
        await this.engine.applyCancellation(executionId);
        break;
      case 'button_click':
        await this.engine.applyContinuation(executionId, nodeExecutionId, {
          type: 'button_click',
          buttonId: (payload as { buttonId?: string } | undefined)?.buttonId,
        });
        break;
      case 'ai_message': {
        const message = (payload as { message?: string } | undefined)?.message;
        await this.engine.applyContinuation(executionId, nodeExecutionId, {
          type: 'ai_message',
          message,
        });
        break;
      }
      case 'ai_end_conversation':
        await this.engine.applyContinuation(executionId, nodeExecutionId, {
          type: 'ai_end_conversation',
        });
        break;
      case 'sop_approval':
        await this.engine.applyContinuation(executionId, nodeExecutionId, {
          type: 'sop_approval',
          approvalRequestId: approvalRequestIdOf(payload),
        });
        break;
      case 'retry_last_turn': {
        // spec/5-system/6-websocket-protocol.md §4.2 "Continuation Bus 경유
        // (worker handoff)" — 대기중 row 재개가 아니라 spawn 된 RUNNING row 의
        // multi-turn loop 재진입. nodeExecutionId = spawn 된 row 의 id.
        const spawnedNodeExecutionId =
          (payload as { spawnedNodeExecutionId?: string } | undefined)
            ?.spawnedNodeExecutionId ?? nodeExecutionId;
        await this.retryTurnService.applyRetryLastTurn(
          executionId,
          spawnedNodeExecutionId,
        );
        break;
      }
      default: {
        // exhaustiveness guard
        const _exhaust: never = type;
        this.logger.warn(`Unknown continuation type: ${String(_exhaust)}`);
      }
    }
  }

  /**
   * 담당자의 결정 턴이 먼저 재개해서 claim 을 얻지 못한 고객 입력은 버리지 않고 미룬다. API 가 이미 받았다고 답한 입력이고,
   * 결정 턴이 끝나면 같은 노드 실행이 다시 입력을 기다린다(CLE-SOP-APPROVAL 「저장과 반영」). 미룰 때는 `DelayedError` 를
   * 던진다. BullMQ 는 이 예외를 실패로 세지 않아 `attempts` 가 줄지 않는다. 미룰 까닭이 없으면 그대로 돌아간다.
   *
   * 실패해서 다시 도는 job(`attemptsMade` > 0)과 멈춘 worker 의 job 을 다시 받은 배달(`stalledCounter` > 0)은 미루지 않는다.
   * 앞선 배달이 같은 입력을 이미 처리했거나 처리하고 있을 수 있어 나중에 claim 하면 한 입력을 두 번 처리한다.
   *
   * 한도가 지난 입력은 조회가 실패해도 버린다. 이때 조회 결과로는 경고를 남길지만 정한다. 실패를 그대로 던지면 다시 도는
   * job 이 버릴 입력을 처리할 수 있다.
   *
   * 따로 온 두 입력은 내용이 같아도 가리지 않는다. 둘 다 결정 턴과 겹쳤으면 둘 다 미루고 claim 을 얻는 대로 차례로 처리한다.
   */
  private async waitForSopApprovalTurn(
    job: Job<ContinuationJob>,
    token: string | undefined,
  ): Promise<void> {
    if (!token || job.attemptsMade > 0 || job.stalledCounter > 0) return;
    const now = Date.now();
    const { type, nodeExecutionId } = job.data;
    const expired = now - job.timestamp >= SOP_APPROVAL_TURN_MAX_WAIT_MS;
    const tookWait = this.engine.sopApprovalTookWait(
      nodeExecutionId,
      new Date(job.timestamp),
    );
    if (!(await (expired ? tookWait.catch(() => true) : tookWait))) return;
    if (expired) {
      this.logger.warn(
        `[${type}] 받은 지 ${SOP_APPROVAL_TURN_MAX_WAIT_MS}ms 가 지나도록 재개하지 못한 입력을 버린다 — nodeExec=${nodeExecutionId} jobId=${job.id}`,
      );
      return;
    }
    this.logger.debug(
      `[${type}] 결정 턴이 끝난 뒤 다시 확인한다 — nodeExec=${nodeExecutionId} jobId=${job.id}`,
    );
    await job.moveToDelayed(now + SOP_APPROVAL_TURN_RECHECK_MS, token);
    throw new DelayedError();
  }

  /**
   * Phase 3.1 — retry 율 / dead-letter 가시성. job 1회 실패마다 시도 횟수를
   * 로깅한다. attemptsMade < attempts 면 backoff 후 재시도 예정(retry),
   * attemptsMade >= attempts 면 attempts 소진 = dead-letter (spec §7.5
   * `RESUME_FAILED`). DLQ depth 추세는 ContinuationDlqMonitorService 가 별도
   * 관측. cancel 류(nodeExecutionId sentinel)도 동일 경로로 집계된다.
   */
  @OnWorkerEvent('failed')
  onFailed(job: Job<ContinuationJob> | undefined, err: Error): void {
    if (!job) {
      this.logger.warn(
        `[continuation] job 실패 (job 핸들 없음): ${err?.message ?? err}`,
      );
      return;
    }
    const attemptsMade = job.attemptsMade ?? 0;
    // fallback 은 큐 기본값(RESUME_BULLMQ_ATTEMPTS=3)과 일치시켜 첫 실패가
    // DEAD-LETTER 로 오분류되지 않게 한다 (review W-3).
    const maxAttempts =
      job.opts?.attempts ?? CONTINUATION_QUEUE_DEFAULT_OPTS.attempts;
    const isDeadLetter = attemptsMade >= maxAttempts;
    const tag = isDeadLetter ? 'DEAD-LETTER' : 'RETRY';
    this.logger.warn(
      `[continuation ${tag}] type=${job.data?.type} execution=${job.data?.executionId} ` +
        `jobId=${job.id} attempt=${attemptsMade}/${maxAttempts}: ${err?.message ?? err}`,
    );
  }
}
