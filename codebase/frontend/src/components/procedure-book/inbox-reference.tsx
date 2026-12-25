"use client";

import { X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useT } from "@/lib/i18n";

/**
 * 보강함에서 개념이나 절차를 더한 뒤 그 탭 위에 보이는 고객 글(CLE-SOP-INBOX 「화면」). 정의에 넣지 않고 참고로만 보인다.
 * 새 카드는 목록 끝에 생기므로 그 카드로 내려가도 보이도록 화면 위쪽에 붙여 둔다.
 */
export function InboxReference({ texts, onClose }: { texts: string[]; onClose: () => void }) {
  const t = useT();
  return (
    <section
      aria-label={t("procedureBooks.inbox.referenceTitle")}
      className="sticky top-0 z-10 mb-4 rounded-md border border-[hsl(var(--border))] bg-[hsl(var(--background))] p-3 text-sm shadow-sm"
    >
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="font-medium">{t("procedureBooks.inbox.referenceTitle")}</h3>
          <p className="text-xs text-[hsl(var(--muted-foreground))]">
            {t("procedureBooks.inbox.referenceHint")}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t("procedureBooks.inbox.referenceClose")}
          onClick={onClose}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      <ul className="mt-2 max-h-40 list-disc space-y-1 overflow-y-auto pl-5">
        {texts.map((text) => (
          <li key={text} className="whitespace-pre-wrap break-words">
            {text}
          </li>
        ))}
      </ul>
    </section>
  );
}
