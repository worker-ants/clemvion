import type { ComponentType } from "react";
import { SOP_AGENT_NODE_TYPE } from "@/lib/node-definitions/node-types";
import { SopAgentPaletteHelp } from "./sop-agent-palette-help";

/**
 * 팔레트 항목 옆에 도움말 버튼을 붙이는 노드 유형과 그 컴포넌트.
 * 다른 노드에 도움말을 붙일 때는 여기에 한 줄을 더한다.
 */
export const PALETTE_HELP: Readonly<
  Record<string, ComponentType<{ nodeLabel: string }>>
> = {
  [SOP_AGENT_NODE_TYPE]: SopAgentPaletteHelp,
};

/**
 * 노드 유형에 팔레트 도움말이 등록돼 있는지. 객체 자신의 키만 보므로
 * `constructor` · `toString` 같은 프로토타입 키는 도움말로 잡지 않는다.
 * 조회하는 쪽은 이 검사를 통과한 키로만 `PALETTE_HELP` 를 읽는다.
 */
export function hasPaletteHelp(nodeType: string): boolean {
  return Object.hasOwn(PALETTE_HELP, nodeType);
}
