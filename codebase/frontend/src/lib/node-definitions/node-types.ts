/**
 * 노드 타입 이름과, 노드 타입만 보고 정하는 능력 목록.
 *
 * 노드 정의 API 의 메타데이터에 이 능력이 없어 백엔드 목록의 사본을 둔다. 백엔드와 어긋나면 백엔드 테스트
 * `nodes/ai/shared/node-capability-frontend-copy.spec.ts` 가 실패한다. 그 테스트가 이 파일을 글자로 읽으므로 타입은
 * `const X = "x"` 로, 목록은 `new Set([...])` 리터럴로 둔다.
 */

/** AI 에이전트 노드 타입. 백엔드 `nodes/ai/ai-agent` 의 노드 타입과 같다. */
export const AI_AGENT_NODE_TYPE = "ai_agent";

/** 정보 추출기 노드 타입. 백엔드 `nodes/ai/information-extractor` 의 노드 타입과 같다. */
export const INFORMATION_EXTRACTOR_NODE_TYPE = "information_extractor";

/** 텍스트 분류기 노드 타입. 백엔드 `nodes/ai/text-classifier` 의 노드 타입과 같다. */
export const TEXT_CLASSIFIER_NODE_TYPE = "text_classifier";

/** SOP 에이전트 노드 타입. 백엔드 `nodes/ai/sop-agent` 의 노드 타입과 같다. */
export const SOP_AGENT_NODE_TYPE = "sop_agent";

/**
 * 입력을 기다리며 여러 턴을 주고받는 대화 노드. 백엔드 `execution-engine.service.ts` 의
 * `CHECKPOINT_ELIGIBLE_NODE_TYPES`(재개 체크포인트를 허용하는 노드)와 같다.
 */
const CONVERSATION_NODE_TYPES: ReadonlySet<string> = new Set([
  AI_AGENT_NODE_TYPE,
  INFORMATION_EXTRACTOR_NODE_TYPE,
  SOP_AGENT_NODE_TYPE,
]);

/**
 * 마지막 턴 재시도(`execution.retry_last_turn`)를 받는 노드. 서버는 실패한 턴의 재시도 상태(`_retryState`)가 있는
 * 노드 실행만 다시 돌린다([마지막 턴 재시도](CLE-EXEC-STATE-RETRY)). 그 상태를 남기는 곳은 백엔드
 * `nodes/ai/ai-agent/ai-turn-executor.ts` 와 `nodes/ai/sop-agent/sop-agent.handler.ts` 다. 정보 추출기는 대화
 * 노드지만 남기지 않는다(CLE-NODE-EXTRACTOR-OUTPUT).
 */
const LAST_TURN_RETRY_NODE_TYPES: ReadonlySet<string> = new Set([
  AI_AGENT_NODE_TYPE,
  SOP_AGENT_NODE_TYPE,
]);

/** 대화 노드인지. {@link CONVERSATION_NODE_TYPES} 를 본다. */
export function isConversationNodeType(nodeType: string | undefined): boolean {
  return nodeType !== undefined && CONVERSATION_NODE_TYPES.has(nodeType);
}

/** 마지막 턴 재시도를 받는 노드인지. {@link LAST_TURN_RETRY_NODE_TYPES} 를 본다. */
export function acceptsLastTurnRetry(nodeType: string | undefined): boolean {
  return nodeType !== undefined && LAST_TURN_RETRY_NODE_TYPES.has(nodeType);
}
