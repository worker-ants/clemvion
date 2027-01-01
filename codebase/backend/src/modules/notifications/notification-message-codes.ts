// 근거: [화면 문구](CLE-OBS-NOTIFY-INBOX#화면-문구)
/**
 * 화면이 현재 언어로 문구를 고르는 알림의 문구 코드. 화면의 코드 → 사전 키 표(`codebase/frontend/src/lib/notifications/text.ts`)와
 * 값이 같아야 한다. 양쪽 테스트가 공유 픽스처 `codebase/shared-fixtures/notifications/message-codes.json` 과 대조한다.
 */
export const NOTIFICATION_MESSAGE_CODES = {
  /** 초대한 사람의 이름을 안다. 끼울 값은 `inviterName`, `workspaceName`. */
  teamInviteWithInviter: 'team-invite:with-inviter',
  /** 초대한 사람의 이름을 모른다. 끼울 값은 `workspaceName`. */
  teamInviteWithoutInviter: 'team-invite:without-inviter',
} as const;

export type NotificationMessageCode =
  (typeof NOTIFICATION_MESSAGE_CODES)[keyof typeof NOTIFICATION_MESSAGE_CODES];

/** 문구에 끼울 값. */
export type NotificationMessageParams = Record<string, string | number>;
