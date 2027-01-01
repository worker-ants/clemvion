import { describe, expect, it, vi } from "vitest";
import { inferInteractionTypeFromNodeType } from "../apply-execution-snapshot";

vi.mock("@/lib/node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return { getNodeDefinition: (type: string) => NODE_CAPABILITIES[type] };
});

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
