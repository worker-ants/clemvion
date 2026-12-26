"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { workflowOptionsQuery } from "@/lib/api/workflows";
import { useT } from "@/lib/i18n";
import { buildWorkspaceHref } from "@/lib/workspace/href";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import { SectionTitle } from "./shared";
import { WorkspaceOptionSelect } from "./workspace-option-select";

/**
 * SOP 에이전트 노드 설정의 「워크플로우」 묶음. 화면의 기준은 NERV CLE-NODE-SOP-WF 「설정 화면」이다.
 * 최신 승인 버전에 나오는 이름표마다 부를 워크플로우를 고른다. 저절로 채우지 않는다. 승인 버전에 없는 이름표의 값도 지우지 않는다.
 */
export function SopAgentWorkflowsSection({
  labels,
  value,
  onChange,
}: {
  labels: readonly string[];
  /** 저장된 노드 설정 `workflows`(이름표 → 워크플로우 ID). */
  value: unknown;
  onChange: (workflows: Record<string, unknown>) => void;
}) {
  const t = useT();
  const slug = useWorkspaceSlug();
  const query = useQuery({ ...workflowOptionsQuery, staleTime: 30_000 });
  const workflows = readWorkflows(value);

  const pick = (label: string, id: string) => {
    const next = { ...workflows };
    if (id === "") delete next[label];
    else next[label] = id;
    onChange(next);
  };

  return (
    <>
      <SectionTitle>{t("nodeConfigs.sopAgent.groups.workflows")}</SectionTitle>
      {labels.map((label) => (
        <WorkspaceOptionSelect
          key={label}
          label={label}
          value={pickedId(workflows, label)}
          onChange={(id) => pick(label, id)}
          items={query.data?.items ?? []}
          status={query.status}
          texts={{
            placeholder: t("nodeConfigs.sopAgent.workflows.placeholder"),
            loading: t("nodeConfigs.sopAgent.workflows.loading"),
            missingSuffix: t("nodeConfigs.sopAgent.workflows.missingSuffix"),
          }}
        />
      ))}
      {query.isError && (
        <p className="text-[11px] text-[hsl(var(--destructive))]">
          {t("nodeConfigs.sopAgent.workflows.loadFailed")}
        </p>
      )}
      {query.isSuccess && query.data.items.length === 0 && (
        <>
          <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
            {t("nodeConfigs.sopAgent.workflows.empty")}
          </p>
          <Link
            href={buildWorkspaceHref(slug, "/workflows")}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-[hsl(var(--primary))] hover:underline"
          >
            {t("nodeConfigs.sopAgent.workflows.link")}
            <ExternalLink size={12} aria-hidden="true" />
          </Link>
        </>
      )}
      <p className="text-[11px] text-[hsl(var(--muted-foreground))]">
        {t("nodeConfigs.sopAgent.workflows.notice")}
      </p>
    </>
  );
}

function readWorkflows(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** 이름표는 절차집을 쓴 사람이 정한다. `constructor` 같은 이름이 `Object.prototype` 의 값을 읽지 않게 자기 키만 본다. */
function pickedId(workflows: Record<string, unknown>, label: string): string {
  const id = Object.hasOwn(workflows, label) ? workflows[label] : undefined;
  return typeof id === "string" ? id : "";
}
