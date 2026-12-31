import { describe, it, expect } from "vitest";
import { isRetryingLastTurn } from "../last-turn-retry";

describe("isRetryingLastTurn", () => {
  it("failed 인데 종료 시각이 비어 있으면 마지막 턴 재시도 중이다", () => {
    expect(isRetryingLastTurn({ status: "failed", finishedAt: null })).toBe(true);
  });

  it("종료 시각이 있는 failed 는 끝난 실행이다", () => {
    expect(
      isRetryingLastTurn({
        status: "failed",
        finishedAt: "2026-04-01T00:01:00Z",
      }),
    ).toBe(false);
  });

  it.each([
    "pending",
    "running",
    "waiting_for_input",
    "completed",
    "cancelled",
  ] as const)("%s 는 종료 시각이 비어 있어도 재시도 중이 아니다", (status) => {
    expect(isRetryingLastTurn({ status, finishedAt: null })).toBe(false);
  });
});
