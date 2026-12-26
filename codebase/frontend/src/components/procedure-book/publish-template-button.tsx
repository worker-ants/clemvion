"use client";

import { useId, useState } from "react";
import { Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { ProcedureBookDetail } from "@/lib/api/procedure-books";
import { useT } from "@/lib/i18n";
import { PublishTemplateDialog } from "./publish-template-dialog";
import { findPublishedTemplate, useSharedTemplates } from "./use-shared-templates";

/**
 * 절차집 상세의 「템플릿으로 게시」(CLE-SOP-TEMPLATE 「화면」). 이미 게시했으면 「새 버전 게시」다. 공유 템플릿 목록을
 * 읽으므로 게시할 수 있는 역할에게만 그린다.
 */
export function PublishTemplateButton({ book }: { book: ProcedureBookDetail }) {
  const t = useT();
  const reasonId = useId();
  const [open, setOpen] = useState(false);
  const templates = useSharedTemplates();
  const published = findPublishedTemplate(templates.data, book.id);
  const reason = book.latestVersion ? null : t("procedureBooks.sharedTemplates.publish.needsApproval");
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        disabled={reason !== null}
        aria-describedby={reason ? reasonId : undefined}
      >
        <Share2 className="mr-1.5 h-4 w-4" aria-hidden="true" />
        {published
          ? t("procedureBooks.sharedTemplates.publish.actionAgain")
          : t("procedureBooks.sharedTemplates.publish.action")}
      </Button>
      {/* 버튼 줄 아래에 따로 놓아 옆 버튼의 자리를 바꾸지 않는다. */}
      {reason && (
        <p id={reasonId} className="order-last basis-full text-xs text-[hsl(var(--muted-foreground))]">
          {reason}
        </p>
      )}
      <PublishTemplateDialog open={open} onOpenChange={setOpen} book={book} />
    </>
  );
}
