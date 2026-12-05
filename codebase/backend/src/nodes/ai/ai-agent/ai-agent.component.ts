import { Logger } from '@nestjs/common';
import { AiAgentHandler } from './ai-agent.handler';
import { NodeComponent } from '../../core/node-component.interface';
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

export const aiAgentNodeComponent: NodeComponent = {
  metadata: aiAgentNodeMetadata,
  ports: aiAgentNodePorts,
  configSchema: aiAgentNodeConfigSchema,
  outputSchema: aiAgentNodeOutputSchema,
  createHandler: (deps) => {
    // 실행 층(`integrationOps`)은 @Optional 이라 DI 에서 빠져도 부팅된다. ApiClient 만 있고
    // 실행 층이 없으면 해당 벤더 도구가 조용히 사라지므로 부팅 시 경고한다.
    if (
      (deps.cafe24ApiClient || deps.makeshopApiClient) &&
      !deps.integrationOps
    ) {
      logger.warn(
        'IntegrationOps 가 주입되지 않아 AI 에이전트의 Cafe24 · MakeShop 도구가 등록되지 않는다',
      );
    }
    const providers: AgentToolProvider[] = [
      new KbToolProvider(deps.ragSearchService, deps.knowledgeBaseService),
    ];
    // Cafe24 Internal Bridge MUST come BEFORE the external HTTP MCP
    // provider so its sid-aware matches() can claim cafe24 tools before
    // McpToolProvider's broad `mcp_*` matcher swallows them. The cafe24
    // provider is only registered when its ApiClient and the operation
    // execution layer were wired in (both optional in HandlerDependencies).
    if (deps.cafe24ApiClient && deps.integrationOps) {
      providers.push(
        new Cafe24McpToolProvider(
          deps.integrationsService,
          deps.cafe24ApiClient,
          deps.integrationOps,
        ),
      );
    }
    // MakeShop Internal Bridge — same ordering rationale as cafe24: its
    // sid-aware matches() must claim makeshop-owned sids BEFORE the external
    // HTTP McpToolProvider's broad `mcp_*` matcher swallows them. Registered
    // only when its ApiClient and the operation execution layer were wired in
    // (mirroring cafe24).
    if (deps.makeshopApiClient && deps.integrationOps) {
      providers.push(
        new MakeshopMcpToolProvider(
          deps.integrationsService,
          deps.makeshopApiClient,
          deps.integrationOps,
        ),
      );
    }
    providers.push(
      new McpToolProvider(deps.mcpClientService, deps.integrationsService),
    );
    // Presentation tool family (`render_*`) — spec/4-nodes/3-ai/1-ai-agent.md §4.1.
    // Empty `presentationTools` config keeps the provider quiescent (no tools
    // exposed). Ordering: place after KB/MCP so render_* tool name lookup is
    // independent — matches() prefix sets don't overlap.
    providers.push(new RenderToolProvider());
    return new AiAgentHandler(
      deps.llmService,
      providers,
      deps.eventEmitter,
      deps.conversationThreadService,
      deps.agentMemoryService,
    );
  },
};
