"use client";

import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/i18n";
import type { ProcedureBookSummary } from "@/lib/api/procedure-books";

/**
 * 목록 「상태」 열과 상세 머리의 배지(CLE-SOP-BOOK-UI 「목록」 · 「상세」).
 * 「다시 승인 필요」는 최신 승인 버전에만 붙는다.
 */
export function ProcedureBookBadges({
  book,
}: {
  book: Pick<ProcedureBookSummary, "hasUnapprovedChanges" | "latestVersion">;
}) {
  const t = useT();
  const needsReapproval = book.latestVersion?.needsReapproval === true;
  if (!book.hasUnapprovedChanges && !needsReapproval) return null;
  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {book.hasUnapprovedChanges && (
        <Badge variant="warning" title={t("procedureBooks.badges.unapprovedChangesHint")}>
          {t("procedureBooks.badges.unapprovedChanges")}
        </Badge>
      )}
      {needsReapproval && (
        <Badge variant="destructive" title={t("procedureBooks.badges.needsReapprovalHint")}>
          {t("procedureBooks.badges.needsReapproval")}
        </Badge>
      )}
    </span>
  );
}
