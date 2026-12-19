import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import type { Node, ReactFlowInstance } from "@xyflow/react";
import { focusCanvasNode } from "@/lib/stores/canvas-focus-bridge";
import { useEditorStore } from "@/lib/stores/editor-store";
import { useCanvasNodeFocus } from "../use-canvas-node-focus";

const node = (id: string, selected: boolean): Node => ({
  id,
  position: { x: 0, y: 0 },
  selected,
  data: { type: "code", label: id },
});

/** 화면을 옮기는 일은 두 프레임 뒤에 한다. 세 프레임을 넘겨 그 일이 끝나게 한다. */
const nextFrames = async () => {
  for (let i = 0; i < 3; i += 1)
    await new Promise((resolve) => requestAnimationFrame(resolve));
};

describe("useCanvasNodeFocus — 캔버스를 노드로 옮긴다", () => {
  const fitView = vi.fn();
  const instance = {
    fitView,
    getZoom: () => 0.6,
  } as unknown as ReactFlowInstance;

  beforeEach(() => {
    fitView.mockReset();
    useEditorStore.setState({
      nodes: [node("a", true), node("b", false), node("c", true)],
      edges: [],
      selectedNodeId: null,
    });
  });
  afterEach(cleanup);

  it("그 노드만 선택하고 설정 패널을 열고 지금 배율 그대로 그 노드로 옮긴다", async () => {
    renderHook(() => useCanvasNodeFocus({ current: instance }));

    focusCanvasNode("b");

    const state = useEditorStore.getState();
    expect(
      state.nodes.filter((n) => n.selected).map((n) => n.id),
    ).toEqual(["b"]);
    expect(state.selectedNodeId).toBe("b");
    await nextFrames();
    expect(fitView).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        nodes: [{ id: "b" }],
        minZoom: 0.6,
        maxZoom: 0.6,
      }),
    );
  });

  it("저장하는 사이에 지운 노드면 선택도 화면도 그대로다", async () => {
    renderHook(() => useCanvasNodeFocus({ current: instance }));
    const before = useEditorStore.getState().nodes;

    focusCanvasNode("gone");

    expect(useEditorStore.getState().nodes).toBe(before);
    expect(useEditorStore.getState().selectedNodeId).toBeNull();
    await nextFrames();
    expect(fitView).not.toHaveBeenCalled();
  });

  it("캔버스가 사라지면 더 받지 않는다", async () => {
    const { unmount } = renderHook(() =>
      useCanvasNodeFocus({ current: instance }),
    );
    unmount();

    focusCanvasNode("b");

    expect(useEditorStore.getState().selectedNodeId).toBeNull();
    await nextFrames();
    expect(fitView).not.toHaveBeenCalled();
  });
});
