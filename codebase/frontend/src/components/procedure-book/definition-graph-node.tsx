"use client";

import { memo } from "react";
import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { AlertCircle, AlertTriangle } from "lucide-react";
import { useT } from "@/lib/i18n";
import { translateProcedureBookCheckIssue } from "@/lib/i18n/procedure-book-check-labels";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { cn } from "@/lib/utils/cn";
import type { GraphNode } from "./definition-graph-model";

/**
 * 절차 그래프 노드 하나(CLE-SOP-BOOK-UI-GRAPH 「그래프 노드」). 크기는 자동 배치가 정한 고정 크기다.
 *
 * 연결점은 오른쪽(시작)과 왼쪽(끝)에 둔다. 간선 잇기는 시작 연결점에서 끌어 노드 위 어디에 놓아도 되므로
 * 끝 연결점은 간선을 그리는 자리로만 쓴다.
 */

export interface GraphNodeData extends Record<string, unknown> {
  node: GraphNode;
  dimmed: boolean;
  /** 이 노드에서 간선을 이을 수 있는지. 편집자 이상이고 없는 항목이 아닐 때다. */
  connectable: boolean;
}

export type GraphFlowNode = Node<GraphNodeData, "item">;

const KIND_STYLE: Record<GraphNode["kind"], string> = {
  class: "border-teal-500/70 bg-teal-50 dark:bg-teal-950/40",
  instance: "border-sky-500/70 bg-sky-50 dark:bg-sky-950/40",
  procedure: "border-[hsl(var(--border))] bg-[hsl(var(--card))]",
  missing: "border-dashed border-[hsl(var(--muted-foreground))] bg-[hsl(var(--muted))]",
};

function Meta({ node }: { node: GraphNode }) {
  const t = useT();
  if (node.kind === "instance" && node.classId !== undefined) {
    return node.classMissing ? (
      <span className="truncate text-[hsl(var(--destructive))]" data-testid="graph-node-class-missing">
        {t("procedureBooks.graph.node.classMissing", { id: node.classId })}
      </span>
    ) : (
      <span className="truncate">{t("procedureBooks.graph.node.classOf", { id: node.classId })}</span>
    );
  }
  if (node.kind === "procedure") {
    return (
      <span className="flex min-w-0 items-center gap-1">
        {node.automation && <span className="shrink-0 font-mono">{node.automation}</span>}
        {node.toolId && (
          <span className="truncate font-mono">{t("procedureBooks.graph.node.tool", { id: node.toolId })}</span>
        )}
      </span>
    );
  }
  return null;
}

function DefinitionGraphNodeView({ data, selected }: NodeProps<GraphFlowNode>) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const { node, dimmed, connectable } = data;
  const errors = node.issues.filter((issue) => issue.severity === "error").length;
  const warnings = node.issues.length - errors;
  return (
    <div
      data-testid={`graph-node-${node.key}`}
      data-kind={node.kind}
      className={cn(
        "flex h-full w-full flex-col justify-center gap-0.5 overflow-hidden rounded-md border px-2.5 py-1.5 text-[11px] leading-4 shadow-sm transition-opacity",
        KIND_STYLE[node.kind],
        errors > 0 && "border-[hsl(var(--destructive))]",
        selected && "ring-2 ring-[hsl(var(--ring))]",
        dimmed && "opacity-30",
      )}
      title={node.issues.map((issue) => translateProcedureBookCheckIssue(issue, locale)).join("\n") || undefined}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} className="!opacity-0" />
      <div className="flex items-center gap-1 text-[10px] text-[hsl(var(--muted-foreground))]">
        <span>{t(`procedureBooks.graph.kinds.${node.kind}`)}</span>
        {node.anchorable && (
          <span className="rounded border px-1 text-teal-700 dark:text-teal-300">
            {t("procedureBooks.graph.node.anchorable")}
          </span>
        )}
        {node.entry && (
          <span className="rounded border px-1 text-[hsl(var(--primary))]">{t("procedureBooks.graph.node.entry")}</span>
        )}
        {node.issues.length > 0 && (
          <span
            className={cn(
              "ml-auto inline-flex items-center gap-0.5",
              errors > 0 ? "text-[hsl(var(--destructive))]" : "text-amber-600 dark:text-amber-400",
            )}
            data-testid="graph-node-issues"
          >
            {errors > 0 ? (
              <AlertCircle className="h-3 w-3" aria-hidden="true" />
            ) : (
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            )}
            {t("procedureBooks.definition.issueCount", { errors, warnings })}
          </span>
        )}
      </div>
      <div className="truncate font-mono text-xs font-medium" title={node.id}>
        {node.id}
      </div>
      {node.label && <div className="truncate">{node.label}</div>}
      <div className="flex min-w-0 text-[10px] text-[hsl(var(--muted-foreground))]">
        <Meta node={node} />
      </div>
      <Handle
        type="source"
        position={Position.Right}
        isConnectable={connectable}
        className={connectable ? "!h-3 !w-3 !border-2 !border-[hsl(var(--background))] !bg-[hsl(var(--primary))]" : "!opacity-0"}
      />
    </div>
  );
}

export const DefinitionGraphNode = memo(DefinitionGraphNodeView);
