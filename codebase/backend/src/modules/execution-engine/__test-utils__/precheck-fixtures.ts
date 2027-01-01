import type { Edge } from '../../edges/entities/edge.entity';
import type { Node } from '../../nodes/entities/node.entity';
import type { NodeTypeMetadata } from '../../../nodes/core/node-type-metadata';
import type { GraphEdge } from '../graph/graph-builder';

/* 실행 전 검사 시험이 함께 쓰는 노드 · 연결선. */

export type Kind = NodeTypeMetadata['kind'];

export const node = (
  id: string,
  type: string,
  extra: Partial<Pick<Node, 'label' | 'containerId' | 'isDisabled'>> = {},
): Node => ({ id, type, label: id.toUpperCase(), ...extra }) as Node;

export const edge = (
  sourceNodeId: string,
  sourcePort: string,
  targetNodeId: string,
): GraphEdge & Edge =>
  ({
    id: `${sourceNodeId}-${sourcePort}-${targetNodeId}`,
    sourceNodeId,
    sourcePort,
    targetNodeId,
    targetPort: 'in',
  }) as GraphEdge & Edge;

/** 타입 이름을 그대로 종류로 쓴다. 표에 없는 타입은 `standard` 다. */
export const kindOf = (type: string): Kind =>
  (
    ({
      parallel: 'parallel',
      container: 'container',
      background: 'background',
      form: 'blocking',
    }) as Record<string, Kind>
  )[type] ?? 'standard';
