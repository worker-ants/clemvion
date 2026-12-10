import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONNECTION_PERMISSION_RULE_ID,
  SAVE_RESPONSE_GRAPH_WARNING_RULE_IDS,
} from "../backend-graph-warnings";

// __dirname = .../codebase/frontend/src/lib/stores/__tests__ → ../../../../.. = .../codebase
const BACKEND_DEFINITION = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "..",
  "backend",
  "src",
  "nodes",
  "ai",
  "sop-agent",
  "sop-agent-graph-warnings.ts",
);

/**
 * 프론트엔드가 복제한 규칙 ID 목록이 백엔드 정의와 어긋나지 않는지 본다.
 * 백엔드 파일은 import 하지 않고 소스 텍스트에서 `*_RULE_ID` 상수의 값만 읽는다.
 */
describe("SAVE_RESPONSE_GRAPH_WARNING_RULE_IDS 백엔드 정의 대조", () => {
  const src = fs.readFileSync(BACKEND_DEFINITION, "utf8");
  const backendIds = [
    ...src.matchAll(
      /export const SOP_AGENT_[A-Z_]+_RULE_ID\s*=\s*['"]([^'"]+)['"]/g,
    ),
  ].map((m) => m[1]);

  it("백엔드 규칙 ID 상수를 읽었다", () => {
    expect(backendIds.length).toBeGreaterThan(0);
  });

  it("백엔드 SOP 에이전트 규칙 ID 와 같은 집합이다", () => {
    expect([...SAVE_RESPONSE_GRAPH_WARNING_RULE_IDS].sort()).toEqual(
      [...backendIds].sort(),
    );
  });

  it("연결 권한 규칙 ID 는 목록에 들어 있다", () => {
    expect(
      SAVE_RESPONSE_GRAPH_WARNING_RULE_IDS.has(CONNECTION_PERMISSION_RULE_ID),
    ).toBe(true);
    expect(backendIds).toContain(CONNECTION_PERMISSION_RULE_ID);
  });
});
