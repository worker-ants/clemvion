import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONNECTION_PERMISSION_RULE_ID,
  BACKEND_ONLY_GRAPH_WARNING_RULE_IDS,
} from "../backend-graph-warnings";

// __dirname = .../codebase/frontend/src/lib/stores/__tests__ → ../../../../.. = .../codebase
const BACKEND_SRC = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "..",
  "backend",
  "src",
);
/** 백엔드에서 그래프 경고 규칙을 두는 폴더. */
const BACKEND_RULE_DIRS = ["nodes", path.join("modules", "workflows")];

function sourceFiles(dir: string): string[] {
  return fs
    .readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".spec.ts"))
    .map((f) => path.join(dir, f));
}

/**
 * 프론트엔드가 복제한 규칙 ID 목록이 백엔드 정의와 어긋나지 않는지 본다.
 * 백엔드 파일은 import 하지 않고 소스 텍스트에서 `export const *_RULE_ID` 의 값을 읽는다.
 *
 * 백엔드 전용 경고의 구분 기준은 규칙 ID 상수를 백엔드에 두었는지다. 편집기가 로컬에서도 평가하는 규칙은
 * 공유 패키지 `@workflow/graph-warning-rules` 에 두므로 여기서 읽지 않는다. 상수 없이 문자열로만 적은 규칙 ID 와
 * 위 두 폴더 밖의 정의는 이 테스트가 보지 못한다.
 */
describe("BACKEND_ONLY_GRAPH_WARNING_RULE_IDS 백엔드 정의 대조", () => {
  const sources = BACKEND_RULE_DIRS.flatMap((dir) =>
    sourceFiles(path.join(BACKEND_SRC, dir)),
  ).map((file) => fs.readFileSync(file, "utf8"));
  const declaredNames = sources.flatMap((source) =>
    [...source.matchAll(/export const ([A-Z0-9_]+_RULE_ID)\b/g)].map(
      (m) => m[1],
    ),
  );
  const backendIds = sources.flatMap((source) =>
    [
      ...source.matchAll(
        /export const [A-Z0-9_]+_RULE_ID\s*=\s*['"]([^'"]+)['"]/g,
      ),
    ].map((m) => m[1]),
  );

  it("백엔드 규칙 ID 상수를 읽었고 값을 못 읽은 선언이 없다", () => {
    expect(declaredNames.length).toBeGreaterThan(0);
    expect(backendIds).toHaveLength(declaredNames.length);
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
