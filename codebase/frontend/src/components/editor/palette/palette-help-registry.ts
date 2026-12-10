import type { ComponentType } from "react";
import { SOP_AGENT_NODE_TYPE } from "@/lib/node-definitions/node-types";
import { SopAgentPaletteHelp } from "./sop-agent-palette-help";

/**
 * 팔레트 항목 옆에 도움말 버튼을 붙이는 노드 유형과 그 컴포넌트.
 * 다른 노드에 도움말을 붙일 때는 여기에 한 줄을 더한다.
 */
export const PALETTE_HELP: Record<
  string,
  ComponentType<{ nodeLabel: string }>
> = {
  [SOP_AGENT_NODE_TYPE]: SopAgentPaletteHelp,
};
