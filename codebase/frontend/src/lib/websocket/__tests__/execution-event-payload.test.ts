import { describe, expect, it, vi } from "vitest";
import { extractNodeErrorCode, lastTurnRetryKey } from "../execution-event-payload";

vi.mock("@/lib/node-definitions", async () => {
  const { NODE_CAPABILITIES } = await import("@/test/node-capabilities");
  return { getNodeDefinition: (type: string) => NODE_CAPABILITIES[type] };
});

const UUID = "44444444-4444-4444-8444-444444444444";

describe("lastTurnRetryKey", () => {
  it.each([
    ["ai_agent", UUID, UUID],
    ["sop_agent", UUID, UUID],
    ["ai_agent", "not-a-uuid", undefined],
    ["sop_agent", `${UUID}-extra`, undefined],
    ["ai_agent", undefined, undefined],
    ["ai_agent", 123, undefined],
    ["information_extractor", UUID, undefined],
    ["http_request", UUID, undefined],
    [undefined, UUID, undefined],
  ] as const)("nodeType=%s id=%s -> %s", (nodeType, id, expected) => {
    expect(lastTurnRetryKey(nodeType, id)).toBe(expected);
  });
});

describe("extractNodeErrorCode", () => {
  const wrapped = { output: { error: { code: "HTTP_BLOCKED", message: "m" } } };
  const flat = { error: { code: "DB_QUERY_FAILED", message: "m" } };

  it.each([
    ["REST 행의 error.code", { code: "CODE_TIMEOUT", message: "m" }, null, "CODE_TIMEOUT"],
    ["문자열 error + 래퍼 출력(node.failed)", "m", wrapped, "HTTP_BLOCKED"],
    ["message 만 있는 error + 래퍼 출력(AI 턴 실패 행)", { message: "m" }, wrapped, "HTTP_BLOCKED"],
    ["문자열 error + 평면 출력(에러 포트로 보내기 정책)", "m", flat, "DB_QUERY_FAILED"],
    ["error.code 가 출력보다 먼저다", { code: "CODE_TIMEOUT" }, wrapped, "CODE_TIMEOUT"],
    ["message 가 없는 출력 에러도 코드는 읽는다", "m", { output: { error: { code: "X" } } }, "X"],
    ["코드가 어디에도 없다", "m", { output: { result: 1 } }, undefined],
    ["출력이 없다", "m", undefined, undefined],
    ["코드가 문자열이 아니다", { code: 500 }, { output: { error: { code: null } } }, undefined],
    ["빈 문자열 코드는 없는 것으로 본다", { code: "" }, null, undefined],
    ["error 가 없으면 출력에 에러가 있어도 읽지 않는다(성공한 노드)", null, wrapped, undefined],
  ])("%s", (_name, error, output, expected) => {
    expect(extractNodeErrorCode(error, output)).toBe(expected);
  });
});
