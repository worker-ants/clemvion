"use client";

import { AlertTriangle } from "lucide-react";
import type { NodeResult } from "@/lib/stores/execution-store";
import { useLocale, useT } from "@/lib/i18n";
import { cn } from "@/lib/utils/cn";
import { translateNodeError } from "@/lib/i18n/backend-labels";
import { JsonContent } from "./presentation-renderers";
import { formatDuration } from "../utils";

export function GenericRenderer({ result, previewOnly = false }: { result: NodeResult; previewOnly?: boolean }) {
  const locale = useLocale();
  const t = useT();
  // 완료했는데 에러가 있으면 기본 출력으로 대신 끝난 노드다. 실패로 읽히지 않게 경고로 보인다.
  const usedDefaultOutput = result.status === "completed" && !!result.error;
  return (
    <div className="space-y-3">
      {/* Error display */}
      {result.error && (
        <div
          className={cn(
            "flex items-start gap-2 rounded border p-2 text-xs",
            usedDefaultOutput
              ? "border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300"
              : "border-red-300 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950 dark:text-red-400",
          )}
        >
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
          <div>
            {usedDefaultOutput && <p>{t("editor.usedDefaultOutput")}</p>}
            <span>{translateNodeError(result.errorCode, result.error, locale)}</span>
          </div>
        </div>
      )}

      {/* Status info */}
      <div className="flex items-center gap-3 text-xs text-[hsl(var(--muted-foreground))]">
        <span>
          Status:{" "}
          <span className="font-medium text-[hsl(var(--foreground))]">
            {result.status}
          </span>
        </span>
        {result.duration != null && (
          <span>
            Duration:{" "}
            <span className="font-medium text-[hsl(var(--foreground))]">
              {formatDuration(result.duration)}
            </span>
          </span>
        )}
      </div>

      {/* Output */}
      {!previewOnly && result.outputData != null && (
        <div>
          <p className="text-xs font-medium text-[hsl(var(--muted-foreground))] mb-1">
            Output
          </p>
          <JsonContent data={result.outputData} />
        </div>
      )}
    </div>
  );
}
