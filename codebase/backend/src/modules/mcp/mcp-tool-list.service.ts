import { Injectable, Logger } from '@nestjs/common';

import {
  McpClientService,
  type McpSession,
  type McpToolDef,
} from './mcp-client.service';
import { readMcpConnectParams } from './mcp-connect-params';
import { MCP_ERROR_CODES } from './mcp-error-codes';
import { stageInterrupt } from './mcp-interrupt';
import { MCP_CALL_TIMEOUT_MS } from './mcp-limits';
import {
  classifyMcpReachError,
  type McpReachFailure,
  type McpReachStage,
} from './mcp-reach-failure';
import { mcpErrorHint } from './mcp-sdk-error';
import { readMcpToolPages } from './mcp-tool-pages';

/** 돌려주는 도구 수의 한도. */
export const MCP_MAX_LISTED_TOOLS = 500;

export type McpListedTool = Pick<McpToolDef, 'name' | 'inputSchema'> &
  Partial<Pick<McpToolDef, 'title' | 'description'>>;

export type McpToolListResult =
  | {
      ok: true;
      items: McpListedTool[];
      /** 한도에서 멈춰 받지 못한 도구가 있다. */
      truncated: boolean;
    }
  | ({ ok: false } & McpReachFailure);

/**
 * 저장된 MCP 통합의 도구 목록을 읽는다([CLE-INT-MCP-CONN] 「도구 목록 조회」). 절차집 편집기가 도구와 규격 사본을 고를 때
 * 쓴다. 도구는 부르지 않고 연결은 결과와 무관하게 닫는다. 실패의 코드와 문구는 우리가 정한 것이고 서버가 돌려준 글은 응답에도
 * 서버 로그에도 싣지 않는다.
 */
@Injectable()
export class McpToolListService {
  private readonly logger = new Logger(McpToolListService.name);

  constructor(private readonly client: McpClientService) {}

  async list(
    authType: string,
    credentials: Record<string, unknown>,
  ): Promise<McpToolListResult> {
    const params = readMcpConnectParams(authType, credentials);
    if ('problem' in params) {
      return {
        ok: false,
        code: MCP_ERROR_CODES.AUTH_FAILED,
        message: params.problem,
      };
    }
    // 쪽마다 한도가 있어도 스무 쪽이면 몇 분이 된다. 연결 테스트와 나눠 쓰는 자리를 오래 잡지 않게 전체를 도구 호출 한도로 묶는다.
    const whole = stageInterrupt(
      'mcp tool list',
      MCP_CALL_TIMEOUT_MS,
      undefined,
    );
    let stage: McpReachStage = 'connect';
    let session: McpSession | undefined;
    try {
      session = await this.client.connect(params, { signal: whole.signal });
      stage = 'list';
      return { ok: true, ...(await collectTools(session, whole.signal)) };
    } catch (err) {
      const failure = classifyMcpReachError(err, stage);
      this.logger.warn(`[mcp:tools] ${failure.code}${mcpErrorHint(err)}`);
      return { ok: false, ...failure };
    } finally {
      whole.dispose();
      await session?.close();
    }
  }
}

async function collectTools(
  session: McpSession,
  signal: AbortSignal,
): Promise<{ items: McpListedTool[]; truncated: boolean }> {
  const items: McpListedTool[] = [];
  let truncated = false;
  for await (const page of readMcpToolPages(session, signal)) {
    const room = MCP_MAX_LISTED_TOOLS - items.length;
    items.push(...page.tools.slice(0, room).map(listedToolOf));
    truncated = page.nextCursor !== undefined || page.tools.length > room;
    if (items.length === MCP_MAX_LISTED_TOOLS) break;
  }
  return { items, truncated };
}

/** 바인딩에 쓰는 값만 옮긴다. `outputSchema` 와 `annotations` 는 쓰지 않으므로 싣지 않는다. */
function listedToolOf({
  name,
  title,
  description,
  inputSchema,
}: McpToolDef): McpListedTool {
  return {
    name,
    ...(title !== undefined ? { title } : {}),
    ...(description !== undefined ? { description } : {}),
    inputSchema,
  };
}
