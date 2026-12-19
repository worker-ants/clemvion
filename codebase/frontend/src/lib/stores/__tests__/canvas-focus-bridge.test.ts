import { afterEach, describe, expect, it, vi } from "vitest";
import {
  focusCanvasNode,
  registerCanvasFocusBridge,
} from "../canvas-focus-bridge";

afterEach(() => registerCanvasFocusBridge(null));

describe("canvas-focus-bridge", () => {
  it("캔버스가 등록한 함수에 노드 id 를 넘긴다", () => {
    const focus = vi.fn();
    registerCanvasFocusBridge(focus);
    focusCanvasNode("n-1");
    expect(focus).toHaveBeenCalledExactlyOnceWith("n-1");
  });

  it("캔버스가 없으면 아무 일도 하지 않는다", () => {
    const focus = vi.fn();
    registerCanvasFocusBridge(focus);
    registerCanvasFocusBridge(null);
    expect(() => focusCanvasNode("n-1")).not.toThrow();
    expect(focus).not.toHaveBeenCalled();
  });
});
