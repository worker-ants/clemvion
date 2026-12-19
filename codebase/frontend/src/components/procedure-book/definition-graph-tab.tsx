"use client";

import "@xyflow/react/dist/style.css";
import {
  useCallback,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type EdgeMouseHandler,
  type NodeChange,
  type NodeMouseHandler,
  type OnConnectEnd,
} from "@xyflow/react";
import { FIT_VIEW_OPTIONS, MAX_ZOOM, MIN_ZOOM, ZoomControls } from "@/components/editor/canvas/zoom-controls";
import { useStableItems } from "@/lib/hooks/use-stable-items";
import { useT } from "@/lib/i18n";
import { isEditableTarget } from "@/lib/utils/is-editable-target";
import type {
  ProcedureBookCheckIssue,
  ProcedureBookCheckKind,
  ProcedureBookDefinition,
} from "@/lib/api/procedure-books";
import {
  GraphConnectMenu,
  GraphDeleteConfirm,
  type OpenConnect,
  type PendingNodeDelete,
} from "./definition-graph-dialogs";
import {
  addGraphNode,
  applyConnect,
  connectMenu,
  deleteGraphEdge,
  deleteGraphNode,
  nodeReferenceCount,
  type ConnectChoice,
} from "./definition-graph-edit";
import { toFlowEdges, toFlowNodes } from "./definition-graph-flow";
import { GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH, layoutGraph, type GraphPoint } from "./definition-graph-layout";
import { DefinitionGraphLegend } from "./definition-graph-legend";
import {
  buildDefinitionGraph,
  centerView,
  neighborhood,
  type GraphEdge,
  type GraphItemKind,
  type GraphNode,
  type GraphSelection,
  type GraphViewMode,
} from "./definition-graph-model";
import { DefinitionGraphNode, type GraphFlowNode } from "./definition-graph-node";
import { DefinitionGraphPanel } from "./definition-graph-panel";
import { DefinitionGraphToolbar } from "./definition-graph-toolbar";
import type { DefinitionEditActions } from "./use-definition-editor";
import { useGraphViewState } from "./use-graph-view-state";

/**
 * 절차집 상세의 「그래프」 탭(CLE-SOP-BOOK-UI-GRAPH).
 *
 * 그래프는 화면의 편집 상태(`definition`)를 그대로 그린다. 고친 내용은 폼과 같은 `actions.update` 로
 * 넣으므로 그래프만의 편집 상태가 없다. 끌어 옮긴 위치 · 고른 항목 · 보기는 이 탭을 보는 동안만 둔다.
 */

type Definition = ProcedureBookDefinition;

export interface DefinitionGraphTabProps {
  definition: Definition;
  /** 마지막 승인 검증 결과의 항목 */
  issues: ProcedureBookCheckIssue[];
  /** 편집자 이상이면 편집 동작 묶음. 없으면 읽기 전용이다(뷰어 · 옛 버전). */
  actions?: DefinitionEditActions;
  /** 편집 폼을 새로 그릴 때 바뀌는 값(`DefinitionEditor.generation`) */
  formKey?: number;
  /** 「탭에서 열기」. 그 항목을 「절차」 · 「개념 체계」 탭의 폼에서 연다. */
  onOpenInTab?: (kind: ProcedureBookCheckKind, target: string) => void;
}

const NODE_TYPES = { item: DefinitionGraphNode };

function pointOf(event: MouseEvent | TouchEvent): GraphPoint | null {
  if ("changedTouches" in event) {
    const touch = event.changedTouches[0];
    return touch ? { x: touch.clientX, y: touch.clientY } : null;
  }
  return { x: event.clientX, y: event.clientY };
}

/** 끌어 놓은 자리의 노드 키. 연결점이 아니라 노드 몸통에 놓아도 찾는다. */
function nodeKeyAt(point: GraphPoint): string | null {
  const element = document.elementFromPoint?.(point.x, point.y);
  const node = element?.closest<HTMLElement>(".react-flow__node");
  return node?.dataset.id ?? null;
}

export function DefinitionGraphTab(props: DefinitionGraphTabProps) {
  return (
    <ReactFlowProvider>
      <GraphTabBody {...props} />
    </ReactFlowProvider>
  );
}

function GraphTabBody({ definition, issues, actions, formKey, onOpenInTab }: DefinitionGraphTabProps) {
  const t = useT();
  const flow = useReactFlow<GraphFlowNode, Edge>();
  const editable = actions !== undefined;
  const containerRef = useRef<HTMLDivElement>(null);

  const graph = useMemo(() => buildDefinitionGraph(definition, issues), [definition, issues]);
  const auto = useMemo(() => layoutGraph(graph), [graph]);

  const { selection, setSelection, select, dragged, setDragged, view, setView, setPendingAdd } =
    useGraphViewState(definition);
  const [connect, setConnect] = useState<OpenConnect | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingNodeDelete | null>(null);

  const active: GraphSelection | null =
    selection &&
    (selection.type === "node" ? graph.byKey.has(selection.key) : graph.edgeByKey.has(selection.key))
      ? selection
      : null;
  const center = view.mode === "center" && graph.byKey.has(view.center) ? view : null;

  const focus = useMemo(() => (active ? neighborhood(graph, active) : null), [graph, active]);
  const visible = useMemo(() => (center ? centerView(graph, center.center, center.depth) : null), [graph, center]);

  // 노드 · 간선 목록은 정의가 바뀔 때마다 새로 만들지만 내용이 같은 항목은 이전 객체를 쓴다(`useStableItems`).
  // 그래서 옆 패널 폼에 한 글자를 칠 때 React Flow 가 바뀐 노드만 다시 그린다.
  const nodes = useStableItems(
    useMemo(
      () => toFlowNodes(graph, { visible, selection: active, focus, dragged, auto, editable }, t),
      [graph, visible, active, focus, dragged, auto, editable, t],
    ),
  );
  const edges = useStableItems(
    useMemo(() => toFlowEdges(graph, { visible, selection: active, focus }, t), [graph, visible, active, focus, t]),
  );

  // React Flow 는 클릭 핸들러를 노드 · 간선마다 넘긴다. 렌더마다 새 함수를 넘기면 노드 전부를 다시 그린다.
  const onNodeClick = useCallback<NodeMouseHandler<GraphFlowNode>>(
    (_, node) => select({ type: "node", key: node.id }),
    [select],
  );
  const onEdgeClick = useCallback<EdgeMouseHandler<Edge>>(
    (_, edge) => select({ type: "edge", key: edge.id }),
    [select],
  );
  const onPaneClick = useCallback(() => {
    setSelection(null);
    setConnect(null);
  }, [setSelection]);

  const onNodesChange = useCallback((changes: NodeChange<GraphFlowNode>[]) => {
    const moves = changes.filter(
      (change): change is Extract<NodeChange<GraphFlowNode>, { type: "position" }> =>
        change.type === "position" && change.position !== undefined,
    );
    if (moves.length === 0) return;
    setDragged((prev) => {
      const out = new Map(prev);
      for (const move of moves) if (move.position) out.set(move.id, move.position);
      return out;
    });
  }, [setDragged]);

  const onConnectEnd = useCallback<OnConnectEnd>(
    (event, state) => {
      if (!editable) return;
      const point = pointOf(event);
      const source = state.fromNode?.id;
      const target = state.toNode?.id ?? (point ? nodeKeyAt(point) : null);
      if (!source || !target || !point) return;
      const menu = connectMenu(definition, graph, source, target);
      if (!menu) return;
      const box = containerRef.current?.getBoundingClientRect();
      setConnect({ menu, x: point.x - (box?.left ?? 0), y: point.y - (box?.top ?? 0) });
    },
    [editable, definition, graph],
  );

  const chooseConnect = (choice: ConnectChoice) => {
    if (!actions || !connect) return;
    const { source, target } = connect.menu;
    actions.update((current) => applyConnect(current, source, target, choice));
    setConnect(null);
  };

  const removeEdge = (edge: GraphEdge) => {
    if (!actions || edge.inherited) return;
    actions.update((current) => deleteGraphEdge(current, edge) ?? current);
    setSelection(null);
  };

  const askDeleteNode = (node: GraphNode) => {
    if (!actions || node.kind === "missing") return;
    setPendingDelete({ node, count: nodeReferenceCount(definition, node) });
  };

  const confirmDeleteNode = () => {
    if (!actions || !pendingDelete) return;
    const { node } = pendingDelete;
    actions.update((current) => deleteGraphNode(current, node));
    setSelection(null);
    setPendingDelete(null);
  };

  // 새 노드의 키는 여기서 정하지 않는다. 정의에 노드가 생긴 렌더에서 `remapGraphState` 가 찾아 고른다.
  // 클래스가 없어 인스턴스를 더하지 못하면 정의가 그대로다. 그때 기다림을 걸어 두면 나중에 폼에서 더한 인스턴스가 골라진다.
  const add = (kind: GraphItemKind) => {
    if (!actions || addGraphNode(definition, kind) === definition) return;
    setPendingAdd(kind);
    actions.update((current) => addGraphNode(current, kind));
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!actions || (event.key !== "Delete" && event.key !== "Backspace")) return;
    if (event.target instanceof HTMLElement && isEditableTarget(event.target)) return;
    const node = active?.type === "node" ? graph.byKey.get(active.key) : undefined;
    const edge = active?.type === "edge" ? graph.edgeByKey.get(active.key) : undefined;
    // 물려받은 간선은 지울 수 없으니 키의 기본 동작을 막지 않는다.
    if (!node && (!edge || edge.inherited)) return;
    event.preventDefault();
    if (node) askDeleteNode(node);
    if (edge) removeEdge(edge);
  };

  const pickResult = (node: GraphNode) => {
    select({ type: "node", key: node.key });
    const point = dragged.get(node.key) ?? auto.get(node.key);
    if (point) {
      void flow.setCenter(point.x + GRAPH_NODE_WIDTH / 2, point.y + GRAPH_NODE_HEIGHT / 2, {
        zoom: flow.getZoom(),
        duration: 300,
      });
    }
  };

  const fitViewNextFrame = () => requestAnimationFrame(() => void flow.fitView(FIT_VIEW_OPTIONS));
  const changeView = (next: GraphViewMode) => {
    setView(next);
    fitViewNextFrame();
  };
  const relayout = () => {
    setDragged(new Map());
    fitViewNextFrame();
  };

  const selectedNode = active?.type === "node" ? graph.byKey.get(active.key) : undefined;

  return (
    <div className="space-y-3" data-testid="definition-graph">
      <DefinitionGraphToolbar
        graph={graph}
        center={center}
        selectedNode={selectedNode}
        onPick={pickResult}
        onViewChange={changeView}
        onRelayout={relayout}
        onAdd={actions && add}
      />

      <div className="flex flex-col gap-3 lg:flex-row">
        <div
          ref={containerRef}
          className="relative h-[44rem] min-w-0 flex-1 rounded-lg border border-[hsl(var(--border))]"
          onKeyDown={onKeyDown}
          role="region"
          aria-label={t("procedureBooks.graph.canvasLabel")}
        >
          <ReactFlow<GraphFlowNode, Edge>
            nodes={nodes}
            edges={edges}
            nodeTypes={NODE_TYPES}
            onNodesChange={onNodesChange}
            onNodeClick={onNodeClick}
            onEdgeClick={onEdgeClick}
            onPaneClick={onPaneClick}
            onConnectEnd={onConnectEnd}
            nodesConnectable={editable}
            nodesDraggable
            selectNodesOnDrag={false}
            deleteKeyCode={null}
            minZoom={MIN_ZOOM}
            maxZoom={MAX_ZOOM}
            fitView
            fitViewOptions={FIT_VIEW_OPTIONS}
            proOptions={{ hideAttribution: true }}
          >
            <ZoomControls />
            <DefinitionGraphLegend />
          </ReactFlow>
          <GraphConnectMenu connect={connect} onChoose={chooseConnect} onClose={() => setConnect(null)} />
        </div>
        <DefinitionGraphPanel
          graph={graph}
          definition={definition}
          selection={active}
          actions={actions}
          formKey={formKey}
          onSelect={select}
          onDeleteNode={askDeleteNode}
          onDeleteEdge={removeEdge}
          onOpenInTab={onOpenInTab}
        />
      </div>

      <GraphDeleteConfirm
        pending={pendingDelete}
        onConfirm={confirmDeleteNode}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
