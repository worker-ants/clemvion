"use client";

import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/native-select";
import { useT } from "@/lib/i18n";
import { useLocaleStore } from "@/lib/stores/locale-store";
import { formatDate } from "@/lib/utils/date";
import { buildExecutionHref } from "@/lib/workspace/href";
import { useWorkspaceSlug } from "@/lib/workspace/use-workspace-slug";
import type {
  SopInboxEditableStatus,
  SopInboxItem,
  SopInboxResult,
  SopInboxStatus,
} from "@/lib/api/sop-inbox";

const EDITABLE_STATUSES: readonly SopInboxEditableStatus[] = ["new", "reviewing", "dismissed"];

const STATUS_BADGES: Record<SopInboxStatus, "default" | "success" | "warning" | "outline"> = {
  new: "default",
  reviewing: "warning",
  resolved: "success",
  dismissed: "outline",
};

/** 묶음을 펼치면 보이는 항목 하나. 원문 · 상태 · 승인 버전 · 다시 분류 결과 · 실패 이유와 실행 상세 링크를 보인다. */
export function InboxItemRow({
  item,
  canEdit,
  disabled,
  onChangeStatus,
}: {
  item: SopInboxItem;
  canEdit: boolean;
  disabled: boolean;
  onChangeStatus: (status: SopInboxEditableStatus) => void;
}) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  const slug = useWorkspaceSlug();
  return (
    <li className="space-y-2 px-4 py-3 text-sm" data-testid={`inbox-item-${item.id}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-h-40 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words">
          {item.text ?? (
            <span className="text-[hsl(var(--muted-foreground))]">
              {t("procedureBooks.inbox.textMissing")}
            </span>
          )}
        </p>
        {canEdit ? (
          <NativeSelect
            className="h-8 w-auto text-xs"
            aria-label={t("procedureBooks.inbox.changeStatus")}
            value={item.status}
            disabled={disabled}
            onChange={(e) => onChangeStatus(e.target.value as SopInboxEditableStatus)}
          >
            {item.status === "resolved" && (
              <option value="resolved" disabled>
                {t("procedureBooks.inbox.status.resolved")}
              </option>
            )}
            {EDITABLE_STATUSES.map((status) => (
              <option key={status} value={status}>
                {t(`procedureBooks.inbox.status.${status}`)}
              </option>
            ))}
          </NativeSelect>
        ) : (
          <Badge variant={STATUS_BADGES[item.status]}>
            {t(`procedureBooks.inbox.status.${item.status}`)}
          </Badge>
        )}
      </div>
      {(item.textState === "cut" || item.result || item.lastFailureReason) && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {item.textState === "cut" && (
            <Badge variant="outline">{t("procedureBooks.inbox.textCut")}</Badge>
          )}
          {item.result && <ResultLine result={item.result} />}
          {item.result && item.textState === "cut" && (
            <span className="text-[hsl(var(--muted-foreground))]">
              {t("procedureBooks.inbox.classifiedWithCut")}
            </span>
          )}
          {item.lastFailureReason && (
            <span className="text-[hsl(var(--destructive))]">
              {t("procedureBooks.inbox.lastFailure", {
                reason: t(`procedureBooks.inbox.reason.${item.lastFailureReason}`),
              })}
            </span>
          )}
        </div>
      )}
      {item.dismissReason && (
        <p className="break-words text-xs">
          {t("procedureBooks.inbox.dismissedBecause", { reason: item.dismissReason })}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[hsl(var(--muted-foreground))]">
        <span>{formatDate(item.at, "datetime", locale)}</span>
        <span>{t("procedureBooks.inbox.handledWith", { version: item.bookVersion })}</span>
        {item.changedBy && item.changedAt && (
          <span>
            {t("procedureBooks.inbox.changedBy", {
              name: item.changedBy.name,
              date: formatDate(item.changedAt, "datetime", locale),
            })}
          </span>
        )}
        <Link
          href={buildExecutionHref(slug, item.workflowId, item.executionId)}
          className="font-medium text-[hsl(var(--foreground))] underline"
        >
          {t("procedureBooks.inbox.openRun")}
        </Link>
      </div>
    </li>
  );
}

function ResultLine({ result }: { result: SopInboxResult }) {
  const t = useT();
  const found = result.procedure ?? result.concept;
  const parts = [
    t(`procedureBooks.inbox.outcome.${result.outcome}`),
    found && (found.label || found.id),
    `v${result.version}`,
  ];
  return <span>{parts.filter(Boolean).join(" · ")}</span>;
}
