import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NODE_DEFINITIONS_WAIT_MS,
  useNodeDefinitionsSettled,
} from "../use-node-definitions-settled";

const { load } = vi.hoisted(() => ({ load: vi.fn() }));
vi.mock("@/lib/node-definitions", () => ({ loadNodeDefinitions: load }));

describe("useNodeDefinitionsSettled", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    load.mockReset();
  });

  it("정의를 받으면 기다리기를 마치고 남은 타이머가 없다", async () => {
    load.mockResolvedValue(undefined);
    const { result } = renderHook(() => useNodeDefinitionsSettled());
    expect(result.current.settled).toBe(false);

    await act(async () => {});

    expect(result.current).toEqual({ settled: true, arrivedLate: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it("요청이 실패해도 기다리기를 마친다", async () => {
    load.mockRejectedValue(new Error("network"));
    const { result } = renderHook(() => useNodeDefinitionsSettled());

    await act(async () => {});

    expect(result.current).toEqual({ settled: true, arrivedLate: false });
  });

  it("응답이 오지 않으면 한도까지만 기다린다", () => {
    load.mockReturnValue(new Promise(() => {}));
    const { result } = renderHook(() => useNodeDefinitionsSettled());

    act(() => vi.advanceTimersByTime(NODE_DEFINITIONS_WAIT_MS - 1));
    expect(result.current.settled).toBe(false);

    act(() => vi.advanceTimersByTime(1));
    expect(result.current).toEqual({ settled: true, arrivedLate: false });
  });

  it("한도를 넘긴 뒤 정의가 오면 늦게 왔다고 알린다", async () => {
    let finish!: () => void;
    load.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)));
    const { result } = renderHook(() => useNodeDefinitionsSettled());
    act(() => vi.advanceTimersByTime(NODE_DEFINITIONS_WAIT_MS));

    await act(async () => finish());

    expect(result.current).toEqual({ settled: true, arrivedLate: true });
  });

  it("한도를 넘긴 뒤 요청이 실패하면 늦게 왔다고 알리지 않는다", async () => {
    let fail!: (error: Error) => void;
    load.mockReturnValue(
      new Promise<void>((_resolve, reject) => (fail = reject)),
    );
    const { result } = renderHook(() => useNodeDefinitionsSettled());
    act(() => vi.advanceTimersByTime(NODE_DEFINITIONS_WAIT_MS));

    await act(async () => fail(new Error("network")));

    expect(result.current).toEqual({ settled: true, arrivedLate: false });
  });

  it("기다리다 화면을 떠나면 타이머를 지운다", () => {
    load.mockReturnValue(new Promise(() => {}));
    const { unmount } = renderHook(() => useNodeDefinitionsSettled());

    unmount();

    expect(vi.getTimerCount()).toBe(0);
  });
});
