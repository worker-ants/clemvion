import {
  ExecutionInterruptedError,
  ExecutionTimeLimitError,
} from './workflow-errors';

/**
 * 실행 신호를 abort 한 서버 쪽 생산자([노드 취소] 규칙 23 의 생산자 태그 값).
 *
 * - `shutdown`: 안전 종료가 유예 시간을 넘긴 실행을 끊었다. 에러 코드 `SERVER_INTERRUPTED`.
 * - `time_limit`: 워크플로우 시간 한도(입력 대기를 뺀 누적 실행 시간)를 넘었다. 에러 코드
 *   `EXECUTION_TIME_LIMIT_EXCEEDED`.
 */
export type ServerAbortProducer = 'shutdown' | 'time_limit';

/**
 * 서버 쪽 생산자가 `controller.abort(reason)` 에 싣는 `reason` 이다.
 *
 * 이름을 `AbortError` 로 둔다. undici `fetch` 와 `signal.throwIfAborted()` 는 `reason` 을 그대로 던지므로
 * 핸들러는 지금처럼 이름으로 취소를 알아보고 엔진까지 다시 던진다([노드 취소] 규칙 3). 엔진은 에러가 아니라
 * `context.abortSignal.reason` 에서 이 태그를 읽는다. fetch 노드의 연쇄(`linkUpstreamAbort`)는 자기 controller
 * 를 `reason` 없이 abort 해서 노드가 던지는 에러에는 태그가 남지 않기 때문이다.
 */
export class ServerAbortReason extends Error {
  readonly producer: ServerAbortProducer;
  /** 엔진이 노드 실행 · 실행을 마감할 때 쓰는 에러. `code` 와 고정 `message` 가 여기서 온다. */
  readonly interruption: ExecutionInterruptedError;

  constructor(interruption: ExecutionInterruptedError) {
    super(interruption.message);
    this.name = 'AbortError';
    this.interruption = interruption;
    this.producer =
      interruption instanceof ExecutionTimeLimitError
        ? 'time_limit'
        : 'shutdown';
  }
}

/** 신호가 서버 쪽 생산자 태그로 abort 됐으면 마감에 쓸 에러를, 아니면 `undefined` 를 돌려준다. */
export function serverInterruptionOf(
  signal: AbortSignal | undefined,
): ExecutionInterruptedError | undefined {
  if (!signal?.aborted) return undefined;
  const reason: unknown = signal.reason;
  return reason instanceof ServerAbortReason ? reason.interruption : undefined;
}
