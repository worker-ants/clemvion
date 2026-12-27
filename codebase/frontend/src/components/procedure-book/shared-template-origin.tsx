"use client";

import { Badge } from "@/components/ui/badge";
import { useT } from "@/lib/i18n";
import type { ProcedureBookSharedTemplateOrigin } from "@/lib/api/procedure-books";

/**
 * 공유 템플릿으로 만든 절차집의 출처와 「새 버전 있음」(CLE-SOP-TEMPLATE 「새 버전 알림」). 목록과 상세 머리에 붙는다.
 * 공유가 끊겼으면 지금 게시 버전을 모르므로 만들 때의 이름과 게시 버전만 보인다.
 */
export function SharedTemplateOrigin({ origin }: { origin: ProcedureBookSharedTemplateOrigin | null }) {
  const t = useT();
  if (!origin) return null;
  const { name, publishVersion, currentPublishVersion } = origin;
  const newVersion =
    currentPublishVersion !== null && currentPublishVersion > publishVersion ? currentPublishVersion : null;
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs text-[hsl(var(--muted-foreground))]">
      <span className="min-w-0 break-words">
        {t("procedureBooks.sharedTemplates.origin", { name, version: publishVersion })}
      </span>
      {newVersion !== null && (
        <Badge
          variant="outline"
          title={t("procedureBooks.sharedTemplates.newVersionHint", { version: newVersion })}
        >
          {t("procedureBooks.sharedTemplates.newVersion")}
        </Badge>
      )}
    </p>
  );
}
