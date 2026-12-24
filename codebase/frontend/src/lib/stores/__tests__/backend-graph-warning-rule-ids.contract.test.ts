import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONNECTION_PERMISSION_RULE_ID,
  BACKEND_ONLY_GRAPH_WARNING_RULE_IDS,
} from "../backend-graph-warnings";

// __dirname = .../codebase/frontend/src/lib/stores/__tests__ → ../../../../.. = .../codebase
const BACKEND_AI_NODES = path.join(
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
);
const BACKEND_DEFINITIONS = [
  path.join("ai-agent", "tool-payload-save-warning.ts"),
  path.join("sop-agent", "sop-agent-graph-warnings.ts"),
];

/**
 * 프론트엔드가 복제한 규칙 ID 목록이 백엔드 정의와 어긋나지 않는지 본다.
 * 백엔드 파일은 import 하지 않고 소스 텍스트에서 `*_RULE_ID` 상수의 값만 읽는다.
 */
describe("BACKEND_ONLY_GRAPH_WARNING_RULE_IDS 백엔드 정의 대조", () => {
  const idsByFile = BACKEND_DEFINITIONS.map((file) =>
    [
      ...fs
        .readFileSync(path.join(BACKEND_AI_NODES, file), "utf8")
        .matchAll(/export const [A-Z_]+_RULE_ID\s*=\s*['"]([^'"]+)['"]/g),
    ].map((m) => m[1]),
  );
  const backendIds = idsByFile.flat();

  it("파일마다 백엔드 규칙 ID 상수를 읽었다", () => {
    for (const ids of idsByFile) expect(ids.length).toBeGreaterThan(0);
  });

  it("백엔드 전용 규칙 ID 와 같은 집합이다", () => {
    expect([...BACKEND_ONLY_GRAPH_WARNING_RULE_IDS].sort()).toEqual(
      [...backendIds].sort(),
    );
  });

  it("연결 권한 규칙 ID 는 목록에 들어 있다", () => {
    expect(
      BACKEND_ONLY_GRAPH_WARNING_RULE_IDS.has(CONNECTION_PERMISSION_RULE_ID),
    ).toBe(true);
    expect(backendIds).toContain(CONNECTION_PERMISSION_RULE_ID);
  });
});
