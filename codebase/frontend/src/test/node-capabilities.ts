import type { NodeDefinition } from "@/lib/node-definitions/types";

type NodeCapabilities = Pick<
  NodeDefinition,
  "supportsConversation" | "supportsLastTurnRetry"
>;

/**
 * 시험에서 쓰는 노드 능력. 노드 정의 API 가 싣는 값의 일부다. 백엔드가 무엇을 선언했는지는 백엔드 시험
 * `nodes/ai/shared/node-capabilities.spec.ts` 가 확인한다.
 */
export const NODE_CAPABILITIES: Record<string, NodeCapabilities> = {
  ai_agent: { supportsConversation: true, supportsLastTurnRetry: true },
  sop_agent: { supportsConversation: true, supportsLastTurnRetry: true },
  information_extractor: { supportsConversation: true },
};
