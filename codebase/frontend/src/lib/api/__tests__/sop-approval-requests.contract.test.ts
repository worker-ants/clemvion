import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  SOP_APPROVAL_REQUEST_CLOSE_REASONS,
  SOP_APPROVAL_REQUEST_RESULTS,
  SOP_APPROVAL_REQUEST_STATUSES,
} from "../sop-approval-requests";

// __dirname = .../codebase/frontend/src/lib/api/__tests__
const BACKEND_TYPES = path.join(
  __dirname,
  "..",
  "..",
  "..",
  "..",
  "..",
  "backend",
  "src",
  "modules",
  "sop",
  "runner",
  "sop-runner.types.ts",
);

/** 백엔드 소스에서 `as const` 문자열 목록을 읽는다. 이름이나 모양이 바뀌어 찾지 못하면 실패한다. */
function backendList(name: string): string[] {
  const source = fs.readFileSync(BACKEND_TYPES, "utf8");
  const match = source.match(new RegExp(`export const ${name}\\s*=\\s*\\[([^\\]]*)\\]`));
  if (match === null) throw new Error(`${name} not found in ${BACKEND_TYPES}`);
  return [...match[1].matchAll(/'([^']+)'/g)].map((item) => item[1]);
}

/** 서버가 값을 더했는데 화면 문구가 없으면 빈 칸이 보인다. 값 목록이 갈라지면 여기서 걸린다. */
describe("고객 요청 승인의 값 목록은 백엔드와 같아요", () => {
  it.each([
    ["SOP_APPROVAL_STATUSES", SOP_APPROVAL_REQUEST_STATUSES],
    ["SOP_APPROVAL_CLOSE_REASONS", SOP_APPROVAL_REQUEST_CLOSE_REASONS],
    ["SOP_APPROVAL_RESULTS", SOP_APPROVAL_REQUEST_RESULTS],
  ])("%s", (name, values) => {
    expect([...values]).toEqual(backendList(name));
  });
});
