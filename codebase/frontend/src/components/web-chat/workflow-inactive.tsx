"use client";

import { useId } from "react";
import Link from "next/link";
import { AlertTriangle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/i18n";
import { buildEditorHref } from "@/lib/workspace/href";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import type { WebChatInstance } from "./use-web-chat";

/**
 * 연결 워크플로우가 비활성인 것을 아는가. 응답에 활성 여부가 없으면(옛 백엔드) 모르는 것으로 보고 아무것도
 * 보이지 않는다(REQ-WCCON-045). 그래서 `!workflowIsActive` 가 아니라 `false` 와 비교한다.
 */
function isWorkflowInactive(
  instance: Pick<WebChatInstance, "workflowIsActive">,
): boolean {
  return instance.workflowIsActive === false;
}

/** 목록 행과 상세 머리글의 「워크플로우 비활성」 배지. 인스턴스 자신의 활성 배지와 따로 보인다(REQ-WCCON-043). */
export function WorkflowInactiveBadge({
  instance,
}: {
  instance: Pick<WebChatInstance, "workflowIsActive">;
}) {
  const t = useT();
  if (!isWorkflowInactive(instance)) return null;
  return (
    <Badge variant="warning" className="shrink-0">
      {t("webChat.workflowInactive.badge")}
    </Badge>
  );
}

/**
 * 상세 위쪽의 안내. 새 대화가 시작되지 않는 이유와 그 워크플로우로 가는 링크를 보인다(REQ-WCCON-044).
 * 워크플로우를 켜는 버튼은 두지 않는다. 같은 워크플로우의 다른 트리거까지 함께 켜지기 때문이다.
 */
export function WorkflowInactiveNotice({
  instance,
}: {
  instance: Pick<
    WebChatInstance,
    "workflowId" | "workflowName" | "workflowIsActive"
  >;
}) {
  const t = useT();
  const slug = useWorkspaceSlug();
  const titleId = useId();
  if (!isWorkflowInactive(instance)) return null;
  return (
    <div
      role="status"
      aria-labelledby={titleId}
      className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200"
    >
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
      <div className="space-y-1">
        <p id={titleId} className="font-medium">
          {t("webChat.workflowInactive.title")}
        </p>
        <p>
          {t("webChat.workflowInactive.description", {
            workflow: instance.workflowName,
          })}
        </p>
        <Link
          href={buildEditorHref(slug, instance.workflowId)}
          className="font-medium underline underline-offset-4"
        >
          {t("webChat.workflowInactive.open")}
        </Link>
      </div>
    </div>
  );
}
