"use client";

import type { ReactNode } from "react";
import { AlertCircle, AlertTriangle, ArrowRight, ExternalLink, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";
import type {
  ProcedureBookCheckIssue,
  ProcedureBookCheckKind,
  ProcedureBookDefinition,
} from "@/lib/api/procedure-books";
import { collectionItems } from "./definition-edit";
import {
  classSummary,
  procedureSummary,
  referringFields,
  type DefinitionGraph,
  type GraphEdge,
  type GraphEdgeOwner,
  type GraphNode,
  type GraphSelection,
} from "./definition-graph-model";
import { isRecord } from "./definition-model";
import { ClassFieldList, Id, InstanceFieldList, ProcedureFieldList } from "./definition-views";
import { useOntologyCandidates, useProcedureCandidates } from "./editor-candidates";
import { ClassFields, EdgeFields, InstanceFields } from "./ontology-editor";
import { ProcedureFields } from "./procedure-editor";
import type { DefinitionEditActions } from "./use-definition-editor";

/**
 * 절차 그래프의 옆 패널(CLE-SOP-BOOK-UI-GRAPH 「고르기와 옆 패널」). 고른 항목의 요약과 폼을 보인다.
 *
 * 폼은 「절차」 · 「개념 체계」 탭과 같은 칸 묶음(`ProcedureFields` 등)이고 같은 편집 동작 묶음으로 고친다.
 * `actions` 가 없으면(뷰어 · 옛 버전) 읽기 전용 칸을 보인다.
 */

type Definition = ProcedureBookDefinition;

export interface DefinitionGraphPanelProps {
  graph: DefinitionGraph;
  definition: Definition;
  selection: GraphSelection | null;
  actions?: DefinitionEditActions;
  /** 폼에 남은 입력까지 새로 그릴 때 바뀌는 값 */
  formKey?: number;
  onSelect: (selection: GraphSelection) => void;
  onDeleteNode: (node: GraphNode) => void;
  onDeleteEdge: (edge: GraphEdge) => void;
  onOpenInTab?: (kind: ProcedureBookCheckKind, target: string) => void;
}

const OWNER_KIND: Record<GraphEdgeOwner["collection"], "procedure" | "class" | "edge"> = {
  procedures: "procedure",
  classes: "class",
  edges: "edge",
};

function itemAt(definition: Definition, node: GraphNode): Record<string, unknown> {
  if (node.kind === "missing") return {};
  const collection = node.kind === "class" ? "classes" : node.kind === "instance" ? "instances" : "procedures";
  const item = collectionItems(definition, collection)[node.index];
  return isRecord(item) ? item : {};
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-1.5">
      <h4 className="text-xs font-semibold text-[hsl(var(--muted-foreground))]">{title}</h4>
      {children}
    </section>
  );
}

function SummaryRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] gap-2 text-xs">
      <dt className="text-[hsl(var(--muted-foreground))]">{label}</dt>
      <dd className="flex min-w-0 flex-wrap items-center gap-1">{children}</dd>
    </div>
  );
}

function IdList({ ids }: { ids: string[] }) {
  const t = useT();
  if (ids.length === 0) return <span>{t("procedureBooks.graph.panel.none")}</span>;
  return (
    <>
      {ids.map((id, index) => (
        <span key={`${id}-${index}`} className="inline-flex items-center gap-1">
          {index > 0 && <ArrowRight className="h-3 w-3" aria-hidden="true" />}
          <Id>{id}</Id>
        </span>
      ))}
    </>
  );
}

function IssueList({ issues }: { issues: ProcedureBookCheckIssue[] }) {
  const t = useT();
  if (issues.length === 0) return null;
  return (
    <Section title={t("procedureBooks.graph.panel.issues")}>
      <ul className="space-y-1" data-testid="graph-panel-issues">
        {issues.map((issue, index) => {
          const Icon = issue.severity === "error" ? AlertCircle : AlertTriangle;
          return (
            <li
              key={`${issue.code}-${index}`}
              className={cn(
                "flex items-start gap-1.5 text-xs",
                issue.severity === "error"
                  ? "text-[hsl(var(--destructive))]"
                  : "text-amber-700 dark:text-amber-400",
              )}
            >
              <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{issue.message}</span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

function OwnerText({ owner }: { owner: GraphEdgeOwner }) {
  const t = useT();
  const kind = OWNER_KIND[owner.collection];
  return (
    <span>
      {t("procedureBooks.graph.panel.edgeValue", {
        kind: kind === "edge" ? t("procedureBooks.graph.edges.relation") : t(`procedureBooks.graph.kinds.${kind}`),
        id: owner.id,
        field: owner.position === undefined ? owner.field : `${owner.field}[${owner.position}]`,
      })}
    </span>
  );
}

function NodeSummary({ node, definition }: { node: GraphNode; definition: Definition }) {
  const t = useT();
  if (node.kind === "procedure") {
    const summary = procedureSummary(definition, node.index);
    if (!summary) return null;
    return (
      <dl className="space-y-1">
        <SummaryRow label={t("procedureBooks.graph.panel.chain")}>
          <IdList ids={summary.chain} />
        </SummaryRow>
        <SummaryRow label={t("procedureBooks.graph.panel.next")}>
          {summary.next.length === 0 ? (
            t("procedureBooks.graph.panel.none")
          ) : (
            <>
              {summary.next.map((id, index) => (
                <Id key={`${id}-${index}`}>{id}</Id>
              ))}
              {summary.nextFrom && summary.nextFrom !== node.id && (
                <span className="text-[hsl(var(--muted-foreground))]">
                  {t("procedureBooks.graph.panel.nextFrom", { id: summary.nextFrom })}
                </span>
              )}
            </>
          )}
        </SummaryRow>
        <SummaryRow label={t("procedureBooks.graph.panel.onBusiness")}>
          {summary.onBusiness ? <Id>{summary.onBusiness}</Id> : t("procedureBooks.graph.panel.none")}
        </SummaryRow>
        <SummaryRow label={t("procedureBooks.graph.panel.tool")}>
          {summary.toolId ? <Id>{summary.toolId}</Id> : t("procedureBooks.graph.panel.none")}
        </SummaryRow>
      </dl>
    );
  }
  if (node.kind === "class") {
    const summary = classSummary(definition, node.index);
    if (!summary) return null;
    return (
      <dl className="space-y-1">
        <SummaryRow label={t("procedureBooks.graph.panel.parentChain")}>
          <IdList ids={summary.parentChain} />
        </SummaryRow>
        <SummaryRow label={t("procedureBooks.graph.panel.instanceCount")}>{summary.instanceCount}</SummaryRow>
      </dl>
    );
  }
  if (node.kind === "instance") {
    return (
      <dl className="space-y-1">
        <SummaryRow label={t("procedureBooks.graph.panel.classOf")}>
          {node.classId ? <Id>{node.classId}</Id> : t("procedureBooks.graph.panel.none")}
          {node.classMissing && (
            <span className="text-[hsl(var(--destructive))]">{t("procedureBooks.graph.panel.classMissing")}</span>
          )}
        </SummaryRow>
      </dl>
    );
  }
  return null;
}

function NodeForm({
  node,
  definition,
  actions,
}: {
  node: GraphNode;
  definition: Definition;
  actions?: DefinitionEditActions;
}) {
  const procedureCandidates = useProcedureCandidates(definition);
  const ontologyCandidates = useOntologyCandidates(definition);
  const item = itemAt(definition, node);
  if (!actions) {
    return (
      <dl className="space-y-0.5">
        {node.kind === "procedure" && <ProcedureFieldList procedure={item} />}
        {node.kind === "class" && <ClassFieldList item={item} />}
        {node.kind === "instance" && <InstanceFieldList item={item} />}
      </dl>
    );
  }
  if (node.kind === "procedure") {
    return <ProcedureFields procedure={item} index={node.index} actions={actions} candidates={procedureCandidates} />;
  }
  if (node.kind === "class") {
    return (
      <ClassFields item={item} index={node.index} actions={actions} candidates={ontologyCandidates.classes} />
    );
  }
  if (node.kind === "instance") {
    return (
      <InstanceFields item={item} index={node.index} actions={actions} candidates={ontologyCandidates.instances} />
    );
  }
  return null;
}

function RelationEdgeForm({
  edge,
  definition,
  actions,
}: {
  edge: GraphEdge;
  definition: Definition;
  actions: DefinitionEditActions;
}) {
  const candidates = useOntologyCandidates(definition);
  const item = collectionItems(definition, "edges")[edge.owner.index];
  return (
    <EdgeFields
      item={isRecord(item) ? item : {}}
      index={edge.owner.index}
      actions={actions}
      candidates={candidates.edges}
    />
  );
}

export function DefinitionGraphPanel({
  graph,
  definition,
  selection,
  actions,
  formKey = 0,
  onSelect,
  onDeleteNode,
  onDeleteEdge,
  onOpenInTab,
}: DefinitionGraphPanelProps) {
  const t = useT();
  const node = selection?.type === "node" ? graph.byKey.get(selection.key) : undefined;
  const edge = selection?.type === "edge" ? graph.edgeByKey.get(selection.key) : undefined;

  let body: ReactNode;
  if (node) {
    const referrers = node.kind === "missing" ? referringFields(graph, node.key) : [];
    body = (
      <>
        <header className="space-y-1.5">
          <div className="flex items-center gap-2 text-xs text-[hsl(var(--muted-foreground))]">
            <span>{t(`procedureBooks.graph.kinds.${node.kind}`)}</span>
            {!actions && <span>· {t("procedureBooks.graph.panel.readOnly")}</span>}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Id>{node.id}</Id>
            {node.label && <span className="text-sm font-medium">{node.label}</span>}
          </div>
          {node.kind !== "missing" && (
            <div className="flex flex-wrap gap-2">
              {onOpenInTab && (
                <Button variant="outline" size="sm" onClick={() => onOpenInTab(node.kind as ProcedureBookCheckKind, node.id)}>
                  <ExternalLink className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                  {t("procedureBooks.graph.panel.openInTab")}
                </Button>
              )}
              {actions && (
                <Button variant="outline" size="sm" onClick={() => onDeleteNode(node)}>
                  <Trash2 className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                  {t("procedureBooks.graph.deleteNode")}
                </Button>
              )}
            </div>
          )}
        </header>
        <IssueList issues={node.issues} />
        {node.kind === "missing" ? (
          <Section title={t("procedureBooks.graph.panel.referrers")}>
            <ul className="space-y-1 text-xs" data-testid="graph-panel-referrers">
              {referrers.map((owner) => (
                <li key={`${owner.collection}-${owner.index}-${owner.field}-${owner.position ?? ""}`}>
                  <OwnerText owner={owner} />
                </li>
              ))}
            </ul>
            <p className="text-xs text-[hsl(var(--muted-foreground))]">{t("procedureBooks.graph.panel.missingHint")}</p>
          </Section>
        ) : (
          <>
            <Section title={t("procedureBooks.graph.panel.summary")}>
              <NodeSummary node={node} definition={definition} />
            </Section>
            <div key={`${node.key}-${formKey}`} className="space-y-2" data-testid="graph-panel-form">
              <NodeForm node={node} definition={definition} actions={actions} />
            </div>
          </>
        )}
      </>
    );
  } else if (edge) {
    const from = graph.byKey.get(edge.source);
    const to = graph.byKey.get(edge.target);
    const ownerKind = OWNER_KIND[edge.owner.collection];
    body = (
      <>
        <header className="space-y-1.5">
          <div className="text-xs text-[hsl(var(--muted-foreground))]">
            {t(`procedureBooks.graph.edges.${edge.inherited ? "inherited" : edge.kind}`)}
            {!actions && <span> · {t("procedureBooks.graph.panel.readOnly")}</span>}
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {from && <Id>{from.id}</Id>}
            {edge.relation && (
              <span className="font-mono text-xs text-[hsl(var(--muted-foreground))]">{edge.relation}</span>
            )}
            <ArrowRight className="h-3 w-3" aria-hidden="true" />
            {to && <Id>{to.id}</Id>}
          </div>
          <div className="flex flex-wrap gap-2">
            {onOpenInTab && !edge.inherited && (
              <Button variant="outline" size="sm" onClick={() => onOpenInTab(ownerKind, edge.owner.id)}>
                <ExternalLink className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                {t("procedureBooks.graph.panel.openInTab")}
              </Button>
            )}
            {actions && !edge.inherited && (
              <Button variant="outline" size="sm" onClick={() => onDeleteEdge(edge)}>
                <Trash2 className="mr-1 h-3.5 w-3.5" aria-hidden="true" />
                {t("procedureBooks.graph.deleteEdge")}
              </Button>
            )}
          </div>
        </header>
        <IssueList issues={edge.issues} />
        {edge.inherited ? (
          <div className="space-y-2 text-xs">
            <p>{t("procedureBooks.graph.panel.inheritedHint", { id: edge.owner.id })}</p>
            <Button
              variant="outline"
              size="sm"
              onClick={() => onSelect({ type: "node", key: `procedure:${edge.owner.index}` })}
            >
              {t("procedureBooks.graph.panel.selectAncestor", { id: edge.owner.id })}
            </Button>
          </div>
        ) : edge.kind === "relation" && actions ? (
          <div key={`${edge.key}-${formKey}`} data-testid="graph-panel-form">
            <RelationEdgeForm edge={edge} definition={definition} actions={actions} />
          </div>
        ) : (
          <p className="text-xs">
            <OwnerText owner={edge.owner} />
          </p>
        )}
      </>
    );
  } else {
    body = <p className="text-sm text-[hsl(var(--muted-foreground))]">{t("procedureBooks.graph.panel.empty")}</p>;
  }

  return (
    <aside
      aria-label={t("procedureBooks.graph.panel.title")}
      className="flex max-h-[44rem] w-full flex-col gap-4 overflow-y-auto rounded-lg border border-[hsl(var(--border))] p-4 lg:w-[26rem] lg:shrink-0"
      data-testid="graph-panel"
    >
      {body}
    </aside>
  );
}
