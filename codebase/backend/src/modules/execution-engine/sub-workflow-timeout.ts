import type { ExecutionContext } from '../../nodes/core/node-handler.interface';
import { SubWorkflowTimeoutError } from './workflow-errors';

/**
 * 동기 서브 워크플로우 호출의 시간 한도(REQ-SUBWF-012)가 `controller.abort(reason)` 에 싣는 `reason` 이다.
 *
 * 이름을 `AbortError` 로 둔다. `fetch` 와 `signal.throwIfAborted()` 는 `reason` 을 그대로 던지므로 안쪽 노드는
 * 다른 노드 취소와 같이 `AbortError` 로 끝나고 엔진은 그 노드 실행을 `cancelled` 로 기록한다([노드 취소] 규칙 3 · 19).
 * 서버 쪽 중단 태그(`ServerAbortReason`)가 아니므로 `failed` 로 바뀌지 않는다. 호출 결과를 에러 포트로 보내는 일은
 * `executeInline` 이 `SubWorkflowTimeoutError` 로 맡는다.
 */
export class SubWorkflowTimeoutAbortReason extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`Sub-workflow execution timed out after ${timeoutMs}ms`);
    this.name = 'AbortError';
    this.timeoutMs = timeoutMs;
  }
}

/**
 * 신호가 동기 서브 워크플로우 시간 한도로 abort 됐으면 그 이유를 돌려준다. 아니면 `undefined` 다.
 *
 * 한도 abort 는 서버 쪽 중단 태그가 없는 노드 취소라서 컨테이너의 항목 에러 정책(ForEach · Map 의 `skip` ·
 * `continue`, Parallel 의 `continue`)이 그대로 두면 흡수한다. 흡수하면 한도를 넘긴 뒤에도 남은 아이템 · 분기를
 * 계속 돈다. 노드 경계 가드와 컨테이너 executor 는 {@link rethrowSubWorkflowTimeout} 으로 정책보다 먼저 다시 던진다.
 */
export function subWorkflowTimeoutOf(
  signal: AbortSignal | undefined,
): SubWorkflowTimeoutAbortReason | undefined {
  return signal?.aborted &&
    signal.reason instanceof SubWorkflowTimeoutAbortReason
    ? signal.reason
    : undefined;
}

/**
 * 신호가 동기 서브 워크플로우 시간 한도로 abort 됐으면 그 이유를 던진다. 아니면 아무것도 하지 않는다.
 *
 * 컨테이너 executor(ForEach · Map · Parallel 등)는 항목 에러 정책을 적용하기 전에 이 함수를 부른다.
 * 새 컨테이너 executor 를 더하면 정책 분기 앞에 이 호출을 둔다. 노드 경계 가드(`assertNodeBoundary`)도 같다.
 */
export function rethrowSubWorkflowTimeout(
  signal: AbortSignal | undefined,
): void {
  const timedOut = subWorkflowTimeoutOf(signal);
  if (timedOut) throw timedOut;
}

/** {@link armSubWorkflowTimeout} 가 돌려주는 한도 하나. */
export interface SubWorkflowTimeoutGuard {
  /** 걸어 둔 한도(ms). 한도를 걸지 않았으면 `0` 이다. */
  readonly timeoutMs: number;
  /** 한도를 넘겼는지. 타이머가 울렸거나 시작한 뒤 `timeoutMs` 이상 지났으면 `true` 다. */
  expired(): boolean;
  /** 한도를 넘겼으면 {@link SubWorkflowTimeoutError} 를 던진다. 아니면 아무것도 하지 않는다. */
  throwIfExpired(): void;
  /** 타이머와 바깥 신호 구독을 풀고 컨텍스트 신호를 되돌린다. 호출부는 `finally` 에서 꼭 부른다. */
  disarm(): void;
}

/** `setTimeout` 이 받는 가장 긴 지연. 이보다 길면 Node.js 가 바로 실행한다. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

const NO_TIMEOUT: SubWorkflowTimeoutGuard = {
  timeoutMs: 0,
  expired: () => false,
  throwIfExpired: () => {},
  disarm: () => {},
};

/**
 * 동기 서브 워크플로우 호출 하나에 시간 한도를 건다(REQ-SUBWF-012).
 *
 * `context.abortSignal` 에 새 controller 의 신호를 걸고 바깥 신호의 취소를 `reason` 그대로 이어 받는다. 그래서
 * 안전 종료 · 워크플로우 시간 한도 · Parallel 의 분기 취소는 지금처럼 안쪽 노드까지 간다. `timeoutMs` 가 지나면
 * {@link SubWorkflowTimeoutAbortReason} 으로 abort 해 진행 중인 안쪽 노드를 끊는다. 바깥 신호가 먼저 abort 됐으면
 * 다시 abort 하지 않는다.
 *
 * `timeoutMs` 가 `0` 이하이거나 비어 있으면 아무것도 하지 않는다. `setTimeout` 이 받지 못하는 긴 한도는
 * 타이머 없이 {@link SubWorkflowTimeoutGuard.expired} 의 경과 시간 비교로만 본다.
 */
export function armSubWorkflowTimeout(
  context: Pick<ExecutionContext, 'abortSignal'>,
  timeoutMs: number | undefined,
  now: () => number = Date.now,
): SubWorkflowTimeoutGuard {
  if (!timeoutMs || timeoutMs <= 0) return NO_TIMEOUT;

  const startedAt = now();
  const controller = new AbortController();
  const previousSignal = context.abortSignal;
  const onPreviousAbort = () => controller.abort(previousSignal?.reason);
  if (previousSignal?.aborted) {
    onPreviousAbort();
  } else {
    previousSignal?.addEventListener('abort', onPreviousAbort, { once: true });
  }
  context.abortSignal = controller.signal;

  let fired = false;
  let timer: NodeJS.Timeout | undefined;
  if (timeoutMs <= MAX_TIMER_DELAY_MS) {
    timer = setTimeout(() => {
      fired = true;
      if (!controller.signal.aborted) {
        controller.abort(new SubWorkflowTimeoutAbortReason(timeoutMs));
      }
    }, timeoutMs);
    timer.unref?.();
  }

  const expired = () => fired || now() - startedAt >= timeoutMs;
  return {
    timeoutMs,
    expired,
    throwIfExpired: () => {
      if (expired()) throw new SubWorkflowTimeoutError(timeoutMs);
    },
    disarm: () => {
      if (timer) clearTimeout(timer);
      previousSignal?.removeEventListener('abort', onPreviousAbort);
      // 다른 생산자가 그 사이 컨텍스트 신호를 덮어썼으면 건드리지 않는다. 내 신호가 걸려 있을 때만 되돌린다.
      if (context.abortSignal === controller.signal) {
        context.abortSignal = previousSignal;
      }
    },
  };
}
