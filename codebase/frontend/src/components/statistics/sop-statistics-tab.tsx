"use client";

import { Loader2 } from "lucide-react";
import { useT } from "@/lib/i18n";
import { SopMetricsPanel } from "./sop-metrics-panel";
import type { SopStatistics } from "./use-sop-statistics";

/** 통계 화면 SOP 탭의 본문. 기간 초과 · 불러오는 중 · 실패 · 리포트 가운데 하나를 보인다. */
export function SopStatisticsTab({ sop }: { sop: SopStatistics }) {
  const t = useT();
  if (sop.rangeTooLong) {
    return (
      <p className="text-sm text-[hsl(var(--muted-foreground))]">
        {t("statistics.sop.rangeTooLong")}
      </p>
    );
  }
  if (sop.isLoading) {
    return (
      <div
        role="status"
        className="flex items-center justify-center gap-2 py-12 text-sm text-[hsl(var(--muted-foreground))]"
      >
        <Loader2 className="h-6 w-6 animate-spin" />
        {t("statistics.sop.loading")}
      </div>
    );
  }
  if (sop.isError) {
    return (
      <p className="text-sm text-[hsl(var(--destructive))]">
        {t("statistics.sop.loadFailed")}
      </p>
    );
  }
  return sop.report ? <SopMetricsPanel report={sop.report} /> : null;
}
