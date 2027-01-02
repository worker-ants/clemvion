import { describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { EiaClient, EventSourceLike } from "@/lib/eia-client";
import type { SessionRef } from "./eia-session-helpers";
import { useEventStream } from "./use-event-stream";
import type { SessionCore } from "./use-session-core";
import type { SessionTeardown } from "./use-session-teardown";
import type { StatusSeed } from "./use-status-seed";

/**
 * 시드 뒤 꼬리(`followSeed`)의 갈래. 시작과 복원이 함께 쓴다. 두 호출부를 거친 동작은
 * `use-widget-eager-start.test.ts` 가 본다.
 */

const SESSION = { token: "iext_live", endpoints: {} } as SessionRef;

function setup(opts: { client?: boolean; streamOpen?: boolean } = {}) {
  const openStream = vi.fn(() => ({ close() {} }) as EventSourceLike);
  const scheduleRefresh = vi.fn();
  const streamRef = { current: opts.streamOpen ? ({ close() {} } as EventSourceLike) : null };
  const deferredStreamRef = { current: false };
  const resumeDeferredStreamRef: SessionTeardown["resumeDeferredStreamRef"] = { current: null };
  const core = {
    dispatch: vi.fn(),
    sendHostEvent: vi.fn(),
    clientRef: { current: opts.client === false ? null : ({ openStream } as unknown as EiaClient) },
    sessionRef: { current: SESSION },
  } as unknown as SessionCore;
  const teardown = {
    streamRef,
    deferredStreamRef,
    resumeDeferredStreamRef,
    scheduleRefresh,
    closeStream: vi.fn(),
    finalizeEnded: vi.fn(),
  } as unknown as SessionTeardown;
  const statusSeed = { resyncSurfaceFromStatus: vi.fn() } as unknown as StatusSeed;
  const { result } = renderHook(() => useEventStream(core, teardown, statusSeed));
  return { followSeed: result.current.followSeed, openStream, scheduleRefresh, deferredStreamRef, resumeDeferredStreamRef };
}

describe("followSeed", () => {
  it("open 이면 스트림을 열고 갱신을 예약한다", () => {
    const t = setup();
    t.followSeed(SESSION, "open");
    expect(t.openStream).toHaveBeenCalledWith(SESSION.endpoints, "iext_live", expect.anything(), "0");
    expect(t.scheduleRefresh).toHaveBeenCalledTimes(1);
    expect(t.deferredStreamRef.current).toBe(false);
  });

  it("다른 쪽이 이미 스트림을 열었으면 열지도 예약하지도 않는다", () => {
    const t = setup({ streamOpen: true });
    t.followSeed(SESSION, "open");
    expect(t.openStream).not.toHaveBeenCalled();
    expect(t.scheduleRefresh).not.toHaveBeenCalled();
  });

  it("client 가 없으면 스트림 없이 갱신만 예약한다", () => {
    const t = setup({ client: false });
    t.followSeed(SESSION, "open");
    expect(t.scheduleRefresh).toHaveBeenCalledTimes(1);
  });

  it("defer 면 스트림을 미루고, 토큰이 갱신되면 한 번만 연다", () => {
    const t = setup();
    t.followSeed(SESSION, "defer");
    expect(t.openStream).not.toHaveBeenCalled();
    expect(t.scheduleRefresh).toHaveBeenCalledTimes(1);

    t.resumeDeferredStreamRef.current?.(SESSION);
    t.resumeDeferredStreamRef.current?.(SESSION);
    expect(t.openStream).toHaveBeenCalledTimes(1);
    expect(t.deferredStreamRef.current).toBe(false);
  });
});
