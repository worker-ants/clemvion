import { describe, it, expect } from "vitest";
import { canStopExecution, isStoppableStatus } from "../can-stop";

const ENDED_AT = "2026-04-01T00:01:00Z";

describe("isStoppableStatus", () => {
  it.each([
    ["pending", true],
    ["running", true],
    ["waiting_for_input", true],
    ["idle", false],
    ["failed", false],
    ["completed", false],
    ["cancelled", false],
  ])("%s → %s", (status, expected) => {
    expect(isStoppableStatus(status)).toBe(expected);
  });
});

describe("canStopExecution", () => {
  it.each([
    ["pending", null, true],
    ["running", null, true],
    ["waiting_for_input", null, true],
    // 마지막 턴 재시도가 도는 중이면 종료 시각이 비어 있다.
    ["failed", null, true],
    ["failed", ENDED_AT, false],
    ["completed", ENDED_AT, false],
    ["cancelled", ENDED_AT, false],
  ] as const)("%s · 종료 시각 %s → %s", (status, finishedAt, expected) => {
    expect(canStopExecution({ status, finishedAt })).toBe(expected);
  });
});
