import { NodeComponent } from '../../core/node-component.interface';
import { SopAgentHandler } from './sop-agent.handler';
import {
  sopAgentNodeConfigSchema,
  sopAgentNodeMetadata,
  sopAgentNodePorts,
} from './sop-agent.schema';
import { WorkflowExecutorSopRunner } from './sop-workflow-runner';

export const sopAgentNodeComponent: NodeComponent = {
  metadata: sopAgentNodeMetadata,
  ports: sopAgentNodePorts,
  configSchema: sopAgentNodeConfigSchema,
  createHandler: (deps) =>
    new SopAgentHandler(
      deps.sopNodeRuntime,
      deps.conversationThreadService,
      new WorkflowExecutorSopRunner(deps.workflowExecutor),
    ),
};
