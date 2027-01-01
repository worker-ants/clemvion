import type { ExecutionContext } from '../../nodes/core/node-handler.interface';
import type {
  ResumeCallStackFrame,
  RunningCallStackFrame,
} from '../../shared/execution-resume/resume-call-stack.types';
import {
  SubWorkflowTimeoutError,
  isEngineControlSignal,
} from './workflow-errors';

/**
 * 동기 서브 워크플로우 호출의 시간 한도(REQ-SUBWF-012)가 `controller.abort(reason)` 에 싣는 `reason` 이다.
 *
 * 이름을 `AbortError` 로 둔다. `fetch` 와 `signal.throwIfAborted()` 는 `reason` 을 그대로 던지므로 안쪽 노드는
 * 다른 노드 취소와 같이 `AbortError` 로 끝나고 엔진은 그 노드 실행을 `cancelled` 로 기록한다([노드 취소] 규칙 3 · 19).
 * 서버 쪽 중단 태그(`ServerAbortReason`)가 아니므로 `failed` 로 바뀌지 않는다. 호출 결과를 에러 포트로 보내는 일은
 * `executeInline` 과 재개 경로(`driveCalledFrames`)가 `SubWorkflowTimeoutError` 로 맡는다.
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
 * 계속 돈다. 노드 경계 가드와 컨테이너 executor 는 `rethrowCallerAbort`(`run-ending.ts`)로 정책보다 먼저 다시 던진다.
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
 * 컨테이너 executor(ForEach · Map · Parallel 등)와 노드 경계 가드(`assertNodeBoundary`)는 직접 부르지 않고
 * `rethrowCallerAbort`(`run-ending.ts`)를 부른다.
 */
export function rethrowSubWorkflowTimeout(
  signal: AbortSignal | undefined,
): void {
  const timedOut = subWorkflowTimeoutOf(signal);
  if (timedOut) throw timedOut;
}

/** {@link armSubWorkflowTimeout} 가 돌려주는 한도 하나. */
export interface SubWorkflowTimeoutGuard {
  /** 호출에 정한 한도(ms). 이미 쓴 시간을 빼지 않은 값이다. 한도를 걸지 않았으면 `0` 이다. */
  readonly timeoutMs: number;
  /** 호출의 누적 실행 시간(ms). 이미 쓴 시간에 건 뒤로 지난 시간을 더한 값이다. 한도를 걸지 않았으면 `0` 이다. */
  activeRunningMs(): number;
  /** 한도를 넘겼는지. 타이머가 울렸거나 누적 실행 시간이 `timeoutMs` 이상이면 `true` 다. */
  expired(): boolean;
  /** 한도를 넘겼으면 {@link SubWorkflowTimeoutError} 를 던진다. 아니면 아무것도 하지 않는다. */
  throwIfExpired(): void;
  /**
   * 한도를 넘긴 뒤에 난 에러(한도 신호로 끊긴 안쪽 노드의 `AbortError` 포함)를 {@link SubWorkflowTimeoutError} 로
   * 바꿔 돌려준다. 한도를 넘기지 않았으면 받은 에러를 그대로 돌려준다. park · 사용자 실행 중지 · 서버 쪽 중단 · 입력
   * 대기 종료(`isEngineControlSignal`)도 그대로다. 각자 엔진이 따로 마감한다.
   */
  asTimeoutError(err: unknown): unknown;
  /** 타이머와 바깥 신호 구독을 풀고 컨텍스트 신호를 되돌린다. 호출부는 `finally` 에서 꼭 부른다. 여러 번 불러도 된다. */
  disarm(): void;
}

/** `setTimeout` 이 받는 가장 긴 지연. 이보다 길면 Node.js 가 바로 실행한다. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

const NO_TIMEOUT: SubWorkflowTimeoutGuard = {
  timeoutMs: 0,
  activeRunningMs: () => 0,
  expired: () => false,
  throwIfExpired: () => {},
  asTimeoutError: (err) => err,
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
 * 입력을 기다리다 재개한 호출은 앞 구간에서 쓴 시간을 `spentMs` 로 받아 남은 시간만큼만 기다린다. 남은 시간이 없으면
 * 거는 즉시 한도를 넘긴 것으로 본다.
 *
 * `timeoutMs` 가 `0` 이하이거나 비어 있으면 아무것도 하지 않는다(무제한). 그래서 쓴 시간을 뺀 값을 `timeoutMs` 로
 * 넘기지 않는다. `setTimeout` 이 받지 못하게 긴 시간이 남았으면 타이머 없이 {@link SubWorkflowTimeoutGuard.expired} 의
 * 시간 비교로만 본다.
 */
export function armSubWorkflowTimeout(
  context: Pick<ExecutionContext, 'abortSignal'>,
  timeoutMs: number | undefined,
  spentMs = 0,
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
  const remainingMs = Math.max(timeoutMs - spentMs, 0);
  if (remainingMs <= MAX_TIMER_DELAY_MS) {
    timer = setTimeout(() => {
      fired = true;
      if (!controller.signal.aborted) {
        controller.abort(new SubWorkflowTimeoutAbortReason(timeoutMs));
      }
    }, remainingMs);
    timer.unref?.();
  }

  const activeRunningMs = () => spentMs + Math.max(now() - startedAt, 0);
  const expired = () => fired || activeRunningMs() >= timeoutMs;
  return {
    timeoutMs,
    activeRunningMs,
    expired,
    throwIfExpired: () => {
      if (expired()) throw new SubWorkflowTimeoutError(timeoutMs);
    },
    asTimeoutError: (err) =>
      expired() &&
      !isEngineControlSignal(err) &&
      !(err instanceof SubWorkflowTimeoutError)
        ? new SubWorkflowTimeoutError(timeoutMs)
        : err,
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

const isDuration = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0;

/**
 * 재개하는 호출 하나에 저장된 프레임의 남은 한도를 건다. 한도와 누적 실행 시간 가운데 하나라도 읽을 수 없으면 걸지
 * 않는다. 두 필드가 생기기 전에 멈춘 실행이 그렇고, 그 호출은 재개한 뒤 한도 없이 끝까지 돈다.
 */
export function armCallFrameTimeout(
  context: Pick<ExecutionContext, 'abortSignal'>,
  { timeoutMs, activeRunningMs }: ResumeCallStackFrame,
): SubWorkflowTimeoutGuard {
  return isDuration(timeoutMs) && isDuration(activeRunningMs)
    ? armSubWorkflowTimeout(context, timeoutMs, activeRunningMs)
    : NO_TIMEOUT;
}

/** 돌고 있는 호출의 프레임을 만든다. 한도를 건 호출이면 누적 실행 시간을 재는 `guard` 를 함께 둔다. */
export function runningCallFrame(
  {
    workflowId,
    invokerNodeId,
    recursionDepth,
  }: Pick<
    ResumeCallStackFrame,
    'workflowId' | 'invokerNodeId' | 'recursionDepth'
  >,
  guard: SubWorkflowTimeoutGuard,
): RunningCallStackFrame {
  return {
    workflowId,
    invokerNodeId,
    recursionDepth,
    ...(guard.timeoutMs > 0 ? { timeout: guard } : {}),
  };
}

/** 돌고 있는 호출의 프레임을 저장할 모양으로 바꾼다. 누적 실행 시간은 부른 때의 값이다. */
export function storedCallFrame({
  timeout,
  ...frame
}: RunningCallStackFrame): ResumeCallStackFrame {
  return timeout
    ? {
        ...frame,
        timeoutMs: timeout.timeoutMs,
        activeRunningMs: timeout.activeRunningMs(),
      }
    : frame;
}
