import { describe, expect, it } from "vitest";
import { inferInteractionTypeFromNodeType } from "../apply-execution-snapshot";

describe("inferInteractionTypeFromNodeType", () => {
  it.each([
    ["form", "form"],
    ["carousel", "buttons"],
    ["chart", "buttons"],
    ["table", "buttons"],
    ["template", "buttons"],
    ["ai_agent", "ai_conversation"],
    ["information_extractor", "ai_conversation"],
    ["sop_agent", "ai_conversation"],
    ["text_classifier", undefined],
    ["http_request", undefined],
    ["", undefined],
    [undefined, undefined],
  ] as const)("%s -> %s", (nodeType, expected) => {
    expect(inferInteractionTypeFromNodeType(nodeType)).toBe(expected);
  });
});
