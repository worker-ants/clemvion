"use client";

import { AlertCircle } from "lucide-react";
import { useT } from "@/lib/i18n";
import type { ProcedureBookDefinitionErrorList } from "@/lib/api/procedure-books";
import { translateProcedureBookDefinitionError } from "@/lib/i18n/procedure-book-definition-labels";
import { useLocaleStore } from "@/lib/stores/locale-store";

/**
 * 400 `PROCEDURE_BOOK_DEFINITION_INVALID` 의 `details.errors` 목록. 파일 · 줄 · 열 · 정의 안 경로를
 * 보인다(CLE-SOP-BOOK-UI 「가져오기와 내보내기」). 설명은 화면 언어로 보인다. 서버가 일부만 실었으면 전체 수를 함께 알린다.
 */
export function DefinitionErrorList({ errors, totalErrors, totalErrorsExact }: ProcedureBookDefinitionErrorList) {
  const t = useT();
  const locale = useLocaleStore((s) => s.locale);
  return (
    <div
      role="alert"
      className="space-y-2 rounded-md border border-[hsl(var(--destructive)/0.4)] bg-[hsl(var(--destructive)/0.06)] p-3 text-sm"
    >
      <p className="flex items-center gap-2 font-medium text-[hsl(var(--destructive))]">
        <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
        {t("procedureBooks.definitionErrors.title")}
      </p>
      {totalErrors > errors.length && (
        <p className="text-xs">
          {t(
            totalErrorsExact
              ? "procedureBooks.definitionErrors.truncated"
              : "procedureBooks.definitionErrors.truncatedAtLeast",
            { shown: errors.length, total: totalErrors },
          )}
        </p>
      )}
      <ul className="max-h-60 space-y-1.5 overflow-y-auto" data-testid="definition-errors">
        {errors.map((error, index) => (
          <li key={index} className="text-xs">
            <span className="font-mono text-[hsl(var(--muted-foreground))]">
              {[
                error.file,
                error.line !== undefined
                  ? error.column !== undefined
                    ? t("procedureBooks.definitionErrors.lineColumn", {
                        line: error.line,
                        column: error.column,
                      })
                    : t("procedureBooks.definitionErrors.line", { line: error.line })
                  : undefined,
                error.path || t("procedureBooks.definitionErrors.root"),
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
            <span className="ml-2">{translateProcedureBookDefinitionError(error, locale)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
