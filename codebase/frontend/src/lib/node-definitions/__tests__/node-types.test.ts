import { describe, expect, it } from "vitest";
import {
  acceptsLastTurnRetry,
  isConversationNodeType,
} from "../node-types";

describe("노드 종류별 능력", () => {
  it.each([
    // [노드, 대화 노드, 마지막 턴 재시도]
    ["ai_agent", true, true],
    ["sop_agent", true, true],
    // 정보 추출기는 대화 노드지만 재시도 상태를 남기지 않는다(CLE-EXEC-STATE-RETRY).
    ["information_extractor", true, false],
    ["text_classifier", false, false],
    ["form", false, false],
    ["http_request", false, false],
    ["", false, false],
    [undefined, false, false],
  ] as const)("%s", (nodeType, conversation, lastTurnRetry) => {
    expect(isConversationNodeType(nodeType)).toBe(conversation);
    expect(acceptsLastTurnRetry(nodeType)).toBe(lastTurnRetry);
  });
});
