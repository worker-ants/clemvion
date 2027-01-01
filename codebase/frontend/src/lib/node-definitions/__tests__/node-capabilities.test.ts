import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/node-definitions", () => ({
  nodeDefinitionsApi: { list: vi.fn() },
}));

import { nodeDefinitionsApi } from "@/lib/api/node-definitions";
import { loadNodeDefinitions, useNodeDefinitionsStore } from "..";
import type { NodeDefinitionResponse, NodeMetadata } from "../types";
import { acceptsLastTurnRetry, isConversationNodeType } from "../node-capabilities";

const list = vi.mocked(nodeDefinitionsApi.list);

function definition(
  type: string,
  capabilities: Pick<
    NodeMetadata,
    "supportsConversation" | "supportsLastTurnRetry"
  > = {},
): NodeDefinitionResponse {
  return {
    metadata: {
      type,
      category: "ai",
      label: type,
      description: "",
      icon: "Box",
      color: "#000",
      ...capabilities,
    },
    ports: { inputs: [], outputs: [] },
    configSchema: {},
    defaultConfig: {},
  };
}

describe("노드 정의에서 읽는 능력", () => {
  beforeEach(() => {
    useNodeDefinitionsStore.setState({
      status: "idle",
      error: null,
      definitions: {},
      order: [],
      categories: [],
    });
    list.mockReset();
  });

  it("노드 정의 응답에 실린 값을 그대로 따른다", async () => {
    // 프런트엔드가 모르는 노드 타입이다. 목록을 따로 두면 여기서 거짓이 나온다.
    list.mockResolvedValue({
      data: {
        definitions: [
          definition("new_chat", {
            supportsConversation: true,
            supportsLastTurnRetry: true,
          }),
          definition("new_extractor", { supportsConversation: true }),
          definition("plain"),
        ],
        categories: [],
      },
    } as never);
    await loadNodeDefinitions();

    expect(isConversationNodeType("new_chat")).toBe(true);
    expect(acceptsLastTurnRetry("new_chat")).toBe(true);
    expect(isConversationNodeType("new_extractor")).toBe(true);
    expect(acceptsLastTurnRetry("new_extractor")).toBe(false);
    expect(isConversationNodeType("plain")).toBe(false);
    expect(acceptsLastTurnRetry("plain")).toBe(false);
  });

  it("정의를 받지 못했거나 유형을 모르면 능력이 없는 것으로 본다", () => {
    expect(isConversationNodeType("ai_agent")).toBe(false);
    expect(acceptsLastTurnRetry("ai_agent")).toBe(false);
    expect(isConversationNodeType(undefined)).toBe(false);
    expect(acceptsLastTurnRetry(undefined)).toBe(false);
  });
});
