import {
  NodeHandler,
  NodeHandlerOutput,
  ValidationResult,
  ExecutionContext,
} from '../../core/node-handler.interface.js';
import { evaluateMetadataBlockingErrors } from '../../core/metadata-validation.js';
import {
  ErrorCode,
  ErrorCodeValue,
  truncateForErrorDetails,
} from '../../core/error-codes.js';
import { WorkflowExecutor } from '../../core/workflow-executor.interface.js';
import { isDryRun } from '../../core/dry-run.util.js';
import { isAbortErrorLike } from '../../core/abort-error.util.js';
import {
  WorkflowNotFoundError,
  SubWorkflowTimeoutError,
  WorkflowForbiddenWorkspaceError,
  isEngineControlSignal,
} from '../../../modules/execution-engine/workflow-errors.js';
import {
  SUB_WORKFLOW_DEFAULT_TIMEOUT_SECONDS,
  workflowNodeMetadata,
} from './workflow.schema.js';
import { SUB_WORKFLOW_MAX_RECURSION_DEPTH } from '../../core/node-types.constants.js';

interface MappingDef {
  paramName: string;
  expression: unknown;
}

interface WorkflowConfig {
  workflowId: string;
  workflowName?: string;
  mode: 'sync' | 'async';
  inputMapping?: MappingDef[];
  timeout?: number;
}

export class WorkflowHandler implements NodeHandler {
  metadata = workflowNodeMetadata;

  constructor(private readonly executionEngine: WorkflowExecutor) {}

  validate(config: Record<string, unknown>): ValidationResult {
    // Schema SSOT (warningRules + validateConfig) covers workflowId-required +
    // timeout numeric range + inputMapping per-item paramName. The mode enum
    // guard remains handler-side as a defensive check for direct callers.
    const errors = [...evaluateMetadataBlockingErrors(this.metadata, config)];
    const { mode, workflowId } = config as unknown as WorkflowConfig;
    if (workflowId !== undefined && typeof workflowId !== 'string') {
      errors.push('workflowId is required and must be a string');
    }
    if (mode && mode !== 'sync' && mode !== 'async') {
      errors.push('mode must be "sync" or "async"');
    }
    return { valid: errors.length === 0, errors };
  }

  async execute(
    input: unknown,
    config: Record<string, unknown>,
    context: ExecutionContext,
  ): Promise<NodeHandlerOutput> {
    const {
      workflowId,
      mode = 'sync',
      inputMapping = [],
      timeout,
    } = config as unknown as WorkflowConfig;

    // Recursion depth check
    const currentDepth = context.recursionDepth ?? 0;
    if (currentDepth >= SUB_WORKFLOW_MAX_RECURSION_DEPTH) {
      throw new Error(
        `Maximum recursion depth exceeded (limit: ${SUB_WORKFLOW_MAX_RECURSION_DEPTH})`,
      );
    }

    // Build sub-workflow input from inputMapping
    // Expression values are already resolved by ExecutionEngineService
    const subInput: Record<string, unknown> = {};
    for (const mapping of inputMapping) {
      subInput[mapping.paramName] = mapping.expression;
    }

    // If no inputMapping, pass the parent input through
    const effectiveInput =
      inputMapping.length > 0 ? subInput : (input as Record<string, unknown>);

    // CONVENTIONS Principle 7 — config echoes raw workflowId / mode /
    // inputMapping (`mapping.expression` may be a `{{ ... }}` template that
    // the engine resolved before dispatch). The runtime sub-input above
    // uses the evaluated values from the resolved `config`.
    const configEcho = buildWorkflowConfigEcho(context.rawConfig ?? config);

    // 부모 workspace 컨텍스트 — 엔진의 workspace 격리 검증에 사용 (W-6).
    const parentWorkspaceId =
      (context.variables?.__workspaceId as string | undefined) || undefined;

    if (mode === 'async') {
      try {
        const subExecutionId = await this.executionEngine.executeAsync(
          workflowId,
          effectiveInput,
          {
            parentExecutionId: context.executionId,
            recursionDepth: currentDepth + 1,
            parentWorkspaceId,
            // 별도 실행으로 도는 비동기 자식도 부모의 dry-run 을 이어받는다
            // (CLE-T-Y2F1NG). 동기 자식은 부모 context 를 같이 써서 따로 넘기지 않는다.
            dryRun: isDryRun(context),
          },
        );

        return {
          config: configEcho,
          output: {
            executionId: subExecutionId,
            workflowId,
            status: 'started',
          },
          status: 'started',
        };
      } catch (err) {
        return buildSubWorkflowErrorOutput(configEcho, err);
      }
    }

    // Sync mode: execute inline within the same execution context.
    // Sub-workflow nodes share the parent's executionId so they appear
    // in the same history timeline. $node references resolve against
    // the target workflow's own nodes only.
    if (!context._executedNodes) {
      throw new Error('Inline execution requires _executedNodes in context');
    }

    // CONVENTIONS Principle 2 — `meta` carries execution metrics. We
    // measure inline run duration here (handler-side) since the engine
    // does not see the sub-workflow boundary. Wall-clock ms via Date.now
    // is intentionally good-enough — sub-millisecond precision is not
    // meaningful when the inline call runs through the full executor.
    const startedAt = Date.now();
    try {
      const inlineResult = await this.executionEngine.executeInline(
        workflowId,
        effectiveInput,
        {
          executionId: context.executionId,
          context,
          executedNodes: context._executedNodes,
          recursionDepth: currentDepth + 1,
          // Tag every NodeExecution produced by this inline run with the
          // workflow node's own row id, so the frontend timeline can render
          // a Sub-Workflow card grouping its children.
          parentNodeExecutionId: context.nodeExecutionId,
          // exec-park D6 — 중첩 durable park 의 call-stack frame 키. 이 Workflow
          // 노드의 Node.id 를 invoker 로 기록해, sub-workflow 안의 blocking 노드가
          // park 하면 `resume_call_stack` 에 영속되고 §7.5 rehydration 이 부모
          // 그래프에서 이 노드까지 전진 후 재진입하는 데 쓴다.
          invokerNodeId: context.nodeId,
          // REQ-SUBWF-012 — 한도는 초 단위 설정이고 `0` 은 무제한이다.
          timeoutMs: syncTimeoutMs(timeout),
        },
      );
      const durationMs = Date.now() - startedAt;
      // Sync result is wrapped one level under `output.result` so every
      // sync termination follows the same shape regardless of the
      // sub-workflow's final node output. Downstream nodes access via
      // `$node["X"].output.result.<sub_path>`. Note: if the inner workflow
      // itself emits a `result` key, the access path becomes
      // `output.result.result` — an intentional double-nest, not a bug.
      return {
        config: configEcho,
        output: { result: inlineResult },
        meta: { durationMs },
      };
    } catch (err) {
      // park 신호 · 사용자 실행 중지 · 서버 쪽 중단 · 노드 취소는 이 노드의 런타임 실패가 아니다. 에러 포트로
      // 흡수하지 않고 다시 던져 엔진이 처리하게 한다(이유는 `isSubWorkflowPassThroughError`). 이 호출 자신의
      // 한도 초과는 `executeInline` 이 `SubWorkflowTimeoutError` 로 바꿔 던지므로 여기에 걸리지 않고 아래에서
      // `SUB_WORKFLOW_TIMEOUT` 이 된다.
      if (isSubWorkflowPassThroughError(err)) {
        throw err;
      }
      return buildSubWorkflowErrorOutput(configEcho, err);
    }
  }
}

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
 * (`driveCallStackResume`)이 같은 모양을 쓰도록 둘 다 이 함수로 만든다.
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
 * 호출 중 난 에러가 이 노드의 런타임 실패가 아니라서 에러 포트로 보내지 않고 다시 던질 에러인지 본다.
 * 핸들러와 엔진의 재개 경로(`driveCallStackResume`)가 같은 기준을 쓴다.
 *
 * - park 신호(`ParkReleaseSignal`): 서브 워크플로우 안의 블로킹 노드가 park 했다. 엔진이 세그먼트를 끝내고
 *   rehydration 으로 재개한다.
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
 * CONVENTIONS §3.2 — a sub-workflow runtime failure is a runtime error,
 * not a pre-flight one, so it routes to the `error` port with a
 * standardized envelope rather than propagating the exception.
 *
 * Error code is mapped from the executor's thrown message; see
 * {@link mapSubWorkflowError}. The user-visible message is truncated to
 * keep error envelopes within reasonable size and to limit accidental
 * leaks of long internal stack frames or PII.
 *
 * 대기 뒤 재개한 동기 호출이 실패할 때도 엔진(`driveCallStackResume`)이 이 함수로 같은 출력을 만든다.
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
 * sync 호출 시간 한도(초)를 `executeInline` 의 `timeoutMs` 로 바꾼다. 설정이 없거나 숫자가 아니면 기본값
 * ({@link SUB_WORKFLOW_DEFAULT_TIMEOUT_SECONDS})을 쓰고 `0` 이하는 `0`(무제한)이다.
 *
 * @internal
 */
export function syncTimeoutMs(timeout: unknown): number {
  const seconds =
    typeof timeout === 'number' && Number.isFinite(timeout)
      ? timeout
      : SUB_WORKFLOW_DEFAULT_TIMEOUT_SECONDS;
  return seconds > 0 ? seconds * 1000 : 0;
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
