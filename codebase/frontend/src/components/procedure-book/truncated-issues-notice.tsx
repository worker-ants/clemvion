"use client";

import { useT } from "@/lib/i18n";
import { Notice } from "./notice";

/**
 * 승인 검증 결과가 일부만 실렸을 때 전체 수와 실린 수를 알린다(CLE-SOP-BOOK-UI-API 「승인 검증 결과의 한도」).
 * 모두 실렸으면 그리지 않는다. `marked` 는 결과를 항목 옆 표시로도 보이는 자리에서 켠다. 표시는 실린 문제만 센다.
 */
export function TruncatedIssuesNotice({
  total,
  shown,
  warningsOnly = false,
  marked = false,
}: {
  total: number;
  shown: number;
  /** 경고만 담은 목록이면 「문제」 대신 「경고」 로 센다. */
  warningsOnly?: boolean;
  marked?: boolean;
}) {
  const t = useT();
  if (total <= shown) return null;
  return (
    <div data-testid="truncated-issues">
      <Notice tone="warning">
        <p>
          {t(
            warningsOnly
              ? "procedureBooks.check.truncatedWarnings"
              : "procedureBooks.check.truncated",
            { shown, total },
          )}
        </p>
        {marked && <p>{t("procedureBooks.check.truncatedMarks")}</p>}
      </Notice>
    </div>
  );
}
