import type { Integration } from '../../../modules/integrations/entities/integration.entity.js';
import type { IntegrationsService } from '../../../modules/integrations/integrations.service.js';
import type {
  CallToolResult,
  McpClientService,
  McpSession,
  McpToolDef,
} from '../../../modules/mcp/mcp-client.service.js';
import { readMcpConnectParams } from '../../../modules/mcp/mcp-connect-params.js';
import { MCP_ERROR_CODES } from '../../../modules/mcp/mcp-error-codes.js';
import {
  type McpArgumentIssue,
  checkMcpArguments,
  readMcpInputShape,
} from '../../../modules/mcp/mcp-input-schema.js';
import { MCP_CALL_TIMEOUT_MS } from '../../../modules/mcp/mcp-limits.js';
import { readMcpToolPages } from '../../../modules/mcp/mcp-tool-pages.js';
import { isAbortErrorLike } from '../../core/abort-error.util.js';
import { IntegrationError } from '../_base/integration-error.js';
import type {
  ApiIdentity,
  McpOpTarget,
  OpContext,
  OpFailure,
  OpInvalidInput,
  OpResponse,
} from './integration-ops.types.js';
import {
  MCP_TOOL_ERROR_FAILURE,
  mcpCallFailure,
  mcpReachFailure,
} from './mcp-failure.js';
import {
  type OpFailureInput,
  MessageOpCall,
  notSent,
} from './message-op-call.js';
import { deadlineMessage, isDeadlineSignal } from './op-deadline.js';

export const MCP_LABEL = 'MCP';

/** 어디까지 갔는지. `call` 이면 도구 호출을 SDK 에 넘겼다. */
type McpStage = 'connect' | 'list' | 'call';

/** 도구를 부르기 전에 걸린 호출자 시한은 활동 로그에 남기지 않는다(`unlogged`). */
type ExchangeOutcome =
  { result: CallToolResult } | { failure: OpFailureInput; unlogged?: true };

/**
 * MCP 서버의 도구를 한 번 부르는 호출([CLE-NODE-INT-COMMON-OPS-MCP]). 부를 때마다 새로 연결하고 도구 목록을 받아, 인자가
 * 서버의 지금 규격에 맞을 때만 부른다. 어느 단계도 다시 보내지 않는다. 서버가 돌려준 글은 실패 결과와 활동 로그에 싣지 않는다.
 */
export class McpOperationCall extends MessageOpCall {
  constructor(
    private readonly target: McpOpTarget,
    ctx: OpContext,
    integrationsService: IntegrationsService | undefined,
    private readonly client: McpClientService,
  ) {
    super('mcp', ctx, integrationsService);
  }

  get api(): ApiIdentity {
    return { label: this.target.tool, method: null, path: null };
  }

  preview(): Record<string, unknown> {
    return { tool: this.target.tool, arguments: Object.keys(this.target.args) };
  }

  protected checkInput(): OpFailure | null {
    const { args, inputSchema, tool } = this.target;
    const issues = checkMcpArguments(inputSchema, args);
    if (issues.length === 0) return null;
    return {
      kind: 'failed',
      code: MCP_ERROR_CODES.INVALID_TOOL_ARGUMENTS,
      message: `Arguments for MCP tool "${tool}" do not match its input schema: ${describeIssues(issues)}`,
      requestSent: false,
      invalidInput: invalidInputOf(issues),
    };
  }

  protected onAttached(): void {}

  protected async deliver(
    integration: Integration,
  ): Promise<OpResponse | OpFailure> {
    const params = readMcpConnectParams(
      integration.authType,
      integration.credentials,
    );
    if ('problem' in params) {
      return this.fail(
        integration,
        notSent(new IntegrationError('INTEGRATION_INCOMPLETE', params.problem)),
      );
    }
    const outcome = await this.exchange(() =>
      this.client.connect(params, { signal: this.ctx.signal }),
    );
    if ('failure' in outcome) {
      return outcome.unlogged
        ? { kind: 'failed', ...outcome.failure }
        : this.fail(integration, outcome.failure);
    }

    const durationMs = Date.now() - this.startedAt;
    await this.recordSuccess(integration, durationMs);
    const { content, structuredContent } = outcome.result;
    return {
      kind: 'response',
      body: {
        content,
        ...(structuredContent !== undefined ? { structuredContent } : {}),
      },
      meta: {},
      durationMs,
    };
  }

  /** 연결부터 닫기까지. 취소는 그대로 던진다. */
  private async exchange(
    connect: () => Promise<McpSession>,
  ): Promise<ExchangeOutcome> {
    const { signal } = this.ctx;
    let stage: McpStage = 'connect';
    let session: McpSession | undefined;
    try {
      session = await connect();
      stage = 'list';
      const tool = await this.findTool(session);
      const unusable = this.checkTool(tool);
      if (unusable) return { failure: unusable };

      signal?.throwIfAborted();
      stage = 'call';
      const result = await session.invokeTool(
        { name: this.target.tool, arguments: this.target.args },
        { timeoutMs: this.ctx.timeoutMs ?? MCP_CALL_TIMEOUT_MS, signal },
      );
      return result.isError === true
        ? { failure: MCP_TOOL_ERROR_FAILURE }
        : { result };
    } catch (err) {
      if (signal?.aborted && (err === signal.reason || isAbortErrorLike(err))) {
        if (!isDeadlineSignal(signal)) throw err;
        return stage === 'call'
          ? { failure: deadlineFailureOf(true) }
          : { failure: deadlineFailureOf(false), unlogged: true };
      }
      return {
        failure:
          stage === 'call' ? mcpCallFailure(err) : mcpReachFailure(err, stage),
      };
    } finally {
      // 닫기는 던지지 않는다. 호출자가 끊었으면 취소 통지를 다 보낼 때까지 결과를 늦추지 않는다.
      const closing = session?.close();
      if (!signal?.aborted) await closing;
    }
  }

  private async findTool(session: McpSession): Promise<McpToolDef | undefined> {
    for await (const { tools } of readMcpToolPages(session, this.ctx.signal)) {
      const found = tools.find(({ name }) => name === this.target.tool);
      if (found) return found;
    }
    return undefined;
  }

  /** 서버의 지금 도구를 이 인자로 부를 수 있는지. 사본과는 `checkInput` 에서 이미 맞췄다. */
  private checkTool(tool: McpToolDef | undefined): OpFailureInput | null {
    const { args, tool: name } = this.target;
    if (!tool) {
      return {
        code: MCP_ERROR_CODES.UNKNOWN_TOOL,
        message: `The MCP server has no tool named "${name}".`,
        requestSent: false,
      };
    }
    const issues = checkMcpArguments(tool.inputSchema, args);
    if (issues.length > 0) {
      return {
        code: MCP_ERROR_CODES.TOOL_CHANGED,
        message: `MCP tool "${name}" changed and no longer accepts the arguments: ${describeChange(issues, this.target)}`,
        requestSent: false,
      };
    }
    return isTaskOnly(tool)
      ? {
          code: MCP_ERROR_CODES.TOOL_CHANGED,
          message: `MCP tool "${name}" can only be called as a task.`,
          requestSent: false,
        }
      : null;
  }
}

function deadlineFailureOf(requestSent: boolean): OpFailureInput {
  return {
    code: MCP_ERROR_CODES.TIMEOUT,
    message: deadlineMessage(MCP_LABEL),
    requestSent,
    timedOut: true,
  };
}

function isTaskOnly(tool: McpToolDef): boolean {
  const execution = tool.execution as { taskSupport?: unknown } | undefined;
  return execution?.taskSupport === 'required';
}

function missingOf(issues: readonly McpArgumentIssue[]): string[] {
  return issues
    .filter(({ reason }) => reason === 'missing')
    .map(({ name }) => name);
}

/** 빠진 인자가 있으면 그 목록을, 아니면 맞지 않는 까닭을 싣는다. */
function invalidInputOf(issues: readonly McpArgumentIssue[]): OpInvalidInput {
  const missing = missingOf(issues);
  return missing.length > 0
    ? { missing }
    : { violation: describeIssues(issues) };
}

/** 사본에도 인자에도 없는 이름은 서버가 준 글이다. 그런 필수 인자는 이름 대신 개수만 적는다. */
function describeChange(
  issues: readonly McpArgumentIssue[],
  { args, inputSchema }: McpOpTarget,
): string {
  const { properties, required } = readMcpInputShape(inputSchema);
  const known = issues.filter(
    ({ name }) =>
      Object.hasOwn(args, name) ||
      properties.has(name) ||
      required.includes(name),
  );
  const added = issues.length - known.length;
  return [
    ...(known.length > 0 ? [describeIssues(known)] : []),
    ...(added > 0 ? [`${added} new required argument(s)`] : []),
  ].join(', ');
}

/** 인자 이름과 까닭만 적는다. 값은 싣지 않는다. */
function describeIssues(issues: readonly McpArgumentIssue[]): string {
  return issues.map(({ name, reason }) => `${name} (${reason})`).join(', ');
}
