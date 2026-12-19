import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import { isAbortErrorLike } from '../../core/abort-error.util.js';
import { buildDryRunMock, isDryRun } from '../../core/dry-run.util.js';
import type {
  ExecutionContext,
  NodeHandlerOutput,
} from '../../core/node-handler.interface.js';
import type { IntegrationOps } from '../_ops/integration-ops.js';
import {
  type OpFailure,
  type OperationService,
  isOpFailure,
} from '../_ops/integration-ops.types.js';
import { IntegrationError } from './integration-error.js';

export interface OperationNodeRun {
  ops: IntegrationOps;
  service: OperationService;
  resource: string;
  operationId: string;
  fields: Record<string, unknown>;
  pagination: unknown;
  /** 노드 출력 `config` 에 되돌려 줄 설정(`sanitizeConfigEcho` 를 거친 값). */
  echo: Record<string, unknown>;
  context: ExecutionContext;
  /** 노드 실행을 시작한 시각. `meta.durationMs` 를 잰다. */
  started: number;
  /** 통합을 얻는다(1·2단계). 실패하면 `IntegrationError` 를 던진다. */
  acquire: () => Promise<Integration>;
}

/**
 * Cafe24 · MakeShop 노드가 실행 층을 부르는 순서와 노드 출력 모양
 * ([CLE-NODE-INT-COMMON-OPS] 「호출자별 순서」의 노드 행).
 *
 * `begin` → `shouldMock` 이면 모의 출력 → `validate` → 통합 얻기 · `attach` → `send`. 그래서 필수 필드가 빠진 쓰기
 * operation 도 dry-run 에서는 모의 출력을 낸다. 모의 출력은 통합을 얻지 않고 활동 로그도 남기지 않는다.
 *
 * 취소(`AbortError`)는 노드 출력으로 바꾸지 않고 그대로 던진다. 노드 실행의 상태는 엔진이 정한다. 서버가 끊은 중단(안전 종료 ·
 * 워크플로우 시간 한도)이면 `failed` 이고 그 밖에는 `cancelled` 다([노드 취소](CLE-EXEC-CANCEL#취소-에러-분류) 규칙 19 · 23).
 */
export async function runOperationNode(
  run: OperationNodeRun,
): Promise<NodeHandlerOutput> {
  const { ops, service, resource, operationId, echo, context, started } = run;
  const failed = (failure: OpFailure): NodeHandlerOutput =>
    failureOutput(failure, run);
  try {
    const call = ops.begin(
      {
        service,
        operationId,
        resource,
        params: run.fields,
        pagination: run.pagination,
      },
      {
        nodeExecutionId: context.nodeExecutionId,
        workflowId: context.workflowId,
        nodeId: context.nodeId,
        dryRun: isDryRun(context) ? 'writes' : 'off',
        signal: context.abortSignal,
      },
    );
    if (isOpFailure(call)) return failed(call);

    if (call.shouldMock()) {
      return {
        config: echo,
        output: buildDryRunMock(service, call.preview()),
        meta: { statusCode: 0, durationMs: Date.now() - started },
        port: 'success',
      };
    }

    const invalid = await call.validate();
    if (invalid) return failed(invalid);

    const integration = await run.acquire();
    const unusable = await call.attach(integration);
    if (unusable) return failed(unusable);

    const result = await call.send();
    if (result.kind === 'failed') return failed(result);
    return {
      config: echo,
      output: { response: result.body },
      meta: {
        statusCode: result.status,
        durationMs: Date.now() - started,
        ...result.meta,
      },
      port: 'success',
    };
  } catch (err) {
    if (isAbortErrorLike(err)) throw err;
    // 통합 얻기(1·2단계)에서 끝난 실패. 얻은 통합이 없어 활동 로그를 남기지 않는다(REQ-INTMGMT-053 · 062).
    return failed({
      kind: 'failed',
      code:
        err instanceof IntegrationError ? err.code : 'INTEGRATION_CALL_FAILED',
      message: err instanceof Error ? err.message : String(err),
      requestSent: false,
    });
  }
}

/**
 * 실패를 노드 `error` 포트 출력으로 바꾼다. `details` 에는 늘 `resource` · `operation` 을 싣고 실행 층이 준 서비스
 * 사실(쇼핑몰 식별자 · 상태 코드 · 재시도 횟수 · 상대 에러 코드)을 더한다. 응답 없이 끝난 실패의 `meta.statusCode` 는 0 이다.
 */
function failureOutput(
  failure: OpFailure,
  { resource, operationId, echo, started }: OperationNodeRun,
): NodeHandlerOutput {
  return {
    config: echo,
    output: {
      ...(failure.response !== undefined ? { response: failure.response } : {}),
      error: {
        code: failure.code,
        message: failure.message,
        details: { resource, operation: operationId, ...failure.details },
      },
    },
    meta: {
      statusCode: failure.status ?? 0,
      durationMs: Date.now() - started,
      ...failure.meta,
    },
    port: 'error',
  };
}
