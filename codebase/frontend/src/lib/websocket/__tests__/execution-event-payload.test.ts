import { describe, expect, it } from "vitest";
import { lastTurnRetryKey } from "../execution-event-payload";

const UUID = "44444444-4444-4444-8444-444444444444";

describe("lastTurnRetryKey", () => {
  it.each([
    ["ai_agent", UUID, UUID],
    ["sop_agent", UUID, UUID],
    ["ai_agent", "not-a-uuid", undefined],
    ["sop_agent", `${UUID}-extra`, undefined],
    ["ai_agent", undefined, undefined],
    ["ai_agent", 123, undefined],
    ["information_extractor", UUID, undefined],
    ["http_request", UUID, undefined],
    [undefined, UUID, undefined],
  ] as const)("nodeType=%s id=%s -> %s", (nodeType, id, expected) => {
    expect(lastTurnRetryKey(nodeType, id)).toBe(expected);
  });
});
