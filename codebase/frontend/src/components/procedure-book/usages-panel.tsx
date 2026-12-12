"use client";

import Link from "next/link";
import { Loader2, Workflow } from "lucide-react";
import { EmptyState } from "@/components/ui/empty-state";
import { useT } from "@/lib/i18n";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { buildEditorHref } from "@/lib/workspace/href";
import type { ProcedureBookUsage } from "@/lib/api/procedure-books";

/**
 * 사용처 탭(CLE-SOP-BOOK-UI 「사용처 탭」). 이 절차집을 고른 SOP 에이전트 노드가 지금 정의에 있는
 * 워크플로우를 보이고, 누르면 그 워크플로우 편집기로 간다.
 */
export function UsagesPanel({
  usages,
  isLoading,
  isError,
}: {
  usages: ProcedureBookUsage[] | undefined;
  isLoading: boolean;
  isError: boolean;
}) {
  const t = useT();
  const slug = useWorkspaceSlug();

  if (isLoading) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="h-5 w-5 animate-spin text-[hsl(var(--muted-foreground))]" />
      </div>
    );
  }
  if (isError) {
    return (
      <p role="alert" className="text-sm text-[hsl(var(--destructive))]">
        {t("procedureBooks.usages.loadFailed")}
      </p>
    );
  }
  if (!usages || usages.length === 0) {
    return <EmptyState icon={Workflow} title={t("procedureBooks.usages.empty")} />;
  }
  return (
    <div className="space-y-3">
      <p className="text-sm text-[hsl(var(--muted-foreground))]">
        {t("procedureBooks.usages.description")}
      </p>
      <ul className="divide-y divide-[hsl(var(--border))] rounded-md border border-[hsl(var(--border))]">
        {usages.map((usage) => (
          <li key={usage.workflowId} className="px-4 py-3">
            <Link
              href={buildEditorHref(slug, usage.workflowId)}
              className="font-medium hover:underline"
              aria-label={t("procedureBooks.usages.openEditor", { name: usage.workflowName })}
            >
              {usage.workflowName}
            </Link>
            <div className="mt-1 flex flex-wrap gap-1">
              {usage.nodes.map((node) => (
                <span
                  key={node.nodeId}
                  className="rounded bg-[hsl(var(--muted))] px-1.5 py-0.5 text-xs"
                >
                  {node.nodeName}
                </span>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
