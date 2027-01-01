import { getNodeDefinition } from "@/lib/node-definitions";

/**
 * 노드 타입으로 읽는 능력. 노드 정의 API(`GET /nodes/definitions`)의 메타데이터에서 읽는다(CLE-NODE-ARCH
 * 「노드 정의 속성」). 정의를 아직 받지 않았거나 받지 못했으면 능력이 없는 것으로 본다. 그래서 실행 화면은 정의를
 * 한도까지 기다렸다가 이벤트와 스냅샷을 처리하고, 한도를 넘겨 온 정의는 다시 반영한다
 * (`use-node-definitions-settled.ts`).
 */

/** 입력을 기다리며 여러 턴을 주고받는 대화 노드인지. */
export function isConversationNodeType(nodeType: string | undefined): boolean {
  return (
    nodeType !== undefined &&
    getNodeDefinition(nodeType)?.supportsConversation === true
  );
}

/**
 * 마지막 턴 재시도(`execution.retry_last_turn`)를 받는 노드인지. 서버는 실패한 턴의 재시도 상태(`_retryState`)가
 * 있는 노드 실행만 다시 돌린다([마지막 턴 재시도](CLE-EXEC-STATE-RETRY)). 정보 추출기는 대화 노드지만 그 상태를
 * 남기지 않는다(CLE-NODE-EXTRACTOR-OUTPUT).
 */
export function acceptsLastTurnRetry(nodeType: string | undefined): boolean {
  return (
    nodeType !== undefined &&
    getNodeDefinition(nodeType)?.supportsLastTurnRetry === true
  );
}
