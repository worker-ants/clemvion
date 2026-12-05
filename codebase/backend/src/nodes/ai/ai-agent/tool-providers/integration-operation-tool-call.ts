import type { Integration } from '../../../../modules/integrations/entities/integration.entity.js';
import { sanitizeMcpErrorMessage } from '../../../../modules/mcp/mcp-error-codes.js';
import type { IntegrationOps } from '../../../integration/_ops/integration-ops.js';
import {
  type OpContext,
  type OpFailure,
  type OperationService,
  isOpFailure,
} from '../../../integration/_ops/integration-ops.types.js';
import type {
  AgentToolResult,
  ProviderExecCtx,
} from './agent-tool-provider.interface.js';
import { buildDryRunMockedToolResult } from './dry-run-tool-result.js';

/**
 * Cafe24 · MakeShop 브리지가 도구 호출 하나를 실행 층으로 부르고 도구 결과로 옮긴다
 * ([CLE-NODE-INT-COMMON-OPS] 「호출자별 순서」의 브리지 줄).
 *
 * 순서는 `begin`(`rules: 'tool'`) → `validate` → `shouldMock` 이면 모의 응답 → `attach`(`buildTools` 에서 얻은 통합)
 * → `send` 다. 활동 로그는 실행 층이 쓴다([CLE-INT-MCP-ERROR] 「활동 로그」). 노드 취소 신호(`ctx.signal`)는
 * 실행 층에 넘기고, 취소로 끊긴 호출의 `AbortError` 는 잡지 않는다.
 *
 * 도구 결과의 모양:
 * - 2xx 응답과 예외 없이 돌아온 2xx 밖 응답(`fromResponse`)은 `{ status, response }` 다. 2xx 밖이면 `status: 'error'`
 *   이고 `mcpErrorDelta` 를 싣는다.
 * - 필수 필드가 빠지면 `{ error: { code, missing } }`, 조건부 제약을 어기면 `{ error: { code, message } }` 다.
 *   `begin` · `validate` 의 실패는 `mcpErrorDelta` 를 싣지 않는다.
 * - `attach` · `send` 의 그 밖의 실패는 `{ error: { code, message, response? } }` 이고 가린 메시지로
 *   `mcpErrorDelta` 를 싣는다.
 */
export interface OperationToolCall {
  ops: IntegrationOps;
  service: OperationService;
  /** 모의 응답의 `wouldHaveCalled.kind`(`'cafe24_tool'` · `'makeshop_tool'`). */
  mockKind: string;
  toolCallId: string;
  integration: Integration;
  resource: string;
  operationId: string;
  args: Record<string, unknown>;
  ctx: ProviderExecCtx;
}

export async function runOperationToolCall(
  input: OperationToolCall,
): Promise<AgentToolResult> {
  const { ops, toolCallId, integration, ctx } = input;
  const opCtx: OpContext = {
    ...(ctx.nodeExecutionId !== undefined
      ? { nodeExecutionId: ctx.nodeExecutionId }
      : {}),
    ...(ctx.workflowId !== undefined ? { workflowId: ctx.workflowId } : {}),
    dryRun: ctx.dryRun ? 'writes' : 'off',
    rules: 'tool',
    // 노드가 취소되면 실행 층이 `AbortError` 를 다시 던진다. 도구 결과로 바꾸지 않고 그대로 올려 보낸다.
    ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
  };
  const call = ops.begin(
    {
      service: input.service,
      operationId: input.operationId,
      resource: input.resource,
      params: input.args,
    },
    opCtx,
  );
  if (isOpFailure(call)) return rejectedInputResult(toolCallId, call);

  const invalid = await call.validate();
  if (invalid) return rejectedInputResult(toolCallId, invalid);

  // dry-run 재실행 — 판정은 노드와 같은 메타데이터 판정이다. 모의 응답으로 대신한 호출은 활동 로그에 남지 않는다.
  if (call.shouldMock()) {
    return buildDryRunMockedToolResult(
      toolCallId,
      input.mockKind,
      call.preview(),
    );
  }

  const unusable = await call.attach(integration);
  if (unusable) return callFailureResult(toolCallId, integration, unusable);

  const result = await call.send();
  if (isOpFailure(result)) {
    return callFailureResult(toolCallId, integration, result);
  }
  return {
    toolCallId,
    content: JSON.stringify({ status: result.status, response: result.body }),
    status: 'success',
  };
}

/** `begin` · `validate` 가 거절한 호출. 요청을 보내지 않았고 진단 오류로 세지 않는다. */
function rejectedInputResult(
  toolCallId: string,
  failure: OpFailure,
): AgentToolResult {
  const invalid = failure.invalidInput;
  if (invalid && 'missing' in invalid) {
    return {
      toolCallId,
      content: JSON.stringify({
        error: { code: failure.code, missing: invalid.missing },
      }),
      status: 'error',
      error: `Missing required fields: ${invalid.missing.join(', ')}`,
    };
  }
  const message = invalid ? invalid.violation : failure.message;
  return {
    toolCallId,
    content: JSON.stringify({ error: { code: failure.code, message } }),
    status: 'error',
    error: message,
  };
}

/** `attach` · `send` 의 실패. 진단 오류(`phase='tools/call'`)로 센다. */
function callFailureResult(
  toolCallId: string,
  integration: Integration,
  failure: OpFailure,
): AgentToolResult {
  if (failure.fromResponse) {
    return {
      toolCallId,
      content: JSON.stringify({
        status: failure.status,
        response: failure.response,
      }),
      status: 'error',
      mcpErrorDelta: {
        integrationId: integration.id,
        phase: 'tools/call',
        code: failure.code,
        message: failure.message,
      },
    };
  }
  // 프로바이더 원문 에러 본문이 있으면 `error.response` 에 보존한다. LLM 이 다시 시도할지와 구체 사유를 직접 읽는다.
  return {
    toolCallId,
    content: JSON.stringify({
      error: {
        code: failure.code,
        message: failure.message,
        ...(failure.response !== undefined
          ? { response: failure.response }
          : {}),
      },
    }),
    status: 'error',
    error: failure.message,
    // 사용자에게 보이는 진단이라 메시지를 가린다(CLE-INT-MCP-ERROR, 외부 MCP 경로와 같은 가림 정책).
    mcpErrorDelta: {
      integrationId: integration.id,
      phase: 'tools/call',
      code: failure.code,
      message: sanitizeMcpErrorMessage(failure.message),
    },
  };
}
