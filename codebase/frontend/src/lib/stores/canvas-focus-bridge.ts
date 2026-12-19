/**
 * 캔버스를 특정 노드로 옮기는 브리지. 저장 실패 토스트의 「노드 보기」가 쓴다(REQ-EDITOR-062).
 *
 * 뷰포트를 옮기려면 `ReactFlow` 인스턴스가 필요한데 store 는 그것을 모른다. `palette-canvas-bridge` 처럼 캔버스가
 * 함수를 등록하고 store 가 부른다. 양쪽이 서로 import 하지 않아 모듈 순환이 없다.
 */

export type FocusNodeHandler = (nodeId: string) => void;

let registered: FocusNodeHandler | null = null;

export function registerCanvasFocusBridge(fn: FocusNodeHandler | null): void {
  registered = fn;
}

/** 그 노드를 선택하고 화면에 보이게 한다. 캔버스가 없으면(에디터를 나갔으면) 아무 일도 하지 않는다. */
export function focusCanvasNode(nodeId: string): void {
  registered?.(nodeId);
}
