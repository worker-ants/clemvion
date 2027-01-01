/**
 * 코드에서 이름으로 가리키는 노드 타입. 노드의 능력(대화 노드인지, 마지막 턴 재시도를 받는지)은 여기에 목록으로
 * 두지 않고 노드 정의에서 읽는다(`node-capabilities.ts`).
 */

/** AI 에이전트 노드 타입. 백엔드 `nodes/ai/ai-agent` 의 노드 타입과 같다. */
export const AI_AGENT_NODE_TYPE = "ai_agent";

/** 정보 추출기 노드 타입. 백엔드 `nodes/ai/information-extractor` 의 노드 타입과 같다. */
export const INFORMATION_EXTRACTOR_NODE_TYPE = "information_extractor";

/** 텍스트 분류기 노드 타입. 백엔드 `nodes/ai/text-classifier` 의 노드 타입과 같다. */
export const TEXT_CLASSIFIER_NODE_TYPE = "text_classifier";

/** SOP 에이전트 노드 타입. 백엔드 `nodes/ai/sop-agent` 의 노드 타입과 같다. */
export const SOP_AGENT_NODE_TYPE = "sop_agent";
