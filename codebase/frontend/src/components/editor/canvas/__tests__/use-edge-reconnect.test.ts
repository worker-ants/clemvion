import { afterEach, describe, it, expect, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import type { Connection, Edge, FinalConnectionState, HandleType } from "@xyflow/react";
import { useEdgeReconnect } from "../use-edge-reconnect";

const edge: Edge = { id: "e1", source: "a", target: "b" };
const conn: Connection = {
  source: "a",
  sourceHandle: "out",
  target: "c",
  targetHandle: "in",
};
const evt = () => ({ changedTouches: [] }) as unknown as TouchEvent;
// 드롭 위치만 관여하므로 connectionState 는 toNode 만 채운 최소 스텁을 쓴다.
const droppedOnNode = { toNode: { id: "c" } } as unknown as FinalConnectionState;
const droppedOnPane = { toNode: null } as unknown as FinalConnectionState;
const handle: HandleType = "target";

/** jsdom 에는 `elementFromPoint` 가 없다. 주어진 클래스의 요소가 그 자리에 있는 것으로 만든다. */
function stubElementFromPoint(selector: string) {
  const element = document.createElement("div");
  element.className = selector.slice(1);
  const elementFromPoint = vi.fn(() => element);
  document.elementFromPoint = elementFromPoint;
  return elementFromPoint;
}

describe("useEdgeReconnect (§1.3)", () => {
  afterEach(() => {
    Reflect.deleteProperty(document, "elementFromPoint");
  });

  it("유효 재연결이면 reconnect 를 호출한다", () => {
    const reconnect = vi.fn();
    const removeEdge = vi.fn();
    const { result } = renderHook(() => useEdgeReconnect(reconnect, removeEdge));

    result.current.onReconnect(edge, conn);

    expect(reconnect).toHaveBeenCalledWith(edge, conn);
  });

  it("빈 캔버스(toNode=null) 드롭이면 엣지를 삭제한다 — detach", () => {
    const reconnect = vi.fn();
    const removeEdge = vi.fn();
    const { result } = renderHook(() => useEdgeReconnect(reconnect, removeEdge));

    result.current.onReconnectEnd(evt(), edge, handle, droppedOnPane);

    expect(removeEdge).toHaveBeenCalledWith("e1");
  });

  it("무효 핸들(노드 위, 예: 자기연결) 드롭이면 삭제하지 않는다 — 원상 유지", () => {
    // CRITICAL 회귀 가드: onReconnect 가 안 불렸어도(자기연결이라 isValidConnection=false)
    // toNode 가 있으면(=핸들/노드 위 드롭) detach 아님 → 엣지 유지.
    const reconnect = vi.fn();
    const removeEdge = vi.fn();
    const { result } = renderHook(() => useEdgeReconnect(reconnect, removeEdge));

    result.current.onReconnectEnd(evt(), edge, handle, droppedOnNode);

    expect(removeEdge).not.toHaveBeenCalled();
  });

  it("유효 재연결 후 end(노드 위)면 삭제하지 않는다", () => {
    const reconnect = vi.fn();
    const removeEdge = vi.fn();
    const { result } = renderHook(() => useEdgeReconnect(reconnect, removeEdge));

    result.current.onReconnect(edge, conn);
    result.current.onReconnectEnd(evt(), edge, handle, droppedOnNode);

    expect(removeEdge).not.toHaveBeenCalled();
  });

  it.each([
    ["마우스", { clientX: 40, clientY: 50 }],
    ["터치", { changedTouches: [{ clientX: 40, clientY: 50 }] }],
  ])("핸들에서 먼 노드 몸통(toNode=null)에 %s로 놓으면 삭제하지 않는다", (_, event) => {
    const elementFromPoint = stubElementFromPoint(".react-flow__node");
    const removeEdge = vi.fn();
    const { result } = renderHook(() => useEdgeReconnect(vi.fn(), removeEdge));

    result.current.onReconnectEnd(event as unknown as MouseEvent, edge, handle, droppedOnPane);

    expect(elementFromPoint).toHaveBeenCalledWith(40, 50);
    expect(removeEdge).not.toHaveBeenCalled();
  });

  it("좌표가 있고 그 자리에 노드가 없으면 삭제한다", () => {
    stubElementFromPoint(".react-flow__pane");
    const removeEdge = vi.fn();
    const { result } = renderHook(() => useEdgeReconnect(vi.fn(), removeEdge));

    result.current.onReconnectEnd(
      { clientX: 40, clientY: 50 } as MouseEvent,
      edge,
      handle,
      droppedOnPane,
    );

    expect(removeEdge).toHaveBeenCalledWith("e1");
  });

  it("좌표를 얻지 못하면 toNode 로만 판정한다", () => {
    const removeEdge = vi.fn();
    const { result } = renderHook(() => useEdgeReconnect(vi.fn(), removeEdge));

    result.current.onReconnectEnd(
      { changedTouches: [] } as unknown as TouchEvent,
      edge,
      handle,
      droppedOnPane,
    );

    expect(removeEdge).toHaveBeenCalledWith("e1");
  });

  it("끝점을 끄는 동안에만 isReconnecting 이 true 다", () => {
    const { result } = renderHook(() => useEdgeReconnect(vi.fn(), vi.fn()));
    expect(result.current.isReconnecting()).toBe(false);

    result.current.onReconnectStart();
    expect(result.current.isReconnecting()).toBe(true);

    result.current.onReconnectEnd(evt(), edge, handle, droppedOnNode);
    expect(result.current.isReconnecting()).toBe(false);
  });
});
