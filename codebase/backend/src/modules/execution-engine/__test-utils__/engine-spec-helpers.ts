import type { NodeHandler } from '../../../nodes/core/node-handler.interface';
import type { NodeHandlerRegistry } from '../../../nodes/core/node-handler.registry';
import type { NodeTypeMetadata } from '../../../nodes/core/node-type-metadata';
import type { Edge } from '../../edges/entities/edge.entity';
import type { Node } from '../../nodes/entities/node.entity';
import type { NodeEventType } from '../../websocket/websocket-events.types';
import type { EngineServiceHarness } from './engine-service-harness';

/** 워크플로우 하나의 노드와 엣지. */
export type Graph = { nodes: Partial<Node>[]; edges: Partial<Edge>[] };

/** 노드 · 엣지 조회가 워크플로우 ID 에 맞는 그래프를 돌려주게 한다. */
export const armGraphs = (
  h: EngineServiceHarness,
  graphs: Record<string, Graph>,
): void => {
  h.mockNodeRepo.findBy.mockImplementation(
    ({ workflowId: wf }: { workflowId: string }) =>
      Promise.resolve(graphs[wf]?.nodes ?? []),
  );
  h.mockEdgeRepo.findBy.mockImplementation(
    ({ workflowId: wf }: { workflowId: string }) =>
      Promise.resolve(graphs[wf]?.edges ?? []),
  );
};

/** 설정 검사를 늘 통과하는 핸들러를 등록하고 그 `execute` mock 을 돌려준다. */
export const registerHandler = (
  registry: NodeHandlerRegistry,
  type: string,
  execute: NodeHandler['execute'],
  metadata?: NodeTypeMetadata,
): jest.Mock => {
  const mock = jest.fn(execute);
  registry.register(
    type,
    { validate: () => ({ valid: true, errors: [] }), execute: mock },
    metadata,
  );
  return mock;
};

/** 그 노드에 나간 이벤트의 payload 를 나간 차례대로 돌려준다. */
export const nodeEventsOf = (
  h: EngineServiceHarness,
  type: NodeEventType,
  nodeId: string,
): Record<string, unknown>[] =>
  h.mockWebsocketService.emitNodeEvent.mock.calls
    .filter((c: unknown[]) => c[1] === nodeId && c[2] === type)
    .map((c: unknown[]) => c[3] as Record<string, unknown>);
