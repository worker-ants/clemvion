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
  MarkerType,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Edge,
  type EdgeMouseHandler,
  type NodeChange,
  type NodeMouseHandler,
  type OnConnectEnd,
} from "@xyflow/react";
import { LayoutGrid, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ConfirmModal } from "@/components/ui/confirm-modal";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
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
  addNode,
  applyConnect,
  connectMenu,
  deleteEdge,
  deleteNode,
  nodeReferenceCount,
  type ConnectChoice,
  type ConnectMenu,
} from "./definition-graph-edit";
import { GRAPH_NODE_HEIGHT, GRAPH_NODE_WIDTH, layoutGraph, type Point } from "./definition-graph-layout";
import {
  buildDefinitionGraph,
  centerView,
  graphItemIds,
  neighborhood,
  remapGraphState,
  searchNodes,
  type GraphEdge,
  type GraphEdgeKind,
  type GraphItemIds,
  type GraphItemKind,
  type GraphNode,
  type GraphSelection,
  type GraphViewMode,
} from "./definition-graph-model";
import { DefinitionGraphNode, type GraphFlowNode } from "./definition-graph-node";
import { DefinitionGraphPanel } from "./definition-graph-panel";
import type { DefinitionEditActions } from "./use-definition-editor";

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

/** 간선 종류마다 선 모양과 색. 범례도 이 표로 그린다. */
export const EDGE_STYLES: Record<GraphEdgeKind | "inherited", { stroke: string; dash?: string; width: number }> = {
  next: { stroke: "#2563eb", width: 1.75 },
  inherited: { stroke: "#2563eb", dash: "6 4", width: 1.5 },
  extends: { stroke: "#7c3aed", dash: "2 3", width: 1.75 },
  onBusiness: { stroke: "#ea580c", dash: "9 3 2 3", width: 1.75 },
  parent: { stroke: "#0d9488", width: 2.25 },
  relation: { stroke: "#64748b", width: 1.25 },
};

const LEGEND_ORDER: (GraphEdgeKind | "inherited")[] = [
  "next",
  "inherited",
  "extends",
  "onBusiness",
  "parent",
  "relation",
];

const NODE_TYPES = { item: DefinitionGraphNode };
const ADDABLE: GraphItemKind[] = ["class", "instance", "procedure"];

interface OpenConnect {
  menu: ConnectMenu;
  x: number;
  y: number;
}

function pointOf(event: MouseEvent | TouchEvent): { x: number; y: number } | null {
  if ("changedTouches" in event) {
    const touch = event.changedTouches[0];
    return touch ? { x: touch.clientX, y: touch.clientY } : null;
  }
  return { x: event.clientX, y: event.clientY };
}

/** 끌어 놓은 자리의 노드 키. 연결점이 아니라 노드 몸통에 놓아도 찾는다. */
function nodeKeyAt(point: { x: number; y: number }): string | null {
  const element = document.elementFromPoint?.(point.x, point.y);
  const node = element?.closest<HTMLElement>(".react-flow__node");
  return node?.dataset.id ?? null;
}

function sameIds(a: GraphItemIds, b: GraphItemIds): boolean {
  return (["classes", "instances", "procedures"] as const).every(
    (key) => a[key].length === b[key].length && a[key].every((id, index) => id === b[key][index]),
  );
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

  const [selection, setSelection] = useState<GraphSelection | null>(null);
  const [dragged, setDragged] = useState<Map<string, Point>>(() => new Map());
  const [view, setView] = useState<GraphViewMode>({ mode: "all" });
  const [connect, setConnect] = useState<OpenConnect | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ node: GraphNode; count: number } | null>(null);
  const [query, setQuery] = useState("");
  // 「노드 더하기」로 만든 노드. 정의가 바뀌어 그 노드가 생기면 고른다.
  const [pendingSelect, setPendingSelect] = useState<string | null>(null);

  // 항목을 지우거나 더하면 위치로 정한 노드 키가 밀린다. 화면 상태를 `remapGraphState` 로 새 키에 옮긴다.
  // 렌더 중에 상태를 맞추는 React 의 "props 가 바뀔 때 상태 조정" 패턴이다. `ids` 를 먼저 갱신하므로
  // 이 블록은 정의가 바뀐 렌더마다 한 번만 돌고 effect 처럼 한 프레임 낡은 키로 그리지 않는다.
  // 새 상태는 이번 렌더의 상태 하나에서 한꺼번에 계산하므로 아래 setter 의 순서는 결과에 영향이 없다.
  const [ids, setIds] = useState<GraphItemIds>(() => graphItemIds(definition));
  const nextIds = useMemo(() => graphItemIds(definition), [definition]);
  if (!sameIds(ids, nextIds)) {
    const next = remapGraphState({ dragged, selection, view, pendingSelect }, ids, nextIds);
    setIds(nextIds);
    setDragged(next.dragged);
    setSelection(next.selection);
    setView(next.view);
    setPendingSelect(next.pendingSelect);
  }

  const active: GraphSelection | null =
    selection &&
    (selection.type === "node" ? graph.byKey.has(selection.key) : graph.edgeByKey.has(selection.key))
      ? selection
      : null;
  const center = view.mode === "center" && graph.byKey.has(view.center) ? view : null;

  const select = useCallback((next: GraphSelection | null) => {
    setSelection(next);
    if (next?.type === "node") {
      setView((current) => (current.mode === "center" ? { ...current, center: next.key } : current));
    }
  }, []);

  const focus = useMemo(() => (active ? neighborhood(graph, active) : null), [graph, active]);
  const visible = useMemo(() => (center ? centerView(graph, center.center, center.depth) : null), [graph, center]);

  // 노드 · 간선 목록은 정의가 바뀔 때마다 새로 만들지만 내용이 같은 항목은 이전 객체를 쓴다(`useStableItems`).
  // 그래서 옆 패널 폼에 한 글자를 칠 때 React Flow 가 바뀐 노드만 다시 그린다.
  const builtNodes = useMemo<GraphFlowNode[]>(
    () =>
      graph.nodes
        .filter((node) => !visible || visible.nodes.has(node.key))
        .map((node) => ({
          id: node.key,
          type: "item",
          position: dragged.get(node.key) ?? auto.get(node.key) ?? { x: 0, y: 0 },
          // 크기를 정해 두고 잰 값도 같이 넘긴다. 잰 값이 없으면 노드를 새로 만들 때마다 연결점 위치를
          // 다시 재느라 간선이 한 프레임 사라진다.
          width: GRAPH_NODE_WIDTH,
          height: GRAPH_NODE_HEIGHT,
          measured: { width: GRAPH_NODE_WIDTH, height: GRAPH_NODE_HEIGHT },
          selected: active?.type === "node" && active.key === node.key,
          ariaLabel: `${t(`procedureBooks.graph.kinds.${node.kind}`)} ${node.id}`,
          data: {
            node,
            dimmed: focus !== null && !focus.nodes.has(node.key),
            connectable: editable && node.kind !== "missing",
          },
        })),
    [graph, visible, dragged, auto, active, focus, editable, t],
  );
  const nodes = useStableItems(builtNodes);

  const builtEdges = useMemo<Edge[]>(
    () =>
      graph.edges
        .filter((edge) => !visible || visible.edges.has(edge.key))
        .map((edge) => {
          const style = EDGE_STYLES[edge.inherited ? "inherited" : edge.kind];
          const isSelected = active?.type === "edge" && active.key === edge.key;
          const dim = focus !== null && !focus.edges.has(edge.key);
          const errors = edge.issues.filter((issue) => issue.severity === "error").length;
          const marker = { type: MarkerType.ArrowClosed, color: style.stroke, width: 16, height: 16 };
          const kindLabel = t(`procedureBooks.graph.edges.${edge.inherited ? "inherited" : edge.kind}`);
          const issueLabel =
            edge.issues.length > 0
              ? t("procedureBooks.definition.issueCount", { errors, warnings: edge.issues.length - errors })
              : "";
          return {
            id: edge.key,
            source: edge.source,
            target: edge.target,
            selected: isSelected,
            label: [edge.relation, issueLabel].filter(Boolean).join(" · ") || undefined,
            labelStyle: errors > 0 ? { fill: "hsl(var(--destructive))" } : undefined,
            ariaLabel: t("procedureBooks.graph.edgeLabel", {
              kind: kindLabel,
              from: graph.byKey.get(edge.source)?.id ?? edge.source,
              to: graph.byKey.get(edge.target)?.id ?? edge.target,
            }),
            style: {
              stroke: edge.issues.length > 0 && errors > 0 ? "hsl(var(--destructive))" : style.stroke,
              strokeWidth: isSelected ? style.width + 1.5 : style.width,
              strokeDasharray: style.dash,
              opacity: dim ? 0.15 : 1,
            },
            markerEnd: marker,
            markerStart: edge.both ? { ...marker, orient: "auto-start-reverse" } : undefined,
          };
        }),
    [graph, visible, active, focus, t],
  );
  const edges = useStableItems(builtEdges);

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
  }, []);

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
  }, []);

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
    actions.update((current) => deleteEdge(current, edge) ?? current);
    setSelection(null);
  };

  const askDeleteNode = (node: GraphNode) => {
    if (!actions || node.kind === "missing") return;
    setPendingDelete({ node, count: nodeReferenceCount(definition, node) });
  };

  const confirmDeleteNode = () => {
    if (!actions || !pendingDelete) return;
    const { node } = pendingDelete;
    actions.update((current) => deleteNode(current, node));
    setSelection(null);
    setPendingDelete(null);
  };

  const add = (kind: GraphItemKind) => {
    if (!actions) return;
    // 새 노드 키는 현재 정의에서 결정적으로 정해진다. 미리 한 번 계산해 키를 알아 두고(고를 노드),
    // 아래 update 의 updater 는 최신 정의에 같은 규칙으로 다시 더한다.
    const added = addNode(definition, kind);
    if (!added) return;
    setPendingSelect(added.key);
    actions.update((current) => addNode(current, kind)?.definition ?? current);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!actions || (event.key !== "Delete" && event.key !== "Backspace")) return;
    if (event.target instanceof HTMLElement && isEditableTarget(event.target)) return;
    if (active?.type === "node") {
      const node = graph.byKey.get(active.key);
      if (node) {
        event.preventDefault();
        askDeleteNode(node);
      }
    } else if (active?.type === "edge") {
      const edge = graph.edgeByKey.get(active.key);
      if (edge && !edge.inherited) {
        event.preventDefault();
        removeEdge(edge);
      }
    }
  };

  const results = useMemo(() => searchNodes(graph, query), [graph, query]);
  const pickResult = (node: GraphNode) => {
    select({ type: "node", key: node.key });
    setQuery("");
    const point = dragged.get(node.key) ?? auto.get(node.key);
    if (point) {
      void flow.setCenter(point.x + GRAPH_NODE_WIDTH / 2, point.y + GRAPH_NODE_HEIGHT / 2, {
        zoom: flow.getZoom(),
        duration: 300,
      });
    }
  };

  const relayout = () => {
    setDragged(new Map());
    requestAnimationFrame(() => void flow.fitView(FIT_VIEW_OPTIONS));
  };

  const selectedNode = active?.type === "node" ? graph.byKey.get(active.key) : undefined;
  const hasClasses = graph.nodes.some((node) => node.kind === "class");

  return (
    <div className="space-y-3" data-testid="definition-graph">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-64">
          <Search
            className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-[hsl(var(--muted-foreground))]"
            aria-hidden="true"
          />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("procedureBooks.graph.search")}
            aria-label={t("procedureBooks.graph.search")}
            className="pl-8"
          />
          {query.trim() !== "" && (
            <ul
              role="listbox"
              aria-label={t("procedureBooks.graph.search")}
              className="absolute z-20 mt-1 max-h-64 w-full overflow-y-auto rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--popover))] p-1 shadow-md"
            >
              {results.length === 0 ? (
                <li className="px-2 py-1.5 text-xs text-[hsl(var(--muted-foreground))]">
                  {t("procedureBooks.graph.searchEmpty")}
                </li>
              ) : (
                results.map((node) => (
                  <li key={node.key} role="option" aria-selected={false}>
                    <button
                      type="button"
                      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-xs hover:bg-[hsl(var(--accent))]"
                      onClick={() => pickResult(node)}
                    >
                      <span className="text-[hsl(var(--muted-foreground))]">
                        {t(`procedureBooks.graph.kinds.${node.kind}`)}
                      </span>
                      <span className="font-mono">{node.id}</span>
                      {node.label && <span className="truncate">{node.label}</span>}
                    </button>
                  </li>
                ))
              )}
            </ul>
          )}
        </div>
        <label className="flex items-center gap-1.5 text-xs">
          {t("procedureBooks.graph.view.label")}
          <NativeSelect
            className="h-8 w-36"
            value={center ? "center" : "all"}
            onChange={(event) => {
              if (event.target.value === "center" && selectedNode) {
                setView({ mode: "center", center: selectedNode.key, depth: 1 });
              } else setView({ mode: "all" });
              requestAnimationFrame(() => void flow.fitView(FIT_VIEW_OPTIONS));
            }}
            title={!center && !selectedNode ? t("procedureBooks.graph.view.centerNeedsSelection") : undefined}
          >
            <option value="all">{t("procedureBooks.graph.view.all")}</option>
            <option value="center" disabled={!selectedNode && !center}>
              {t("procedureBooks.graph.view.center")}
            </option>
          </NativeSelect>
        </label>
        {center && (
          <label className="flex items-center gap-1.5 text-xs">
            {t("procedureBooks.graph.view.depthLabel")}
            <NativeSelect
              className="h-8 w-24"
              value={String(center.depth)}
              onChange={(event) => {
                setView({ ...center, depth: Number(event.target.value) as 1 | 2 | 3 });
                requestAnimationFrame(() => void flow.fitView(FIT_VIEW_OPTIONS));
              }}
            >
              {[1, 2, 3].map((depth) => (
                <option key={depth} value={depth}>
                  {t("procedureBooks.graph.view.depth", { count: depth })}
                </option>
              ))}
            </NativeSelect>
          </label>
        )}
        <div className="ml-auto flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={relayout}>
            <LayoutGrid className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
            {t("procedureBooks.graph.relayout")}
          </Button>
          {editable && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="sm">
                  <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                  {t("procedureBooks.graph.addNode")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {ADDABLE.map((kind) => (
                  <DropdownMenuItem
                    key={kind}
                    disabled={kind === "instance" && !hasClasses}
                    onSelect={() => add(kind)}
                  >
                    <span>{t(`procedureBooks.graph.kinds.${kind}`)}</span>
                    {kind === "instance" && !hasClasses && (
                      <span className="ml-2 text-xs text-[hsl(var(--muted-foreground))]">
                        {t("procedureBooks.graph.addInstanceNeedsClass")}
                      </span>
                    )}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      </div>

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
            <Panel
              position="bottom-right"
              className="rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--card))] px-3 py-2 text-[11px] shadow-sm"
            >
              <p className="mb-1 font-semibold">{t("procedureBooks.graph.legend")}</p>
              <ul className="space-y-0.5" data-testid="graph-legend">
                {LEGEND_ORDER.map((kind) => {
                  const style = EDGE_STYLES[kind];
                  return (
                    <li key={kind} className="flex items-center gap-2">
                      <svg width="28" height="6" aria-hidden="true">
                        <line
                          x1="0"
                          y1="3"
                          x2="28"
                          y2="3"
                          stroke={style.stroke}
                          strokeWidth={style.width}
                          strokeDasharray={style.dash}
                        />
                      </svg>
                      {t(`procedureBooks.graph.edges.${kind}`)}
                    </li>
                  );
                })}
              </ul>
            </Panel>
          </ReactFlow>
          <Popover open={connect !== null} onOpenChange={(open) => !open && setConnect(null)}>
            <PopoverAnchor asChild>
              <span
                className="pointer-events-none absolute h-0 w-0"
                style={{ left: connect?.x ?? 0, top: connect?.y ?? 0 }}
              />
            </PopoverAnchor>
            {connect && (
              <PopoverContent className="w-80 p-3" data-testid="graph-connect-menu">
                <ConnectMenuBody menu={connect.menu} onChoose={chooseConnect} onCancel={() => setConnect(null)} />
              </PopoverContent>
            )}
          </Popover>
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

      <ConfirmModal
        open={pendingDelete !== null}
        title={t("procedureBooks.graph.deleteNodeTitle")}
        message={t("procedureBooks.graph.deleteNodeMessage", {
          id: pendingDelete?.node.id ?? "",
          count: pendingDelete?.count ?? 0,
        })}
        confirmLabel={t("procedureBooks.graph.deleteNode")}
        cancelLabel={t("procedureBooks.graph.connect.cancel")}
        destructive
        onConfirm={confirmDeleteNode}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}

function ConnectMenuBody({
  menu,
  onChoose,
  onCancel,
}: {
  menu: ConnectMenu;
  onChoose: (choice: ConnectChoice) => void;
  onCancel: () => void;
}) {
  const t = useT();
  return (
    <div className="space-y-2 text-sm" role="menu" aria-label={t("procedureBooks.graph.connect.title", { from: menu.source.id, to: menu.target.id })}>
      <p className="text-xs font-semibold">
        {t("procedureBooks.graph.connect.title", { from: menu.source.id, to: menu.target.id })}
      </p>
      {menu.options.map((option) => (
        <div key={option.kind} className="space-y-0.5">
          <button
            type="button"
            role="menuitem"
            disabled={option.exists}
            onClick={() => onChoose({ kind: option.kind })}
            className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left hover:bg-[hsl(var(--accent))] disabled:cursor-not-allowed disabled:opacity-50"
          >
            <span>{t(`procedureBooks.graph.edges.${option.kind}`)}</span>
            <span className="text-xs text-[hsl(var(--muted-foreground))]">
              {option.exists
                ? t("procedureBooks.graph.connect.exists")
                : option.kind !== "next" && option.current
                  ? t("procedureBooks.graph.connect.current", { value: option.current })
                  : ""}
            </span>
          </button>
          {option.kind === "next" && option.replacesInherited && !option.exists && (
            <p className="px-2 text-xs text-amber-700 dark:text-amber-400">
              {t("procedureBooks.graph.connect.replacesInherited")}
            </p>
          )}
        </div>
      ))}
      <div className="space-y-0.5 border-t border-[hsl(var(--border))] pt-2">
        <p className="px-2 text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.graph.connect.relation")}</p>
        {menu.relations.length === 0 ? (
          <p className="px-2 text-xs">{t("procedureBooks.graph.connect.noRelations")}</p>
        ) : (
          menu.relations.map((relation) => (
            <button
              key={relation.name}
              type="button"
              role="menuitem"
              disabled={relation.exists}
              onClick={() => onChoose({ kind: "relation", relation: relation.name })}
              className="flex w-full items-center justify-between gap-2 rounded px-2 py-1.5 text-left font-mono text-xs hover:bg-[hsl(var(--accent))] disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span>{relation.name}</span>
              {relation.exists && (
                <span className="font-sans text-[hsl(var(--muted-foreground))]">
                  {t("procedureBooks.graph.connect.exists")}
                </span>
              )}
            </button>
          ))
        )}
      </div>
      <div className="flex justify-end">
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t("procedureBooks.graph.connect.cancel")}
        </Button>
      </div>
    </div>
  );
}
