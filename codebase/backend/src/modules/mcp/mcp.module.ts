import { Module } from '@nestjs/common';
import { McpClientService } from './mcp-client.service';
import { McpTestConnectionService } from './mcp-test-connection.service';
import { McpToolListService } from './mcp-tool-list.service';

/**
 * Foundation module for the MCP (Model Context Protocol) integration.
 *
 * Exports:
 * - {@link McpClientService} — connect/list/call wrapper for the official SDK
 * - {@link McpTestConnectionService} — preview-test for new MCP integrations
 * - {@link McpToolListService} — 절차집 편집기가 읽는 도구 목록
 *
 * Stage 2 will add `McpToolProvider` (consumed by AI Agent's
 * `AgentToolProvider` array). That provider lives in `nodes/ai/ai-agent/...`
 * not here, but it injects `McpClientService` from this module.
 */
@Module({
  providers: [McpClientService, McpTestConnectionService, McpToolListService],
  exports: [McpClientService, McpTestConnectionService, McpToolListService],
})
export class McpModule {}
