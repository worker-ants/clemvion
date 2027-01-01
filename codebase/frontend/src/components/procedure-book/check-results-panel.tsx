"use client";

import { AlertCircle, AlertTriangle, CheckCircle2, Loader2 } from "lucide-react";
import { cn } from "@/lib/utils/cn";
import { useT } from "@/lib/i18n";
import { translateProcedureBookCheckIssue } from "@/lib/i18n/procedure-book-check-labels";
import { useLocaleStore } from "@/lib/stores/locale-store";
import type {
  ProcedureBookCheckIssue,
  ProcedureBookCheckResult,
} from "@/lib/api/procedure-books";
import { groupIssues, type IssueGroup } from "./definition-model";

/**
 * 승인 검증 탭(CLE-SOP-BOOK-UI 「승인 검증 탭」). 결과를 「오류」와 「경고」로 나누고 그 안에서
 * 대상 종류로 묶는다. 항목을 누르면 `onSelect` 로 편집 위치를 알린다.
 */
export function CheckResultsPanel({
  result,
  isRunning,
  isError,
  onSelect,
}: {
  result: ProcedureBookCheckResult | undefined;
  isRunning?: boolean;
  isError?: boolean;
  onSelect: (issue: ProcedureBookCheckIssue) => void;
}) {
  const t = useT();

  if (isRunning && !result) {
    return (
      <p className="flex items-center gap-2 py-6 text-sm text-[hsl(var(--muted-foreground))]">
        <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
        {t("procedureBooks.check.running")}
      </p>
    );
  }
  if (isError && !result) {
    return (
      <p role="alert" className="py-6 text-sm text-[hsl(var(--destructive))]">
        {t("procedureBooks.check.failed")}
      </p>
    );
  }
  if (!result) {
    return (
      <p className="py-6 text-sm text-[hsl(var(--muted-foreground))]">
        {t("procedureBooks.check.notRun")}
      </p>
    );
  }
  if (result.issues.length === 0 && result.errorCount + result.warningCount === 0) {
    return (
      <p className="flex items-center gap-2 py-6 text-sm text-emerald-700 dark:text-emerald-400">
        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
        {t("procedureBooks.check.ok")}
      </p>
    );
  }

  const { errors, warnings } = groupIssues(result.issues);
  return (
    <div className={cn("space-y-6", isRunning && "opacity-60")} aria-busy={isRunning}>
      <IssueSection
        severity="error"
        count={result.errorCount}
        title={t("procedureBooks.check.errors", { count: result.errorCount })}
        groups={errors}
        onSelect={onSelect}
      />
      <IssueSection
        severity="warning"
        count={result.warningCount}
        title={t("procedureBooks.check.warnings", { count: result.warningCount })}
        groups={warnings}
        onSelect={onSelect}
      />
    </div>
  );
}

function IssueSection({
  severity,
  count,
  title,
  groups,
  onSelect,
}: {
  severity: "error" | "warning";
  /** 실리지 않은 것까지 센 전체 수. 실린 항목이 없어도 0 이 아니면 제목을 보인다. */
  count: number;
  title: string;
  groups: IssueGroup[];
  onSelect: (issue: ProcedureBookCheckIssue) => void;
}) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  if (groups.length === 0 && count === 0) return null;
  const Icon = severity === "error" ? AlertCircle : AlertTriangle;
  return (
    <section aria-label={title} data-testid={`check-${severity}s`}>
      <h3
        className={cn(
          "mb-2 flex items-center gap-2 text-sm font-semibold",
          severity === "error"
            ? "text-[hsl(var(--destructive))]"
            : "text-amber-700 dark:text-amber-400",
        )}
      >
        <Icon className="h-4 w-4" aria-hidden="true" />
        {title}
      </h3>
      <div className="space-y-3">
        {groups.map((group) => (
          <div key={group.kind}>
            <h4 className="mb-1 text-xs font-medium text-[hsl(var(--muted-foreground))]">
              {t(`procedureBooks.check.kinds.${group.kind}`)}
            </h4>
            <ul className="divide-y divide-[hsl(var(--border))] rounded-md border border-[hsl(var(--border))]">
              {group.issues.map((issue, index) => {
                const target = issue.target || t("procedureBooks.check.wholeDefinition");
                return (
                  <li key={`${issue.code}-${issue.target}-${issue.path ?? ""}-${index}`}>
                    <button
                      type="button"
                      onClick={() => onSelect(issue)}
                      title={t("procedureBooks.check.goTo", { target })}
                      className="w-full px-3 py-2 text-left text-sm hover:bg-[hsl(var(--muted)/0.5)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[hsl(var(--ring))]"
                    >
                      <span className="flex flex-wrap items-center gap-2 font-mono text-xs text-[hsl(var(--muted-foreground))]">
                        <span className="text-[hsl(var(--foreground))]">{target}</span>
                        {issue.path && <span>{issue.path}</span>}
                        <span>{issue.code}</span>
                      </span>
                      <span className="mt-0.5 block">
                        {translateProcedureBookCheckIssue(issue, locale)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}
