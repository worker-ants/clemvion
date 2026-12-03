/**
 * Workflow 노드가 서브 워크플로우 호출 실패를 런타임 에러 출력(`port: 'error'`)으로 바꾸는 규칙(REQ-SUBWF-018).
 *
 * 대기 없이 끝난 호출은 `WorkflowHandler` 가, 대기 뒤 재개한 호출은 엔진의 재개 경로(`routeCalledFrameFailure`)가 이
 * 규칙으로 출력을 만든다. 두 경로의 출력이 같아야 해서 핸들러 파일 밖의 이 모듈에 두고 둘 다 여기서 가져온다.
 * 엔진은 핸들러 파일을 import 하지 않는다.
 */
import {
  ErrorCode,
  ErrorCodeValue,
  truncateForErrorDetails,
} from '../../core/error-codes.js';
import {
  WorkflowNotFoundError,
  SubWorkflowTimeoutError,
  WorkflowForbiddenWorkspaceError,
} from '../../../modules/execution-engine/workflow-errors.js';
import type { WorkflowConfig } from './workflow.schema.js';

/** 동기 · 비동기 호출이 실행 중에 실패했을 때 이 노드의 출력(REQ-SUBWF-018). */
export interface SubWorkflowErrorOutput {
  config: Record<string, unknown>;
  output: {
    error: {
      code: ErrorCodeValue;
      message: string;
      details?: Record<string, unknown>;
    };
  };
  port: 'error';
}

/**
 * CONVENTIONS Principle 7 — 출력의 `config` 는 엔진이 평가하기 전 원문 설정을 그대로 돌려준다(`mapping.expression`
 * 이 `{{ ... }}` 템플릿일 수 있다). 핸들러와, 대기 뒤 재개한 호출의 실패를 이 노드 출력으로 바꾸는 엔진
 * (`routeCalledFrameFailure`)이 같은 모양을 쓰도록 둘 다 이 함수로 만든다.
 *
 * @internal
 */
export function buildWorkflowConfigEcho(
  rawConfig: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const c = rawConfig as unknown as Partial<WorkflowConfig>;
  return {
    workflowId: c.workflowId,
    workflowName: c.workflowName,
    mode: c.mode ?? 'sync',
    inputMapping: c.inputMapping,
    timeout: c.timeout,
  };
}

/**
 * CONVENTIONS §3.2 — a sub-workflow runtime failure is a runtime error,
 * not a pre-flight one, so it routes to the `error` port with a
 * standardized envelope rather than propagating the exception.
 *
 * Error code is mapped from the executor's thrown message; see
 * {@link mapSubWorkflowError}. The user-visible message is truncated to
 * keep error envelopes within reasonable size and to limit accidental
 * leaks of long internal stack frames or PII.
 *
 * 대기 뒤 재개한 동기 호출이 실패할 때도 엔진(`routeCalledFrameFailure`)이 이 함수로 같은 출력을 만든다.
 *
 * @internal
 */
export function buildSubWorkflowErrorOutput(
  configEcho: Record<string, unknown>,
  err: unknown,
): SubWorkflowErrorOutput {
  const rawMessage = err instanceof Error ? err.message : String(err);
  return {
    config: configEcho,
    output: {
      error: {
        code: mapSubWorkflowError(err),
        message: truncateForErrorDetails(rawMessage) ?? '',
        details: {
          workflowId: configEcho.workflowId,
          mode: configEcho.mode,
        },
      },
    },
    port: 'error',
  };
}

/**
 * Map a sub-workflow executor error to a CONVENTIONS §3.2 error code.
 * Exported for unit testing.
 *
 * **Primary**: `instanceof` 분기. `WorkflowExecutor` 구현이 typed error
 * (`WorkflowNotFoundError` / `SubWorkflowTimeoutError`) 를 throw 하면 본
 * 분기가 우선 매칭된다 — executor 메시지를 손대도 silent regression 이
 * 발생하지 않는다.
 *
 * **Fallback**: 메시지 부분문자열 매칭. 외부 throw (third-party executor
 * 어댑터 / queue layer / 옛 호출자) 가 plain `Error` 를 던질 때를 위한
 * defensive backstop. Queue 실패는 현재 typed error 가 없어 메시지 매칭만
 * 으로 매핑된다 (`SUB_WORKFLOW_QUEUE_FAILED`).
 *
 * 어느 분기도 매칭 안 되면 generic `SUB_WORKFLOW_FAILED`.
 *
 * @internal
 */
export function mapSubWorkflowError(err: unknown): ErrorCodeValue {
  if (err instanceof WorkflowNotFoundError) {
    return ErrorCode.SUB_WORKFLOW_NOT_FOUND;
  }
  if (err instanceof SubWorkflowTimeoutError) {
    return ErrorCode.SUB_WORKFLOW_TIMEOUT;
  }
  if (err instanceof WorkflowForbiddenWorkspaceError) {
    return ErrorCode.WORKFLOW_FORBIDDEN_WORKSPACE;
  }
  // Defensive backstop — 외부 executor / queue layer 가 plain Error 로 던진
  // 경우 메시지 토큰으로 분류. typed error 가 도입된 in-process executor
  // 에서는 도달하지 않는다.
  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();
  if (lower.includes('workflow not found')) {
    return ErrorCode.SUB_WORKFLOW_NOT_FOUND;
  }
  // Match only the executor's actual phrasing
  // (`Sub-workflow execution timed out after Nms`). The bare token
  // "timeout" is intentionally rejected so unrelated inner-node errors
  // (e.g. "PostgreSQL connection timeout") do not get reclassified as
  // sub-workflow timeouts.
  if (lower.includes('timed out')) {
    return ErrorCode.SUB_WORKFLOW_TIMEOUT;
  }
  if (
    lower.includes('queue') &&
    (lower.includes('failed') ||
      lower.includes('enqueue') ||
      lower.includes('reject'))
  ) {
    return ErrorCode.SUB_WORKFLOW_QUEUE_FAILED;
  }
  // W-6 workspace 격리 차단 — typed WorkflowForbiddenWorkspaceError 가 위에서
  // 잡히지만, 외부가 plain Error(prefix 보존)로 던진 경우의 defensive backstop.
  if (lower.includes('workflow_forbidden_workspace')) {
    return ErrorCode.WORKFLOW_FORBIDDEN_WORKSPACE;
  }
  return ErrorCode.SUB_WORKFLOW_FAILED;
}
