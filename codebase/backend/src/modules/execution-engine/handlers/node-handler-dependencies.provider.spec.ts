import { Test } from '@nestjs/testing';
import { NodeHandlerDependenciesProvider } from './node-handler-dependencies.provider';
import { LlmService } from '../../llm/llm.service';
import { RagSearchService } from '../../knowledge-base/search/rag-search.service';
import { KnowledgeBaseService } from '../../knowledge-base/knowledge-base.service';
import { IntegrationsService } from '../../integrations/integrations.service';
import { McpClientService } from '../../mcp/mcp-client.service';
import { ExecutionEventEmitter } from '../events/execution-event-emitter.service';
import { IntegrationOps } from '../../../nodes/integration/_ops/integration-ops';
import type { WorkflowExecutor } from '../../../nodes/core/workflow-executor.interface';

describe('NodeHandlerDependenciesProvider', () => {
  const base = [
    LlmService,
    RagSearchService,
    KnowledgeBaseService,
    IntegrationsService,
    McpClientService,
    ExecutionEventEmitter,
  ].map((token) => ({ provide: token, useValue: {} }));

  it('IntegrationOps 가 해석되면 build() 결과에 실린다', async () => {
    const ops = {};
    const mod = await Test.createTestingModule({
      providers: [
        NodeHandlerDependenciesProvider,
        ...base,
        { provide: IntegrationOps, useValue: ops },
      ],
    }).compile();
    const deps = mod
      .get(NodeHandlerDependenciesProvider)
      .build({} as WorkflowExecutor);
    expect(deps.integrationOps).toBe(ops);
  });

  it('IntegrationOps 가 없으면 부팅은 되고 integrationOps 는 undefined 다', async () => {
    const mod = await Test.createTestingModule({
      providers: [NodeHandlerDependenciesProvider, ...base],
    }).compile();
    const deps = mod
      .get(NodeHandlerDependenciesProvider)
      .build({} as WorkflowExecutor);
    expect(deps.integrationOps).toBeUndefined();
  });
});
