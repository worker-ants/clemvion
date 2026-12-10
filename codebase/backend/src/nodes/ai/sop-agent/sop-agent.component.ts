import { NodeComponent } from '../../core/node-component.interface';
import { SopAgentHandler } from './sop-agent.handler';
import {
  sopAgentNodeConfigSchema,
  sopAgentNodeMetadata,
  sopAgentNodePorts,
} from './sop-agent.schema';

export const sopAgentNodeComponent: NodeComponent = {
  metadata: sopAgentNodeMetadata,
  ports: sopAgentNodePorts,
  configSchema: sopAgentNodeConfigSchema,
  createHandler: (deps) =>
    new SopAgentHandler(deps.sopNodeRuntime, deps.conversationThreadService),
};
