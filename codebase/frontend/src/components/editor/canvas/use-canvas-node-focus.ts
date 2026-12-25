import { useEffect, type RefObject } from "react";
import { NodeChangeset, type ReactFlowInstance } from "@xyflow/react";
import { registerCanvasFocusBridge } from "@/lib/stores/canvas-focus-bridge";
import { useEditorStore } from "@/lib/stores/editor-store";

/**
 * 캔버스 밖에서 「이 노드를 보여 줘」라고 부를 수 있게 한다(`canvas-focus-bridge`). 그 노드만 선택해 설정 패널을 열고
 * 배율은 그대로 둔 채 노드가 화면 가운데에 오게 옮긴다. 캔버스에 없는 노드면 아무 일도 하지 않는다.
 */
export function useCanvasNodeFocus(
  reactFlowInstance: RefObject<ReactFlowInstance | null>,
): void {
  useEffect(() => {
    registerCanvasFocusBridge((nodeId) => {
      const { nodes, onNodesChange, selectNode } = useEditorStore.getState();
      if (!nodes.some((node) => node.id === nodeId)) return;
      onNodesChange(
        new NodeChangeset(
          nodes.map((node) => ({
            type: "select" as const,
            id: node.id,
            selected: node.id === nodeId,
          })),
        ),
      );
      // 이미 선택된 노드면 선택이 바뀌지 않아 React Flow 가 알리지 않는다. 닫힌 설정 패널을 열려면 직접 고른다.
      selectNode(nodeId);
      // 설정 패널이 열리면 캔버스가 좁아진다. 줄어든 폭을 React Flow 가 다시 잰 다음(두 번째 프레임)에 가운데를 맞춘다.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => {
          const instance = reactFlowInstance.current;
          if (!instance) return;
          const zoom = instance.getZoom();
          void instance.fitView({
            nodes: [{ id: nodeId }],
            minZoom: zoom,
            maxZoom: zoom,
            duration: 300,
          });
        }),
      );
    });
    return () => registerCanvasFocusBridge(null);
  }, [reactFlowInstance]);
}
