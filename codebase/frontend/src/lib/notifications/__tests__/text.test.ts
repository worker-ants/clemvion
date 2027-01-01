import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { translate, type Locale, type TFunction } from "@/lib/i18n";
import { NOTIFICATION_TEXT_KEYS, notificationText } from "../text";

const tFor =
  (locale: Locale): TFunction =>
  (key, params) =>
    translate(locale, key, params);

const stored = { title: "Stored title", message: "Stored message" };
const withInviter = {
  ...stored,
  messageCode: "team-invite:with-inviter",
  messageParams: { inviterName: "Bob", workspaceName: "Acme" },
};

describe("notificationText", () => {
  it.each([
    [
      "ko",
      {
        title: "워크스페이스 초대",
        message: 'Bob님이 "Acme" 워크스페이스에 초대했어요.',
      },
    ],
    [
      "en",
      {
        title: "Workspace invitation",
        message: 'Bob invited you to the "Acme" workspace.',
      },
    ],
  ] as const)("초대한 사람을 알면 %s 문구에 이름을 끼운다", (locale, expected) => {
    expect(notificationText(withInviter, tFor(locale))).toEqual(expected);
  });

  it.each([
    ["ko", '관리자님이 "Acme" 워크스페이스에 초대했어요.'],
    ["en", 'An admin invited you to the "Acme" workspace.'],
  ] as const)("초대한 사람을 모르면 %s 의 관리자 문구를 쓴다", (locale, message) => {
    const text = notificationText(
      {
        ...stored,
        messageCode: "team-invite:without-inviter",
        messageParams: { workspaceName: "Acme" },
      },
      tFor(locale),
    );
    expect(text.message).toBe(message);
  });

  it.each([
    ["코드가 null 이다(전에 저장한 알림)", { messageCode: null, messageParams: null }],
    ["코드 필드가 없다", {}],
    ["모르는 코드다", { messageCode: "team-invite:future", messageParams: {} }],
    ["객체 기본 속성 이름이다", { messageCode: "constructor", messageParams: {} }],
    [
      "끼울 값이 빠졌다",
      { messageCode: "team-invite:with-inviter", messageParams: { workspaceName: "Acme" } },
    ],
    ["끼울 값이 없다", { messageCode: "team-invite:with-inviter", messageParams: null }],
  ])("%s → 저장된 제목과 본문을 그대로 보인다", (_label, extra) => {
    expect(notificationText({ ...stored, ...extra }, tFor("en"))).toEqual(stored);
  });

  // 서버와 함께 읽는 목록(codebase/shared-fixtures/notifications/message-codes.json).
  it("문구 코드와 끼울 값의 이름이 서버와 같다", () => {
    const { codes } = JSON.parse(
      readFileSync(
        resolve(
          __dirname,
          "../../../../../shared-fixtures/notifications/message-codes.json",
        ),
        "utf8",
      ),
    ) as { codes: Record<string, string[]> };
    const table = Object.fromEntries(
      Object.entries(NOTIFICATION_TEXT_KEYS).map(([code, { params }]) => [code, params]),
    );
    expect(table).toEqual(codes);
  });

  it.each(["ko", "en"] as const)("%s 사전 문구에 끼울 값의 자리가 모두 있다", (locale) => {
    for (const { message, params } of Object.values(NOTIFICATION_TEXT_KEYS)) {
      const slots = [...translate(locale, message).matchAll(/\{\{(\w+)\}\}/g)];
      expect(slots.map((m) => m[1]).sort()).toEqual([...params].sort());
    }
  });
});
