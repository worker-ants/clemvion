import { describe, it, expect } from "vitest";
import { hasPaletteHelp, PALETTE_HELP } from "../palette-help-registry";
import { SopAgentPaletteHelp } from "../sop-agent-palette-help";
import { SOP_AGENT_NODE_TYPE } from "@/lib/node-definitions/node-types";

describe("hasPaletteHelp", () => {
  it("SOP 에이전트 노드에는 SOP 도움말이 있다", () => {
    expect(hasPaletteHelp(SOP_AGENT_NODE_TYPE)).toBe(true);
    expect(PALETTE_HELP[SOP_AGENT_NODE_TYPE]).toBe(SopAgentPaletteHelp);
  });

  it("등록하지 않은 노드 유형에는 도움말이 없다", () => {
    expect(hasPaletteHelp("ai_agent")).toBe(false);
  });

  it.each(["constructor", "toString", "hasOwnProperty", "__proto__"])(
    "프로토타입 키 %s 는 도움말로 잡지 않는다",
    (key) => {
      expect(hasPaletteHelp(key)).toBe(false);
    },
  );

  it("등록한 키는 노드 유형 상수와 같다", () => {
    expect(Object.keys(PALETTE_HELP)).toEqual([SOP_AGENT_NODE_TYPE]);
  });
});
