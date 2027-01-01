import type { TFunction, TranslationKey } from "@/lib/i18n";

/** 서버가 저장하는 문구 코드(`notification-message-codes.ts`)별 사전 키와 문구에 끼울 값의 이름. */
export const NOTIFICATION_TEXT_KEYS: Readonly<
  Record<
    string,
    { title: TranslationKey; message: TranslationKey; params: readonly string[] }
  >
> = {
  "team-invite:with-inviter": {
    title: "invitations.notification.title",
    message: "invitations.notification.withInviter",
    params: ["inviterName", "workspaceName"],
  },
  "team-invite:without-inviter": {
    title: "invitations.notification.title",
    message: "invitations.notification.withoutInviter",
    params: ["workspaceName"],
  },
};

export interface NotificationTextSource {
  title: string;
  message: string;
  messageCode?: string | null;
  messageParams?: Record<string, string | number> | null;
}

/**
 * 벨에 보일 알림의 제목과 본문을 현재 언어로 고른다(CLE-OBS-NOTIFY-INBOX 「화면 문구」). 문구 코드가 없거나 모르는 코드이거나
 * 끼울 값이 빠졌으면 저장된 `title` · `message` 를 그대로 돌려준다.
 */
export function notificationText(
  notification: NotificationTextSource,
  t: TFunction,
): { title: string; message: string } {
  const { title, message, messageCode } = notification;
  const params = notification.messageParams ?? {};
  // 코드는 서버가 준 문자열이라 `constructor` 처럼 객체의 기본 속성 이름일 수 있다.
  if (!messageCode || !Object.hasOwn(NOTIFICATION_TEXT_KEYS, messageCode)) {
    return { title, message };
  }
  const keys = NOTIFICATION_TEXT_KEYS[messageCode];
  if (keys.params.some((name) => !Object.hasOwn(params, name))) {
    return { title, message };
  }
  return { title: t(keys.title), message: t(keys.message, params) };
}
