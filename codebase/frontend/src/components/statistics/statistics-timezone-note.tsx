"use client";

import { useQuery } from "@tanstack/react-query";
import { workspacesApi } from "@/lib/api/workspaces";
import { useT } from "@/lib/i18n";
import { useWorkspaceStore } from "@/lib/stores/workspace-store";

/** 제품 기본 시간대. 백엔드 `PRODUCT_DEFAULT_TIMEZONE` 과 같은 값이다. */
const PRODUCT_DEFAULT_TIMEZONE = "Asia/Seoul";

function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/**
 * 통계의 하루를 나누는 기준 시간대. 서버가 고르는 규칙과 같다(워크스페이스 시간대, 없거나 올바르지 않으면 제품 기본값).
 * 설정을 읽지 못하면 틀린 시간대를 보일 수 있으므로 아무것도 보이지 않는다.
 * 근거: NERV `CLE-OBS-STATS` REQ-STATS-033.
 */
export function StatisticsTimezoneNote() {
  const t = useT();
  const workspaceId = useWorkspaceStore((s) => s.currentWorkspaceId);
  const { data } = useQuery({
    queryKey: ["workspace-settings", workspaceId],
    queryFn: () => workspacesApi.getSettings(workspaceId!),
    enabled: !!workspaceId,
  });
  if (!data) return null;
  const timezone =
    data.timezone && isValidTimezone(data.timezone)
      ? data.timezone
      : PRODUCT_DEFAULT_TIMEZONE;
  return (
    <p className="text-sm text-[hsl(var(--muted-foreground))]">
      {t("statistics.baseTimezone", { timezone })}
    </p>
  );
}
