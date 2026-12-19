"use client";

import { useMemo, useState } from "react";
import { LayoutGrid, Plus, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { useT } from "@/lib/i18n";
import {
  searchGraphNodes,
  type DefinitionGraph,
  type GraphCenterView,
  type GraphItemKind,
  type GraphNode,
  type GraphViewMode,
} from "./definition-graph-model";

/**
 * 절차 그래프의 툴바(CLE-SOP-BOOK-UI-GRAPH). 검색 · 보기 · 단계 · 「다시 배치」 · 「노드 더하기」를 둔다.
 *
 * 검색어만 여기서 들고 있는다. 고른 항목 · 보기 · 위치는 그래프 탭의 상태라 콜백으로 알린다.
 */

const ADDABLE: GraphItemKind[] = ["class", "instance", "procedure"];

function GraphSearch({ graph, onPick }: { graph: DefinitionGraph; onPick: (node: GraphNode) => void }) {
  const t = useT();
  const [query, setQuery] = useState("");
  const results = useMemo(() => searchGraphNodes(graph, query), [graph, query]);
  return (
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
                  onClick={() => {
                    onPick(node);
                    setQuery("");
                  }}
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
  );
}

function GraphViewSelect({
  center,
  selectedNode,
  onChange,
}: {
  center: GraphCenterView | null;
  selectedNode?: GraphNode;
  onChange: (view: GraphViewMode) => void;
}) {
  const t = useT();
  return (
    <>
      <label className="flex items-center gap-1.5 text-xs">
        {t("procedureBooks.graph.view.label")}
        <NativeSelect
          className="h-8 w-36"
          value={center ? "center" : "all"}
          onChange={(event) =>
            onChange(
              event.target.value === "center" && selectedNode
                ? { mode: "center", center: selectedNode.key, depth: 1 }
                : { mode: "all" },
            )
          }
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
            onChange={(event) => onChange({ ...center, depth: Number(event.target.value) as GraphCenterView["depth"] })}
          >
            {[1, 2, 3].map((depth) => (
              <option key={depth} value={depth}>
                {t("procedureBooks.graph.view.depth", { count: depth })}
              </option>
            ))}
          </NativeSelect>
        </label>
      )}
    </>
  );
}

function AddNodeMenu({ hasClasses, onAdd }: { hasClasses: boolean; onAdd: (kind: GraphItemKind) => void }) {
  const t = useT();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm">
          <Plus className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
          {t("procedureBooks.graph.addNode")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {ADDABLE.map((kind) => {
          const needsClass = kind === "instance" && !hasClasses;
          return (
            <DropdownMenuItem key={kind} disabled={needsClass} onSelect={() => onAdd(kind)}>
              <span>{t(`procedureBooks.graph.kinds.${kind}`)}</span>
              {needsClass && (
                <span className="ml-2 text-xs text-[hsl(var(--muted-foreground))]">
                  {t("procedureBooks.graph.addInstanceNeedsClass")}
                </span>
              )}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export interface DefinitionGraphToolbarProps {
  graph: DefinitionGraph;
  /** 중심 보기. 전체 보기면 `null` 이다. */
  center: GraphCenterView | null;
  selectedNode?: GraphNode;
  onPick: (node: GraphNode) => void;
  onViewChange: (view: GraphViewMode) => void;
  onRelayout: () => void;
  /** 없으면 읽기 전용이라 「노드 더하기」를 두지 않는다. */
  onAdd?: (kind: GraphItemKind) => void;
}

export function DefinitionGraphToolbar({
  graph,
  center,
  selectedNode,
  onPick,
  onViewChange,
  onRelayout,
  onAdd,
}: DefinitionGraphToolbarProps) {
  const t = useT();
  const hasClasses = graph.nodes.some((node) => node.kind === "class");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <GraphSearch graph={graph} onPick={onPick} />
      <GraphViewSelect center={center} selectedNode={selectedNode} onChange={onViewChange} />
      <div className="ml-auto flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={onRelayout}>
          <LayoutGrid className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
          {t("procedureBooks.graph.relayout")}
        </Button>
        {onAdd && <AddNodeMenu hasClasses={hasClasses} onAdd={onAdd} />}
      </div>
    </div>
  );
}
