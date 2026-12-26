import { apiClient } from "./client";

/**
 * 알림 설정. 서버가 저장하지 않은 키에 기본값을 채워 돌려준다.
 * 키와 기본값의 정본은 CLE-OBS-NOTIFY-SETTINGS 「설정 키」 표다.
 */
export interface NotificationSettings {
  executionFailedInApp: boolean;
  executionFailedEmail: boolean;
  scheduleFailedInApp: boolean;
  scheduleFailedEmail: boolean;
  integrationExpiryInApp: boolean;
  integrationExpiryEmail: boolean;
  /** 고객 요청 승인 메일(opt-in). 벨 알림은 늘 보내므로 인앱 키가 없다. */
  sopApprovalRequestedEmail: boolean;
  /** 일일 요약 메일(opt-in). CLE-T-BAXAN4. */
  dailyDigestEmail: boolean;
}

export type NotificationSettingKey = keyof NotificationSettings;

export const NOTIFICATION_SETTINGS_QUERY_KEY = [
  "notifications",
  "settings",
] as const;

export const notificationsApi = {
  getSettings: async (): Promise<NotificationSettings> => {
    const { data } = await apiClient.get("/notifications/settings");
    return data.data;
  },
  updateSettings: async (
    patch: Partial<NotificationSettings>,
  ): Promise<NotificationSettings> => {
    const { data } = await apiClient.patch("/notifications/settings", patch);
    return data.data;
  },
};
