import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import {
  FILTER_DEBOUNCE_MS,
  useDebouncedFilter,
  type UseDebouncedFilterOptions,
} from "../use-debounced-filter";

describe("useDebouncedFilter", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup(options?: UseDebouncedFilterOptions) {
    const onCommit = vi.fn();
    const hook = renderHook(
      ({ commit }: { commit: () => void }) => useDebouncedFilter(commit, options),
      { initialProps: { commit: onCommit } },
    );
    const type = (next: string) => act(() => hook.result.current.setValue(next));
    return { ...hook, onCommit, type };
  }
  const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

  it("입력이 없으면 시간이 지나도 onCommit 을 부르지 않는다", () => {
    const { onCommit } = setup();
    advance(1000);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("입력이 300ms 멈춘 뒤 한 번만 확정한다", () => {
    const { result, onCommit, type } = setup();
    type("a");
    advance(FILTER_DEBOUNCE_MS - 1);
    type("ab");
    advance(FILTER_DEBOUNCE_MS - 1);
    expect(result.current.value).toBe("ab");
    expect(result.current.debounced).toBe("");
    expect(onCommit).not.toHaveBeenCalled();

    advance(1);
    expect(result.current.debounced).toBe("ab");
    advance(1000);
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("확정된 값을 지우면 300ms 뒤 빈 값을 확정한다", () => {
    const { result, onCommit, type } = setup();
    type("a");
    advance(FILTER_DEBOUNCE_MS);
    type("");
    expect(result.current.debounced).toBe("a");
    advance(FILTER_DEBOUNCE_MS);
    expect(result.current.debounced).toBe("");
    expect(onCommit).toHaveBeenCalledTimes(2);
  });

  it("300ms 안에 확정된 값으로 되돌리면 확정하지 않는다", () => {
    const { onCommit, type } = setup();
    type("a");
    advance(FILTER_DEBOUNCE_MS);
    onCommit.mockClear();

    type("ab");
    advance(FILTER_DEBOUNCE_MS - 1);
    type("a");
    advance(1000);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("reset 은 입력값과 확정값을 바로 비우고 걸린 타이머도 없앤다", () => {
    const { result, onCommit, type } = setup();
    type("a");
    advance(FILTER_DEBOUNCE_MS);
    type("ab");
    onCommit.mockClear();

    act(() => result.current.reset());
    expect(result.current.value).toBe("");
    expect(result.current.debounced).toBe("");
    advance(1000);
    expect(onCommit).not.toHaveBeenCalled();
    expect(result.current.debounced).toBe("");
  });

  it("onCommit 이 새 함수로 바뀌어도 타이머를 다시 걸지 않고 마지막 함수를 부른다", () => {
    const { rerender, onCommit, type } = setup();
    const latest = vi.fn();
    type("a");
    advance(FILTER_DEBOUNCE_MS - 1);
    rerender({ commit: latest });
    advance(1);
    expect(latest).toHaveBeenCalledTimes(1);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("화면을 떠나면 타이머를 없앤다", () => {
    const { unmount, onCommit, type } = setup();
    type("a");
    unmount();
    advance(1000);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("trim 이면 공백을 떼고 확정하며 공백만 더한 입력은 확정하지 않는다", () => {
    const { result, onCommit, type } = setup({ trim: true });
    type("   ");
    advance(1000);
    expect(onCommit).not.toHaveBeenCalled();

    type(" 환불 ");
    advance(FILTER_DEBOUNCE_MS);
    expect(result.current.value).toBe(" 환불 ");
    expect(result.current.debounced).toBe("환불");
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("trim 이 아니면 입력한 그대로 확정한다", () => {
    const { result, type } = setup();
    type("  ");
    advance(FILTER_DEBOUNCE_MS);
    expect(result.current.debounced).toBe("  ");
  });
});
