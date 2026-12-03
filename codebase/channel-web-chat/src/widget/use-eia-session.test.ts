import { describe, it, expect, vi } from "vitest";
import { renderHook } from "@testing-library/react";

import {
  shouldAbortAfterSeed,
  shouldDeferStreamAfterSeed,
  useEiaSession,
  type EiaSessionDeps,
  type SeedOutcome,
} from "./use-eia-session";

/**
 * seed 뒤 꼬리 블록의 판정 두 개(CLE-T-9FTSZW).
 *
 * `shouldAbortAfterSeed` 가 먼저 멈출지 정하고, 멈추지 않은 갈래에서만 `shouldDeferStreamAfterSeed` 가
 * 스트림을 미룰지 정한다. 네 갈래를 모두 겨눈다. 통합 테스트로는 `"refresh_deferred"` 와 `"continue"` 의
 * 차이(스트림만 건너뛰고 갱신 예약은 건다)를 따로 가르기 어렵다.
 */
describe("shouldDeferStreamAfterSeed — 네 갈래", () => {
  it.each<[SeedOutcome, boolean]>([
    ["refresh_deferred", true],
    ["continue", false],
    ["ended", false],
    ["stale", false],
  ])("%s → %s", (outcome, expected) => {
    expect(shouldDeferStreamAfterSeed(outcome)).toBe(expected);
  });

  it.each<[SeedOutcome, "abort" | "defer" | "open"]>([
    ["ended", "abort"],
    ["stale", "abort"],
    ["refresh_deferred", "defer"],
    ["continue", "open"],
  ])("꼬리 블록 결정: %s → %s", (outcome, expected) => {
    // 두 호출부(`start()` · `applyConfig`)가 쓰는 순서 그대로 합성한다.
    const decision = shouldAbortAfterSeed(outcome) ? "abort" : shouldDeferStreamAfterSeed(outcome) ? "defer" : "open";
    expect(decision).toBe(expected);
  });
});

/**
 * `useWidget` 의 마운트 effect 는 한 번만 돌고(deps `[]`) 첫 렌더의 `applyBootConfig` · `markMounted` ·
 * `markUnmounted` 를 붙잡는다. 브리지 명령은 `apiRef` 로 최신 함수를 부르지만 부팅 진입점은 그렇지 않다.
 * 그래서 이 셋과 그 아래 사슬(`applyConfig` → `establishConfig` → `newChat` → `start`)은 렌더가 바뀌어도
 * 같은 참조여야 한다. 의존성 하나가 매 렌더 바뀌면 첫 렌더의 옛 클로저가 부팅을 처리한다.
 */
describe("useEiaSession — 부팅 진입점 참조 안정성", () => {
  it("phase · pending 이 바뀌어도 부팅 진입점과 세션 함수의 참조가 유지된다", () => {
    const deps: Omit<EiaSessionDeps, "phase" | "pending"> = {
      dispatch: vi.fn(),
      sendHostEvent: vi.fn(),
      onConfigChange: vi.fn(),
    };
    const { result, rerender } = renderHook(
      (props: Pick<EiaSessionDeps, "phase" | "pending">) => useEiaSession({ ...deps, ...props }),
      { initialProps: { phase: "collapsed", pending: null } },
    );
    const before = { ...result.current };

    rerender({ phase: "awaiting_user_message", pending: { type: "ai_conversation", nodeId: "n1" } });

    for (const key of [
      "applyBootConfig",
      "markMounted",
      "markUnmounted",
      "start",
      "newChat",
      "updateProfile",
      "closeStream",
    ] as const) {
      expect(result.current[key], key).toBe(before[key]);
    }
    // phase · pending 을 읽는 함수는 바뀌는 것이 맞다. `useWidget` 은 이것들을 `apiRef` 로 최신값을 부른다.
    expect(result.current.submitMessage).not.toBe(before.submitMessage);
    expect(result.current.endConversation).not.toBe(before.endConversation);
  });
});
