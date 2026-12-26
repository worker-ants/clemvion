import { EngineErrorCode } from '../../nodes/core/error-codes';
import {
  type Execution,
  ExecutionStatus,
} from '../executions/entities/execution.entity';
import { ServerAbortReason } from './server-abort';

/**
 * 결과를 기다리는 자식 실행(`ExecutionEngineService.executeSync`)의 보조 로직이다. 정본은
 * [결과를 기다리는 자식 실행](CLE-EXEC-AWAIT)이다.
 *
 * 여기 있는 것: 부른 쪽이 언제 그만 기다리는지 보기({@link watchCaller}), 그 까닭을 자식 행의 `error` 로 바꾸기
 * ({@link CallerStop}), 자식 실행 하나의 중단 신호({@link AwaitedChildRun}). 행을 쓰고 이벤트를 보내는 일은 엔진이 한다.
 */

/** 자식을 기다리는 동안 부른 실행의 상태를 읽는 간격. */
export const CALLER_POLL_INTERVAL_MS = 1_000;

/**
 * 버려진 자식으로 보는 나이. 부른 쪽 시한의 최댓값(SOP 도구 시한 120초)보다 길어야 한다. 짧으면 살아 있는 자식을
 * 닫는다. 두 값의 관계는 `awaited-child.spec.ts` 가 견준다.
 */
export const AWAITED_CHILD_STALE_MS = 5 * 60_000;

/** {@link EngineErrorCode.CALLER_WAIT_TIMEOUT} 등과 함께 자식 행의 `error` 에 남기는 고정 문장. */
const CALLER_WAIT_TIMEOUT_MESSAGE =
  'The caller stopped waiting for this execution because its time limit passed.';
const CALLER_ENDED_MESSAGE = 'The caller ended before this execution finished.';
export const CALLER_LOST_MESSAGE =
  'The server that was waiting for this execution stopped.';

/** `executeSync` 의 옵션. */
export interface AwaitedChildOptions {
  /** 부른 실행. 자식의 `parent_execution_id` 이고 기다리는 동안 이 실행의 상태를 본다. */
  parentExecutionId: string;
  /** 부른 쪽의 워크스페이스. 대상 워크플로우가 다른 워크스페이스에 있으면 부르지 않는다. */
  parentWorkspaceId: string;
  /** 부른 노드 실행. 부른 쪽이 기다리는 자식이라는 표시로 자식 행에 남긴다. */
  callerNodeExecutionId: string;
  /** 자식의 재귀 깊이. 부른 실행의 깊이에 1 을 더한 값이다. */
  recursionDepth: number;
  /** 부른 쪽의 신호. 시한은 중단 이유의 이름(`TimeoutError`)으로 알아본다. */
  signal?: AbortSignal;
}

/** `executeSync` 의 결과. 자식을 만든 뒤에는 예외를 던지지 않고 늘 이 값으로 알린다. */
export interface AwaitedChildResult {
  executionId: string;
  status: ExecutionStatus;
  /** 최종 출력. `completed` 가 아니면 뜻이 없다. */
  output: unknown;
  /** 자식 행의 `error.code`. */
  errorCode?: string;
}

/** 부른 쪽이 그만 기다리는 까닭. */
export type CallerStop =
  | {
      /** 자식 행을 `cancelled` 로 닫고 끊는다. `error` 가 `null` 이면 사용자가 부른 실행을 취소했다. */
      kind: 'cancel';
      error: { code: string; message: string } | null;
    }
  | {
      /** 서버가 안전 종료 중이다. 부른 쪽의 중단 이유를 자식에게 그대로 넘기고 자식은 `failed` 로 끝난다. */
      kind: 'shutdown';
      reason: ServerAbortReason;
    };

type CancelStop = Extract<CallerStop, { kind: 'cancel' }>;

const WAIT_TIMED_OUT: CancelStop = {
  kind: 'cancel',
  error: {
    code: EngineErrorCode.CALLER_WAIT_TIMEOUT,
    message: CALLER_WAIT_TIMEOUT_MESSAGE,
  },
};
const CALLER_ENDED: CancelStop = {
  kind: 'cancel',
  error: { code: EngineErrorCode.CALLER_ENDED, message: CALLER_ENDED_MESSAGE },
};
const CANCELLED_BY_USER: CancelStop = { kind: 'cancel', error: null };

/**
 * 부른 쪽이 그만 기다려 자식을 끊을 때 자식의 신호에 싣는 중단 이유다.
 *
 * 이름을 `AbortError` 로 둔다. 돌던 노드는 다른 노드 취소와 같이 `cancelled` 로 기록된다([노드 취소] 규칙 3 · 19).
 * 서버 쪽 중단 태그(`ServerAbortReason`)가 아니라서 `failed` 로 바뀌지 않는다.
 */
export class AwaitedChildAbortReason extends Error {
  readonly stop: CancelStop;

  constructor(stop: CancelStop) {
    super('This execution was stopped because its caller no longer waits.');
    this.name = 'AbortError';
    this.stop = stop;
  }
}

/** 신호가 부른 쪽의 그만 기다림으로 끊겼으면 그 이유를 돌려준다. 아니면 `undefined` 다. */
export function awaitedChildAbortOf(
  signal: AbortSignal | undefined,
): AwaitedChildAbortReason | undefined {
  return signal?.aborted && signal.reason instanceof AwaitedChildAbortReason
    ? signal.reason
    : undefined;
}

/**
 * 신호가 부른 쪽의 그만 기다림으로 끊겼으면 그 이유를 던진다. 아니면 아무것도 하지 않는다.
 *
 * `rethrowSubWorkflowTimeout` 과 같은 자리에서 부른다. 컨테이너의 항목 에러 정책이 이 중단을 흡수하면 끊긴 뒤에도 남은
 * 아이템 · 분기를 계속 돈다.
 */
export function rethrowAwaitedChildAbort(
  signal: AbortSignal | undefined,
): void {
  const reason = awaitedChildAbortOf(signal);
  if (reason) throw reason;
}

/** 부른 쪽의 신호가 끊긴 이유를 {@link CallerStop} 으로 바꾼다. */
export function callerStopOfSignal(signal: AbortSignal): CallerStop {
  const reason: unknown = signal.reason;
  if (reason instanceof ServerAbortReason && reason.producer === 'shutdown') {
    return { kind: 'shutdown', reason };
  }
  // 부른 실행도 결과를 기다리는 자식이면 사용자 취소가 그대로 이어진다.
  if (reason instanceof AwaitedChildAbortReason && reason.stop.error === null) {
    return CANCELLED_BY_USER;
  }
  // `AbortSignal.timeout` 의 이유는 `DOMException` 이다. 전역이 다른 곳에서 온 값도 알아보려고 이름만 본다.
  return (reason as { name?: unknown } | undefined)?.name === 'TimeoutError'
    ? WAIT_TIMED_OUT
    : CALLER_ENDED;
}

type CallerRow = Pick<Execution, 'status' | 'error'>;

/** 부른 실행의 행을 보고 끝났으면 {@link CallerStop} 을 돌려준다. 행이 없으면 끝난 것으로 본다. */
function callerStopOfRow(
  row: CallerRow | null,
  failedFromStart: boolean,
): CallerStop | undefined {
  if (!row) return CALLER_ENDED;
  switch (row.status) {
    case ExecutionStatus.CANCELLED:
      return row.error?.code ? CALLER_ENDED : CANCELLED_BY_USER;
    case ExecutionStatus.COMPLETED:
      return CALLER_ENDED;
    case ExecutionStatus.FAILED:
      return failedFromStart ? undefined : CALLER_ENDED;
    default:
      return undefined;
  }
}

/** {@link watchCaller} 가 돌려주는 값. */
export interface CallerWatch {
  /** 부른 쪽이 그만 기다리면 풀린다. 그런 일이 없으면 풀리지 않는다. 거부되지 않는다. */
  readonly stopped: Promise<CallerStop>;
  /** 구독과 타이머를 푼다. 호출부는 `finally` 에서 꼭 부른다. */
  dispose(): void;
}

/**
 * 부른 쪽이 그만 기다리는지 본다. 신호가 끊기거나 부른 실행이 끝나면 알린다.
 *
 * - 부른 실행은 시작할 때 한 번 읽고 그 뒤 {@link CALLER_POLL_INTERVAL_MS} 마다 읽는다. 사용자 중지는 신호를 만들지
 *   않고 재개 턴에는 엔진 신호가 없어 행을 읽어야만 안다.
 * - 조회가 실패하면 끝난 것으로 보지 않고 다음 차례에 다시 읽는다. 시한은 신호로 오므로 조회와 상관없이 지켜진다.
 * - 처음 읽었을 때 이미 `failed` 면 `failed` 를 끝난 것으로 보지 않는다. 마지막 턴 재시도(`execution.retry_last_turn`)는
 *   실행이 `failed` 인 채로 턴을 돌린다.
 */
export function watchCaller(options: {
  signal?: AbortSignal;
  readCaller: () => Promise<CallerRow | null>;
  onReadError: (err: unknown) => void;
}): CallerWatch {
  const { signal, readCaller, onReadError } = options;
  let disposed = false;
  let timer: NodeJS.Timeout | undefined;
  let failedFromStart: boolean | undefined;
  let onAbort: (() => void) | undefined;

  const stopped = new Promise<CallerStop>((resolve) => {
    if (signal?.aborted) {
      resolve(callerStopOfSignal(signal));
      return;
    }
    onAbort = () => resolve(callerStopOfSignal(signal!));
    signal?.addEventListener('abort', onAbort, { once: true });

    const readOnce = async (): Promise<void> => {
      try {
        const row = await readCaller();
        failedFromStart ??= row?.status === ExecutionStatus.FAILED;
        const stop = callerStopOfRow(row, failedFromStart);
        if (stop) {
          resolve(stop);
          return;
        }
      } catch (err) {
        if (!disposed) onReadError(err);
      }
      if (disposed) return;
      timer = setTimeout(() => void readOnce(), CALLER_POLL_INTERVAL_MS);
      timer.unref?.();
    };
    void readOnce();
  });

  return {
    stopped,
    dispose: () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      if (onAbort) signal?.removeEventListener('abort', onAbort);
    },
  };
}

/**
 * 결과를 기다리는 자식 실행 하나의 중단 신호다. `executeSync` 가 만들어 `runExecution` 에 넘긴다.
 *
 * 끊을 때는 행을 먼저 닫고 그다음 신호를 중단한다. 신호가 먼저면 멈춘 노드가 던진 에러로 자식이 실패로 닫힌다. 행을 닫은
 * 쪽이 종결 이벤트를 보내므로 자식의 마감은 {@link closedByCaller} 를 먼저 보고 같은 이벤트를 다시 보내지 않는다.
 */
export class AwaitedChildRun {
  private readonly controller = new AbortController();
  private closing: Promise<boolean> | undefined;

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /**
   * 자식을 끊는다.
   *
   * @param closeRow 자식 행을 닫는다. 이 호출이 닫았으면 `true` 다. 던지지 않아야 한다. 안전 종료면 부르지 않는다.
   *   자식의 마감이 `failed` + `SERVER_INTERRUPTED` 로 닫는다.
   */
  async stop(
    stop: CallerStop,
    closeRow: (stop: CancelStop) => Promise<boolean>,
  ): Promise<void> {
    if (stop.kind === 'shutdown') {
      this.controller.abort(stop.reason);
      return;
    }
    this.closing ??= closeRow(stop).finally(() =>
      this.controller.abort(new AwaitedChildAbortReason(stop)),
    );
    await this.closing;
  }

  /** 부른 쪽이 자식 행을 닫았는지. 닫는 중이면 끝날 때까지 기다린다. */
  async closedByCaller(): Promise<boolean> {
    return (await this.closing) ?? false;
  }
}
