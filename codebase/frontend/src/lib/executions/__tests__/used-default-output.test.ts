import { describe, it, expect } from "vitest";
import { usedDefaultOutput } from "../used-default-output";

describe("usedDefaultOutput", () => {
  it.each([
    ["completed", "upstream timed out", true],
    ["completed", "", true],
    ["completed", undefined, false],
    ["completed", null, false],
    ["failed", "upstream timed out", false],
    ["skipped", "upstream timed out", false],
    ["running", undefined, false],
  ] as const)("%s · 에러 %j → %s", (status, error, expected) => {
    expect(usedDefaultOutput({ status, error })).toBe(expected);
  });
});
