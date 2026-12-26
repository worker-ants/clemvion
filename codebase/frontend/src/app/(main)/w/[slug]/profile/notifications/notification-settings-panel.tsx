"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import { useT, type TranslationKey } from "@/lib/i18n";
import {
  NOTIFICATION_SETTINGS_QUERY_KEY,
  notificationsApi,
  type NotificationSettingKey,
  type NotificationSettings,
} from "@/lib/api/notifications";

/**
 * 유형별 인앱 · 이메일 토글 표 (CLE-OBS-NOTIFY-SETTINGS 「알림 설정 화면과 수신 거부 링크」, CLE-T-EJFQ1Y).
 * 키가 없는 유형(팀 초대 · Background 실패 · 알림 규칙 · 통합 조치 필요)에는 토글을 두지 않는다. 고객 요청 승인은
 * 벨 알림을 늘 보내서 이메일 토글만 있다.
 */
const ROWS: Array<{
  labelKey: TranslationKey;
  inApp?: NotificationSettingKey;
  email: NotificationSettingKey;
}> = [
  {
    labelKey: "profile.notifications.typeExecutionFailed",
    inApp: "executionFailedInApp",
    email: "executionFailedEmail",
  },
  {
    labelKey: "profile.notifications.typeScheduleFailed",
    inApp: "scheduleFailedInApp",
    email: "scheduleFailedEmail",
  },
  {
    labelKey: "profile.notifications.typeIntegrationExpired",
    inApp: "integrationExpiryInApp",
    email: "integrationExpiryEmail",
  },
  {
    labelKey: "profile.notifications.typeSopApprovalRequested",
    email: "sopApprovalRequestedEmail",
  },
];

export function NotificationSettingsPanel() {
  const t = useT();
  const queryClient = useQueryClient();

  const settingsQuery = useQuery<NotificationSettings>({
    queryKey: NOTIFICATION_SETTINGS_QUERY_KEY,
    queryFn: notificationsApi.getSettings,
  });

  const mutation = useMutation({
    mutationFn: (patch: Partial<NotificationSettings>) =>
      notificationsApi.updateSettings(patch),
    onSuccess: (next) => {
      queryClient.setQueryData(NOTIFICATION_SETTINGS_QUERY_KEY, next);
      toast.success(t("profile.notifications.saved"));
    },
    onError: () => {
      toast.error(t("profile.notifications.saveFailed"));
    },
  });

  if (settingsQuery.isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="h-6 w-6 animate-spin text-[hsl(var(--muted-foreground))]" />
      </div>
    );
  }

  if (settingsQuery.isError || !settingsQuery.data) {
    return (
      <p className="text-sm text-[hsl(var(--destructive))]">
        {t("profile.notifications.loadFailed")}
      </p>
    );
  }

  const settings = settingsQuery.data;
  const toggle = (key: NotificationSettingKey, value: boolean) =>
    mutation.mutate({ [key]: value });

  return (
    <div className="space-y-4">
      <div className="overflow-x-auto rounded-md border border-[hsl(var(--border))]">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-[hsl(var(--border))] text-left">
              <th className="px-4 py-3 font-medium">
                {t("profile.notifications.columnType")}
              </th>
              <th className="px-4 py-3 text-center font-medium">
                {t("profile.notifications.columnInApp")}
              </th>
              <th className="px-4 py-3 text-center font-medium">
                {t("profile.notifications.columnEmail")}
              </th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map(({ labelKey, inApp, email }) => {
              const label = t(labelKey);
              const off = inApp && !settings[inApp] && !settings[email];
              return (
                <tr
                  key={email}
                  className="border-b border-[hsl(var(--border))] last:border-b-0"
                >
                  <td className="px-4 py-3">
                    <p>{label}</p>
                    {off ? (
                      <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                        {t("profile.notifications.bothOff")}
                      </p>
                    ) : null}
                  </td>
                  <td className="px-4 py-3 text-center">
                    {inApp ? (
                      <input
                        type="checkbox"
                        aria-label={t("profile.notifications.inAppAria", {
                          type: label,
                        })}
                        checked={settings[inApp]}
                        disabled={mutation.isPending}
                        onChange={(e) => toggle(inApp, e.target.checked)}
                      />
                    ) : (
                      <span className="text-xs text-[hsl(var(--muted-foreground))]">
                        {t("profile.notifications.alwaysOn")}
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center">
                    <input
                      type="checkbox"
                      aria-label={t("profile.notifications.emailAria", {
                        type: label,
                      })}
                      checked={settings[email]}
                      disabled={mutation.isPending}
                      onChange={(e) => toggle(email, e.target.checked)}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-[hsl(var(--muted-foreground))]">
        {t("profile.notifications.alwaysOnNote")}
      </p>
      {/* 일일 요약 (CLE-OBS-NOTIFY-SETTINGS 「일일 요약」, CLE-T-BAXAN4) */}
      <section className="space-y-2 rounded-md border border-[hsl(var(--border))] p-4">
        <h3 className="text-sm font-medium">
          {t("profile.notifications.digestTitle")}
        </h3>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={settings.dailyDigestEmail}
            disabled={mutation.isPending}
            onChange={(e) => toggle("dailyDigestEmail", e.target.checked)}
          />
          {t("profile.notifications.digestLabel")}
        </label>
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          {t("profile.notifications.digestDescription")}
        </p>
        <p className="text-xs text-[hsl(var(--muted-foreground))]">
          {t("profile.notifications.digestExcludedNote")}
        </p>
      </section>
    </div>
  );
}
