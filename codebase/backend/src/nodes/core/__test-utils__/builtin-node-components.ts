import { ALL_NODE_COMPONENTS } from '../../index';
import type { NodeComponentLookup } from '../node-output-allowlist';

/** 등록된 내장 노드를 실제 `NodeComponentRegistry` 처럼 종류로 찾는 시험용 조회 대역. */
export const builtinNodeComponents: NodeComponentLookup = {
  getComponent: (type) =>
    ALL_NODE_COMPONENTS.find((c) => c.metadata.type === type),
};
