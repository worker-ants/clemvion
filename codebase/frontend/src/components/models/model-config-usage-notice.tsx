"use client";

import { AlertTriangle } from "lucide-react";
import type { ModelConfigUsage } from "@/lib/api/model-configs";
import { useT } from "@/lib/i18n";
import type { EmbeddingConfigChange } from "./model-config-usage-impact";

interface ModelConfigUsageNoticeProps {
  change: EmbeddingConfigChange;
  /** 이 설정을 쓰는 절차집. null 이면 목록을 받지 못한 것이다. */
  usages: ModelConfigUsage[] | null;
}

/**
 * 임베딩 설정을 지우거나 바꾸면 영향받는 절차집과 복구 방법. 삭제 확인 창과 저장 확인 창이 함께 쓴다.
 * 목록을 받지 못했으면 그 사실을 알리고 같은 영향과 복구 방법을 보인다.
 */
export function ModelConfigUsageNotice({
  change,
  usages,
}: ModelConfigUsageNoticeProps) {
  const t = useT();
  return (
    <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1 space-y-2">
        <p>
          {usages
            ? t("models.usages.inUse", { count: usages.length })
            : t("models.usages.checkFailed")}
        </p>
        {usages && (
          <ul className="max-h-40 space-y-1 overflow-y-auto">
            {usages.map((usage) => (
              <li
                key={usage.procedureBookId}
                className="flex items-baseline justify-between gap-2"
              >
                <span className="min-w-0 break-words font-medium">
                  {usage.procedureBookName}
                </span>
                <span className="shrink-0 text-xs">
                  {t("models.usages.bookVersion", { version: usage.version })}
                </span>
              </li>
            ))}
          </ul>
        )}
        <dl className="space-y-2">
          <div>
            <dt className="font-medium">{t("models.usages.impactLabel")}</dt>
            <dd>{t(`models.usages.impact.${change}`)}</dd>
          </div>
          <div>
            <dt className="font-medium">{t("models.usages.recoveryLabel")}</dt>
            <dd>{t(`models.usages.recovery.${change}`)}</dd>
          </div>
        </dl>
      </div>
    </div>
  );
}
