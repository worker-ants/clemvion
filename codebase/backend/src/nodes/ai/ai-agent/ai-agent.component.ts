import { Logger } from '@nestjs/common';
import { AiAgentHandler } from './ai-agent.handler';
import type {
  HandlerDependencies,
  NodeComponent,
} from '../../core/node-component.interface';
import { KbToolProvider } from './tool-providers/kb-tool-provider';
import { McpToolProvider } from './tool-providers/mcp-tool-provider';
import { Cafe24McpToolProvider } from './tool-providers/cafe24-mcp-tool-provider';
import { MakeshopMcpToolProvider } from './tool-providers/makeshop-mcp-tool-provider';
import { RenderToolProvider } from './tool-providers/render-tool-provider';
import type { AgentToolProvider } from './tool-providers/agent-tool-provider.interface';
import {
  aiAgentNodeConfigSchema,
  aiAgentNodeMetadata,
  aiAgentNodeOutputSchema,
  aiAgentNodePorts,
} from './ai-agent.schema';

const logger = new Logger('AiAgentComponent');

/**
 * Cafe24 · MakeShop 브리지. 벤더의 ApiClient 와 실행 층(`integrationOps`)이 모두 주입됐을 때만 만든다.
 * 둘 다 HandlerDependencies 에서 optional 이다.
 *
 * 실행 층은 @Optional 이라 DI 에서 빠져도 부팅된다. 그때 ApiClient 만 있으면 그 벤더 도구가 조용히 사라지므로
 * 경고를 남긴다.
 */
function integrationBridgeProviders(
  deps: HandlerDependencies,
): AgentToolProvider[] {
  const { cafe24ApiClient, makeshopApiClient, integrationOps } = deps;
  if (!integrationOps) {
    if (cafe24ApiClient || makeshopApiClient) {
      logger.warn(
        'IntegrationOps 가 주입되지 않아 AI 에이전트의 Cafe24 · MakeShop 도구가 등록되지 않는다',
      );
    }
    return [];
  }
  const bridges: AgentToolProvider[] = [];
  if (cafe24ApiClient) {
    bridges.push(
      new Cafe24McpToolProvider(
        deps.integrationsService,
        cafe24ApiClient,
        integrationOps,
      ),
    );
  }
  if (makeshopApiClient) {
    bridges.push(
      new MakeshopMcpToolProvider(
        deps.integrationsService,
        makeshopApiClient,
        integrationOps,
      ),
    );
  }
  return bridges;
}

/**
 * AI 에이전트 핸들러가 쓸 도구 provider 를 등록 순서대로 만든다. `createHandler` 와 테스트가 함께 쓴다.
 */
export function buildAiAgentToolProviders(
  deps: HandlerDependencies,
): AgentToolProvider[] {
  return [
    new KbToolProvider(deps.ragSearchService, deps.knowledgeBaseService),
    // Cafe24 · MakeShop Internal Bridge MUST come BEFORE the external HTTP MCP
    // provider so their sid-aware matches() can claim vendor-owned tools before
    // McpToolProvider's broad `mcp_*` matcher swallows them.
    ...integrationBridgeProviders(deps),
    new McpToolProvider(deps.mcpClientService, deps.integrationsService),
    // Presentation tool family (`render_*`) — spec/4-nodes/3-ai/1-ai-agent.md §4.1.
    // Empty `presentationTools` config keeps the provider quiescent (no tools
    // exposed). Ordering: place after KB/MCP so render_* tool name lookup is
    // independent — matches() prefix sets don't overlap.
    new RenderToolProvider(),
  ];
}

export const aiAgentNodeComponent: NodeComponent = {
  metadata: aiAgentNodeMetadata,
  ports: aiAgentNodePorts,
  configSchema: aiAgentNodeConfigSchema,
  outputSchema: aiAgentNodeOutputSchema,
  createHandler: (deps) =>
    new AiAgentHandler(
      deps.llmService,
      buildAiAgentToolProviders(deps),
      deps.eventEmitter,
      deps.conversationThreadService,
      deps.agentMemoryService,
    ),
};
