/**
 * Phase 2 — Durable Continuation Queue.
 *
 * SoT: spec/5-system/4-execution-engine.md §7.4 / §7.5.
 *
 * 사용자 입력 fan-out 전용 BullMQ 영속 큐. 옛 Redis pub/sub 채널
 * `execution:continuation` 을 대체한다 — at-most-once 의미론으로 인해 발생하던
 * (a) 어느 인스턴스에도 메모리 resolver 가 없을 때 silent drop, (b) 컨테이너
 * 재시작 후 재개 불가 문제 해소.
 *
 * 라우팅 원칙 (spec §7.4 / Rationale "Sticky fast-path 제거"):
 * - 모든 publisher 는 항상 본 큐에 enqueue (sticky fast-path 도입하지 않음).
 * - Worker 가 pick up 후 로컬 `pendingContinuations` Map 키 hit 면 즉시 resolve,
 *   miss 면 §7.5 rehydration 경로 (DB 체크포인트 로드 → 재개).
 */
export const CONTINUATION_EXECUTION_QUEUE = 'execution-continuation';

/**
 * BullMQ jobId 스키마: `${executionId}:${nodeExecutionId}:${seq}`.
 * - executionId / nodeExecutionId 는 publisher 가 알고 있는 식별자.
 * - seq 는 Redis INCR per executionId 로 monotonic 증가 — 중복 enqueue 시
 *   다른 jobId 가 되어 BullMQ 가 별개 job 으로 처리한다 (idempotency 보강은
 *   processor 가 NodeExecution.status 재검증으로 담당).
 */
export function buildContinuationJobId(
  executionId: string,
  nodeExecutionId: string,
  seq: number,
): string {
  return `${executionId}:${nodeExecutionId}:${seq}`;
}

/**
 * 재개 큐의 사용자 정의 backoff 전략 이름. job 옵션 `backoff.type` 과 worker `settings.backoffStrategy` 가
 * 이 이름으로 짝을 이룬다. BullMQ 내장 `exponential` 은 간격이 2배씩 늘어 1초에서 4배씩 늘리는 스펙과 맞지 않는다.
 * 근거: [큐 워커와 동시 실행 제한 「재개 큐」](CLE-EXEC-WORKER#재개-큐), NERV Task `CLE-T-EQDYC1`.
 */
export const CONTINUATION_BACKOFF_TYPE = 'continuation-exp4';

/** 첫 재시도까지의 간격(ms). 다음 간격은 직전의 4배다. */
const CONTINUATION_BACKOFF_BASE_DELAY_MS = 1000;

/**
 * 재시도 간격(ms). BullMQ 는 실패한 시도 수에 1 을 더한 값(첫 실패 = 1)으로 전략을 부른다.
 * 1 → 1초, 2 → 4초, 3 → 16초. 상한은 두지 않는다. 시도 횟수가 `attempts`(기본 3)로 묶여 있어
 * 기본값이면 재시도 간격은 1초 · 4초뿐이다.
 */
export function continuationBackoffDelayMs(attemptsMade: number): number {
  return (
    CONTINUATION_BACKOFF_BASE_DELAY_MS *
    Math.pow(4, Math.max(0, attemptsMade - 1))
  );
}

/**
 * worker `settings.backoffStrategy` 에 거는 함수. 이 큐의 job 은 `CONTINUATION_BACKOFF_TYPE` 하나만 쓴다.
 * 내장 전략 이름(`fixed` · `exponential`)이면 BullMQ 가 이 함수를 부르지 않는다.
 */
export function continuationBackoffStrategy(attemptsMade: number): number {
  return continuationBackoffDelayMs(attemptsMade);
}

/**
 * BullMQ 큐 옵션 기본값.
 *
 * - `attempts`: spec §11 의 `RESUME_BULLMQ_ATTEMPTS` (기본 3). dead-letter
 *   는 `RESUME_FAILED` 로 Execution `cancelled` 마킹 (processor 책임).
 * - `removeOnComplete: true`: 정상 처리된 job 은 즉시 제거 — Redis 메모리
 *   사용량 폭증 방지. 실패 job 은 attempts 소진 후 dead-letter 로 보관.
 * - backoff: 1초에서 4배씩 늘어난다(`continuationBackoffDelayMs`). 기본 3회 시도면 재시도 간격은
 *   1초 · 4초다. 계산은 worker 의 `settings.backoffStrategy` 가 한다(`ContinuationExecutionProcessor`).
 */
export const CONTINUATION_QUEUE_DEFAULT_OPTS = {
  attempts: 3,
  removeOnComplete: true,
  removeOnFail: false,
  backoff: {
    type: CONTINUATION_BACKOFF_TYPE,
  },
};

/**
 * continuation worker 동시성 기본값. full detach (PR #402) 로 `process()` 가
 * 빨라져 직렬(1)로 충분하나, 대량 동시 resume 의 setup (`rehydrateContext` /
 * `loadAndBuildGraph`) 직렬화 latency 가 운영에서 관측되면 상향한다.
 */
export const DEFAULT_CONTINUATION_WORKER_CONCURRENCY = 1;

/**
 * SoT: spec §11 `CONTINUATION_WORKER_CONCURRENCY`. continuation worker 의 BullMQ
 * concurrency 를 환경변수로 결정한다.
 *
 * `@Processor` 데코레이터 인자는 DI 이전 모듈 로드 시점에 평가되므로 factory
 * 주입(예: SHUTDOWN_GRACE_MS)이 불가 — 데코레이터에서 직접 호출하는 순수 파서로
 * 둔다. env 미주입 테스트를 위해 `env` 인자를 받는다.
 *
 * 비숫자 / 0 / 음수 / 비정수(소수·공학표기) 는 기본값 fallback — `1e10` 같은
 * 공학표기 차단을 위해 정규식 선검증 (continuation-dlq-monitor.config.ts 동일 규약).
 */
export function resolveContinuationWorkerConcurrency(
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env.CONTINUATION_WORKER_CONCURRENCY;
  if (raw === undefined || !/^\d+$/.test(raw.trim())) {
    return DEFAULT_CONTINUATION_WORKER_CONCURRENCY;
  }
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_CONTINUATION_WORKER_CONCURRENCY;
}

/**
 * Typed payload variants for ContinuationJob / waitForAiConversation dispatch.
 *
 * 각 type 에 대응하는 payload shape 을 명시함으로써 처리 코드의 `as { ... }`
 * 인라인 단언을 제거한다.
 *
 * `form_submitted` 는 ContinuationJob.type 에 없는 내부 sentinel 이나
 * waitForAiConversation dispatch 루프가 수신하는 action 으로 합산한다.
 */
export type ContinuationPayload =
  | { type: 'continue'; formData?: Record<string, unknown> }
  | { type: 'cancel' }
  | { type: 'button_click'; buttonId?: string }
  | { type: 'ai_message'; message: string }
  | { type: 'ai_end_conversation' }
  | { type: 'form_submitted'; formData?: unknown }
  // SOP 에이전트 노드의 고객 요청 승인이 결정됐다. 결정 내용은 싣지 않고 요청만 가리킨다(CLE-SOP-APPROVAL 「저장과 반영」).
  | { type: 'sop_approval'; approvalRequestId: string };

/**
 * spec/5-system/6-websocket-protocol.md §4.2 "Continuation Bus 경유 (worker
 * handoff)" / spec/5-system/4-execution-engine.md §1.3.
 *
 * `retry_last_turn` job 의 payload. WS gateway 가 `retryLastTurn` 으로
 * 검증·atomic consume·spawn 한 **새 NodeExecution row** 의 id 를 운반한다.
 * 기존 continuation 명령과 달리 `nodeExecutionId` 는 대기중 row 가 아니라
 * spawn 된 RUNNING row 를 가리킨다 (worker 가 그 row 로 multi-turn loop 재진입).
 */
export interface RetryLastTurnContinuationPayload {
  spawnedNodeExecutionId: string;
}

/**
 * Continuation job payload — `ContinuationMessage` 와 동일 shape 이나
 * BullMQ-side 명시적 타입으로 분리해 향후 wire format 변경 시 영향 격리.
 *
 * `nodeExecutionId` 는 spec §7.5 rehydration 경로에서 NodeExecution 체크포인트
 * 로드의 1차 키이므로 필수. publisher (controller / WS gateway) 가 enqueue
 * 직전 DB lookup (execution_id + node_id + status=waiting_for_input) 해 채운다.
 */
export interface ContinuationJob {
  type:
    | 'continue'
    | 'cancel'
    | 'button_click'
    | 'ai_message'
    | 'ai_end_conversation'
    | 'sop_approval'
    | 'retry_last_turn';
  executionId: string;
  nodeExecutionId: string;
  /** W3 — 세부 타입은 ContinuationPayload 참조. ContinuationMessage.payload 가 unknown 으로 선언되어 있어 bus service 와의 호환성을 위해 unknown 유지. */
  payload?: unknown;
}
