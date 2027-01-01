import type { Edge } from '../../edges/entities/edge.entity';
import type { Node } from '../../nodes/entities/node.entity';
import type { NodeTypeMetadata } from '../../../nodes/core/node-type-metadata';

/**
 * 실행 전 검사(Parallel · 컨테이너 본문)가 읽는 워크플로우 그래프. 실행 그래프(`buildGraph`)에는 컨테이너
 * 본문 노드가 없으므로 컨테이너 본문은 원본 노드 · 연결선에서 찾는다.
 */
export interface PrecheckGraph {
  nodeMap: ReadonlyMap<string, Node>;
  /** 컨테이너 ID → 그 컨테이너 본문 노드(`containerId` 가 그 컨테이너인 노드). */
  childrenByContainer: ReadonlyMap<string, Node[]>;
  allEdges: readonly Edge[];
}

/** 노드 타입 → 엔진 분기 종류(`NodeTypeMetadata.kind`). */
export type NodeKindOf = (nodeType: string) => NodeTypeMetadata['kind'];
