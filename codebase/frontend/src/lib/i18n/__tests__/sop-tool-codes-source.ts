import fs from "node:fs";
import path from "node:path";

/**
 * 백엔드 SOP 도구 실행기 코드 표와 분류 유니온을 원문에서 읽는 테스트 도우미.
 *
 * 프런트 테스트는 백엔드 모듈을 import 하지 않는다. 그래서 `sop-tool-codes.ts` 의 `SOP_TOOL_CODES` 키와
 * `errorClass`, `sop-tool.types.ts` 의 `SopErrorClass` 유니온을 정규식으로 읽는다. 백엔드가 없는 격리 환경에서는
 * `backendSopToolSourceAvailable` 이 false 이고 이 도우미를 쓰는 테스트는 건너뛴다.
 *
 * 쓰는 곳: `backend-labels.test.ts`(ERROR_KO 문장), `sop-trace-labels.test.ts`(분류 · 짧은 표기 사전).
 */

// __dirname = codebase/frontend/src/lib/i18n/__tests__ → 6단계 위가 저장소 루트다.
const repoRoot = path.resolve(__dirname, "..", "..", "..", "..", "..", "..");
const toolDir = path.join(
  repoRoot,
  "codebase",
  "backend",
  "src",
  "modules",
  "sop",
  "tool",
);
const codesFile = path.join(toolDir, "sop-tool-codes.ts");
const typesFile = path.join(toolDir, "sop-tool.types.ts");

export const backendSopToolSourceAvailable =
  fs.existsSync(codesFile) && fs.existsSync(typesFile);

/** `SOP_TOOL_CODES` 의 최상위 키. 한 줄에 `  SOP_TOOL_X: {` 로 쓰인 것만 센다. */
export function readBackendSopToolCodeKeys(): string[] {
  const src = fs.readFileSync(codesFile, "utf8");
  return [...src.matchAll(/^ {2}(SOP_TOOL_[A-Z_]+): \{/gm)].map((m) => m[1]);
}

/**
 * 코드와 분류의 짝. 키 바로 다음 줄의 `errorClass: '...'` 를 읽는다.
 * 형식이 바뀌어 짝을 못 읽으면 `readBackendSopToolCodeKeys()` 와 길이가 달라지므로 호출하는 테스트가 그 차이를 잡는다.
 */
export function readBackendSopToolCodes(): Array<{
  code: string;
  errorClass: string;
}> {
  const src = fs.readFileSync(codesFile, "utf8");
  return [
    ...src.matchAll(/^ {2}(SOP_TOOL_[A-Z_]+): \{\s*errorClass: '([a-z_]+)',/gm),
  ].map((m) => ({ code: m[1], errorClass: m[2] }));
}

/** `export type SopErrorClass = | 'a' | 'b' …;` 의 문자열 값. */
export function readBackendSopErrorClasses(): string[] {
  const src = fs.readFileSync(typesFile, "utf8");
  const union = /export type SopErrorClass =([^;]+);/.exec(src);
  if (!union) return [];
  return [...union[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}
