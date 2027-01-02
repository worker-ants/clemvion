/**
 * Typed error 계층 — 서브 워크플로우 에러 코드 매핑(`mapSubWorkflowError`,
 * `nodes/flow/workflow/sub-workflow-error-output.ts`)이 분기에 사용한다.
 * 본 클래스들이 도입되기 전에는 handler 가 executor 의 throw
 * 메시지를 부분문자열 매칭으로 분류했고, executor 메시지를 무심코 손대면
 * silent regression 으로 모든 NOT_FOUND/TIMEOUT 케이스가 fallback
 * `SUB_WORKFLOW_FAILED` 로 떨어지는 위험이 있었다 (W-17).
 *
 * 이제 매핑은 `err instanceof WorkflowNotFoundError` 처럼 typed 분기를
 * 1차로 사용하고, 옛 메시지 매칭은 외부 throw 호환을 위한 defensive
 * backstop 으로 보조한다.
 *
 * **메시지 포맷 보존**: 옛 코드를 grep 으로 추적하는 호출자·테스트 (예:
 * `execution-engine.service.spec.ts` 의 `.rejects.toThrow('Workflow not
 * found: ...')`) 가 깨지지 않도록 클래스 `message` 는 옛 throw 와 동일
 * 패턴을 유지한다.
 */

/**
 * Client-safe typed error 기반 — execution-engine 의 client 경계(continuation ack /
 * publisher 동기 응답)에 도달하는 에러의 공통 계약 (spec/5-system/4-execution-engine.md
 * §7.5.2).
 *
 * 계약: `code` 는 안정 client-safe 코드(중앙 `ErrorCode` enum 값 또는 prefix 없는 시스템
 * 레벨 코드), `message`(표준 `Error.message`)는 **고정 client-safe 문자열**(내부 식별자
 * 미포함), `serverDetail` 은 **서버 로그 전용** 진단 상세로 **client 에 절대 노출하지
 * 않는다**.
 *
 * continuation ack 빌더(`websocket.gateway.ts#buildContinuationErrorAck`)는
 * `ExecutionError` 를 `{ error: message, errorCode: code }` 로 surface 하고, 그 외 임의
 * (non-`ExecutionError`) throw 는 고정 generic fallback + `EXECUTION_INTERNAL_ERROR` 로
 * 축약하면서 내부 message 는 서버 로그에만 기록한다 (누출 차단 보안 게이트).
 */
export abstract class ExecutionError extends Error {
  /** 안정 client-safe 코드. */
  abstract readonly code: string;
  /** 서버 로그 전용 진단 상세 — client 응답에 절대 포함하지 않는다. */
  readonly serverDetail?: string;

  protected constructor(message: string, serverDetail?: string) {
    super(message);
    this.serverDetail = serverDetail;
  }
}

/**
 * 대상 워크플로우 정의가 존재하지 않음. `executeInline` / `executeAsync` /
 * `executeSync` / `execute` 의 진입 검증에서 발생.
 *
 * `execute()` 에서는 워크플로우가 실행을 시작하는 쪽의 워크스페이스에 없을 때도 이 에러다(없는 id 와
 * 다른 워크스페이스의 id 를 구분하지 않는다). 서브 워크플로우 진입점은 다른 워크스페이스를
 * `WorkflowForbiddenWorkspaceError` 로 따로 알린다(노드 설정 결함을 에러 포트로 드러내는 층).
 */
export class WorkflowNotFoundError extends Error {
  readonly workflowId: string;
  constructor(workflowId: string) {
    super(`Workflow not found: ${workflowId}`);
    this.name = 'WorkflowNotFoundError';
    this.workflowId = workflowId;
  }
}

/**
 * sync 모드 sub-workflow 의 시간 한도 초과(REQ-SUBWF-012). Workflow 노드의 sync 호출은 `executeInline` 이
 * 한도를 넘긴 것을 보고 던진다(`sub-workflow-timeout.ts`). 입력을 기다리다 재개한 호출은 `driveCalledFrames` 가 같은
 * 판정을 한다. `executeSync` 는 던지지 않는다. 부른 쪽의 시한이 지나면 자식을 `cancelled` 로 닫고 상태로 알린다
 * (`awaited-child.ts`).
 */
export class SubWorkflowTimeoutError extends Error {
  readonly timeoutMs: number;
  constructor(timeoutMs: number) {
    super(`Sub-workflow execution timed out after ${timeoutMs}ms`);
    this.name = 'SubWorkflowTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/**
 * 서브 워크플로우 재귀 깊이가 한도(`SUB_WORKFLOW_MAX_RECURSION_DEPTH`)를 넘었다. 자식 실행을 만드는 두 진입점
 * (`executeSync` · `executeAsync`)이 워크플로우를 읽기 전에 던진다.
 */
export class SubWorkflowRecursionLimitError extends Error {
  constructor(depth: number, maxDepth: number) {
    super(`Sub-workflow recursion depth ${depth} exceeds maximum ${maxDepth}`);
    this.name = 'SubWorkflowRecursionLimitError';
  }
}

/**
 * Cross-workspace sub-workflow 호출 차단 (W-6 fail-closed). `assertSameWorkspace`
 * 가 (a) 대상 워크플로우가 호출자(부모)와 다른 워크스페이스이거나, (b) 호출자
 * workspace 컨텍스트(`callerWorkspaceId`)가 누락된 경우(격리 증명 불가 →
 * deny-by-default) throw 한다. `executeInline` / `executeSync` / `executeAsync`
 * 진입에서 발생하며, Sub-Workflow 핸들러가 `WORKFLOW_FORBIDDEN_WORKSPACE` 코드로
 * error 포트에 surface 한다.
 * spec/4-nodes/2-flow/1-workflow.md §2 W-6 · spec/5-system/3-error-handling.md §1.4.
 */
export class WorkflowForbiddenWorkspaceError extends Error {
  readonly targetWorkspaceId: string;
  readonly callerWorkspaceId?: string;
  constructor(targetWorkspaceId: string, callerWorkspaceId?: string) {
    super(
      callerWorkspaceId
        ? `WORKFLOW_FORBIDDEN_WORKSPACE: Sub-workflow ${targetWorkspaceId} is not accessible from workspace ${callerWorkspaceId}`
        : `WORKFLOW_FORBIDDEN_WORKSPACE: Sub-workflow ${targetWorkspaceId} invoked without caller workspace context`,
    );
    this.name = 'WorkflowForbiddenWorkspaceError';
    this.targetWorkspaceId = targetWorkspaceId;
    this.callerWorkspaceId = callerWorkspaceId;
  }
}

/** 입력 대기 경로에서 실행이 대기 중이 아닐 때의 고정 문구. */
const NOT_WAITING_MESSAGE = 'Execution is not waiting for input.';

/**
 * Phase 2.3 (변경 2.3) — publisher 측 사전 검증 실패 에러.
 *
 * spec/5-system/4-execution-engine.md §7.5.1 — 입력 receiver (controller / WS
 * gateway / EIA) 가 `nodeId → nodeExecutionId` DB lookup 단계에서 다음을 만나면
 * BullMQ enqueue 를 **시도하지 않고** 즉시 client 에 동기 에러를 반환한다.
 *
 * - 매칭 row 0건 — Execution 이 `waiting_for_input` 이 아니거나 nodeId 미일치.
 * - 매칭 row 2건 이상 — invariant 위반 (race / 데이터 손상). logger.warn 후 거부.
 *
 * ack 동기 응답 전용 — worker 측 비동기 실패인 `RESUME_*` (`RehydrationError`)
 * 와 직교한다. surface: WS gateway = ack `errorCode`, REST = 422 `INVALID_STATE`,
 * EIA = 409 `STATE_MISMATCH`.
 *
 * **보안 (review W-5)**: `message` 는 client 에 그대로 노출되므로 내부 식별자
 * (executionId, row 수) 를 담지 않는 고정 문자열이다. 진단용 상세는 `detail`
 * 필드에 담아 throw 측에서 서버 로그로만 기록한다.
 *
 * 생성자의 문구는 입력 대기 경로의 것이다. 다른 상황(마지막 턴 재시도의 사전 검사, 상태 머신의
 * 전이 거부)은 상황별 정적 팩토리로 만든다. `RetryLastTurnError` 와 같은 방식이다. 팩토리 문구도
 * 고정 문자열이고 코드는 모두 `INVALID_EXECUTION_STATE` 다(CLE-T-1RCCXE).
 */
export class InvalidExecutionStateError extends ExecutionError {
  readonly code = 'INVALID_EXECUTION_STATE' as const;

  constructor(detail?: string, message: string = NOT_WAITING_MESSAGE) {
    super(message, detail);
    this.name = 'InvalidExecutionStateError';
  }

  /** `retry_last_turn`: 대상 노드 실행이 없거나 다른 실행의 것이다. */
  static retryTargetNotFound(detail?: string): InvalidExecutionStateError {
    return new InvalidExecutionStateError(
      detail,
      'The node execution to retry was not found.',
    );
  }

  /** `retry_last_turn`: 대상 노드 실행이 `failed` 가 아니다. */
  static retryNodeNotFailed(detail?: string): InvalidExecutionStateError {
    return new InvalidExecutionStateError(
      detail,
      'Only a failed node execution can be retried.',
    );
  }

  /** `retry_last_turn`: 실행이 아직 `failed` 로 끝나지 않았거나 행이 없다. */
  static retryExecutionNotFailed(detail?: string): InvalidExecutionStateError {
    return new InvalidExecutionStateError(
      detail,
      'The last turn can be retried only after the execution has failed.',
    );
  }

  /** `retry_last_turn`: 같은 실행의 다른 재시도 턴이 아직 돈다. */
  static retryInProgress(detail?: string): InvalidExecutionStateError {
    return new InvalidExecutionStateError(
      detail,
      'Another retry of this execution is in progress.',
    );
  }

  /**
   * 상태 머신이 허용하지 않는 전이(`assertTransition`). 두 상태 값은 서버 로그용 `serverDetail` 에만
   * 담는다.
   */
  static invalidTransition(
    from: string,
    to: string,
  ): InvalidExecutionStateError {
    return new InvalidExecutionStateError(
      `Invalid state transition: cannot transition from "${from}" to "${to}"`,
      'This execution cannot change to the requested state.',
    );
  }

  /** @deprecated use {@link serverDetail} (CLE-EXEC-WORKER-ACK); remove after callers migrated (spec §7.5.1). */
  get detail(): string | undefined {
    return this.serverDetail;
  }
}

/**
 * AI Agent multi-turn `execution.retry_last_turn` (spec/5-system/
 * 6-websocket-protocol.md §4.2 / spec/5-system/4-execution-engine.md §1.3) 의
 * retry 진입 검증 실패 에러 계층. `RetryLastTurnError` 의 `code` 가 WS ack 의
 * nested `error: { code, message }` 로 surface 된다 (continuation 명령의 평면
 * `errorCode` 와 다른 계층 — 의도된 분리).
 *
 * **보안**: `message` 는 client 에 노출되므로 내부 식별자를 담지 않는 고정
 * 문자열이다. `InvalidExecutionStateError` 와 동일한 정책.
 *
 * W8: 문자열 이중 정의 제거 — `RetryLastTurnErrorCode` 를 `ErrorCode` 의 retry
 * 코드 3종에서 derive 해 단일 SoT 유지. 런타임 동작 변경 없음.
 */
import { ParkReleaseSignal } from '../../shared/execution-resume/park-release-signal';
import { EngineErrorCode, ErrorCode } from '../../nodes/core/error-codes';
import { isAbortErrorLike } from '../../nodes/core/abort-error.util';
import { SHUTDOWN_INTERRUPTED_EXECUTION_MESSAGE } from './shutdown/shutdown.constants';

export type RetryLastTurnErrorCode =
  | typeof ErrorCode.RETRY_STATE_NOT_FOUND
  | typeof ErrorCode.NODE_NOT_RETRYABLE
  | typeof ErrorCode.RETRY_TOO_EARLY;

export class RetryLastTurnError extends ExecutionError {
  readonly code: RetryLastTurnErrorCode;

  constructor(code: RetryLastTurnErrorCode, message: string, detail?: string) {
    super(message, detail);
    this.code = code;
    this.name = 'RetryLastTurnError';
  }

  /** @deprecated use {@link serverDetail} (CLE-EXEC-WORKER-ACK); remove after callers migrated. */
  get detail(): string | undefined {
    return this.serverDetail;
  }

  /** `_retryState` 부재 / 만료 / 이미 소비됨. */
  static notFound(detail?: string): RetryLastTurnError {
    return new RetryLastTurnError(
      ErrorCode.RETRY_STATE_NOT_FOUND,
      'Retry state not found or expired.',
      detail,
    );
  }

  /** 노드가 retryable error 로 종결되지 않음 (`retryable !== true`). */
  static notRetryable(detail?: string): RetryLastTurnError {
    return new RetryLastTurnError(
      ErrorCode.NODE_NOT_RETRYABLE,
      'This node cannot be retried.',
      detail,
    );
  }

  /** `retryAfterSec` 카운트다운 종료 전 호출. */
  static tooEarly(detail?: string): RetryLastTurnError {
    return new RetryLastTurnError(
      ErrorCode.RETRY_TOO_EARLY,
      'Retry requested before the retry-after window elapsed.',
      detail,
    );
  }
}

/**
 * 노드를 돌리던 중에 서버가 실행을 끊었다는 sentinel 의 공통 부모다([노드 취소] 규칙 23).
 * 워크플로우 시간 한도({@link ExecutionTimeLimitError})와 안전 종료({@link ServerShutdownInterruptedError})가 있다.
 *
 * 엔진은 이 계열을 노드 에러 처리 정책 · 컨테이너 항목 에러 정책보다 먼저 다시 던지고, 노드 실행과 실행을
 * `cancelled` 가 아니라 `failed` 로 기록하며 `code` 를 `error.code` 에 남긴다. `message` 는 고정 문자열만 쓴다
 * (REST · WS 로 나간다). `ExecutionError` 계층 밖에 두는 이유는 {@link ExecutionTimeLimitError} 의 설계 경계와 같다.
 */
export abstract class ExecutionInterruptedError extends Error {
  abstract readonly code: string;
}

/**
 * 노드 핸들러가 런타임 실패를 `port: 'error'` 로 내보냈는데 그 에러 포트에 연결선이 없을 때 던지는 sentinel. 실행은
 * Stop Workflow 정책처럼 실패로 끝난다. 실행을 마감하는 쪽이 `code` 를 `Execution.error` 에 남긴다
 * ({@link toExecutionErrorRecord}).
 */
export class ErrorPortFallbackError extends Error {
  /** 외부 Execution.error.code 로 직렬화 — FE/알림이 이 값으로 분기 가능. */
  readonly code = 'ERROR_PORT_FALLBACK';
  constructor(message: string) {
    super(message);
    this.name = 'ErrorPortFallbackError';
  }
}

/**
 * 실행을 `failed` 로 마감할 때 `Execution.error` 에 쓰는 값. 일반 마감(`finalizeFailedExecution`)과 마지막 턴 재시도의
 * 마감(`RetryTurnService.failRetryExecution`)이 함께 쓴다.
 *
 * `code` 는 엔진이 던진 세 가지({@link ErrorPortFallbackError} · {@link ExecutionInterruptedError} ·
 * {@link InputWaitEndSignal})에서만 옮긴다. 다른 에러에 우연히 있는 `code` 가 `Execution.error` 로 새지 않게 타입으로 좁힌다
 * (`review/code/2026/05/29/01_22_01` side_effect).
 */
export function toExecutionErrorRecord(error: unknown): {
  message: string;
  code?: string;
} {
  return {
    message: error instanceof Error ? error.message : String(error),
    ...(error instanceof ErrorPortFallbackError ||
    error instanceof ExecutionInterruptedError ||
    error instanceof InputWaitEndSignal
      ? { code: error.code }
      : {}),
  };
}

/**
 * 입력을 기다릴 수 없는 실행의 노드가 입력을 기다리려 할 때 던지는 신호의 공통 부모다. Background 본문
 * ({@link BackgroundBodyInputWaitSignal})과 결과를 기다리는 자식 실행({@link CalledExecutionInputWaitSignal})이 있다.
 *
 * 노드 실패가 아니므로 노드 에러 처리 정책 · 재시도 · 에러 포트 · 컨테이너 항목 에러 정책이 다루지 않는다. 대기 노드에서
 * 바깥으로 올라가며 지나는 노드의 실행 기록을 `skipped` + `code` 로 닫는다.
 *
 * `message` 는 노드 실행의 `error.message` 로 저장돼 화면과 API 에 나간다. 실행 ID 같은 내부 값을 넣지 않는다.
 *
 * @internal
 */
export abstract class InputWaitEndSignal extends Error {
  abstract readonly code: string;
}

/**
 * Background 본문의 노드나 본문이 동기로 부른 서브 워크플로우의 노드가 입력을 기다려야 할 때 던지는 신호. 본문은
 * 밖에서 재개할 경로가 없어 기다리지 않고 그 지점에서 끝난다(REQ-BGRUN-010,
 * [컨테이너 안 Background 「본문의 입력 대기」](CLE-EXEC-CONTAINER-BG#본문의-입력-대기)).
 *
 * 대기 노드에서 바깥 호출 Workflow 노드까지 올라가며 각자의 실행 기록을 `skipped` 로 닫고, `executeBackgroundSubgraph` 가
 * 받아 본문을 에러 없이 끝낸다.
 *
 * park 를 뜻하는 {@link ParkReleaseSignal} 과 나눈다. 그 신호를 받는 쪽은 실행 행에 대기 상태가 이미 저장됐다고 본다.
 *
 * @internal
 */
export class BackgroundBodyInputWaitSignal extends InputWaitEndSignal {
  readonly code = EngineErrorCode.BACKGROUND_BODY_INPUT_WAIT;

  constructor(waitingNodeLabel: string) {
    super(
      `The Background body ended at "${waitingNodeLabel}" because that node needs user input and a Background body cannot wait for it.`,
    );
    this.name = 'BackgroundBodyInputWaitSignal';
  }
}

/**
 * 결과를 기다리는 자식 실행의 노드가 입력을 기다리려 할 때 던지는 신호. 부른 쪽의 시한이 짧아 입력이 올 때까지 기다릴 수
 * 없으므로 자식을 `failed` 로 끝낸다([결과를 기다리는 자식 실행 「입력 대기를 허용하지 않는다」](CLE-EXEC-AWAIT)).
 *
 * @internal
 */
export class CalledExecutionInputWaitSignal extends InputWaitEndSignal {
  readonly code = EngineErrorCode.CALLED_EXECUTION_INPUT_WAIT;

  constructor() {
    super(
      'This workflow was called for a result and cannot wait for user input.',
    );
    this.name = 'CalledExecutionInputWaitSignal';
  }
}

/**
 * 재시도와 컨테이너의 항목 에러 정책이 다루지 않고 다시 던지는 에러인가. 사용자 취소 · 서버 쪽 중단([노드 취소] 규칙 23) ·
 * 입력을 기다릴 수 없는 실행의 입력 대기다. 실행을 끝내는 에러를 새로 만들면 여기에 더한다. 노드 재시도 · ForEach ·
 * Parallel · {@link isEngineControlSignal} 이 함께 쓴다.
 *
 * {@link ParkReleaseSignal} 은 실행의 끝이 아니라서 넣지 않는다.
 */
export function endsRunBeforeErrorPolicy(err: unknown): boolean {
  return (
    err instanceof ExecutionCancelledError ||
    err instanceof ExecutionInterruptedError ||
    err instanceof InputWaitEndSignal
  );
}

/**
 * 서브 워크플로우 호출을 지나가는 에러 중 **호출자가 자기 실패로 바꾸지 않고 그대로 두어야 하는 엔진 제어 신호**다.
 * park({@link ParkReleaseSignal}) · 입력을 기다릴 수 없는 실행의 입력 대기({@link InputWaitEndSignal}) ·
 * 사용자 실행 중지({@link ExecutionCancelledError}) · 서버 쪽 중단({@link ExecutionInterruptedError})이 있고, 각자
 * 엔진이 따로 마감한다.
 *
 * `executeInline` 의 한도 초과 변환과 서브 워크플로우 실패의 에러 포트 흡수 판단이 이 공통 부분을 함께 쓴다.
 * 흡수 판단(`isSubWorkflowPassThroughError`)은 `WorkflowHandler` 의 실시간 호출과 park 뒤 재개하는 엔진 경로가 같이 쓴다.
 * 두 곳의 나머지 조건은 목적이 달라 각자 둔다. `executeInline` 은 이미 던져진
 * {@link SubWorkflowTimeoutError} 를 다시 감싸지 않고, 흡수 판단은 노드 취소(`AbortError`)도 다시 던진다.
 */
export function isEngineControlSignal(err: unknown): boolean {
  return err instanceof ParkReleaseSignal || endsRunBeforeErrorPolicy(err);
}

/**
 * 호출 중 난 에러가 이 노드의 런타임 실패가 아니라서 에러 포트로 보내지 않고 다시 던질 에러인지 본다.
 * 핸들러와 엔진의 재개 경로(`captureCalledFrameFailure`)가 같은 기준을 쓴다.
 *
 * - park 신호(`ParkReleaseSignal`): 서브 워크플로우 안의 블로킹 노드가 park 했다. 엔진이 세그먼트를 끝내고
 *   rehydration 으로 재개한다.
 * - 입력을 기다릴 수 없는 실행의 입력 대기(`InputWaitEndSignal`): 엔진이 이 노드 실행을 `skipped` 로 닫고 Background
 *   본문이나 결과를 기다리는 자식 실행을 끝낸다.
 * - 사용자 실행 중지(`ExecutionCancelledError`): 노드 경계 취소 가드가 던진다. 에러 포트로 흡수하면 하류가 한 번 더
 *   돌고, 취소가 `SUB_WORKFLOW_FAILED` 로 잘못 분류되고, 에러 연결선이 없으면 실행이 `cancelled` 대신 `failed`
 *   로 끝난다.
 * - 서버 쪽 중단(`ExecutionInterruptedError`: 안전 종료 · 워크플로우 시간 한도)과 노드 취소(`AbortError`): 엔진이
 *   이 노드 실행을 `failed` · `cancelled` 로 마감한다([노드 취소] 규칙 20 · 23).
 *
 * @internal
 */
export function isSubWorkflowPassThroughError(err: unknown): boolean {
  return isEngineControlSignal(err) || isAbortErrorLike(err);
}

/**
 * PR2a — 엔진 레벨 active-running 누적 타임아웃 초과 (spec §8).
 *
 * 단일 Execution 의 누적 active 세그먼트 시간이 한도(기본 30분)를 초과하면 dispatch
 * loop 가 본 에러를 throw 한다. run 실패 빌더(`runExecution` / resume)가 본 sentinel
 * 타입을 인지해 `Execution.error.code = EXECUTION_TIME_LIMIT_EXCEEDED` 로 보존한다
 * (임의 Error 의 우발적 `.code` 누수를 막는 `ErrorPortFallbackError` 와 동일 패턴).
 * Code 노드의 스크립트 타임아웃은 노드의 `error` 포트로 나가는 `CODE_TIMEOUT` 이고 이 에러와 별개다(CLE-API-ERRCODES-EXEC).
 *
 * W3(ai-review SECURITY) — `.message` 는 고정 문자열만. 누적 ms / 한도 ms 수치는
 * REST API 응답·WS 이벤트에 노출되므로 `activeRunningMs` / `limitMs` 프로퍼티로 분리해
 * 서버 로그 전용으로 기록한다 (`assertActiveTimeWithinLimit` 호출 지점에서 logger.warn).
 */
/**
 * **설계 경계 (I-3, ai-review)**: `ExecutionTimeLimitError` 는 `ExecutionError` 계층
 * 밖(`extends Error`)에 의도적으로 남겨져 있다 — dispatch loop 가 execution 레벨에서
 * throw 하는 sentinel 로, continuation ack (submit_form / submit_message 등) 의 동기
 * 경로에 도달하지 않는다. 해당 경로에 도달하면 `buildContinuationErrorAck` 가 비-typed
 * generic fallback + `EXECUTION_INTERNAL_ERROR` 로 축약하는 보안 게이트를 거친다
 * (누출 없음). `ExecutionError` 로 승격하면 code/message 가 continuation ack 에 직접
 * surface 되므로 현재 구조를 의도적으로 유지한다 (spec §7.5.2).
 */
export class ExecutionTimeLimitError extends ExecutionInterruptedError {
  readonly code = ErrorCode.EXECUTION_TIME_LIMIT_EXCEEDED;
  /** 서버 로그 전용. REST/WS 에 노출하지 않는다. */
  readonly activeRunningMs: number;
  /** 서버 로그 전용. REST/WS 에 노출하지 않는다. */
  readonly limitMs: number;

  /**
   * @param activeRunningMs 누적 active-running 시간(ms). waiting_for_input 제외.
   * @param limitMs 설정된 한도(ms). `resolveMaxActiveRunningMs()` 반환값.
   */
  constructor(activeRunningMs: number, limitMs: number) {
    super(`Execution active-running time limit exceeded.`);
    this.name = 'ExecutionTimeLimitError';
    this.activeRunningMs = activeRunningMs;
    this.limitMs = limitMs;
  }
}

/**
 * 안전 종료가 유예 시간을 넘긴 실행을 끊었다([안전 종료와 영속 재개 큐] 「안전 종료」, [노드 취소] 규칙 23).
 * 실행 신호를 `shutdown` 태그로 abort 했거나 노드 경계에서 `failed` + `SERVER_INTERRUPTED` 로 표시된 행을 보면
 * 엔진이 던진다. 문구는 안전 종료의 일괄 UPDATE 가 실행 행에 쓰는 문구와 같다.
 */
export class ServerShutdownInterruptedError extends ExecutionInterruptedError {
  readonly code = EngineErrorCode.SERVER_INTERRUPTED;

  constructor() {
    super(SHUTDOWN_INTERRUPTED_EXECUTION_MESSAGE);
    this.name = 'ServerShutdownInterruptedError';
  }
}

/**
 * `execution.submit_message` 의 사용자 메시지가 최대 길이를 초과 (publisher 측 동기
 * 검증, spec/5-system/4-execution-engine.md §7.5.2). continuation ack 에
 * `errorCode='EXECUTION_MESSAGE_TOO_LONG'` 로 surface 된다.
 *
 * 보안: `message` 는 고정 client-safe 문자열 — 한도/실제 길이 수치는 `serverDetail`(서버
 * 로그 전용)에만 담는다 (`ExecutionTimeLimitError` 의 수치 분리 정책과 동일).
 */
export class MessageTooLongError extends ExecutionError {
  readonly code = ErrorCode.EXECUTION_MESSAGE_TOO_LONG;

  constructor(maxLength: number, actualLength?: number) {
    super(
      'Message exceeds the maximum allowed length.',
      actualLength !== undefined
        ? `length=${actualLength} max=${maxLength}`
        : `max=${maxLength}`,
    );
    this.name = 'MessageTooLongError';
  }
}

/**
 * field-level 검증 에러 응답 body 의 detail item (`details[]`). 두 진입점
 * (executions.controller / interaction.service) 과 `FormValidationError.toHttpDetails()`
 * 가 공유하는 **단일 SoT** — 한쪽만 변경 시 타입 불일치 위험을 제거한다 (W-3).
 * `code` 는 현재 단계 `'INVALID_FIELD'` 단일 값 (`ErrorCode.INVALID_FIELD`).
 */
export interface ValidationDetail {
  field: string;
  message: string;
  /** 현재 단계 단일 값 `'INVALID_FIELD'` (`ErrorCode.INVALID_FIELD`) — 타입 레벨 계약 고정. */
  code: 'INVALID_FIELD';
}

/**
 * `execution.submit_form` 의 제출 데이터가 폼 노드 field 검증(필수 / type / length / 범위 / pattern /
 * 선택지 / file MIME·크기·개수)을 통과하지 못함 (publisher 측 동기 검증 —
 * spec/4-nodes/6-presentation/4-form.md §4·§6.2, spec/5-system/14-external-interaction-api.md §5.1).
 * `assertFormSubmissionValid` 가 `validateScalarField`/`validateFileField` 로
 * **FIRST 오류**만 surface 한다. EIA REST 는 `400 VALIDATION_ERROR` + `details[{field,
 * message, code:'INVALID_FIELD'}]`, WS ack 는 평면 `errorCode='VALIDATION_ERROR'` 로 매핑.
 * publish 전에 throw 되므로 execution 은 `waiting_for_input` 유지(재제출 가능).
 *
 * 보안: `message` 는 검증 규칙 기반 client-safe 문자열(필드 값 자체는 미포함).
 */
export class FormValidationError extends ExecutionError {
  readonly code = ErrorCode.VALIDATION_ERROR;
  /** 오류가 발생한 field 명 — EIA `details[].field`. */
  readonly field: string;

  constructor(field: string, message: string) {
    super(message);
    this.field = field;
    this.name = 'FormValidationError';
  }

  /**
   * HTTP 응답 body 형태의 details 배열을 반환 (W-6). 두 진입점(executions.controller /
   * interaction.service) 의 `FormValidationError → BadRequestException` 변환 로직을
   * 단일 SoT 로 일원화해 하나 수정 시 다른 쪽 누락 위험을 제거한다.
   *
   * 반환 타입은 `ReadonlyArray<ValidationDetail>` — 현재 단계 FIRST 오류만 포함
   * (details 배열 길이 항상 1).
   */
  toHttpDetails(): ReadonlyArray<ValidationDetail> {
    return [
      {
        field: this.field,
        message: this.message,
        code: ErrorCode.INVALID_FIELD,
      },
    ];
  }
}

/**
 * 실행이 입력 대기 중 취소될 때 던지는 sentinel. 엔진 cancel 경로(throw)와
 * `RetryTurnService.failRetryExecution` 의 `instanceof` 판별이 **동일 클래스**로
 * 식별돼야 하므로, 양쪽이 공유하는 leaf 에러 모듈(본 파일)에 둔다 — engine↔retry
 * value cross-import 순환 회피 (C-1 step4).
 *
 * @internal — 원칙상 execution-engine 모듈 내부 cancel 전파 전용 sentinel이나,
 * `nodes/flow/workflow/workflow.handler.ts` 는 **동일한 이유로 sanctioned 예외**다:
 * `executeInline` 이 부모 executionId 를 공유하는 sync sub-workflow 실행이라, 노드
 * 경계 cancel 가드가 이 에러를 던지면 `ParkReleaseSignal` 과 대칭으로 재throw 해야
 * error 포트로 삼켜지지 않는다(ai-review C1, 2026-07-26 — 삼키면 하류 1홉이 계속
 * dispatch 되고 취소가 `SUB_WORKFLOW_FAILED` 로 오분류된다). 그 외 모듈 외부 직접
 * 참조는 금지.
 */
export class ExecutionCancelledError extends Error {
  /**
   * `message` 는 선택 — 기본값은 park(대기 중 취소) 경로의 기존 문구를 그대로 유지해
   * 호출부 호환을 깨지 않는다. dispatch 사전 cancel 체크(§2.3)처럼 park 이 아닌
   * 경로는 자기 문맥에 맞는 문구를 넘긴다(기존 문구를 쓰면 원인을 오도한다).
   * 분류는 어느 경로든 `instanceof` 로 하므로 문구가 판정에 영향을 주지 않는다.
   */
  constructor(message = 'Execution cancelled while waiting for input') {
    super(message);
    this.name = 'ExecutionCancelledError';
  }
}

/**
 * `markNodeCancelled` 가 어느 단계에서 실패했는지 알리는 표지 오류(CLE-T-J6GRJ9).
 *
 * 마킹은 `save()` 다음에 `NODE_CANCELLED` 발행 순서로 간다. 두 단계는 실패의 뜻이 다르다.
 * - `save`: 행이 CANCELLED 로 커밋되지 않았다. 행이 non-terminal 로 남을 수 있다.
 * - `emit`: 행은 CANCELLED 로 커밋됐다. 클라이언트 타임라인만 terminal 이벤트를 받지 못했다.
 *
 * 짝 전이 종결 가드(`linked-transition-guard.ts`)가 이 값으로 진단 로그를 나눠 쓴다.
 * `message` 는 원본 오류의 것을 그대로 둔다. `executeNode` 처럼 이 오류가 그대로 전파되는
 * 경로에서 상위가 기록하는 실패 문구가 바뀌지 않게 하려는 것이다. 원본은 `cause` 에 있다.
 *
 * @internal — execution-engine 모듈 내부 전용.
 */
export class NodeCancelMarkingError extends Error {
  constructor(
    readonly stage: 'save' | 'emit',
    readonly nodeExecutionId: string,
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = 'NodeCancelMarkingError';
  }
}
